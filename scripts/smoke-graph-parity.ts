/**
 * The constellation payload, answered from the stored scores with eligibility decided in SQL
 * (`src/lib/graph-data.ts`), must be byte-for-byte the payload the in-memory loader produced
 * from the whole closeness cohort and a whole-network scan (frozen in
 * `scripts/lib/graph-data-legacy.ts`).
 *
 * The network is built to exercise everything the payload reads: pins both ways, notes and
 * whitespace-only notes, every kind of touch (AI-derived ones that must not count), user,
 * import-source and empty-named tags (several per contact, so their order matters), stated
 * closeness, priority, follow-ups both due and not, year-quiet contacts (comets), industries,
 * inline and remote avatars, and contacts the cohort holds no score for.
 *
 * Compared in both scopes, with other thresholds, with the operator's filter off, after a
 * few contacts lost their scores (the rescore-on-read path) and with no distribution at all
 * (the inline cold build).
 *
 * Runs against a throwaway PGlite. Run: npx tsx scripts/smoke-graph-parity.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

import { eq, sql } from "drizzle-orm";
import { getDb, rowsOf } from "../src/db";
import { closenessCohorts, contacts, contactTags, interactions, tags } from "../src/db/schema";
import { recalibrateCloseness, setCohortBuildPolicy, settleDeferredCohortWork } from "../src/lib/closeness-cohort";
import { setConstellationConfig } from "../src/lib/constellation-config";
import { IMPORT_SOURCE_TAGS } from "../src/lib/constellation-eligibility";
import { loadGraphData, setGraphDrawMaxForTests, type GraphScope } from "../src/lib/graph-data";
import { ensureUserSettings } from "../src/lib/user-settings";
import { loadGraphDataLegacy } from "./lib/graph-data-legacy";
import { scaleContactRows } from "./lib/scale-fixture";

const USER = "smoke-graph-parity-user";
const ADMIN = "smoke-graph-parity-admin";
const N = 600;

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

/** Where two JSON strings first differ, with some context either side. */
function firstDiff(a: string, b: string): string {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return `at ${i}: legacy …${a.slice(Math.max(0, i - 80), i + 80)}… vs new …${b.slice(Math.max(0, i - 80), i + 80)}…`;
}

