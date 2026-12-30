import { and, asc, desc, eq, getTableColumns, gte, inArray, isNull, ne, sql, type SQL } from "drizzle-orm";
import { getDb, rowsOf, runAtomicWrite, type AtomicStatement } from "@/db";
import { awaitingReplies, awaitingReplyDescription } from "@/lib/awaiting-reply";
import {
  actionItems,
  aiSuggestions,
  contacts,
  interactions,
  reminders,
  userGoals,
} from "@/db/schema";
import { daysAgo } from "@/lib/duplicates";
import { track } from "@/lib/product-events";
import { eventId } from "@/lib/product-event-ids";
import type { FOLLOWUP_VIA } from "@/lib/product-event-schemas";
import { isCometContact } from "@/lib/comet";
import { metContactIds } from "@/lib/met-contact";
import { withShownLastTouch } from "@/lib/shown-last-touch";
import { clusterCountsFromTallies, clusterRefFor } from "@/lib/constellation-clusters";
import { computeNetworkMetrics } from "@/lib/network-metrics";
import { rememberedPeerLinkSummary } from "@/lib/network-metrics-memo";
import {
  getDashboardCounts,
  getGoalAlignedContactIds,
} from "@/lib/dashboard-aggregates";
import { loadTodayDue } from "@/lib/due-counts";
import { loadMentionedToday } from "@/lib/morning-message/load";
import { ymdInZone } from "@/lib/reminder-due-bucket";
import { viewerTimeZone } from "@/lib/viewer-time-zone";
import { ensureStoredScoresCurrent, type ClosenessScalars } from "@/lib/closeness-cohort";
import {
  closenessScalarExtras,
  loadChartContacts,
  loadChartGroups,
  loadClusterTallies,
  loadDueCandidates,
  loadMetricsSample,
  loadScoreDistribution,
  scalarsOf,
} from "@/lib/dashboard-network";
import { compareDueFollowUps, DUE_FOLLOW_UP_CAP } from "@/lib/due-follow-ups";
import { clientAvatarUrlSql } from "@/lib/contact-avatar-sql";
import { keepInTouchDescription } from "@/lib/keep-in-touch";
import { getConstellationConfig } from "@/lib/constellation-config";
import {
  DORMANT_DAYS,
  LINKEDIN_QUIET_MAX_DAYS,
  LINKEDIN_QUIET_MIN_DAYS,
  idleThresholdFor,
} from "@/lib/outreach-thresholds";

/**
 * The suggestion types `buildOutreachSuggestions` OWNS — it deletes and rebuilds exactly
 * these on a refresh.
 *
 * Nothing written by anything else may join this list. `job_posting_signal`
 * (`src/lib/jobs/matcher.ts`) in particular: it is produced hourly by a cron from a feed
 * this process cannot re-derive, so adding it here would wipe every job signal the moment
 * somebody opened the dashboard.
 */
/** How long a dismissed person stays out of the suggestions. */
const DISMISSED_QUIET_DAYS = 30;

const AUTO_SUGGESTION_TYPES = [
  "dormant_high_value",
  "post_event",
  "linkedin_thread_quiet",
  "awaiting_reply",
] as const;

const MAX_AUTO_SUGGESTIONS = 12;

/**
 * The dashboard's "Constellation" card is a decorative, non-interactive
 * glance at the network (no search/filter UI) — it doesn't need every contact,
 * just enough to read as a constellation. Capping it keeps the dashboard's
 * render/layout cost bounded regardless of network size, instead of paying
 * the full graph's DOM cost on every dashboard load. Closest ties first,
 * matching the card's own "closer ties sit nearer the center" framing.
 */
const GRAPH_PREVIEW_CONTACT_CAP = 150;
/** Rows on the "aligned with your goals" card. */
const GOAL_ALIGNED_CAP = 5;
/** Rows on the "recently updated" card. */
const RECENT_CONTACT_CAP = 6;
/** Rows on the reminders card. */
const REMINDER_CAP = 20;
/** Rows on the suggestions card. */
const SUGGESTION_CAP = 40;

const AUTO_TYPE_PRIORITY: Record<(typeof AUTO_SUGGESTION_TYPES)[number], number> = {
  // Above post_event: an unanswered message names a specific thing the user did and a
  // specific decision to make about it, where the others describe a state of the
  // relationship. It is also the only one with a closing window — past 30 days
  // `dormant_high_value` says something more useful.
  awaiting_reply: 4,
  post_event: 3,
  linkedin_thread_quiet: 2,
  dormant_high_value: 1,
};

function contactDisplayName(c: {
  fullName: string;
  preferredName?: string | null;
}) {
  return (c.preferredName || "").trim() || c.fullName;
}

/** Contacts without a scheduled follow-up are eligible for discovery suggestions. */
/**
 * Whether a contact can be suggested for outreach at all.
 *
 * An existing follow-up already covers them — and a contact pinned off the constellation is
 * one the user has explicitly said not to show them. Nagging "reach out to X, gone quiet"
 * about somebody they deliberately removed from their own chart is the most annoying way
 * this could leak, and it is the one place the pin has to reach beyond `/graph`.
 */
function isDiscoveryEligible(c: {
  nextFollowUpAt: Date | string | null;
  constellationPin: "in" | "out" | null;
}) {
  return !c.nextFollowUpAt && c.constellationPin !== "out";
}

/**
 * One rebuild per user at a time.
 *
 * `buildOutreachSuggestions` clears the pending auto suggestions and re-inserts them, so
 * two overlapping runs interleave as delete/delete/insert/insert and every suggestion
 * lands twice. That is not hypothetical: four concurrent cold dashboard loads produced
 * exactly four copies of every row, and a cold load is easy to hit twice at once —
 * Next prefetches the dashboard on link hover and then renders it on click.
 *
 * A second caller joins the first run's promise rather than starting its own, which is
 * also the semantics callers want: they await "the queue is current", not "I rebuilt it".
 * Per-process, so it does not cover two server instances racing; `filteredSuggestions`
 * in `getDashboardData` de-duplicates on read for that case (and for rows already
 * written by one).
 */
const suggestionRefreshInFlight = new Map<string, Promise<number>>();

/** The shared rebuild, resolving with how many suggestions it inserted. */
function refreshOutreachSuggestionsCounted(userId: string): Promise<number> {
  const existing = suggestionRefreshInFlight.get(userId);
  if (existing) return existing;

  // Rows discarded on purpose: no caller reads the inserted rows, and a shared promise
  // must not hand two callers the same mutable array. Only the count survives.
  const run = buildOutreachSuggestions(userId)
    .then((rows) => rows.length)
    .finally(() => {
      suggestionRefreshInFlight.delete(userId);
    });
  suggestionRefreshInFlight.set(userId, run);
  return run;
}

export function refreshOutreachSuggestions(userId: string): Promise<void> {
  return refreshOutreachSuggestionsCounted(userId).then(() => undefined);
}

