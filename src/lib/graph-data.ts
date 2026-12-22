import { desc, eq, sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { contactTags, contactTouchCounts, contacts, tags as tagsTable, userGoals } from "@/db/schema";
import type { UserProfile } from "@/lib/auth";
import { ABSOLUTE_TIER_CUTOFFS } from "@/lib/closeness";
import type { ClosenessBreakdown } from "@/lib/closeness";
import { ensureStoredScoresState } from "@/lib/closeness-cohort";
import { isCometContact, pickClusterComets } from "@/lib/comet";
import {
  buildConstellationClusters,
  toNamedGraphClusters,
} from "@/lib/constellation-clusters";
import { clientAvatarUrlSql } from "@/lib/contact-avatar-sql";
import { getConstellationConfig } from "@/lib/constellation-config";
import type { ConstellationThresholds } from "@/lib/constellation-eligibility";
import { contactsWithNotes, eligibleSql, scalar, userTagPredicate } from "@/lib/constellation-sql";
import { GRAPH_DRAW_MAX } from "@/lib/graph/draw-cap";
import { ensureUserSettings } from "@/lib/user-settings";
import { notePhaseMs, phaseTimesActive, timePhase } from "@/lib/phase-timer";

/**
 * The constellation payload, as a plain function of `userId`.
 *
 * Lives here rather than in `src/actions/graph.ts` so the query-budget smoke test can
 * call it without a Clerk session or a request scope — the server action is a thin
 * wrapper that resolves the user and hands over the profile lookup as a promise.
 */
export type GraphCluster = {
  /** @deprecated use `name` — kept for UI that keyed on company */
  company: string;
  id: string;
  name: string;
  kind: "company" | "school" | "industry" | "other";
  count: number;
  contactIds: string[];
};

export type UserSocialLinks = {
  linkedin?: string;
  twitter?: string;
  github?: string;
  website?: string;
};

/**
 * Which slice of the network to ship.
 *
 * `"engaged"` is the default and the product's intent: the chart is the people you actually
 * know. `"all"` is the explicit escape hatch behind the chart's "show all" control, fetched
 * only when someone asks for it.
 *
 * The distinction exists for weight, not just for looks. At 3,000 contacts this payload is
 * ~2.1 MB — 741 bytes a head — so shipping everyone and hiding most of them in the browser
 * would mean every visit paid the full cost of a view it wasn't showing. Filtering here is
 * what keeps the option to see everything from taxing the default.
 */
export type GraphScope = "engaged" | "all";

/** `GRAPH_DRAW_MAX`, unless a smoke lowered it so it need not seed thousands of contacts. */
let drawMax = GRAPH_DRAW_MAX;

/** Tests only: draw at most `max` stars (omit to restore `GRAPH_DRAW_MAX`). */
export function setGraphDrawMaxForTests(max?: number) {
  drawMax = max ?? GRAPH_DRAW_MAX;
}

export async function loadGraphData(
  userId: string,
  options: {
    profile: Promise<UserProfile | null> | UserProfile | null;
    scope?: GraphScope;
    /**
     * The version token this payload answers to (`constellation-version.ts`), read BEFORE the
     * reads below so a write landing between them leaves the token behind the data, never ahead.
     * Carried in `summary.version` for the chart's next conditional refetch; absent, the payload
     * is exactly what it was.
     */
    version?: string;
  }
) {
  const db = await getDb();
  // Memoised per instance for a few seconds, so most renders skip its one-row read. Awaited
  // first because both reads below are shaped by it: the thresholds decide who is drawable,
  // and the filter decides whether the drawn read keeps only them.
  const constellationConfig = await getConstellationConfig();
  const filterActive = constellationConfig.enabled && options.scope !== "all";
  // One instant for "overdue", taken before the reads, as the dashboard does.
  const now = new Date();

  /*
   * The chart is answered from the STORED scores, the way the dashboard answers its preview:
   * Postgres decides who is drawable (`eligibleSql`, the SQL form of `constellationEligibility`)
   * and counts the whole network, and only the contacts the chart draws cross the wire.
   *
   * This used to load every contact, every contact's tags and the whole closeness cohort
   * (every breakdown, every touch tally) into memory and decide eligibility in JS — at 20k
   * contacts, 20k rows read three times over to draw a few hundred. The stored scores first
   * have to be what the cohort read would have made them (`ensureStoredScoresCurrent`); that
   * check runs alongside the reads, and on the rare load where it rescored anyone the two
   * score-dependent reads are simply taken again. `scripts/smoke-graph-parity.ts` holds the
   * payload to what the in-memory version produced.
   */
  const limit = drawMax;
  const reads = () =>
    Promise.all([
      timePhase("graph.rows", () => loadDrawnRows(userId, constellationConfig.thresholds, filterActive, limit)),
      timePhase("graph.totals", () => loadNetworkTotals(userId, constellationConfig.thresholds, now)),
    ]);
  const firstReads = reads();
  firstReads.catch(() => {});

  const [scores, goals, settings] = await Promise.all([
    timePhase("graph.check", () => ensureStoredScoresState(userId)),
    db.query.userGoals.findMany({
      where: eq(userGoals.userId, userId),
      orderBy: [desc(userGoals.createdAt)],
    }),
    // The request-cached row `requireUserForSurface` already read on the page render — a
    // round trip saved there. In the Server Action refetches `cache()` is a pass-through and
    // this is the same single read the old `findFirst` was.
    ensureUserSettings(userId),
  ]);
  const [rows, totals] = scores.changed ? await reads() : await firstReads;
  // More drawable contacts than the chart draws: the drawn read kept the closest `limit`.
  const capped = (filterActive ? totals.eligible : totals.total) > limit;

  const assembleStart = phaseTimesActive() ? performance.now() : 0;
  // The keys, and their order, are the payload's: the wire encoding and the behaviour golden
  // both see them.
  const visibleContacts = rows.map((c) => {
    const tags = c.tags ?? [];
    const dormant = isCometContact(c.last_interaction_at);
    return {
      id: c.id,
      fullName: c.full_name,
      preferredName: c.preferred_name,
      company: c.company,
      school: c.school,
      // Only when set: it feeds the industry constellation tier, and most contacts have none.
      ...(c.industry?.trim() ? { industry: c.industry } : {}),
      title: c.title,
      relationshipScore: Number(c.relationship_score),
      // An unscored contact reads as the cohort read left it: closeness 0, the outer ring.
      closeness: c.scored ? (c.closeness ?? 0) : 0,
      closenessTier: c.scored ? (c.tier ?? "outer") : "outer",
      orbitScore: c.scored ? (c.orbit_score ?? 1) : 1,
      lastInteractionAt: c.last_interaction_at,
      hasLoggedInteraction: Boolean(c.interacted),
      nextFollowUpAt: c.next_follow_up_at,
      tags,
      // The summary and facts stay: the keyword filter and instant search read them for
      // everyone. How you met, contact details and interests are only ever shown for the one
      // star the inspect panel opens, so they are fetched then (`getGraphContactDetail`)
      // rather than shipped for every contact — ~210 of the ~690 bytes a contact cost.
      aiSummary: c.ai_summary,
      keyFacts: c.key_facts,
      profileImageUrl: c.avatar_url,
      dormant,
      substantive: Boolean(c.eligible),
    };
  });

  /*
   * The payload carries only what the chart will draw.
   *
   * An earlier cut shipped everyone and filtered in the browser, which kept a few things
   * trivially consistent but meant every visit paid the full weight of the unfiltered view —
   * ~2.1 MB at 3,000 contacts — to render a fraction of it. The option to see everything is
   * not allowed to tax the default, so the split happens in the drawn read and `scope: "all"`
   * is fetched only when someone actually asks for it.
   *
   * What that costs, and why each is fine:
   *   - `summary.total` and `scoreCounts`: counted over ALL rows (`loadNetworkTotals`), not the
   *     visible set, so the numbers keep describing the network rather than the picture.
   *   - The comet list: scoped to people you have actually engaged with, which is what
   *     "re-engage" was always meant to mean — 400 LinkedIn connections you never spoke to
   *     were never really "drifting".
   */
  const { clusters: built } = buildConstellationClusters(visibleContacts);
  const clusters: GraphCluster[] = toNamedGraphClusters(built);

  // A few comets per cluster, not every year-quiet contact (see COMETS_PER_CLUSTER). Written onto
  // the payload so the red stars, the Re-engage list and the comet count all agree.
  const comets = pickClusterComets(visibleContacts, built);
  for (const c of visibleContacts) c.dormant = comets.has(c.id);

  // The filter dropdowns list what is actually on the chart. An option that can only ever
  // yield an empty sky is a dead end, and the user has no way to see why.
  const companies = [
    ...new Set(
      visibleContacts.map((c) => (c.company || "").trim()).filter(Boolean)
    ),
  ].sort((a, b) => a.localeCompare(b));

  const schools = [
    ...new Set(
      visibleContacts.map((c) => (c.school || "").trim()).filter(Boolean)
    ),
  ].sort((a, b) => a.localeCompare(b));

  const tags = [...new Set(visibleContacts.flatMap((c) => c.tags))];

  notePhaseMs("graph.assemble", assembleStart);

  const socialLinks = (settings?.socialLinks || {});
  // Awaited last so the Clerk profile round trip overlaps the reads, not precedes them.
  const profile = await options.profile;

  return {
    contacts: visibleContacts,
    companies,
    schools,
    tags,
    clusters,
    userId,
    summary: {
      total: totals.total,
      companyCount: companies.length,
      scoreCounts: totals.scoreCounts,
      strongTies: totals.strongTies,
      dormantCount: comets.size,
      overdueCount: totals.overdue,
      /**
       * What the chart is currently showing, and what it would show the other way.
       *
       * `available` is what makes the "show all" control honest: the chip can say how many
       * more there are without this payload having to carry them.
       */
      constellationFilter: {
        active: filterActive,
        /** True when the operator has the feature on at all, whatever this request asked for. */
        enabled: constellationConfig.enabled,
        scope: (options.scope ?? "engaged"),
        shown: visibleContacts.length,
        engaged: totals.eligible,
        available: totals.total,
        // Only when it applies, so a network under the cap ships exactly what it always did.
        ...(capped ? { capped: true as const, limit } : {}),
      },
      userName: profile?.name || "You",
      userImageUrl: profile?.imageUrl || null,
      userEmail: profile?.email || null,
      socialLinks,
      goals: goals
        .filter((g) => g.active === 1)
        .map((g) => ({ id: g.id, text: g.text })),
      // Scoring was left to a background recalibration, so some or all of these contacts read
      // as unscored for now. The chart says so and fetches again shortly.
      ...(scores.pending ? { scoresPending: true as const } : {}),
      ...(options.version ? { version: options.version } : {}),
    },
  };
}

/**
 * The FROM both reads share: each contact with its touch tallies (`contact_touch_counts`,
 * kept by triggers — the cohort's `constellationSignals` and `interactedIds`), its user-tag
 * count (`userTagCount`, over import source tags excluded) and whether it has notes, read
 * from `contacts_with_notes_idx` rather than from the notes. `eligible` is
 * `constellationEligibility` over them.
 */
function constellationSource(userId: string, thresholds: ConstellationThresholds) {
  const ctes = sql`
      with tagn as (
        select ${contactTags.contactId} as contact_id, count(*)::int as n
          from ${contactTags}
          join ${contacts} on ${contacts.id} = ${contactTags.contactId}
          join ${tagsTable} on ${tagsTable.id} = ${contactTags.tagId}
         where ${contacts.userId} = ${userId}
           and ${userTagPredicate()}
         group by ${contactTags.contactId}
      )`;
  const from = sql`${contacts}
        left join ${contactTouchCounts} as touch on touch.contact_id = contacts.id
        left join tagn on tagn.contact_id = contacts.id
        left join ${contactsWithNotes(userId)} as noted on noted.id = contacts.id`;
  return { ctes, from, eligible: eligibleSql(thresholds, sql`(noted.id is not null)`) };
}

type DrawnRow = {
  id: string;
  full_name: string;
  preferred_name: string | null;
  company: string | null;
  school: string | null;
  industry: string | null;
  title: string | null;
  relationship_score: number;
  closeness: number | null;
  tier: ClosenessBreakdown["tier"] | null;
  orbit_score: number | null;
  scored: boolean;
  last_interaction_at: Date | null;
  next_follow_up_at: Date | null;
  interacted: boolean;
  eligible: boolean;
  tags: string[] | null;
  ai_summary: string | null;
  key_facts: string[] | null;
  avatar_url: string | null;
};

/** A timestamp as the Drizzle column read it: drivers hand raw SQL either a Date or text. */
function asDate(value: unknown): Date | null {
  if (value == null) return null;
  return value instanceof Date ? value : new Date(String(value));
}

/**
 * The contacts the chart draws — the drawable ones when the filter is on, everyone when it
 * is off — with exactly what the payload ships for each, in heap order, as the scan was.
 *
 * At most `limit` of them (`GRAPH_DRAW_MAX`): when there are more, the ones that matter
 * most — pinned in, then the highest stored closeness, then the most recently in touch, then
 * by id so the cut is stable. The cut is taken over ids first and only those rows are then
 * read in full, so tag names (a per-row lookup on `contact_tags_contact_idx`, in the order
 * they were added) and the avatar expression are paid for by drawn contacts alone.
 */
async function loadDrawnRows(
  userId: string,
  thresholds: ConstellationThresholds,
  filterActive: boolean,
  limit: number
): Promise<DrawnRow[]> {
  const db = await getDb();
  const { ctes, from, eligible } = constellationSource(userId, thresholds);
  const rows = rowsOf<DrawnRow>(
    await db.execute(sql`
      ${ctes},
      drawn as (
        select contacts.id, contacts.ctid as row_order
          from ${from}
         where contacts.user_id = ${userId}
           ${filterActive ? sql`and ${eligible}` : sql``}
         order by coalesce(contacts.constellation_pin = 'in', false) desc,
                  ${scalar("raw")} desc nulls last,
                  contacts.last_interaction_at desc nulls last,
                  contacts.id
         limit ${limit}
      )
      select contacts.id, contacts.full_name, contacts.preferred_name, contacts.company,
             contacts.school, contacts.industry, contacts.title, contacts.relationship_score,
             ${scalar("closeness")} as closeness, (contacts.closeness_breakdown->>'tier') as tier,
             ${scalar("orbitScore")} as orbit_score, (contacts.closeness_breakdown is not null) as scored,
             contacts.last_interaction_at, contacts.next_follow_up_at,
             coalesce(touch.total, 0) > 0 as interacted, ${eligible} as eligible,
             (select jsonb_agg(${tagsTable.name} order by ${contactTags}.ctid)
                from ${contactTags} join ${tagsTable} on ${tagsTable.id} = ${contactTags.tagId}
               where ${contactTags.contactId} = contacts.id) as tags,
             contacts.ai_summary, contacts.key_facts, ${clientAvatarUrlSql} as avatar_url
        from drawn
        join (${from}) on contacts.id = drawn.id
       order by drawn.row_order
    `)
  );
  for (const r of rows) {
    r.last_interaction_at = asDate(r.last_interaction_at);
    r.next_follow_up_at = asDate(r.next_follow_up_at);
  }
  return rows;
}

type NetworkTotals = {
  total: number;
  eligible: number;
  strongTies: number;
  overdue: number;
  scoreCounts: Record<number, number>;
};

/**
 * The whole-network figures the summary reports, over every contact rather than the drawn
 * ones: how many there are and how many are drawable, the orbit-score histogram (an unscored
 * contact counting as 1, as the chart draws it), strong ties by ABSOLUTE closeness (a stored
 * raw score at or above the mid cutoff — rings are quota shares, so ring 4 + 5 would read a
 * fixed 22% of any network) and follow-ups already due at `now`.
 */
async function loadNetworkTotals(
  userId: string,
  thresholds: ConstellationThresholds,
  now: Date
): Promise<NetworkTotals> {
  const db = await getDb();
  const { ctes, from, eligible } = constellationSource(userId, thresholds);
  const rows = rowsOf<{ s: number; n: number; eligible: number; strong: number; overdue: number }>(
    await db.execute(sql`
      ${ctes}
      select least(5, greatest(1, coalesce(nullif(coalesce(${scalar("orbitScore")}, 1), 0), 2)))::float8 as s,
             count(*)::int as n,
             (count(*) filter (where ${eligible}))::int as eligible,
             (count(*) filter (where ${scalar("raw")} >= ${ABSOLUTE_TIER_CUTOFFS.mid}::float8))::int as strong,
             (count(*) filter (where contacts.next_follow_up_at < ${now.toISOString()}::timestamptz))::int as overdue
        from ${from}
       where contacts.user_id = ${userId}
       group by 1
       order by 1
    `)
  );
  const totals: NetworkTotals = { total: 0, eligible: 0, strongTies: 0, overdue: 0, scoreCounts: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } };
  for (const r of rows) {
    const n = Number(r.n);
    totals.total += n;
    totals.eligible += Number(r.eligible);
    totals.strongTies += Number(r.strong);
    totals.overdue += Number(r.overdue);
    const s = Number(r.s);
    totals.scoreCounts[s] = (totals.scoreCounts[s] || 0) + n;
  }
  return totals;
}
