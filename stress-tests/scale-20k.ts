/**
 * Data scale: a 20,000-contact / 40,000-interaction account on PGlite. Times the hot
 * read paths that load whole networks into memory, walks every page of the contacts list
 * to prove the keyset is a total order, and measures the export.
 *
 * Absolute times on PGlite are not production times (Neon over HTTP is slower per statement,
 * faster per row). What matters is the SHAPE: a loader whose cost tracks network size is the
 * finding, and the numbers make the growth visible.
 *
 *   npx tsx stress-tests/scale-20k.ts
 */
import { check, finding, run, summary } from "./_harness";
import { eq, sql } from "drizzle-orm";
import { getDb, rowsOf } from "../src/db";
import { contacts, interactions } from "../src/db/schema";
import { scaleContactRows } from "../scripts/lib/scale-fixture";
import { ensureUserSettings } from "../src/lib/user-settings";
import { loadGraphData } from "../src/lib/graph-data";
import { GRAPH_DRAW_MAX } from "../src/lib/graph/draw-cap";
import { getDashboardData } from "../src/lib/reminders";
import { searchKnowledgeContent } from "../src/lib/knowledge-search";
import { listContactsPage } from "../src/lib/contacts-page-query";
import { collectUserExport } from "../src/lib/data-export";
import { recalibrateCloseness, setCohortBuildPolicy, settleDeferredCohortWork } from "../src/lib/closeness-cohort";
import { loadNotificationPanel } from "../src/lib/notification-panel";
import { startPhaseTimes, stopPhaseTimes } from "../src/lib/phase-timer";

const USER = "stress-scale-20k";
const N = Number(process.env.SCALE_N ?? 20_000);

/**
 * A full recalibration never runs inside a page request: its only callers are the leased
 * background route (`/api/closeness/recalibrate`), the stalled-imports cron, an import's
 * finalize step and a connector's first full read, each with a 300 s `maxDuration` (and a
 * lease that outlasts it). So it is held to a background budget, not a page one. 30 s is
 * about twice the slowest post-import run measured (9–14 s at 20k on PGlite, by machine):
 * slow machines pass, and going back to rewriting every row on every run still fails, through
 * SCALE-CLOSENESS-NOOP below.
 */
const BACKGROUND_RECALC_BUDGET_MS = 30_000;

async function timed<T>(label: string, fn: () => Promise<T>): Promise<{ ms: number; value: T }> {
  startPhaseTimes({ serial: process.env.SCALE_SERIAL === "1" });
  const t0 = performance.now();
  const value = await fn();
  const ms = Math.round(performance.now() - t0);
  const { phases, counters } = stopPhaseTimes();
  console.log(`  ⏱  ${label}: ${ms} ms`);
  const split = Object.entries(phases).map(([k, v]) => `${k}=${v.ms}${v.calls > 1 ? `×${v.calls}` : ""}`);
  if (split.length) console.log(`       phases: ${split.join("  ")}`);
  if (Object.keys(counters).length) console.log(`       counters: ${JSON.stringify(counters)}`);
  return { ms, value };
}

