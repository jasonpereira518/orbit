import { and, desc, eq, gt, inArray, lte, or, sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { cloudNoteFiles, cloudNoteSources, userSettings } from "@/db/schema";
import {
  cloudAccessToken,
  CloudCursorExpiredError,
  listChanges,
  listRecentFiles,
  readFileText,
  startChangeCursor,
  type CloudCtx,
  type CloudFile,
  type CloudProvider,
} from "@/lib/cloud-files";
import { classifyNoteDoc, HEAD_CHARS, type NoteVerdict } from "@/lib/cloud-notes/detect";
import { extractCloudFiles, startCaptureRuns } from "@/lib/cloud-notes/extract";
import { openEngines, type Engines } from "@/lib/decisions/engine";
import { decideNoteDocs } from "@/lib/decisions/notes";
import { DriveRateLimitedError } from "@/lib/drive";
import { ReauthRequiredError, storedWords } from "@/lib/errors";
import { triageName } from "@/lib/imports/drive-triage";

/**
 * The cloud-notes pass: for each watched drive that is due, read what changed since last time,
 * keep the docs that look like meeting notes as `found` rows, and — when the person turned on
 * auto-extract — queue the new ones as capture jobs to review.
 *
 * The first pass on a drive looks back 30 days (`from_backfill`). Auto-extract never runs on
 * that backlog: the person is offered it once, as one prompt.
 */

export const SCAN_EVERY_MS = 30 * 60_000;
export const BACKFILL_DAYS = 30;
/** Docs whose first lines are read per drive per pass. */
export const MAX_READS = 25;
/** Change pages followed per drive per pass (25 changes each). */
const MAX_CHANGE_PAGES = 4;
/**
 * New docs auto-extracted per drive per pass — each is a full capture parse on the person's
 * AI. ponytail: a flat cap, not the managed pool's background floor; if auto-extract spend
 * shows up in the credit reports, give capture's parse a background twin and route these through it.
 */
export const MAX_AUTO_EXTRACT = 5;
/**
 * How long a doc must go without an edit before it is auto-extracted. A doc is extracted once,
 * so taking one mid-meeting kept the first half of the notes and lost the rest.
 */
const SETTLE_MS = 15 * 60_000;
const LEASE_MS = 4 * 60_000;
const RETRY_AFTER_ERROR_MS = 60 * 60_000;
const RETRY_AFTER_REAUTH_MS = 24 * 60 * 60_000;

const COULDNT_CHECK = "Couldn’t check this drive — will try again";
/** All that `gmail.ts`, `outlook.ts`, `drive.ts` and `cloud-files.ts` say when only a new sign-in helps. */
const RECONNECT = new Set([
  "Gmail session expired — reconnect",
  "Outlook session expired — reconnect",
  "Google Drive refused Orbit’s access — reconnect Google",
  "Google Drive needs permission to list your Docs — reconnect Google",
  "OneDrive refused Orbit’s access — reconnect Microsoft",
  "OneDrive needs permission to read your files — reconnect Microsoft",
]);

/**
 * What a person reads of a source's `lastError`. Decided when it is read, by the whole sentence, so
 * that nothing else a row may hold is ever shown, whoever wrote it there.
 */
export function scanErrorWords(lastError: string | null | undefined): string | null {
  const words = storedWords(lastError);
  return words && (RECONNECT.has(words) ? words : COULDNT_CHECK);
}

export type ScanDeps = {
  now?: Date;
  /** The provider context — injectable so the smoke drives canned responses. */
  ctxFor?: (userId: string, provider: CloudProvider) => Promise<CloudCtx>;
  engines?: (userId: string) => Promise<Engines>;
  /** Start the queued capture jobs. Defaults to kicking the internal run route. */
  startRuns?: (jobIds: string[]) => Promise<void>;
};

export type SourceScanResult = { found: number; autoExtracted: number; read: number };

type Candidate = { file: CloudFile; verdict: NoteVerdict; head: string };

async function defaultCtx(userId: string, provider: CloudProvider): Promise<CloudCtx> {
  return { token: await cloudAccessToken(userId, provider) };
}

/** Scan one drive now. Throws only on a database failure; a provider failure is recorded on the source. */
export async function scanSource(userId: string, provider: CloudProvider, deps: ScanDeps = {}): Promise<SourceScanResult> {
  const now = deps.now ?? new Date();
  const db = await getDb();
  const source = await db.query.cloudNoteSources.findFirst({
    where: and(eq(cloudNoteSources.userId, userId), eq(cloudNoteSources.provider, provider)),
  });
  if (!source) return { found: 0, autoExtracted: 0, read: 0 };

  try {
    const ctx = await (deps.ctxFor ?? defaultCtx)(userId, provider);

    // 1. What to look at: the last 30 days on the first pass, the changes since the cursor after.
    let files: CloudFile[];
    let cursor: string;
    let fromBackfill = !source.backfilledAt;
    const lookBack = async () => {
      const since = new Date(now.getTime() - BACKFILL_DAYS * 24 * 60 * 60_000);
      return (await listRecentFiles(ctx, provider, { since, pageSize: 50 })).files;
    };
    if (fromBackfill) {
      // The "from now on" cursor first, so nothing edited during the look-back is missed.
      cursor = source.cursor ?? (await startChangeCursor(ctx, provider));
      files = await lookBack();
    } else {
      cursor = source.cursor ?? (await startChangeCursor(ctx, provider));
      files = [];
      try {
        for (let page = 0; page < MAX_CHANGE_PAGES; page++) {
          const res = await listChanges(ctx, provider, cursor);
          files.push(...res.files);
          cursor = res.cursor;
          if (res.done) break;
        }
      } catch (err) {
        // A dead cursor (OneDrive 410 resyncRequired, Drive invalid pageToken) used to be
        // kept and replayed every hour, so the drive was never scanned again. Start over
        // exactly as a first pass does: a fresh cursor, then the 30-day look-back. Docs
        // already filed are skipped below by `cloud_note_files`, and the look-back counts as
        // backlog, so auto-extract does not fire on a window the person never asked about.
        if (!(err instanceof CloudCursorExpiredError)) throw err;
        cursor = await startChangeCursor(ctx, provider);
        files = await lookBack();
        fromBackfill = true;
      }
    }

    // 2. Only docs Orbit has never filed — found, extracted and dismissed all stay put.
    const byId = new Map(files.map((f) => [f.id, f]));
    const ids = [...byId.keys()];
    const known = ids.length
      ? await db
          .select({ id: cloudNoteFiles.id, fileId: cloudNoteFiles.fileId, status: cloudNoteFiles.status, modifiedAt: cloudNoteFiles.modifiedAt })
          .from(cloudNoteFiles)
          .where(and(eq(cloudNoteFiles.userId, userId), eq(cloudNoteFiles.provider, provider), inArray(cloudNoteFiles.fileId, ids)))
      : [];
    const knownIds = new Set(known.map((k) => k.fileId));
    // One still waiting that was edited again: note when, so step 6 waits for the edits to stop.
    for (const row of known) {
      const modifiedAt = new Date(byId.get(row.fileId)!.modifiedTime);
      if (row.status !== "found" || !(modifiedAt.getTime() > (row.modifiedAt?.getTime() ?? 0))) continue;
      await db.update(cloudNoteFiles).set({ modifiedAt }).where(eq(cloudNoteFiles.id, row.id));
    }
    const fresh = [...byId.values()]
      .filter((f) => !knownIds.has(f.id))
      .sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime));

    // 3. Classify. A name that rules the doc out is never opened; past the read cap, only a
    //    name that says notes is kept (ponytail: the rest of a huge change burst is dropped,
    //    not queued — raise MAX_READS if real drives hit it).
    const candidates: Candidate[] = [];
    let read = 0;
    let rateLimited = false;
    for (const file of fresh) {
      const name = triageName(file.name);
      if (name.verdict === "no" && name.why !== "The name gives nothing to go on") continue;
      if (read >= MAX_READS) {
        if (name.verdict === "yes") candidates.push({ file, verdict: { verdict: "yes", reason: name.why }, head: "" });
        continue;
      }
      read++;
      let head: string;
      try {
        head = (await readFileText(ctx, provider, file)).slice(0, HEAD_CHARS);
      } catch (err) {
        if (err instanceof ReauthRequiredError) throw err;
        if (err instanceof DriveRateLimitedError) {
          // Every read after this one would be refused too. Keep what was read, and hold the
          // cursor below so the next pass is offered the rest again.
          rateLimited = true;
          break;
        }
        continue; // gone, too big, or unreadable: not notes Orbit can extract anyway
      }
      const verdict = classifyNoteDoc({ name: file.name, head });
      if (verdict.verdict !== "no") candidates.push({ file, verdict, head });
    }

    // 4. The maybes go to the decision engine; without one, the rules' fallback stands.
    const maybes = candidates.filter((c) => c.verdict.verdict === "maybe");
    const decidedBy = new Map<string, "rules" | "decision">();
    let keep = candidates.filter((c) => c.verdict.verdict === "yes");
    if (maybes.length) {
      const engines = await (deps.engines ?? ((id: string) => openEngines(id, { llm: true })))(userId);
      const answers = await decideNoteDocs(engines, maybes.map((m) => ({ name: m.file.name, head: m.head })));
      maybes.forEach((m, i) => {
        const a = answers[i];
        const offer = a?.offer ?? m.verdict.offerWithoutEngine === true;
        if (!offer) return;
        if (a && a.offer !== null) decidedBy.set(m.file.id, "decision");
        keep = [...keep, m];
      });
    }

    // 5. File them.
    const inserted = keep.length
      ? await db
          .insert(cloudNoteFiles)
          .values(
            keep.map((c) => ({
              userId,
              provider,
              fileId: c.file.id,
              name: c.file.name.slice(0, 300),
              webUrl: c.file.webUrl,
              modifiedAt: new Date(c.file.modifiedTime),
              status: "found" as const,
              reason: c.verdict.reason,
              detectedBy: decidedBy.get(c.file.id) ?? ("rules" as const),
              fromBackfill: fromBackfill ? 1 : 0,
            })),
          )
          .onConflictDoNothing()
          .returning()
      : [];

    // 6. Auto-extract the new ones, never the backlog, once nobody is typing in them any more:
    //    this pass's, and those an earlier pass left because they were still being edited.
    let autoExtracted = 0;
    let retryExtract = false;
    if (!fromBackfill && !rateLimited) {
      const settings = await db.query.userSettings.findFirst({
        where: eq(userSettings.userId, userId),
        columns: { cloudNotesAutoExtract: true },
      });
      if (settings?.cloudNotesAutoExtract === 1) {
        const insertedIds = inserted.map((r) => r.id);
        const stillEditedLastTime = source.lastScanAt
          ? gt(cloudNoteFiles.modifiedAt, new Date(source.lastScanAt.getTime() - SETTLE_MS))
          : undefined;
        const ready = or(insertedIds.length ? inArray(cloudNoteFiles.id, insertedIds) : undefined, stillEditedLastTime);
        const picks = ready
          ? await db
              .select()
              .from(cloudNoteFiles)
              .where(
                and(
                  eq(cloudNoteFiles.userId, userId),
                  eq(cloudNoteFiles.provider, provider),
                  eq(cloudNoteFiles.status, "found"),
                  eq(cloudNoteFiles.fromBackfill, 0),
                  lte(cloudNoteFiles.modifiedAt, new Date(now.getTime() - SETTLE_MS)),
                  ready,
                ),
              )
              .orderBy(desc(cloudNoteFiles.modifiedAt))
              .limit(MAX_AUTO_EXTRACT)
          : [];
        const files = picks.map((r) => ({ id: r.fileId, name: r.name }));
        const result = files.length
          ? await extractCloudFiles(userId, { provider, files, batchGroupId: crypto.randomUUID() }, { ctx }).catch(() => null)
          : null;
        if (result) {
          retryExtract = result.rateLimited === true;
          autoExtracted = result.queued.length;
          if (result.queued.length) await (deps.startRuns ?? startCaptureRuns)(result.queued.map((q) => q.jobId));
        }
      }
    }

    await db
      .update(cloudNoteSources)
      .set({
        cursor: rateLimited ? (source.cursor ?? cursor) : cursor,
        backfilledAt: source.backfilledAt ?? (rateLimited ? null : now),
        // Step 6 looks back from here, so docs it could not read keep their place too.
        lastScanAt: (rateLimited || retryExtract) && source.lastScanAt ? source.lastScanAt : now,
        nextScanAt: new Date(now.getTime() + SCAN_EVERY_MS),
        leaseUntil: null,
        lastError: null,
      })
      .where(and(eq(cloudNoteSources.userId, userId), eq(cloudNoteSources.provider, provider)));
    return { found: inserted.length, autoExtracted, read };
  } catch (err) {
    const reauth = err instanceof ReauthRequiredError;
    await db
      .update(cloudNoteSources)
      .set({
        leaseUntil: null,
        lastError: reauth ? err.message : COULDNT_CHECK,
        nextScanAt: new Date(now.getTime() + (reauth ? RETRY_AFTER_REAUTH_MS : RETRY_AFTER_ERROR_MS)),
      })
      .where(and(eq(cloudNoteSources.userId, userId), eq(cloudNoteSources.provider, provider)));
    if (reauth) return { found: 0, autoExtracted: 0, read: 0 };
    throw err;
  }
}

