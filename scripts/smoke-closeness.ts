/**
 * Exercises the closeness formula and its cohort normalization. No DB, no network.
 * Run: npx tsx scripts/smoke-closeness.ts
 */

import { isCoveredByConnectedSource } from "../src/lib/closeness-evidence";
import {
  applyClosenessCohort,
  buildClosenessCohort,
  closenessTier,
  closenessToOrbitScore,
  cohortPercentile,
  computeClosenessForAll,
  computeRawCloseness,
  NO_INTERACTION_RECENCY,
  recencyComponent,
  goalRelevanceComponent,
  type ClosenessContact,
  type RawClosenessBreakdown,
} from "../src/lib/closeness";
import {
  computeEvidence,
  computePrior,
  EVIDENCE_FLOOR,
  PRIOR_MAX,
  PRIOR_MIN,
  publicEmailDomain,
} from "../src/lib/closeness-evidence";
import { mentionsTerm } from "../src/lib/search-tokens";
import { selectTriageCandidates } from "../src/lib/triage-candidates";
import { depthComponent, overlapAffinity } from "../src/lib/closeness-depth";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) {
    throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  }
  console.log(`  ok  ${label}`);
}

const DAY = 24 * 60 * 60 * 1000;
const daysAgoDate = (d: number) => new Date(Date.now() - d * DAY);

/** Prints a 10-bin distribution histogram of values in [0,1]. */
function histogram(xs: number[], label: string) {
  const bins = new Array(10).fill(0);
  for (const x of xs) bins[Math.min(9, Math.floor(x * 10))] += 1;
  console.log(`\n  ${label}`);
  bins.forEach((count, i) => {
    const bar = "█".repeat(Math.round((count / xs.length) * 60));
    console.log(
      `    ${String(i * 10).padStart(3)}–${String(i * 10 + 10).padStart(3)}% ${bar} ${count}`
    );
  });
}

function person(
  over: Partial<ClosenessContact> & { id?: string } = {}
): ClosenessContact & { id: string } {
  const base = {
    id: "c0",
    relationshipScore: 3,
    statedCloseness: 3,
    lastInteractionAt: daysAgoDate(30),
    createdAt: daysAgoDate(400),
    dateMet: null,
    firstInteractionAt: null,
    coveredByConnectedSource: false,
    company: "Acme",
    title: "Engineer",
    industry: null,
    howMet: null,
    notes: null,
    aiSummary: null,
    keyFacts: null,
    sharedInterests: null,
    tags: null,
    ...over,
  };
  return {
    ...base,
    // A fixture that sets `lastInteractionAt` means "we have actually spoken to
    // this person", so an interactions row exists. The case where the column is
    // set but nothing was ever logged is what an *import* looks like, and that
    // has its own builder — `importedContact` below.
    hasLoggedInteraction: over.hasLoggedInteraction ?? !!base.lastInteractionAt,
  };
}

/**
 * A contact exactly as `contactInsertValues` (src/lib/contact-writes.ts) writes
 * one on a bulk import. Every field here is copied from that function, not
 * chosen for convenience:
 *
 *   relationshipScore  `input.relationshipScore ?? 2`   — every importer passes 2
 *   statedCloseness    `input.statedCloseness ?? null`  — importers pass none
 *   dateMet            parsed `Connected On`, or null
 *   firstInteractionAt `dateMet ?? now`
 *   lastInteractionAt  `metAt ?? now`   <-- non-null for EVERY imported contact
 *
 * That last line is the whole reason this builder exists. A fixture that sets
 * `lastInteractionAt: null` describes a row no write path in this codebase
 * produces, and any assertion built on one is testing a shape that cannot
 * occur. `hasLoggedInteraction` is false because no `interactions` row is
 * written by any contacts import — only the LinkedIn *messages* import and the
 * calendar/mail syncs create those.
 */
function importedContact(over: {
  id: string;
  /** Parsed `Connected On`; null models Google/Outlook Contacts, which pass no date. */
  connectedDaysAgo: number | null;
  statedCloseness?: number | null;
  hasEmail?: boolean;
  mailConnected?: boolean;
  companyConcentration?: number;
}): ClosenessContact & { id: string } {
  const now = new Date();
  const metAt = over.connectedDaysAgo == null ? null : daysAgoDate(over.connectedDaysAgo);
  return {
    id: over.id,
    relationshipScore: 2,
    statedCloseness: over.statedCloseness ?? null,
    dateMet: metAt,
    firstInteractionAt: metAt ?? now,
    lastInteractionAt: metAt ?? now,
    hasLoggedInteraction: false,
    createdAt: now,
    coveredByConnectedSource: !!over.mailConnected && (over.hasEmail ?? false),
    company: "Acme",
    title: "Engineer",
    industry: null,
    howMet: null,
    notes: null,
    aiSummary: null,
    keyFacts: null,
    sharedInterests: null,
    tags: null,
    emailDomainMatchesUser: false,
    companyConcentration: over.companyConcentration ?? 1,
    schoolConcentration: 0,
  };
}

/** The pre-change formula, kept here purely to compare distributions. */
function legacyCloseness(c: ClosenessContact, goals: string[] = []) {
  const s = Math.min(5, Math.max(1, c.relationshipScore || 2)) / 5;
  const ref = c.lastInteractionAt || c.createdAt;
  const days = ref
    ? Math.floor((Date.now() - new Date(ref).getTime()) / DAY)
    : null;
  const recency = days === null ? 0.15 : days <= 0 ? 1 : Math.exp(-days / 45);
  return Math.min(1, Math.max(0, 0.4 * s + 0.4 * recency + 0.2 * (goals.length ? 0 : 0)));
}

console.log("\n1. Component monotonicity");
{
  const base = person();
  const raw = (over: Partial<ClosenessContact>, touches = 0) =>
    computeRawCloseness({ ...base, ...over }, [], touches).raw;

  check(
    "more recent scores higher",
    raw({ lastInteractionAt: daysAgoDate(5) }) >
      raw({ lastInteractionAt: daysAgoDate(200) })
  );
  check(
    "more frequent scores higher",
    raw({}, 10) > raw({}, 1),
    `${raw({}, 10)} vs ${raw({}, 1)}`
  );
  check(
    // strengthComponent now prefers statedCloseness over relationshipScore
    // (Task 5); the fixture's fixed statedCloseness default means overriding
    // relationshipScore alone no longer moves this component.
    "higher strength scores higher",
    raw({ statedCloseness: 5 }) > raw({ statedCloseness: 1 })
  );
  check(
    // The legacy fallback: contacts written before stated_closeness existed
    // have statedCloseness null and must still rank by relationshipScore.
    "legacy contacts still rank by relationshipScore",
    raw({ statedCloseness: null, relationshipScore: 5 }) >
      raw({ statedCloseness: null, relationshipScore: 1 })
  );
  check(
    "cadence has diminishing returns",
    raw({}, 2) - raw({}, 1) > raw({}, 12) - raw({}, 11)
  );
}