async function seed() {
  const db = await getDb();
  await db.delete(tags).where(eq(tags.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));
  await ensureUserSettings(USER);
  const rows = scaleContactRows(USER, N, { inlineAvatarShare: 0.1, dueFollowUpRows: [3, 50, 51] });
  for (let start = 0; start < rows.length; start += 300) await db.insert(contacts).values(rows.slice(start, start + 300));

  await db.execute(sql`
    WITH numbered AS (SELECT id, row_number() OVER (ORDER BY full_name, id) AS n FROM contacts WHERE user_id = ${USER})
    UPDATE contacts c SET
      industry = CASE n % 7 WHEN 0 THEN 'Public Health' WHEN 1 THEN 'public  health' WHEN 2 THEN ' ' ELSE NULL END,
      constellation_pin = CASE WHEN n % 31 = 0 THEN 'in' WHEN n % 37 = 0 THEN 'out' ELSE NULL END,
      notes = CASE WHEN n % 29 = 0 THEN 'met at the summit' WHEN n % 41 = 0 THEN '   ' ELSE c.notes END,
      stated_closeness = CASE WHEN n % 43 = 0 THEN 4 ELSE NULL END,
      priority_level = CASE WHEN n % 47 = 0 THEN 2 ELSE 0 END,
      next_follow_up_at = CASE WHEN n % 53 = 0 THEN now() + interval '3 days'
                               WHEN n % 59 = 0 THEN now() - interval '2 days' ELSE c.next_follow_up_at END,
      last_interaction_at = CASE WHEN n % 13 = 0 THEN now() - interval '500 days' ELSE c.last_interaction_at END,
      ai_summary = CASE WHEN n % 17 = 0 THEN 'Works on payments; met at a conference.' ELSE c.ai_summary END,
      key_facts = CASE WHEN n % 19 = 0 THEN '["climbs", "two kids"]'::jsonb ELSE c.key_facts END
    FROM numbered WHERE c.id = numbered.id
  `);

  // Touches of every kind the predicate reads, and AI-derived ones that must not count.
  await db.execute(sql`
    WITH numbered AS (SELECT id, row_number() OVER (ORDER BY full_name, id) AS n FROM contacts WHERE user_id = ${USER}),
    plan AS (
      SELECT id, n, k FROM numbered, generate_series(1, 6) AS k WHERE n % 3 = 0 AND k <= 1 + n % 6
    )
    INSERT INTO ${interactions} (user_id, contact_id, interaction_type, interaction_date, direction, source)
    SELECT ${USER}, id,
      CASE (n + k) % 6 WHEN 0 THEN 'note' WHEN 1 THEN 'meeting' WHEN 2 THEN 'email' WHEN 3 THEN 'linkedin_message' WHEN 4 THEN 'message' ELSE 'call' END,
      now() - (k || ' days')::interval,
      CASE (n + k) % 3 WHEN 0 THEN 'in' WHEN 1 THEN 'out' ELSE NULL END,
      CASE WHEN n % 9 = 0 THEN 'ai_derived' ELSE NULL END
    FROM plan
  `);

  // Message-only exchanges that clear looser thresholds (1 in, 2 out) but not the default 3/3.
  await db.execute(sql`
    WITH numbered AS (SELECT id, row_number() OVER (ORDER BY full_name, id) AS n FROM contacts WHERE user_id = ${USER}),
    picked AS (SELECT id FROM numbered WHERE n % 3 <> 0 AND n % 10 = 1)
    INSERT INTO ${interactions} (user_id, contact_id, interaction_type, interaction_date, direction)
    SELECT ${USER}, id, 'email', now() - (d || ' days')::interval, dir
      FROM picked, (VALUES (1, 'in'), (2, 'out'), (3, 'out')) AS m(d, dir)
  `);

  // Several tags per contact, added in a known order, so the per-contact order is tested.
  const made = await db
    .insert(tags)
    .values([
      { userId: USER, name: "investor" },
      { userId: USER, name: "climbing" },
      { userId: USER, name: ` ${IMPORT_SOURCE_TAGS[0].toUpperCase()} ` },
      { userId: USER, name: "" },
    ])
    .returning();
  const [investor, climbing, source, empty] = made;
  const ids = rowsOf<{ id: string; n: number }>(await db.execute(sql`SELECT id, row_number() OVER (ORDER BY full_name, id)::int AS n FROM contacts WHERE user_id = ${USER}`));
  const links = ids.flatMap(({ id, n }) => [
    ...(n % 4 === 0 ? [{ contactId: id, tagId: source.id }] : []),
    ...(n % 11 === 0 ? [{ contactId: id, tagId: climbing.id }] : []),
    ...(n % 7 === 0 ? [{ contactId: id, tagId: investor.id }] : []),
    ...(n % 23 === 0 ? [{ contactId: id, tagId: empty.id }] : []),
  ]);
  for (let start = 0; start < links.length; start += 300) await db.insert(contactTags).values(links.slice(start, start + 300));

  await recalibrateCloseness(USER);
  await settleDeferredCohortWork();
}

/**
 * The legacy loader, read in heap order. Its scan has no ORDER BY, so its row order is
 * whatever plan the planner picks: a seq scan (heap order, which the new loader keeps with
 * `ORDER BY ctid`) on a small table, but an index scan on `contacts(user_id)` once the table
 * holds other accounts' rows — as it does when this smoke shares a PGlite directory with the
 * rest of its CI shard. Index order follows each row's root TID, which HOT updates leave
 * behind, so the two orders part ways. Index scans off pins the legacy read to heap order, so
 * the comparison stays byte-for-byte.
 */