/** Whether any drive is due: the same predicate `claimDueSources` claims by. */
export async function hasDueSources(now: Date): Promise<boolean> {
  const db = await getDb();
  return (
    rowsOf(
      await db.execute(sql`
        SELECT 1 FROM cloud_note_sources
         WHERE next_scan_at <= ${now} AND (lease_until IS NULL OR lease_until < ${now})
         LIMIT 1
      `),
    ).length > 0
  );
}

/** Claim due drives — the lease stops two overlapping cron runs scanning one drive twice. */
export async function claimDueSources(limit: number, now: Date): Promise<Array<{ userId: string; provider: CloudProvider }>> {
  const db = await getDb();
  const lease = new Date(now.getTime() + LEASE_MS);
  const rows = rowsOf<{ user_id: string; provider: CloudProvider }>(
    await db.execute(sql`
      UPDATE cloud_note_sources SET lease_until = ${lease}
       WHERE (user_id, provider) IN (
         SELECT user_id, provider FROM cloud_note_sources
          WHERE next_scan_at <= ${now}
            AND (lease_until IS NULL OR lease_until < ${now})
          ORDER BY next_scan_at
          LIMIT ${limit})
      RETURNING user_id, provider
    `),
  );
  return rows.map((r) => ({ userId: r.user_id, provider: r.provider }));
}

