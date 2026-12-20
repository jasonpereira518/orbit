/**
 * Upkeep of the shared LinkedIn photo pool (`linkedin_avatars`): seeding slugs whose contact
 * already shows an Unavatar photo (seed script, by a fresh public lookup), filling the most-shared slugs a little each hour, and
 * removing rows once no contact in any account carries the slug. The email pool
 * (`email_avatars`) is filled and swept the same way, keyed by address hash.
 */
import { createHash } from "node:crypto";
import { and, isNull, sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { emailAvatars, linkedinAvatars, rateLimitBuckets } from "@/db/schema";
import { deleteSharedAvatarBlob } from "@/lib/avatar-blob";
import {
  AvatarSourceRateLimitError,
  avatarSourceDailyLimit,
  downloadAndPersistSharedAvatar,
  hasBlobStorage,
} from "@/lib/contact-avatar";
import { LINKEDIN_HOST_RE, emailAvatarKeySql } from "@/lib/contact-avatar-sql";
import { RATE_LIMITS, consumeBucket, isRateLimitedError } from "@/lib/rate-limit";
import { AVATAR_POOL_FILL_INTERACTIVE_RESERVE } from "@/lib/avatar-schedule";
import {
  adoptSharedPhoto,
  getSharedAvatar,
  poolGravatarPhoto,
  resolveLinkedInPhotoCached,
} from "@/lib/shared-avatars";

/** Slugs resolved per hourly run. The shared Unavatar/Microlink allowance is the real cap. */
const SHARED_AVATAR_FILL_PER_RUN = 20;
/** Rows removed per statement, and statements per run. */
export const SHARED_AVATAR_SWEEP_BATCH = 200;
const SWEEP_MAX_BATCHES = 10;
/** `sharedEmailKey`'s printable-ASCII rule in SQL, so the fill never picks a key JS refuses. */
const SHAREABLE_EMAIL_SQL = "^[!-~]+@[!-~]+$";
/** The fill stops a source while its app-wide allowance has at most this left (interactive reserve). */
export const SHARED_FILL_RESERVE = AVATAR_POOL_FILL_INTERACTIVE_RESERVE;
/** Wall-clock ceiling on one fill run. */
export const SHARED_FILL_BUDGET_MS = 20_000;

/**
 * Whether a contact's stored photo URL provably came from a public lookup: Unavatar's LinkedIn
 * endpoint. A media.licdn.com URL is NOT: it may be an extension capture from before photo
 * provenance existed, and captures stay with their account. Blob, data:, Google, Outlook and
 * everything else is null too.
 */
export function provablePublicPhotoSource(url: string | null | undefined): "unavatar" | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname === "unavatar.io" && u.pathname.startsWith("/linkedin/")
      ? "unavatar"
      : null;
  } catch {
    return null;
  }
}

export type SeedOutcome = "promoted" | "not-provable" | "blocked" | "already" | "no-image";

/**
 * Pool `slug` when a contact's photo `url` shows Unavatar had one: a fresh Unavatar lookup by
 * the slug (never the stored URL) is stored as our own copy. `dryRun` classifies without
 * downloading or writing.
 */
export async function seedSharedAvatar(slug: string, url: string, dryRun = false): Promise<SeedOutcome> {
  if (!provablePublicPhotoSource(url)) return "not-provable";
  const row = await getSharedAvatar(slug);
  if (row?.blockedAt) return "blocked";
  if (row?.imageUrl) return "already";
  if (dryRun) return "promoted";
  // Unavatar serves an SVG placeholder for misses; the download refuses vectors.
  const from = `https://unavatar.io/linkedin/${encodeURIComponent(slug)}?fallback=false`;
  const stored = await downloadAndPersistSharedAvatar(slug, from);
  if (!stored) return "no-image";
  return (await adoptSharedPhoto(slug, row, stored, "unavatar")) ? "promoted" : "blocked";
}

/** What is left in a `consumeBucket(scope, key)` bucket's current window, without spending any. */
async function bucketLeft(bucket: string, policy: { limit: number; windowSec: number }): Promise<number> {
  const db = await getDb();
  const [b] = await db.select().from(rateLimitBuckets).where(sql`${rateLimitBuckets.bucket} = ${bucket}`);
  if (!b || Date.now() - b.windowStartedAt.getTime() > policy.windowSec * 1000) return policy.limit;
  return policy.limit - b.count;
}

/** Lookups left today in an app-wide source allowance (`consumeBucket`'s window rule). */
export function sharedAllowanceLeft(source: "unavatar" | "microlink"): Promise<number> {
  return bucketLeft(`avatarSource.shared:${source}`, {
    limit: avatarSourceDailyLimit(source),
    windowSec: RATE_LIMITS.avatarSourceShared.windowSec,
  });
}