async function loadLegacyInHeapOrder(...args: Parameters<typeof loadGraphDataLegacy>) {
  const db = await getDb();
  await db.execute(sql`SET enable_indexscan = off`);
  await db.execute(sql`SET enable_bitmapscan = off`);
  await db.execute(sql`SET enable_indexonlyscan = off`);
  try {
    return await loadGraphDataLegacy(...args);
  } finally {
    await db.execute(sql`RESET enable_indexscan`);
    await db.execute(sql`RESET enable_bitmapscan`);
    await db.execute(sql`RESET enable_indexonlyscan`);
  }
}

async function compare(label: string, scope: GraphScope | undefined, prepare?: () => Promise<void>) {
  // The new loader first, so any repair it makes on the way (a rescore, a cold build) is its
  // own work, and the legacy loader then reads the network it left — which the old one would
  // have repaired to the same values.
  await prepare?.();
  const fresh = JSON.stringify(await loadGraphData(USER, { profile: null, scope }));
  await settleDeferredCohortWork();
  const legacy = JSON.stringify(await loadLegacyInHeapOrder(USER, { profile: null, scope }));
  await settleDeferredCohortWork();
  check(label, fresh === legacy, fresh === legacy ? `${fresh.length} bytes` : firstDiff(legacy, fresh));
  return JSON.parse(fresh) as Awaited<ReturnType<typeof loadGraphData>>;
}

/**
 * With the cap lowered to 100: the chart draws exactly 100, says it is capped, and draws the
 * RIGHT 100 — pinned-in first, then the highest stored closeness, then the most recent touch,
 * then id — each exactly as the uncapped payload has it (but `dormant`: comets are picked
 * among the drawn), in the same relative order. Totals still describe everyone.
 */
