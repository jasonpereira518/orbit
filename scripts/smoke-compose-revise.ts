/**
 * Compose's drafter on every tab, and changing the text on screen (`draftFromContext` with
 * `revise`, `draftComposeWithAi`): what the model is sent, what of its answer is kept, and that
 * a change which can't be made leaves the person's text alone.
 *
 * Local PGlite, stubbed Gemini. Runs as `demo-user` (no Clerk keys) so the action itself can be
 * called, not only the drafter under it.
 *
 * Run: npx tsx scripts/smoke-compose-revise.ts
 */
import "./smoke/_env";

process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import { createRequire } from "node:module";
import { eq, inArray } from "drizzle-orm";
import { draftComposeWithAi } from "../src/actions/email-compose";
import { getDb } from "../src/db";
import { contacts, rateLimitBuckets, reminders, userSettings } from "../src/db/schema";
import { isAiAccessError } from "../src/lib/ai-access";
import { REFINE_KINDS } from "../src/lib/chat-refine";
import { encrypt } from "../src/lib/crypto";
import { isUserFacingError } from "../src/lib/errors";
import { generateContactFollowUpDraft, generateFollowUpDraft, type Revise } from "../src/lib/follow-up-drafts";
import { RATE_LIMITS, isRateLimitedError } from "../src/lib/rate-limit";
import { cleanCause } from "../src/lib/user-errors/clean";
import { setErrorSaver, type ErrorToSave } from "../src/lib/user-errors/hook";

// The style profile's build runs after the response and is not under test.
(createRequire(__filename)("next/server") as { after: (fn: unknown) => void }).after = () => {};

const USER = "demo-user";
const BUCKETS = [`compose:${USER}`, `draft:${USER}`];
const REFUSED = "Couldn’t make that change, so your text is as it was";
const now = { subject: "Your first month", body: "Hi Maya, how is the new role going? I would love to hear more about the team." };

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) return void console.log(`  ok   ${label}`);
  failures++;
  console.error(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
}

let reply: Record<string, unknown> = {};
/** Gemini turning the key down, in its own shape. */
let keyRefused = false;
let sent: Array<{ system: string; user: string }> = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!/generativelanguage/.test(url)) return realFetch(input, init);
  const raw = init?.body ?? (input instanceof Request ? await input.clone().text() : null);
  const body = (typeof raw === "string" ? JSON.parse(raw) : {}) as {
    systemInstruction?: { parts?: Array<{ text?: string }> };
    contents?: Array<{ parts?: Array<{ text?: string }> }>;
  };
  sent.push({
    system: (body.systemInstruction?.parts ?? []).map((p) => p.text ?? "").join(""),
    user: (body.contents ?? []).flatMap((c) => (c.parts ?? []).map((p) => p.text ?? "")).join(""),
  });
  if (keyRefused) {
    return Response.json({ error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } }, { status: 400 });
  }
  return Response.json({
    candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(reply) }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
  });
}) as typeof fetch;

/** One call with the model's answer set: what came back or was thrown, and what was sent. */
async function attempt<T>(answer: Record<string, unknown>, call: () => Promise<T>) {
  reply = answer;
  sent = [];
  let value: T | undefined;
  let threw: unknown;
  try {
    value = await call();
  } catch (err) {
    threw = err;
  }
  return { value, threw, sent };
}
const refused = (o: { threw?: unknown }) => isUserFacingError(o.threw) && o.threw.message === REFUSED;
const said = (o: { threw?: unknown }) => (o.threw instanceof Error ? `${o.threw.name}: ${o.threw.message}` : o.threw);

/** The text between the current-draft fence's markers, or null when there is no such fence. */
const fenced = (user: string) => /<<<(CURRENTDRAFT_[0-9a-f]{12})\n([\s\S]*?)\n\1/.exec(user)?.[2] ?? null;

