/**
 * Where the time in `persistClosenessScores` goes: which indexes on `contacts` a full
 * rescore pays to maintain, and whether the statement shape or chunk size matters.
 *
 * Runs against a THROWAWAY PGlite directory (the smoke `_env` preamble), seeds the same
 * fixture `stress-tests/scale-20k.ts` uses, and DROPS indexes as it goes — never point it at
 * a database you care about.
 *
 *   npx tsx scripts/dev/perf/closeness-write-attribution.ts            # 20k
 *   SCALE_N=5000 npx tsx scripts/dev/perf/closeness-write-attribution.ts
 *
 * Every timed pass rewrites every contact's scores with a fresh `closeness_computed_at`, as
 * a recalibration after an import does, so each row update is a real new tuple version.
 */
import "../../smoke/_env";
import { eq, sql } from "drizzle-orm";
import { getDb, rowsOf } from "../../../src/db";
import { contacts, interactions } from "../../../src/db/schema";
import { scaleContactRows } from "../../lib/scale-fixture";
import { ensureUserSettings } from "../../../src/lib/user-settings";
import { recalibrateCloseness } from "../../../src/lib/closeness-cohort";
import type { ClosenessBreakdown } from "../../../src/lib/closeness";

const USER = "perf-write-attribution";
const N = Number(process.env.SCALE_N ?? 20_000);

type Score = { id: string; breakdown: ClosenessBreakdown };
type Db = Awaited<ReturnType<typeof getDb>>;

/** Today's statement shape: `UPDATE ... FROM (VALUES ...)`, one bind per column per row. */
async function writeValues(db: Db, scores: Score[], chunkSize: number) {
  const computedAt = new Date();
  for (let i = 0; i < scores.length; i += chunkSize) {
    const tuples = scores.slice(i, i + chunkSize).map(
      ({ id, breakdown: b }) =>
        sql`(${id}::uuid, ${b.raw}::real, ${Math.round(b.closeness * 100)}::integer, ${b.tier}::text, ${b.orbitScore}::integer, ${b.evidence}::real, ${b.prior}::real, ${JSON.stringify(b)}::jsonb)`
    );
    await db.execute(sql`
      UPDATE contacts AS c
      SET closeness_raw = v.raw, closeness = v.closeness, closeness_tier = v.tier,
          orbit_score = v.orbit_score, closeness_evidence = v.evidence,
          closeness_prior = v.prior, closeness_breakdown = v.breakdown,
          closeness_computed_at = ${computedAt}
      FROM (VALUES ${sql.join(tuples, sql`, `)})
        AS v(id, raw, closeness, tier, orbit_score, evidence, prior, breakdown)
      WHERE c.id = v.id AND c.user_id = ${USER}
    `);
  }
}

/** One jsonb parameter per chunk, unpacked server-side. */
async function writeRecordset(db: Db, scores: Score[], chunkSize: number) {
  const computedAt = new Date();
  for (let i = 0; i < scores.length; i += chunkSize) {
    const payload = scores.slice(i, i + chunkSize).map(({ id, breakdown: b }) => ({
      id,
      raw: b.raw,
      closeness: Math.round(b.closeness * 100),
      tier: b.tier,
      orbit_score: b.orbitScore,
      evidence: b.evidence,
      prior: b.prior,
      breakdown: b,
    }));
    await db.execute(sql`
      UPDATE contacts AS c
      SET closeness_raw = v.raw, closeness = v.closeness, closeness_tier = v.tier,
          orbit_score = v.orbit_score, closeness_evidence = v.evidence,
          closeness_prior = v.prior, closeness_breakdown = v.breakdown,
          closeness_computed_at = ${computedAt}
      FROM jsonb_to_recordset(${JSON.stringify(payload)}::jsonb)
        AS v(id uuid, raw real, closeness integer, tier text, orbit_score integer,
             evidence real, prior real, breakdown jsonb)
      WHERE c.id = v.id AND c.user_id = ${USER}
    `);
  }
}

async function time(label: string, fn: () => Promise<unknown>) {
  const t0 = performance.now();
  await fn();
  const ms = Math.round(performance.now() - t0);
  console.log(`${label.padEnd(58)} ${String(ms).padStart(6)} ms`);
  return ms;
}

