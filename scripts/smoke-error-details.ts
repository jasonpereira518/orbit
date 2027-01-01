/**
 * `GET /api/admin/error-details`: what really happened behind an error, for an admin and nobody else.
 *
 * It is the only way a saved cause leaves the server, beside the admin's Errors page, so what matters
 * most here is the refusal. A signed-out visitor, an ordinary account and an admin who views the app
 * as a user get one and the same 404, whether the code exists or not, before anything is looked up.
 * The rest is what an admin gets: which row speaks for a code, and how the numbers are counted.
 *
 * The real route on local PGlite. Clerk's `auth()` and Next's `cookies()` are stubbed.
 * Run: npx tsx scripts/smoke-error-details.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { eq, like, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../src/db";
import { userErrors, userSettings } from "../src/db/schema";
import { capturedQueries, startQueryCount, stopQueryCount } from "../src/lib/query-counter";
import { setErrorSaver, type ErrorToSave } from "../src/lib/user-errors/hook";
import { checker } from "./smoke/check";
import { fakeUserId, purgeUsers } from "./smoke/factories";

const nodeRequire = createRequire(__filename);

/** Whose browser it is: what Clerk says of the session, and the cookies it sent. */
let signedInAs: string | null = null;
let cookieJar: Record<string, string> = {};
{
  const path = nodeRequire.resolve("@clerk/nextjs/server");
  const real = nodeRequire("@clerk/nextjs/server") as Record<string, unknown>;
  const Module = nodeRequire("node:module") as new (id: string) => object;
  (nodeRequire.cache as Record<string, unknown>)[path] = Object.assign(new Module(path), {
    filename: path,
    loaded: true,
    exports: { ...real, auth: async () => ({ userId: signedInAs }) },
  });
  (nodeRequire("next/headers") as { cookies: unknown }).cookies = async () => ({
    get: (name: string) => (name in cookieJar ? { name, value: cookieJar[name] } : undefined),
  });
}
// After the stubs, so that it is bound to them.
const route = nodeRequire("../src/app/api/admin/error-details/route") as typeof import("../src/app/api/admin/error-details/route");
const exportRoute = nodeRequire("../src/app/api/admin/export/route") as Record<string, unknown>;
const { VIEW_AS_USER_COOKIE } = nodeRequire("../src/lib/surface-visibility") as typeof import("../src/lib/surface-visibility");

const t = checker();
const ADMIN = fakeUserId("details-admin");
const A = fakeUserId("details-a");
const B = fakeUserId("details-b");
const NOBODY = "";
const PREFIX = "smoke-error-details";
const tag = randomUUID().slice(0, 8);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

type Row = typeof userErrors.$inferInsert;

/** One row, `ago` milliseconds back, its day included. */
function row(userId: string, label: string, ago: number, over: Partial<Row> = {}): Row {
  const at = new Date(Date.now() - ago);
  return {
    userId,
    day: at.toISOString().slice(0, 10),
    problem: `${PREFIX}:${label}`,
    place: "action.smoke.save",
    page: "/contacts/[id]",
    words: "Couldn’t save the contact",
    cause: "Error: Google Calendar 500",
    createdAt: at,
    lastAt: at,
    ...over,
  };
}

function ask(query: string, headers: Record<string, string> = {}): Promise<Response> {
  return route.GET(new NextRequest(`https://orbit.test/api/admin/error-details${query}`, { headers }));
}

/** Everything a caller can see of an answer. */
async function seen(res: Response): Promise<string> {
  return JSON.stringify({ status: res.status, headers: [...res.headers].sort(), body: await res.text() });
}

/** The statements about saved errors while `fn` ran. */
async function lookups(fn: () => Promise<unknown>): Promise<number> {
  startQueryCount();
  await fn();
  stopQueryCount();
  return capturedQueries().filter((statement) => statement.includes("user_errors")).length;
}

type Found = { found: true; details: Record<string, unknown> };
const detailsOf = async (code: string) => ((await (await ask(`?code=${code}`)).json()) as Partial<Found>).details;

