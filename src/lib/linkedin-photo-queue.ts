/**
 * The LinkedIn photo queue: every LinkedIn person (slug) across all accounts, most-shared
 * first, paced so LinkedIn does not start refusing us. An admin starts it from
 * /admin/product/photos; it then continues itself, one route invocation at a time.
 *
 * There is no queue table. A slug is pending while it has no `linkedin_avatars` row (or only
 * a stale "found nothing" row); every slug the queue attempts ends with a row, unless nothing
 * could be asked, and then the run pauses with that slug still pending. So the candidate query
 * IS the queue.
 *
 * LinkedIn refuses unauthenticated profile fetches from datacenter IPs (Vercel's), usually on
 * the first request. A refusal therefore only turns LinkedIn off for a backoff window; the run
 * keeps going on Unavatar/Microlink within their daily allowance, and pauses only when those
 * are spent too.
 *
 * The run's state is one `cron_runs` row (job `avatars.linkedin-queue`). Its stats hold:
 *   total, found, missed: progress
 *   directOffUntil (ms), strikes, lastRefusal: the durable LinkedIn backoff and why it started
 *   resumeAt (ms): the run is paused until then (nothing left to ask)
 *   leaseUntil (ms): one tick at a time, whoever kicks it
 *   stopped: an admin stopped it
 */