console.log("\n2. The long tail stays separable");
{
  const a = computeRawCloseness(
    person({ lastInteractionAt: daysAgoDate(400) }),
    [],
    0
  ).raw;
  const b = computeRawCloseness(
    person({ lastInteractionAt: daysAgoDate(700) }),
    [],
    0
  ).raw;
  check("400d and 700d idle still rank apart", a > b, `${a} vs ${b}`);
  check(
    "the gap survives float rounding",
    a - b > 1e-6,
    `gap ${(a - b).toExponential(2)}`
  );

  // The specific regression this replaced: exp(-d/45) has flattened out here,
  // so the old scores differ only far below anything the UI could show.
  const legacyHi = legacyCloseness(person({ lastInteractionAt: daysAgoDate(400) }));
  const legacyLo = legacyCloseness(person({ lastInteractionAt: daysAgoDate(700) }));
  const legacyGap = legacyHi - legacyLo;
  check(
    "old formula rendered them as the same percentage",
    Math.round(legacyHi * 100) === Math.round(legacyLo * 100),
    `${Math.round(legacyHi * 100)}% vs ${Math.round(legacyLo * 100)}%`
  );
  check(
    "new formula separates them by orders of magnitude more",
    a - b > legacyGap * 100,
    `new ${(a - b).toExponential(2)} vs old ${legacyGap.toExponential(2)}`
  );
}

console.log("\n3. Cold start falls back to absolute scoring");
{
  const five = Array.from({ length: 5 }, (_, i) =>
    person({ id: `c${i}`, relationshipScore: ((i % 5) + 1) as number })
  );
  const scored = computeClosenessForAll(five, []);
  for (const c of five) {
    const got = scored.get(c.id)!;
    const raw = computeRawCloseness(c, [], 0).raw;
    check(
      `  N=5 contact ${c.id} is pure absolute`,
      Math.abs(got.closeness - raw) < 1e-12
    );
  }

  const cohort = buildClosenessCohort(five.map((c) => computeRawCloseness(c, [], 0)));
  check(
    "  relative weight is 0 below 8 evidenced contacts",
    cohort.relativeWeight === 0
  );

  const many = Array.from({ length: 60 }, (_, i) =>
    person({ id: `c${i}`, relationshipScore: (i % 5) + 1 })
  );
  const bigCohort = buildClosenessCohort(
    many.map((c) => computeRawCloseness(c, [], 0))
  );
  check(
    "  relative weight reaches 0.5 at 40+",
    Math.abs(bigCohort.relativeWeight - 0.5) < 1e-12
  );

  const midContacts = Array.from({ length: 24 }, (_, i) =>
    computeRawCloseness(
      person({
        id: `m${i}`,
        statedCloseness: (i % 5) + 1,
        lastInteractionAt: daysAgoDate(i * 5),
      }),
      [],
      2
    )
  );
  const mid = buildClosenessCohort(midContacts);
  check(
    "  relative weight ramps in between",
    mid.relativeWeight > 0 && mid.relativeWeight < 0.5,
    String(mid.relativeWeight)
  );
}

console.log("\n4. Rings honour their quotas");
{
  const n = 200;
  const people = Array.from({ length: n }, (_, i) =>
    person({
      id: `c${i}`,
      relationshipScore: (i % 5) + 1,
      lastInteractionAt: daysAgoDate((i * 7) % 600),
    })
  );
  const scored = computeClosenessForAll(people, [], new Map(
    people.map((p, i) => [p.id, i % 9])
  ));

  const counts = [0, 0, 0, 0, 0, 0];
  for (const b of scored.values()) counts[b.orbitScore] += 1;

  const expected = { 5: 0.08, 4: 0.14, 3: 0.22, 2: 0.26, 1: 0.3 };
  for (const ring of [5, 4, 3, 2, 1] as const) {
    const share = counts[ring] / n;
    check(
      `  ring ${ring} ≈ ${Math.round(expected[ring] * 100)}% (got ${Math.round(share * 100)}%)`,
      Math.abs(share - expected[ring]) <= 0.03
    );
  }
  check("  every ring is populated", counts.slice(1).every((c) => c > 0));
}

console.log("\n5. Spread beats the old formula");
{
  // A realistic orbit: most people are idle, a few are active.
  const n = 300;
  const people = Array.from({ length: n }, (_, i) => {
    const idle = i < n * 0.7 ? 90 + ((i * 13) % 500) : (i * 3) % 60;
    return person({
      id: `c${i}`,
      relationshipScore: (i % 5) + 1,
      lastInteractionAt: daysAgoDate(idle),
    });
  });
  const touches = new Map(people.map((p, i) => [p.id, i < n * 0.7 ? i % 3 : 4 + (i % 8)]));
  const scored = computeClosenessForAll(people, [], touches);

  const iqr = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    const q = (f: number) => s[Math.floor(f * (s.length - 1))];
    return q(0.75) - q(0.25);
  };

  const newVals = [...scored.values()].map((b) => b.closeness);
  const oldVals = people.map((p) => legacyCloseness(p));

  histogram(oldVals, "old formula");
  histogram(newVals, "new formula");

  console.log(
    `\n  IQR: old ${iqr(oldVals).toFixed(3)} → new ${iqr(newVals).toFixed(3)}`
  );
  check("  spread is materially wider", iqr(newVals) > iqr(oldVals) * 1.5);
  check("  the top of the scale is reachable", Math.max(...newVals) > 0.8);
  check(
    "  nothing pins to 0 or 1",
    Math.min(...newVals) > 0 && Math.max(...newVals) < 1
  );
}

console.log("\n5b. Goals match whole words, not letters inside them");
{
  const fit = (contact: Partial<ClosenessContact>, goal: string) => goalRelevanceComponent(contact as ClosenessContact, [goal]);
  check("  Brandless does not fit \"Land a role\"", fit({ company: "Brandless", title: "Office Budget Analyst" }, "Land a role and meet founders") === 0);
  check("  a founder does", fit({ company: "Brandless", title: "Founder" }, "Land a role and meet founders") === 1);
  check("  \"ai\" is not in retail", !mentionsTerm("retail manager", "AI") && mentionsTerm("ai/ml engineer", "AI"));
  check("  a longer term still finds its longer forms", mentionsTerm("angel investor", "invest") && mentionsTerm("rust engineers", "engineer"));
  check("  phrases, plurals and symbols match", mentionsTerm("venture capitalist", "venture capital") && mentionsTerm("two pms", "PM") && mentionsTerm("c++ developer", "C++"));
  check("  a script written without spaces still matches", mentionsTerm("風險投資人", "投資"));
}

