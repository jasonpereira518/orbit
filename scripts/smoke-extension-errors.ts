/**
 * What `user_errors` gets when an extension route fails for a reason of its own.
 *
 * The person's data export quotes the words, so they have to be the ones the panel really showed:
 * the server's message, the panel's own line, or, for a call the panel makes by itself and stays
 * silent about, nothing. Every route the panel calls is made to fail here, by its real handler.
 *
 * The panel never says what was read, so the server does. What it showed is then listed on the
 * Errors page as anything else a person saw.
 *
 * A failure is a temporary table without columns that hides the real one for this connection, so
 * nothing has to be put back if the run stops halfway.
 *
 * Runs against a throwaway PGlite database. Run: npx tsx scripts/smoke-extension-errors.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import { sql } from "drizzle-orm";
import * as avatars from "../src/app/api/extension/avatars/route";
import * as contactsRoute from "../src/app/api/extension/contacts/route";
import * as eventRoster from "../src/app/api/extension/event-roster/route";
import * as eventsRoute from "../src/app/api/extension/events/route";
import * as followUps from "../src/app/api/extension/follow-ups/route";
import * as interactions from "../src/app/api/extension/interactions/route";
import * as logConnections from "../src/app/api/extension/log-connections/route";
import * as me from "../src/app/api/extension/me/route";
import * as parse from "../src/app/api/extension/parse/route";
import * as resolve from "../src/app/api/extension/resolve/route";
import * as scan from "../src/app/api/extension/signals/scan/route";
import * as scanSave from "../src/app/api/extension/signals/scan/save/route";
import * as signals from "../src/app/api/extension/signals/route";
import * as starters from "../src/app/api/extension/starters/route";
import { getDb } from "../src/db";
import { DEV_SECRET_HEADER } from "../src/lib/extension/auth";
import { setErrorSaver, type ErrorToSave } from "../src/lib/user-errors/hook";
import { countRecentProblems, listProblems } from "../src/lib/user-errors/read";
import { saveErrorRead, saveUserError } from "../src/lib/user-errors/save";
import { ensureUserSettings } from "../src/lib/user-settings";
import { checker } from "./smoke/check";
import { fakeUserId, purgeUsers } from "./smoke/factories";

const t = checker();
const USER = fakeUserId("exterrors");
const SECRET = "smoke-extension-errors-secret-not-real";
const CONTACT = "1f0c9a3e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
const SERVERS = "Orbit is having a moment. Try again.";

const page = {
  schemaVersion: 1,
  site: "linkedin",
  adapterVersion: "smoke-1",
  kind: "person",
  url: "https://www.linkedin.com/in/ada-example",
  sourceUrl: "https://www.linkedin.com/in/ada-example",
  capturedAt: new Date().toISOString(),
  identity: { name: null, headline: null, title: null, company: null, location: null, school: null, email: null, handle: null, profileUrl: null, photoUrl: null },
  text: { blob: "", truncated: false, charCount: 0, fromSelection: false },
  warnings: [],
};
const photos = [{ slug: "ada-example", photoUrl: "https://media.licdn.com/dms/image/v2/smoke/profile-displayphoto-shrink_200_200/0/1.jpg" }];

type Handler = (req: Request) => Promise<Response>;
type Case = { name: string; route: Handler; body?: unknown; words: string | null };

/** Whatever was sent, and even when the request was never read. */
const ALWAYS: Case[] = [
  { name: "the first look at the account", route: me.GET, words: SERVERS },
  { name: "a guest list", route: eventRoster.POST, words: SERVERS },
  { name: "connections logged at an event", route: logConnections.POST, words: SERVERS },
  { name: "a note", route: interactions.POST, words: "Couldn't save that" },
  { name: "a follow-up", route: followUps.POST, words: "Couldn't schedule that" },
  { name: "a post saved to Radar", route: signals.POST, words: "Couldn't save that" },
  { name: "a scan of the page", route: scan.POST, words: "Couldn't scan this page. Try again." },
  { name: "the posts of a scan", route: scanSave.POST, words: "Couldn't scan this page. Try again." },
  { name: "who is on the page, which is also asked after a save", route: resolve.POST, words: null },
  { name: "the event picker, which is also asked when the page lists nobody", route: eventsRoute.GET, words: null },
  { name: "the better starters", route: starters.POST, words: null },
  { name: "the fields read from the page", route: parse.POST, words: null },
  { name: "the contact search, which the panel has no use for yet", route: contactsRoute.GET, words: null },
  { name: "a contact, before it was read which button it was", route: contactsRoute.POST, words: null },
  { name: "photos, before it was read who asked", route: avatars.POST, words: null },
];