/** Lookups left today under the background fill's own daily cap (`avatarFill`). */
export function avatarFillLeft(): Promise<number> {
  return bucketLeft("avatarFill:daily", RATE_LIMITS.avatarFill);
}

/**
 * Resolve up to `limit` slugs that have no pool row, most-shared first (contacts across all
 * accounts). Never takes an app-wide source allowance below {@link SHARED_FILL_RESERVE}, which
 * is left for interactive lookups, has its own daily cap and a time budget, and stops at the first
 * deferral of any kind. Each lookup is charged to its own system id: the per-user daily slice
 * protects users from each other and this is not a user.
 * ponytail: the candidate query is linear in contacts that carry a slug, once an hour; if
 * that table gets large, keep a per-slug count (or a worklist table) updated on write.
 */
export async function fillSharedAvatars(
  limit = SHARED_AVATAR_FILL_PER_RUN
): Promise<{ found: number; missed: number; deferred: boolean }> {
  const out = { found: 0, missed: 0, deferred: false };
  if (!hasBlobStorage()) return out;
  const db = await getDb();

  // Priority A: never-tried slugs, multi-account first, interleaved round-robin across users
  // so one large import never starves smaller accounts.
  const passA = await db.execute(sql`
    WITH slug_owners AS (
      SELECT c.linkedin_slug AS slug,
             count(DISTINCT c.user_id)::int AS owner_count,
             min(c.user_id) AS primary_user,
             min(CASE c.closeness_tier WHEN 'inner' THEN 0 WHEN 'close' THEN 1 WHEN 'warm' THEN 2 WHEN 'dormant' THEN 3 ELSE 4 END) AS tier_rank
        FROM contacts c
       WHERE c.linkedin_slug IS NOT NULL
         AND c.linkedin_url ~* ${LINKEDIN_HOST_RE}
         AND NOT EXISTS (SELECT 1 FROM linkedin_avatars la WHERE la.slug = c.linkedin_slug)
       GROUP BY c.linkedin_slug
    ),
    ranked AS (
      SELECT slug, owner_count, tier_rank,
             row_number() OVER (PARTITION BY primary_user ORDER BY owner_count DESC, tier_rank ASC, slug ASC) AS user_turn
        FROM slug_owners
    )
    SELECT slug, owner_count
      FROM ranked
     ORDER BY CASE WHEN owner_count >= 2 THEN 0 ELSE 1 END,
              owner_count DESC,
              user_turn ASC,
              tier_rank ASC,
              slug ASC
     LIMIT ${limit}
  `);
  let linkedInCandidates = rowsOf<{ slug: string; owner_count: number }>(passA);

  // Priority B: due negative retries (lowest miss count & most-shared first).
  if (linkedInCandidates.length < limit) {
    const remaining = limit - linkedInCandidates.length;
    const passB = await db.execute(sql`
      SELECT la.slug, count(DISTINCT c.user_id)::int AS owner_count
        FROM linkedin_avatars la
        JOIN contacts c ON c.linkedin_slug = la.slug AND c.linkedin_url ~* ${LINKEDIN_HOST_RE}
       WHERE la.blocked_at IS NULL
         AND la.image_url IS NULL
         AND (la.next_check_at IS NULL OR la.next_check_at <= now())
       GROUP BY la.slug, la.check_misses, la.next_check_at
       ORDER BY la.check_misses ASC, owner_count DESC, la.next_check_at ASC NULLS FIRST, la.slug ASC
       LIMIT ${remaining}
    `);
    linkedInCandidates = [...linkedInCandidates, ...rowsOf<{ slug: string; owner_count: number }>(passB)];
  }

  // Priority C: due stale refreshes — ONLY when no new empty slugs or due retries exist.
  if (linkedInCandidates.length === 0) {
    const passC = await db.execute(sql`
      SELECT la.slug, count(DISTINCT c.user_id)::int AS owner_count
        FROM linkedin_avatars la
        JOIN contacts c ON c.linkedin_slug = la.slug AND c.linkedin_url ~* ${LINKEDIN_HOST_RE}
       WHERE la.blocked_at IS NULL
         AND la.image_url IS NOT NULL
         AND la.next_check_at IS NOT NULL
         AND la.next_check_at <= now()
       GROUP BY la.slug, la.next_check_at
       ORDER BY owner_count DESC, la.next_check_at ASC, la.slug ASC
       LIMIT ${limit}
    `);
    linkedInCandidates = rowsOf<{ slug: string; owner_count: number }>(passC);
  }

  const deadline = Date.now() + SHARED_FILL_BUDGET_MS;
  for (const { slug, owner_count } of linkedInCandidates) {
    if (Date.now() > deadline) break;
    try {
      // Independent per-source checks: exhausting Microlink must NOT halt Unavatar (or vice versa).
      const [unavatarLeft, microlinkLeft] = await Promise.all([
        sharedAllowanceLeft("unavatar"),
        sharedAllowanceLeft("microlink"),
      ]);
      const unavatarOk = unavatarLeft > SHARED_FILL_RESERVE;
      const microlinkOk =
        Boolean(process.env.MICROLINK_API_KEY?.trim()) || microlinkLeft > SHARED_FILL_RESERVE;
      if (!unavatarOk && !microlinkOk) {
        out.deferred = true;
        break;
      }
      await consumeBucket("avatarFill", "daily", RATE_LIMITS.avatarFill);
      const got = await resolveLinkedInPhotoCached(
        `shared:${slug}`,
        `https://www.linkedin.com/in/${slug}`,
        // Hashed: the id becomes part of a bucket key, and a slug is user-controlled text.
        `system:avatar-fill:${createHash("sha256").update(slug).digest("hex").slice(0, 16)}`,
        {
          skipUnavatar: !unavatarOk,
          skipMicrolink: !microlinkOk,
          ownerCount: owner_count,
        }
      );
      if (got) out.found += 1;
      else out.missed += 1;
    } catch (err) {
      if (!(err instanceof AvatarSourceRateLimitError || isRateLimitedError(err))) throw err;
      out.deferred = true;
      break;
    }
  }

  // The email pool: Gravatar/Libravatar are free and unmetered, so fill a larger batch independently.
  const emailLimit = Math.max(limit, 100);
  const emails = await db.execute(sql`
    SELECT ${emailAvatarKeySql} AS key
      FROM contacts
     WHERE contacts.email IS NOT NULL
       AND btrim(contacts.email) ~ ${SHAREABLE_EMAIL_SQL}
       AND NOT EXISTS (SELECT 1 FROM email_avatars ea WHERE ea.email_hash = ${emailAvatarKeySql})
     GROUP BY 1
     ORDER BY count(DISTINCT user_id) DESC, count(*) DESC, 1
     LIMIT ${emailLimit}
  `);
  for (const { key } of rowsOf<{ key: string }>(emails)) {
    if (Date.now() > deadline) break;
    if (await poolGravatarPhoto(key, null)) out.found += 1;
    else out.missed += 1;
  }
  return out;
}