console.log("\n6. No active goals renormalizes instead of penalizing");
{
  const best = person({
    statedCloseness: 5,
    relationshipScore: 5,
    lastInteractionAt: new Date(),
  });
  const noGoals = computeRawCloseness(best, [], 50).raw;
  check(
    "  a perfect contact reaches 1.0 with no goals set",
    Math.abs(noGoals - 1) < 1e-9,
    String(noGoals)
  );

  const withGoals = computeRawCloseness(best, ["acme integrations"], 50).raw;
  check("  and still reaches 1.0 when the goal matches", Math.abs(withGoals - 1) < 1e-9);

  // Ordering between contacts must not depend on whether goals exist.
  const pair = [
    person({ id: "a", relationshipScore: 5, lastInteractionAt: daysAgoDate(3) }),
    person({ id: "b", relationshipScore: 2, lastInteractionAt: daysAgoDate(200) }),
  ];
  const orderNoGoals =
    computeRawCloseness(pair[0], [], 5).raw > computeRawCloseness(pair[1], [], 1).raw;
  const orderGoals =
    computeRawCloseness(pair[0], ["zzz unrelated"], 5).raw >
    computeRawCloseness(pair[1], ["zzz unrelated"], 1).raw;
  check("  relative ordering is unchanged by goals", orderNoGoals === orderGoals);
}

console.log("\n7. Ties resolve identically");
{
  const twins = [
    person({ id: "t1", relationshipScore: 4, lastInteractionAt: daysAgoDate(10) }),
    person({ id: "t2", relationshipScore: 4, lastInteractionAt: daysAgoDate(10) }),
  ];
  const others = Array.from({ length: 40 }, (_, i) =>
    person({ id: `o${i}`, relationshipScore: (i % 5) + 1, lastInteractionAt: daysAgoDate(i * 5) })
  );
  const scored = computeClosenessForAll([...twins, ...others], [], new Map());
  const a = scored.get("t1")!;
  const b = scored.get("t2")!;
  check("  identical contacts share a percentile", a.percentile === b.percentile);
  check("  identical contacts share a ring", a.orbitScore === b.orbitScore);
  check("  identical contacts share a tier", a.tier === b.tier);

  // [0.2, 0.4, 0.4, 0.4, 0.9] — the tie block spans indices 1..3, so its
  // midrank sits at index 2 of 5. Fully evidenced so all five clear the floor
  // and land in the distribution unchanged.
  const asFullyEvidenced = (raw: number): RawClosenessBreakdown => ({
    raw,
    strength: raw,
    recency: raw,
    cadence: raw,
    goalRelevance: 0,
    evidence: 1,
    prior: raw,
    evidenced: raw,
    knownWeightShare: 1,
  });
  const cohort = buildClosenessCohort(
    [0.2, 0.4, 0.4, 0.4, 0.9].map(asFullyEvidenced)
  );
  check(
    "  midrank puts a 3-way tie at its centre",
    Math.abs(cohortPercentile(0.4, cohort) - 0.5) < 1e-12,
    String(cohortPercentile(0.4, cohort))
  );
  check(
    "  nobody lands on an exact 0 or 1",
    cohortPercentile(0.2, cohort) > 0 && cohortPercentile(0.9, cohort) < 1
  );
}

console.log("\n8. Absolute tier still tracks network health");
{
  // The dashboard counts inner ties by raw score, so a cold network must show it.
  const healthy = Array.from({ length: 50 }, (_, i) =>
    person({ id: `h${i}`, relationshipScore: 4, lastInteractionAt: daysAgoDate(i % 20) })
  );
  const cold = Array.from({ length: 50 }, (_, i) =>
    person({ id: `c${i}`, relationshipScore: 2, lastInteractionAt: daysAgoDate(300 + i) })
  );

  const rawInner = (people: Array<ClosenessContact & { id: string }>, touches: number) =>
    people.filter(
      (p) => closenessTier(computeRawCloseness(p, [], touches).raw) === "inner"
    ).length;

  check(
    "  healthy network has inner ties",
    rawInner(healthy, 8) > 0,
    String(rawInner(healthy, 8))
  );
  check(
    "  cold network has none",
    rawInner(cold, 0) === 0,
    String(rawInner(cold, 0))
  );

  // Quota tiers, by contrast, are a fixed share — which is why the dashboard
  // must not count those.
  const quotaInner = [...computeClosenessForAll(cold, []).values()].filter(
    (b) => b.tier === "inner"
  ).length;
  check(
    "  quota tiers still fill in a cold network",
    quotaInner > 0,
    String(quotaInner)
  );
}

console.log("\n9. Cohort application is self-consistent");
{
  const people = Array.from({ length: 30 }, (_, i) =>
    person({ id: `c${i}`, relationshipScore: (i % 5) + 1, lastInteractionAt: daysAgoDate(i * 11) })
  );
  const raws = people.map((p) => computeRawCloseness(p, [], 0));
  const cohort = buildClosenessCohort(raws);

  const byBatch = computeClosenessForAll(people, []);
  people.forEach((p, i) => {
    const direct = applyClosenessCohort(raws[i], cohort);
    const batch = byBatch.get(p.id)!;
    check(
      `  batch matches direct for ${p.id}`,
      Math.abs(direct.closeness - batch.closeness) < 1e-12 &&
        direct.orbitScore === batch.orbitScore
    );
  });

  // Rank order must survive the blend.
  const sorted = [...byBatch.entries()].sort(
    (a, b) => b[1].closeness - a[1].closeness
  );
  for (let i = 1; i < sorted.length; i++) {
    const hi = sorted[i - 1][1];
    const lo = sorted[i][1];
    check(
      `  ring is monotonic at position ${i}`,
      hi.orbitScore >= lo.orbitScore
    );
  }
}

