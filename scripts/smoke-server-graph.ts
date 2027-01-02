/**
 * Cold-start guard: what every signed-in page's server render has to load.
 *
 * `(app)/layout.tsx` runs on every signed-in page, so anything its static import graph
 * reaches is evaluated by every cold instance. Twice the graph quietly tripled — through
 * `site-access.ts` importing the `admin-operations` barrel (fixed in #314), then through
 * `linkedin-reminder.ts` importing a string constant from the LinkedIn messages adapter,
 * which reached `ai.ts` and the relationship engine (Oct 2026: 147 files → 68 once fixed).
 * Both regressions were one innocent-looking import, so this checks the parsed graph, not
 * a grep.
 *
 *   npx tsx scripts/smoke-server-graph.ts
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { chainTo, serverImportGraph } from "./lib/import-graph";

const LAYOUT = "src/app/(clerk)/(app)/layout.tsx";
/**
 * Room to grow from 68 (Oct 2026), but not another tripling. Main reached 91 on Nov 5 2026
 * (LinkedIn page work); runtime plan rules took it to 93 on Nov 6, and it sat at 94 on Nov 8.
 * With a cap equal to the current size, every PR that adds one layout file fails, and parallel
 * PRs each pass alone but break together. 104 leaves headroom; the real regressions (147 files)
 * are caught by this being far from that and by LAYOUT_BANNED below. Raise it deliberately.
 * Key derivation for rotatable secrets (user-settings reads the credit-email token through
 * secrets.ts, audit 3.6) added two small modules, which fit inside that headroom.
 * Nov 11 2026: the shared names rules (`src/lib/names/` key, nicknames, classify: pure, no
 * imports beyond each other) replaced copies inside `duplicates.ts`, net +2 → 106; raised to 108.
 * Nov 12 2026: names PR2's write paths decide name replacement with `names/compare.ts` (pure,
 * imports only its siblings), +1 → 109.
 * Nov 16 2026: `admin-ids.ts` split out of `admin.ts` (the id check, importing only
 * `demo-account.ts`) so surface visibility and the deep-read gate no longer reach Clerk auth:
 * it broke three import cycles. Same code in two files, +1 → 110.
 * Dec 22 2026: `duplicates.ts` compares employers with `companyMatchKeys` before it calls a
 * shared name + title one person. That brings `company-name.ts`, `events/company-list-parse.ts`
 * and `names/compare.ts`, all pure, +3 → 112.
 * Dec 26 2026: `radar/digest.ts` (here for the time zone and the Radar switch) scores web finds
 * by how close they are now, with `radar/opportunity-score.ts` (imports only drizzle), +1 → 113.
 * Dec 30 2026: `errors.ts` keeps an error's code beside its words with `error-ref.ts` (25 lines,
 * no imports, does nothing on the server), +1 → 114.
 * Dec 31 2026: `report-error.ts` and `sentry-scrub.ts` cut a failed statement's values with
 * `db-error-redact.ts` (one small file, no imports), +1 → 115.
 */
const LAYOUT_MAX_FILES = 115;
/** Modules that must never load on every page: heavy, and needed only by specific actions. */
const LAYOUT_BANNED = [
  "src/lib/ai.ts",
  "src/lib/relationship-engine/",
  "src/lib/import-engine.ts",
  "src/lib/linkedin-timeline-backfill.ts",
  "src/lib/caldav/",
  "src/lib/admin-operations.ts",
];
/**
 * Modules no signed-in page may load. The admin-operations barrel re-exports the import engine,
 * Gmail and Outlook: import `recordAdminAction` from `admin-audit`. The sync scheduler pulls in
 * every provider's client: ten pages once reached it, through a small helper Radar shared with it.
 */
const PAGE_BANNED = ["admin-operations", "sync-scheduler"].map((name) => `src/lib/${name}.ts`);
/** The schema, and the module that connects. */
const DATABASE = /^src\/db\//;

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${ok || !detail ? "" : `\n        ${detail}`}`);
  if (!ok) failures++;
}

const layout = serverImportGraph(LAYOUT);
// A ban that can never match passes without checking anything. On Windows the graph's paths had
// backslashes, so every ban here did. The layout does reach the database, so this must see it.
check("the graph's paths are the kind the bans are written in", [...layout.keys()].some((f) => DATABASE.test(f)));
for (const banned of PAGE_BANNED) check(`${banned} is still where the ban looks for it`, existsSync(banned));

check(`(app) layout server graph ≤ ${LAYOUT_MAX_FILES} files (now ${layout.size})`, layout.size <= LAYOUT_MAX_FILES);
for (const banned of LAYOUT_BANNED) {
  const hit = [...layout.keys()].find((f) => f.startsWith(banned));
  check(`(app) layout never reaches ${banned}`, !hit, hit && chainTo(layout, hit).join("\n        → "));
}

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return pages(path);
    return name === "page.tsx" ? [path] : [];
  });
}
for (const page of pages("src/app/(clerk)/(app)")) {
  const graph = serverImportGraph(page);
  for (const banned of PAGE_BANNED) {
    const hit = graph.has(banned);
    check(`${page} never reaches ${banned}`, !hit, hit ? chainTo(graph, banned).join("\n        → ") : undefined);
  }
}

// `/` is rebuilt every ten minutes, usually on a cold instance, and `@/db` queries as it loads. One
// import that reaches it wakes the database for five minutes each time: the page took
// `isClerkConfigured` from `auth.ts`, about 85 of Neon Free's 100 compute-hours a month by itself.
const LANDING = "src/app/(site)/page.tsx";
const landing = serverImportGraph(LANDING);
const landingDb = [...landing.keys()].find((f) => DATABASE.test(f));
check(`${LANDING} never reaches the database`, !landingDb, landingDb && chainTo(landing, landingDb).join("\n        → "));

if (failures) {
  console.error(`\nsmoke-server-graph: ${failures} failure(s)`);
  process.exit(1);
}
console.log("\nsmoke-server-graph: all ok");
