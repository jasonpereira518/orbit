/**
 * Every scheduled claim hands each row to exactly one run, and never more rows than asked.
 *
 * The claims used `UPDATE ... WHERE id IN (SELECT ... LIMIT n)` with neither SKIP LOCKED nor
 * the claim predicate on the UPDATE, so concurrent claimers (a tick, a self-continuation, a
 * post-connect kick) could all take the same rows. And an IN-subquery may be re-run per outer
 * row, so LIMIT stopped meaning n (a claim of 20 returned 22). Ported from
 * claude/youthful-johnson-s3u52r (edca3e056, 26ff6e5b8), whose race test ran on real Postgres:
 * 6 concurrent claimers over 40 due rows x 150 rounds went from double claims in every round
 * to none.
 *
 * PGlite has one connection, so this cannot race. It checks what can be checked here: the two
 * claims no other smoke drives honour their limit and do not hand a row out twice, and every
 * claim's SQL keeps the exclusive shape, so a new or edited claim cannot quietly lose it.
 *
 * Run: npx tsx scripts/smoke-sync-claims.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { getDb } from "../src/db";
import { claimDueEnrichments } from "../src/lib/events/enrich-queue";
import { claimDueEventConnections } from "../src/lib/events/connections";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

const U = "smoke-sync-claims-user";

/** Each claim: its file and the function that holds it. */
const CLAIMS: Array<[string, string]> = [
  ["src/lib/provider-connections.ts", "claimDueConnections"],
  ["src/lib/connectors/connections.ts", "claimDueConnectorConnections"],
  ["src/lib/calendar-sync.ts", "claimDueCalendarSubscriptions"],
  ["src/lib/cloud-notes/scan.ts", "claimDueSources"],
  ["src/lib/radar/run.ts", "claimRadarUsers"],
  ["src/lib/events/connections.ts", "claimDueEventConnections"],
  ["src/lib/events/enrich-queue.ts", "claimDueEnrichments"],
  ["src/lib/email-intel/store.ts", "claimPendingThreads"],
];

/** The body of `export async function <name>` up to the next top-level export. */
function functionBody(file: string, name: string): string {
  const text = readFileSync(file, "utf8");
  const start = text.indexOf(`export async function ${name}(`);
  if (start < 0) return "";
  const next = text.indexOf("\nexport ", start + 1);
  return text.slice(start, next < 0 ? undefined : next);
}

run(async () => {
  const db = await getDb();
  const now = new Date();

  console.log("Every claim keeps the exclusive shape");
  for (const [file, name] of CLAIMS) {
    const body = functionBody(file, name);
    check(`${name}: materialised CTE, SKIP LOCKED, no IN-subquery`,
      body.length > 0 && /AS MATERIALIZED/.test(body) && /SKIP LOCKED/.test(body) && !/\bIN \(\s*SELECT/i.test(body),
      body.length === 0 ? "function not found" : "");
  }

  console.log("\nEvent connections");
  for (let i = 0; i < 5; i++) {
    await db.execute(sql`INSERT INTO event_provider_connections (user_id, provider, auth_kind, status, next_sync_at)
                         VALUES (${`${U}-${i}`}, 'luma', 'api_key', 'active', ${new Date(now.getTime() - 60_000)})`);
  }
  const first = await claimDueEventConnections(3, now);
  check("a claim of 3 returns 3", first.length === 3, String(first.length));
  const second = await claimDueEventConnections(10, now);
  check("the next claim gets only the other 2", second.length === 2 && second.every((c) => !first.some((f) => f.id === c.id)),
    `${second.length}`);
  check("a third claim gets nothing (all are syncing)", (await claimDueEventConnections(10, now)).length === 0);

  console.log("\nEvent enrichment");
  for (let i = 0; i < 5; i++) {
    await db.execute(sql`INSERT INTO events (user_id, title, url, enrich_due_at)
                         VALUES (${U}, ${`Event ${i}`}, ${`https://example.test/e/${i}`}, ${new Date(now.getTime() - 60_000)})`);
  }
  const e1 = await claimDueEnrichments(2, now);
  check("a claim of 2 returns 2", e1.length === 2, String(e1.length));
  const e2 = await claimDueEnrichments(10, now);
  check("the next claim gets only the other 3", e2.length === 3 && e2.every((c) => !e1.some((f) => f.id === c.id)), String(e2.length));
  check("a third claim gets nothing (each is leased)", (await claimDueEnrichments(10, now)).length === 0);

  if (failures > 0) throw new Error(`${failures} sync-claim check(s) failed`);
  console.log("\nAll sync-claim checks passed.");
});