console.log("\n10. Creation time is not a conversation");
{
  const justImported = person({
    lastInteractionAt: null,
    createdAt: new Date(),
  });
  const r = recencyComponent(justImported.lastInteractionAt);
  check(
    "  a never-contacted import does not score as fresh",
    r < 0.2,
    String(r)
  );

  // Two contacts imported in the same batch, one of whom you have actually
  // spoken to. The spoken-to one must win decisively.
  const spoken = computeRawCloseness(
    person({ lastInteractionAt: daysAgoDate(10), createdAt: new Date() }),
    [],
    3
  ).raw;
  const silent = computeRawCloseness(
    person({ lastInteractionAt: null, createdAt: new Date() }),
    [],
    0
  ).raw;
  check("  a real touch beats a fresh import", spoken > silent, `${spoken} vs ${silent}`);
  check("  and by a visible margin", spoken - silent > 0.2, String(spoken - silent));
}

console.log("\n11. Evidence reflects what we actually know");
{
  const none = computeEvidence({});
  check("  a bare import has no evidence", none === 0, String(none));

  const rated = computeEvidence({ hasStatedCloseness: true });
  check(
    "  a user rating clears the floor on its own",
    rated >= EVIDENCE_FLOOR,
    String(rated)
  );

  const oneTouch = computeEvidence({ touchCount: 1, hasLoggedInteraction: true });
  const manyTouches = computeEvidence({ touchCount: 20, hasLoggedInteraction: true });
  check("  interactions accumulate evidence", manyTouches > oneTouch);
  check(
    "  interaction evidence saturates below 1",
    manyTouches < 1,
    String(manyTouches)
  );

  const coverageOnly = computeEvidence({ coveredByConnectedSource: true });
  check(
    "  mere source coverage does not clear the floor",
    coverageOnly < EVIDENCE_FLOOR,
    String(coverageOnly)
  );

  // The regression that made every other cold-start assertion vacuous:
  // evidence was derived from `!!lastInteractionAt`, a column
  // `contactInsertValues` stamps on every create. Every imported contact
  // therefore claimed interaction evidence it had never earned.
  const importArtifact = computeRawCloseness(
    importedContact({ id: "art", connectedDaysAgo: null, hasEmail: true, mailConnected: true }),
    [],
    0
  );
  check(
    "  a stamped lastInteractionAt is not an interaction",
    importArtifact.evidence < EVIDENCE_FLOOR,
    String(importArtifact.evidence)
  );

  const everything = computeEvidence({
    hasStatedCloseness: true,
    touchCount: 30,
    hasLoggedInteraction: true,
    coveredByConnectedSource: true,
  });
  check("  full evidence reaches 1", Math.abs(everything - 1) < 1e-9, String(everything));

  check(
    "  evidence is monotonic in touches",
    [0, 1, 3, 8, 20].every((n, i, arr) =>
      i === 0
        ? true
        : computeEvidence({ touchCount: n, hasLoggedInteraction: true }) >=
          computeEvidence({ touchCount: arr[i - 1], hasLoggedInteraction: true })
    )
  );

  const nanTouches = computeEvidence({ touchCount: NaN, hasLoggedInteraction: true });
  check(
    "  a NaN touch count does not escape [0,1]",
    nanTouches >= 0 && nanTouches <= 1,
    String(nanTouches)
  );

  const infiniteTouches = computeEvidence({
    touchCount: Infinity,
    hasLoggedInteraction: true,
  });
  check(
    "  an infinite touch count does not escape [0,1]",
    infiniteTouches >= 0 && infiniteTouches <= 1,
    String(infiniteTouches)
  );
}

console.log("\n12. The prior orders without over-claiming");
{
  const bare = computePrior({});
  check(
    "  a bare contact sits inside the compressed band",
    bare >= PRIOR_MIN && bare <= PRIOR_MAX,
    String(bare)
  );

  const best = computePrior({
    firstInteractionAt: daysAgoDate(3000),
    emailDomainMatchesUser: true,
    companyConcentration: 1,
    schoolConcentration: 1,
    goalRelevance: 1,
  });
  check(
    "  even a maximal prior cannot exceed the band",
    best <= PRIOR_MAX,
    String(best)
  );
  check("  a maximal prior still beats a bare one", best > bare);

  const colleague = computePrior({ emailDomainMatchesUser: true });
  check("  a shared work domain is affinity", colleague > bare);

  const older = computePrior({ firstInteractionAt: daysAgoDate(2000) });
  const newer = computePrior({ firstInteractionAt: daysAgoDate(30) });
  check("  a longstanding connection outranks a brand-new one", older > newer);

  check("  gmail.com is not a shared workplace", publicEmailDomain("gmail.com"));
  check("  a company domain is", !publicEmailDomain("acme.io"));

  const nanCompany = computePrior({ companyConcentration: NaN });
  check(
    "  a NaN company concentration does not escape the band",
    nanCompany >= PRIOR_MIN && nanCompany <= PRIOR_MAX,
    String(nanCompany)
  );

  const nanSchool = computePrior({ schoolConcentration: NaN });
  check(
    "  a NaN school concentration does not escape the band",
    nanSchool >= PRIOR_MIN && nanSchool <= PRIOR_MAX,
    String(nanSchool)
  );

  const nanGoal = computePrior({ goalRelevance: NaN });
  check(
    "  a NaN goal relevance does not escape the band",
    nanGoal >= PRIOR_MIN && nanGoal <= PRIOR_MAX,
    String(nanGoal)
  );

  const infiniteCompany = computePrior({ companyConcentration: Infinity });
  check(
    "  an infinite company concentration does not escape the band",
    infiniteCompany >= PRIOR_MIN && infiniteCompany <= PRIOR_MAX,
    String(infiniteCompany)
  );
}

