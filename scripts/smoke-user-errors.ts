/**
 * `user_errors`: the real cause behind every error a person was shown, one row per problem, per
 * person, per UTC day. What holds here: a repeat finds the day's row, rows go after 30 days, a
 * person's rows leave with them and nobody else's do (rows whose account isn't known have
 * user_id '' and belong to nobody), and "Download my data" says what the person was shown without
 * saying what went wrong inside Orbit. Also `save_key`, by which the server recognises the same
 * form saved twice.
 *
 * And how rows get there: `reportError` hands an error over once the server has started, and
 * `reportRequestError` saves an uncaught one that a person was shown.
 *
 * Writes to local PGlite. Run: npx tsx scripts/smoke-user-errors.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import type { Instrumentation } from "next";
import { eq, inArray, like, or, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import { interactions, reminders, userErrors } from "../src/db/schema";
import { sleep } from "../src/lib/async";
import { collectUserExport } from "../src/lib/data-export";
import { DATABASE_OUTAGE_DIGEST, UserFacingError } from "../src/lib/errors";
import { pruneOlderThan } from "../src/lib/event-prune";
import { recordsHere } from "../src/lib/records-here";
import { reportedFailure } from "../src/lib/report-error";
import { reportRequestError } from "../src/lib/request-errors";
import { purgeUserData } from "../src/lib/user-data";
import { setErrorSaver, type ErrorToSave } from "../src/lib/user-errors/hook";
import { saveUserError } from "../src/lib/user-errors/save";
import { ensureUserSettings } from "../src/lib/user-settings";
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

/** The problem of a row that was saved, not seeded, is a hash. Its place has the prefix, or its cause. */
const wasSaved = or(like(userErrors.place, `%${PREFIX}%`), like(userErrors.cause, `%${PREFIX}%`));
const savedRows = (db: Db) => db.select().from(userErrors).where(wasSaved).orderBy(userErrors.day);
const clearRows = (db: Db) => db.delete(userErrors).where(or(like(userErrors.problem, `${PREFIX}:%`), wasSaved));

/** What `fn` printed as a warning, instead of printing it. */
async function warningsOf(fn: () => Promise<unknown>): Promise<unknown[][]> {
  const { warn } = console;
  const warnings: unknown[][] = [];
  console.warn = (...args) => void warnings.push(args);
  try {
    await fn();
  } finally {
    console.warn = warn;
  }
  return warnings;
}

function toSave(userId: string | null, code: string, over: Partial<ErrorToSave> = {}): ErrorToSave {
  return {
    err: new Error("Google Calendar 500"),
    code,
    place: `${PREFIX}.calendar`,
    userId,
    words: "Couldn’t add that to your calendar",
    fixable: false,
    ...over,
  };
}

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

async function saving(db: Db) {
  console.log("\nAn error the server reported");
  await ensureUserSettings(A);
  await ensureUserSettings(B);

  for (const code of ["code-1", "code-2", "code-3"]) await saveUserError(toSave(A, code));
  let rows = await savedRows(db);
  t.check(
    "three times in a day is one row that counts three, newest code first",
    rows.length === 1 && rows[0].count === 3 && rows[0].codes.join() === "code-3,code-2,code-1",
    JSON.stringify(rows)
  );
  t.check(
    "with what was read, what it was, and where",
    rows[0]?.userId === A && rows[0].words === "Couldn’t add that to your calendar" && rows[0].cause === "Error: Google Calendar 500" && rows[0].place === `${PREFIX}.calendar`,
    JSON.stringify(rows[0])
  );
  t.check("on today's date, not seen yet and not fixable", rows[0]?.day === new Date().toISOString().slice(0, 10) && !rows[0].seen && !rows[0].fixable);

  for (const code of ["code-4", "code-5", "code-6", "code-7"]) await saveUserError(toSave(A, code));
  rows = await savedRows(db);
  t.check("seven times keeps the last five codes", rows[0]?.count === 7 && rows[0].codes.join() === "code-7,code-6,code-5,code-4,code-3", rows[0]?.codes.join());
  await saveUserError(toSave(A, "code-5"));
  rows = await savedRows(db);
  t.check("a code that comes again moves to the front, and is there once", rows[0]?.count === 8 && rows[0].codes.join() === "code-5,code-7,code-6,code-4,code-3", rows[0]?.codes.join());

  const tomorrow = new Date(Date.now() + DAY_MS);
  await saveUserError(toSave(A, "code-8"), tomorrow);
  await saveUserError(toSave(B, "code-9"));
  await saveUserError(toSave(A, "code-10", { err: new Error("Google Calendar 403") }));
  rows = await savedRows(db);
  const counts = rows.map((r) => `${r.userId === A ? "A" : "B"} ${r.cause.slice(-3)} ${r.count}`).sort();
  t.check("the next day, another person and another refusal are each their own row", counts.join() === "A 403 1,A 500 1,A 500 8,B 500 1", counts.join());
  t.check("the next day's row has the next day's date", rows.at(-1)?.day === tomorrow.toISOString().slice(0, 10), rows.at(-1)?.day);
  await clearRows(db);

  await saveUserError(toSave(A, "code-1", { fixable: true }));
  const known = { page: "/contacts/[id]", seen: true };
  await db.update(userErrors).set(known).where(eq(userErrors.userId, A));
  await saveUserError(toSave(A, "code-2", { words: null }));
  let [row] = await savedRows(db);
  t.check(
    "a repeat keeps the page, that it was seen, that it can be fixed, and the words when it has none",
    row?.count === 2 && row.page === known.page && row.seen && row.fixable && row.words === "Couldn’t add that to your calendar",
    JSON.stringify(row)
  );
  await saveUserError(toSave(A, "code-3", { words: "Google said no to “Tea with Ada Lovelace”" }));
  [row] = await savedRows(db);
  t.check("newer words replace them, without what is in quotes", row?.words === "Google said no to “…”", row?.words ?? "");
  await clearRows(db);

  const query = "insert into \"contacts\" (\"name\") values ($1)";
  await saveUserError(toSave(A, "code-1", { err: new Error(`Failed query: ${query}\nparams: Ada Lovelace`, { cause: new Error("value too long") }) }));
  [row] = await savedRows(db);
  t.check("a failed statement is saved without its values", Boolean(row) && row.cause.includes("value too long") && !row.cause.includes("Ada"), row?.cause);
  await clearRows(db);
}