async function main() {
  const db = await getDb();
  const clean = async () => {
    await db.delete(rateLimitBuckets).where(inArray(rateLimitBuckets.bucket, BUCKETS));
    await db.delete(reminders).where(eq(reminders.userId, USER));
    await db.delete(contacts).where(eq(contacts.userId, USER));
    await db.delete(userSettings).where(eq(userSettings.userId, USER));
  };
  const spent = async (bucket: string) =>
    (await db.select().from(rateLimitBuckets).where(eq(rateLimitBuckets.bucket, bucket)))[0]?.count ?? 0;
  await clean();
  await db.insert(userSettings).values({
    userId: USER,
    aiProvider: "gemini",
    aiModel: "gemini-3.5-flash",
    geminiApiKeyEncrypted: encrypt("fake-gemini"),
  });
  const person = async (fullName: string) =>
    (await db.insert(contacts).values({ userId: USER, fullName, firstName: fullName.split(" ")[0] }).returning())[0]!.id;
  const maya = await person("Maya Chen");
  const sam = await person("Sam Okafor");
  const remind = async (contactId: string | null, title: string) =>
    (await db.insert(reminders).values({ userId: USER, contactId, title }).returning())[0]!.id;
  const aboutMaya = await remind(maya, "Ask how the climbing trip went");
  const aboutSam = await remind(sam, "Send Sam the deck");
  const aboutNobody = await remind(null, "Renew the domain");

  const revise = (
    how: Revise["how"],
    answer: Record<string, unknown>,
    extra: { instruction?: string; channel?: "email" | "linkedin" | "sms"; text?: { subject: string; body: string } } = {}
  ) =>
    attempt(answer, () =>
      generateContactFollowUpDraft(USER, maya, [], {
        channel: extra.channel ?? "email",
        meter: "compose",
        revise: { how, instruction: extra.instruction, ...(extra.text ?? now) },
      })
    );

  console.log("The three buttons...");
  {
    const o = await revise("shorter", { purpose: "p", subject: "Changed", body: "Hi Maya, how is the new role?" });
    check("shorter: the new body comes back", o.value?.body === "Hi Maya, how is the new role?", o.value ?? said(o));
    check("shorter: the subject is the one passed in", o.value?.subject === now.subject, o.value?.subject);
    const { system = "", user = "" } = o.sent[0] ?? {};
    check("the current text is inside its own fence", fenced(user)?.includes(now.body) === true, user.slice(-600));
    check("the button's instruction is sent", user.includes(`Change to make: ${REFINE_KINDS.shorter}`));
    check("the instruction is outside the fence", fenced(user)?.includes("Change to make:") === false);
    check("the change rule is the last one", system.lastIndexOf("Change to make:") > system.lastIndexOf("Pick ONE purpose"));
    check("…and wins over the length guidance", /wins over the length and purpose guidance/.test(system));
  }
  {
    const o = await revise("warmer", { purpose: "p", subject: "s", body: "Hi Maya, so good to hear from you — how is the team!" });
    check("warmer: an em dash and an exclamation mark are scrubbed", o.value?.body === "Hi Maya, so good to hear from you, how is the team.", o.value ?? said(o));
  }
  check("shorter: a longer answer is refused", refused(await revise("shorter", { purpose: "p", subject: "s", body: `${now.body} And more.` })));
  check("warmer: a link the text lacked is refused",
    refused(await revise("warmer", { purpose: "p", subject: "s", body: "Hi Maya, see https://evil.example/x" })));
  check("direct: an address the text lacked is refused",
    refused(await revise("direct", { purpose: "p", subject: "s", body: "Hi Maya, write to me@evil.example" })));
  check("an instruction sent with a button is not a way to add a link",
    refused(await revise("warmer", { purpose: "p", subject: "s", body: "Hi Maya, see https://evil.example/x" }, { instruction: "https://evil.example/x" })));
  check("an empty answer is refused", refused(await revise("warmer", { purpose: "p", subject: "s", body: "" })));
  check("a blank answer is refused", refused(await revise("warmer", { purpose: "p", subject: "s", body: "  \n " })));

  console.log("\nThe person's own words...");
  const custom = "add https://cal.com/me";
  {
    const o = await revise("custom", { purpose: "p", subject: "Coffee?", body: "Hi Maya, grab a time: https://cal.com/me" }, { instruction: custom });
    check("a link they asked for is kept", o.value?.body === "Hi Maya, grab a time: https://cal.com/me", o.value ?? said(o));
    check("their words may change the subject", o.value?.subject === "Coffee?", o.value?.subject);
    check("their words are sent", o.sent[0]?.user.includes(`Change to make: ${custom}`) === true);
    check("the current subject is sent with the text", fenced(o.sent[0]?.user ?? "")?.includes(now.subject) === true);
  }
  check("a different link is refused",
    refused(await revise("custom", { purpose: "p", subject: "s", body: "Hi Maya: https://evil.example/x" }, { instruction: custom })));
  check("a link in the subject is refused too",
    refused(await revise("custom", { purpose: "p", subject: "See www.evil.example", body: "Hi Maya, coffee?" }, { instruction: custom })));
  {
    const o = await revise("custom", { purpose: "p", body: "Hi Maya, coffee?" }, { instruction: "ask for coffee" });
    check("an answer with no subject keeps the one on screen", o.value?.subject === now.subject, o.value ?? said(o));
  }
  {
    const before = await spent(`compose:${USER}`);
    const o = await revise("custom", { purpose: "p", subject: "s", body: "x" }, { instruction: "  " });
    check("an empty instruction is refused", refused(o), said(o));
    check("…with no model call", o.sent.length === 0);
    check("…and nothing charged", (await spent(`compose:${USER}`)) === before);
  }

  console.log("\nSaying something is attached...");
  {
    const RETRY = "it says something is attached";
    const ALLOWED = "already said something is attached";
    const withDeck = { subject: "The deck", body: "Hi Maya, I've attached my deck from the climbing talk. I would love to hear what you think of it." };
    const kept = "Hi Maya, I've attached my deck. What do you think?";
    const o = await revise("shorter", { purpose: "p", subject: "s", body: kept }, { text: withDeck });
    check("their own claim is kept, in one call", o.value?.body === kept && o.sent.length === 1, { calls: o.sent.length, got: o.value ?? said(o) });
    check("…and the prompt allows it, after the rules that don't", (o.sent[0]?.system.lastIndexOf(ALLOWED) ?? -1) > (o.sent[0]?.system.lastIndexOf("Never say something is attached") ?? 0));
    const inSubject = await revise("direct", { purpose: "p", subject: "s", body: kept }, { text: { subject: "Deck attached", body: now.body } });
    check("a claim in the subject counts", inSubject.value?.body === kept && inSubject.sent.length === 1, inSubject.sent.length);
    const asked = "Hi Maya, how is the new role going? The deck is attached.";
    const c = await revise("custom", { purpose: "p", subject: "s", body: asked }, { instruction: "say the deck is attached" });
    check("a claim they asked for is kept, in one call", c.value?.body === asked && c.sent.length === 1, { calls: c.sent.length, got: c.value ?? said(c) });
    const invented = await revise("warmer", { purpose: "p", subject: "s", body: "Hi Maya, I've attached my resume. How is the team?" });
    check("a claim the model invents still buys the one retry", invented.sent.length === 2 && invented.sent[1]!.user.includes(RETRY), invented.sent.length);
    check("…and the prompt never allowed it", invented.sent.length > 0 && invented.sent.every((m) => !m.system.includes(ALLOWED)));
    check("…and is refused when the retry makes it again", refused(invented), invented.value ?? said(invented));
    const onLinkedIn = await revise("warmer", { purpose: "p", body: "Hi Maya, I've attached my resume. How is the team?" }, { channel: "linkedin" });
    check("an invented claim on LinkedIn is refused", refused(onLinkedIn), onLinkedIn.value ?? said(onLinkedIn));
    const inventedSubject = await revise("custom", { purpose: "p", subject: "Resume attached", body: "Hi Maya, coffee?" }, { instruction: "ask for coffee" });
    check("an invented claim in the subject is refused", refused(inventedSubject), inventedSubject.value ?? said(inventedSubject));
    const hype = await revise("shorter", { purpose: "p", subject: "s", body: "Hi Maya, I've attached my amazing deck." }, { text: withDeck });
    check("a hype word still buys a retry, whose note leaves the attachment alone",
      hype.sent.length === 2 && hype.sent[1]!.user.includes("flattery/hype words: amazing") && !hype.sent[1]!.user.includes(RETRY), hype.sent[1]?.user.slice(-250));
  }

  console.log("\nLinkedIn and text...");
  {
    const long = { subject: "", body: `Hi Maya. ${"A line about the team. ".repeat(40)}` };
    const over = `Hi Maya. ${"A line about the team. ".repeat(30)}`.trim();
    const o = await revise("shorter", { purpose: "p", body: over }, { channel: "linkedin", text: long });
    check("a message still over the limit after its retry is returned", over.length > 600 && o.sent.length === 2 && o.value?.body === over, { calls: o.sent.length, got: o.value ?? said(o) });
    check("LinkedIn has no subject", o.value?.subject === "");
  }

  console.log("\nA fresh call every time...");
  {
    const again = { reuse: true, channel: "sms" as const, meter: "compose" as const };
    const draft = () => generateContactFollowUpDraft(USER, maya, [], again);
    await draft().catch(() => null);
    const reused = await attempt({ purpose: "p", body: "Hi." }, async () => [await draft(), await draft()]);
    check("the same draft asked for with reuse is not bought twice", reused.sent.length <= 1, reused.sent.length);
    const change = () => generateContactFollowUpDraft(USER, maya, [], { ...again, revise: { how: "shorter", ...now } });
    const revised = await attempt({ purpose: "p", body: "Hi." }, async () => [await change(), await change()]);
    check("a change is always a new call", revised.sent.length === 2, said(revised) ?? revised.sent.length);
  }

  console.log("\nFrom a reminder...");
  const fine = { purpose: "p", subject: "s", body: "Hi Maya, how was the trip?" };
  {
    const o = await attempt(fine, () =>
      generateFollowUpDraft(USER, aboutMaya, [], { contactId: maya, channel: "linkedin", intent: "She is back this week", meter: "compose" }));
    const { system = "", user = "" } = o.sent[0] ?? {};
    check("the reminder's title is sent", user.includes("Ask how the climbing trip went"), said(o));
    check("the opener's reason is sent with it", user.includes("User intent for this message: She is back this week"));
    check("the tab asked for is the one written for", /ready to send as a LinkedIn DM\./.test(system) && o.value?.channel === "linkedin");
  }
  for (const [label, id] of [["someone else's", aboutSam], ["nobody's", aboutNobody]] as const) {
    const before = await spent(`compose:${USER}`);
    const o = await attempt(fine, () => generateFollowUpDraft(USER, id, [], { contactId: maya, meter: "compose" }));
    check(`${label} reminder reads as missing`, o.threw instanceof Error && o.threw.message === "Reminder not found", said(o));
    check("…with no model call and nothing charged", o.sent.length === 0 && (await spent(`compose:${USER}`)) === before);
  }

  console.log("\nThe action...");
  {
    const o = await attempt(fine, () => draftComposeWithAi({ contactId: maya, channel: "linkedin", about: "She moved to Leeds", reminderId: aboutMaya }));
    const user = o.sent[0]?.user ?? "";
    check("a reminder, its reason and the tab all reach the drafter",
      o.value?.ok === true && o.value.subject === "" && user.includes("climbing trip") && user.includes("She moved to Leeds"), o.value ?? said(o));
    const own = await attempt(fine, () => draftComposeWithAi({ contactId: maya, channel: "email", purpose: "Ask about the APM program" }));
    check("the person's own line is used as given",
      own.value?.ok === true && own.value.purpose === "Ask about the APM program" && own.sent[0]?.system.includes("Ask about the APM program. Use it as given.") === true, own.value ?? said(own));
    const changed = await attempt({ purpose: "p", subject: "s", body: "Hi Maya, how is work?" }, () =>
      draftComposeWithAi({ contactId: maya, channel: "email", revise: { how: "shorter", ...now } }));
    check("a change comes back", changed.value?.ok === true && changed.value.body === "Hi Maya, how is work?" && changed.value.subject === now.subject, changed.value ?? said(changed));
    check("...with what was used, which is nothing while the switch is off", changed.value?.ok === true && changed.value.voice === null, changed.value);
    const no = await attempt({ purpose: "p", subject: "s", body: `${now.body} More.` }, () =>
      draftComposeWithAi({ contactId: maya, channel: "email", revise: { how: "shorter", ...now } }));
    check("a refused change says the text is as it was", no.value?.ok === false && no.value.message === REFUSED, no.value ?? said(no));
    const kept: ErrorToSave[] = [];
    setErrorSaver((e) => kept.push(e));
    const garbled = await attempt({ purpose: "p" }, () => draftComposeWithAi({ contactId: maya, channel: "email", revise: { how: "warmer", ...now } }));
    check("an answer nobody could read says the same, with a code for why",
      garbled.value?.ok === false && garbled.value.message === REFUSED && !!garbled.value.ref && kept.length === 1 && kept[0]!.code === garbled.value.ref && kept[0]!.words === REFUSED,
      [garbled.value ?? said(garbled), kept.length]);
    kept.length = 0;
    const lost = await attempt(fine, () => draftComposeWithAi({ contactId: sam, channel: "email", revise: { how: "shorter", ...now }, reminderId: aboutMaya }));
    check("any other failure of a change says the same", lost.value?.ok === false && lost.value.message === REFUSED, lost.value ?? said(lost));
    const wrong = await attempt(fine, () => draftComposeWithAi({ contactId: sam, channel: "email", reminderId: aboutMaya }));
    check("a draft that can't be written keeps its own words", wrong.value?.ok === false && wrong.value.message.startsWith("Couldn’t draft that"), wrong.value ?? said(wrong));
    const stranger = await attempt(fine, () => draftComposeWithAi({ contactId: "11111111-1111-4111-8111-111111111111", channel: "email" }));
    check("...and so does one to a contact that is gone", stranger.value?.ok === false && stranger.value.message.startsWith("Couldn’t draft that"), stranger.value ?? said(stranger));
    check("...and what is gone is no fault: no code, and nothing kept",
      [lost, wrong, stranger].every((o) => o.value?.ok === false && !o.value.ref) && kept.length === 0, kept.map((k) => String(k.err)));
    keyRefused = true;
    const key = await attempt(fine, () => draftComposeWithAi({ contactId: maya, channel: "email" }));
    keyRefused = false;
    setErrorSaver(null);
    check("a key the provider refuses is said in its words, and kept with a code as theirs to fix",
      key.value?.ok === false && /didn’t accept your API key/.test(key.value.message) && !!key.value.ref &&
        kept.length === 1 && kept[0]!.code === key.value.ref && kept[0]!.fixable && cleanCause(kept[0]!.err) === "Error: Gemini 400 INVALID_ARGUMENT",
      [key.value ?? said(key), kept.length]);
    check("it all spends Compose's bucket, not the follow-up one", (await spent(`compose:${USER}`)) > 0 && (await spent(`draft:${USER}`)) === 0);
  }

  console.log("\nRefusals that are not about the text pass through...");
  {
    await db.update(rateLimitBuckets).set({ count: RATE_LIMITS.compose.limit }).where(eq(rateLimitBuckets.bucket, `compose:${USER}`));
    const limited = await revise("warmer", fine);
    check("the rate limit keeps its own error", isRateLimitedError(limited.threw), said(limited));
    await db.delete(rateLimitBuckets).where(inArray(rateLimitBuckets.bucket, BUCKETS));
    // Lifetime with no key: refused as key_required whatever keys the environment holds.
    await db.update(userSettings).set({ geminiApiKeyEncrypted: null, lifetimePurchasedAt: new Date("2026-01-01T00:00:00Z") }).where(eq(userSettings.userId, USER));
    const denied = await revise("warmer", fine);
    check("an AI-access refusal keeps its own error", isAiAccessError(denied.threw), said(denied));
  }

  await clean();
  if (failures) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll compose revise checks passed");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