async function refused() {
  console.log("\nWho gets nothing");
  const code = `known-${tag}`;
  const db = await getDb();
  await db.insert(userErrors).values([row(A, "refused", HOUR, { codes: [code] }), row(ADMIN, "refused", HOUR, { codes: [code] })]);

  const asUser = { [VIEW_AS_USER_COOKIE]: "1" };
  const claims = { "x-admin": "1", "x-user-id": ADMIN, authorization: `Bearer ${ADMIN}`, cookie: "admin=1; canOpenAdmin=true" };
  const visitors: Array<[string, string | null, Record<string, string>, Record<string, string>?]> = [
    ["a signed-out visitor", null, {}],
    ["an ordinary account", A, {}],
    ["an ordinary account whose browser says it is an admin", A, { admin: "1" }, claims],
    ["an ordinary account with the cookie of an admin who views it as a user", A, asUser],
    ["an admin who views the app as a user", ADMIN, asUser],
  ];
  const queries = [`?code=${code}`, `?code=nothing-${tag}`, "", "?code=%00%27", `?code=${code}&admin=1&view=admin`];

  const answers = new Set<string>();
  for (const [who, userId, cookies, headers] of visitors) {
    signedInAs = userId;
    cookieJar = cookies;
    const theirs = new Set<string>();
    const looked = await lookups(async () => {
      for (const query of queries) theirs.add(await seen(await ask(query, headers)));
    });
    theirs.forEach((answer) => answers.add(answer));
    t.check(`${who} gets one answer, whatever the code`, theirs.size === 1, [...theirs].join(" | "));
    t.check("…and nothing was looked up", looked === 0, String(looked));
  }
  t.check("all of them get the same one, header by header", answers.size === 1, [...answers].join(" | "));
  const [answer] = [...answers].map((text) => JSON.parse(text) as { status: number; headers: [string, string][]; body: string });
  t.check("it is a 404 that says nothing", answer.status === 404 && answer.body === "Not found", JSON.stringify(answer));
  const headers = new Map(answer.headers);
  t.check("…and that nobody keeps", headers.get("cache-control") === "private, no-store", JSON.stringify(answer.headers));
  t.check("…with no other header but the kind of text it is", [...headers.keys()].join() === "cache-control,content-type", [...headers.keys()].join());

  signedInAs = ADMIN;
  cookieJar = {};
  const looked = await lookups(async () => {
    const res = await ask(`?code=${code}`);
    t.check("the admin, asking the same, gets it", res.status === 200 && ((await res.json()) as Found).found === true, String(res.status));
  });
  t.check("…from the saved errors, so a lookup would have been noticed", looked > 0, String(looked));
}

async function counted() {
  console.log("\nWhat an admin reads");
  const db = await getDb();
  const code = `counted-${tag}`;
  const first = row(B, "counted", 29 * DAY);
  const last = row(A, "counted", HOUR, {
    codes: [`later-${tag}`, code],
    count: 3,
    page: "/reminders",
    words: "Couldn’t add that to your calendar",
    fixable: true,
    createdAt: new Date(Date.now() - 2 * HOUR),
  });
  await db.insert(userErrors).values([
    last,
    row(A, "counted", 2 * DAY, { count: 4 }),
    row(ADMIN, "counted", 3 * DAY, { count: 2, cause: "Error: the admin's own" }),
    row(NOBODY, "counted", 4 * DAY, { count: 5 }),
    first,
    row(B, "counted", 31 * DAY, { count: 100 }),
    row(B, "another", HOUR, { count: 50 }),
  ]);

  const res = await ask(`?code=${code}`);
  const body = (await res.json()) as Found;
  const { details } = body;
  t.check("it answers 200, and nobody keeps it", res.status === 200 && res.headers.get("cache-control") === "private, no-store");
  t.check(
    "what happened, where, and what was read are those of the row with the code",
    details.cause === "Error: Google Calendar 500" && details.place === "action.smoke.save" && details.page === "/reminders" && details.words === last.words && details.fixable === true,
    JSON.stringify(details)
  );
  t.check("times adds up every row of the problem in 30 days, and no other problem", details.times === 15, String(details.times));
  t.check("people counts each account once, and those not known as none", details.people === 3, String(details.people));
  t.check("yours is the admin's own part", details.yours === 2, String(details.yours));
  t.check(
    "the first and the last time are of all of them",
    details.firstAt === (first.createdAt as Date).toISOString() && details.lastAt === (last.lastAt as Date).toISOString(),
    `${details.firstAt} – ${details.lastAt}`
  );
  t.check(
    "that is all it holds",
    Object.keys(body).sort().join() === "details,found" && Object.keys(details).sort().join() === "cause,firstAt,fixable,lastAt,page,people,place,times,words,yours",
    Object.keys(details).sort().join()
  );
  const text = JSON.stringify(body);
  t.check("no account, address or name", [ADMIN, A, B, "example.com", "Lovelace", PREFIX].every((s) => !text.includes(s)), text);

  await db.insert(userErrors).values(row(NOBODY, "nobodys", HOUR, { codes: [`nobodys-${tag}`], page: null, words: null }));
  const nobodys = await detailsOf(`nobodys-${tag}`);
  t.check("one nobody is known for: no people, not the admin's, no page or words", nobodys?.times === 1 && nobodys.people === 0 && nobodys.yours === 0 && nobodys.page === null && nobodys.words === null, JSON.stringify(nobodys));

  await db.insert(userErrors).values(row(ADMIN, "unknown page", HOUR, { codes: [`unknown-${tag}`], page: "/unknown" }));
  const unknown = await detailsOf(`unknown-${tag}`);
  t.check("a page Orbit has no pattern for is left out", unknown?.times === 1 && unknown.page === null, JSON.stringify(unknown));
}