(async () => {
  const db = await getDb();
  await ensureUserSettings(USER);
  await db.delete(interactions).where(eq(interactions.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));
  console.log(`Seeding ${N} contacts...`);
  const rows = scaleContactRows(USER, N, { longNotesShare: 0.2, inlineAvatarShare: 0.1 });
  for (let i = 0; i < rows.length; i += 500) await db.insert(contacts).values(rows.slice(i, i + 500));
  const ids = rowsOf<{ id: string }>(await db.execute(sql`select id from contacts where user_id = ${USER}`)).map((r) => r.id);
  const ix = ids.flatMap((id, i) => [
    { userId: USER, contactId: id, rawNotes: `Coffee chat ${i}.`, interactionType: "note", interactionDate: new Date(Date.now() - (i % 400) * 86400000) },
    { userId: USER, contactId: id, rawNotes: `Follow-up ${i}.`, interactionType: "email", interactionDate: new Date(Date.now() - (i % 90) * 86400000) },
  ]);
  for (let i = 0; i < ix.length; i += 1000) await db.insert(interactions).values(ix.slice(i, i + 1000));

  const result = await recalibrateCloseness(USER);
  const scores: Score[] = [...result.byId.entries()].map(([id, breakdown]) => ({ id, breakdown }));

  const indexes = rowsOf<{ indexname: string; indexdef: string }>(
    await db.execute(sql`select indexname, indexdef from pg_indexes where tablename = 'contacts' order by indexname`)
  );
  console.log(`\ncontacts has ${indexes.length} indexes:`);
  for (const i of indexes) console.log(`  ${i.indexname}${/using gin/i.test(i.indexdef) ? "  (GIN)" : ""}`);

  // Every rewrite leaves 20k dead tuples behind; without a VACUUM between passes each pass
  // runs against a more bloated table than the last and the comparisons mean nothing.
  const vacuum = () => db.execute(sql`VACUUM contacts`);
  const pass = async (label: string, fn: () => Promise<unknown>) => {
    await vacuum();
    return time(label, fn);
  };

  console.log("\n-- statement shape and chunk size, all indexes present --");
  await vacuum();
  await writeValues(db, scores, 500); // warm
  const base = await pass("VALUES, chunk 500 (today)", () => writeValues(db, scores, 500));
  await pass("VALUES, chunk 2000", () => writeValues(db, scores, 2000));
  await pass("jsonb_to_recordset, chunk 500", () => writeRecordset(db, scores, 500));
  await pass("jsonb_to_recordset, chunk 2000", () => writeRecordset(db, scores, 2000));

  console.log("\n-- unchanged rows --");
  await pass("SET closeness_tier = closeness_tier (rewrites every tuple)", () =>
    db.execute(sql`UPDATE contacts SET closeness_tier = closeness_tier WHERE user_id = ${USER}`)
  );
  await pass("guarded rewrite, nothing changed (IS DISTINCT FROM)", () =>
    db.execute(sql`
      UPDATE contacts AS c SET closeness_breakdown = v.breakdown
      FROM (SELECT id, closeness_breakdown AS breakdown FROM contacts WHERE user_id = ${USER}) v
      WHERE c.id = v.id AND c.closeness_breakdown IS DISTINCT FROM v.breakdown
    `)
  );

  console.log("\n-- isolated: drop ONE index, time the full rewrite, put it back --");
  const candidates = [
    "contacts_related_corpus_trgm",
    "contacts_search_gin",
    "contacts_name_trgm",
    "contacts_goal_relevance_idx",
    "contacts_user_closeness_idx",
    "contacts_user_closeness_nl_idx",
    "contacts_unscored_idx",
    "contacts_with_notes_idx",
    "contacts_unusual_json_idx",
  ];
  for (const name of candidates) {
    const def = indexes.find((i) => i.indexname === name)?.indexdef;
    if (!def) {
      console.log(`  (no ${name})`);
      continue;
    }
    await db.execute(sql.raw(`DROP INDEX ${name}`));
    const ms = await pass(`without ${name}`, () => writeValues(db, scores, 500));
    console.log(`${"".padEnd(58)}  saves ${base - ms} ms`);
    await db.execute(sql.raw(def));
  }

  console.log("\n-- all expression/GIN indexes gone at once --");
  for (const name of candidates.slice(0, 4).concat(["contacts_with_notes_idx", "contacts_unusual_json_idx"])) {
    await db.execute(sql.raw(`DROP INDEX IF EXISTS ${name}`));
  }
  await pass("without every GIN + expression index", () => writeValues(db, scores, 500));
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