console.log("\n13. The blend decays toward real evidence");
{
  // Warm-orbit regression: at full evidence the blend must be a no-op.
  const warm = person({
    statedCloseness: 5,
    relationshipScore: 5,
    lastInteractionAt: daysAgoDate(2),
  });
  const blended = computeRawCloseness(warm, [], 30);
  check(
    "  full evidence reproduces the evidenced score exactly",
    Math.abs(blended.raw - blended.evidenced) < 1e-9,
    `${blended.raw} vs ${blended.evidenced}`
  );
  check("  and evidence really is 1", Math.abs(blended.evidence - 1) < 1e-9);

  // Cold contact: the prior should dominate. `relationshipScore: 2` is what
  // the write path leaves on an unrated contact, and it must not read as an
  // assessment — see `resolveStatedStrength`.
  const cold = computeRawCloseness(
    person({ statedCloseness: null, relationshipScore: 2, lastInteractionAt: null }),
    [],
    0
  );
  check("  a bare contact has no evidence", cold.evidence === 0, String(cold.evidence));
  check(
    "  so its score is exactly its prior",
    Math.abs(cold.raw - cold.prior) < 1e-9,
    `${cold.raw} vs ${cold.prior}`
  );

  // Monotone decay: as interactions accumulate, the prior's influence shrinks.
  // Measured two ways, because they are two different numbers now — `evidence`
  // gates the ring ceiling, `knownWeightShare` is what actually mixes the
  // prior into `raw`.
  const shares = (touches: number) => {
    const b = computeRawCloseness(
      person({
        statedCloseness: null,
        relationshipScore: 2,
        // Zero touches means no interaction row has ever been written, which
        // is also what leaves `lastInteractionAt` an import artifact.
        lastInteractionAt: touches > 0 ? daysAgoDate(20) : null,
        hasLoggedInteraction: touches > 0,
      }),
      [],
      touches
    );
    return { byEvidence: 1 - b.evidence, byWeight: 1 - b.knownWeightShare };
  };
  const decay = [0, 1, 3, 8, 20].map(shares);
  check(
    "  the prior's weight falls monotonically as evidence arrives",
    decay.every((s, i) => i === 0 || s.byEvidence <= decay[i - 1].byEvidence),
    decay.map((s) => s.byEvidence.toFixed(3)).join(" → ")
  );
  check(
    "  and so does its actual share of the blend",
    decay.every((s, i) => i === 0 || s.byWeight <= decay[i - 1].byWeight),
    decay.map((s) => s.byWeight.toFixed(3)).join(" → ")
  );
  check(
    "  an unblended contact starts at a pure prior",
    Math.abs(decay[0].byWeight - 1) < 1e-9,
    String(decay[0].byWeight)
  );
  const fullyKnown = computeRawCloseness(
    person({ statedCloseness: 4, lastInteractionAt: daysAgoDate(5) }),
    [],
    9
  );
  check(
    "  and reaches zero once every component is measured",
    Math.abs(fullyKnown.knownWeightShare - 1) < 1e-9,
    String(fullyKnown.knownWeightShare)
  );
}

console.log("\n14. Guesses cannot reach the inner rings");
{
  // 2,000 contacts as a real bulk import writes them — see `importedContact`.
  // Note what this fixture does NOT do: it does not set
  // `lastInteractionAt: null`. No write path in this codebase produces that on
  // a create, and an earlier version of this section asserted against exactly
  // that impossible shape, which is why it stayed green while an imported
  // orbit was in fact filling the Inner and Core rings.
  //
  // 30% carry no connection date, which is every Google Contacts and Outlook
  // Contacts import (neither passes `dateMet`) plus LinkedIn rows whose
  // `Connected On` failed to parse. Those get `lastInteractionAt = now`.
  // 80% carry an email address, and the mailbox is connected — the
  // configuration that previously handed the whole orbit evidence 0.2581 and
  // put 440 unevidenced strangers into Inner and Core.
  const coldOrbit = Array.from({ length: 2000 }, (_, i) =>
    importedContact({
      id: `x${i}`,
      connectedDaysAgo: i % 10 >= 7 ? null : (i * 37) % 2500,
      hasEmail: i % 5 !== 0,
      mailConnected: true,
    })
  );
  const scored = computeClosenessForAll(coldOrbit, []);
  const rings = [0, 0, 0, 0, 0, 0];
  for (const b of scored.values()) rings[b.orbitScore] += 1;

  const raws = coldOrbit.map((c) => computeRawCloseness(c, [], 0));
  check(
    "  a mail-connected cold import leaves everybody under the evidence floor",
    raws.every((r) => r.evidence < EVIDENCE_FLOOR),
    `max evidence ${Math.max(...raws.map((r) => r.evidence)).toFixed(4)}`
  );
  check(
    "  and nobody's recency reads as a fresh conversation",
    raws.every((r) => r.recency <= NO_INTERACTION_RECENCY),
    `max recency ${Math.max(...raws.map((r) => r.recency)).toFixed(4)}`
  );
  check(
    "  so the ranking distribution is empty rather than confidently wrong",
    buildClosenessCohort(raws).evidencedN === 0,
    String(buildClosenessCohort(raws).evidencedN)
  );

  check(
    "  a pure cold import places nobody in Core or Inner",
    rings[5] === 0 && rings[4] === 0,
    `ring5=${rings[5]} ring4=${rings[4]}`
  );
  check(
    "  but the orbit is not one undifferentiated blob",
    rings.slice(1, 4).filter((c) => c > 0).length >= 2,
    rings.join(",")
  );

  // Not merely asserted: print the shape so a day-one orbit can be inspected
  // directly, not just checked against a threshold.
  histogram(
    [...scored.values()].map((b) => b.closeness),
    "cold orbit (2,000 contacts, no evidence)"
  );
  console.log(
    `\n  rings: 1=${rings[1]} 2=${rings[2]} 3=${rings[3]} 4=${rings[4]} 5=${rings[5]}`
  );
}

console.log("\n15. Coverage does not masquerade as closeness");
{
  // 200 contacts with real Gmail-style history, 1800 imported and untouched.
  const covered = Array.from({ length: 200 }, (_, i) =>
    person({
      id: `k${i}`,
      statedCloseness: null,
      relationshipScore: 2, // unrated, as the write path leaves them
      lastInteractionAt: daysAgoDate((i * 3) % 200),
      dateMet: daysAgoDate(800),
      coveredByConnectedSource: true,
    })
  );
  const uncovered = Array.from({ length: 1800 }, (_, i) =>
    importedContact({
      id: `u${i}`,
      connectedDaysAgo: (i * 29) % 2500,
      companyConcentration: 0, // matches the covered group's, so only coverage differs
    })
  );
  const touches = new Map<string, number>([
    ...covered.map((c, i) => [c.id, 1 + (i % 6)] as [string, number]),
    ...uncovered.map((c) => [c.id, 0] as [string, number]),
  ]);
  const scored = computeClosenessForAll([...covered, ...uncovered], [], touches);

  const uncoveredScores = uncovered.map((c) => scored.get(c.id)!.closeness);
  const spread = Math.max(...uncoveredScores) - Math.min(...uncoveredScores);
  check(
    "  the uncovered 1800 are not all identical",
    spread > 0.01,
    `spread ${spread.toFixed(4)}`
  );

  const coveredRings = covered.map((c) => scored.get(c.id)!.orbitScore);
  check(
    "  covered contacts can earn inner rings",
    coveredRings.some((r) => r >= 4),
    `max ring ${Math.max(...coveredRings)}`
  );
}