export type CloudNotesPassStats = { claimed: number; scanned: number; failed: number; found: number; autoExtracted: number; budgetExhausted: boolean; claimFull: boolean };

const CLAIM_LIMIT = 20;
const PASS_BUDGET_MS = 240_000;

/** The cron pass: claim due drives in batches until none are due or the budget is spent. */
export async function runCloudNotesPass(deps: ScanDeps = {}): Promise<CloudNotesPassStats> {
  const started = Date.now();
  const stats: CloudNotesPassStats = { claimed: 0, scanned: 0, failed: 0, found: 0, autoExtracted: 0, budgetExhausted: false, claimFull: false };
  while (true) {
    if (Date.now() - started > PASS_BUDGET_MS) {
      stats.budgetExhausted = true;
      break;
    }
    const claimed = await claimDueSources(CLAIM_LIMIT, deps.now ?? new Date());
    stats.claimed += claimed.length;
    stats.claimFull = claimed.length === CLAIM_LIMIT;
    if (claimed.length === 0) break;
    // Four drives at a time: each is mostly waiting on its provider.
    const queue = [...claimed];
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          try {
            const r = await scanSource(next.userId, next.provider, deps);
            stats.scanned++;
            stats.found += r.found;
            stats.autoExtracted += r.autoExtracted;
          } catch {
            stats.failed++;
          }
        }
      }),
    );
    if (!stats.claimFull) break;
  }
  return stats;
}