run(async () => {
  const db = await getDb();
  await ensureUserSettings(USER);
  await db.delete(interactions).where(eq(interactions.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));

  console.log(`Seeding ${N} contacts + ${N * 2} interactions...`);
  const rows = scaleContactRows(USER, N, { longNotesShare: 0.2, inlineAvatarShare: 0.1 });
  const t0 = Date.now();
  for (let i = 0; i < rows.length; i += 500) await db.insert(contacts).values(rows.slice(i, i + 500));
  const ids = rowsOf<{ id: string }>(await db.execute(sql`select id from contacts where user_id = ${USER}`)).map((r) => r.id);
  const ix = ids.flatMap((id, i) => [
    { userId: USER, contactId: id, rawNotes: `Coffee chat ${i} about hiring and the reorg.`, interactionType: "note", interactionDate: new Date(Date.now() - (i % 400) * 86400000) },
    { userId: USER, contactId: id, rawNotes: `Follow-up ${i}.`, interactionType: "email", interactionDate: new Date(Date.now() - (i % 90) * 86400000) },
  ]);
  for (let i = 0; i < ix.length; i += 1000) await db.insert(interactions).values(ix.slice(i, i + 1000));
  console.log(`  seeded in ${Date.now() - t0} ms`);

  // The first visit to a network that has never been scored (rows inserted directly, as a
  // legacy account or a failed import finalize leaves them). Under the request policy that is
  // what a page render does: answer provisionally and rebuild in the background.
  const heapBefore = process.memoryUsage().heapUsed;
  setCohortBuildPolicy("request");
  const graphCold = await timed("loadGraphData (cold: no distribution yet, request path)", () => loadGraphData(USER, { profile: null }));
  setCohortBuildPolicy("auto");
  const heapAfter = process.memoryUsage().heapUsed;
  check(`graph returned ${graphCold.value.contacts.length} contacts, heap +${Math.round((heapAfter - heapBefore) / 1048576)} MB`, true);
  finding("SCALE-GRAPH-COLD", "the first constellation load on a never-scored 20k network stays under 5 s (the full build runs in the background)", graphCold.ms < 5000, `${graphCold.ms} ms`);

  const coldBuild = await timed("background recalibration kicked by that visit (first-ever score write)", () => settleDeferredCohortWork());
  check(`first full build + write ${coldBuild.ms} ms (off the request path)`, true);

  const graph = await timed("loadGraphData (warm: distribution exists)", () => loadGraphData(USER, { profile: null }));
  finding("SCALE-GRAPH", "constellation load stays under 5 s at 20k contacts", graph.ms < 5000, `${graph.ms} ms`);
  check("the cold visit said its scores were still calculating, the warm one does not",
    graphCold.value.summary.scoresPending === true && graph.value.summary.scoresPending === undefined);

  // Everyone, the heaviest view: the chart draws the closest GRAPH_DRAW_MAX and says so.
  const graphAll = await timed("loadGraphData (show all)", () => loadGraphData(USER, { profile: null, scope: "all" }));
  const wireBytes = JSON.stringify(graphAll.value).length;
  finding(
    "SCALE-GRAPH-WIRE",
    `"show all" draws at most ${GRAPH_DRAW_MAX} stars, says it is capped, and stays under 3 MB and 5 s at 20k contacts`,
    graphAll.value.contacts.length === GRAPH_DRAW_MAX &&
      graphAll.value.summary.constellationFilter.capped === true &&
      wireBytes < 3_000_000 &&
      graphAll.ms < 5000,
    `${graphAll.value.contacts.length} stars, ${(wireBytes / 1048576).toFixed(2)} MB, ${graphAll.ms} ms`
  );

  const dash = await timed("getDashboardData", () => getDashboardData(USER));
  finding("SCALE-DASH", "dashboard stays under 5 s at 20k contacts", dash.ms < 5000, `${dash.ms} ms`);
  void dash.value;

  const kb = await timed("searchKnowledgeContent (q='the')", () => searchKnowledgeContent(USER, "the"));
  finding("SCALE-KB", "knowledge search stays under 5 s", kb.ms < 5000, `${kb.ms} ms`);

  const panel = await timed("loadNotificationPanel", () => loadNotificationPanel(USER, new Date(), { withAlerts: false }));
  check(`notification panel ${panel.ms} ms`, true);

  const dry = await timed("recalibrateCloseness dryRun (build only, no writes)", () => recalibrateCloseness(USER, { dryRun: true }));
  check(`in-memory build ${dry.ms} ms`, true);

  // Nothing changed since the background build persisted these scores: no rows written.
  const recal = await timed("recalibrateCloseness (no change since the last one)", () => recalibrateCloseness(USER));
  finding("SCALE-CLOSENESS-NOOP", "a recalibration with nothing changed stays under 3 s (unchanged rows are not rewritten)", recal.ms < 3_000, `${recal.ms} ms`);

  // The honest case: an import lands 1,000 more contacts, which moves every percentile, so
  // most of the network's stored scores really do change.
  {
    const more = scaleContactRows(USER, 1_000, { longNotesShare: 0.2, inlineAvatarShare: 0.1 });
    for (let i = 0; i < more.length; i += 500) await db.insert(contacts).values(more.slice(i, i + 500));
  }
  const shift = await timed("recalibrateCloseness (after +1,000 contacts)", () => recalibrateCloseness(USER));
  finding(
    "SCALE-CLOSENESS",
    `full closeness recalibration after an import stays under ${BACKGROUND_RECALC_BUDGET_MS / 1000} s (background budget: it never runs in a request)`,
    shift.ms < BACKGROUND_RECALC_BUDGET_MS,
    `${shift.ms} ms`
  );

  console.log("\nKeyset pagination: walk every page of the name sort...");
  {
    const seen = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    let dupes = 0;
    const tw = performance.now();
    for (;;) {
      const page = await listContactsPage(USER, { sort: "name", limit: 200, cursor } as never);
      for (const c of page.items as { id: string }[]) {
        if (seen.has(c.id)) dupes++;
        seen.add(c.id);
      }
      pages++;
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
      if (pages > 1000) break;
    }
    const ms = Math.round(performance.now() - tw);
    finding("SCALE-PAGE", `walking ${pages} pages yields every contact exactly once`, seen.size === N + 1_000 && dupes === 0, `${seen.size}/${N + 1_000} seen, ${dupes} duplicates, ${ms} ms total, ${Math.round(ms / pages)} ms/page`);
  }

  console.log("\nLIKE metacharacters in search terms...");
  {
    const pct = await listContactsPage(USER, { q: "%", limit: 50 } as never);
    const und = await listContactsPage(USER, { q: "____", limit: 50 } as never);
    const none = await listContactsPage(USER, { q: "zzqxjv-no-such-person", limit: 50 } as never);
    check(`q='%' → ${pct.items.length} rows; q='____' → ${und.items.length}; nonsense → ${none.items.length}`, true);
    finding("SCALE-LIKE", "a bare '%' search term does not match every contact (LIKE escaping)", pct.items.length === 0 || pct.items.length < 50, `${pct.items.length} rows`);
    const kbPct = await searchKnowledgeContent(USER, "%%%");
    finding("SCALE-LIKE-KB", "knowledge search: a '%%%' query does not match everything (literal strpos match, no LIKE pattern)", kbPct.length === 0, `${kbPct.length} results for q='%%%'`);
  }

  console.log("\nExport...");
  {
    const exp = await timed("collectUserExport", () => collectUserExport(USER));
    const bytes = Buffer.byteLength(JSON.stringify(exp.value));
    check(`export is ${(bytes / 1048576).toFixed(1)} MB for ${N} contacts`, true);
    finding("SCALE-EXPORT", "export completes under 60 s", exp.ms < 60_000, `${exp.ms} ms`);
  }

  await db.delete(interactions).where(eq(interactions.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));
  summary();
});
