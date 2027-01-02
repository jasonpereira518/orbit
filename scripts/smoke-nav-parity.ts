/**
 * The phone nav and the desktop sidebar must reach the same pages.
 *
 * They are two hand-kept lists in `app-nav.ts` (`APP_NAV` for the sidebar, `MOBILE_BOTTOM_NAV`
 * plus `MOBILE_MORE_NAV` for the phone), and they had drifted: Settings was in the sidebar and
 * nowhere on a phone, where it could only be found through ⌘K's search. Nothing noticed.
 *
 * Also here, because it is the same shell and the same kind of drift (page audit, Nov 27):
 * the bell, whose badge and panel line must add up to the same number (`bellSummary`).
 *
 * Pure — imports the lists, no browser.
 *
 * Run: npx tsx scripts/smoke-nav-parity.ts
 */
import { readFileSync } from "node:fs";
import { APP_NAV, MOBILE_BOTTOM_NAV, MOBILE_MORE_NAV } from "../src/components/layout/app-nav";
import { bellSummary } from "../src/lib/bell-summary";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) {
    console.log(`  ok  ${label}`);
    return;
  }
  failures++;
  console.log(`  FAIL ${label}${detail ? `: ${detail}` : ""}`);
}

const bottom = MOBILE_BOTTOM_NAV.flatMap((item) => ("href" in item ? [item.href] : []));
const more = MOBILE_MORE_NAV.map((item) => item.href);
const phone = [...bottom, ...more];
const sidebar = APP_NAV.map((item) => item.href);

console.log("Phone nav against the sidebar");
const missing = sidebar.filter((href) => !phone.includes(href));
check("every sidebar page is reachable on a phone", missing.length === 0, missing.join(", "));
const extra = phone.filter((href) => !sidebar.includes(href));
check("the phone nav offers nothing the sidebar does not", extra.length === 0, extra.join(", "));
const dupes = phone.filter((href, i) => phone.indexOf(href) !== i);
check("no page appears twice (bar and More)", dupes.length === 0, dupes.join(", "));
check(
  "the bar has a More door when the overflow list is not empty",
  more.length === 0 || MOBILE_BOTTOM_NAV.some((item) => "id" in item && item.id === "more")
);

check("Reminders leads the phone More sheet", more[0] === "/reminders", String(more[0]));

// /constellation is the old name for the page that lives at /graph.
check(
  "next.config redirects /constellation to /graph",
  /source:\s*"\/constellation",\s*destination:\s*"\/graph"/.test(readFileSync("next.config.ts", "utf8"))
);

// ── The bell (SHELL-1): the badge showed 13 while the panel's line said 12 ──────────────
console.log("\nThe bell badge and the line under the panel's title");
const quiet = { reminders: 0, followUps: 0, replies: 0, radarToday: 0, radarReady: false, inProgress: 0, missed: 0 };
const busy = bellSummary({ ...quiet, reminders: 3, followUps: 9, inProgress: 1 });
check("the badge counts every part", busy.count === 13, String(busy.count));
check("the line names every part the badge counts", busy.line === "12 due · 3 reminders · 9 follow-ups · 1 in progress", busy.line);
const one = bellSummary({ ...quiet, followUps: 1, replies: 1, radarToday: 2, missed: 1 });
check("singular and plural read right", one.line === "2 due · 1 follow-up · 1 reply · 2 on Radar today · 1 missed", one.line);
check("and still add up", one.count === 5, String(one.count));
const ready = bellSummary({ ...quiet, radarReady: true });
check("Radar becoming ready is one on the badge and named in the line", ready.count === 1 && ready.line === "Radar is ready", ready.line);
check("nothing to count, nothing to say", bellSummary(quiet).count === 0 && bellSummary(quiet).line === "");

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nsmoke-nav-parity: all checks passed");
process.exit(0);