console.log("\n16. Ranking uses the people we actually know");
{
  const known = Array.from({ length: 12 }, (_, i) =>
    computeRawCloseness(
      person({ id: `k${i}`, statedCloseness: (i % 5) + 1, lastInteractionAt: daysAgoDate(i * 4) }),
      [],
      3
    )
  );
  const unknown = Array.from({ length: 1988 }, (_, i) =>
    computeRawCloseness(
      importedContact({ id: `u${i}`, connectedDaysAgo: (i * 17) % 2000 }),
      [],
      0
    )
  );

  const cohort = buildClosenessCohort([...known, ...unknown]);
  check(
    "  the distribution holds only evidenced contacts",
    cohort.sortedRaw.length === 12,
    String(cohort.sortedRaw.length)
  );
  check(
    "  low coverage suppresses relative weighting",
    cohort.relativeWeight < 0.1,
    String(cohort.relativeWeight)
  );

  const allKnown = Array.from({ length: 60 }, (_, i) =>
    computeRawCloseness(
      person({ id: `a${i}`, statedCloseness: (i % 5) + 1, lastInteractionAt: daysAgoDate(i * 3) }),
      [],
      4
    )
  );
  const warmCohort = buildClosenessCohort(allKnown);
  check(
    "  full coverage restores relative weighting",
    Math.abs(warmCohort.relativeWeight - 0.5) < 1e-9,
    String(warmCohort.relativeWeight)
  );
  check("  and coverage reports as 1", Math.abs(warmCohort.coverage - 1) < 1e-9);
}

console.log("\n17. Triage asks about the people we cannot guess");
{
  const candidate = (
    id: string,
    evidence: number,
    prior: number,
    stated: number | null = null,
    company: string | null = "Acme"
  ) => ({ id, fullName: id, company, evidence, prior, statedCloseness: stated });

  // MegaCorp dominates raw headcount (300 people, prior 0.5) — exactly the
  // "whichever company dominates the orbit" case the diversity pass exists to
  // stop the shortlist collapsing onto. Each SoloCo holds exactly one person,
  // at a *lower* prior (0.45) than MegaCorp — so a plain prior-sort would
  // never reach any of them while 300 higher-ranked MegaCorp people remain.
  // If the fixture gave every candidate the same company (as an earlier
  // version of this test did), the diversity round-robin would run against a
  // single company and this test could pass even with that pass deleted.
  const SOLO_COMPANY_COUNT = 6;

  const pool = [
    ...Array.from({ length: 20 }, (_, i) => candidate(`known${i}`, 0.9, 0.4)),
    ...Array.from({ length: 300 }, (_, i) =>
      candidate(`mega${i}`, 0, 0.5, null, "MegaCorp")
    ),
    ...Array.from({ length: SOLO_COMPANY_COUNT }, (_, i) =>
      candidate(`solo${i}`, 0, 0.45, null, `SoloCo${i}`)
    ),
    ...Array.from({ length: 20 }, (_, i) => candidate(`rated${i}`, 0.9, 0.4, 4)),
  ];

  const picked = selectTriageCandidates(pool, 40);
  check("  the shortlist is capped", picked.length === 40, String(picked.length));
  check(
    "  already-rated contacts are never asked about again",
    picked.every((c) => c.statedCloseness == null)
  );
  check(
    "  high-prior unknowns are represented",
    picked.some((c) => c.id.startsWith("mega"))
  );
  check(
    "  high-evidence unrated contacts are represented",
    picked.some((c) => c.id.startsWith("known"))
  );
  check(
    "  the shortlist is not purely whoever we already know",
    picked.filter((c) => c.evidence >= EVIDENCE_FLOOR).length < picked.length,
    `${picked.filter((c) => c.evidence >= EVIDENCE_FLOOR).length}/${picked.length}`
  );
  check("  no duplicates", new Set(picked.map((c) => c.id)).size === picked.length);

  // The diversity pass's entire reason to exist: every single-person company
  // must show up, not just the 300-person employer that would otherwise fill
  // every remaining slot on prior alone. Without the round-robin this is 0/6
  // — confirmed by temporarily removing the diversity block and watching this
  // go red (see task-12-report.md).
  const soloCompaniesPicked = new Set(
    picked.filter((c) => c.id.startsWith("solo")).map((c) => c.id)
  );
  check(
    "  diversity reaches every single-person company, not just the dominant employer",
    soloCompaniesPicked.size === SOLO_COMPANY_COUNT,
    `${soloCompaniesPicked.size}/${SOLO_COMPANY_COUNT}`
  );
}

console.log("\n18. Real affinity signal still counts for evidence-poor contacts");
{
  // The retune in §14 made `age` dominant in PRIOR_WEIGHTS so a bare cold
  // import spreads across rings instead of piling into one bin. That gives
  // age most of the prior's weight — which raises the question this section
  // guards: does a genuine colleague (same email domain, same company) still
  // rank meaningfully above a total stranger of the *same* connection age,
  // or did age's weight crowd out real affinity signal? Same age is the
  // control: it cancels the age term exactly, so any gap here is entirely
  // the email + company terms, not a re-measurement of age.
  const SAME_AGE_DAYS = 30; // a colleague added recently, before any interaction

  const stranger = computeRawCloseness(
    person({
      statedCloseness: null,
      relationshipScore: 2,
      lastInteractionAt: null,
      dateMet: daysAgoDate(SAME_AGE_DAYS),
    }),
    [],
    0
  );
  const colleague = computeRawCloseness(
    person({
      statedCloseness: null,
      relationshipScore: 2,
      lastInteractionAt: null,
      dateMet: daysAgoDate(SAME_AGE_DAYS),
      emailDomainMatchesUser: true,
      companyConcentration: 1,
    }),
    [],
    0
  );

  check(
    "  both are evidence-poor (apples-to-apples control)",
    stranger.evidence === 0 && colleague.evidence === 0,
    `${stranger.evidence} vs ${colleague.evidence}`
  );
  check(
    "  a same-age colleague with real affinity outranks a same-age stranger",
    colleague.raw > stranger.raw,
    `${colleague.raw} vs ${stranger.raw}`
  );

  // The gap is exactly 0.3 * (emailDomain + companyConcentration) weight
  // share and provably age-independent (the age term is identical on both
  // sides and cancels). This constant is the floor below which we've decided
  // that gap has stopped being meaningful. Rebalance PRIOR_WEIGHTS, not this
  // threshold, if a future retune brings the real gap under it.
  const MIN_MEANINGFUL_AFFINITY_GAP = 0.06;
  const gap = colleague.raw - stranger.raw;
  check(
    "  the gap clears a defensible floor — about a fifth of the whole compressed prior band",
    gap >= MIN_MEANINGFUL_AFFINITY_GAP,
    `gap ${gap.toFixed(4)} (floor ${MIN_MEANINGFUL_AFFINITY_GAP})`
  );

  // Concretely: for a just-added colleague (recency near zero), that gap is
  // enough to place them a whole ring above a same-age stranger, even though
  // neither has logged a single interaction yet.
  const strangerRing = closenessToOrbitScore(stranger.raw);
  const colleagueRing = closenessToOrbitScore(colleague.raw);
  check(
    "  that gap moves a just-added colleague a full ring above a same-age stranger",
    colleagueRing > strangerRing,
    `stranger ring ${strangerRing} vs colleague ring ${colleagueRing}`
  );
}

