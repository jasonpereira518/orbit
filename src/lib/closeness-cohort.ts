import { cache } from "react";
import { EXCHANGE_TOUCH_TYPES, MEETING_TOUCH_TYPES, NOTE_TOUCH_TYPES, sqlList } from "@/lib/touch-kinds";
import { after } from "next/server";
import { randomUUID } from "node:crypto";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { contacts, interactions, userGoals, userSettings } from "@/db/schema";
import { countsAsTouch, hasHappened, lastTouchAggregate, scoredLastTouch } from "@/lib/interaction-provenance";
import { deepClosenessInputs, depthAggregates, depthSignalsOf, type DepthAggregateRow } from "@/lib/closeness-deep-inputs";
import { deepReadOn } from "@/lib/deep-read";
import {
  ABSOLUTE_TIER_CUTOFFS,
  applyClosenessCohort,
  buildClosenessCohort,
  computeRawCloseness,
  CADENCE_WINDOW_DAYS,
  type ClosenessBreakdown,
  type ClosenessCohort,
} from "@/lib/closeness";
import { isCoveredByConnectedSource, publicEmailDomain } from "@/lib/closeness-evidence";
import { loadCoverageSources } from "@/lib/provider-connections";
import type { ContactSignalCounts } from "@/lib/constellation-eligibility";
import { allOrSerial, timePhase, timePhaseSync } from "@/lib/phase-timer";
import { asContactTags, loadTagNamesByContact } from "@/lib/contact-tag-names";
import {
  buildSnapshot,
  claimRecalibration,
  cohortFromSnapshot,
  EMPTY_SNAPSHOT,
  isUsableSnapshot,
  listUnscoredContactIds,
  persistClosenessScores,
  readCohortRow,
  releaseRecalibration,
  rescoreContact,
  saveCohortSnapshot,
} from "@/lib/closeness-materialize";
import { internalFetch } from "@/lib/internal-auth";
import { reportError } from "@/lib/report-error";

/**
 * The columns the raw formula reads. A caller that has already loaded its
 * contacts can donate them (see `getClosenessCohort`) instead of paying for a
 * second scan; typing the donation this way means dropping one of these
 * columns from the caller's query is a compile error, not a silent scoring
 * difference between pages.
 */
export type ClosenessCohortRow = {
  id: string;
  relationshipScore: number | null;
  statedCloseness: number | null;
  lastInteractionAt: Date | string | null;
  firstInteractionAt: Date | string | null;
  dateMet: Date | string | null;
  createdAt: Date | string;
  email: string | null;
  company: string | null;
  school: string | null;
  title: string | null;
  industry: string | null;
  howMet: string | null;
  aiSummary: string | null;
  keyFacts: string[] | null;
  sharedInterests: string[] | null;
  contactTags: Array<{ tag: { name: string } }>;
};

/**
 * Network-wide inputs the raw formula reads. Derived from the whole orbit, so they are
 * snapshotted rather than recomputed whenever a single contact needs scoring.
 */
export type ClosenessCohortInputs = {
  maxCompany: number;
  maxSchool: number;
  userDomain: string | null;
  mailConnected: boolean;
  /**
   * Optional, not required, because `snapshot` is jsonb and every row stored before this key
   * existed would otherwise read it as `undefined` and fail a required-field check. Read with
   * `?? false` until those rows are recalibrated.
   */
  calendarConnected?: boolean;
  /** LinkedIn deep read was on for this distribution (`ClosenessCohortSnapshot.deepRead`). */
  deepRead?: boolean;
};

/** The touch kinds as SQL lists (`src/lib/touch-kinds.ts`). */
const NOTE_TYPES = sql.raw(sqlList(NOTE_TOUCH_TYPES));
const MEETING_TYPES = sql.raw(sqlList(MEETING_TOUCH_TYPES));
const EXCHANGE_TYPES = sql.raw(sqlList(EXCHANGE_TOUCH_TYPES));

/**
 * Constellation-eligibility tallies, as extra aggregates on the per-contact interaction
 * `GROUP BY` this module already issues.
 *
 * They ride along rather than running as their own query on purpose. Both the graph and the
 * dashboard already await this cohort and already donate their contact scan to it, and
 * `scripts/smoke-page-budgets.ts` caps the graph at 8 statements — which it already uses. A
 * separate aggregate would be a ninth statement AND a second full scan of `interactions`, to
 * learn something Postgres can count in the pass it is already making.
 *
 * Defined once and spread into both cohort paths (stored-snapshot and freshly-built) so the
 * two cannot drift into disagreeing about who is substantive.
 *
 * The notes clause matches on `interaction_type` alone, never on `raw_notes` being present:
 * the LinkedIn adapter writes each message body into `raw_notes`, so a presence test would
 * count every imported message as a note and qualify every messaged contact.
 */