/**
 * Delete pool rows no contact in any account refers to any more (blocked rows stay: they
 * hold no image and keep the slug from being fetched again). The row goes first, in one
 * statement that re-checks for contacts as of its own snapshot (a contact inserted by a
 * concurrent transaction can still lose its photo until the next lookup re-fills it); the
 * object is deleted after, best-effort. Returns rows removed.
 */
export async function sweepOrphanedSharedAvatars(): Promise<number> {
  return (await sweepLinkedInPool()) + (await sweepEmailPool());
}

async function sweepLinkedInPool(): Promise<number> {
  const db = await getDb();
  const orphan = sql`blocked_at IS NULL AND NOT EXISTS (SELECT 1 FROM contacts c WHERE c.linkedin_slug = linkedin_avatars.slug)`;
  let removed = 0;
  for (let i = 0; i < SWEEP_MAX_BATCHES; i++) {
    const gone = await db
      .delete(linkedinAvatars)
      .where(
        and(
          isNull(linkedinAvatars.blockedAt),
          sql`${orphan} AND linkedin_avatars.slug IN (SELECT slug FROM linkedin_avatars WHERE ${orphan} LIMIT ${SHARED_AVATAR_SWEEP_BATCH})`
        )
      )
      .returning();
    for (const g of gone) await deleteSharedAvatarBlob(g.imageUrl);
    removed += gone.length;
    if (gone.length < SHARED_AVATAR_SWEEP_BATCH) break;
  }
  return removed;
}

/**
 * The email pool's sweep, same rules. The NOT EXISTS hashes every contact's address once per
 * statement (a hash anti-join), not once per pool row.
 * ponytail: linear in contacts with an email, hourly; store the hash on contacts if it grows.
 */
async function sweepEmailPool(): Promise<number> {
  const db = await getDb();
  const orphan = sql`blocked_at IS NULL AND NOT EXISTS (SELECT 1 FROM contacts WHERE contacts.email IS NOT NULL AND ${emailAvatarKeySql} = email_avatars.email_hash)`;
  let removed = 0;
  for (let i = 0; i < SWEEP_MAX_BATCHES; i++) {
    const gone = await db
      .delete(emailAvatars)
      .where(
        and(
          isNull(emailAvatars.blockedAt),
          sql`${orphan} AND email_avatars.email_hash IN (SELECT email_hash FROM email_avatars WHERE ${orphan} LIMIT ${SHARED_AVATAR_SWEEP_BATCH})`
        )
      )
      .returning();
    for (const g of gone) await deleteSharedAvatarBlob(g.imageUrl);
    removed += gone.length;
    if (gone.length < SHARED_AVATAR_SWEEP_BATCH) break;
  }
  return removed;
}