/** Only the request says which of the panel's calls it was. */
const BY_REQUEST: Case[] = [
  { name: "a new contact", route: contactsRoute.POST, body: { mode: "create", page, fields: { fullName: "Ada Example" } }, words: SERVERS },
  { name: "what changed on the page", route: contactsRoute.POST, body: { mode: "merge", contactId: CONTACT, page, fields: { fullName: "Ada Example", title: "Engineer" } }, words: "Couldn't update" },
  { name: "a description", route: contactsRoute.POST, body: { mode: "merge", contactId: CONTACT, page, fields: { fullName: "Ada Example", aiSummary: "Met at a fair" } }, words: "Couldn't save that" },
  { name: "photos the person asked to refresh", route: avatars.POST, body: { avatars: photos, force: true }, words: SERVERS },
  { name: "photos the panel found by itself", route: avatars.POST, body: { avatars: photos }, words: null },
];

run(async () => {
  const db = await getDb();
  const env = process.env as Record<string, string | undefined>;
  Object.assign(env, { NODE_ENV: "development", EXTENSION_DEV_SECRET: SECRET, EXTENSION_DEV_USER_ID: USER, ORBIT_DEMO_DATA: "off" });
  await ensureUserSettings(USER);

  let saved: ErrorToSave[] = [];
  setErrorSaver((e) => saved.push(e));
  const { error } = console;

  const failsWith = async ({ name, route, body, words }: Case) => {
    saved = [];
    const isRead = route === me.GET || route === eventsRoute.GET || route === contactsRoute.GET;
    console.error = () => {};
    const res = await route(
      new Request("http://localhost/api/extension/smoke?q=ada", {
        method: isRead ? "GET" : "POST",
        headers: { [DEV_SECRET_HEADER]: SECRET, "content-type": "application/json" },
        body: isRead ? undefined : JSON.stringify(body ?? {}),
      })
    ).finally(() => (console.error = error));
    const got = saved.map((e) => [e.userId, e.words, e.seen ?? false]);
    const expected = words === null ? [] : [[USER, words, true]];
    t.check(
      `${name}: ${words ?? "nothing"}`,
      res.status === 500 && JSON.stringify(got) === JSON.stringify(expected),
      `${res.status} ${JSON.stringify(got)}`
    );
  };

  const without = async (table: "extension_usage" | "contacts", fn: () => Promise<void>) => {
    await db.execute(sql.raw(`create temporary table ${table} ()`));
    try {
      await fn();
    } finally {
      await db.execute(sql.raw(`drop table pg_temp.${table}`));
    }
  };

  try {
    console.log("\nFailed before the request was read");
    await without("extension_usage", async () => {
      for (const c of ALWAYS) await failsWith(c);
    });
    console.log("\nFailed while doing it");
    await without("contacts", async () => {
      for (const c of BY_REQUEST) await failsWith(c);
    });

    console.log("\nOn the Errors page");
    const counted = await countRecentProblems();
    /** How the problem with `words` is listed, for someone who didn't ask for what nobody saw. */
    const listed = async (words: string) => (await listProblems({})).find((row) => row.words === words);
    const [shown, silent] = [ALWAYS.find((c) => c.route === followUps.POST)!, ALWAYS.find((c) => c.route === resolve.POST)!];
    await without("extension_usage", async () => {
      await failsWith(silent);
      t.check("one the panel is silent about isn't there", saved.length === 0 && (await countRecentProblems()) === counted);
      await failsWith(shown);
    });
    const [failure] = saved;
    await saveUserError(failure);
    t.check("one the panel showed is listed, with its words", (await listed(shown.words!))?.times === 1, JSON.stringify(await listProblems({ unseen: true })));
    t.check("…and counts in the tab's number", (await countRecentProblems()) === counted + 1);
    await saveUserError({ ...failure, code: "smoke-extension-2", seen: undefined });
    t.check("one of the same that nobody is known to have read leaves it seen", (await listed(shown.words!))?.times === 2);
    await saveErrorRead({ code: failure.code, words: shown.words!, page: "/dashboard", userId: USER });
    t.check("a browser that reports it too counts nothing twice", (await listed(shown.words!))?.times === 2 && (await countRecentProblems()) === counted + 1);
  } finally {
    setErrorSaver(null);
    await purgeUsers(db, [USER]);
  }
  t.done("extension errors");
});
