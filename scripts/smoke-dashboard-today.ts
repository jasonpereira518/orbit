/**
 * The dashboard's ranked Today list: order, one row per person, the 5-row cap and its
 * "N more this week", and local-day bucketing.
 *
 * Run: npx tsx scripts/smoke-dashboard-today.ts
 */
import { rankToday, TODAY_LIMIT, type TodayCandidate } from "../src/lib/dashboard-today";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

const TZ = "America/New_York";
// 10:00 in New York, Saturday Nov 7 2026.
const NOW = new Date("2026-11-07T15:00:00Z");
const c = (kind: TodayCandidate["kind"], key: string, contactId: string | null, when: string | null): TodayCandidate => ({
  kind,
  key,
  contactId,
  at: when ? new Date(when) : null,
});
const keys = (r: { items: TodayCandidate[] }) => r.items.map((i) => i.key).join(",");

function main() {
  const order = rankToday(
    [
      c("suggestion", "s1", "p9", null),
      c("reminder", "r-today", "p3", "2026-11-07T18:00:00Z"),
      c("follow-up", "f-old", "p2", "2026-11-01T12:00:00Z"),
      c("meeting", "m-late", "p5", "2026-11-07T19:00:00Z"),
      c("meeting", "m-early", "p4", "2026-11-07T15:30:00Z"),
    ],
    NOW,
    TZ
  );
  check("meetings by time, then most overdue, then due today, then suggestions", keys(order) === "m-early,m-late,f-old,r-today,s1", keys(order));

  const dedupe = rankToday(
    [c("meeting", "m", "p1", "2026-11-07T16:00:00Z"), c("follow-up", "f", "p1", "2026-11-05T12:00:00Z"), c("suggestion", "s", "p1", null)],
    NOW,
    TZ
  );
  check("a person shows once, at their highest-ranked row", keys(dedupe) === "m", keys(dedupe));
  check("…and a hidden duplicate is not counted as more", dedupe.moreThisWeek === 0);

  // 10:30pm Nov 7 in New York is already Nov 8 in UTC.
  const late = rankToday([c("reminder", "r-late", "p1", "2026-11-08T03:30:00Z")], NOW, TZ);
  check("a reminder due late tonight local is today, not tomorrow", keys(late) === "r-late");
  const tomorrow = rankToday([c("reminder", "r-tmrw", "p1", "2026-11-08T15:00:00Z")], NOW, TZ);
  check("a reminder due tomorrow is not in the list", tomorrow.items.length === 0);
  check("…but counts toward this week", tomorrow.moreThisWeek === 1);
  const farOff = rankToday([c("reminder", "r-far", "p1", "2026-11-20T15:00:00Z"), c("reminder", "r-none", "p2", null)], NOW, TZ);
  check("later than a week, or undated, is neither shown nor counted", farOff.items.length === 0 && farOff.moreThisWeek === 0);

  const many = rankToday(
    [
      ...Array.from({ length: 7 }, (_, i) => c("follow-up", `f${i}`, `p${i}`, "2026-11-06T12:00:00Z")),
      c("reminder", "r-week", "px", "2026-11-10T15:00:00Z"),
      c("suggestion", "s", "py", null),
    ],
    NOW,
    TZ
  );
  check(`caps at ${TODAY_LIMIT}`, many.items.length === TODAY_LIMIT);
  check("overflow plus later this week is the more count", many.moreThisWeek === 3, String(many.moreThisWeek));
  check("suggestions never push out something due", !many.items.some((i) => i.kind === "suggestion"));

  const fill = rankToday(
    [c("suggestion", "s1", "a", null), c("suggestion", "s2", "b", null), c("suggestion", "s3", "c", null)],
    NOW,
    TZ
  );
  check("at most two suggestions fill a quiet day", keys(fill) === "s1,s2", keys(fill));

  console.log("\nAll dashboard Today checks passed.");
}

try {
  main();
  process.exit(0);
} catch (e) {
  console.error("\nFAILED:", e);
  process.exit(1);
}