/** Opening the app re-checks a drive whose last scan is at least this old. */
export const OPEN_RESCAN_MS = 60 * 60_000;

/**
 * Claim this person's drives not scanned in the last hour — the same lease as the cron, so an
 * app open and a cron run never scan one drive at once. A drive parked on a dead grant stays
 * parked until its retry time: opening the app cannot fix a revoked permission.
 */
export async function claimStaleSourcesForUser(userId: string, now: Date): Promise<CloudProvider[]> {
  const db = await getDb();
  const lease = new Date(now.getTime() + LEASE_MS);
  const staleBefore = new Date(now.getTime() - OPEN_RESCAN_MS);
  const rows = rowsOf<{ provider: CloudProvider }>(
    await db.execute(sql`
      UPDATE cloud_note_sources SET lease_until = ${lease}
       WHERE user_id = ${userId}
         AND (last_scan_at IS NULL OR last_scan_at <= ${staleBefore})
         AND (lease_until IS NULL OR lease_until < ${now})
         AND (last_error IS NULL OR next_scan_at <= ${now})
      RETURNING provider
    `),
  );
  return rows.map((r) => r.provider);
}

/** On app open: scan whichever of this person's drives went an hour or more without a scan. */
export async function scanStaleCloudNotesForUser(userId: string, deps: ScanDeps = {}): Promise<{ scanned: number; found: number }> {
  const providers = await claimStaleSourcesForUser(userId, deps.now ?? new Date());
  let found = 0;
  for (const provider of providers) found += (await scanSource(userId, provider, deps)).found;
  return { scanned: providers.length, found };
}

/** "Check now": every drive this person has, due or not. */
export async function scanCloudNotesForUser(userId: string, deps: ScanDeps = {}): Promise<{ found: number }> {
  const db = await getDb();
  const sources = await db
    .select({ provider: cloudNoteSources.provider })
    .from(cloudNoteSources)
    .where(eq(cloudNoteSources.userId, userId));
  let found = 0;
  for (const { provider } of sources) found += (await scanSource(userId, provider, deps)).found;
  return { found };
}