export const constellationSignalAggregates = {
  noteInteractions: sql<number>`count(*) filter (
    where ${interactions.interactionType} in ${NOTE_TYPES}
  )::int`,
  meetingInteractions: sql<number>`count(*) filter (
    where ${interactions.interactionType} in ${MEETING_TYPES}
  )::int`,
  messageInbound: sql<number>`count(*) filter (
    where ${interactions.interactionType} in ${EXCHANGE_TYPES}
      and ${interactions.direction} = 'in'
  )::int`,
  messageOutbound: sql<number>`count(*) filter (
    where ${interactions.interactionType} in ${EXCHANGE_TYPES}
      and ${interactions.direction} = 'out'
  )::int`,
  messageUndirected: sql<number>`count(*) filter (
    where ${interactions.interactionType} in ${EXCHANGE_TYPES}
      and ${interactions.direction} is null
  )::int`,
} satisfies Record<keyof ContactSignalCounts, SQL<number>>;

/** One tally row as the aggregates above return it. */
type SignalRow = { contactId: string } & Record<keyof ContactSignalCounts, number>;

function signalsFromRows(rows: SignalRow[]): Map<string, ContactSignalCounts> {
  return new Map(
    rows.map((r) => [
      r.contactId,
      {
        noteInteractions: Number(r.noteInteractions) || 0,
        meetingInteractions: Number(r.meetingInteractions) || 0,
        messageInbound: Number(r.messageInbound) || 0,
        messageOutbound: Number(r.messageOutbound) || 0,
        messageUndirected: Number(r.messageUndirected) || 0,
      },
    ])
  );
}

export type ClosenessCohortResult = {
  cohort: ClosenessCohort;
  byId: Map<string, ClosenessBreakdown>;
  /** Mean of the absolute scores. Unlike the blended mean it still moves with network health. */
  averageRaw: number;
  goals: string[];
  touchCounts: Map<string, number>;
  /**
   * Contacts with at least one `interactions` row, ever. Already computed here to feed
   * the score; exported so surfaces can tell "we spoke N days ago" apart from "you
   * imported them N days ago" without a second query — `contacts.lastInteractionAt`
   * is stamped on every create and cannot answer that.
   */
  interactedIds: Set<string>;
  /**
   * Per-contact tallies for the constellation filter, from the same grouped scan as
   * `touchCounts` — see `constellationSignalAggregates`. A contact with no interactions has
   * no entry; readers treat that as all-zero rather than as missing data.
   */
  constellationSignals: Map<string, ContactSignalCounts>;
  inputs: ClosenessCohortInputs;
};

/**
 * Per-request store, so whichever surface asks first decides how the cohort is
 * built and everyone else reuses that one result. Keyed by user and rebuilt
 * every request — `cache()` gives us a fresh Map per request, so nothing leaks
 * between users or survives a mutation.
 */
const cohortStore = cache(() => new Map<string, Promise<ClosenessCohortResult>>());

/**
 * Score every one of a user's contacts against the distribution they form.
 *
 * Shared per request so the five surfaces that display closeness (list, detail,
 * graph, network metrics, dashboard stats) all read one identical ranking —
 * previously each recomputed its own, and the graph fed in different fields,
 * so the same person could sit in a different ring on /graph than /contacts.
 *
 * `preloadedRows` lets a caller that is already scanning contacts hand over
 * that work — pass the *promise*, not the awaited rows, so its query still runs
 * in parallel with the goal and interaction queries here.
 */
export function getClosenessCohort(
  userId: string,
  preloadedRows?: ClosenessCohortRow[] | Promise<ClosenessCohortRow[]>
): Promise<ClosenessCohortResult> {
  const store = cohortStore();
  const existing = store.get(userId);
  if (existing) return existing;

  const pending = resolveCohortResult(userId, preloadedRows) as Promise<ClosenessCohortResult>;
  store.set(userId, pending);
  return pending;
}

/** The four fields every whole-network reader of closeness actually uses. */
export type ClosenessScalars = Pick<ClosenessBreakdown, "raw" | "closeness" | "orbitScore" | "tier">;

export type ClosenessCohortSlimResult = Omit<ClosenessCohortResult, "byId"> & {
  byId: Map<string, ClosenessScalars>;
};

/**
 * True when every contact's stored breakdown is what `getClosenessCohortSlim` would return
 * for it: a usable distribution exists and nobody is unscored — the same gate
 * `resolveCohortResult` applies before answering from storage. Lets a reader that needs a
 * few contacts' tiers read `closeness_breakdown->>'tier'` for just those rows instead of
 * loading the whole network's scores (two indexed point reads instead of 100k rows).
 */
export async function storedScoresAreCurrent(userId: string): Promise<boolean> {
  const [cohortRow, unscored] = await Promise.all([
    readCohortRow(userId),
    listUnscoredContactIds(userId, 1),
  ]);
  return Boolean(cohortRow && isUsableSnapshot(cohortRow.snapshot) && unscored.length === 0);
}