async function buildOutreachSuggestions(userId: string) {
  const db = await getDb();
  // The two reads are independent of each other and of the suggestion rows, so they go
  // out together; the delete and the insert follow as one atomic write at the end.
  const [all, messageStatRows] = await Promise.all([
    // Only what the candidate predicates below read. This ran unprojected — every column,
    // notes and inline avatars included — on a first dashboard visit.
    db.query.contacts.findMany({
      where: eq(contacts.userId, userId),
      columns: {
        id: true,
        fullName: true,
        preferredName: true,
        priorityLevel: true,
        relationshipScore: true,
        lastInteractionAt: true,
        firstInteractionAt: true,
        nextFollowUpAt: true,
        // A rhythm the person stated in a note. Projected explicitly — this query lists its
        // columns, so a threshold that reads `cadenceDays` without this line gets `undefined`
        // and silently falls back to the default for everybody.
        cadenceDays: true,
        cadencePhrase: true,
        // Read by `isDiscoveryEligible`. Required, not optional, on that predicate's parameter:
        // an optional field here would let a caller forget the column and quietly never
        // suppress anything, with nothing failing to say so.
        constellationPin: true,
      },
    }),
    // Per-contact count / latest / earliest LinkedIn message, aggregated in Postgres. This
    // used to pull every linkedin_message row with every column (raw_notes included) just to
    // fold them into these three figures in JS. `interaction_date` is NOT NULL, so the old
    // `interactionDate || createdAt` fallback never reached createdAt; mapWith runs the
    // column's own driver mapper, so max/min come back as the same Date values.
    db
      .select({
        contactId: interactions.contactId,
        count: sql<number>`count(*)::int`,
        last: sql<Date>`max(${interactions.interactionDate})`.mapWith(
          interactions.interactionDate
        ),
        first: sql<Date>`min(${interactions.interactionDate})`.mapWith(
          interactions.interactionDate
        ),
      })
      .from(interactions)
      .where(
        and(
          eq(interactions.userId, userId),
          eq(interactions.interactionType, "linkedin_message")
        )
      )
      .groupBy(interactions.contactId),
  ]);

  type Candidate = {
    suggestionType: (typeof AUTO_SUGGESTION_TYPES)[number];
    title: string;
    description: string;
    relatedContactIds: string[];
    confidenceScore: number;
  };

  const candidateByContact = new Map<string, Candidate>();

  function upsertCandidate(contactId: string, candidate: Candidate) {
    const existing = candidateByContact.get(contactId);
    if (!existing) {
      candidateByContact.set(contactId, candidate);
      return;
    }
    const existingPri =
      AUTO_TYPE_PRIORITY[existing.suggestionType] ?? 0;
    const nextPri =
      AUTO_TYPE_PRIORITY[candidate.suggestionType] ?? 0;
    if (
      nextPri > existingPri ||
      (nextPri === existingPri &&
        candidate.confidenceScore > existing.confidenceScore)
    ) {
      candidateByContact.set(contactId, candidate);
    }
  }

  // Who is waiting on an answer.
  //
  // `DISTINCT ON` gives the single most recent interaction per contact in one indexed pass,
  // rather than loading every interaction and reducing in JS — this runs on the dashboard.
  // The ORDER BY must lead with `contact_id` for DISTINCT ON, and the `id` tiebreak keeps
  // the result stable when two rows share a timestamp (a bulk note paste does exactly that).
  const lastTouches = rowsOf<{
    contact_id: string;
    direction: "in" | "out" | null;
    interaction_date: string | Date | null;
  }>(
    await db.execute(sql`
      SELECT DISTINCT ON (contact_id)
        contact_id, direction, interaction_date
      FROM interactions
      WHERE user_id = ${userId}
      ORDER BY contact_id, interaction_date DESC, id DESC
    `)
  );
  const byId = new Map(all.map((c) => [c.id, c]));
  for (const { contactId, daysWaiting } of awaitingReplies(
    lastTouches.map((r) => ({
      contactId: r.contact_id,
      direction: r.direction,
      interactionDate: r.interaction_date,
    }))
  )) {
    const c = byId.get(contactId);
    // `isDiscoveryEligible` still applies: a contact with a follow-up already scheduled is
    // covered, and one pinned off the constellation has been told to leave them alone.
    if (!c || !isDiscoveryEligible(c)) continue;
    upsertCandidate(c.id, {
      suggestionType: "awaiting_reply",
      title: `Nudge ${contactDisplayName(c)}`,
      description: awaitingReplyDescription(daysWaiting),
      relatedContactIds: [c.id],
      confidenceScore: 85,
    });
  }

  const dormantHighValue = all.filter(
    (c) =>
      isDiscoveryEligible(c) &&
      // An interval someone set is the ask itself, so it needs no star and no strength.
      (c.cadenceDays !== null || c.priorityLevel >= 2 || c.relationshipScore >= 4) &&
      daysAgo(c.lastInteractionAt) >= idleThresholdFor(c.cadenceDays, DORMANT_DAYS)
  );
  for (const c of dormantHighValue) {
    const idle = daysAgo(c.lastInteractionAt);
    upsertCandidate(c.id, {
      suggestionType: "dormant_high_value",
      title: `Reach out to ${contactDisplayName(c)}`,
      // Quoting the person back to themselves is the whole point of storing the phrase: "you
      // said check in monthly" is a reason, where "gone quiet" is just an observation.
      description: c.cadencePhrase
        ? `You said "${c.cadencePhrase}" — last in touch ${idle} day${idle === 1 ? "" : "s"} ago`
        : c.cadenceDays !== null
        ? keepInTouchDescription(c.cadenceDays, idle)
        : `Gone quiet — last in touch ${idle} day${idle === 1 ? "" : "s"} ago`,
      relatedContactIds: [c.id],
      confidenceScore: 80,
    });
  }

  const messageStats = new Map<
    string,
    { count: number; last: Date; first: Date }
  >();
  for (const m of messageStatRows) {
    messageStats.set(m.contactId, {
      count: Number(m.count),
      last: m.last,
      first: m.first,
    });
  }

  for (const c of all) {
    if (!isDiscoveryEligible(c)) continue;
    const stats = messageStats.get(c.id);
    if (!stats || stats.count < 2) continue;
    const daysSinceLast = daysAgo(stats.last);
    if (
      daysSinceLast < idleThresholdFor(c.cadenceDays, LINKEDIN_QUIET_MIN_DAYS) ||
      daysSinceLast > LINKEDIN_QUIET_MAX_DAYS
    ) {
      continue;
    }
    upsertCandidate(c.id, {
      suggestionType: "linkedin_thread_quiet",
      title: `Reach out to ${contactDisplayName(c)}`,
      description: `LinkedIn thread went quiet — last activity ${daysSinceLast} days ago`,
      relatedContactIds: [c.id],
      confidenceScore: 78,
    });
  }

  // There is deliberately no "recent intro" suggestion any more. It fired for any contact whose
  // first and last interaction matched 7-21 days ago, and creating a contact stamps both, so it
  // meant "imported two weeks ago", not "you met". `post_event` stays in AUTO_SUGGESTION_TYPES
  // only so a rebuild clears rows an earlier version wrote.

  // Only people the user has actually met or talked with (`met-contact.ts`). Applied last, to
  // the already-chosen candidates, so every rule above stays as it was.
  // And nobody dismissed lately: the rule that suggested them still holds, so without this the
  // next rebuild brought them straight back. Counted from when the suggestion was made, the
  // only date the row keeps; a rebuild remakes pending rows, so that is close to the dismissal.
  const [met, dismissed] = await Promise.all([
    metContactIds(userId),
    db.query.aiSuggestions.findMany({
      where: and(
        eq(aiSuggestions.userId, userId),
        eq(aiSuggestions.status, "dismissed"),
        inArray(aiSuggestions.suggestionType, [...AUTO_SUGGESTION_TYPES]),
        gte(aiSuggestions.createdAt, new Date(Date.now() - DISMISSED_QUIET_DAYS * 86_400_000))
      ),
      columns: { relatedContactIds: true },
    }),
  ]);
  const leaveAlone = new Set(dismissed.flatMap((row) => row.relatedContactIds ?? []));
  const rank = (s: { relatedContactIds: string[] }) => followUpCandidateScore(byId.get(s.relatedContactIds[0])!);
  const suggestions = [...candidateByContact.values()]
    .filter((s) => met.has(s.relatedContactIds[0]) && !leaveAlone.has(s.relatedContactIds[0]))
    // Every lapsed interval scores the same, so a tie goes to who matters more and is more overdue.
    .sort((a, b) => b.confidenceScore - a.confidenceScore || rank(b) - rank(a))
    .slice(0, MAX_AUTO_SUGGESTIONS);

  // Clear pending auto suggestions and write the fresh ones in one atomic write (one
  // request on neon-http), so a reader never lands between the two and sees none.
  // (preserve user-facing AI suggestions like score_bump from enrichment)
  await runAtomicWrite(db, (tx) => {
    const statements: AtomicStatement[] = [
      tx
        .delete(aiSuggestions)
        .where(
          and(
            eq(aiSuggestions.userId, userId),
            eq(aiSuggestions.status, "pending"),
            inArray(aiSuggestions.suggestionType, [...AUTO_SUGGESTION_TYPES])
          )
        ),
    ];
    if (suggestions.length) {
      statements.push(
        tx.insert(aiSuggestions).values(
          suggestions.map((s) => ({
            userId,
            ...s,
            status: "pending",
          }))
        )
      );
    }
    return statements;
  });

  return suggestions;
}

function followUpCandidateScore(contact: {
  priorityLevel: number;
  relationshipScore: number;
  lastInteractionAt: Date | string | null;
  nextFollowUpAt: Date | string | null;
  cadenceDays?: number | null;
}) {
  const idleDays = Math.min(daysAgo(contact.lastInteractionAt), 365);
  // Idle time measured against this person's OWN rhythm, so the score means "how overdue",
  // not "how long". Dividing everyone by 30 ranked a quarterly contact above a weekly one
  // purely for sitting still.
  const window = idleThresholdFor(contact.cadenceDays, DORMANT_DAYS);
  const idleScore = Number.isFinite(idleDays) ? idleDays / window : 2;
  return (
    (contact.priorityLevel || 0) * 4 +
    (contact.relationshipScore || 0) * 2 +
    idleScore -
    (contact.nextFollowUpAt ? 1 : 0)
  );
}

/**
 * Schedule additional due follow-ups from contacts that are not already due —
 * prefers high priority / strong / dormant people.
 */
