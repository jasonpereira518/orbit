import { desc, eq } from "drizzle-orm";
import { getDb } from "../../src/db";
import { contacts, userGoals } from "../../src/db/schema";
import type { UserProfile } from "../../src/lib/auth";
import { closenessTier } from "../../src/lib/closeness";
import { getClosenessCohort } from "../../src/lib/closeness-cohort";
import { isCometContact, pickClusterComets } from "../../src/lib/comet";
import {
  buildConstellationClusters,
  toNamedGraphClusters,
} from "../../src/lib/constellation-clusters";
import { clientAvatarUrlSql } from "../../src/lib/contact-avatar-sql";
import { contactHasNotesSql } from "../../src/lib/contact-notes-sql";
import { getConstellationConfig } from "../../src/lib/constellation-config";
import { constellationEligibility, userTagCount } from "../../src/lib/constellation-eligibility";
import { ensureUserSettings } from "../../src/lib/user-settings";
import { asContactTags, loadTagNamesByContact } from "../../src/lib/contact-tag-names";

import type { GraphCluster, GraphScope } from "../../src/lib/graph-data";

/**
 * FROZEN: `loadGraphData` as it was before it moved onto the stored scores and SQL
 * eligibility (the closeness cohort read, a whole-network scan, eligibility in JS).
 * `scripts/smoke-graph-parity.ts` holds the current loader to this one's output. Do not
 * "fix" or modernise it: its only job is to be the old behaviour.
 */
