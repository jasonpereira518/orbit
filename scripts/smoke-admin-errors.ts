/**
 * `/admin/health/errors`: what went wrong for people, one row per problem.
 *
 * First `listProblems` and `countRecentProblems` on local PGlite: which problems are listed, what a
 * search finds, whose names and which numbers a row has, and what the tab counts. Then the page
 * itself, rendered with the frame it shares with the other Ops tabs: who may open it, what a row
 * says, a code that nothing has, an empty table and a read that breaks. Clerk's `auth()` is stubbed.
 *
 * Run: npx tsx scripts/smoke-admin-errors.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { like, sql } from "drizzle-orm";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { createElement } from "react";
import { prerender } from "react-dom/static";
import { OPS_TABS } from "../src/components/admin/admin-tabs";
import { getDb } from "../src/db";
import { feedback, userErrors, userSettings } from "../src/db/schema";
import { UNKNOWN_ROUTE } from "../src/lib/analytics-routes";
import { capturedQueries, startQueryCount, stopQueryCount } from "../src/lib/query-counter";
import { setErrorSaver, type ErrorToSave } from "../src/lib/user-errors/hook";
import type { ProblemRow } from "../src/lib/user-errors/read";
import { checker } from "./smoke/check";
import { fakeUserId, purgeUsers } from "./smoke/factories";

const nodeRequire = createRequire(__filename);

/** Whose browser it is, as Clerk says. */
let signedInAs: string | null = null;
{
  const path = nodeRequire.resolve("@clerk/nextjs/server");
  const real = nodeRequire("@clerk/nextjs/server") as Record<string, unknown>;
  const Module = nodeRequire("node:module") as new (id: string) => object;
  (nodeRequire.cache as Record<string, unknown>)[path] = Object.assign(new Module(path), {
    filename: path,
    loaded: true,
    exports: { ...real, auth: async () => ({ userId: signedInAs }) },
  });
}
// After the stub, so that they are bound to it: what reads the errors brings the sign-in along.
const { countRecentProblems, errorDetails, listProblems } = nodeRequire("../src/lib/user-errors/read") as typeof import("../src/lib/user-errors/read");
const { default: AdminOpsErrorsPage } = nodeRequire("../src/app/(clerk)/(admin)/admin/health/errors/page") as typeof import("../src/app/(clerk)/(admin)/admin/health/errors/page");

const t = checker();
const ADMIN = fakeUserId("errors-admin");
const ADA = fakeUserId("errors-ada");
const GRACE = fakeUserId("errors-grace");
const NAMELESS = fakeUserId("errors-nameless");
const NOBODY = "";
const PREFIX = "smoke-admin-errors";
const tag = randomUUID().slice(0, 8);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

type Row = typeof userErrors.$inferInsert;
type Db = Awaited<ReturnType<typeof getDb>>;

const problem = (label: string) => `${PREFIX}:${label}`;
/** Of the problems made here: other smokes leave rows in the same database. */
const labels = (rows: ProblemRow[]) => rows.filter((r) => r.problem.startsWith(`${PREFIX}:`)).map((r) => r.problem.slice(PREFIX.length + 1));

/** One person's day with one problem, `ago` milliseconds back. Seen, unless told otherwise. */
function row(userId: string, label: string, ago: number, over: Partial<Row> = {}): Row {
  const at = new Date(Date.now() - ago);
  return {
    userId,
    day: at.toISOString().slice(0, 10),
    problem: problem(label),
    place: `action.smoke.${label}`,
    page: "/contacts/[id]",
    words: `Couldn’t save ${label}`,
    cause: `Error: ${label} ${tag}`,
    seen: true,
    createdAt: at,
    lastAt: at,
    ...over,
  };
}

const add = async (...rows: Row[]) => void (await (await getDb()).insert(userErrors).values(rows));
const clear = (db: Db) => db.delete(userErrors).where(like(userErrors.problem, `${PREFIX}:%`));
const one = async (label: string, opts: Parameters<typeof listProblems>[0] = {}) =>
  (await listProblems(opts)).find((r) => r.problem === problem(label));