import { createHash } from "node:crypto";
import { desc, eq, sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { contacts, cronRuns } from "@/db/schema";
import { AVATAR_RECHECK_DAYS } from "@/lib/avatar-backfill";
import { kickFreeAvatarSweep, usersWithFreeAvatarCandidates } from "@/lib/avatar-free-sweep";
import {
  AvatarSourceRateLimitError,
  AvatarStorageError,
  avatarSourceDailyLimit,
  fetchLinkedInPhoto,
  hasBlobStorage,
  hasMicrolinkApiKey,
  isLinkedInProfilePhoto,
} from "@/lib/contact-avatar";
import { LINKEDIN_HOST_RE, clientAvatarUrlSql } from "@/lib/contact-avatar-sql";
import { internalFetch } from "@/lib/internal-auth";
import {
  fetchLinkedInOgImageDirect,
  isLinkedInDirectRateLimited,
  LinkedInDirectRateLimitError,
} from "@/lib/linkedin-scraper";
import { notTourExample } from "@/lib/onboarding-examples/sql";
import { RATE_LIMITS, consumeBucket, isRateLimitedError } from "@/lib/rate-limit";
import { reportError } from "@/lib/report-error";
import { SHARED_FILL_RESERVE, avatarFillLeft, sharedAllowanceLeft } from "@/lib/shared-avatar-upkeep";
import {
  adoptPhotoIntoSharedPool,
  adoptSharedPhoto,
  getSharedAvatar,
  touchSharedAvatarChecked,
  upsertSharedAvatar,
} from "@/lib/shared-avatars";

const QUEUE_JOB = "avatars.linkedin-queue";
/** Gap between two LinkedIn profile requests: ~15 a minute. */
const QUEUE_PACE_MS = 4_000;
/** Work per tick; the route's ceiling is 300 s. */
const QUEUE_TICK_BUDGET_MS = 240_000;
const LEASE_MS = 300_000;
const BATCH = 60;
const BASE_PAUSE_MS = 30 * 60_000;
const MAX_PAUSE_MS = 6 * 60 * 60_000;
/** Datacenter IP block (HTTP 999): don't hammer LinkedIn every 30 min — park direct for 24 h. */
const DATACENTER_BLOCK_PAUSE_MS = 24 * 60 * 60_000;
/** Shortest wait when a run has nothing it can ask (LinkedIn's own cooldown, not a strike). */
const MIN_PAUSE_MS = 10 * 60_000;

/** Effective daily fill cap: scales above the default 60 when API keys raise source allowances. */
export function effectiveAvatarFillLimit(): number {
  const unavatarCap = Math.max(0, avatarSourceDailyLimit("unavatar") - SHARED_FILL_RESERVE);
  const microlinkCap = hasMicrolinkApiKey()
    ? RATE_LIMITS.avatarFill.limit
    : Math.max(0, avatarSourceDailyLimit("microlink") - SHARED_FILL_RESERVE);
  return Math.max(RATE_LIMITS.avatarFill.limit, unavatarCap + microlinkCap);
}

/** Daily fallback capacity the background queue can realistically spend across Unavatar + Microlink. */
function dailyFallbackCapacity(): number {
  const unavatarCap = Math.max(0, avatarSourceDailyLimit("unavatar") - SHARED_FILL_RESERVE);
  const microlinkCap = hasMicrolinkApiKey()
    ? RATE_LIMITS.avatarFill.limit
    : Math.max(0, avatarSourceDailyLimit("microlink") - SHARED_FILL_RESERVE);
  return Math.max(0, Math.min(unavatarCap + microlinkCap, effectiveAvatarFillLimit()));
}

/** Pause after the `strikes`-th LinkedIn refusal in a row: 30 min doubling to 6 h, or 24 h for HTTP 999. */
export function pauseMsFor(strikes: number, status?: number): number {
  if (status === 999) return DATACENTER_BLOCK_PAUSE_MS;
  return Math.min(MAX_PAUSE_MS, BASE_PAUSE_MS * 2 ** strikes);
}

/** Contact still lacks a usable own photo (so fill mode never burns quota on contacts that already have one). */
const missingOwnPhotoSql = sql`
  contacts.profile_image_source IS DISTINCT FROM 'upload'
  AND (
    contacts.profile_image_url IS NULL
    OR btrim(contacts.profile_image_url) = ''
    OR contacts.profile_image_url LIKE 'orbit:no-photo:%'
    OR contacts.profile_image_url LIKE '%static.licdn.com/aero%'
  )`;

/**
 * Slugs still to do. In normal fill mode (`refreshCutoffMs === 0`), only slugs where at least
 * one contact still lacks a usable own photo are queued (and stale shared photos are left out
 * so a miss never loops them). In full refresh mode (`refreshCutoffMs > 0`), every non-blocked
 * slug last resolved before the cutoff is included, missing first and oldest-resolved first,
 * and a miss on an existing photo keeps it while advancing `resolved_at`.
 * ponytail: linear in contacts with a slug, per batch and per admin poll; keep a per-slug
 * worklist table if contacts grow past ~100k.
 */
function pendingFrom(refreshCutoffMs = 0) {
  if (refreshCutoffMs > 0) {
    return sql`
      FROM contacts
     WHERE linkedin_slug IS NOT NULL
       AND linkedin_url ~* ${LINKEDIN_HOST_RE}
       AND ${notTourExample(contacts.source)}
       AND NOT EXISTS (
         SELECT 1 FROM linkedin_avatars la
          WHERE la.slug = contacts.linkedin_slug
            AND (la.blocked_at IS NOT NULL
                 OR la.resolved_at >= to_timestamp(${refreshCutoffMs / 1000}::double precision)))`;
  }
  return sql`
    FROM contacts
   WHERE linkedin_slug IS NOT NULL
     AND linkedin_url ~* ${LINKEDIN_HOST_RE}
     AND ${notTourExample(contacts.source)}
     AND ${missingOwnPhotoSql}
     AND NOT EXISTS (
       SELECT 1 FROM linkedin_avatars la
        WHERE la.slug = contacts.linkedin_slug
          AND (la.blocked_at IS NOT NULL
               OR la.image_url IS NOT NULL
               OR (la.next_check_at IS NOT NULL AND la.next_check_at > now())
               OR (la.next_check_at IS NULL AND la.resolved_at > now() - make_interval(days => ${AVATAR_RECHECK_DAYS}))))`;
}

async function countPendingSlugs(refreshCutoffMs = 0): Promise<number> {
  const db = await getDb();
  const r = await db.execute(sql`SELECT count(DISTINCT linkedin_slug)::int AS n ${pendingFrom(refreshCutoffMs)}`);
  return Number(rowsOf<{ n: number }>(r)[0]?.n ?? 0);
}

/** The next pending slugs: missing photos first (in refresh mode), then most-shared, then by slug. */
export async function nextPendingSlugs(limit = BATCH, refreshCutoffMs = 0): Promise<string[]> {
  const db = await getDb();
  if (refreshCutoffMs > 0) {
    const r = await db.execute(sql`
      SELECT contacts.linkedin_slug AS slug ${pendingFrom(refreshCutoffMs)}
       GROUP BY contacts.linkedin_slug
       ORDER BY
         (SELECT CASE WHEN la.image_url IS NULL THEN 0 ELSE 1 END FROM linkedin_avatars la WHERE la.slug = contacts.linkedin_slug) NULLS FIRST,
         count(*) DESC,
         contacts.linkedin_slug
       LIMIT ${limit}`);
    return rowsOf<{ slug: string }>(r).map((x) => x.slug);
  }
  const r = await db.execute(sql`
    SELECT linkedin_slug AS slug ${pendingFrom()}
     GROUP BY linkedin_slug
     ORDER BY count(*) DESC, linkedin_slug
     LIMIT ${limit}`);
  return rowsOf<{ slug: string }>(r).map((x) => x.slug);
}

type QueueStats = Record<string, number | boolean>;

/** Merge `patch` into the run's stats; returns the run's status (null: no such run). */
async function patchRun(runId: string, patch: QueueStats): Promise<string | null> {
  const db = await getDb();
  const r = await db.execute(sql`
    UPDATE cron_runs SET stats = stats || ${JSON.stringify(patch)}::jsonb
     WHERE id = ${runId} RETURNING status`);
  return rowsOf<{ status: string }>(r)[0]?.status ?? null;
}

async function closeRun(runId: string, status: "ok" | "failed", error?: string) {
  const db = await getDb();
  await db.execute(sql`
    UPDATE cron_runs
       SET status = ${status}, finished_at = now(), error = ${error ?? null},
           duration_ms = (extract(epoch from now() - started_at) * 1000)::int,
           stats = stats || '{"leaseUntil":0}'::jsonb
     WHERE id = ${runId} AND status = 'running'`);
}

/** Takes the run's lease if it is running, unleased and not paused. Returns its stats, or null. */
async function claimLease(runId: string, now: number): Promise<QueueStats | null> {
  const db = await getDb();
  const r = await db.execute(sql`
    UPDATE cron_runs SET stats = stats || ${JSON.stringify({ leaseUntil: now + LEASE_MS })}::jsonb
     WHERE id = ${runId} AND job = ${QUEUE_JOB} AND status = 'running'
       AND coalesce((stats->>'leaseUntil')::bigint, 0) < ${now}
       AND coalesce((stats->>'resumeAt')::bigint, 0) <= ${now}
     RETURNING stats`);
  return rowsOf<{ stats: QueueStats }>(r)[0]?.stats ?? null;
}

/** Which quota'd fallbacks (Unavatar, Microlink) still have room above the interactive reserve. */
async function claimFallback(): Promise<{ unavatar: boolean; microlink: boolean } | null> {
  const [unavatarLeft, microlinkLeft] = await Promise.all([
    sharedAllowanceLeft("unavatar"),
    sharedAllowanceLeft("microlink"),
  ]);
  const unavatar = unavatarLeft > SHARED_FILL_RESERVE;
  const microlink = hasMicrolinkApiKey() || microlinkLeft > SHARED_FILL_RESERVE;
  if (!unavatar && !microlink) return null;
  try {
    // Shared with the hourly fill: also caps a paid Microlink key, which skips the allowance.
    await consumeBucket("avatarFill", "daily", {
      limit: effectiveAvatarFillLimit(),
      windowSec: RATE_LIMITS.avatarFill.windowSec,
    });
    return { unavatar, microlink };
  } catch (err) {
    if (isRateLimitedError(err)) return null;
    throw err;
  }
}

/**
 * Per-tick state, persisted on the run row after every person.
 *   directOffUntil: LinkedIn refused us; ask it again after this (ms).
 *   strikes: refusals in a row, for the backoff.
 *   lastRefusal: why (`LinkedInDirectRateLimitError.status`).
 *   fallbacks: whether Unavatar/Microlink still had room this tick.
 */
type TickState = { directOffUntil: number; strikes: number; lastRefusal: number; fallbacks: boolean };

/** "blocked": nothing could be asked (LinkedIn off and fallbacks spent); the slug is left pending. */
/** "kept": refresh missed on an existing photo, so the existing photo stays and its clock advances. */
export type SlugOutcome = "found" | "missed" | "kept" | "blocked";

/**
 * One slug. LinkedIn directly while it answers; a refusal turns it off for a backoff window
 * instead of stopping the run. Then (on a miss, or with LinkedIn off) Unavatar and Microlink
 * while they have room. A real answer from either writes a row; nothing asked writes nothing.
 * In refresh mode, an existing photo is replaced on a hit and kept intact (with `resolved_at`
 * bumped) on a miss.
 */
async function resolveSlug(
  slug: string,
  st: TickState,
  opts?: { refresh?: boolean }
): Promise<SlugOutcome> {
  const refresh = Boolean(opts?.refresh);
  const existing = refresh ? await getSharedAvatar(slug) : null;
  let askedLinkedIn = false;
  if (Date.now() >= st.directOffUntil && !isLinkedInDirectRateLimited()) {
    try {
      const direct = await fetchLinkedInOgImageDirect(slug);
      askedLinkedIn = true;
      st.strikes = 0;
      if (
        direct &&
        isLinkedInProfilePhoto(direct) &&
        (await adoptPhotoIntoSharedPool(slug, direct, "linkedin_direct", { forceRefresh: refresh }))
      ) {
        return "found";
      }
    } catch (err) {
      if (!(err instanceof LinkedInDirectRateLimitError)) throw err;
      st.lastRefusal = err.status;
      st.directOffUntil = Date.now() + pauseMsFor(st.strikes, err.status);
      st.strikes += 1;
    }
  }
  if (st.fallbacks) {
    const allowed = await claimFallback();
    if (!allowed) {
      st.fallbacks = false;
    } else {
      try {
        const systemId = `system:avatar-queue:${createHash("sha256").update(slug).digest("hex").slice(0, 16)}`;
        const got = await fetchLinkedInPhoto(
          `https://www.linkedin.com/in/${slug}`,
          systemId,
          { sharedSlug: slug },
          { skipDirect: true, skipUnavatar: !allowed.unavatar, skipMicrolink: !allowed.microlink }
        );
        if (got && (await adoptSharedPhoto(slug, await getSharedAvatar(slug), got.url, got.source))) return "found";
        if (existing?.imageUrl) {
          await touchSharedAvatarChecked(slug);
          return "kept";
        }
        await upsertSharedAvatar({ slug, imageUrl: null, source: "linkedin_direct" });
        return "missed";
      } catch (err) {
        if (!(err instanceof AvatarSourceRateLimitError)) throw err;
        st.fallbacks = false;
      }
    }
  }
  if (!askedLinkedIn) return "blocked";
  if (existing?.imageUrl) {
    await touchSharedAvatarChecked(slug);
    return "kept";
  }
  // LinkedIn answered "no photo" and the fallbacks are spent: that answer stands for 30 days.
  await upsertSharedAvatar({ slug, imageUrl: null, source: "linkedin_direct" });
  return "missed";
}

export type TickResult = "not-claimed" | "paused" | "stopped" | "done" | "continue" | "failed";

/**
 * One tick of run `runId`: claim the lease, work through pending slugs with `paceMs` between
 * them until `budgetMs` runs out, then hand over to the next tick (`kick`).
 */
export async function runLinkedInPhotoQueueTick(
  runId: string,
  opts: { paceMs?: number; budgetMs?: number; kick?: (runId: string) => Promise<void> } = {}
): Promise<TickResult> {
  const paceMs = opts.paceMs ?? QUEUE_PACE_MS;
  const deadline = Date.now() + (opts.budgetMs ?? QUEUE_TICK_BUDGET_MS);
  const kick = opts.kick ?? kickLinkedInPhotoQueue;

  const claimed = await claimLease(runId, Date.now());
  if (!claimed) return "not-claimed";
  let found = Number(claimed.found ?? 0);
  let missed = Number(claimed.missed ?? 0);
  let kept = Number(claimed.kept ?? 0);
  const refreshCutoffMs = Number(claimed.refreshCutoffMs ?? 0);
  const refresh = refreshCutoffMs > 0;
  const st: TickState = {
    directOffUntil: Number(claimed.directOffUntil ?? 0),
    strikes: Number(claimed.strikes ?? 0),
    lastRefusal: Number(claimed.lastRefusal ?? 0),
    fallbacks: true,
  };
  const progress = () => ({
    found,
    missed,
    kept,
    strikes: st.strikes,
    directOffUntil: st.directOffUntil,
    lastRefusal: st.lastRefusal,
  });

  try {
    while (Date.now() < deadline) {
      const slugs = await nextPendingSlugs(BATCH, refreshCutoffMs);
      if (slugs.length === 0) {
        await patchRun(runId, progress());
        await closeRun(runId, "ok");
        return "done";
      }
      for (const slug of slugs) {
        if (Date.now() >= deadline) break;
        const outcome = await resolveSlug(slug, st, { refresh });
        if (outcome === "blocked") {
          // LinkedIn is off and today's fallback lookups are spent: wake up at most 6 h later
          // so daily fallback buckets get used promptly even while HTTP 999 parks direct for 24 h.
          const resumeAt = Math.min(
            Math.max(st.directOffUntil, Date.now() + MIN_PAUSE_MS),
            Date.now() + MAX_PAUSE_MS
          );
          await patchRun(runId, { ...progress(), resumeAt, leaseUntil: 0 });
          return "paused";
        }
        if (outcome === "found") found += 1;
        else if (outcome === "kept") kept += 1;
        else missed += 1;
        // Progress for the admin panel, and the status read that lets Stop land within a slug.
        if ((await patchRun(runId, progress())) !== "running") return "stopped";
        if (paceMs > 0) await new Promise((r) => setTimeout(r, paceMs));
      }
    }
  } catch (err) {
    if (err instanceof AvatarStorageError) {
      await closeRun(runId, "failed", "Photo storage refused a write");
      reportError(err, { where: "job.linkedin-photo-queue" });
      return "failed";
    }
    // Anything else: free the lease, and the hourly backstop picks the run up again.
    await patchRun(runId, { ...progress(), leaseUntil: 0 }).catch(() => null);
    throw err;
  }
  await patchRun(runId, { leaseUntil: 0 });
  await kick(runId);
  return "continue";
}

async function kickLinkedInPhotoQueue(runId: string): Promise<void> {
  try {
    await internalFetch("/api/avatars/linkedin-queue", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ runId }),
    });
  } catch (err) {
    reportError(err, { where: "job.linkedin-photo-queue.kick", level: "warning" });
  }
}