export async function loadGraphDataLegacy(
  userId: string,
  options: {
    profile: Promise<UserProfile | null> | UserProfile | null;
    scope?: GraphScope;
  }
) {
  const db = await getDb();

  // `timePhase` (an async function) pins a single execution: a drizzle query builder is a
  // lazy thenable that re-runs on every await, so handing the bare builder to the
  // cohort would quietly issue the same scan twice.
  const scanPromise = (async () =>
    db.query.contacts.findMany({
      where: eq(contacts.userId, userId),
      columns: {
        id: true,
        fullName: true,
        preferredName: true,
        company: true,
        school: true,
        title: true,
        relationshipScore: true,
        statedCloseness: true,
        // Constellation eligibility inputs. `priorityLevel` and `constellationPin` are the
        // only additions; the rest were already here.
        priorityLevel: true,
        constellationPin: true,
        lastInteractionAt: true,
        firstInteractionAt: true,
        nextFollowUpAt: true,
        aiSummary: true,
        keyFacts: true,
        howMet: true,
        metContext: true,
        dateMet: true,
        // Omit notes (heavy) from graph payload
        notes: false,
        sharedInterests: true,
        email: true,
        phone: true,
        linkedinUrl: true,
        website: true,
        // Never the column itself — base64 up to 120 KB per row. See contact-avatar-sql.ts.
        profileImageUrl: false,
        createdAt: true,
        industry: true,
      },
      extras: {
        avatarUrl: clientAvatarUrlSql.as("avatar_url"),
        // Computed, never the column: `notes` is multi-KB per row and deliberately excluded
        // above, and `smoke-page-budgets` asserts it never appears bare in this scan.
        hasNotes: contactHasNotesSql.as("has_notes"),
      },
    })
  )();
  // Tag names for every contact as one grouped read beside the scan, merged back into the
  // `contactTags` shape the scan used to carry (and that the cohort donation below expects).
  // See contact-tag-names.ts for why this is not a `with` on the scan.
  const tagNamesPromise = loadTagNamesByContact(userId);
  const contactRowsPromise = Promise.all([scanPromise, tagNamesPromise]).then(
    ([scanned, tagNames]) =>
      scanned.map((c) => ({ ...c, contactTags: asContactTags(tagNames.get(c.id)) }))
  );

  const [rows, goals, settings, closenessCohort, constellationConfig] = await Promise.all([
    contactRowsPromise,
    db.query.userGoals.findMany({
      where: eq(userGoals.userId, userId),
      orderBy: [desc(userGoals.createdAt)],
    }),
    // The request-cached row `requireUserForSurface` already read on the page render — a
    // round trip saved there. In the Server Action refetches `cache()` is a pass-through and
    // this is the same single read the old `findFirst` was.
    ensureUserSettings(userId),
    // Donates the scan above rather than repeating it.
    getClosenessCohort(userId, contactRowsPromise),
    // The one statement this feature adds — a one-row select on a singleton table, and the
    // reason `smoke-page-budgets` allows the graph 9 statements rather than 8. Memoised per
    // instance for a few seconds, so most renders skip it.
    getConstellationConfig(),
  ]);

  const graphContacts = rows.map((c) => {
    const tags = c.contactTags.map((ct) => ct.tag.name);
    const breakdown = closenessCohort.byId.get(c.id);
    const dormant = isCometContact(c.lastInteractionAt);
    return {
      id: c.id,
      fullName: c.fullName,
      preferredName: c.preferredName,
      company: c.company,
      school: c.school,
      // Only when set: it feeds the industry constellation tier, and most contacts have none.
      ...(c.industry?.trim() ? { industry: c.industry } : {}),
      title: c.title,
      relationshipScore: c.relationshipScore,
      closeness: breakdown?.closeness ?? 0,
      closenessTier: breakdown?.tier ?? ("outer" as const),
      orbitScore: breakdown?.orbitScore ?? 1,
      lastInteractionAt: c.lastInteractionAt,
      hasLoggedInteraction: closenessCohort.interactedIds.has(c.id),
      nextFollowUpAt: c.nextFollowUpAt,
      tags,
      // The summary and facts stay: the keyword filter and instant search read them for
      // everyone. How you met, contact details and interests are only ever shown for the one
      // star the inspect panel opens, so they are fetched then (`getGraphContactDetail`)
      // rather than shipped for every contact — ~210 of the ~690 bytes a contact cost.
      aiSummary: c.aiSummary,
      keyFacts: c.keyFacts,
      profileImageUrl: c.avatarUrl,
      dormant,
      substantive: constellationEligibility(
        closenessCohort.constellationSignals.get(c.id),
        {
          pin: c.constellationPin,
          hasNotesText: Boolean(c.hasNotes),
          statedCloseness: c.statedCloseness,
          priorityLevel: c.priorityLevel,
          nextFollowUpAt: c.nextFollowUpAt,
          userTagCount: userTagCount(tags),
        },
        constellationConfig.thresholds
      ).eligible,
    };
  });

  /*
   * The payload carries only what the chart will draw.
   *
   * An earlier cut shipped everyone and filtered in the browser, which kept a few things
   * trivially consistent but meant every visit paid the full weight of the unfiltered view —
   * ~2.1 MB at 3,000 contacts — to render a fraction of it. The option to see everything is
   * not allowed to tax the default, so the split happens here and `scope: "all"` is fetched
   * only when someone actually asks for it.
   *
   * What that costs, and why each is fine:
   *   - `summary.total` and `scoreCounts`: computed over ALL rows below, not the visible set,
   *     so the numbers keep describing the network rather than the picture.
   *   - The comet list: now scoped to people you have actually engaged with, which is what
   *     "re-engage" was always meant to mean — 400 LinkedIn connections you never spoke to
   *     were never really "drifting".
   */
  const eligibleCount = graphContacts.filter((c) => c.substantive).length;
  const filterActive = constellationConfig.enabled && options.scope !== "all";
  const visibleContacts = filterActive
    ? graphContacts.filter((c) => c.substantive)
    : graphContacts;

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

  const scoreCounts: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const dormantCount = comets.size;
  let overdueCount = 0;
  // Counted from the absolute score, not from the rings above: rings are quota
  // shares, so ring 4 + ring 5 is a fixed 22% of any network and would report
  // the same "strong ties" number however warm or cold things actually are.
  let strongTies = 0;
  for (const c of graphContacts) {
    const s = Math.min(5, Math.max(1, (c.orbitScore ?? c.relationshipScore) || 2));
    scoreCounts[s] = (scoreCounts[s] || 0) + 1;
    const raw = closenessCohort.byId.get(c.id)?.raw;
    if (raw != null && closenessTier(raw) !== "outer") strongTies += 1;
    if (c.nextFollowUpAt && new Date(c.nextFollowUpAt).getTime() < Date.now()) {
      overdueCount += 1;
    }
  }

  const socialLinks = (settings?.socialLinks || {});
  // Awaited last so the Clerk profile round trip overlaps the scan, not precedes it.
  const profile = await options.profile;

  return {
    contacts: visibleContacts,
    companies,
    schools,
    tags,
    clusters,
    userId,
    summary: {
      total: rows.length,
      companyCount: companies.length,
      scoreCounts,
      strongTies,
      dormantCount,
      overdueCount,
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
        engaged: eligibleCount,
        available: graphContacts.length,
      },
      userName: profile?.name || "You",
      userImageUrl: profile?.imageUrl || null,
      userEmail: profile?.email || null,
      socialLinks,
      goals: goals
        .filter((g) => g.active === 1)
        .map((g) => ({ id: g.id, text: g.text })),
    },
  };
}

