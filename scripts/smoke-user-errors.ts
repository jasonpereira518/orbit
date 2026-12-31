/**
 * `user_errors`: the real cause behind every error a person was shown, one row per problem, per
 * person, per UTC day. What holds here: a repeat finds the day's row, rows go after 30 days, a
 * person's rows leave with them and nobody else's do (rows whose account isn't known have
 * user_id '' and belong to nobody), and "Download my data" says what the person was shown without
 * saying what went wrong inside Orbit. Also `save_key`, by which the server recognises the same
 * form saved twice.
 *
 * Writes to local PGlite. Run: npx tsx scripts/smoke-user-errors.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import { inArray, like, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import { interactions, reminders, userErrors } from "../src/db/schema";
import { collectUserExport } from "../src/lib/data-export";
import { pruneOlderThan } from "../src/lib/event-prune";
import { purgeUserData } from "../src/lib/user-data";
import { checker } from "./smoke/check";
import { fakeUserId, insertContact, insertInteraction, insertReminder, purgeUsers } from "./smoke/factories";

const t = checker();
const A = fakeUserId("user-errors-a");
const B = fakeUserId("user-errors-b");
/** Rows whose account isn't known. */
const NOBODY = "";
/** Every row here carries it, so cleaning up never touches a row another smoke left. */
const PREFIX = "smoke-user-errors";
const DAY_MS = 86_400_000;

type Db = Awaited<ReturnType<typeof getDb>>;

const problem = (label: string) => `${PREFIX}:${label}`;

/** One saved problem. `daysAgo` moves the whole row back, its day included. */
function shown(userId: string, label: string, daysAgo = 0): typeof userErrors.$inferInsert {
  const at = new Date(Date.now() - daysAgo * DAY_MS);
  return {
    userId,
    day: at.toISOString().slice(0, 10),
    problem: problem(label),
    place: "smoke.place",
    page: "/contacts/[id]",
    words: `Couldn’t save ${label}`,
    cause: `smoke-cause-${label}`,
    codes: [`smoke-code-${label}`],
    createdAt: at,
    lastAt: at,
  };
}

async function labelsLeft(db: Db, userIds: string[]): Promise<string[]> {
  const rows = await db.select().from(userErrors).where(inArray(userErrors.userId, userIds));
  return rows
    .filter((r) => r.problem.startsWith(`${PREFIX}:`))
    .map((r) => r.problem.slice(PREFIX.length + 1))
    .sort();
}

/** The refusal came from this index, not from something else wrong with the row. */
const refusedBy = (index: string) => (e: unknown) => String((e as Error).cause).includes(index);

const clearRows = (db: Db) => db.delete(userErrors).where(like(userErrors.problem, `${PREFIX}:%`));

async function theTable(db: Db) {
  console.log("\nOne row per problem, per person, per day");
  await db.insert(userErrors).values({ day: "2026-12-30", problem: problem("bare"), place: "smoke.place", cause: "smoke" });
  const [bare] = await db.select().from(userErrors).where(like(userErrors.problem, problem("bare")));
  t.check(
    "a row starts as nobody's, unseen, not fixable, counted once, without codes",
    bare?.userId === NOBODY && !bare.seen && !bare.fixable && bare.count === 1 && bare.codes.length === 0,
    JSON.stringify(bare)
  );

  const again = () =>
    db
      .insert(userErrors)
      .values(shown(A, "again"))
      .onConflictDoUpdate({
        target: [userErrors.userId, userErrors.day, userErrors.problem],
        set: { count: sql`${userErrors.count} + 1` },
      });
  await again();
  await again();
  await db.insert(userErrors).values([shown(B, "again"), shown(A, "again", 1)]);
  const rows = await db.select().from(userErrors).where(like(userErrors.problem, problem("again")));
  const counts = rows.map((r) => `${r.userId === A ? "A" : "B"}${r.count}`).sort();
  t.check("a repeat counts up; another person or another day is its own row", counts.join() === "A1,A2,B1", counts.join());
  await clearRows(db);
}