async function latestRun() {
  const db = await getDb();
  const [row] = await db
    .select()
    .from(cronRuns)
    .where(eq(cronRuns.job, QUEUE_JOB))
    .orderBy(desc(cronRuns.startedAt))
    .limit(1);
  return row ?? null;
}

/**
 * Reset avatar backoff/due timestamps so a deliberate full refresh re-checks every eligible
 * contact and shared-pool entry for the latest photo (never touches manual uploads or
 * OAuth address-book photos, which stay authoritative for their account).
 */
async function resetAvatarSchedulesForRefresh(): Promise<void> {
  const db = await getDb();
  await Promise.all([
    db.execute(sql`
      UPDATE contacts
         SET profile_image_due_at = NULL,
             profile_image_misses = 0
       WHERE ${notTourExample(contacts.source)}
         AND profile_image_source IS DISTINCT FROM 'upload'
         AND profile_image_source IS DISTINCT FROM 'google'
         AND profile_image_source IS DISTINCT FROM 'outlook'
         AND profile_image_source IS DISTINCT FROM 'extension'
         AND (profile_image_due_at IS NOT NULL OR profile_image_misses > 0)`),
    db.execute(sql`
      UPDATE linkedin_avatars
         SET next_check_at = NULL,
             check_misses = 0
       WHERE blocked_at IS NULL
         AND (next_check_at IS NOT NULL OR check_misses > 0)`),
    db.execute(sql`
      UPDATE email_avatars
         SET next_check_at = NULL,
             check_misses = 0
       WHERE blocked_at IS NULL
         AND (next_check_at IS NOT NULL OR check_misses > 0)`),
  ]);
}