async function whoHadIt() {
  console.log("\nOne row per problem");
  await add(
    row(ADA, "calendar", 3 * HOUR, { count: 4 }),
    row(ADA, "calendar", 2 * DAY, { count: 2 }),
    row(GRACE, "calendar", 5 * HOUR),
    row(NAMELESS, "calendar", HOUR),
    row(ADA, "photo", 2 * HOUR)
  );
  const listed = labels(await listProblems({}));
  t.check("three people with one problem are one row", listed.filter((l) => l === "calendar").length === 1, listed.join());
  t.check("the newest problem comes first", listed.join() === "calendar,photo", listed.join());
  t.check("two problems on one page are two rows", (await one("photo"))?.page === (await one("calendar"))?.page && listed.length === 2);

  const calendar = (await one("calendar"))!;
  t.check(
    "its people are named: name, else email, else id, the most recent first",
    calendar.people.map((p) => p.name).join() === `${NAMELESS},Ada Lovelace,grace@example.com`,
    calendar.people.map((p) => p.name).join()
  );
  const ada = calendar.people.find((p) => p.userId === ADA)!;
  t.check("someone's days are added up, with the last time", ada.times === 6 && Date.now() - ada.lastAt.getTime() < 4 * HOUR, JSON.stringify(ada));
  t.check("so are the problem's", calendar.times === 8 && Date.now() - calendar.lastAt.getTime() < 2 * HOUR, `${calendar.times}`);
}

async function whatIsFound() {
  console.log("\nSearch");
  await add(
    row(GRACE, "needle", HOUR, { page: "/reminders", words: "Couldn’t snooze the reminder", cause: "Error: Outlook Calendar 503", place: "action.haystack.straw" }),
    row(GRACE, "percent", HOUR, { cause: "Error: 100% of a_b\\c" }),
    row(GRACE, "no percent", HOUR, { cause: "Error: 1000 of aXb" })
  );
  const finds = async (search: string) => labels(await listProblems({ search })).sort().join();
  const cases: Array<[by: string, search: string, expected: string]> = [
    ["the words", "snooze the", "needle"],
    ["the words, typed with a straight apostrophe", "couldn't snooze", "needle"],
    ["the page", "/reminders", "needle"],
    ["the cause", "outlook calendar 503", "needle"],
    ["the place", "HAYSTACK", "needle"],
    ["a first and a last name", "ada love", "calendar,photo"],
    ["an email", "grace@example", "calendar,needle,no percent,percent"],
    ["the id that stands in for a name", NAMELESS, "calendar"],
    ["spaces around it are left out", "  snooze the ", "needle"],
    ["% is a plain character", "100%", "percent"],
    ["_ is a plain character", "a_b", "percent"],
    ["a backslash is a plain character", "b\\c", "percent"],
    ["something nothing has", `nothing-${tag}`, ""],
  ];
  for (const [by, search, expected] of cases) {
    const found = await finds(search);
    t.check(by, found === expected, found);
  }
  const { people, times } = (await one("calendar", { search: "ada love" }))!;
  t.check("a problem found by one person's name still has everyone's numbers", people.length === 3 && times === 8, `${people.length}, ${times}`);
}

async function whoSawIt() {
  console.log("\nSeen or not");
  const code = `unseen-${tag}`;
  await add(
    row(ADA, "unseen", HOUR, { seen: false, page: null, codes: [code] }),
    // The one somebody saw is older, and without words the newest seen one says nothing.
    row(ADA, "partly", HOUR, { seen: false, words: "Never shown", page: null, count: 5 }),
    row(GRACE, "partly", 2 * HOUR, { words: null, page: "/dashboard" }),
    row(NAMELESS, "partly", 3 * HOUR, { words: "Couldn’t open that", page: "/unknown" }),
    row(NOBODY, "partly", 4 * HOUR, { seen: false, words: null, page: null, count: 2 }),
    row(ADA, "partly", 31 * DAY, { count: 100 }),
    row(ADA, "gone", 31 * DAY)
  );
  t.check("one nobody saw is left out", (await one("unseen")) === undefined);
  t.check("…until asked for", (await one("unseen", { unseen: true })) !== undefined);
  t.check("then the ones somebody saw are there too", (await one("partly", { unseen: true })) !== undefined);
  t.check("its words are nobody's to have read", (await one("unseen", { unseen: true }))?.words === null);
  const found = await listProblems({ code });
  t.check("a code finds one nobody saw, and only that", found.length === 1 && found[0].problem === problem("unseen"), labels(found).join());
  t.check("a code nothing has finds nothing", (await listProblems({ code: `nothing-${tag}` })).length === 0);

  const partly = (await one("partly"))!;
  t.check("the words are the newest that somebody saw", partly.words === "Couldn’t open that", String(partly.words));
  t.check("…with their page, left out when Orbit has no pattern for it", partly.page === null, String(partly.page));
  t.check("it counts the ones nobody saw and the ones without an account, for 30 days", partly.times === 9, String(partly.times));
  t.check("nobody isn't one of its people", partly.people.length === 3 && partly.people.every((p) => p.userId), JSON.stringify(partly.people));
  t.check("one of more than 30 days ago is gone", (await one("gone", { unseen: true })) === undefined);

  await add(row(ADA, "details", HOUR, { count: 3, codes: [`details-${tag}`] }), row(NOBODY, "details", DAY, { seen: false, count: 2 }), row(GRACE, "details", 29 * DAY));
  const [mine, theirs] = [(await one("details"))!, (await errorDetails(`details-${tag}`, ADA))!];
  t.check(
    "it has the numbers Details has",
    mine.times === theirs.times && mine.people.length === theirs.people && mine.lastAt.toISOString() === theirs.lastAt,
    `${mine.times} and ${theirs.times}`
  );
}