async function saveKeys(db: Db) {
  console.log("\nThe same form saved twice");
  const a = await insertContact(db, A, 0);
  const b = await insertContact(db, B, 1);
  const saveKey = "smoke-save-key";

  await insertInteraction(db, A, a.id, { saveKey });
  await t.rejects("a note with a key this person already used is refused", () => insertInteraction(db, A, a.id, { saveKey }), refusedBy("interactions_user_save_key_uidx"));
  await insertInteraction(db, B, b.id, { saveKey });
  await insertInteraction(db, A, a.id);
  await insertInteraction(db, A, a.id);
  const notes = await db.select().from(interactions).where(inArray(interactions.userId, [A, B]));
  t.check("another person's key, and notes without one, are free", notes.length === 4, String(notes.length));

  await insertReminder(db, A, a.id, { saveKey });
  await t.rejects("a reminder with a key this person already used is refused", () => insertReminder(db, A, a.id, { saveKey }), refusedBy("reminders_user_save_key_uidx"));
  await insertReminder(db, B, b.id, { saveKey });
  await insertReminder(db, A, a.id);
  await insertReminder(db, A, a.id);
  const todo = await db.select().from(reminders).where(inArray(reminders.userId, [A, B]));
  t.check("another person's key, and reminders without one, are free", todo.length === 4, String(todo.length));
}

async function cleanup(db: Db) {
  console.log("\nGone after 30 days");
  await db.insert(userErrors).values([shown(A, "31-days", 31), shown(A, "29-days", 29), shown(NOBODY, "nobody-31-days", 31)]);
  const pruned = await pruneOlderThan(userErrors, 30);
  const left = await labelsLeft(db, [A, NOBODY]);
  t.check("a row 31 days old goes, whoever it belongs to; one 29 days old stays", left.join() === "29-days", left.join());
  t.check("the cleanup says how many went", pruned >= 2, String(pruned));
  await clearRows(db);
}

async function deletion(db: Db) {
  console.log("\nGone with the person");
  const seed = () => db.insert(userErrors).values([shown(A, "a"), shown(B, "b"), shown(NOBODY, "nobody")]);
  await seed();
  await purgeUserData(A, { only: ["activity"] });
  let left = await labelsLeft(db, [A, B, NOBODY]);
  t.check("deleting a person's activity takes their rows and nobody else's", left.join() === "b,nobody", left.join());
  await clearRows(db);

  await seed();
  await purgeUserData(A, { keepSettings: false });
  left = await labelsLeft(db, [A, B, NOBODY]);
  t.check("so does deleting the whole account", left.join() === "b,nobody", left.join());
  await clearRows(db);
}

async function dataExport(db: Db) {
  console.log("\nDownload my data");
  await db.insert(userErrors).values([shown(A, "a"), shown(B, "b"), shown(NOBODY, "nobody")]);
  const exported = await collectUserExport(A);
  const rows = exported.categories.activity.user_errors ?? [];
  t.check("it has this person's rows and no others", rows.length === 1 && rows[0].user_id === A, JSON.stringify(rows));
  const row = rows[0] ?? {};
  t.check(
    "a row says what they were shown, where, how often and when",
    row.words === "Couldn’t save a" && row.page === "/contacts/[id]" && row.count === 1 && Boolean(row.day && row.created_at && row.last_at),
    JSON.stringify(row)
  );
  const internal = ["cause", "place", "codes", "problem"].filter((column) => column in row);
  t.check("it doesn't say what went wrong inside Orbit", rows.length === 1 && internal.length === 0, internal.join());
  const text = JSON.stringify(exported);
  const leaked = ["smoke-cause-", "smoke.place", "smoke-code-", PREFIX, "save b", "save nobody"].filter((s) => text.includes(s));
  t.check("nor does any other part of the file", leaked.length === 0, leaked.join());
  await clearRows(db);
}

run(async () => {
  const db = await getDb();
  try {
    await theTable(db);
    await saveKeys(db);
    await cleanup(db);
    await deletion(db);
    await dataExport(db);
  } finally {
    await clearRows(db).catch(() => {});
    await purgeUsers(db, [A, B]);
  }
  t.done("user errors");
});