export async function generateDueFollowUps(userId: string, limit = 8) {
  const db = await getDb();
  const now = new Date();
  const all = await db.query.contacts.findMany({
    where: eq(contacts.userId, userId),
    columns: {
      id: true,
      fullName: true,
      preferredName: true,
      priorityLevel: true,
      relationshipScore: true,
      lastInteractionAt: true,
      nextFollowUpAt: true,
      cadenceDays: true,
    },
  });

  const alreadyDueIds = new Set(
    all
      .filter((c) => c.nextFollowUpAt && new Date(c.nextFollowUpAt) <= now)
      .map((c) => c.id)
  );

  // Only people the user has actually met or talked with: "Generate more" books a follow-up
  // that is due now, which is a bell badge and a desktop alert (see `met-contact.ts`).
  const met = await metContactIds(userId);

  const candidates = all
    .filter((c) => met.has(c.id))
    .filter((c) => !alreadyDueIds.has(c.id))
    .filter((c) => {
      // Skip people with a future follow-up still more than a day away
      if (c.nextFollowUpAt && new Date(c.nextFollowUpAt) > now) {
        const ms = new Date(c.nextFollowUpAt).getTime() - now.getTime();
        if (ms > 24 * 60 * 60 * 1000) return false;
      }
      // Prefer people who have gone quiet or have no follow-up yet
      const idle = daysAgo(c.lastInteractionAt);
      return (
        !c.nextFollowUpAt ||
        idle >= 14 ||
        (c.priorityLevel || 0) >= 2 ||
        (c.relationshipScore || 0) >= 4
      );
    })
    .sort((a, b) => followUpCandidateScore(b) - followUpCandidateScore(a))
    .slice(0, Math.max(1, Math.min(24, limit)));

  const candidateIds = candidates.map((c) => c.id);
  let created = 0;

  if (candidateIds.length) {
    // One lookup for every candidate's existing pending reminder, instead of a
    // findFirst per candidate — the update-vs-insert branch below is unchanged,
    // just informed in bulk rather than one round trip at a time.
    const existingReminders = await db.query.reminders.findMany({
      where: and(
        eq(reminders.userId, userId),
        inArray(reminders.contactId, candidateIds),
        eq(reminders.status, "pending")
      ),
      // `createdBy` is projected because the guard below turns on it. Without it every
      // existing reminder looks system-generated and hand-written ones get overwritten.
      columns: { id: true, contactId: true, createdBy: true },
    });
    const existingByContact = new Map(
      existingReminders.map((r) => [r.contactId, r])
    );

    const rowsToInsert: (typeof reminders.$inferInsert)[] = [];
    const reminderRetitles: SQL[] = [];
    // Contacts this pass actually acted on. Not `candidateIds`: the guard below skips anyone
    // whose reminder a person wrote, and stamping `next_follow_up_at` on them would move a
    // date the user set from a queue that decided not to touch them.
    const actedOn: string[] = [];

    for (const contact of candidates) {
      const name = contact.preferredName || contact.fullName;
      const title = `Follow up with ${name}`;
      const existing = existingByContact.get(contact.id);

      if (existing) {
        // Never rewrite what a person wrote.
        //
        // The UPDATE below sets title, due_date, reminder_type, action_kind AND
        // created_by on every row it touches, so pressing "Generate more" turned a
        // hand-written "Send the intro deck", due 30 Oct, into "Follow up with X" due now
        // — and relabelled it `system`, destroying the evidence it was ever user-authored.
        // No undo, no confirmation, no toast.
        //
        // A user-authored reminder means this contact is already handled, so skip them
        // entirely rather than bringing the date forward: the queue exists to surface
        // people with nothing planned, and the user has plainly planned something.
        //
        // Restored for the second time here. This guard was added on this branch, lost to
        // main's first bulk rewrite of this loop, restored in that merge, and lost again to
        // the retitle rewrite. If it goes a third time, `smoke-no-silent-data-loss.ts` is
        // the test that catches it.
        if (existing.createdBy !== "system") continue;
        reminderRetitles.push(sql`(${existing.id}::uuid, ${title}::text)`);
        actedOn.push(contact.id);
      } else {
        rowsToInsert.push({
          userId,
          contactId: contact.id,
          title,
          description: "Generated from dashboard outreach queue",
          dueDate: now,
          reminderType: "generated",
          actionKind: "follow_up",
          createdBy: "system",
          status: "pending",
        });
        actedOn.push(contact.id);
      }
    }

    // Every existing reminder in one statement rather than one per candidate. Candidates
    // are distinct contacts and the map holds one reminder per contact, so no id repeats.
    if (reminderRetitles.length) {
      await db.execute(sql`
        UPDATE reminders AS r
           SET title = v.title,
               due_date = ${now},
               reminder_type = 'generated',
               action_kind = 'follow_up',
               created_by = 'system'
          FROM (VALUES ${sql.join(reminderRetitles, sql`, `)}) AS v(id, title)
         WHERE r.id = v.id AND r.user_id = ${userId}
      `);
    }

    if (rowsToInsert.length) {
      await db.insert(reminders).values(rowsToInsert);
    }

    await db
      .update(contacts)
      .set({
        nextFollowUpAt: now,
        followUpStatus: "pending",
        updatedAt: now,
      })
      .where(and(inArray(contacts.id, actedOn), eq(contacts.userId, userId)));

    created = actedOn.length;
  }

  await refreshOutreachSuggestions(userId);
  return { created, contactIds: candidateIds };
}

const SUGGESTION_REFRESH_TTL_MS = 30 * 60 * 1000;

/**
 * Cold-start build of the outreach queue.
 *
 * `maybeRefreshOutreachSuggestions` is stale-while-revalidate, which is right once a
 * queue exists but wrong the very first time: there is nothing to be stale, so the
 * dashboard renders "No outreach opportunities" to someone whose network is full of
 * dormant contacts, and only the *second* visit shows the truth. Anyone demoing the
 * product, or seeing it for the first time, is looking at exactly that first load.
 *
 * So the first build blocks; every later one is deferred as before. Status-agnostic on
 * purpose — a user who dismissed every suggestion has a queue, just an empty one, and
 * must not have it rebuilt under them on the next page view.
 */
export async function ensureOutreachSuggestions(userId: string) {
  const db = await getDb();
  const existing = await db.query.aiSuggestions.findFirst({
    where: and(
      eq(aiSuggestions.userId, userId),
      inArray(aiSuggestions.suggestionType, [...AUTO_SUGGESTION_TYPES])
    ),
    columns: { id: true },
  });
  if (existing) return false;
  // True when the queue may have changed under a concurrent read: this build inserted
  // rows, or it joined a rebuild someone else started (whose delete could have removed rows
  // that read saw). A build of our own that found nothing to suggest changed nothing — no
  // auto row existed for its delete to remove — so there is nothing to re-read.
  const joined = suggestionRefreshInFlight.has(userId);
  const inserted = await refreshOutreachSuggestionsCounted(userId);
  return joined || inserted > 0;
}

export async function maybeRefreshOutreachSuggestions(userId: string) {
  const db = await getDb();
  const latest = await db.query.aiSuggestions.findFirst({
    where: and(
      eq(aiSuggestions.userId, userId),
      inArray(aiSuggestions.suggestionType, [...AUTO_SUGGESTION_TYPES])
    ),
    orderBy: (s, { desc }) => [desc(s.createdAt)],
    columns: { createdAt: true },
  });

  const age = latest
    ? Date.now() - new Date(latest.createdAt).getTime()
    : Number.POSITIVE_INFINITY;

  // Skip the expensive delete/rebuild on every dashboard hit.
  if (age < SUGGESTION_REFRESH_TTL_MS) return;
  await refreshOutreachSuggestions(userId);
}

/**
 * Everything `getDashboardData`'s network scan deliberately does not select.
 *
 * The scan reads what the WHOLE network is needed for — clustering and constellation
 * eligibility — and nothing else. Every field here belongs to a contact that is actually
 * going to be rendered or analysed, and every one of those sets is bounded: the metrics
 * sample (≤750), the constellation preview (≤150), the goal-aligned card (5), and the
 * contacts named by the reminder and suggestion lists (≤60).
 */
type ContactDetailColumns = {
  fullName: string;
  company: string | null;
  school: string | null;
  relationshipScore: number;
  priorityLevel: number;
  nextFollowUpAt: Date | null;
  /** The stored closeness scalars, as the cohort's `byId` held them; undefined when unscored. */
  scalars: ClosenessScalars | undefined;
  preferredName: string | null;
  title: string | null;
  email: string | null;
  phone: string | null;
  linkedinUrl: string | null;
  website: string | null;
  dateMet: Date | null;
  lastInteractionAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  profileImageUrl: string | null;
  tags: string[];
  aiSummary: string | null;
  keyFacts: string[] | null;
  sharedInterests: string[] | null;
  howMet: string | null;
  metContext: string | null;
};

