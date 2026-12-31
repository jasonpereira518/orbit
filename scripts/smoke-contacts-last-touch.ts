/**
 * The "Last spoken" ordering and the "gone quiet" filter on /contacts.
 *
 * Why this exists at all: the list already had a `recent` sort, and `recent` orders by
 * `updated_at` — a column that moves whenever ANY write touches the row, including an
 * import, an enrichment pass or an avatar backfill. It answers "what changed lately", which
 * is not the question anyone is asking when they scan their contacts. "Who have I actually
 * spoken to" needs `last_interaction_at`, which only a logged interaction moves.
 *
 * The part that will break silently is pagination. `last_interaction_at` is nullable, the
 * ordering is DESC NULLS LAST, and a plain row-value cursor — `(col, id) < (NULL, x)` —
 * evaluates to NULL, which excludes every row. That does not throw; it truncates the list at
 * whatever page reaches the undated tail, and nobody notices they are missing contacts. So
 * this walks the whole list one small page at a time and asserts every contact came back
 * exactly once.
 *
 * Runs against the REAL `listContactsPage`, not a copy of its query. `requireUserId()`
 * returns "demo-user" in demo mode (no Clerk keys + NODE_ENV=development), which is the
 * whole reason this can test the shipped code path rather than a reimplementation that is
 * free to drift from it.
 *
 * Run: npx tsx scripts/smoke-contacts-last-touch.ts
 */
import "./smoke/_env";
// Assigned indirectly: `process.env.NODE_ENV` is typed readonly, and demo mode — which is
// what lets this test call the real server action — requires it.
Object.assign(process.env, { NODE_ENV: "development" });
delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
delete process.env.CLERK_SECRET_KEY;

import { createRequire } from "node:module";
import { eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { contacts, interactions, userSettings } from "../src/db/schema";
import { listContactsPage, updateInteraction } from "../src/actions/contacts";
import { logInteractionForUser } from "../src/lib/contact-writes";
import { buildSnapshot } from "../src/lib/extension/resolve";
import {
  CONTACT_SORTS,
  QUIET_OPTIONS,
  isContactSort,
  parseQuietDays,
} from "../src/lib/contacts-page";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}
function section(name: string) {
  console.log(`\n${name}`);
}