async function whatIsCounted() {
  console.log("\nThe number on the tab");
  const before = await countRecentProblems();
  const after = async () => (await countRecentProblems()) - before;
  await add(row(ADA, "fixable", HOUR, { fixable: true }));
  t.check("one they can fix is listed, marked", (await one("fixable"))?.fixable === true);
  t.check("…and not counted", (await after()) === 0, String(await after()));
  await add(row(ADA, "yesterday", 25 * HOUR));
  t.check("one from 25 hours ago is listed", (await one("yesterday"))?.fixable === false);
  t.check("…and not counted", (await after()) === 0, String(await after()));
  await add(row(ADA, "quiet", HOUR, { seen: false }));
  t.check("one nobody saw isn't counted", (await after()) === 0, String(await after()));
  await add(row(ADA, "counted", HOUR, { count: 40 }), row(GRACE, "counted", 2 * HOUR), row(ADA, "counted too", 23 * HOUR));
  t.check("problems are counted, not people or times", (await after()) === 2, String(await after()));
  await add(row(GRACE, "fixable", HOUR));
  t.check("one that only some can fix counts", (await after()) === 3, String(await after()));
  t.check("…and isn't marked", (await one("fixable"))?.fixable === false);

  startQueryCount();
  await countRecentProblems();
  stopQueryCount();
  t.check("it is one statement", capturedQueries().length === 1, String(capturedQueries().length));
}

async function whatWasTold(db: Db) {
  console.log("\nCodes, and what was told to Jason");
  const code = (label: string) => `${label}-${tag}`;
  await add(
    row(ADA, "told", HOUR, { codes: [code("a1"), code("a2"), code("a3")] }),
    row(GRACE, "told", 2 * HOUR, { codes: [code("a1"), code("b1"), code("b2"), code("b3")] })
  );
  const told = (errorRef: string | null, subject: string, over: Partial<typeof feedback.$inferInsert> = {}) => ({
    userId: GRACE,
    kind: "freeform" as const,
    subject,
    text: `Pressed Tell Jason on this error: “${subject}”`,
    context: { errorRef },
    ...over,
  });
  await db.insert(feedback).values([
    told(code("b3"), "With a code"),
    told(code("other"), "With another code"),
    told(null, "Without a code"),
    told(code("a1"), "Long ago", { createdAt: new Date(Date.now() - 31 * DAY) }),
  ]);
  const { codes, told: messages } = (await one("told"))!;
  t.check("the last codes are there once each, the newest first, five at most", codes.join() === ["a1", "a2", "a3", "b1", "b2"].map(code).join(), codes.join());
  t.check("a Tell Jason message with a matching code comes with its row", messages.length === 1 && messages[0].subject === "With a code", JSON.stringify(messages));
  t.check("…with its id and when it came", /^[\da-f-]{36}$/.test(messages[0]?.feedbackId) && messages[0].at instanceof Date);
  t.check("another row has none", (await one("calendar"))?.told.length === 0);

  // An uncaught error has the same code on every page.
  const both = code("both");
  const from = (route: string | null) => told(both, `from ${route}`, { context: { errorRef: both, route } });
  await add(
    row(ADA, "shared a", HOUR, { codes: [both], page: "/contacts/[id]" }),
    row(ADA, "shared b", HOUR, { codes: [both], page: "/reminders" }),
    row(GRACE, "shared c", HOUR, { codes: [both], page: "/reminders" }),
    row(GRACE, "shared d", HOUR, { codes: [both], page: UNKNOWN_ROUTE })
  );
  await db.insert(feedback).values(["/contacts/123?tab=notes", "/reminders", "/graph", "/no/such/page", null].map(from));
  const under = async (label: string) => (await one(label))!.told.map((m) => m.subject!.slice(5)).sort().join();
  const anywhere = ["/graph", "/no/such/page", "null"];
  t.check("a message is with the problem of the page it was sent from", (await under("shared a")) === [...anywhere, "/contacts/123?tab=notes"].sort().join(), await under("shared a"));
  t.check("…with each of them, if there are two on that page", (await under("shared b")) === [...anywhere, "/reminders"].sort().join() && (await under("shared c")) === (await under("shared b")), await under("shared b"));
  t.check("…and with all that have the code, if none is on that page", (await under("shared d")) === anywhere.join(), await under("shared d"));
}