/**
 * Starts a run, or resumes the running one now (clearing any pause). Returns its id.
 * When `refreshAll` is true, also resets backoff/due clocks, kicks free Tier 0–2 sweeps
 * across accounts, and re-checks existing non-blocked LinkedIn photos for the latest image.
 */
export async function startLinkedInPhotoQueue(
  kick: (runId: string) => Promise<void> = kickLinkedInPhotoQueue,
  opts?: { refreshAll?: boolean; trigger?: "manual" | "schedule" }
): Promise<string> {
  const refreshAll = Boolean(opts?.refreshAll);
  const trigger = opts?.trigger ?? "manual";
  const refreshCutoffMs = refreshAll ? Date.now() : 0;

  if (refreshAll) {
    await resetAvatarSchedulesForRefresh();
    const users = await usersWithFreeAvatarCandidates(50).catch(() => []);
    for (const userId of users) {
      await kickFreeAvatarSweep(userId).catch(() => null);
    }
  }

  const active = await latestRun();
  if (active?.status === "running" && !refreshAll) {
    // Resume now: also ask LinkedIn again straight away.
    await patchRun(active.id, { resumeAt: 0, directOffUntil: 0 });
    await kick(active.id);
    return active.id;
  }
  const db = await getDb();
  if (active?.status === "running" && refreshAll) {
    // Retire the in-flight run so its tick stops at the next slug instead of clobbering refresh stats.
    await db.execute(sql`
      UPDATE cron_runs
         SET status = 'partial', finished_at = now(),
             duration_ms = (extract(epoch from now() - started_at) * 1000)::int,
             stats = stats || '{"superseded":true,"leaseUntil":0}'::jsonb
       WHERE id = ${active.id} AND status = 'running'`);
  }
  const total = await countPendingSlugs(refreshCutoffMs);
  const [row] = await db
    .insert(cronRuns)
    .values({
      job: QUEUE_JOB,
      trigger,
      status: "running",
      stats: {
        refreshAll,
        refreshCutoffMs,
        total,
        found: 0,
        missed: 0,
        kept: 0,
        strikes: 0,
        directOffUntil: 0,
        lastRefusal: 0,
        resumeAt: 0,
        leaseUntil: 0,
      },
    })
    .returning();
  await kick(row.id);
  return row.id;
}