console.log("\n19. Triage pays off: a rating outranks everything it replaces");
{
  // The section the spec asked for and the plan omitted. Everything else in
  // this file measures the system's guesses; this measures what happens when
  // the user finally tells it something — which is the payoff the whole
  // wizard step exists to deliver. Without it, a blend that *demoted* rated
  // contacts (raw = (1-evidence)*prior + evidence*evidenced, where `evidenced`
  // at zero touch data sat below the prior's band) shipped green.
  //
  // Fixture is a real 2,000-row import with a connected mailbox — the
  // hardest case, because that is the one where coverage had been quietly
  // outscoring judgement.
  const RATED_COUNT = 40; // one full pass of the wizard's shortlist
  const RATINGS = [5, 4, 5, 3, 4];

  const orbit = Array.from({ length: 2000 }, (_, i) =>
    importedContact({
      id: `p${i}`,
      connectedDaysAgo: i % 10 >= 7 ? null : (i * 37) % 2500,
      hasEmail: i % 5 !== 0,
      mailConnected: true,
    })
  );
  const ratedIds = new Set<string>();
  for (let i = 0; i < RATED_COUNT; i++) {
    const idx = i * 47;
    orbit[idx] = { ...orbit[idx], statedCloseness: RATINGS[i % RATINGS.length] };
    ratedIds.add(orbit[idx].id);
  }

  const scored = computeClosenessForAll(orbit, []);
  const ranked = [...scored.entries()].sort(
    (a, b) => b[1].closeness - a[1].closeness
  );
  const inner = ranked.filter(([, b]) => b.orbitScore >= 4);
  console.log(
    `\n  after one triage pass: ${inner.length} contacts in Inner/Core, ` +
      `${inner.filter(([id]) => ratedIds.has(id)).length} of them rated`
  );
  const ratedTop40 = ranked
    .slice(0, RATED_COUNT)
    .filter(([id]) => ratedIds.has(id)).length;
  console.log(
    `  of the top ${RATED_COUNT} by closeness, ${ratedTop40} are rated (base rate ${RATED_COUNT}/${orbit.length})`
  );

  check(
    "  the top two rings are populated at all",
    inner.length > 0,
    String(inner.length)
  );
  check(
    "  and hold nobody but the people the user actually rated",
    inner.every(([id]) => ratedIds.has(id)),
    `${inner.filter(([id]) => !ratedIds.has(id)).length} unrated intruders`
  );
  // Not "all 40 rated contacts outrank all 1,960 guesses" — that would be the
  // wrong assertion. A 3/5 says "middling", and the prior's guess for a
  // six-year-old connection is also middling, so the two legitimately
  // interleave. What must hold is that a rating moves you by an order of
  // magnitude relative to being one of the crowd.
  const MIN_TRIAGE_LIFT = 10; // × the base rate
  const baseRate = RATED_COUNT / orbit.length;
  check(
    `  a rating lifts you at least ${MIN_TRIAGE_LIFT}× above the base rate`,
    ratedTop40 / RATED_COUNT >= MIN_TRIAGE_LIFT * baseRate,
    `${ratedTop40}/${RATED_COUNT} = ${((ratedTop40 / RATED_COUNT) / baseRate).toFixed(1)}× base rate`
  );

  const ratedRings = [...ratedIds].map((id) => scored.get(id)!.orbitScore);
  check(
    "  and a 5/5 never lands in the outermost ring",
    [...ratedIds]
      .filter((id) => orbit.find((c) => c.id === id)!.statedCloseness === 5)
      .every((id) => scored.get(id)!.orbitScore > 1),
    `rated rings ${[...new Set(ratedRings)].sort().join(",")}`
  );

  // Monotonicity of the payoff: rating someone must never make them worse off
  // than leaving them alone, at any relationship age. This is the table the
  // whole-branch review used to catch the inverted blend.
  console.log("\n  rating the same contact, no logged interactions:");
  console.log("    age(days)  unrated   1/5       3/5       5/5");
  for (const days of [0, 400, 900, 1825, 2500]) {
    const base = importedContact({
      id: "t",
      connectedDaysAgo: days === 0 ? null : days,
      hasEmail: true,
      mailConnected: true,
    });
    const at = (stated: number | null) =>
      computeRawCloseness({ ...base, statedCloseness: stated }, [], 0).raw;
    const [unrated, one, three, five] = [null, 1, 3, 5].map(at);
    console.log(
      `    ${String(days).padStart(9)}  ${unrated.toFixed(4)}    ${one.toFixed(4)}    ${three.toFixed(4)}    ${five.toFixed(4)}`
    );
    check(
      `  a 5/5 beats no rating at ${days}d`,
      five > unrated,
      `${five} vs ${unrated}`
    );
    check(
      `  a 1/5 is a demotion at ${days}d`,
      one < unrated,
      `${one} vs ${unrated}`
    );
    check(
      `  ratings are ordered at ${days}d`,
      one < three && three < five,
      `${one} / ${three} / ${five}`
    );
  }

  // And the mirror image of the trap: an email address on a connected mailbox
  // must not move the score at all. It moves `evidence` — which is a claim
  // about our reach, not about the relationship — and nothing else.
  const noEmail = computeRawCloseness(
    importedContact({ id: "n", connectedDaysAgo: 900, hasEmail: false, mailConnected: true }),
    [],
    0
  ).raw;
  const withEmail = computeRawCloseness(
    importedContact({ id: "e", connectedDaysAgo: 900, hasEmail: true, mailConnected: true }),
    [],
    0
  ).raw;
  check(
    "  being reachable is worth exactly zero closeness",
    Math.abs(withEmail - noEmail) < 1e-12,
    `${withEmail} vs ${noEmail}`
  );
}