/**
 * Bring the stored scores to what `getClosenessCohortSlim` would answer with, without
 * reading them: the same rescore-a-few, recalibrate-after-the-response or rebuild decision
 * `resolveCohortResult` makes. For a reader that then asks Postgres about the stored
 * breakdowns directly (the dashboard) instead of loading every contact's into memory.
 * Contacts left unscored by a deferred recalibration read as unscored, as they would from
 * the cohort. True when it changed stored scores, so reads taken alongside it are stale.
 */
export async function ensureStoredScoresCurrent(userId: string): Promise<boolean> {
  return (await ensureStoredScoresState(userId)).changed;
}

/**
 * `ensureStoredScoresCurrent`, also saying whether scoring was left to a background
 * recalibration (`pending`): the network has no distribution yet and is too large to build
 * inside a request, or too many contacts arrived unscored to rescore one by one. Some or all
 * contacts then read as unscored until it finishes — which a reader can say out loud rather
 * than leave the user wondering why everyone sits on the outer ring.
 */
export async function ensureStoredScoresState(userId: string): Promise<{ changed: boolean; pending: boolean }> {
  const [cohortRow, unscored] = await timePhase("cohort.check", () =>
    Promise.all([
      readCohortRow(userId),
      listUnscoredContactIds(userId, RESCORE_ON_READ_MAX + 1),
    ])
  );
  if (cohortRow && isUsableSnapshot(cohortRow.snapshot)) {
    if (unscored.length === 0) return { changed: false, pending: false };
    if (unscored.length <= RESCORE_ON_READ_MAX) {
      await Promise.all(unscored.map((id) => rescoreContact(userId, id).catch(() => false)));
      return { changed: true, pending: false };
    }
    scheduleRecalibration(userId);
    return { changed: false, pending: true };
  }
  // No usable distribution: only the full build can score anyone, and it persists every score.
  // A large network gets it in the background instead; nothing stored changed, so the
  // caller's reads are current.
  if (await deferColdBuild(userId)) return { changed: false, pending: true };
  await getClosenessCohortSlim(userId);
  return { changed: true, pending: false };
}

/**
 * The two whole-network figures `getNetworkStats` takes from the cohort — how many contacts
 * score inner by ABSOLUTE closeness (`closenessTier(raw)`) and the stored mean raw score —
 * answered in SQL from stored scores, or null when they are not current (see
 * `storedScoresAreCurrent`) and the caller must load the cohort as before. One count instead
 * of every contact's scores crossing the wire.
 */
export async function storedCohortSummary(
  userId: string
): Promise<{ innerCircle: number; averageRaw: number } | null> {
  const db = await getDb();
  const [cohortRow, unscored, inner] = await Promise.all([
    readCohortRow(userId),
    listUnscoredContactIds(userId, 1),
    db.execute(sql`
      select count(*)::int as n from contacts
       where user_id = ${userId}
         and (closeness_breakdown->>'raw')::float8 >= ${ABSOLUTE_TIER_CUTOFFS.inner}`),
  ]);
  if (!cohortRow || !isUsableSnapshot(cohortRow.snapshot) || unscored.length > 0) return null;
  return {
    innerCircle: Number(rowsOf<{ n: number }>(inner)[0]?.n ?? 0),
    averageRaw: cohortRow.snapshot.averageRaw ?? 0,
  };
}

/** Separate from `cohortStore`, so a slim result can never be handed to a full reader. */
const slimCohortStore = cache(() => new Map<string, Promise<ClosenessCohortSlimResult>>());

/**
 * `getClosenessCohort` for readers that only need each contact's ring, band and score —
 * the dashboard. A full breakdown carries every scoring factor; at 10,000 contacts the full
 * read returned ~3.6 MB of them for the dashboard to use four numbers out of each. Same
 * values, exactly (they are extracted from the same stored breakdown, not the rounded
 * columns), and the same repair path when nothing usable is stored.
 */
export function getClosenessCohortSlim(userId: string): Promise<ClosenessCohortSlimResult> {
  // A full result already built on this request answers a slim question too.
  const full = cohortStore().get(userId);
  if (full) return full;

  const store = slimCohortStore();
  const existing = store.get(userId);
  if (existing) return existing;

  const pending = resolveCohortResult(userId, undefined, { slim: true });
  store.set(userId, pending);
  return pending;
}

/**
 * The closeness inputs ONE contact's page needs, in a single parallel round of queries.
 *
 * `getClosenessCohort` answers for the whole network, and the contact page used to call it
 * to explain a single score: three round trips in sequence (the cohort row, an unscored
 * count, then a scan of every contact's stored breakdown plus a group-by over every
 * interaction), all to read one row out of each. This reads that one row directly — the
 * stored distribution, this contact's stored breakdown, the goals, and this contact's
 * interaction tallies — all at once.
 *
 * Returns the same result shape, populated for `contactId` only, so the page reads it
 * exactly as before. Falls back to the whole-network path whenever the stored data cannot
 * answer (no usable distribution, or this contact has never been scored), which is also
 * the path that repairs it. Unlike that path it does not recompute because OTHER contacts
 * are unscored: this page shows one score, and the list or dashboard will pick them up.
 */