async function howMany() {
  console.log("\nMany problems");
  await add(...Array.from({ length: 105 }, (_, i) => row(ADA, `many ${i}`, 10 * DAY + i * HOUR)), row(ADA, "oldest", 28 * DAY));
  const all = await listProblems({});
  t.check("100 at most", all.length === 100, String(all.length));
  t.check("…the newest", all.every((r, i) => i === 0 || r.lastAt <= all[i - 1].lastAt) && !labels(all).includes("oldest"));
  t.check("a search goes through all of them", labels(await listProblems({ search: "save oldest" })).join() === "oldest");
}

/** The page by itself, without the layout around it. */
async function whoMayOpenIt() {
  console.log("\nWho may open the page");
  for (const [who, userId] of [["a signed-out visitor", null], ["an ordinary account", ADA]] as const) {
    signedInAs = userId;
    for (const query of [{}, { code: `a1-${tag}` }] as Record<string, string>[]) {
      startQueryCount();
      const refusal = await AdminOpsErrorsPage({ searchParams: Promise.resolve(query) }).then(() => null, (err: { digest?: string }) => err);
      // A lookup that was begun and not waited for counts too.
      await new Promise((resolve) => setTimeout(resolve, 50));
      stopQueryCount();
      const what = query.code ? "with a code" : "the list";
      t.check(`${who}, ${what}: a 404`, refusal?.digest === "NEXT_HTTP_ERROR_FALLBACK;404", String(refusal));
      t.check("…before anything is looked up", !capturedQueries().some((q) => q.includes("user_errors")));
    }
  }
  signedInAs = ADMIN;
}

/** The page as the browser gets it, with the frame around it. */
async function html(query: Record<string, string | string[]> = {}): Promise<string> {
  const page = createElement(AdminOpsErrorsPage, { searchParams: Promise.resolve(query) });
  const { prelude } = await prerender(
    createElement(
      AppRouterContext.Provider,
      { value: { refresh() {}, push() {}, prefetch() {} } as unknown as AppRouterInstance },
      createElement(PathnameContext.Provider, { value: "/admin/health/errors" }, page)
    )
  );
  return new Response(prelude).text();
}
/** What it says, without the markup. */
const text = (markup: string) =>
  markup
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
const rowsOf = (markup: string) => markup.match(/<details[\s\S]*?<\/details>/g) ?? [];
const rowWith = (markup: string, words: string) => rowsOf(markup).find((r) => text(r).includes(words)) ?? "";

/** So many people with one problem, each a minute before the last. */
const crowd = (label: string, size: number) =>
  Array.from({ length: size }, (_, i) => row(`${PREFIX}-${tag}-${i + 1}.`, label, HOUR + i * 60_000));