// --- Coverage: which users get it, not which contacts inside a user ------------------------
// Adding calendar to the coverage predicate must widen the set of USERS who get any coverage
// (someone who granted calendar but not mailbox access) without widening which contacts
// inside a given user are covered. The email requirement is what enforces that.
{
  const withEmail = { email: "a@example.com" };
  const withoutEmail = { email: null };

  if (!isCoveredByConnectedSource({ mailConnected: true }, withEmail)) {
    throw new Error("a connected mailbox must cover a contact with an address");
  }
  if (isCoveredByConnectedSource({ mailConnected: true }, withoutEmail)) {
    throw new Error("coverage must require an address — mail reaches addresses, not names");
  }
  if (!isCoveredByConnectedSource({ mailConnected: false, calendarConnected: true }, withEmail)) {
    throw new Error("a connected calendar alone must count as coverage");
  }
  // The rejected wider rule: calendar alone covering everyone regardless of address would
  // inflate evidence for people Orbit has no way to have observed.
  if (isCoveredByConnectedSource({ mailConnected: false, calendarConnected: true }, withoutEmail)) {
    throw new Error("calendar coverage must still require an address");
  }
  if (isCoveredByConnectedSource({ mailConnected: false }, withEmail)) {
    throw new Error("no connected source must mean no coverage");
  }
  // Back-compat: a cohort snapshot stored before `calendarConnected` existed reads it as
  // undefined, and must behave exactly as it did before rather than throwing or covering.
  if (isCoveredByConnectedSource({ mailConnected: false, calendarConnected: undefined }, withEmail)) {
    throw new Error("an older snapshot without the key must not gain coverage");
  }
  if (!isCoveredByConnectedSource({ mailConnected: true, calendarConnected: undefined }, withEmail)) {
    throw new Error("an older snapshot without the key must keep its mail coverage");
  }
}

console.log("\n§ deep read: depth and overlap");
{
  const none = { inbound: 0, outbound: 0, reciprocalYears: 0, recommendations: 0 };
  check("depth: nothing is 0", depthComponent(none) === 0);
  check("depth: one-way messages are no depth, however many years", depthComponent({ ...none, inbound: 40, reciprocalYears: 0 }) === 0);
  check("depth: both sides wrote, one year", Math.abs(depthComponent({ ...none, inbound: 1, outbound: 1, reciprocalYears: 1 }) - 0.5) < 1e-9);
  check("depth: four two-way years is full depth", Math.abs(depthComponent({ inbound: 4, outbound: 4, reciprocalYears: 4, recommendations: 0 }) - 1) < 1e-9);
  check("depth: ten two-way years is no more than four", depthComponent({ inbound: 9, outbound: 9, reciprocalYears: 10, recommendations: 0 }) === 1);
  check("depth: a recommendation alone counts", Math.abs(depthComponent({ ...none, recommendations: 1 }) - 0.3) < 1e-9);
  check("depth: a recommendation never takes it past 1", depthComponent({ inbound: 3, outbound: 3, reciprocalYears: 6, recommendations: 2 }) === 1);
  check("overlap: together beats same place", overlapAffinity([{ kind: "work", organization: "Acme", together: false, fromYear: null, toYear: null }, { kind: "work", organization: "Beta", together: true, fromYear: 2021, toYear: 2022 }]).work === 1);
  check("overlap: same school, no shared years, is half", overlapAffinity([{ kind: "school", organization: "State", together: false, fromYear: null, toYear: null }]).school === 0.5);
  check("overlap: none is zero", overlapAffinity([]).work === 0 && overlapAffinity([]).school === 0);
}

console.log("\n§ deep read: depth and overlap in the score");
{
  const base: ClosenessContact = { statedCloseness: null, relationshipScore: 2, hasLoggedInteraction: true, firstInteractionAt: daysAgoDate(2000) };
  // Five two-way years, no recommendation (depth 1), quiet for 500 days; against one message 20 days ago.
  const oldFriend: ClosenessContact = { ...base, lastInteractionAt: daysAgoDate(500), depth: 1 };
  const oneOff: ClosenessContact = { ...base, lastInteractionAt: daysAgoDate(20), depth: 0 };
  check("deep: an old two-way friend outranks a recent one-off", computeRawCloseness(oldFriend, [], 0).raw > computeRawCloseness(oneOff, [], 1).raw,
    `${computeRawCloseness(oldFriend, [], 0).raw} vs ${computeRawCloseness(oneOff, [], 1).raw}`);
  check("deep off: the same contacts score as today", computeRawCloseness({ ...oldFriend, depth: undefined }, [], 0).raw === computeRawCloseness({ ...base, lastInteractionAt: daysAgoDate(500) }, [], 0).raw);
  const cold: ClosenessContact = { ...base, hasLoggedInteraction: false, lastInteractionAt: null };
  check("deep: no logged behaviour means depth is ignored", computeRawCloseness({ ...cold, depth: 1 }, [], 0).raw === computeRawCloseness(cold, [], 0).raw);
  // Someone you only meet in person: no message rows, so depth is not measured (null).
  const inPerson: ClosenessContact = { ...base, lastInteractionAt: daysAgoDate(7), statedCloseness: 5, depth: null };
  check("deep: an in-person friend you rated 5 scores the same on and off", computeRawCloseness(inPerson, [], 6).raw === computeRawCloseness({ ...inPerson, depth: undefined }, [], 6).raw);
  const rated = (s: number, depth: number | undefined) => computeRawCloseness({ ...base, lastInteractionAt: daysAgoDate(60), statedCloseness: s, depth }, [], 2).raw;
  check("depth never changes a contact you rated", rated(1, 1) === rated(1, undefined) && rated(5, 0) === rated(5, undefined));
  const prior = (o?: { work: number; school: number }, company = 0) => computePrior({ firstInteractionAt: daysAgoDate(400), companyConcentration: company, historyOverlap: o });
  check("overlap: a real shared employer lifts the prior", prior({ work: 1, school: 0 }) > prior({ work: 0, school: 0 }));
  check("overlap: known history replaces the orbit-relative guess", prior({ work: 0, school: 0 }, 1) === prior({ work: 0, school: 0 }, 0));
  check("overlap: no own history keeps today's prior", prior(undefined, 1) > prior(undefined, 0));
  check("overlap: the prior stays in its band", prior({ work: 1, school: 1 }) <= PRIOR_MAX && prior({ work: 0, school: 0 }) >= PRIOR_MIN);
  check("overlap reaches the score through the prior", computeRawCloseness({ ...cold, historyOverlap: { work: 1, school: 0 } }, [], 0).raw > computeRawCloseness(cold, [], 0).raw);
}

console.log("\nAll closeness smoke checks passed.\n");