/** Admin helper: force a full refresh of all avatars (free sweeps + LinkedIn latest-photo pass). */
export async function startAvatarRefreshQueue(
  kick: (runId: string) => Promise<void> = kickLinkedInPhotoQueue
): Promise<string> {
  return startLinkedInPhotoQueue(kick, { refreshAll: true, trigger: "manual" });
}

export async function stopLinkedInPhotoQueue(): Promise<void> {
  const db = await getDb();
  await db.execute(sql`
    UPDATE cron_runs
       SET status = 'partial', finished_at = now(),
           duration_ms = (extract(epoch from now() - started_at) * 1000)::int,
           stats = stats || '{"stopped":true,"leaseUntil":0}'::jsonb
     WHERE job = ${QUEUE_JOB} AND status = 'running'`);
}

/**
 * Scheduled backstop (runs every 30 min via ops/sweep and hourly via process-stalled):
 *   1. A running queue whose pause ended, or whose chain was lost, gets kicked.
 *   2. If no queue is running, the admin did not explicitly Stop it, Blob storage is ready,
 *      and pending slugs exist, auto-start a fresh background fill run so avatars keep
 *      converging toward 100% coverage without manual clicks.
 */
export async function resumeLinkedInPhotoQueueIfDue(
  now = Date.now(),
  opts?: { kick?: (runId: string) => Promise<void> }
): Promise<boolean> {
  const kick = opts?.kick ?? kickLinkedInPhotoQueue;
  const run = await latestRun();
  if (run?.status === "running") {
    const s = run.stats ?? {};
    if (Number(s.leaseUntil ?? 0) >= now || Number(s.resumeAt ?? 0) > now) return false;
    await kick(run.id);
    return true;
  }
  if (run?.stats?.stopped === true) return false;
  if (!hasBlobStorage()) return false;
  // Kick free Tier 0–2 sweeps first so Google/Outlook/Gravatar/social photos fill before quota'd fallbacks.
  for (const pendingUser of await usersWithFreeAvatarCandidates(10).catch(() => [])) {
    await kickFreeAvatarSweep(pendingUser).catch(() => null);
  }
  if ((await countPendingSlugs()) === 0) return false;
  await startLinkedInPhotoQueue(kick, { trigger: "schedule" });
  return true;
}