async function notSaved(db: Db) {
  console.log("\nAn error that isn't saved");
  await saveUserError(toSave(null, "code-1"));
  let rows = await savedRows(db);
  t.check("one whose account isn't known belongs to nobody", rows.length === 1 && rows[0].userId === NOBODY, JSON.stringify(rows));
  await clearRows(db);

  await purgeUserData(A, { keepSettings: false });
  const silent = await warningsOf(() => saveUserError(toSave(A, "code-1")));
  rows = await savedRows(db);
  t.check("nothing for an account that was deleted, and no warning", rows.length === 0 && silent.length === 0, JSON.stringify(rows));
  await ensureUserSettings(A);

  process.env.VERCEL_ENV = "preview";
  await saveUserError(toSave(A, "code-1"));
  delete process.env.VERCEL_ENV;
  rows = await savedRows(db);
  t.check("nothing from a preview", rows.length === 0, JSON.stringify(rows));
  const here = (env: Record<string, string>) => recordsHere(env as unknown as NodeJS.ProcessEnv);
  t.check("nothing from next dev on a shared database", !here({ NODE_ENV: "development", DATABASE_URL: "postgres://db.example" }));
  t.check(
    "production and next dev on its own database do record",
    here({ NODE_ENV: "production", VERCEL_ENV: "production", DATABASE_URL: "postgres://db.example" }) && here({ NODE_ENV: "development" })
  );

  // Postgres takes no NUL in a text.
  const warnings = await warningsOf(() => saveUserError(toSave(A, "code\0", { words: "Couldn’t save that" })));
  t.check("one the database refuses is dropped, with one plain warning", warnings.length === 1 && warnings[0].every((w) => typeof w === "string"), JSON.stringify(warnings));
}

async function handedOver(db: Db) {
  console.log("\nFrom the answer to the row");
  const { installErrorSaver } = await import("../src/lib/user-errors/install");
  const { error } = console;
  console.error = () => {};
  installErrorSaver();
  const answer = reportedFailure(new Error("Google Calendar 500"), "Couldn’t add that to your calendar", { where: `${PREFIX}.answer`, userId: A });
  setErrorSaver(null);
  console.error = error;
  let rows = await savedRows(db);
  for (let tries = 0; !rows.length && tries < 50; tries++) {
    await sleep(100);
    rows = await savedRows(db);
  }
  t.check("outside a request too, the row has the code of the answer", rows.length === 1 && rows[0].codes.join() === answer.ref, JSON.stringify(rows));
  await clearRows(db);
}