// The actions refresh pages when they finish, which only works inside a request.
(createRequire(import.meta.url)("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};

const USER = "demo-user";

function pureChecks() {
  section("The two time-ish sorts are not the same question");

  check("last_touch is offered", isContactSort("last_touch"));
  check("the legacy sorts still are", ["name", "closeness", "recent"].every(isContactSort));
  check("junk is not a sort", !isContactSort("last_touch; drop table contacts"));
  check("undefined is not a sort", !isContactSort(undefined));

  const labelOf = (v: string) => CONTACT_SORTS.find((s) => s.value === v)?.label;
  check(
    "their labels do not both read as recency",
    labelOf("last_touch") === "Last in touch" && labelOf("recent") === "Recently updated",
    `${labelOf("last_touch")} / ${labelOf("recent")} — two controls both called "Recent" is how the wrong one gets picked`
  );

  section("parseQuietDays is the only gate on the threshold");

  for (const option of QUIET_OPTIONS) {
    check(`accepts the offered ${option.value}`, parseQuietDays(option.value) === option.value);
  }
  check("accepts a string from the URL", parseQuietDays("90") === 90);
  check("rejects an unoffered interval", parseQuietDays(45) === null);
  check("rejects zero", parseQuietDays(0) === null, "0 would match everyone while the chip claimed to filter");
  check("rejects a negative", parseQuietDays(-30) === null);
  check("rejects an absurd value", parseQuietDays(99999) === null, "would match nobody, with the chip still lit");
  check("rejects junk", parseQuietDays("all of them") === null);
  check("rejects NaN", parseQuietDays(Number.NaN) === null);
  check("rejects undefined", parseQuietDays(undefined) === null);
}

async function dbChecks() {
  const db = await getDb();
  await db.delete(contacts).where(eq(contacts.userId, USER));
  await db.delete(userSettings).where(eq(userSettings.userId, USER));

  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

  // Deliberately includes a tie (two contacts at 10 days) and an undated tail: the tie
  // exercises the id tiebreak, the tail exercises the NULLS LAST cursor.
  const spec: { name: string; days: number | null }[] = [
    { name: "A Yesterday", days: 1 },
    { name: "B Tied One", days: 10 },
    { name: "C Tied Two", days: 10 },
    { name: "D Month", days: 35 },
    { name: "E Quarter", days: 100 },
    { name: "F Ancient", days: 400 },
    { name: "G Never One", days: null },
    { name: "H Never Two", days: null },
  ];
  const inserted = await db
    .insert(contacts)
    .values(
      spec.map((p) => ({
        userId: USER,
        fullName: p.name,
        lastInteractionAt: p.days === null ? null : daysAgo(p.days),
        // Deliberately the inverse of last_interaction_at, so a `last_touch` sort that
        // secretly reads updated_at produces visibly the wrong order rather than passing.
        updatedAt: p.days === null ? daysAgo(1) : daysAgo(400 - p.days),
      }))
    )
    .returning();
  const nameById = new Map(inserted.map((c) => [c.id, c.fullName]));

  /** Walk every page, the way the UI's infinite scroll does. */
  async function walk(filters: Parameters<typeof listContactsPage>[0]) {
    const names: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 50; guard++) {
      const page = await listContactsPage({ ...filters, cursor: cursor ?? undefined, limit: 3 });
      names.push(...page.items.map((i) => nameById.get(i.id) ?? i.fullName));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    return names;
  }

  section("Last spoken, ordered and paginated");

  const walked = await walk({ sort: "last_touch" });
  check(
    "every contact came back exactly once",
    walked.length === spec.length && new Set(walked).size === spec.length,
    `${walked.length} of ${spec.length}: ${walked.join(", ")} — a short list here is the NULLS LAST cursor truncating the tail`
  );
  check(
    "most recently spoken to first",
    walked[0] === "A Yesterday",
    `got ${walked[0]}`
  );
  check(
    "the undated tail sorts last, not first",
    new Set(walked.slice(-2)).size === 2 &&
      walked.slice(-2).every((n) => n.startsWith("G ") || n.startsWith("H ")),
    `tail was ${walked.slice(-2).join(", ")} — DESC puts NULLs first by default, which opens the list with the people you know least about`
  );
  check(
    "the dated rows run oldest-last",
    walked.slice(0, 6).join(",").includes("F Ancient") &&
      walked.indexOf("F Ancient") === 5,
    `got ${walked.slice(0, 6).join(", ")}`
  );
  check(
    "a tie does not drop or repeat either side",
    walked.filter((n) => n.startsWith("B ") || n.startsWith("C ")).length === 2,
    "the id tiebreak has to run the same direction as the column it breaks"
  );

  section("It is genuinely not the `recent` sort");

  const byRecent = await walk({ sort: "recent" });
  check(
    "ordering by updated_at gives a different answer",
    byRecent.join(",") !== walked.join(","),
    "seeded so updated_at is the inverse of last_interaction_at; identical output means last_touch is reading the wrong column"
  );
  check("and still returns everyone", byRecent.length === spec.length);

  section("Gone quiet");

  const quiet90 = await walk({ quiet: 90, sort: "last_touch" });
  check(
    "90+ keeps only the genuinely quiet",
    quiet90.sort().join(",") === ["E Quarter", "F Ancient", "G Never One", "H Never Two"].sort().join(","),
    `got ${quiet90.join(", ")}`
  );
  check(
    "never-spoken counts as quiet",
    quiet90.some((n) => n.startsWith("G ")),
    "'never' is quieter than any threshold; excluding them hides exactly the people most at risk"
  );
  const quiet30 = await walk({ quiet: 30, sort: "last_touch" });
  check("30+ is a superset of 90+", quiet90.every((n) => quiet30.includes(n)));
  check("and excludes the recent ones", !quiet30.includes("A Yesterday") && !quiet30.includes("B Tied One"));

  const unfiltered = await walk({ sort: "last_touch" });
  check("an unparseable threshold filters nothing", (await walk({ quiet: 45, sort: "last_touch" })).length === unfiltered.length);

  section("The first page reports a total that matches the filter");

  const firstQuiet = await listContactsPage({ quiet: 90, sort: "last_touch", limit: 3 });
  check(
    "total counts the filtered set, not the whole network",
    firstQuiet.total === 4,
    `got ${firstQuiet.total} — the count has to run through the same conditions as the rows`
  );

  section("A meeting still to come is not a conversation");
  {
    // Calendar sync moves the stamp to the furthest meeting it logs, up to 60 days ahead.
    const booked = async (name: string, created: number, touches: { days: number; cal?: boolean }[]) => {
      const [c] = await db
        .insert(contacts)
        .values({ userId: USER, fullName: name, createdAt: daysAgo(created), lastInteractionAt: daysAgo(Math.min(...touches.map((t) => t.days))) })
        .returning();
      nameById.set(c!.id, name);
      await db.insert(interactions).values(
        touches.map((t, i) => ({ userId: USER, contactId: c!.id, interactionType: "meeting", interactionDate: daysAgo(t.days), source: t.cal ? "calendar_sync" : "manual", externalId: t.cal ? `cal:${name}-${i}:${c!.id}` : null }))
      );
      return c!.id;
    };
    const quietId = await booked("I Booked Quiet", 400, [{ days: 200 }, { days: -26, cal: true }]);
    await booked("J Booked Recent", 400, [{ days: 5 }, { days: -20, cal: true }]);
    const tomorrowId = await booked("K Tomorrow", 400, [{ days: 150 }, { days: -0.6, cal: true }]);
    await booked("L New Invite", 0, [{ days: -12, cal: true }]);
    const todayId = await booked("M Dated Ahead", 400, [{ days: 300 }, { days: -0.5 }]);

    await booked("N Just Imported", 3, [{ days: 200 }, { days: -26, cal: true }]);

    const quietNow = await walk({ quiet: 90, sort: "last_touch" });
    check("someone quiet stays in Gone quiet when a call is booked", quietNow.includes("I Booked Quiet"), quietNow.join(", "));
    check("  and the day before it", quietNow.includes("K Tomorrow"), quietNow.join(", "));
    check("  and someone imported this week, last spoken to long ago", quietNow.includes("N Just Imported"), quietNow.join(", "));
    check("  someone you spoke to last week is still left out", !quietNow.includes("J Booked Recent"));
    check("  and so is someone an invite added today", !quietNow.includes("L New Invite"));
    check("a note dated a few hours ahead of UTC still counts as a conversation", !quietNow.includes("M Dated Ahead"));

    const all = (await listContactsPage({ sort: "last_touch", limit: 50 })).items;
    const shown = (id: string) => all.find((i) => i.id === id)?.lastInteractionAt;
    const daysOld = (d: Date | null | undefined) => (d ? Math.round((Date.now() - new Date(d).getTime()) / 86_400_000) : null);
    check("the row shows the last real conversation, not the booked one", daysOld(shown(quietId)) === 200, String(shown(quietId)));
    check("  the day before too", daysOld(shown(tomorrowId)) === 150, String(shown(tomorrowId)));
    check("  and a note dated ahead keeps its date", (shown(todayId)?.getTime() ?? 0) > Date.now(), String(shown(todayId)));
    const { snapshot } = (await buildSnapshot(USER, quietId, []))!;
    check("the extension's recent list holds what happened, not what is booked", snapshot.recentInteractions.length === 1 && daysOld(new Date(snapshot.recentInteractions[0]!.interactionDate!)) === 200, JSON.stringify(snapshot.recentInteractions));
    const paged = await walk({ sort: "last_touch" });
    check("paging past them drops and repeats nobody", paged.length === all.length && new Set(paged).size === all.length, `${paged.length} of ${all.length}`);
  }

  section("Correcting a note's date moves last touch with it");
  {
    const day = (n: number) => daysAgo(n).toISOString().slice(0, 10);
    const person = async (fullName: string, lastInteractionAt: Date | null) => {
      const [c] = await db.insert(contacts).values({ userId: USER, fullName, createdAt: daysAgo(400), lastInteractionAt }).returning();
      return c!.id;
    };
    const quiet = { skipEmbedding: true, skipSummary: true, skipRevalidate: true };
    const log = (contactId: string, days: number) =>
      logInteractionForUser(USER, { contactId, rawNotes: "Coffee.", interactionType: "meeting", interactionDate: day(days) }, quiet);
    const last = async (id: string) => {
      const row = await db.query.contacts.findFirst({ where: eq(contacts.id, id) });
      return row!.lastInteractionAt?.toISOString().slice(0, 10) ?? null;
    };

    const priya = await person("P Corrected", null);
    const coffee = await log(priya, 2);
    await updateInteraction(coffee.id, { interactionDate: day(200) });
    check("back to when it was", (await last(priya)) === day(200), `${await last(priya)}, wanted ${day(200)}`);
    check("  so the person is in Gone quiet", (await listContactsPage({ quiet: 90, sort: "last_touch", limit: 50 })).items.some((i) => i.id === priya));
    await updateInteraction(coffee.id, { interactionDate: day(5) });
    check("  and forward again", (await last(priya)) === day(5), String(await last(priya)));

    const older = await log(priya, 30);
    await updateInteraction(coffee.id, { interactionDate: day(90) });
    check("another note still counts", (await last(priya)) === day(30), String(await last(priya)));
    await updateInteraction(older.id, { rawNotes: "Coffee at Blue Bottle." });
    check("  a change to the words moves nothing", (await last(priya)) === day(30), String(await last(priya)));

    // A date still to come is no touch yet, and a row Orbit inferred never is one.
    const ahead = await person("R Ahead", null);
    const [before, moved] = [await log(ahead, 40), await log(ahead, 10)];
    await updateInteraction(moved.id, { interactionDate: day(-30) });
    check("a note moved ahead of today leaves the last one that happened", (await last(ahead)) === day(40), String(await last(ahead)));
    await updateInteraction(before.id, { interactionDate: day(-20) });
    check("  and never empties it", (await last(ahead)) !== null && (await last(ahead))! <= day(0), String(await last(ahead)));
    const slip = await person("T Slip", null);
    const only = await log(slip, 10);
    await updateInteraction(only.id, { interactionDate: day(-30) });
    await updateInteraction(only.id, { interactionDate: day(40) });
    check("  and once the slip is put right the date is the note's", (await last(slip)) === day(40), String(await last(slip)));
    const inferred = await person("S Inferred", daysAgo(200));
    const [guess] = await db
      .insert(interactions)
      .values({ userId: USER, contactId: inferred, interactionType: "linkedin_message", source: "ai_derived", rawNotes: "Talked shop.", interactionDate: daysAgo(300) })
      .returning();
    await updateInteraction(guess!.id, { interactionDate: day(20) });
    check("correcting a row Orbit inferred moves nothing", (await last(inferred)) === day(200), String(await last(inferred)));

    // The import knew about a message that no note holds.
    const imported = await person("Q Imported", daysAgo(3));
    const old = await log(imported, 100);
    await updateInteraction(old.id, { interactionDate: day(120) });
    check("a later touch from an import stays", (await last(imported)) === day(3), String(await last(imported)));
  }

  await db.delete(contacts).where(eq(contacts.userId, USER));
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
}

async function main() {
  pureChecks();
  await dbChecks();

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll contacts last-touch checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