export async function getContactCloseness(
  userId: string,
  contactId: string
): Promise<ClosenessCohortResult> {
  // Something on this request already built the whole cohort: reuse it rather than query.
  const existing = cohortStore().get(userId);
  if (existing) return existing;

  const db = await getDb();
  const since = new Date(Date.now() - CADENCE_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const [cohortRow, scored, goalRows, touchRows] = await Promise.all([
    readCohortRow(userId),
    // Raw SQL for the same reason as `readStoredParts`: `closeness_breakdown` is
    // deliberately absent from the Drizzle schema.
    db.execute(sql`
      select closeness_breakdown as breakdown
      from contacts
      where user_id = ${userId} and id = ${contactId} and closeness_breakdown is not null
    `),
    db.query.userGoals.findMany({
      where: and(eq(userGoals.userId, userId), eq(userGoals.active, 1)),
      columns: { text: true },
    }),
    db
      .select({
        contactId: interactions.contactId,
        recent: sql<number>`count(*) filter (where ${interactions.interactionDate} >= ${since} and ${hasHappened()})::int`,
        total: sql<number>`count(*) filter (where ${hasHappened()})::int`,
        ...constellationSignalAggregates,
      })
      .from(interactions)
      .where(
        and(
          eq(interactions.userId, userId),
          eq(interactions.contactId, contactId),
          countsAsTouch()
        )
      )
      .groupBy(interactions.contactId),
  ]);

  const breakdown = rowsOf<{ breakdown: ClosenessBreakdown | null }>(scored)[0]?.breakdown;
  if (!cohortRow || !isUsableSnapshot(cohortRow.snapshot) || !breakdown) {
    return getClosenessCohort(userId);
  }

  const snapshot = cohortRow.snapshot;
  return {
    cohort: cohortFromSnapshot(snapshot),
    byId: new Map([[contactId, breakdown]]),
    averageRaw: snapshot.averageRaw ?? 0,
    goals: goalRows.map((g) => g.text),
    touchCounts: new Map(touchRows.map((r) => [r.contactId, Number(r.recent) || 0])),
    interactedIds: new Set(
      touchRows.filter((r) => Number(r.total) > 0).map((r) => r.contactId)
    ),
    constellationSignals: signalsFromRows(touchRows),
    inputs: {
      maxCompany: snapshot.maxCompany ?? 1,
      maxSchool: snapshot.maxSchool ?? 1,
      userDomain: snapshot.userDomain ?? null,
      mailConnected: snapshot.mailConnected ?? false,
      calendarConnected: snapshot.calendarConnected ?? false,
    },
  };
}

/** Above this many unscored contacts a read stops scoring them one by one (~5 statements each). */
const RESCORE_ON_READ_MAX = 5;

/**
 * Above this many contacts, a request that finds no usable distribution answers from what
 * is stored (unscored contacts read as unscored: closeness 0, the outer ring) and rebuilds
 * in the background, instead of rebuilding inside the request. At 20k contacts the inline
 * build was ~10 s, nearly all of it writing every score for the first time. Below it the
 * whole build costs about a second, so small and new networks stay correct on first paint.
 *
 * Only reached when a network has no distribution at all — a legacy account, or an import
 * whose finalize failed — since imports and syncs recalibrate as they finish.
 */
export const INLINE_BUILD_MAX = 2_000;

type BuildPolicy = { mode: "auto" | "request" | "inline"; inlineMax: number };
let buildPolicy: BuildPolicy = { mode: "auto", inlineMax: INLINE_BUILD_MAX };

/**
 * Tests and benchmarks only. "request" behaves as if every call were inside a request (the
 * scale test and smokes run outside one); "inline" as if none were. `inlineMax` lowers the
 * threshold so a smoke does not need thousands of contacts.
 */
export function setCohortBuildPolicy(mode: BuildPolicy["mode"], opts: { inlineMax?: number } = {}) {
  buildPolicy = { mode, inlineMax: opts.inlineMax ?? INLINE_BUILD_MAX };
}

/** True inside a request (where `after()` is available), so a build there would block it. */
function inRequestScope(): boolean {
  if (buildPolicy.mode !== "auto") return buildPolicy.mode === "request";
  try {
    after(() => {});
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a missing distribution should be rebuilt in the background rather than inline. When
 * it says yes it has already scheduled the rebuild. One bounded count, only on the cold path.
 */
async function deferColdBuild(userId: string): Promise<boolean> {
  if (!inRequestScope()) return false;
  const db = await getDb();
  const limit = buildPolicy.inlineMax;
  const [row] = rowsOf<{ n: number }>(
    await db.execute(
      sql`select count(*)::int as n from (select 1 from contacts where user_id = ${userId} limit ${limit + 1}) t`
    )
  );
  if (Number(row?.n ?? 0) <= limit) return false;
  scheduleRecalibration(userId);
  return true;
}

/** Users with a recalibration already scheduled by this instance, so a burst of reads queues one. */
const recalibrating = new Set<string>();
/** Recalibrations started outside a request, so tests and scripts can wait for them. */
const pendingLocal = new Set<Promise<unknown>>();

/**
 * Recalibrate this user in the background, at most once at a time per user on this instance
 * (and, through the lease, across instances).
 *
 * Inside a request it kicks `/api/closeness/recalibrate` after the response, so the rebuild
 * runs in its own invocation with its own time budget rather than inheriting whatever is
 * left of the page's (a server action's `after()` shares the page's `maxDuration`). If the
 * kick cannot be delivered it runs here instead. Outside a request (scripts, smokes, cron
 * helpers) it runs on the next macrotask; `settleDeferredCohortWork()` waits for those.
 *
 * A failure leaves the cohort dirty, so the hourly sweep in /api/imports/process-stalled
 * picks it up.
 */
export function scheduleRecalibration(userId: string) {
  if (recalibrating.has(userId)) return;
  recalibrating.add(userId);
  const local = async () => {
    try {
      await runLeasedRecalibration(userId);
    } catch (err) {
      reportError(err, { where: "closeness.recalibrate.deferred", userId, level: "warning" });
    } finally {
      recalibrating.delete(userId);
    }
  };
  try {
    after(async () => {
      try {
        const res = await internalFetch("/api/closeness/recalibrate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId }),
        });
        if (!res.ok) throw new Error(`recalibrate kick answered ${res.status}`);
        recalibrating.delete(userId);
      } catch {
        await local();
      }
    });
  } catch {
    // Not in a request scope: `after()` throws.
    const p = new Promise<void>((resolve) => setTimeout(resolve, 0)).then(local);
    pendingLocal.add(p);
    void p.finally(() => pendingLocal.delete(p));
  }
}

/** Wait for every recalibration `scheduleRecalibration` started outside a request. */
export async function settleDeferredCohortWork() {
  while (pendingLocal.size) await Promise.allSettled([...pendingLocal]);
}

export type LeasedRecalibration =
  | { status: "skipped" }
  | { status: "ran"; stillDirty: boolean; runs: number };

/**
 * The background recalibration: claim the user's lease, rebuild, store, release.
 *
 * Skips when another recalibration holds the lease — that one is either about to store a
 * result that already reflects every write before it started, or it will see the newer
 * `dirty_seq` and run again. If writes landed while this one ran, it runs once more so a
 * post-import redraw is not left waiting for the hourly sweep.
 */
export async function runLeasedRecalibration(
  userId: string,
  opts: { deepRead?: boolean } = {}
): Promise<LeasedRecalibration> {
  let runs = 0;
  for (;;) {
    const token = randomUUID();
    const seenSeq = await claimRecalibration(userId, token);
    if (seenSeq == null) return runs ? { status: "ran", stillDirty: true, runs } : { status: "skipped" };
    runs += 1;
    let stillDirty: boolean;
    try {
      const result = await timePhase("cohort.build", () => buildCohortResult(userId, undefined, opts));
      ({ stillDirty } = await timePhase("cohort.persist", () =>
        persistCohortResult(userId, result, { seenSeq, claimToken: token })
      ));
    } catch (err) {
      await releaseRecalibration(userId, token).catch(() => {});
      throw err;
    }
    if (!stillDirty || runs >= 2) return { status: "ran", stillDirty, runs };
  }
}

/**
 * Read the scores this user already has, or compute them if there are none worth reading.
 *
 * Staleness is not a reason to recompute here — a ranking that is one debounce window
 * behind is exactly the tradeoff materialization buys, and recalibrating on read would hand
 * the full scan straight back. What does force a recompute is an absent distribution or a
 * contact that has never been scored, because those render as a closeness of zero, which is
 * wrong rather than merely out of date.
 */
async function resolveCohortResult(
  userId: string,
  preloadedRows?: ClosenessCohortRow[] | Promise<ClosenessCohortRow[]>,
  options: { slim?: boolean } = {}
): Promise<ClosenessCohortResult | ClosenessCohortSlimResult> {
  // ONE round on the normal path, where this used to be three in sequence: the cohort row,
  // then the unscored count, then the reads below. The reads start speculatively alongside
  // the checks that decide whether they are wanted. When the checks send us to the rebuild
  // instead — no usable distribution, or unscored contacts, which is rare because contacts
  // are scored as they are written — the speculative reads are simply discarded.
  let stored = readStoredParts(userId, options.slim ?? false);
  stored.catch(() => {});
  const [cohortRow, unscored] = await timePhase("cohort.check", () =>
    Promise.all([
      readCohortRow(userId),
      listUnscoredContactIds(userId, RESCORE_ON_READ_MAX + 1),
    ])
  );

  if (cohortRow && isUsableSnapshot(cohortRow.snapshot)) {
    if (unscored.length === 0) return assembleStoredResult(await stored, cohortRow.snapshot);
    // A usable distribution exists, so a handful of new contacts does not justify rescoring
    // the whole network inside this read: one unscored contact used to turn a 0.9 s dashboard
    // into 3.6 s at 10k contacts, and 12 s into 64 s at 100k. Bulk writers (sync, inbound
    // mail, MCP creates, event ingest) leave rows unscored, so this was not a rare path.
    if (unscored.length <= RESCORE_ON_READ_MAX) {
      await Promise.all(unscored.map((id) => rescoreContact(userId, id).catch(() => false)));
      stored = readStoredParts(userId, options.slim ?? false);
      return assembleStoredResult(await stored, cohortRow.snapshot);
    }
    // Many: answer from what is stored (the new rows read as unscored for a moment) and
    // recalibrate after the response.
    scheduleRecalibration(userId);
    return assembleStoredResult(await stored, cohortRow.snapshot);
  }

  if (await deferColdBuild(userId)) {
    // Provisional: whatever scores are stored (none, or a legacy network's), plus the live
    // touch tallies, so constellation eligibility and comets are still right.
    return assembleStoredResult(await stored, cohortRow?.snapshot ?? EMPTY_SNAPSHOT);
  }
  const seenSeq = Number(cohortRow?.dirtySeq ?? 0);
  const result = await timePhase("cohort.build", () => buildCohortResult(userId, preloadedRows));
  await timePhase("cohort.persist", () => persistCohortResult(userId, result, { seenSeq }));
  return result;
}

/**
 * The stored reads, no scoring at all. `slim` returns only the four fields whole-network
 * readers use (`ClosenessScalars`), extracted from each breakdown in SQL — the database still
 * reads the jsonb, but a few numbers per contact cross the wire instead of the whole thing.
 */
async function readStoredParts(userId: string, slim: boolean) {
  const db = await getDb();
  const since = new Date(
    Date.now() - CADENCE_WINDOW_DAYS * 24 * 60 * 60 * 1000
  );

  // Goals and touch counts are not derived from the cohort — the contact-detail page reads
  // them to explain a single score — so they are still fetched live. Both are cheap: one
  // tiny table, and one grouped count that `interactions_user_date_idx` now covers.
  const [scored, goalRows, touchRows] = await Promise.all([
    // Raw SQL because `closeness_breakdown` is deliberately absent from the Drizzle schema
    // (see the note on the `contacts` table) — this is the one place that wants it.
    slim
      ? db.execute(sql`
          select id, jsonb_build_object(
            'raw', closeness_breakdown->'raw',
            'closeness', closeness_breakdown->'closeness',
            'orbitScore', closeness_breakdown->'orbitScore',
            'tier', closeness_breakdown->'tier'
          ) as breakdown
          from contacts
          where user_id = ${userId} and closeness_breakdown is not null
        `)
      : db.execute(sql`
          select id, closeness_breakdown as breakdown
          from contacts
          where user_id = ${userId} and closeness_breakdown is not null
        `),
    db.query.userGoals.findMany({
      where: and(eq(userGoals.userId, userId), eq(userGoals.active, 1)),
      columns: { text: true },
    }),
    db
      .select({
        contactId: interactions.contactId,
        recent: sql<number>`count(*) filter (where ${interactions.interactionDate} >= ${since} and ${hasHappened()})::int`,
        // Same group-by, one more aggregate: "has this ever been touched at all",
        // which the recent-window count cannot answer. See `interactedIds`.
        total: sql<number>`count(*) filter (where ${hasHappened()})::int`,
        ...constellationSignalAggregates,
      })
      .from(interactions)
      .where(and(eq(interactions.userId, userId), countsAsTouch()))
      .groupBy(interactions.contactId),
  ]);
  return { scored, goalRows, touchRows };
}

/** Assemble the result shape from `readStoredParts` and the stored distribution. */
function assembleStoredResult(
  { scored, goalRows, touchRows }: Awaited<ReturnType<typeof readStoredParts>>,
  snapshot: NonNullable<Awaited<ReturnType<typeof readCohortRow>>>["snapshot"]
): ClosenessCohortResult {
  // Full breakdowns, or `ClosenessScalars` on the slim path — typed as the full shape here
  // and narrowed back by `getClosenessCohortSlim`'s return type, which is the only caller
  // that ever asks for slim rows.
  const byId = new Map<string, ClosenessBreakdown>();
  for (const row of rowsOf<{ id: string; breakdown: ClosenessBreakdown | null }>(scored)) {
    if (row.breakdown) byId.set(row.id, row.breakdown);
  }

  return {
    cohort: cohortFromSnapshot(snapshot),
    byId,
    averageRaw: snapshot.averageRaw ?? 0,
    goals: goalRows.map((g) => g.text),
    touchCounts: new Map(
      touchRows.map((r) => [r.contactId, Number(r.recent) || 0])
    ),
    interactedIds: new Set(
      touchRows.filter((r) => Number(r.total) > 0).map((r) => r.contactId)
    ),
    constellationSignals: signalsFromRows(touchRows),
    inputs: {
      maxCompany: snapshot.maxCompany ?? 1,
      maxSchool: snapshot.maxSchool ?? 1,
      userDomain: snapshot.userDomain ?? null,
      mailConnected: snapshot.mailConnected ?? false,
      calendarConnected: snapshot.calendarConnected ?? false,
    },
  };
}

async function persistCohortResult(
  userId: string,
  result: ClosenessCohortResult,
  opts: { seenSeq: number; claimToken?: string | null }
) {
  await timePhase("write.scores", () =>
    persistClosenessScores(
      userId,
      [...result.byId.entries()].map(([id, breakdown]) => ({ id, breakdown }))
    )
  );
  return timePhase("write.snapshot", () =>
    saveCohortSnapshot(userId, buildSnapshot(result.cohort, result.averageRaw, result.inputs), opts)
  );
}

/**
 * Recompute a user's whole distribution and write it down.
 *
 * The expensive path, and the only one that should ever run outside a request: after a bulk
 * import, or from the cron that drains cohorts left dirty by ordinary edits.
 */
export async function recalibrateCloseness(
  userId: string,
  opts: { deepRead?: boolean; dryRun?: boolean } = {}
): Promise<ClosenessCohortResult> {
  // Read before the build reads any contact, so a write that lands mid-build keeps the
  // cohort dirty (see saveCohortSnapshot). Unleased: this is the direct API for tests and
  // scripts; background callers use `runLeasedRecalibration`.
  const seenSeq = Number((await readCohortRow(userId))?.dirtySeq ?? 0);
  const result = await timePhase("cohort.build", () =>
    buildCohortResult(userId, undefined, opts)
  );
  // `dryRun` is for benchmarks: the cost of the build without the writes.
  if (!opts.dryRun) {
    await timePhase("cohort.persist", () => persistCohortResult(userId, result, { seenSeq }));
  }
  return result;
}

async function buildCohortResult(
  userId: string,
  preloadedRows?: ClosenessCohortRow[] | Promise<ClosenessCohortRow[]>,
  opts: { deepRead?: boolean } = {}
): Promise<ClosenessCohortResult> {
  const db = await getDb();
  // LinkedIn deep read: depth and real overlap join the formula (closeness-deep-inputs.ts).
  // A failed gate read means today's formula, never a failed recalibration for everyone.
  const deepRead = opts.deepRead ?? (await deepReadOn(userId).catch(() => false));
  const since = new Date(
    Date.now() - CADENCE_WINDOW_DAYS * 24 * 60 * 60 * 1000
  );

  const [rows, goalRows, touchRows, settings, coverageSources] = await allOrSerial([
    () => timePhase("read.contacts", () => preloadedRows ?? Promise.all([
      db.query.contacts.findMany({
        where: eq(contacts.userId, userId),
        // Only what the formula reads. `notes` is deliberately excluded — see
        // the goal-haystack note below.
        columns: {
          id: true,
          relationshipScore: true,
          statedCloseness: true,
          lastInteractionAt: true,
          firstInteractionAt: true,
          dateMet: true,
          createdAt: true,
          email: true,
          company: true,
          school: true,
          title: true,
          industry: true,
          howMet: true,
          aiSummary: true,
          keyFacts: true,
          sharedInterests: true,
        },
      }),
      // A grouped read merged in JS, not `with: { contactTags }` — that is a correlated
      // subquery per contact (see contact-tag-names.ts).
      loadTagNamesByContact(userId),
    ]).then(([scanned, tagNames]) =>
      scanned.map((c) => ({ ...c, contactTags: asContactTags(tagNames.get(c.id)) }))
    )),
    () => timePhase("read.goals", () => db.query.userGoals.findMany({
      where: and(eq(userGoals.userId, userId), eq(userGoals.active, 1)),
      columns: { text: true },
    })),
    // Two numbers from one scan. `recent` is cadence — touches inside the
    // trailing window. `total` answers a different question: has this contact
    // *ever* been interacted with? That is what the evidence layer needs, and
    // the cadence window is far too narrow to stand in for it — a friend you
    // last saw two years ago is someone we know about, not someone we have no
    // data on. It cannot come from `contacts.last_interaction_at` either: that
    // column is stamped `metAt ?? now` on every create, so it is non-null for
    // every imported contact. Hence no date predicate in the WHERE, and the
    // window applied as a FILTER instead.
    () => timePhase("read.interactions", () => db
      .select({
        contactId: interactions.contactId,
        recent: sql<number>`count(*) filter (where ${interactions.interactionDate} >= ${since} and ${hasHappened()})::int`,
        total: sql<number>`count(*) filter (where ${hasHappened()})::int`,
        lastTouchAt: lastTouchAggregate(),
        ...constellationSignalAggregates,
        ...(deepRead ? depthAggregates : {}),
      })
      .from(interactions)
      .where(and(eq(interactions.userId, userId), countsAsTouch()))
      .groupBy(interactions.contactId)),
    () => timePhase("read.settings", () => db.query.userSettings.findFirst({
      where: eq(userSettings.userId, userId),
      columns: { email: true },
    })),
    // Which kinds of connected source could plausibly have observed these contacts.
    //
    // NOT `userSettings.email`, which is set for every account and would mark the entire
    // orbit as covered — inflating evidence for people we have never actually observed.
    // Gmail and Outlook are equally wired integrations so either counts as mail; calendar
    // additionally requires a connection that has actually completed a sync, because a
    // grant that has observed nobody is not coverage. See `loadCoverageSources`.
    () => timePhase("read.coverage", () => loadCoverageSources(userId)),
  ] as const);

  const goals = goalRows.map((g) => g.text);
  const touchCounts = new Map<string, number>(
    touchRows.map((r) => [r.contactId, Number(r.recent) || 0])
  );
  const lastTouches = new Map(touchRows.map((r) => [r.contactId, r.lastTouchAt]));
  const everInteracted = new Set<string>(
    touchRows.filter((r) => Number(r.total) > 0).map((r) => r.contactId)
  );

  // Orbit-relative affinity. Orbit stores no company or school for the user
  // themselves, so "where has this person overlapped with me" is inferred from
  // the shape of the orbit: an employer holding a large share of your contacts
  // is somewhere you have been. Computed from the rows already in hand — no
  // extra query.
  const companyCounts = new Map<string, number>();
  const schoolCounts = new Map<string, number>();
  for (const c of rows) {
    const co = c.company?.trim().toLowerCase();
    if (co) companyCounts.set(co, (companyCounts.get(co) ?? 0) + 1);
    const sc = c.school?.trim().toLowerCase();
    if (sc) schoolCounts.set(sc, (schoolCounts.get(sc) ?? 0) + 1);
  }
  // A loop, not `Math.max(...values)`: spreading one argument per distinct company throws a
  // RangeError once a network has enough of them (~100k+ on V8).
  const maxOf = (m: Map<string, number>) => {
    let max = 1;
    for (const v of m.values()) if (v > max) max = v;
    return max;
  };
  const maxCompany = maxOf(companyCounts);
  const maxSchool = maxOf(schoolCounts);

  const userDomain = (() => {
    const email = settings?.email?.trim().toLowerCase();
    const domain = email?.split("@")[1];
    if (!domain || publicEmailDomain(domain)) return null;
    return domain;
  })();

  const { mailConnected, calendarConnected } = coverageSources;
  const deepFields = deepRead
    ? await timePhase("read.deep", () => deepClosenessInputs(
        userId,
        rows,
        new Map(touchRows.map((r) => [r.contactId, depthSignalsOf(r as DepthAggregateRow)]))
      ))
    : null;

  // The goal haystack intentionally omits `notes`: keeping it would mean
  // pulling every note body on every request, and the list payload already
  // drops notes for slimming — so including it here is what made /graph and
  // /contacts disagree about the same contact's ring.
  const raws = timePhaseSync("compute.raw", () => rows.map((c) => {
    const contactDomain = c.email?.trim().toLowerCase().split("@")[1] ?? null;
    return computeRawCloseness(
      {
        ...c,
        lastInteractionAt: scoredLastTouch(c.lastInteractionAt, lastTouches.get(c.id)),
        notes: null,
        tags: c.contactTags.map((ct) => ct.tag.name),
        hasLoggedInteraction: everInteracted.has(c.id),
        emailDomainMatchesUser:
          !!userDomain && !!contactDomain && contactDomain === userDomain,
        companyConcentration: c.company
          ? (companyCounts.get(c.company.trim().toLowerCase()) ?? 0) / maxCompany
          : 0,
        schoolConcentration: c.school
          ? (schoolCounts.get(c.school.trim().toLowerCase()) ?? 0) / maxSchool
          : 0,
        coveredByConnectedSource: isCoveredByConnectedSource(
          { mailConnected, calendarConnected },
          c
        ),
        ...(deepFields?.get(c.id) ?? {}),
      },
      goals,
      touchCounts.get(c.id) ?? 0
    );
  }));

  const cohort = timePhaseSync("compute.cohort", () => buildClosenessCohort(raws));

  const byId = new Map<string, ClosenessBreakdown>();
  timePhaseSync("compute.apply", () => {
    rows.forEach((c, i) => {
      byId.set(c.id, applyClosenessCohort(raws[i], cohort));
    });
  });

  const averageRaw = raws.length
    ? raws.reduce((sum, r) => sum + r.raw, 0) / raws.length
    : 0;

  return {
    cohort,
    byId,
    averageRaw,
    goals,
    touchCounts,
    interactedIds: everInteracted,
    constellationSignals: signalsFromRows(touchRows),
    inputs: { maxCompany, maxSchool, userDomain, mailConnected, calendarConnected, deepRead },
  };
}