export async function isLinkedInPhotoQueueRunning(): Promise<boolean> {
  return (await latestRun())?.status === "running";
}

/** "fallbacks": running, but LinkedIn is refusing us, so only Unavatar/Microlink are asked. */
export type LinkedInPhotoQueueState = "idle" | "running" | "fallbacks" | "paused" | "waiting" | "done" | "stopped" | "failed";

/** Global contact profile-picture coverage across all non-tour accounts. */
export type AvatarCoverageMetrics = {
  totalContacts: number;
  withPhoto: number;
  missingPhoto: number;
  missingWithSource: number;
  missingWithoutSource: number;
};

export type LinkedInPhotoQueueMetrics = {
  blobReady: boolean;
  /** Whether the queue runs continuously in the background (false only after an explicit Stop). */
  autoRunEnabled: boolean;
  pending: number;
  state: LinkedInPhotoQueueState;
  coverage: AvatarCoverageMetrics;
  run: {
    startedAt: string;
    mode: "fill" | "refresh";
    total: number;
    found: number;
    missed: number;
    kept: number;
    resumeAt: number | null;
    /** LinkedIn is off until then (ms), and why: its HTTP status, or 1 for an authwall. */
    directOffUntil: number | null;
    lastRefusal: number | null;
    error: string | null;
  } | null;
  /** Fallback (Unavatar + Microlink) lookups the queue may still spend today. */
  fallbackLeftToday: number;
  dailyFallbackLimit: number;
  unavatarLeftToday: number;
  microlinkLeftToday: number;
  /** Breakdown of pending slugs: brand-new vs. due miss retries vs. due stale refreshes. */
  newPending: number;
  retryPending: number;
  refreshDue: number;
  /** People per hour over the run so far, pauses included, so the estimate stays honest. */
  perHour: number | null;
  /** Estimated ms to clear `pending`, whether derived from live rate or daily fallback quota. */
  etaMs: number | null;
  etaSource: "rate" | "fallback" | null;
  finishAt: number | null;
};