/**
 * Fetch the wide text columns for a bounded set of contacts.
 *
 * One statement, or none at all when the set is empty — which is the common case for a new
 * account and must not cost a round trip. The `inArray` is bounded by construction: every
 * caller passes either the metrics sample (at most `METRICS_MAX_CONTACTS`) or the preview
 * payload (at most `GRAPH_PREVIEW_CONTACT_CAP`).
 */
async function hydrateContactDetail(
  userId: string,
  ids: string[]
): Promise<Map<string, ContactDetailColumns>> {
  const out = new Map<string, ContactDetailColumns>();
  const unique = [...new Set(ids)];
  if (unique.length === 0) return out;

  const db = await getDb();
  const rows = await db.query.contacts.findMany({
    where: and(eq(contacts.userId, userId), inArray(contacts.id, unique)),
    columns: {
      id: true,
      fullName: true,
      preferredName: true,
      company: true,
      school: true,
      relationshipScore: true,
      priorityLevel: true,
      nextFollowUpAt: true,
      title: true,
      email: true,
      phone: true,
      linkedinUrl: true,
      website: true,
      dateMet: true,
      lastInteractionAt: true,
      createdAt: true,
      updatedAt: true,
      profileImageUrl: false,
      aiSummary: true,
      keyFacts: true,
      sharedInterests: true,
      howMet: true,
      metContext: true,
    },
    extras: { avatarUrl: clientAvatarUrlSql.as("avatar_url"), ...closenessScalarExtras },
    with: { contactTags: { with: { tag: true } } },
  });

  for (const r of rows) {
    out.set(r.id, {
      fullName: r.fullName,
      company: r.company ?? null,
      school: r.school ?? null,
      relationshipScore: r.relationshipScore,
      priorityLevel: r.priorityLevel,
      nextFollowUpAt: r.nextFollowUpAt ?? null,
      scalars: scalarsOf(r),
      preferredName: r.preferredName ?? null,
      title: r.title ?? null,
      email: r.email ?? null,
      phone: r.phone ?? null,
      linkedinUrl: r.linkedinUrl ?? null,
      website: r.website ?? null,
      dateMet: r.dateMet ?? null,
      lastInteractionAt: r.lastInteractionAt ?? null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      profileImageUrl: r.avatarUrl,
      tags: r.contactTags.map((ct) => ct.tag.name),
      aiSummary: r.aiSummary ?? null,
      keyFacts: r.keyFacts ?? null,
      sharedInterests: r.sharedInterests ?? null,
      howMet: r.howMet ?? null,
      metContext: r.metContext ?? null,
    });
  }
  return out;
}

/**
 * The six contacts on the "recently updated" card.
 *
 * Its own query rather than the head of the network scan, because the scan no longer
 * selects `updated_at` — or a name, or an avatar — for anyone. Six rows, ordered in SQL.
 *
 * `updated_at` alone is not a total order: after a bulk import every contact carries the
 * same one, so `LIMIT 6` over it returns an arbitrary six that can change between loads
 * with nothing having changed. Hence the tiebreak on `id`.
 */
async function loadRecentContacts(userId: string) {
  const db = await getDb();
  return db.query.contacts.findMany({
    where: eq(contacts.userId, userId),
    columns: {
      id: true,
      fullName: true,
      preferredName: true,
      company: true,
      title: true,
      school: true,
      email: true,
      linkedinUrl: true,
      relationshipScore: true,
      nextFollowUpAt: true,
      lastInteractionAt: true,
      createdAt: true,
      updatedAt: true,
      profileImageUrl: false,
    },
    extras: { avatarUrl: clientAvatarUrlSql.as("avatar_url"), ...closenessScalarExtras },
    orderBy: (c, { desc }) => [desc(c.updatedAt), desc(c.id)],
    limit: RECENT_CONTACT_CAP,
  });
}

/**
 * "This contact's follow-up is due", in SQL, for a correlated `contacts` row aliased `due`.
 *
 * The same test `getDashboardData` applies in JavaScript to build `dueFollowUpIds`
 * (`new Date(nextFollowUpAt) <= now`), against the SAME `now`: a JS Date carries
 * milliseconds and the column carries microseconds, so the stored value is truncated to the
 * millisecond first, exactly as parsing it into a Date does. Without that, a follow-up
 * stamped in the same millisecond as `now` but a few microseconds after it would be due to
 * the JavaScript list and not due here.
 */
function followUpDueSql(alias: SQL, now: Date) {
  return sql`date_trunc('milliseconds', ${alias}.next_follow_up_at) <= ${now.toISOString()}::timestamptz`;
}

/** A canonical (lower-case) uuid: the only text `c.id = x::uuid` can match exactly as a JS string compare would. */
const CANONICAL_UUID_RE = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

/**
 * The reminders card: the first `REMINDER_CAP` pending reminders in due order, and how many
 * there are in all — the filter, the cap and the count in one statement. Besides generated
 * reminders, it drops the one a day preset books beside a due contact's clock (same instant,
 * title `Follow up with <name>`), since the Due follow-ups row already shows it.
 *
 * It used to read every pending reminder (every column, `description` and `source_excerpt`
 * included), drop in JavaScript the generated reminders whose contact already sits on the
 * due list, and then keep twenty of them and a `.length`. The drop is a pure predicate, so it
 * runs here instead; `count(*) over ()` is evaluated before the LIMIT, so it is the count of
 * every row that passed the filter, not of the twenty returned.
 *
 * "Already on the due list" is `dueFollowUpIds` in `getDashboardData`: a contact OF THIS
 * ACCOUNT whose `next_follow_up_at <= now` — hence the `user_id` on the correlated row.
 *
 * The whole row is kept, not only the fields the card renders: the rows go out as the
 * loader's return value, which the behavior golden pins field for field, and twenty rows is
 * no longer the cost that mattered.
 */
export async function loadDashboardReminders(userId: string, now: Date) {
  const db = await getDb();
  const rows = await db
    .select({
      ...getTableColumns(reminders),
      total: sql<number>`count(*) over ()`.mapWith(Number),
    })
    .from(reminders)
    .where(
      and(
        eq(reminders.userId, userId),
        eq(reminders.status, "pending"),
        // Drops a reminder whose contact is on the due list when it is either generated, or
        // the reminder a day preset booked beside the clock (same instant, the scheduler's own
        // wording). `exists` is never NULL, so this NOT never meets one.
        sql`not (
          ${reminders.contactId} is not null
          and exists (
            select 1 from ${contacts} due
            where due.id = ${reminders.contactId}
              and due.user_id = ${userId}
              and ${followUpDueSql(sql.raw("due"), now)}
              and (
                ${reminders.reminderType} = 'generated'
                or (
                  due.next_follow_up_at = ${reminders.dueDate}
                  and ${reminders.title} = 'Follow up with ' || coalesce(nullif(due.preferred_name, ''), due.full_name)
                )
              )
          )
        )`
      )
    )
    .orderBy(
      sql`case
        when ${reminders.priority} = 'critical' then 0
        when ${reminders.priority} = 'high' then 1
        when ${reminders.priority} = 'normal' then 2
        else 3
      end asc`,
      asc(reminders.dueDate)
    )
    .limit(REMINDER_CAP);
  const total = rows[0]?.total ?? 0;
  return {
    rows: rows.map(({ total: _total, ...row }) => row),
    total,
  };
}

/**
 * The suggestions card: the first `SUGGESTION_CAP` pending suggestions by confidence, and how
 * many there are in all, with the card's three filters applied in SQL:
 *
 *   1. One row per (suggestion type, first related contact — or the row's own id when it
 *      has none): the first in `confidence_score DESC` order wins. `row_number()` over that
 *      partition in that order is the JavaScript `seen` set, which kept the first row of each
 *      key in the same order. It dedupes BEFORE the next two filters, as the loop did (a key
 *      was marked seen even when its row was then dropped).
 *   2. A suggestion about a contact that no longer exists in this account is dropped
 *      (`related_contact_ids` is jsonb, so a delete does not cascade to it).
 *   3. A suggestion about a contact whose follow-up is already due is dropped.
 *
 * "Has no contact" is JavaScript falsiness of `relatedContactIds?.[0]`: missing, JSON null or
 * the empty string. A contact id is compared as text, as the `Set<string>` lookup did, so
 * it is cast to uuid (for the primary key) only when it is already canonical text.
 */