async function cappedChecks(scope: GraphScope | undefined) {
  const db = await getDb();
  const full = await loadLegacyInHeapOrder(USER, { profile: null, scope });
  setGraphDrawMaxForTests(100);
  const capped = await loadGraphData(USER, { profile: null, scope });
  setGraphDrawMaxForTests();
  const label = scope === "all" ? "show all" : "engaged";
  const f = capped.summary.constellationFilter;
  check(`${label}: draws 100 and says it is capped`, capped.contacts.length === 100 && f.capped === true && f.limit === 100 && f.shown === 100,
    JSON.stringify({ n: capped.contacts.length, capped: f.capped, limit: f.limit }));
  check(`${label}: the counts still describe the whole network`,
    f.engaged === full.summary.constellationFilter.engaged && f.available === full.summary.constellationFilter.available &&
      JSON.stringify(capped.summary.scoreCounts) === JSON.stringify(full.summary.scoreCounts) &&
      capped.summary.total === full.summary.total && capped.summary.strongTies === full.summary.strongTies &&
      capped.summary.overdueCount === full.summary.overdueCount);

  // The expected 100, ranked independently of the loader's SQL.
  const meta = new Map(rowsOf<{ id: string; pin: string | null; raw: number | null; last: Date | string | null }>(await db.execute(sql`
    SELECT id, constellation_pin AS pin, (closeness_breakdown->>'raw')::float8 AS raw, last_interaction_at AS last
      FROM contacts WHERE user_id = ${USER}`)).map((r) => [r.id, r]));
  const t = (v: Date | string | null) => (v == null ? -Infinity : new Date(v).getTime());
  const ranked = [...full.contacts].sort((a, b) => {
    const x = meta.get(a.id)!, y = meta.get(b.id)!;
    return (Number(y.pin === "in") - Number(x.pin === "in")) ||
      ((y.raw ?? -Infinity) - (x.raw ?? -Infinity)) ||
      (t(y.last) - t(x.last)) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
  const want = new Set(ranked.slice(0, 100).map((c) => c.id));
  check(`${label}: the closest 100, pinned first`, capped.contacts.every((c) => want.has(c.id)));
  const byId = new Map(full.contacts.map((c) => [c.id, c]));
  const strip = (c: Record<string, unknown>) => JSON.stringify({ ...c, dormant: null });
  check(`${label}: each drawn contact exactly as the uncapped payload has it`,
    capped.contacts.every((c) => strip(c) === strip(byId.get(c.id) as Record<string, unknown>)));
  const order = full.contacts.map((c) => c.id).filter((id) => want.has(id));
  check(`${label}: in the same relative order`, JSON.stringify(capped.contacts.map((c) => c.id)) === JSON.stringify(order));
}

run(async () => {
  await seed();
  const db = await getDb();
  await setConstellationConfig(ADMIN, { enabled: true, minInbound: 3, minOutbound: 3 });

  console.log("\nDefault thresholds, filter on");
  const engaged = await compare("engaged scope: identical payload", undefined);
  check(
    "the filter leaves some out, and the fixture reaches every branch",
    engaged.contacts.length > 0 &&
      engaged.contacts.length < N &&
      engaged.summary.overdueCount > 0 &&
      engaged.summary.dormantCount > 0 &&
      engaged.contacts.some((c) => c.tags.length > 1) &&
      engaged.contacts.some((c) => c.profileImageUrl),
    JSON.stringify({ shown: engaged.contacts.length, overdue: engaged.summary.overdueCount, comets: engaged.summary.dormantCount })
  );
  const all = await compare("show-all scope: identical payload", "all");
  check("show all draws everyone", all.contacts.length === N, String(all.contacts.length));

  console.log("\nThresholds 1 and 2");
  await setConstellationConfig(ADMIN, { minInbound: 1, minOutbound: 2 });
  const looser = await compare("engaged scope: identical payload", undefined);
  check("the looser thresholds draw more people", looser.contacts.length > engaged.contacts.length,
    `${looser.contacts.length} vs ${engaged.contacts.length}`);

  console.log("\nOperator filter off");
  await setConstellationConfig(ADMIN, { enabled: false, minInbound: 3, minOutbound: 3 });
  await compare("engaged scope: identical payload", undefined);
  await setConstellationConfig(ADMIN, { enabled: true });

  console.log("\nRepairs on the way");
  await compare("a few contacts lost their scores (rescored on read)", undefined, async () => {
    await db.execute(sql`UPDATE contacts SET closeness_breakdown = NULL WHERE id IN (SELECT id FROM contacts WHERE user_id = ${USER} ORDER BY id LIMIT 4)`);
  });
  await compare("no distribution at all (built inline)", undefined, async () => {
    await db.delete(closenessCohorts).where(eq(closenessCohorts.userId, USER));
    await db.execute(sql`UPDATE contacts SET closeness_breakdown = NULL WHERE user_id = ${USER}`);
  });

  console.log("\nThe draw cap");
  await cappedChecks(undefined);
  await cappedChecks("all");

  console.log("\nScoring left to the background");
  await recalibrateCloseness(USER);
  await db.delete(closenessCohorts).where(eq(closenessCohorts.userId, USER));
  await db.execute(sql`UPDATE contacts SET closeness_breakdown = NULL WHERE user_id = ${USER}`);
  setCohortBuildPolicy("request", { inlineMax: 50 });
  const provisional = await loadGraphData(USER, { profile: null });
  setCohortBuildPolicy("auto");
  check("a large never-scored network answers provisionally and says so",
    provisional.summary.scoresPending === true && provisional.contacts.every((c) => c.closeness === 0 && c.closenessTier === "outer"));
  await settleDeferredCohortWork();
  const settled = await loadGraphData(USER, { profile: null });
  check("once the background build lands, the flag is gone and scores are back",
    settled.summary.scoresPending === undefined && settled.contacts.some((c) => c.closeness > 0));

  if (failures) throw new Error(`${failures} check(s) failed`);
  console.log("\nGraph parity checks passed.");
});