export async function getLinkedInPhotoQueueMetrics(now = Date.now()): Promise<LinkedInPhotoQueueMetrics> {
  const db = await getDb();
  const run = await latestRun();
  const refreshCutoffMs = run?.status === "running" ? Number(run.stats?.refreshCutoffMs ?? 0) : 0;
  const hasAnyLookupSource = sql`(
    (${contacts.linkedinUrl} IS NOT NULL AND btrim(${contacts.linkedinUrl}) <> '')
    OR (${contacts.email} IS NOT NULL AND btrim(${contacts.email}) <> '')
    OR (${contacts.xHandle} IS NOT NULL AND btrim(${contacts.xHandle}) <> '')
    OR (${contacts.blueskyHandle} IS NOT NULL AND btrim(${contacts.blueskyHandle}) <> '')
    OR (${contacts.mastodonAcct} IS NOT NULL AND btrim(${contacts.mastodonAcct}) <> '')
    OR (${contacts.website} IS NOT NULL AND btrim(${contacts.website}) <> '')
  )`;

  const [pending, unavatar, microlink, fill, breakdown, coverageRes] = await Promise.all([
    countPendingSlugs(refreshCutoffMs),
    sharedAllowanceLeft("unavatar"),
    sharedAllowanceLeft("microlink"),
    avatarFillLeft(),
    db.execute(sql`
      SELECT
        count(DISTINCT CASE WHEN la.slug IS NULL THEN contacts.linkedin_slug END)::int AS new_pending,
        count(DISTINCT CASE WHEN la.slug IS NOT NULL AND la.image_url IS NULL AND la.blocked_at IS NULL AND (la.next_check_at IS NULL OR la.next_check_at <= now()) THEN contacts.linkedin_slug END)::int AS retry_pending,
        count(DISTINCT CASE WHEN la.slug IS NOT NULL AND la.image_url IS NOT NULL AND la.blocked_at IS NULL AND la.next_check_at IS NOT NULL AND la.next_check_at <= now() THEN contacts.linkedin_slug END)::int AS refresh_due
      FROM contacts
      LEFT JOIN linkedin_avatars la ON la.slug = contacts.linkedin_slug
      WHERE contacts.linkedin_slug IS NOT NULL
        AND contacts.linkedin_url ~* ${LINKEDIN_HOST_RE}
        AND ${notTourExample(contacts.source)}
        AND ${missingOwnPhotoSql}
    `),
    db.execute(sql`
      SELECT
        count(*)::int AS total_contacts,
        count(*) FILTER (WHERE ${clientAvatarUrlSql} IS NOT NULL)::int AS with_photo,
        count(*) FILTER (WHERE ${clientAvatarUrlSql} IS NULL AND ${hasAnyLookupSource})::int AS missing_with_source
      FROM contacts
      WHERE ${notTourExample(contacts.source)}
    `),
  ]);
  const counts = rowsOf<{ new_pending: number; retry_pending: number; refresh_due: number }>(breakdown)[0];
  const newPending = Number(counts?.new_pending ?? 0);
  const retryPending = Number(counts?.retry_pending ?? 0);
  const refreshDue = Number(counts?.refresh_due ?? 0);
  const covRow = rowsOf<{ total_contacts: number; with_photo: number; missing_with_source: number }>(coverageRes)[0];
  const totalContacts = Number(covRow?.total_contacts ?? 0);
  const withPhoto = Number(covRow?.with_photo ?? 0);
  const missingPhoto = Math.max(0, totalContacts - withPhoto);
  const missingWithSource = Number(covRow?.missing_with_source ?? 0);
  const coverage: AvatarCoverageMetrics = {
    totalContacts,
    withPhoto,
    missingPhoto,
    missingWithSource,
    missingWithoutSource: Math.max(0, missingPhoto - missingWithSource),
  };
  const blobReady = hasBlobStorage();
  const dailyFallbackLimit = dailyFallbackCapacity();
  const unavatarLeftToday = Math.max(0, unavatar - SHARED_FILL_RESERVE);
  const microlinkLeftToday = Math.max(0, microlink - SHARED_FILL_RESERVE);
  // Total remaining capacity across both independent sources, capped by the daily fill cap.
  const fallbackLeftToday = Math.max(0, Math.min(unavatarLeftToday + microlinkLeftToday, fill));
  if (!run) {
    const idleEtaMs =
      pending > 0 && dailyFallbackLimit > 0 ? (pending / dailyFallbackLimit) * 86_400_000 : null;
    return {
      blobReady,
      autoRunEnabled: true,
      pending,
      state: "idle",
      coverage,
      run: null,
      fallbackLeftToday,
      dailyFallbackLimit,
      unavatarLeftToday,
      microlinkLeftToday,
      newPending,
      retryPending,
      refreshDue,
      perHour: null,
      etaMs: idleEtaMs,
      etaSource: idleEtaMs ? "fallback" : null,
      finishAt: idleEtaMs ? now + idleEtaMs : null,
    };
  }

  const s = run.stats ?? {};
  const found = Number(s.found ?? 0);
  const missed = Number(s.missed ?? 0);
  const kept = Number(s.kept ?? 0);
  const mode: "fill" | "refresh" = s.refreshAll === true || Number(s.refreshCutoffMs ?? 0) > 0 ? "refresh" : "fill";
  const resumeAt = Number(s.resumeAt ?? 0);
  const directOffUntil = Number(s.directOffUntil ?? 0);
  const lastRefusal = Number(s.lastRefusal ?? 0);
  const state: LinkedInPhotoQueueState =
    run.status === "running"
      ? resumeAt > now
        ? "paused"
        : Number(s.leaseUntil ?? 0) >= now
          ? directOffUntil > now
            ? "fallbacks"
            : "running"
          : "waiting"
      : run.status === "ok"
        ? "done"
        : run.status === "failed"
          ? "failed"
          : "stopped";

  const elapsedMs = (run.finishedAt?.getTime() ?? now) - run.startedAt.getTime();
  const done = found + missed + kept;
  const perHour = done > 0 && elapsedMs > 60_000 ? (done / elapsedMs) * 3_600_000 : null;
  const directPaused = directOffUntil > now || state === "paused";
  const etaSource: "rate" | "fallback" | null =
    pending > 0 && run.status === "running"
      ? directPaused
        ? dailyFallbackLimit > 0
          ? "fallback"
          : null
        : perHour
          ? "rate"
          : dailyFallbackLimit > 0
            ? "fallback"
            : null
      : null;
  const etaMs =
    etaSource === "rate" && perHour
      ? (pending / perHour) * 3_600_000
      : etaSource === "fallback" && dailyFallbackLimit > 0
        ? (pending / dailyFallbackLimit) * 86_400_000
        : null;

  return {
    blobReady,
    autoRunEnabled: s.stopped !== true,
    pending,
    state,
    coverage,
    run: {
      startedAt: run.startedAt.toISOString(),
      mode,
      total: Number(s.total ?? 0),
      found,
      missed,
      kept,
      resumeAt: resumeAt > now ? resumeAt : null,
      directOffUntil: directOffUntil > now ? directOffUntil : null,
      lastRefusal: lastRefusal || null,
      error: run.error,
    },
    fallbackLeftToday,
    dailyFallbackLimit,
    unavatarLeftToday,
    microlinkLeftToday,
    newPending,
    retryPending,
    refreshDue,
    perHour,
    etaMs,
    etaSource,
    finishAt: etaMs ? now + etaMs : null,
  };
}