export async function loadDashboardSuggestions(userId: string, now: Date) {
  const db = await getDb();
  const cols = getTableColumns(aiSuggestions);
  const firstContact = sql`(${aiSuggestions.relatedContactIds} ->> 0)`;
  const ranked = db
    .select({
      ...cols,
      firstContactId: sql<string | null>`${firstContact}`.as("first_contact_id"),
      rn: sql<number>`row_number() over (
        partition by ${aiSuggestions.suggestionType}, coalesce(${firstContact}, ${aiSuggestions.id}::text)
        order by ${aiSuggestions.confidenceScore} desc
      )`.as("rn"),
    })
    .from(aiSuggestions)
    .where(and(eq(aiSuggestions.userId, userId), eq(aiSuggestions.status, "pending")))
    .as("ranked");
  // Every column of the table, in the table's order, read back through the subquery — the
  // same row shape `findMany` returned.
  const rowFields = Object.fromEntries(
    Object.keys(cols).map((key) => [key, ranked[key as keyof typeof cols]])
  ) as { [K in keyof typeof cols]: (typeof ranked)[K] };
  const rows = await db
    .select({ ...rowFields, total: sql<number>`count(*) over ()`.mapWith(Number) })
    .from(ranked)
    .where(
      and(
        sql`${ranked.rn} = 1`,
        sql`(
          coalesce(${ranked.firstContactId}, '') = ''
          or exists (
            select 1 from ${contacts} due
            where due.user_id = ${userId}
              and due.id = case when ${ranked.firstContactId} ~ ${CANONICAL_UUID_RE}
                                then ${ranked.firstContactId}::uuid end
              and not coalesce(${followUpDueSql(sql.raw("due"), now)}, false)
          )
        )`
      )
    )
    .orderBy(desc(ranked.confidenceScore))
    .limit(SUGGESTION_CAP);
  const total = rows[0]?.total ?? 0;
  return {
    rows: rows.map(({ total: _total, ...row }) => row),
    total,
  };
}