async function whichRow() {
  console.log("\nWhen several rows have the code");
  const db = await getDb();
  const code = `shared-${tag}`;
  await db.insert(userErrors).values([
    row(A, "shared", 3 * HOUR, { codes: [code], cause: "Error: the older one" }),
    row(B, "shared-elsewhere", 2 * HOUR, { codes: [code], cause: "Error: the newer one", count: 7 }),
  ]);
  let details = await detailsOf(code);
  t.check("the newest speaks for it, and the numbers are its problem's", details?.cause === "Error: the newer one" && details.times === 7, JSON.stringify(details));
  await db.insert(userErrors).values(row(ADMIN, "shared", 5 * HOUR, { codes: [code], cause: "Error: the admin's" }));
  details = await detailsOf(code);
  t.check("the admin's own comes before it", details?.cause === "Error: the admin's" && details.times === 2 && details.yours === 1, JSON.stringify(details));

  // A read moves an uncaught error to its reader, whose new row copies the time of nobody's.
  const read = `read-${tag}`;
  const at = new Date(Date.now() - HOUR);
  const [nobodys, theirs] = [row(NOBODY, "tie", HOUR, { page: null, words: null }), row(A, "tie", HOUR)].map((r) => ({ ...r, codes: [read], createdAt: at, lastAt: at }));
  for (const [order, rows] of [["first", [nobodys, theirs]], ["last", [theirs, nobodys]]] as const) {
    await db.delete(userErrors).where(eq(userErrors.problem, `${PREFIX}:tie`));
    for (const one of rows) await db.insert(userErrors).values(one);
    details = await detailsOf(read);
    t.check(`of two at the same time the one with an account speaks for it, with nobody's saved ${order}`, details?.page === theirs.page && details?.words === theirs.words, JSON.stringify(details));
  }
}

async function notThere() {
  console.log("\nA code that isn’t there");
  const db = await getDb();
  await db.insert(userErrors).values(row(ADMIN, "old", 31 * DAY, { codes: [`old-${tag}`] }));
  const none = async (query: string) => {
    const res = await ask(query);
    return res.status === 200 && res.headers.get("cache-control") === "private, no-store" && (await res.text()) === '{"found":false}';
  };
  t.check("an admin is told so", await none(`?code=nothing-${tag}`));
  t.check("so is one from more than 30 days ago", await none(`?code=old-${tag}`));
  const longest = "x".repeat(64);
  t.check("one of 64 characters is looked up", (await lookups(async () => t.check("…and isn’t there", await none(`?code=${longest}`)))) > 0);
  const malformed = ["", "?code=", `?code=${longest}x`, "?code=%00", "?code=%25", `?code=${encodeURIComponent("' OR 1=1 --")}`, `?code=${encodeURIComponent(`known-${tag}\n`)}`];
  const looked = await lookups(async () => {
    for (const query of malformed) t.check(`nothing that is no code: ${JSON.stringify(query.slice(0, 40))}`, await none(query));
  });
  t.check("…and none of those is looked up", looked === 0, String(looked));
}

async function broken() {
  console.log("\nWhen the lookup itself breaks");
  const db = await getDb();
  const saved: ErrorToSave[] = [];
  const logged: unknown[][] = [];
  const { error } = console;
  setErrorSaver((e) => saved.push(e));
  console.error = (...args) => void logged.push(args);
  await db.execute(sql`ALTER TABLE user_errors RENAME COLUMN codes TO codes_away`);
  let res: Response;
  try {
    res = await ask(`?code=known-${tag}`);
  } finally {
    await db.execute(sql`ALTER TABLE user_errors RENAME COLUMN codes_away TO codes`);
    console.error = error;
    setErrorSaver(null);
  }
  const text = await res.text();
  t.check("the admin reads Orbit's words and nothing else", res.status === 500 && text === '{"error":"Couldn’t load the details"}', `${res.status} ${text}`);
  t.check("…which nobody keeps", res.headers.get("cache-control") === "private, no-store");
  t.check("it is in the log", logged.length === 1 && String(logged[0][0]).startsWith("[orbit:route.admin.error-details]"), JSON.stringify(logged));
  t.check("and it isn’t saved as an error a person was shown", saved.length === 0, JSON.stringify(saved));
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
    { userId: ADMIN, email: "admin@example.com" },
    { userId: A, email: "ada@example.com", firstName: "Ada", lastName: "Lovelace" },
    { userId: B, email: "b@example.com" },
  ]);
  try {
    const config = (module: Record<string, unknown>) => JSON.stringify([module.runtime, module.dynamic, module.maxDuration, module.preferredRegion]);
    t.check("it declares what the export declares, so it needs no function of its own", config(route) === config(exportRoute), config(route));
    await refused();
    await counted();
    await whichRow();
    await notThere();
    await broken();
  } finally {
    await db.delete(userErrors).where(like(userErrors.problem, `${PREFIX}:%`));
    await purgeUsers(db, [ADMIN, A, B]);
  }
  t.done("error details");
});
