/**
 * A Server Action is a public POST endpoint: its TypeScript parameter types are a promise the
 * browser is trusted to keep, and nothing enforces them. The events, settings and Radar actions
 * now run every object argument through `parseInput(schema, …)` (`@/lib/action`). This pins it:
 * a malformed call — an extra key, a wrong type, an oversized string, a bad date or link — is
 * refused with `INVALID_INPUT_MESSAGE` (thrown or returned, in the action's own convention) and
 * changes no rows. Each action also gets a well-formed control that gets past the schema, so a
 * refusal here means the input was judged, not that the action refuses everything.
 *
 * What someone's own AI key, Luma or Eventbrite refuses in these actions is pinned here too: said
 * as before, and kept with a code as something they can fix.
 *
 * The credits card's and ask bar's reads are pinned here too, because this script already runs
 * actions as a signed-in account: one read of the account row each, and no stale plan.
 *
 * The actions run as `demo-user`, which `requireUserId()` resolves to with no Clerk keys.
 *
 * Run: npx tsx scripts/smoke-action-input-events-settings-radar.ts
 */
import "./smoke/_env";

process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import { createRequire } from "node:module";
import { count, eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { contacts, eventAttendees, events, pushSubscriptions, recommendations, userSettings } from "../src/db/schema";
import { INVALID_INPUT_MESSAGE } from "../src/lib/action";
import { encrypt } from "../src/lib/crypto";
import { capturedQueries, startQueryCount, stopQueryCount } from "../src/lib/query-counter";
import { cleanCause } from "../src/lib/user-errors/clean";
import { setErrorSaver, type ErrorToSave } from "../src/lib/user-errors/hook";
import { ensureUserSettings } from "../src/lib/user-settings";
import { getCreditsOverview, getFreeCreditsLeft } from "../src/actions/credits";
import {
  addRecommendedEvent,
  connectEventbriteKey,
  connectLuma,
  createEvent,
  explainAttendee,
  getRepeatCoAttendees,
  updateAttendee,
  updateEvent,
} from "../src/actions/events";
import {
  recordDraftOutcome,
  saveAiSettings,
  saveDecisionKey,
  saveOutreachSettings,
  saveSocialLinks,
  saveThemePreference,
} from "../src/actions/settings";
import {
  confirmCalendarInvite,
  explainRecommendationAction,
  saveRadarPushSubscription,
  scheduleFromRecommendation,
  setRadarAutopilot,
  snoozeRecommendation,
} from "../src/actions/radar";

// Request-only Next APIs, shimmed so the actions can run outside a request. The real module
// objects (not ESM namespaces): the app reads the property at call time.
const nextServer = createRequire(__filename)("next/server") as { after: (fn: () => unknown) => void };
nextServer.after = (fn) => void Promise.resolve(typeof fn === "function" ? fn() : fn).catch(() => {});
(createRequire(__filename)("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};
(createRequire(__filename)("next/headers") as { headers: () => Promise<Headers> }).headers = async () =>
  new Headers({ "user-agent": "smoke" });

const USER = "demo-user";
const GOOD_UUID = "11111111-1111-4111-8111-111111111111";
const LONG = "x".repeat(20_001);

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) return void console.log(`  ok   ${label}`);
  failures++;
  console.log(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
}

// A rejected input is reported at warning level by design; a fault is an error line.
const realError = console.error;
const realWarn = console.warn;
let faults: string[] = [];
console.error = (...args: unknown[]) => void faults.push(String(args[0]));
console.warn = () => {};

/** Every row these actions could write for the user, as one comparable string. */
async function snapshot() {
  const db = await getDb();
  const [ev, att, recs, subs] = await Promise.all([
    db.select({ c: count() }).from(events).where(eq(events.userId, USER)),
    db.select({ c: count() }).from(eventAttendees).where(eq(eventAttendees.userId, USER)),
    db.select({ c: count() }).from(recommendations).where(eq(recommendations.userId, USER)),
    db.select({ c: count() }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, USER)),
  ]);
  const evRows = await db.select().from(events).where(eq(events.userId, USER));
  const [settings] = await db
    .select({
      theme: userSettings.theme,
      socialLinks: userSettings.socialLinks,
      brightDataZone: userSettings.brightDataZone,
      twilioFromNumber: userSettings.twilioFromNumber,
      aiProvider: userSettings.aiProvider,
      aiModel: userSettings.aiModel,
      radarAutopilot: userSettings.radarAutopilot,
    })
    .from(userSettings)
    .where(eq(userSettings.userId, USER));
  return JSON.stringify({
    counts: [ev, att, recs, subs].map((r) => Number(r[0].c)),
    events: evRows.map((e) => [e.id, e.title, e.venue, e.city, e.url, e.startsAt?.toISOString() ?? null]),
    settings,
  });
}

/** Refused with the schema's message, in whichever convention the action uses. */
function invalidOf(result: unknown, threw: unknown): boolean {
  if (threw) return threw instanceof Error && threw.message === INVALID_INPUT_MESSAGE;
  const r = result as { ok?: boolean; error?: string; message?: string } | null;
  return Boolean(r && r.ok === false && (r.error === INVALID_INPUT_MESSAGE || r.message === INVALID_INPUT_MESSAGE));
}

async function malformed(label: string, call: () => Promise<unknown>) {
  const before = await snapshot();
  faults = [];
  let result: unknown;
  let threw: unknown;
  try {
    result = await call();
  } catch (err) {
    threw = err;
  }
  const after = await snapshot();
  check(`${label}: refused as invalid input`, invalidOf(result, threw), threw ? String(threw) : result);
  check(`${label}: writes nothing`, before === after, { before, after });
  check(`${label}: is not reported as a fault`, faults.length === 0, faults);
}

/** A well-formed call: it got past the schema (whatever the lib then answered). */
async function wellFormed<T>(label: string, call: () => Promise<T>, accept: (r: T) => boolean): Promise<T | undefined> {
  try {
    const r = await call();
    check(`${label}: passes the schema`, !invalidOf(r, undefined) && accept(r), r);
    return r;
  } catch (err) {
    check(`${label}: passes the schema`, false, String(err));
    return undefined;
  }
}

/** What `call` answered, and how many times it read this account's settings row. */
async function countingRowReads<T>(call: () => Promise<T>): Promise<{ result: T; reads: number }> {
  startQueryCount();
  try {
    const result = await call();
    return { result, reads: capturedQueries().filter((q) => /^select\b[\s\S]*\bfrom "user_settings"/i.test(q)).length };
  } finally {
    stopQueryCount();
  }
}

async function main() {
  await ensureUserSettings(USER);
  const when = "2026-03-01T18:00:00.000Z";

  // ── Events ──────────────────────────────────────────────────────────────────────────────
  const created = await wellFormed(
    "createEvent",
    () => createEvent({ title: "Smoke meetup", startsAt: when, venue: "Hall 1", city: null, url: null }),
    (r) => r.ok === true
  );
  const eventId = created?.ok ? created.value.id : GOOD_UUID;
  await malformed("createEvent(extra key userId)", () =>
    createEvent({ title: "x", userId: "someone-else" } as never));
  await malformed("createEvent(title: number)", () => createEvent({ title: 5 } as never));
  await malformed("createEvent(title oversized)", () => createEvent({ title: LONG }));
  await malformed("createEvent(startsAt: object)", () => createEvent({ title: "x", startsAt: {} } as never));
  await malformed("createEvent(role: unknown)", () => createEvent({ title: "x", role: "owner" } as never));
  await malformed("createEvent(null)", () => createEvent(null as never));

  await wellFormed(
    "updateEvent",
    () => updateEvent(eventId, { title: "Smoke meetup (edited)", venue: null, attendanceMode: "offline", endsAt: null }),
    () => true
  );
  await malformed("updateEvent(extra key userId)", () => updateEvent(eventId, { userId: "someone-else" } as never));
  await malformed("updateEvent(title: null)", () => updateEvent(eventId, { title: null } as never));
  await malformed("updateEvent(venue oversized)", () => updateEvent(eventId, { venue: LONG }));
  await malformed("updateEvent(attendanceMode: unknown)", () =>
    updateEvent(eventId, { attendanceMode: "hybrid" } as never));
  await malformed("updateEvent(startsAt: number)", () => updateEvent(eventId, { startsAt: 5 } as never));

  const patch = {
    fullName: "Grace Hopper",
    email: null,
    company: null,
    title: null,
    linkedinUrl: null,
    xHandle: null,
    attendeeRole: null,
  };
  // No such attendee: the lib answers "missing", which proves the schema let it through.
  await wellFormed("updateAttendee", () => updateAttendee(eventId, GOOD_UUID, patch), (r) => r.ok === false && r.reason === "missing");
  await malformed("updateAttendee(extra key userId)", () =>
    updateAttendee(eventId, GOOD_UUID, { ...patch, userId: "x" } as never));
  await malformed("updateAttendee(missing field)", () =>
    updateAttendee(eventId, GOOD_UUID, { fullName: "Grace" } as never));
  await malformed("updateAttendee(attendeeRole: unknown)", () =>
    updateAttendee(eventId, GOOD_UUID, { ...patch, attendeeRole: "vip" } as never));
  await malformed("updateAttendee(email oversized)", () =>
    updateAttendee(eventId, GOOD_UUID, { ...patch, email: LONG }));

  await wellFormed("getRepeatCoAttendees", () => getRepeatCoAttendees({ limit: 8 }), (r) => Array.isArray(r));
  await wellFormed("getRepeatCoAttendees()", () => getRepeatCoAttendees(), (r) => Array.isArray(r));
  await malformed("getRepeatCoAttendees(limit: 1e9)", () => getRepeatCoAttendees({ limit: 1e9 }));
  await malformed("getRepeatCoAttendees(includeWeak: string)", () =>
    getRepeatCoAttendees({ includeWeak: "yes" } as never));
  await malformed("getRepeatCoAttendees(extra key)", () => getRepeatCoAttendees({ userId: "x" } as never));

  const rec = {
    id: GOOD_UUID,
    title: "Smoke recommended meetup",
    description: "",
    startsAt: when,
    endsAt: null,
    venue: null,
    city: null,
    attendanceMode: "offline" as const,
    url: "https://lu.ma/smoke-recommended",
    coverImageUrl: null,
    themeColor: "#336699",
    organizerName: null,
    platform: "luma" as const,
    matchScore: 0,
    matchReasons: [],
    topics: [],
    alreadyAdded: false,
  };
  await wellFormed("addRecommendedEvent", () => addRecommendedEvent(rec), (r) => r.ok === true);
  await malformed("addRecommendedEvent(extra key userId)", () => addRecommendedEvent({ ...rec, userId: "x" } as never));
  await malformed("addRecommendedEvent(url: number)", () => addRecommendedEvent({ ...rec, url: 5 } as never));
  await malformed("addRecommendedEvent(platform: unknown)", () =>
    addRecommendedEvent({ ...rec, platform: "meetup" } as never));
  await malformed("addRecommendedEvent(startsAt: Date object)", () =>
    addRecommendedEvent({ ...rec, startsAt: {} } as never));
  await malformed("addRecommendedEvent(description oversized)", () =>
    addRecommendedEvent({ ...rec, description: LONG }));

  // ── Settings ────────────────────────────────────────────────────────────────────────────
  await wellFormed("saveThemePreference", () => saveThemePreference("dark"), () => true);
  await malformed("saveThemePreference(unknown theme)", () => saveThemePreference("neon" as never));
  await malformed("saveThemePreference(object)", () => saveThemePreference({ theme: "dark" } as never));

  const used = { surface: "chat", kind: "other", finalText: "Hi Ada" } as const;
  await wellFormed("recordDraftOutcome(no draft to compare with)", () => recordDraftOutcome({ ...used, aiText: null }), (r) => r.ok === true);
  await malformed("recordDraftOutcome(aiText left out)", () => recordDraftOutcome(used as never));
  await malformed("recordDraftOutcome(extra key)", () => recordDraftOutcome({ ...used, aiText: null, ownWords: true } as never));
  await malformed("recordDraftOutcome(finalText oversized)", () => recordDraftOutcome({ ...used, aiText: null, finalText: LONG }));

  await wellFormed(
    "saveSocialLinks",
    () => saveSocialLinks({ linkedin: "https://www.linkedin.com/in/ada", twitter: "", github: "", website: "" }),
    (r) => r.ok === true
  );
  await malformed("saveSocialLinks(extra key)", () => saveSocialLinks({ mastodon: "https://x.y" } as never));
  await malformed("saveSocialLinks(github: number)", () => saveSocialLinks({ github: 5 } as never));
  await malformed("saveSocialLinks(website oversized)", () => saveSocialLinks({ website: `https://a.b/${LONG}` }));

  await wellFormed("saveOutreachSettings", () => saveOutreachSettings({ brightDataZone: "smoke_zone" }), (r) => r.ok === true);
  await malformed("saveOutreachSettings(extra key)", () =>
    saveOutreachSettings({ apolloApiKeyEncrypted: "x" } as never));
  await malformed("saveOutreachSettings(twilioFromNumber: number)", () =>
    saveOutreachSettings({ twilioFromNumber: 5 } as never));
  await malformed("saveOutreachSettings(resendApiKey oversized)", () => saveOutreachSettings({ resendApiKey: LONG }));

  // No key: saving a provider/model costs no provider call.
  await wellFormed("saveAiSettings", () => saveAiSettings({ provider: "gemini", model: undefined }), (r) => r.ok === true);
  await malformed("saveAiSettings(unknown provider)", () => saveAiSettings({ provider: "mistral" } as never));
  await malformed("saveAiSettings(extra key)", () =>
    saveAiSettings({ provider: "gemini", encryptedKey: "x" } as never));
  await malformed("saveAiSettings(apiKey: number)", () => saveAiSettings({ provider: "gemini", apiKey: 5 } as never));
  await malformed("saveAiSettings(model oversized)", () => saveAiSettings({ provider: "gemini", model: LONG }));

  // ── Credits ─────────────────────────────────────────────────────────────────────────────
  const db = await getDb();
  const account = (set: Partial<typeof userSettings.$inferInsert>) =>
    db.update(userSettings).set(set).where(eq(userSettings.userId, USER));
  await account({
    compedPlan: null,
    lifetimePurchasedAt: null,
    subscriptionPlan: null,
    geminiApiKeyEncrypted: null,
    openaiApiKeyEncrypted: null,
    anthropicApiKeyEncrypted: null,
    openrouterApiKeyEncrypted: null,
    aiKeyPreference: null,
  });

  // `cache()` is a pass-through in a Server Action, so each helper that looks the account up
  // again is a round trip. The auth gate's read is the only one needed.
  const overview = await countingRowReads(getCreditsOverview);
  check("getCreditsOverview: reads the account row once", overview.reads === 1, overview.reads);
  check("getCreditsOverview: a Free account", overview.result?.plan === "free", overview.result);
  const left = await countingRowReads(getFreeCreditsLeft);
  check("getFreeCreditsLeft: reads the account row once", left.reads === 1, left.reads);
  check("getFreeCreditsLeft: a Free account has a number", typeof left.result === "number", left.result);

  // The row is this call's own: a change between two calls shows in the second.
  await account({ geminiApiKeyEncrypted: "smoke-not-a-key" });
  check("getFreeCreditsLeft: null once the account runs on its own key", (await getFreeCreditsLeft()) === null);
  await account({ aiKeyPreference: "included" });
  check("getFreeCreditsLeft: a number when it prefers included credits", typeof (await getFreeCreditsLeft()) === "number");
  await account({ geminiApiKeyEncrypted: null, aiKeyPreference: null, compedPlan: "orbit" });
  check("getFreeCreditsLeft: null once the plan is Pro", (await getFreeCreditsLeft()) === null);
  check("getCreditsOverview: Pro once the plan is Pro", (await getCreditsOverview())?.plan === "orbit");
  await account({ compedPlan: null });
  check("getFreeCreditsLeft: a number again once Pro is gone", typeof (await getFreeCreditsLeft()) === "number");

  // ── Radar ───────────────────────────────────────────────────────────────────────────────
  // No such card: the lib answers "already changed", which proves the schema let it through.
  await wellFormed("scheduleFromRecommendation", () => scheduleFromRecommendation(GOOD_UUID, 7), (r) => r.ok === false);
  await malformed("scheduleFromRecommendation(days: 5)", () => scheduleFromRecommendation(GOOD_UUID, 5 as never));
  await malformed("scheduleFromRecommendation(id: not a uuid)", () => scheduleFromRecommendation("nope", 7));
  await malformed("scheduleFromRecommendation(id: object)", () => scheduleFromRecommendation({} as never, 7));

  await wellFormed("snoozeRecommendation", () => snoozeRecommendation(GOOD_UUID, "1w"), (r) => r.ok === false);
  await malformed("snoozeRecommendation(length: 1y)", () => snoozeRecommendation(GOOD_UUID, "1y" as never));
  await malformed("snoozeRecommendation(length: toString)", () => snoozeRecommendation(GOOD_UUID, "toString" as never));

  await wellFormed("setRadarAutopilot", () => setRadarAutopilot("prep", true), (r) => r.ok === true);
  await malformed("setRadarAutopilot(kind: unknown)", () => setRadarAutopilot("everything" as never, true));
  await malformed("setRadarAutopilot(on: string)", () => setRadarAutopilot("prep", "yes" as never));

  const sub = {
    endpoint: "https://fcm.googleapis.com/fcm/send/smoke-endpoint",
    expirationTime: null,
    // Shaped like a real subscription (87-char P-256 key, 22-char auth) but built here, so no
    // credential-shaped literal lives in the file (the same fixture smoke-radar-reach uses).
    keys: { p256dh: `B${"A".repeat(86)}`, auth: "a".repeat(22) },
  };
  await wellFormed("saveRadarPushSubscription", () => saveRadarPushSubscription(sub), (r) => r.ok === true);
  await malformed("saveRadarPushSubscription(extra key)", () => saveRadarPushSubscription({ ...sub, userId: "x" }));
  await malformed("saveRadarPushSubscription(keys missing)", () =>
    saveRadarPushSubscription({ endpoint: sub.endpoint }));
  await malformed("saveRadarPushSubscription(endpoint oversized)", () =>
    saveRadarPushSubscription({ ...sub, endpoint: `https://fcm.googleapis.com/${LONG}` }));
  await malformed("saveRadarPushSubscription(string)", () => saveRadarPushSubscription("https://evil.example"));

  // No such card: "Recommendation not found" is the lib talking, past the schema.
  await wellFormed("confirmCalendarInvite", () => confirmCalendarInvite(GOOD_UUID), (r) => r.ok === false);
  await wellFormed("confirmCalendarInvite(overrides)", () => confirmCalendarInvite(GOOD_UUID, { startTime: when, title: "Coffee" }), (r) => r.ok === false);
  await malformed("confirmCalendarInvite(startTime: not a date)", () =>
    confirmCalendarInvite(GOOD_UUID, { startTime: "next tuesday-ish" }));
  await malformed("confirmCalendarInvite(extra key)", () => confirmCalendarInvite(GOOD_UUID, { attendees: ["x"] } as never));
  await malformed("confirmCalendarInvite(agenda oversized)", () => confirmCalendarInvite(GOOD_UUID, { agenda: LONG }));
  await malformed("confirmCalendarInvite(id: not a uuid)", () => confirmCalendarInvite("nope"));

  // ── What refused, kept as theirs to fix ─────────────────────────────────────────────────
  const [person] = await db.insert(contacts).values({ userId: USER, fullName: "Ada Lovelace", firstName: "Ada" }).returning();
  const [rec1] = await db
    .insert(recommendations)
    .values({
      userId: USER,
      contactId: person!.id,
      kind: "reach_out",
      score: 70,
      bucket: "today",
      reasons: [{ code: "goal_fit", label: "Works on engines", points: 10 }],
      expiresAt: new Date(Date.now() + 86_400_000),
      inputsHash: "smoke",
    })
    .returning();
  const [host] = await db.insert(eventAttendees).values({ userId: USER, eventId, fullName: "Grace Hopper", attendeeRole: "host", identityKey: "nm:grace hopper" }).returning();
  await account({ aiProvider: "gemini", geminiApiKeyEncrypted: encrypt("ada-test-key"), compedPlan: "orbit" });

  const kept: ErrorToSave[] = [];
  setErrorSaver((e) => kept.push(e));
  const realFetch = globalThis.fetch;
  const REFUSALS: [host: RegExp, status: number, body: object][] = [
    [/generativelanguage/, 400, { error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } }],
    [/lu\.ma|luma\.com/, 401, { code: "invalid_api_key", message: "Bad key for Ada Lovelace" }],
    [/eventbrite/, 401, { error: "INVALID_AUTH", error_description: "The token of Ada Lovelace is invalid" }],
    [/typesafe/, 401, { error: "nope" }],
  ];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const hit = REFUSALS.find(([where]) => where.test(url));
    if (!hit) throw new Error(`unexpected request to ${url}`);
    return Response.json(hit[2], { status: hit[1] });
  }) as typeof fetch;

  /** Refused with `words`, a code beside them, and that code on one row naming only `cause`. */
  async function keptAsTheirs(label: string, words: RegExp, cause: string, call: () => Promise<object>) {
    kept.length = 0;
    faults = [];
    const said = (await call()) as { ok?: boolean; error?: string; message?: string; ref?: string | null };
    check(`${label}: says so as before`, said.ok === false && words.test(said.error ?? said.message ?? ""), said);
    check(`${label}: is kept as theirs to fix, with its code`,
      kept.length === 1 && !!said.ref && kept[0]!.code === said.ref && kept[0]!.fixable && kept[0]!.userId === USER && kept[0]!.words === (said.error ?? said.message), [said, kept.map((k) => [k.code, k.words, k.fixable])]);
    check(`${label}: names what refused and nothing else`, kept.length === 1 && cleanCause(kept[0]!.err) === cause, kept.map((k) => cleanCause(k.err)));
    check(`${label}: is no fault`, faults.length === 0, faults);
  }
  const gemini = "Error: Gemini 400 INVALID_ARGUMENT";
  await keptAsTheirs("explainRecommendationAction", /didn’t accept your API key/, gemini, () => explainRecommendationAction(rec1!.id));
  await keptAsTheirs("explainAttendee", /didn’t accept your API key/, gemini, () => explainAttendee(eventId, host!.id));
  await keptAsTheirs("connectLuma", /^Luma didn’t accept that key — it needs to be a calendar key from a Luma Plus account$/,
    "Error: Luma rejected that API key. ← Error: 401 invalid_api_key", () => connectLuma("luma-key-12345"));
  await keptAsTheirs("connectEventbriteKey", /^Eventbrite didn’t accept that token — check your private token and try again$/,
    "Error: Eventbrite rejected that connection. ← Error: 401 INVALID_AUTH", () => connectEventbriteKey("eventbrite-token-12345"));
  await keptAsTheirs("saveAiSettings", /^Google Gemini didn’t accept that key — check it and try again$/,
    "Error: Google Gemini 400 INVALID_ARGUMENT", () => saveAiSettings({ provider: "gemini", apiKey: "wrong-key-12345" }));
  await keptAsTheirs("saveDecisionKey", /^TypeSafe didn’t accept that key — check it and try again$/,
    "Error: TypeSafe 401", () => saveDecisionKey("wrong-key-12345"));

  kept.length = 0;
  const mangled = (await saveAiSettings({ provider: "gemini", apiKey: "wrong…key" })) as { ok: boolean; ref?: unknown };
  check("saveAiSettings: a key no provider was asked about is Orbit's own check, so nothing is kept", !mangled.ok && kept.length === 0 && !("ref" in mangled), mangled);
  setErrorSaver(null);
  globalThis.fetch = realFetch;

  console.error = realError;
  console.warn = realWarn;
  if (failures) {
    console.log(`${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("All events/settings/Radar action-input checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error = realError;
  console.error(err);
  process.exit(1);
});