export async function getDashboardData(
  userId: string,
  // userName may be a promise so the Clerk profile fetch can run concurrently
  // with the DB queries below (its only consumer is graphPreview.summary).
  // `now` is for tests that pin the clock; the page never passes it.
  // `fromMorning`: opened from the morning message, so what it named today is listed first.
  options?: { userName?: string | Promise<string | undefined>; tz?: string; now?: Date; fromMorning?: boolean }
) {
  const db = await getDb();

  // Taken BEFORE the reads, not after them: the reminder and suggestion filters run in SQL
  // and have to agree with the due follow-ups about which contacts are due, so all three
  // are judged against this one instant.
  const now = options?.now ?? new Date();
  const constellationConfig = await getConstellationConfig();
  // The constellation preview mirrors /graph: engaged-only by default. It has no "show all"
  // of its own — the link into /graph is where that lives — so this is always the engaged scope.
  const previewFilterActive = constellationConfig.enabled;

  // The whole-network questions — who is on the chart, which clusters they fall in, the
  // metrics sample, the histogram — are asked of Postgres over the stored scores
  // (dashboard-network.ts), not answered by loading every contact, every score and every
  // tally into memory. The stored scores first have to be what the cohort read would have
  // made them (`ensureStoredScoresCurrent`); that check runs alongside the reads, and on the
  // rare render where it rescored anyone the score-dependent reads are simply taken again.
  const chartOptions = { filterActive: previewFilterActive, thresholds: constellationConfig.thresholds };
  const scoreReads = () =>
    Promise.all([loadMetricsSample(userId), loadScoreDistribution(userId), loadDueCandidates(userId)]);
  const firstScoreReads = scoreReads();
  firstScoreReads.catch(() => {});

  const [
    rescored,
    pendingReminders,
    suggestions,
    goals,
    counts,
    due,
    goalAlignedIds,
    clusterTallies,
    chartGroups,
  ] = await Promise.all([
    ensureStoredScoresCurrent(userId),
    // Filtered, capped and counted in SQL — see the two loaders. Both judge "due" against
    // the same `now` as the due follow-ups below.
    loadDashboardReminders(userId, now),
    loadDashboardSuggestions(userId, now),
    db.query.userGoals.findMany({
      where: and(eq(userGoals.userId, userId), eq(userGoals.active, 1)),
      orderBy: (g, { desc }) => [desc(g.createdAt)],
    }),
    // Aggregates Postgres answers better than a pass over the network would. See
    // dashboard-aggregates.ts.
    getDashboardCounts(userId),
    // The Today list and what is due in all, in one statement (due-counts.ts).
    (options?.tz ? Promise.resolve(options.tz) : viewerTimeZone(userId)).then(async (tz) => {
      const day = ymdInZone(now, tz);
      // One more read, so only when asked: the ordinary dashboard keeps its statement budget.
      const first = options?.fromMorning ? await loadMentionedToday(userId, day) : [];
      return { tz, day, ...(await loadTodayDue(userId, tz, now, { first })) };
    }),
    getGoalAlignedContactIds(userId, GOAL_ALIGNED_CAP),
    loadClusterTallies(userId),
    // Who may be drawn, grouped by what their cluster depends on. Eligibility is decided in
    // SQL by the same predicate as `constellationEligibility` (which `loadGraphData` uses).
    loadChartGroups(userId, chartOptions),
  ]);
  const [sampleRows, distribution, dueCandidates] = rescored ? await scoreReads() : await firstScoreReads;

  // `selectMetricsSample`, answered by Postgres: exactly the contacts the link analysis reads.
  const metricsSampleIds = sampleRows.map((c) => c.id);

  // Computed over the WHOLE network, not the capped preview.
  const previewEligibleCount = chartGroups.reduce((sum, g) => sum + g.eligible, 0);
  // Clusters are decided by counts over the whole network (a company with two contacts
  // anywhere is a cluster), so the counts come from per-value tallies; the chart's contacts
  // are assigned to one by the columns they are grouped on.
  const clusterCounts = clusterCountsFromTallies(clusterTallies);
  const groupRefs = chartGroups.map((g) => ({ group: g, ref: clusterRefFor(g, clusterCounts) }));
  // The preview draws constellations only — no lone stars. Keep a contact only when at
  // least one other shown contact shares its company/school cluster; singletons and Deep
  // Space are individual connections, which belong on /graph.
  const shownPerCluster = new Map<string, number>();
  for (const { group, ref } of groupRefs) {
    if (ref.kind !== "other") shownPerCluster.set(ref.id, (shownPerCluster.get(ref.id) ?? 0) + group.n);
  }
  const visibleGroups = groupRefs.filter(({ ref }) => (shownPerCluster.get(ref.id) ?? 0) >= 2).map(({ group }) => group);
  const visibleCount = visibleGroups.reduce((sum, g) => sum + g.n, 0);
  // Filter FIRST, then cap. Capping first would spend the budget on contacts that are about
  // to be hidden and render far fewer than the cap allows. Over the cap, the highest orbit
  // scores win, ties in the dashboard's order.
  const previewRows = await loadChartContacts(userId, {
    ...chartOptions,
    groups: visibleGroups.map(({ company, school, industry }) => ({ company, school, industry })),
    limit: GRAPH_PREVIEW_CONTACT_CAP,
    byOrbitScore: visibleCount > GRAPH_PREVIEW_CONTACT_CAP,
  });
  const previewIds = previewRows.map((c) => c.id);
  const chartById = new Map(previewRows.map((c) => [c.id, c]));

  // Shared with `loadDueFollowUps`, which answers this list for the MCP and chat tools
  // without the rest of the dashboard: the same candidates, judged against this `now`.
  const dueTiers = {
    byId: new Map(dueCandidates.flatMap((c) => (c.tier ? [[c.id, { tier: c.tier }] as const] : []))),
  };
  const dueFollowUpTopIds = dueCandidates
    .map((c) => ({
      id: c.id,
      priorityLevel: c.priority_level,
      nextFollowUpAt: c.next_follow_up_at == null ? null : new Date(c.next_follow_up_at),
    }))
    .filter((c) => c.nextFollowUpAt && c.nextFollowUpAt <= now)
    .sort((a, b) => compareDueFollowUps(a, b, dueTiers))
    .slice(0, DUE_FOLLOW_UP_CAP)
    .map((c) => c.id);

  // The reminder and suggestion lists arrive filtered and capped (`loadDashboardReminders`,
  // `loadDashboardSuggestions`), before hydration, so that the contacts hydrated are exactly
  // the contacts rendered. Filtering afterwards would hydrate the first twenty pending
  // reminders and then render a different twenty, leaving the card unable to name its own
  // subjects. The suggestion filter is also the belt and braces against a cross-instance
  // rebuild race writing the same suggestion twice (see refreshOutreachSuggestions), and
  // keeps suggestions about deleted contacts — ghosts, since `related_contact_ids` is jsonb
  // and does not cascade — off the card.
  const filteredReminders = pendingReminders.rows;
  const filteredSuggestions = suggestions.rows;

  // Bounded: at most REMINDER_CAP + SUGGESTION_CAP contacts, and exactly the ones the two
  // cards will name through `contactMeta`.
  const referencedIds = [
    ...filteredReminders.map((r) => r.contactId),
    ...filteredSuggestions.map((s) => s.relatedContactIds?.[0]),
    ...due.items.map((i) => i.contactId),
  ].filter((id): id is string => Boolean(id));

  // ONE hydration for every bounded set that needs a renderable contact. It carries the
  // narrow columns and stored scalars too, so every lookup below is by id into it.
  const [detail, recentRows] = await Promise.all([
    hydrateContactDetail(userId, [
      ...metricsSampleIds,
      ...previewIds,
      ...dueFollowUpTopIds,
      ...goalAlignedIds.map((g) => g.id),
      ...referencedIds,
    ]),
    loadRecentContacts(userId),
  ]);
  const lightById = detail;

  // Only the contacts something on this page names: the hydrated ones and the recent ones.
  // `tierForContact` reads it for exactly those, where it used to be every contact's scores.
  const closenessById = new Map<string, ClosenessScalars>();
  for (const [id, d] of detail) if (d.scalars) closenessById.set(id, d.scalars);
  const recentContacts = recentRows.map(({ raw: _raw, closeness: _closeness, orbit_score: _orbitScore, tier: _tier, scored: _scored, ...c }) => {
    const scalars = scalarsOf({ raw: _raw, closeness: _closeness, orbit_score: _orbitScore, tier: _tier, scored: _scored });
    if (scalars) closenessById.set(c.id, scalars);
    return c;
  });

  const metricsSample = metricsSampleIds.flatMap((id) => {
    const d = detail.get(id);
    if (!d) return [];
    return [{
      id,
      fullName: d.fullName,
      preferredName: d.preferredName,
      company: d.company,
      school: d.school,
      title: d.title,
      relationshipScore: d.relationshipScore ?? 2,
      lastInteractionAt: d.lastInteractionAt,
      nextFollowUpAt: null,
      tags: d.tags,
      notes: null,
      aiSummary: d.aiSummary,
      keyFacts: d.keyFacts,
      howMet: d.howMet,
      sharedInterests: d.sharedInterests,
    }];
  });
  const networkMetrics = computeNetworkMetrics(
    metricsSample,
    new Map(sampleRows.flatMap((r) => {
      const scalars = scalarsOf(r);
      return scalars ? [[r.id, scalars] as const] : [];
    })),
    counts.totalContacts,
    rememberedPeerLinkSummary(metricsSample),
    distribution.tierCounts
  );

  /** The full graph-contact shape, built only for the contacts the preview draws. */
  const graphContacts = previewIds.flatMap((id) => {
    const d = detail.get(id);
    const chart = chartById.get(id);
    if (!d || !chart) return [];
    const closeness = scalarsOf(chart);
    const lastAt = d.lastInteractionAt ?? null;
    return [{
      id,
      fullName: d.fullName,
      preferredName: d.preferredName,
      company: chart.company ?? null,
      school: chart.school ?? null,
      title: d.title,
      relationshipScore: chart.relationship_score ?? 2,
      closeness: closeness?.closeness ?? 0,
      closenessTier: closeness?.tier ?? ("outer" as const),
      orbitScore: closeness?.orbitScore ?? 2,
      lastInteractionAt: lastAt,
      hasLoggedInteraction: Boolean(chart.interacted),
      nextFollowUpAt: chart.next_follow_up_at == null ? null : new Date(chart.next_follow_up_at),
      tags: d.tags,
      aiSummary: d.aiSummary,
      keyFacts: d.keyFacts,
      howMet: d.howMet,
      metContext: d.metContext,
      dateMet: d.dateMet,
      notes: null as string | null,
      sharedInterests: d.sharedInterests,
      email: d.email,
      phone: d.phone,
      linkedinUrl: d.linkedinUrl,
      website: d.website,
      profileImageUrl: d.profileImageUrl,
      dormant: isCometContact(lastAt),
      substantive: Boolean(chart.eligible),
    }];
  });

  const userName = (await options?.userName) || "You";

  // From SQL over the same stored scores the cohort held: the cohort's orbit score (not the
  // `orbit_score` column — they diverge for an unscored contact, which counts as 2 here).
  const scoreCounts = distribution.scoreCounts;
  // Both from SQL: `dormantCount` is why `last_interaction_at` — the widest column on the
  // row — no longer has to be selected for every contact.
  const dormantCount = counts.dormantCount;
  const overdueCount = counts.overdueCount;

  // Ranked and capped by Postgres (`getGoalAlignedContactIds`), then joined to the rows the
  // card renders. Goal relevance is a stored component of the closeness breakdown, so this
  // is an ordered read of a column — never a pass over every contact's summary and facts.
  const goalAlignedContacts = goalAlignedIds.flatMap(({ id, goalRelevance, reason, companyName }) => {
    const d = detail.get(id);
    const light = lightById.get(id);
    if (!d || !light) return [];
    return [{
      id,
      fullName: d.fullName,
      preferredName: d.preferredName,
      company: light.company ?? null,
      title: d.title,
      profileImageUrl: d.profileImageUrl,
      goalRelevance,
      reason,
      companyName,
    }];
  });

  const dueFollowUps = dueFollowUpTopIds.flatMap((id) => {
    const d = detail.get(id);
    const light = lightById.get(id);
    if (!d || !light) return [];
    return [{
      id,
      fullName: d.fullName,
      preferredName: d.preferredName,
      company: light.company ?? null,
      school: light.school ?? null,
      title: d.title,
      email: d.email,
      linkedinUrl: d.linkedinUrl,
      profileImageUrl: d.profileImageUrl,
      relationshipScore: light.relationshipScore ?? 2,
      priorityLevel: light.priorityLevel ?? 0,
      nextFollowUpAt: light.nextFollowUpAt ?? null,
      lastInteractionAt: d.lastInteractionAt,
      tags: d.tags,
    }];
  });

  // Only the contacts something on this page can name: the two cards' rows, the reminder
  // and suggestion subjects, and the preview. It used to be one entry per contact in the
  // account, to serve at most sixty lookups.
  const contactById = new Map<string, {
    id: string;
    fullName: string;
    preferredName: string | null;
    title: string | null;
    company: string | null;
    avatarUrl?: string | null;
    lastInteractionAt?: Date | null;
  }>();
  const contactNameById = new Map<string, string>();
  // What the rows say, not what the graph is drawn from.
  const shownTouch = new Map(
    (await withShownLastTouch(userId, [...detail].map(([id, d]) => ({ id, lastInteractionAt: d.lastInteractionAt ?? null })))).map((r) => [r.id, r.lastInteractionAt])
  );
  for (const [id, d] of detail) {
    contactById.set(id, {
      id,
      fullName: d.fullName,
      preferredName: d.preferredName,
      title: d.title,
      company: lightById.get(id)?.company ?? null,
      avatarUrl: d.profileImageUrl ?? null,
      lastInteractionAt: shownTouch.get(id) ?? null,
    });
    contactNameById.set(id, d.preferredName || d.fullName);
  }
  for (const c of recentContacts) {
    contactById.set(c.id, {
      id: c.id,
      fullName: c.fullName,
      preferredName: c.preferredName ?? null,
      title: c.title ?? null,
      company: c.company ?? null,
      avatarUrl: c.avatarUrl ?? null,
      // Kept: this row replaces the hydrated one, and a suggestion about someone updated
      // recently used to lose its "Last in touch" here.
      lastInteractionAt: c.lastInteractionAt ?? null,
    });
    contactNameById.set(c.id, c.preferredName || c.fullName);
  }

  const strongTies =
    networkMetrics.tierCounts.inner + networkMetrics.tierCounts.mid;

  // Already chosen (`previewIds`), already hydrated, already built: `graphContacts` IS the
  // preview. It used to be the whole network, built in full and then thrown away down to
  // this cap.
  const graphPreviewContacts = graphContacts;

  return {
    stats: {
      totalContacts: counts.totalContacts,
      // The count of everyone due, not the length of the capped list below — the stat and
      // the card answer different questions and the card only ever showed twelve.
      dueFollowUps: due.followUps,
      strongConnections: strongTies,
      pendingReminders: pendingReminders.total,
      // Due, not all pending: the tile says "Due reminders" and agrees with the rail and the bell.
      dueReminders: due.reminders,
      topCompany: null as { name: string; count: number } | null,
    },
    today: due,
    recentContacts,
    dueFollowUps: dueFollowUps.map((c) => ({ ...c, lastInteractionAt: shownTouch.get(c.id) ?? null })),
    reminders: filteredReminders,
    suggestions: filteredSuggestions,
    totalSuggestions: suggestions.total,
    goals,
    networkMetrics,
    goalAlignedContacts,
    closenessById,
    contactNameById,
    contactById,
    // Layout (nodes/edges) is computed client-side in NetworkGraph from contacts.
    graphPreview: {
      // Only what `DashboardGraphPreview` reads: the drawn contacts and the user's name. The
      // company/school/tag vocabularies and named clusters (a GROUP BY over every contact,
      // 524 ms at 100k contacts) were built for a filter UI the preview never had.
      contacts: graphPreviewContacts,
      userId,
      summary: {
        total: counts.totalContacts,
        scoreCounts,
        // Absolute-tier count, matching /graph — see the note there on why the
        // quota rings above cannot be used for this.
        strongTies,
        dormantCount,
        overdueCount,
        // Computed over the WHOLE network, not the capped preview list: the cap is a
        // rendering budget, and `active` still has to reflect the real shape of the network
        // or a 150-contact slice would look like a filtered one.
        constellationFilter: {
          active: previewFilterActive,
          enabled: constellationConfig.enabled,
          scope: "engaged" as const,
          shown: graphPreviewContacts.length,
          engaged: previewEligibleCount,
          // The whole network, not the preview: this is what "show all" would reveal, and
          // `graphContacts` is now the capped preview rather than everyone.
          available: counts.totalContacts,
        },
        userName,
        userImageUrl: null,
        userEmail: null,
        socialLinks: {},
        goals: [],
      },
    },
  };
}