async function uncaught(db: Db) {
  console.log("\nAn error nothing caught");
  type Context = Parameters<Instrumentation.onRequestError>[2];
  const happens = (
    err: unknown,
    routePath = `/${PREFIX}/[id]`,
    routeType: Context["routeType"] = "action",
    revalidateReason?: Context["revalidateReason"]
  ) =>
    reportRequestError(
      err,
      { method: "POST", path: `/${PREFIX}/1`, headers: {} },
      { routerKind: "App Router", routePath, routeType, renderSource: undefined, revalidateReason }
    );
  const digested = (digest?: string, message = "Google Calendar 500") => Object.assign(new Error(message), digest ? { digest } : {});

  await happens(digested("1234567890"));
  t.check("nothing outside the node runtime", (await savedRows(db)).length === 0);

  process.env.NEXT_RUNTIME = "nodejs";
  await happens(digested("1234567890"));
  await happens(digested("1234567890"));
  let rows = await savedRows(db);
  t.check(
    "it is saved under its digest, as nobody's, without words, with Slack and Sentry off",
    rows.length === 1 && rows[0].codes.join() === "1234567890" && rows[0].count === 2 && rows[0].userId === NOBODY && rows[0].words === null,
    JSON.stringify(rows)
  );
  t.check("where it happened is the kind of route and its pattern", rows[0]?.place === `action:/${PREFIX}/[id]`, rows[0]?.place);
  await clearRows(db);

  const refused = Object.assign(new Error("Server error (HTTP status 402): quota"), { name: "NeonDbError", digest: "1234567890" });
  await happens(digested());
  await happens(digested(DATABASE_OUTAGE_DIGEST));
  await happens(refused);
  await happens(null);
  for (const path of ["/api/webhooks/stripe", "/api/v1/contacts/[id]", "/api/mcp", "/api/cron/tick", "/api/ops/sweep", "/api/jobs/feed/sweep", "/api/sync/run", "/api/radar/run/route"]) {
    await happens(digested("1234567890", PREFIX), path, "route");
  }
  rows = await savedRows(db);
  t.check("nothing without a digest, while the database refuses, or on a route only machines call", rows.length === 0, JSON.stringify(rows));

  await happens(digested("1234567890", PREFIX), "/api/v1x", "route");
  rows = await savedRows(db);
  t.check("a route that only starts the same is another route", rows.length === 1, JSON.stringify(rows));
  await clearRows(db);

  await happens(digested("1234567890"), `/${PREFIX}/[id]`, "render", "stale");
  await happens(digested("1234567890"), `/${PREFIX}/[id]`, "render", "on-demand");
  rows = await savedRows(db);
  t.check("nothing when a page was rebuilt in the background, which nobody watches", rows.length === 0, JSON.stringify(rows));
  await clearRows(db);

  await happens(Object.assign(new UserFacingError(`Too many ${PREFIX}`), { digest: "1234567890" }));
  rows = await savedRows(db);
  t.check("a refusal in plain words is, since uncaught it reads as a general line", rows.length === 1, JSON.stringify(rows));
  await clearRows(db);

  // The database answers nothing until it is let go, and three seconds pass at once.
  let letGo = () => {};
  const held = db.transaction(() => new Promise<void>((resolve) => (letGo = resolve)));
  const { setTimeout: realTimeout } = globalThis;
  const waits: unknown[] = [];
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    waits.push(ms);
    return realTimeout(fn, ms === 3_000 ? 10 : ms);
  }) as typeof setTimeout;
  const answered = happens(digested("1234567890")).then(() => true);
  const stuck = new Promise<boolean>((resolve) => realTimeout(() => resolve(false), 10_000));
  const onTime = await Promise.race([answered, stuck]);
  globalThis.setTimeout = realTimeout;
  t.check("a save that never finishes is waited for three seconds, no longer", onTime && waits.includes(3_000), JSON.stringify({ onTime, waits }));
  letGo();
  await held;
  for (let tries = 0; !(rows = await savedRows(db)).length && tries < 50; tries++) await sleep(100);
  t.check("and still gets there when the database answers again", rows.length === 1, JSON.stringify(rows));
  await clearRows(db);
  delete process.env.NEXT_RUNTIME;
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
  t.check("it has this person's rows and no others", rows.length === 1 && rows[0].words === "Couldn’t save a", JSON.stringify(rows));
  const row = rows[0] ?? {};
  t.check(
    "a row says what they were shown, where, how often and when",
    row.page === "/contacts/[id]" && row.count === 1 && Boolean(row.day && row.created_at && row.last_at),
    JSON.stringify(row)
  );
  const columns = Object.keys(row).sort().join();
  t.check("and nothing else: not the cause, nor what Orbit made of it", columns === "count,created_at,day,last_at,page,words", columns);
  const text = JSON.stringify(exported);
  const leaked = ["smoke-cause-", "smoke.place", "smoke-code-", PREFIX, "save b", "save nobody"].filter((s) => text.includes(s));
  t.check("nor does any other part of the file", leaked.length === 0, leaked.join());
  await clearRows(db);
}

run(async () => {
  const db = await getDb();
  try {
    await theTable(db);
    await saving(db);
    await notSaved(db);
    await handedOver(db);
    await uncaught(db);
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
