/**
 * Radar's projects and schedule controls, which existed only in the database before: the
 * `radar_daily_enabled` switch had an action and no toggle, `radar_auto_projects` was read and
 * never written, and the active projects Radar matches against could be counted but not listed,
 * edited or removed. This pins the store rules the settings sheet relies on:
 *
 * - a removed project is kept as `dismissed`, so extraction (which upserts by title) cannot
 *   quietly bring it back; adding it again by hand does;
 * - edits and removals touch only the account's own active projects;
 * - the Radar page reads both switches in the statement it already makes.
 *
 * Run: npx tsx scripts/smoke-radar-projects.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import { eq, inArray } from "drizzle-orm";
import { getDb } from "../src/db";
import { userProjects, userSettings } from "../src/db/schema";
import {
  dismissProjectForUser,
  listActiveProjectsForUser,
  updateProjectForUser,
  upsertProjectForUser,
} from "../src/lib/projects/store";
import { loadRadarPage } from "../src/lib/radar/page-data";

const USER = "smoke-radar-projects";
const OTHER = "smoke-radar-projects-other";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

async function cleanup() {
  const db = await getDb();
  await db.delete(userProjects).where(inArray(userProjects.userId, [USER, OTHER]));
  await db.delete(userSettings).where(inArray(userSettings.userId, [USER, OTHER]));
}

const titles = async (userId = USER) => (await listActiveProjectsForUser(userId)).map((p) => p.title);

run(async () => {
  await cleanup();
  const db = await getDb();

  console.log("A removed project stays removed until added again by hand");
  const found = await upsertProjectForUser(USER, {
    title: "Seed round",
    summary: "Raising from angels",
    topics: ["fundraising"],
    status: "active",
    detectedFrom: "gmail",
  });
  check("extraction adds a project", (await titles()).includes("Seed round"));
  check("removing it succeeds", await dismissProjectForUser(USER, found.id));
  check("it leaves the active list", !(await titles()).includes("Seed round"));
  const [row] = await db.select().from(userProjects).where(eq(userProjects.id, found.id));
  check("kept as dismissed, not deleted", row?.status === "dismissed", row?.status);
  await upsertProjectForUser(USER, { title: "Seed Round", topics: ["angels"], status: "active", detectedFrom: "notes" });
  check("extraction seeing it again does not bring it back", !(await titles()).includes("Seed round"), (await titles()).join());
  await upsertProjectForUser(USER, { title: "Seed round", topics: [], status: "active", detectedFrom: "manual" });
  check("adding it by hand does", (await titles()).includes("Seed round"));
  const [again] = await db.select().from(userProjects).where(eq(userProjects.id, found.id));
  check("…as the same row, active again", again?.status === "active", again?.status);

  console.log("\nEdits and removals touch only the account's own active projects");
  const edited = await updateProjectForUser(USER, found.id, { title: "Seed round (Q1)", summary: "", topics: ["angels"] });
  check("a rename lands", edited?.title === "Seed round (Q1)" && edited.summary === null, JSON.stringify(edited?.title));
  const theirs = await upsertProjectForUser(OTHER, { title: "Their project", topics: [], detectedFrom: "manual" });
  check("another account's project cannot be edited", (await updateProjectForUser(USER, theirs.id, { title: "Mine now", summary: null, topics: [] })) === null);
  check("…or removed", !(await dismissProjectForUser(USER, theirs.id)));
  check("…and is untouched", (await titles(OTHER)).join() === "Their project");
  await dismissProjectForUser(USER, found.id);
  check("a removed project cannot be edited", (await updateProjectForUser(USER, found.id, { title: "x", summary: null, topics: [] })) === null);
  check("removing twice reports nothing removed", !(await dismissProjectForUser(USER, found.id)));

  console.log("\nThe Radar page reads both switches");
  await db.insert(userSettings).values({ userId: USER }).onConflictDoNothing();
  let page = await loadRadarPage(USER);
  check("daily refresh on by default", page.settings.dailyEnabled === true);
  check("finding projects on by default", page.settings.autoProjects === true);
  await db.update(userSettings).set({ radarDailyEnabled: 0, radarAutoProjects: 0 }).where(eq(userSettings.userId, USER));
  page = await loadRadarPage(USER);
  check("daily refresh off is read", page.settings.dailyEnabled === false);
  check("finding projects off is read", page.settings.autoProjects === false);

  await cleanup();
  if (failures) {
    console.error(`\n${failures} radar project check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll radar project checks passed.");
});