/**
 * What `snoozeReminder` overwrote, so an Undo can put it back.
 *
 * `snoozedTo` is the guard: an Undo only restores a field that still holds the value the
 * snooze wrote. If something else rescheduled the reminder or the contact's follow-up in
 * the seconds since — the dashboard's day presets write the same `nextFollowUpAt` — that
 * newer choice wins and the Undo leaves it alone rather than clobbering it.
 *
 * ISO strings rather than Dates so it crosses the Server Action boundary unambiguously.
 */
export type SnoozeSnapshot = {
  reminderId: string;
  snoozedTo: string;
  previousDueDate: string | null;
  previousStatus: string;
  contactId: string | null;
  previousNextFollowUpAt: string | null;
  previousFollowUpStatus: string | null;
  /**
   * `reminders.completed_at` before the snooze, present only when the reminder was done:
   * snoozing puts it back to pending (so it is no longer completed) and an Undo that
   * restores "done" must restore when it was done too. Optional so a snapshot minted
   * before the field existed still validates and still undoes.
   */
  previousCompletedAt?: string | null;
};

export async function snoozeReminder(
  userId: string,
  reminderId: string,
  days = 7
): Promise<SnoozeSnapshot | null> {
  const due = new Date();
  // Same 1..90 clamp as `scheduleContactFollowUp`. Both write `contacts.nextFollowUpAt`
  // for the same contact by different routes (the dashboard's day presets vs. the
  // reminder row's snooze), so they must not disagree about what a day count means.
  due.setDate(due.getDate() + Math.max(1, Math.min(90, days)));
  return snoozeReminderTo(userId, reminderId, due);
}

/**
 * Snooze to a chosen instant — the reminders page's picker ("Tomorrow", "This weekend", a
 * calendar day). Same writes and same Undo snapshot as `snoozeReminder`, which is this with
 * a day count.
 */
export async function snoozeReminderTo(
  userId: string,
  reminderId: string,
  due: Date
): Promise<SnoozeSnapshot | null> {
  const db = await getDb();
  const reminder = await db.query.reminders.findFirst({
    where: and(eq(reminders.id, reminderId), eq(reminders.userId, userId)),
    columns: { id: true, contactId: true, dueDate: true, status: true, completedAt: true },
  });
  if (!reminder) return null;

  // Read the contact's clock BEFORE overwriting it — this used to be discarded, which is
  // what made a snooze impossible to take back.
  const contact = reminder.contactId
    ? await db.query.contacts.findFirst({
        where: and(eq(contacts.id, reminder.contactId), eq(contacts.userId, userId)),
        columns: { nextFollowUpAt: true, followUpStatus: true },
      })
    : null;

  await db
    .update(reminders)
    // Snoozing a done reminder reopens it; it is no longer completed.
    .set(
      reminder.status === "done"
        ? { dueDate: due, status: "pending", completedAt: null }
        : { dueDate: due, status: "pending" }
    )
    .where(and(eq(reminders.id, reminderId), eq(reminders.userId, userId)));

  // Keep contact due clock aligned with reminder snooze.
  if (reminder.contactId) {
    await db
      .update(contacts)
      .set({
        nextFollowUpAt: due,
        followUpStatus: "pending",
        updatedAt: new Date(),
      })
      .where(
        and(eq(contacts.id, reminder.contactId), eq(contacts.userId, userId))
      );
  }

  // One fact per (reminder, new due day): a retried or double-invoked snooze to the same day
  // is the same event. Fire-and-forget; telemetry never fails the snooze.
  track(
    "followup_snoozed",
    { reminder_id: reminderId },
    { userId, id: eventId("followup_snoozed", reminderId, due.toISOString().slice(0, 10)) }
  );

  return {
    reminderId,
    snoozedTo: due.toISOString(),
    previousDueDate: reminder.dueDate ? reminder.dueDate.toISOString() : null,
    previousStatus: reminder.status,
    contactId: reminder.contactId ?? null,
    previousNextFollowUpAt: contact?.nextFollowUpAt
      ? contact.nextFollowUpAt.toISOString()
      : null,
    previousFollowUpStatus: contact?.followUpStatus ?? null,
    ...(reminder.status === "done"
      ? { previousCompletedAt: reminder.completedAt ? reminder.completedAt.toISOString() : null }
      : {}),
  };
}

/**
 * Put back what a snooze overwrote. Each field is restored only if it still holds the
 * value the snooze wrote — see `SnoozeSnapshot`. Returns whether the reminder itself was
 * restored, so the caller can say so honestly rather than claiming "Undone".
 */
export async function unsnoozeReminder(
  userId: string,
  snap: SnoozeSnapshot
): Promise<{ restored: boolean }> {
  const db = await getDb();
  const snoozedTo = new Date(snap.snoozedTo).getTime();

  const reminder = await db.query.reminders.findFirst({
    where: and(eq(reminders.id, snap.reminderId), eq(reminders.userId, userId)),
    columns: { dueDate: true, status: true },
  });
  if (!reminder || reminder.dueDate?.getTime() !== snoozedTo) {
    return { restored: false };
  }
  // A reminder finished since the snooze must not come back to life.
  if (snap.previousStatus === "pending" && reminder.status !== "pending") {
    return { restored: false };
  }

  await db
    .update(reminders)
    .set({
      dueDate: snap.previousDueDate ? new Date(snap.previousDueDate) : null,
      status: snap.previousStatus,
      // Restoring "done" restores when it was done; restoring "pending" leaves it cleared.
      ...(snap.previousStatus === "done" && typeof snap.previousCompletedAt === "string" && !Number.isNaN(Date.parse(snap.previousCompletedAt))
        ? { completedAt: new Date(snap.previousCompletedAt) }
        : {}),
    })
    .where(and(eq(reminders.id, snap.reminderId), eq(reminders.userId, userId)));

  if (snap.contactId) {
    const contact = await db.query.contacts.findFirst({
      where: and(eq(contacts.id, snap.contactId), eq(contacts.userId, userId)),
      columns: { nextFollowUpAt: true },
    });
    if (contact?.nextFollowUpAt?.getTime() === snoozedTo) {
      await db
        .update(contacts)
        .set({
          nextFollowUpAt: snap.previousNextFollowUpAt
            ? new Date(snap.previousNextFollowUpAt)
            : null,
          followUpStatus: snap.previousFollowUpStatus,
          updatedAt: new Date(),
        })
        .where(and(eq(contacts.id, snap.contactId), eq(contacts.userId, userId)));
    }
  }

  return { restored: true };
}

/** What `completeReminder` changed, so an Undo can reverse exactly that and no more. */
export type CompletionSnapshot = {
  reminderId: string;
  previousStatus: string;
  closedActionItemIds: string[];
  clearedFollowUp?: ClearedFollowUp;
};

/**
 * Present on a snapshot only when completing or deleting the reminder also cleared the contact's
 * follow-up clock, because the reminder WAS that follow-up (same contact, same due instant).
 * Optional so a snapshot minted before the field existed still validates and still undoes.
 */
export type ClearedFollowUp = {
  contactId: string;
  previousNextFollowUpAt: string;
  previousFollowUpStatus: string | null;
};

/**
 * Every path that books a follow-up (scheduleContactFollowUpForUser, snoozeReminderTo, the
 * outreach queue, the extension, capture) writes the SAME instant to the reminder and to
 * `contacts.next_follow_up_at`. A match means this reminder IS the follow-up, so the clock goes
 * where the reminder goes: to `to`, or nowhere when that is null. A different instant is a
 * separate commitment and leaves the clock alone. `reminder` is the reminder as it was before.
 * Returns what Undo needs to put it back.
 */