async function thePage() {
  console.log("\nThe page");
  const evil = `<img src=x onerror=alert(1)> ${tag}`;
  const lone = `lone-${tag}`;
  await add(
    row(ADA, "evil", HOUR, { cause: `Error: ${evil}`, words: `Couldn’t save <b>${tag}</b>` }),
    row(GRACE, "theirs to fix", HOUR, { fixable: true, codes: [`fix-${tag}`] }),
    ...crowd("crowd", 53),
    ...crowd("fifty", 50),
    row(GRACE, "lone", HOUR, { codes: [lone], count: 2 }),
    row(NOBODY, "lone", 2 * HOUR, { seen: false, words: null, page: null, count: 3 }),
    row(NOBODY, "nobodys", HOUR, { words: "Couldn’t open the page" })
  );
  const all = await html();
  const calendar = text(rowWith(all, "Couldn’t save calendar"));
  t.check('a row says one name "and 2 others"', calendar.includes(`${NAMELESS} and 2 others`), calendar);
  t.check("…what they read, what happened, and where", ["Couldn’t save calendar", `Error: calendar ${tag}`, "action.smoke.calendar on /contacts/[id]", "8 times"].every((s) => calendar.includes(s)), calendar);
  t.check("…and each person with their times", /Ada Lovelace 6 times/.test(calendar) && /grace@example\.com once/.test(calendar), calendar);
  t.check("every row is closed", !/<details[^>]* open/.test(all));
  t.check("one they can fix says so", text(rowWith(all, "Couldn’t save theirs to fix")).includes("They can fix this"));
  t.check("…and no other", !calendar.includes("They can fix this"));
  const theirs = text(rowWith(all, "Couldn’t save theirs to fix"));
  t.check("…and its codes are in no other place, so none is named", theirs.includes("Last codes ") && !theirs.includes("Sentry"), theirs);
  const loneRow = text(rowWith(all, "Couldn’t save lone"));
  t.check("times without an account may be somebody else's", loneRow.includes("grace@example.com and maybe others") && loneRow.includes("3 times without a known account"), loneRow);
  t.check("…and its codes are for Sentry", loneRow.includes("Last codes, for Sentry"), loneRow);
  const many = rowWith(all, "Couldn’t save crowd");
  const listed = (markup: string) => (markup.match(/href="\/admin\/users\//g) ?? []).length;
  t.check("of many people 50 are listed, the newest", listed(many) === 50 && many.includes(`${tag}-50.`) && !many.includes(`${tag}-51.`), String(listed(many)));
  t.check("…and it says how many more there are", text(many).includes("and 3 more") && text(many).includes("and 52 others"), text(many).slice(0, 200));
  t.check("…who aren't taken for unknown ones", !text(many).includes("without a known account"));
  const fifty = rowWith(all, "Couldn’t save fifty");
  t.check("50 are all of them", listed(fifty) === 50 && !text(fifty).includes("more"), String(listed(fifty)));
  t.check("nobody known is said as in Details", text(rowWith(all, "Couldn’t open the page")).includes("Not known who"));
  const told = rowWith(all, "Couldn’t save told");
  t.check("a message to Jason is linked from its row", /href="\/admin\/feedback\/[\da-f-]{36}"/.test(told) && text(told).includes("With a code"), text(told));
  t.check("what an error says is text", text(all).includes(evil) && !all.includes("<img src=x") && !all.includes(`<b>${tag}`));
  t.check("a full list says that it is cut", text(all).includes("The newest 100 are listed"));
  t.check("it says where errors go when the database is down", text(all).includes("When the database is down, nothing can be saved here. Those errors are in Sentry."));

  t.check("its tab is between Systems and AI & data", OPS_TABS.map((tab) => tab.label).join().includes("Systems,Errors,AI & data"));
  const n = await countRecentProblems();
  t.check("the tab and the banner have the same number", text(all).includes(`${n} errors people saw`) && new RegExp(`>Errors<span[^>]*>${n}</span>`).test(all), String(n));
  t.check("nothing on it changes anything", !/method="post"/i.test(all) && (all.match(/<form/g) ?? []).length === 1);

  const searched = await html({ q: "save photo" });
  t.check("a search lists what it finds, and stays in the box", rowsOf(searched).length === 1 && searched.includes('value="save photo"'), String(rowsOf(searched).length));
  t.check("…and isn't cut", !text(searched).includes("The newest 100"));
  const none = text(await html({ q: `nothing-${tag}` }));
  t.check("one that finds nothing says so", none.includes(`Nothing matches “nothing-${tag}”`), none.slice(-300));
  t.check("a search given twice doesn't break it", rowsOf(await html({ q: ["a", "b"] })).length === 100);
  const unseen = await html({ q: "save unseen" });
  t.check("the switch is off, and leaves out what nobody saw", unseen.includes('aria-checked="false"') && rowsOf(unseen).length === 0);
  const withUnseen = await html({ q: "save unseen", unseen: "1" });
  t.check("on, it has them", withUnseen.includes('aria-checked="true"') && rowsOf(withUnseen).length === 1);
  t.check("…without words nobody read", text(rowsOf(withUnseen).join()).includes("No words were shown"), text(rowsOf(withUnseen).join()));

  console.log("\nBy a code");
  const byCode = await html({ code: lone });
  t.check("its row is the only one, and open", rowsOf(byCode).length === 1 && /<details[^>]* open/.test(byCode));
  t.check("the code is in the row, and nowhere else", text(byCode).split(lone).length === 2 && text(rowsOf(byCode).join()).includes(lone));
  t.check("there is a way back to all of them", /<a[^>]*href="\/admin\/health\/errors"[^>]*>Show all errors/.test(byCode));
  for (const [what, code] of [["one that isn't there", `nothing-${tag}`], ["one that is no code", `no code ${tag}`]] as const) {
    startQueryCount();
    const page = await html({ code });
    stopQueryCount();
    const asked = capturedQueries().some((q) => q.includes("codes"));
    t.check(`${what}: one line says that nothing has it`, text(page).includes("Nothing in the last 30 days has this code") && rowsOf(page).length === 0);
    t.check("…with a way back, and the code isn't printed", /href="\/admin\/health\/errors"[^>]*>Show all errors/.test(page) && !page.includes(code));
    t.check(asked ? "…after a look" : "…without a look", asked === (what === "one that isn't there"));
  }
}

/** `fn` with nothing saved: what other smokes left is put aside, not deleted. */
async function onAnEmptyTable(db: Db, fn: () => Promise<void>) {
  await db.execute(sql`ALTER TABLE user_errors RENAME TO user_errors_away`);
  try {
    await db.execute(sql`CREATE TABLE user_errors (LIKE user_errors_away INCLUDING ALL)`);
    await fn();
  } finally {
    await db.execute(sql`DROP TABLE IF EXISTS user_errors`);
    await db.execute(sql`ALTER TABLE user_errors_away RENAME TO user_errors`);
  }
}

async function nothingToShow(db: Db) {
  console.log("\nNothing saved");
  await onAnEmptyTable(db, async () => {
    const empty = text(await html());
    t.check("the page says so", empty.includes("Nobody has seen an error in the last 30 days."), empty.slice(-300));
    t.check("…and the banner has nothing about errors", !empty.includes("people saw"));
    await add(row(ADA, "only", HOUR));
    t.check("one is one", text(await html()).includes("1 error people saw"));
  });
}

async function broken(db: Db) {
  console.log("\nWhen the errors can't be read");
  const saved: ErrorToSave[] = [];
  const logged: unknown[][] = [];
  const { error } = console;
  let page: string;
  setErrorSaver((e) => saved.push(e));
  await db.execute(sql`ALTER TABLE user_errors RENAME COLUMN seen TO seen_away`);
  console.error = (...args) => void logged.push(args);
  try {
    page = await html();
  } finally {
    console.error = error;
    await db.execute(sql`ALTER TABLE user_errors RENAME COLUMN seen_away TO seen`);
    setErrorSaver(null);
  }
  t.check("the page says so", text(page).includes("Couldn’t load the errors"), text(page).slice(-300));
  t.check("…in its frame, with every tab", ["Accounts", "Systems", "Errors", "AI & data", "Refresh"].every((tab) => text(page).includes(tab)));
  t.check("…without a number", !text(page).includes("people saw") && !/>Errors<span/.test(page));
  t.check("…and not that nobody saw one", !text(page).includes("Nobody has seen"));
  t.check("it is in the log", logged.some((line) => String(line[0]).startsWith("[orbit:admin.errors]")), JSON.stringify(logged).slice(0, 200));
  t.check("and isn't saved as one a person was shown", saved.length === 0, JSON.stringify(saved));
}

run(async () => {
  const env = process.env as Record<string, string | undefined>;
  // Admins are the ones on the list, as in production. `next dev` would let everyone in.
  env.NODE_ENV = "test";
  env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_fake";
  env.ADMIN_USER_IDS = ADMIN;
  delete env.SITE_STEALTH;

  const db = await getDb();
  await db.insert(userSettings).values([
    { userId: ADA, email: "ada@example.com", firstName: "Ada", lastName: "Lovelace" },
    { userId: GRACE, email: "grace@example.com" },
    { userId: NAMELESS },
  ]);
  try {
    await whoHadIt();
    await whatIsFound();
    await whoSawIt();
    await whatIsCounted();
    await whatWasTold(db);
    await howMany();
    await whoMayOpenIt();
    await thePage();
    await nothingToShow(db);
    await broken(db);
  } finally {
    await clear(db);
    await purgeUsers(db, [ADMIN, ADA, GRACE, NAMELESS]);
  }
  t.done("admin errors");
});