export async function moveFollowUpOf(
  userId: string,
  reminder: { contactId: string | null; dueDate: Date | null },
  to: Date | null
): Promise<ClearedFollowUp | undefined> {
  if (!reminder.contactId || !reminder.dueDate) return undefined;
  const db = await getDb();
  const mine = and(eq(contacts.id, reminder.contactId), eq(contacts.userId, userId));
  const contact = await db.query.contacts.findFirst({
    where: mine,
    columns: { nextFollowUpAt: true, followUpStatus: true },
  });
  if (contact?.nextFollowUpAt?.getTime() !== reminder.dueDate.getTime()) return undefined;
  await db
    .update(contacts)
    .set({ nextFollowUpAt: to, followUpStatus: to ? "pending" : "none", updatedAt: new Date() })
    .where(mine);
  return {
    contactId: reminder.contactId,
    previousNextFollowUpAt: reminder.dueDate.toISOString(),
    previousFollowUpStatus: contact.followUpStatus ?? null,
  };
}

/** Finishing or deleting a reminder ends the follow-up it is. */
const clearFollowUpOf = (userId: string, reminder: { contactId: string | null; dueDate: Date | null }) =>
  moveFollowUpOf(userId, reminder, null);

/**
 * Undo `clearFollowUpOf`, only while the clock is still what it left (cleared): a follow-up
 * booked since is newer and wins — the same rule as `unsnoozeReminder`.
 */
async function restoreFollowUp(userId: string, cleared: ClearedFollowUp): Promise<void> {
  const db = await getDb();
  await db
    .update(contacts)
    .set({
      nextFollowUpAt: new Date(cleared.previousNextFollowUpAt),
      followUpStatus: cleared.previousFollowUpStatus,
      updatedAt: new Date(),
    })
    .where(and(eq(contacts.id, cleared.contactId), eq(contacts.userId, userId), isNull(contacts.nextFollowUpAt)));
}

/**
 * Days between completing a follow-up and when it was due, rounded to the nearest whole day:
 * positive when late, negative when early, 0 within about half a day either way. Due dates are
 * date-only (noon UTC), so "completed the next morning" reads as 1 day late and "completed
 * two days before" as 2 early, where truncating would call both of those a day less.
 * `null` for a reminder with no due date, where "late" has no meaning (the property is then
 * omitted from the event).
 */
export function daysLate(completedAt: Date, dueDate: Date | null): number | null {
  if (!dueDate) return null;
  // `|| 0` turns -0 (a completion a few hours early) into 0.
  return Math.round((completedAt.getTime() - dueDate.getTime()) / 86_400_000) || 0;
}

export type CompleteReminderOptions = {
  /**
   * Which control completed it, for `followup_completed`. Defaults to "list". Pass `null` to
   * stamp `completed_at` without recording the event (a completion the person did not make).
   */
  via?: (typeof FOLLOWUP_VIA)[number] | null;
};

export async function completeReminder(
  userId: string,
  reminderId: string,
  options: CompleteReminderOptions = {}
): Promise<CompletionSnapshot | null> {
  const db = await getDb();
  const reminder = await db.query.reminders.findFirst({
    where: and(eq(reminders.id, reminderId), eq(reminders.userId, userId)),
    columns: { status: true, contactId: true, dueDate: true },
  });
  if (!reminder) return null;

  // `completed_at` is stamped on the transition only. A reminder that is already done keeps
  // the instant it was first completed (a double-click, a retry, an offline replay), and a
  // legacy done row stays NULL = unknown rather than being dated to today. The guard also
  // makes the transition atomic, so exactly one of two racing calls records the event.
  const completedAt = new Date();
  const transitioned = await db
    .update(reminders)
    .set({ status: "done", completedAt })
    .where(and(eq(reminders.id, reminderId), eq(reminders.userId, userId), ne(reminders.status, "done")))
    .returning(); // bare: a field selector breaks over the Db union

  if (transitioned.length > 0 && options.via !== null) {
    const late = daysLate(completedAt, reminder.dueDate);
    // Deterministic id: the same completion replayed lands on the same row.
    track(
      "followup_completed",
      { reminder_id: reminderId, via: options.via ?? "list", ...(late === null ? {} : { days_late: late }) },
      { userId, id: eventId("followup_completed", reminderId, completedAt.toISOString()), occurredAt: completedAt }
    );
  }

  // Only the OPEN items. This used to set every linked item to done, which also
  // re-stamped `completedAt` on items finished days earlier — a silent rewrite of when
  // they were done, and the reason an Undo could not tell which items it had closed.
  const closed = await db
    .update(actionItems)
    .set({ status: "done", completedAt: new Date() })
    .where(
      and(
        eq(actionItems.userId, userId),
        eq(actionItems.reminderId, reminderId),
        eq(actionItems.status, "open")
      )
    )
    .returning();

  const clearedFollowUp = await clearFollowUpOf(userId, reminder);

  return {
    reminderId,
    previousStatus: reminder.status,
    closedActionItemIds: closed.map((row) => row.id),
    ...(clearedFollowUp ? { clearedFollowUp } : {}),
  };
}

/**
 * Reverse a `completeReminder`: the reminder's status, and the action items that call
 * closed — not every item on the reminder, because some were already done beforehand and
 * reopening those would undo the person's own earlier work. Only acts on a reminder that
 * is still done; if it has moved on since, there is nothing honest to undo.
 */
export async function reopenReminder(
  userId: string,
  snap: CompletionSnapshot
): Promise<{ restored: boolean }> {
  const db = await getDb();
  const reminder = await db.query.reminders.findFirst({
    where: and(eq(reminders.id, snap.reminderId), eq(reminders.userId, userId)),
    columns: { status: true },
  });
  if (!reminder || reminder.status !== "done") return { restored: false };

  await db
    .update(reminders)
    // Reopened: no longer completed. (Never "done" here: `validCompletionSnapshot` refuses it.)
    .set(
      snap.previousStatus === "done"
        ? { status: snap.previousStatus }
        : { status: snap.previousStatus, completedAt: null }
    )
    .where(and(eq(reminders.id, snap.reminderId), eq(reminders.userId, userId)));

  if (snap.closedActionItemIds.length > 0) {
    await db
      .update(actionItems)
      .set({ status: "open", completedAt: null })
      .where(
        and(
          eq(actionItems.userId, userId),
          // The ids come from the client: only this reminder's items, as completing it closed.
          eq(actionItems.reminderId, snap.reminderId),
          inArray(actionItems.id, snap.closedActionItemIds)
        )
      );
  }

  if (snap.clearedFollowUp) await restoreFollowUp(userId, snap.clearedFollowUp);

  return { restored: true };
}

/**
 * What `dismissReminder` changed. Deleting a reminder is a soft delete to `dismissed` —
 * the status a note-batch undo already writes — so the row's `item_hash` keeps blocking a
 * re-paste from recreating it, and so an Undo has something to put back.
 */
export type DismissSnapshot = {
  reminderId: string;
  previousStatus: string;
  clearedFollowUp?: ClearedFollowUp;
};

export async function dismissReminder(
  userId: string,
  reminderId: string
): Promise<DismissSnapshot | null> {
  const db = await getDb();
  const reminder = await db.query.reminders.findFirst({
    where: and(eq(reminders.id, reminderId), eq(reminders.userId, userId)),
    columns: { status: true, contactId: true, dueDate: true },
  });
  if (!reminder || reminder.status === "dismissed") return null;

  await db
    .update(reminders)
    .set({ status: "dismissed" })
    .where(and(eq(reminders.id, reminderId), eq(reminders.userId, userId)));

  // One per reminder: a dismiss, restore and second dismiss is still "dismissed once".
  track("followup_dismissed", { reminder_id: reminderId }, { userId, id: eventId("followup_dismissed", reminderId) });

  const clearedFollowUp = await clearFollowUpOf(userId, reminder);
  return { reminderId, previousStatus: reminder.status, ...(clearedFollowUp ? { clearedFollowUp } : {}) };
}

/** Reverse a `dismissReminder`, only while the reminder is still dismissed. */
export async function restoreDismissedReminder(
  userId: string,
  snap: DismissSnapshot
): Promise<{ restored: boolean }> {
  const db = await getDb();
  const restored = await db
    .update(reminders)
    .set({ status: snap.previousStatus })
    .where(
      and(
        eq(reminders.id, snap.reminderId),
        eq(reminders.userId, userId),
        eq(reminders.status, "dismissed")
      )
    )
    .returning(); // bare: a field selector breaks over the Db union
  if (restored.length > 0 && snap.clearedFollowUp) await restoreFollowUp(userId, snap.clearedFollowUp);
  return { restored: restored.length > 0 };
}
