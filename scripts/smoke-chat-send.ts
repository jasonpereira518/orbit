/**
 * Sending a chat draft from Gmail (`src/lib/chat-send.ts`, `src/actions/chat-send.ts`).
 *
 * Outbound and irreversible, so the properties that matter are the ones that stop a wrong or
 * repeated send: the recipient comes only from the contact record (and only for a contact the
 * message recommended), a single address is enforced, a double click sends once, a definite
 * Gmail refusal frees the draft for another try while an ambiguous outcome never resends it,
 * and a reloaded thread shows what was sent. Sends go through the email outbox with an undo
 * window, so `flush()` stands in for the window lapsing. Gmail is a stub; no real mail is sent.
 *
 * Local PGlite. Run: npx tsx scripts/smoke-chat-send.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
// These actions go through `requireUserId()`. With no Clerk keys AND NODE_ENV=development,
// that resolves to demo mode's `demo-user` — the identity seeded below.
delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
delete process.env.CLERK_SECRET_KEY;
(process.env as Record<string, string>).NODE_ENV = "development";
import { isDeepStrictEqual } from "node:util";
import { and, eq, like, sql } from "drizzle-orm";
import { getDb, rowsOf } from "../src/db";
import { chatMessages, chatThreads, contacts, emailSends, gmailConnections, interactions, rateLimitBuckets } from "../src/db/schema";
import "../src/lib/email/origin-registrations";
import { getSendCapability } from "../src/lib/email/sender";
import { encrypt } from "../src/lib/crypto";
import { GOOGLE_SCOPES } from "../src/lib/google-scopes";
import {
  DEFAULT_SEND_SUBJECT,
  chatSendExternalId,
  checkContent,
  checkRecipient,
  contactIdFromSendKey,
  isScheduledSend,
  isUuid,
} from "../src/lib/chat-send";
import { safeReturnPath } from "../src/lib/safe-return-path";
import { getChatThread } from "../src/actions/chat";
import { reopenProposedEmail } from "../src/actions/chat-actions";
import { getChatSendContext, sendChatDraftViaGmail } from "../src/actions/chat-send";
import { contactIdentities } from "../src/db/schema";
import { editRequest } from "../src/lib/compose-events";
import { listContactPendingSends, sendComposed, type ComposeInput } from "../src/lib/email/compose";
import { cancelEmailSend, dispatchEmailSend } from "../src/lib/email/outbox";
import { createProposalSink } from "../src/lib/tools/chat-proposals";
import { completeFollowUpWithTouch, undoFollowUpTouchAction } from "../src/actions/reminders";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}

const USER = "demo-user";

// ---- Gmail stub ----------------------------------------------------------------------------
type Mode = "ok" | "http400" | "http500" | "network" | "noid";
let mode: Mode = "ok";
const sends: Array<{ raw: string }> = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!url.includes("gmail.googleapis.com/gmail/v1/users/me/messages/send")) return realFetch(input, init);
  sends.push(JSON.parse(String(init?.body)) as { raw: string });
  if (mode === "network") throw new TypeError("fetch failed");
  if (mode === "http400") return new Response("bad", { status: 400 });
  if (mode === "http500") return new Response("boom", { status: 500 });
  if (mode === "noid") return Response.json({});
  return Response.json({ id: `gm-${sends.length}`, threadId: "t-1" });
}) as typeof fetch;

const decodeRaw = (raw: string) => Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");

async function main() {
  console.log("recipient rules");
  check("an ordinary address passes", checkRecipient(" ben@acme-corp.io ").ok);
  for (const [label, value] of [
    ["a comma-separated pair", "a@b.com, c@d.com"],
    ["a semicolon pair", "a@b.com;c@d.com"],
    ["a display-name form", "Ben <ben@acme-corp.io>"],
    ["two at-signs", "a@b@c.com"],
    ["an internal space", "ben @acme-corp.io"],
    ["a newline (header injection)", "ben@acme-corp.io\nBcc: x@y.com"],
    ["no domain dot", "ben@localhost"],
    ["a leading-dash label", "ben@-acme.com"],
    ["a quote", 'be"n@acme-corp.io'],
    ["a paren", "ben(x)@acme-corp.io"],
    ["empty local part", "@acme-corp.io"],
  ] as const) {
    check(`${label} is refused`, !checkRecipient(value).ok);
  }
  check("no address is no_email", (() => { const r = checkRecipient(null); return !r.ok && r.reason === "no_email"; })());
  check("a placeholder domain is refused as such", (() => { const r = checkRecipient("ben@example.com"); return !r.ok && r.reason === "placeholder"; })());
  check("a .test domain too", (() => { const r = checkRecipient("ben@acme.test"); return !r.ok && r.reason === "placeholder"; })());

  console.log("content rules");
  check("a blank body is refused", !checkContent({ body: "  \n " }).ok);
  check("a blank subject becomes the default", (() => { const r = checkContent({ subject: "  ", body: "Hi" }); return r.ok && r.subject === DEFAULT_SEND_SUBJECT; })());
  check("a subject is one line", (() => { const r = checkContent({ subject: "a\r\nBcc: x@y.com", body: "Hi" }); return r.ok && !/[\r\n]/.test(r.subject); })());
  check("an over-long subject is refused", !checkContent({ subject: "x".repeat(201), body: "Hi" }).ok);
  check("an over-long body is refused, never sent cut off", (() => { const r = checkContent({ body: "x".repeat(6000) }); return !r.ok && r.reason === "body_too_long"; })());
  check("the body is cleaned of invisible characters", (() => { const r = checkContent({ body: `Hi${String.fromCharCode(0x200b, 0)}there` }); return r.ok && r.body === "Hithere"; })());

  console.log("keys and classification");
  const M = "11111111-1111-4111-8111-111111111111";
  const C = "22222222-2222-4222-8222-222222222222";
  check("a claim key round-trips", contactIdFromSendKey(chatSendExternalId(M, C), M) === C);
  check("another message's key does not match", contactIdFromSendKey(chatSendExternalId(M, C), "33333333-3333-4333-8333-333333333333") === null);
  check("a non-uuid tail is refused", contactIdFromSendKey(`chat-send:${M}:not-an-id`, M) === null);
  const A = "abcdefab-1111-4111-8111-abcdefabcdef";
  check("an upper-cased id cannot get a second key", chatSendExternalId(A.toUpperCase(), C) === chatSendExternalId(A, C) && chatSendExternalId(M, A.toUpperCase()) === chatSendExternalId(M, A));
  const now = Date.now();
  check("30 seconds is the line", !isScheduledSend(new Date(now + 10_000).toISOString(), now) && isScheduledSend(new Date(now + 120_000).toISOString(), now));
  check("isUuid", isUuid(M) && !isUuid("abc") && !isUuid(undefined));

  console.log("return paths");
  check("a same-origin path passes", safeReturnPath("/chat?thread=abc") === "/chat?thread=abc");
  // "/\t/evil.example" too: a parser drops the tab before resolving, so it is "//evil.example".
  for (const bad of ["//evil.example", "/\\evil.example", "https://evil.example", "chat", "", null, "/a\nb", "/\t/evil.example"]) {
    check(`${JSON.stringify(bad)} is refused`, safeReturnPath(bad as string | null) === null);
  }

  console.log("the action");
  const db = await getDb();
  const [contact] = await db.insert(contacts).values({ userId: USER, fullName: "Ben Carter", email: "ben@acme-corp.io" }).returning();
  const [other] = await db.insert(contacts).values({ userId: USER, fullName: "Not Recommended", email: "nr@acme-corp.io" }).returning();
  const [foreign] = await db.insert(contacts).values({ userId: "someone-else", fullName: "Foreign", email: "f@acme-corp.io" }).returning();
  const [thread] = await db.insert(chatThreads).values({ userId: USER }).returning();
  const rec = (contactId: string) => ({ contact_id: contactId, recruiter_id: null, name: "Ben Carter", reason: "r", suggested_action: "a", draft_message: "Hi Ben" });
  const [msg] = await db.insert(chatMessages).values({ threadId: thread!.id, userId: USER, role: "assistant", content: "Ben.", recommendations: [rec(contact!.id)] }).returning();
  const [foreignMsg] = await db.insert(chatMessages).values({ threadId: thread!.id, userId: "someone-else", role: "assistant", content: "x", recommendations: [rec(contact!.id)] }).returning();
  await db.delete(gmailConnections).where(eq(gmailConnections.userId, USER));
  await db.insert(gmailConnections).values({
    userId: USER,
    emailAddress: "me@gmail-mail.io",
    accessTokenEncrypted: encrypt("access-token"),
    refreshTokenEncrypted: encrypt("refresh-token"),
    tokenExpiresAt: new Date(Date.now() + 3_600_000),
    scopes: `${GOOGLE_SCOPES.gmailRead} ${GOOGLE_SCOPES.gmailSend}`,
  });

  const reset = async () => {
    sends.length = 0;
    mode = "ok";
    await db.delete(interactions).where(and(eq(interactions.userId, USER), eq(interactions.source, "chat_send")));
    await db.delete(emailSends).where(eq(emailSends.userId, USER));
    await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.bucket, "emailSend:%"));
  };
  // The undo window lapsing: every queued send becomes due and is dispatched.
  const flush = async () => {
    await db.execute(sql`UPDATE email_sends SET send_at = now() - interval '1 second' WHERE user_id = ${USER} AND status = 'queued'`);
    const due = rowsOf<{ id: string }>(await db.execute(sql`SELECT id FROM email_sends WHERE user_id = ${USER} AND status = 'queued'`));
    const outcomes: string[] = [];
    for (const { id } of due) outcomes.push(await dispatchEmailSend(id));
    return outcomes;
  };
  const outbox = () => db.select().from(emailSends).where(eq(emailSends.userId, USER));
  const send = (over: Partial<Parameters<typeof sendChatDraftViaGmail>[0]> = {}) =>
    sendChatDraftViaGmail({ messageId: msg!.id, contactId: contact!.id, subject: "Hello", body: "Hi Ben, a quick call Thursday?", shownTo: "ben@acme-corp.io", ...over });
  const claims = () => db.select().from(interactions).where(and(eq(interactions.userId, USER), eq(interactions.source, "chat_send")));

  await reset();
  const ctxBefore = await getChatSendContext(msg!.id, contact!.id);
  check("the confirm dialog gets the contact's address, not one it was given", ctxBefore?.to === "ben@acme-corp.io" && ctxBefore.recipientProblem === null);
  check(
    "and knows the sending mailbox, with nothing blocking",
    ctxBefore?.identity.sendingAs === "me@gmail-mail.io" && ctxBefore.identity.canSend === true && ctxBefore.identity.block === null,
    JSON.stringify(ctxBefore?.identity)
  );
  check("a contact the message did not recommend gets no dialog", (await getChatSendContext(msg!.id, other!.id)) === null);
  check("a foreign message gets no dialog", (await getChatSendContext(foreignMsg!.id, contact!.id)) === null);

  console.log("a send");
  const ok = await send();
  check("it is queued", ok.ok === true, JSON.stringify(ok));
  check("nothing goes out during the undo window", sends.length === 0 && (await claims()).length === 0);
  const pendingCtx = await getChatSendContext(msg!.id, contact!.id);
  check("the dialog already treats a queued send as sent", Boolean(pendingCtx?.alreadySent));
  const flushed = await flush();
  check("it sends once the window lapses", flushed.join() === "sent", flushed.join());
  check("exactly one message went out", sends.length === 1);
  const mime = decodeRaw(sends[0]!.raw);
  check("to the contact's address, from the connected account", /^To: ben@acme-corp\.io$/m.test(mime) && /From: .*me@gmail-mail\.io/.test(mime), mime);
  check("with the subject and body as confirmed", /^Subject: Hello$/m.test(mime) && mime.endsWith("Hi Ben, a quick call Thursday?"));
  const rows = await claims();
  check("one interaction records it, keyed to this message and person", rows.length === 1 && rows[0]!.externalId === chatSendExternalId(msg!.id, contact!.id) && rows[0]!.direction === "out" && rows[0]!.interactionType === "email");
  check("holding the exact text sent", rows[0]?.rawNotes === "Hi Ben, a quick call Thursday?");
  const again = await send();
  check("sending again is refused", !again.ok && again.reason === "already_sent");
  check("and no second mail went out", sends.length === 1);
  const touched = await db.query.contacts.findFirst({ where: eq(contacts.id, contact!.id), columns: { lastInteractionAt: true } });
  check("the contact's last touch moved", Boolean(touched?.lastInteractionAt));
  const ctxAfter = await getChatSendContext(msg!.id, contact!.id);
  check("the dialog now says it was sent", Boolean(ctxAfter?.alreadySent));
  const loaded = (await getChatThread(thread!.id))!;
  check("a reloaded thread shows it as sent", Boolean(loaded.sent[msg!.id]?.[contact!.id]), JSON.stringify(loaded.sent));

  // The lookup used to take the first 500 of the user's sends, in no order, from every
  // thread. 600 sends from other messages must neither hide this one nor leak into it.
  await db.insert(interactions).values(
    Array.from({ length: 600 }, () => ({
      userId: USER,
      contactId: contact!.id,
      interactionType: "email" as const,
      source: "chat_send",
      direction: "out" as const,
      externalId: chatSendExternalId(crypto.randomUUID(), contact!.id),
      interactionDate: new Date(),
    }))
  );
  // Re-insert the real claim so it sits physically AFTER the 600: an unordered scan with a
  // row cap (what PGlite does) would then miss it, which is the bug this pins.
  const [real] = await claims();
  await db.delete(interactions).where(eq(interactions.id, real!.id));
  await db.insert(interactions).values({ ...real!, id: undefined });
  const crowded = (await getChatThread(thread!.id))!;
  check("past 500 sends elsewhere, the thread still shows its own", Boolean(crowded.sent[msg!.id]?.[contact!.id]), JSON.stringify(crowded.sent));
  check("and only its own", Object.keys(crowded.sent).length === 1, `${Object.keys(crowded.sent).length} messages`);

  console.log("a double click");
  await reset();
  const [a, b] = await Promise.all([send(), send()]);
  await flush();
  check("exactly one of two simultaneous sends goes out", sends.length === 1, `${sends.length} sends`);
  check("the other is told it was already sent", [a, b].filter((r) => r.ok).length === 1 && [a, b].some((r) => !r.ok && r.reason === "already_sent"), JSON.stringify([a, b]));

  console.log("who it can go to");
  await reset();
  check("a contact the message did not recommend is refused", (await send({ contactId: other!.id, shownTo: "nr@acme-corp.io" })).ok === false);
  check("a foreign contact is refused", (await send({ contactId: foreign!.id, shownTo: "f@acme-corp.io" })).ok === false);
  check("a foreign message is refused", (await send({ messageId: foreignMsg!.id })).ok === false);
  check("a non-uuid id is refused", (await send({ messageId: "x" })).ok === false);
  const wrongShown = await send({ shownTo: "someone@else.io" });
  check("an address that is not what was shown is refused", !wrongShown.ok && wrongShown.reason === "changed_recipient");
  check("nothing went out for any of those", sends.length === 0 && (await claims()).length === 0 && (await outbox()).length === 0);

  await db.update(contacts).set({ email: "a@b.com, c@d.com" }).where(eq(contacts.id, contact!.id));
  const two = await send({ shownTo: "a@b.com, c@d.com" });
  check("a stored pair of addresses is refused, not mailed to both", !two.ok && two.reason === "invalid_recipient" && sends.length === 0);
  await db.update(contacts).set({ email: "ben@example.com" }).where(eq(contacts.id, contact!.id));
  const ph = await send({ shownTo: "ben@example.com" });
  check("a placeholder address is refused", !ph.ok && ph.reason === "placeholder" && sends.length === 0);
  await db.update(contacts).set({ email: null }).where(eq(contacts.id, contact!.id));
  const none = await send({ shownTo: "" });
  check("no address is refused", !none.ok && none.reason === "no_email");
  await db.update(contacts).set({ email: "ben@acme-corp.io" }).where(eq(contacts.id, contact!.id));

  console.log("Gmail says no");
  await reset();
  mode = "http400";
  await send();
  const refused = await flush();
  check("a Gmail refusal fails the send", refused.join() === "failed", refused.join());
  check("and records nothing as sent", (await claims()).length === 0);
  mode = "ok";
  const retry = await send();
  await flush();
  check("so a retry goes through", retry.ok === true && sends.length === 2 && (await claims()).length === 1, JSON.stringify(retry));
  await reset();
  mode = "http500";
  await send();
  check("a Gmail 5xx is retried later, not dropped", (await flush()).join() === "retry" && (await outbox())[0]?.status === "queued");

  console.log("Gmail may have said yes");
  await reset();
  mode = "network";
  await send();
  check("a dropped connection is held for a check, not failed", (await flush()).join() === "retry");
  check("and marked as possibly sent", (await outbox())[0]?.failureKind === "ambiguous");
  mode = "ok";
  const blocked = await send();
  check("so a second click cannot mail them twice", !blocked.ok && blocked.reason === "already_sent" && sends.length === 1);
  // Gmail's rfc822msgid search finds nothing (the stub passes non-send URLs to the real fetch,
  // so stub the search too): the retry must then give up rather than resend blind.
  const flushBlind = async () => {
    const searchFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/messages?q=")) return new Response("nope", { status: 500 });
      return searchFetch(input, init);
    }) as typeof fetch;
    const outcomes = await flush();
    globalThis.fetch = searchFetch;
    return outcomes;
  };
  const second = await flushBlind();
  check("a retry that cannot check Sent gives up instead of resending", second.join() === "failed" && sends.length === 1, second.join());
  await reset();
  mode = "noid";
  await send();
  check("a success with no message id is ambiguous too", (await flush()).join() === "retry" && (await outbox())[0]?.failureKind === "ambiguous");

  console.log("consent and limits");
  await reset();
  await db.update(gmailConnections).set({ scopes: GOOGLE_SCOPES.gmailRead }).where(eq(gmailConnections.userId, USER));
  const noScope = await send();
  check("without the send permission, nothing is queued or sent", !noScope.ok && noScope.reason === "missing_scope" && sends.length === 0 && (await outbox()).length === 0);
  await db.update(gmailConnections).set({ scopes: `${GOOGLE_SCOPES.gmailRead} ${GOOGLE_SCOPES.gmailSend}`, status: "needs_reauth" }).where(eq(gmailConnections.userId, USER));
  const stale = await send();
  check("a connection that needs reconnecting is reported as such", !stale.ok && stale.reason === "needs_reconnect" && sends.length === 0);
  await db.update(gmailConnections).set({ status: "active" }).where(eq(gmailConnections.userId, USER));
  await db.delete(gmailConnections).where(eq(gmailConnections.userId, USER));
  const blockedCtx = await getChatSendContext(msg!.id, contact!.id);
  check("with no mailbox the dialog is told why, and which to connect", blockedCtx?.identity.block?.reason === "not_connected" && blockedCtx.identity.canSend === false, JSON.stringify(blockedCtx?.identity));
  const notConn = await send();
  check("no Gmail at all is reported as not connected", !notConn.ok && notConn.reason === "not_connected" && sends.length === 0);
  await db.insert(gmailConnections).values({
    userId: USER,
    emailAddress: "me@gmail-mail.io",
    accessTokenEncrypted: encrypt("access-token"),
    refreshTokenEncrypted: encrypt("refresh-token"),
    tokenExpiresAt: new Date(Date.now() + 3_600_000),
    scopes: `${GOOGLE_SCOPES.gmailRead} ${GOOGLE_SCOPES.gmailSend}`,
  });

  await reset();
  const [m2, m3, m4, m5, m6, m7, m8, m9, m10, m11] = await Promise.all(
    Array.from({ length: 10 }, () =>
      db.insert(chatMessages).values({ threadId: thread!.id, userId: USER, role: "assistant", content: "x", recommendations: [rec(contact!.id)] }).returning().then((r) => r[0]!)
    )
  );
  const results: boolean[] = [];
  for (const m of [m2, m3, m4, m5, m6, m7, m8, m9, m10, m11]) {
    results.push((await send({ messageId: m!.id })).ok);
  }
  check("ten sends in the window are all queued", results.every(Boolean), JSON.stringify(results));
  const eleventh = await send({ messageId: msg!.id });
  check("the eleventh is rate limited, and nothing more is queued", !eleventh.ok && eleventh.reason === "rate_limited" && (await outbox()).length === 10);

  await reset();
  // The cap is shared by every kind of 1:1 send, so filling it from another origin counts.
  const { dailyCap } = await getSendCapability(USER);
  await db.execute(sql`INSERT INTO email_sends (user_id, provider, from_email, to_emails, subject, body_text, origin, status, send_at, rfc_message_id)
    SELECT ${USER}, 'gmail', 'me@gmail-mail.io', '["x@acme-corp.io"]'::jsonb, 's', 'b', 'follow_up', 'sent', now(), '<cap-' || g || '@orbit.mail>' FROM generate_series(1, ${dailyCap}::int) g`);
  const capped = await send();
  check("the daily cap stops a send", !capped.ok && capped.reason === "cap_reached" && sends.length === 0, JSON.stringify(capped));

  console.log("from the composer");
  await reset();
  await db.delete(contactIdentities).where(eq(contactIdentities.userId, USER));
  await db.insert(contactIdentities).values({ userId: USER, contactId: contact!.id, kind: "email", value: "ben@home.io" });
  const compose = (over: Partial<ComposeInput> = {}) =>
    sendComposed(USER, {
      to: ["ben@acme-corp.io"],
      cc: [],
      bcc: [],
      contactId: contact!.id,
      chat: { messageId: msg!.id },
      fromName: null,
      subject: "Hello",
      body: "Hi Ben, a quick call Thursday?",
      ...over,
    });
  const outboxAfter = async (over: Partial<ComposeInput> = {}) => {
    await reset();
    const r = await compose(over);
    if (!r.ok) throw new Error(r.message);
    return (await outbox())[0]!;
  };

  const row = await outboxAfter();
  check("a chat draft sent from the composer is queued as chat's", row.origin === "chat" && row.originRef === msg!.id && row.idempotencyKey === chatSendExternalId(msg!.id, contact!.id));
  check("against the person it was written for", row.contactIds.join() === contact!.id);
  check("with no subject it says Following up", (await outboxAfter({ subject: "" })).subject === "Following up");
  await flush();
  check("once sent, the thread shows it", Boolean((await getChatThread(thread.id!))!.sent[msg!.id]?.[contact!.id]));
  const againComposed = await compose();
  const viaVoice = await send();
  check("sending it again is refused, from either path", !againComposed.ok && againComposed.reason === "chat_refused" && !viaVoice.ok && viaVoice.reason === "already_sent", JSON.stringify([againComposed, viaVoice]));

  await reset();
  const [first, twin] = await Promise.all([compose(), compose()]);
  const loser = [first, twin].find((r) => !r.ok);
  check("a double click queues once", (await outbox()).length === 1 && loser?.ok === false && loser.reason === "chat_refused" && /already sent/.test(loser.message), JSON.stringify([first, twin]));

  await reset();
  const refusedAs = async (label: string, message: RegExp, over: Partial<ComposeInput> = {}) => {
    const r = await compose(over);
    check(`${label} is refused`, !r.ok && r.reason === "chat_refused" && message.test(r.message) && (await outbox()).length === 0, JSON.stringify(r));
  };
  await refusedAs("another To", /address changed/, { to: ["someone@else.io"] });
  await refusedAs("a second To", /only goes to/, { to: ["ben@acme-corp.io", "ben@home.io"] });
  await refusedAs("a Cc", /only goes to/, { cc: ["ben@home.io"] });
  await refusedAs("a Bcc", /only goes to/, { bcc: ["ben@home.io"] });
  await refusedAs("a contact the answer never named", /isn’t available/, { contactId: other!.id, to: ["nr@acme-corp.io"] });
  await refusedAs("no contact", /isn’t available/, { contactId: null });
  await refusedAs("someone else’s message", /isn’t available/, { chat: { messageId: foreignMsg!.id } });
  await db.update(contacts).set({ email: "ben@new-acme.io" }).where(eq(contacts.id, contact!.id));
  await refusedAs("the contact’s address changed since", /address changed/);
  await db.update(contacts).set({ email: null }).where(eq(contacts.id, contact!.id));
  await refusedAs("the contact’s address removed", /address changed/);
  await db.update(contacts).set({ email: "ben@acme-corp.io" }).where(eq(contacts.id, contact!.id));

  check("a second saved address of theirs is fine", (await compose({ to: ["ben@home.io"] })).ok);
  const plain = await outboxAfter({ chat: undefined });
  check("without chat, origin is compose and nothing is keyed", plain.origin === "compose" && plain.idempotencyKey === null);
  await db.delete(contactIdentities).where(eq(contactIdentities.userId, USER));

  console.log("what became of it");
  const sentIn = async () => (await getChatThread(thread!.id))!.sent[msg!.id]?.[contact!.id];
  const waiting = await outboxAfter();
  check("a chat email still waiting to go shows in its thread", (await sentIn()) === waiting.sendAt.toISOString());
  const [pending] = await listContactPendingSends(USER, contact!.id);
  check("a waiting chat email says which answer it is from", pending?.chatMessageId === msg!.id);
  const [early] = await db
    .insert(interactions)
    .values({ userId: USER, contactId: contact!.id, interactionType: "email", source: "chat_send", externalId: waiting.idempotencyKey, interactionDate: new Date(Date.now() - 60_000) })
    .returning();
  check("a logged send wins over a waiting one", (await sentIn()) === early!.interactionDate.toISOString());
  await db.delete(interactions).where(eq(interactions.id, early!.id));
  await cancelEmailSend(USER, waiting.id);
  check("and not once it is cancelled", (await sentIn()) === undefined);
  const resent = await compose();
  const [resentRow] = (await outbox()).filter((r) => r.status === "queued");
  check("cancelled for Edit, it goes out again as that answer’s draft, and only once", resent.ok && resentRow?.originRef === msg!.id && !(await compose()).ok);

  const markSent = async (channel: "email" | "linkedin_message", contactId = contact!.id) => {
    const marked = await completeFollowUpWithTouch(contactId, { channel, notes: "Hi Ben", chatMessageId: msg!.id });
    const logged = await db.query.interactions.findFirst({ where: eq(interactions.id, marked.snapshot.interactionId) });
    return { ...marked, logged: logged! };
  };
  await reset();
  const mark = await markSent("email");
  check(
    "an email marked as sent shows in the thread",
    (await sentIn()) !== undefined && mark.logged.source === "chat_send" && mark.logged.externalId === chatSendExternalId(msg!.id, contact!.id)
  );
  check("then Orbit won’t send it as well", !(await compose()).ok && (await outbox()).length === 0);
  const undone = await undoFollowUpTouchAction(mark.snapshot);
  check("Undo of the mark brings the draft back", undone.restored && (await sentIn()) === undefined);
  const linkedin = await markSent("linkedin_message");
  check("a LinkedIn message marked as sent leaves the email draft unsent", (await sentIn()) === undefined && linkedin.logged.source === "follow_up");
  const stranger = await markSent("email", other!.id);
  check("an answer that never named them marks nothing in chat", stranger.logged.source === "follow_up" && stranger.logged.externalId === null);
  await markSent("email");
  const twice = await markSent("email");
  check("marked twice, the second is an ordinary touch", twice.logged.source === "follow_up" && twice.logged.externalId === null);

  console.log("the card that proposed it");
  const sink = createProposalSink({ contacts: new Map([[contact!.id, "Ben Carter"], [other!.id, "Not Recommended"]]) });
  sink.propose("create_reminder", { title: "Not an email" });
  sink.propose("draft_email", { contactId: contact!.id, body: "Hi Ben" });
  sink.propose("draft_email", { contactId: other!.id, body: "Hi there" });
  sink.propose("draft_email", { contactId: contact!.id, body: "Hi Ben, or tea?" });
  const allDone = sink.list().map((a) => ({ ...a, status: "done" as const }));
  const withWaiting = (...cards: number[]) => allDone.map((a, i) => (cards.includes(i) ? { ...a, status: "proposed" as const } : a));
  /** What is on record is by person, so an email that isn't going frees both of his. */
  const benWaits = withWaiting(1, 3);
  const answerOf = async (userId: string) =>
    (await db.insert(chatMessages).values({ threadId: thread!.id, userId, role: "assistant", content: "x", proposedActions: allDone }).returning())[0]!.id;
  const [cardMsg, theirCardMsg] = [await answerOf(USER), await answerOf("someone-else")];
  const cardsAre = async (expected: unknown, id = cardMsg) => {
    const now = (await db.query.chatMessages.findFirst({ where: eq(chatMessages.id, id) }))!.proposedActions!;
    // Key by key: jsonb keeps its own order inside an object, and the array's order is ours.
    return isDeepStrictEqual(now, expected);
  };
  /** Ben's email from this answer, just queued, with every card in the answer done. */
  const queuedFromCard = async () => {
    await db.update(chatMessages).set({ proposedActions: allDone }).where(eq(chatMessages.id, cardMsg));
    return outboxAfter({ chat: { messageId: cardMsg } });
  };

  let fromCard = await queuedFromCard();
  check("cancelling the email puts his cards back to waiting, and no other card", (await cancelEmailSend(USER, fromCard.id)) === "canceled" && (await cardsAre(benWaits)));
  await db.update(chatMessages).set({ proposedActions: allDone }).where(eq(chatMessages.id, cardMsg));
  check("cancelling it again changes nothing", (await cancelEmailSend(USER, fromCard.id)) === "canceled" && (await cardsAre(allDone)));
  fromCard = await queuedFromCard();
  await db
    .update(chatMessages)
    .set({ proposedActions: allDone.map((a, i) => (i === 1 ? { ...a, status: "committing" as const } : a)) })
    .where(eq(chatMessages.id, cardMsg));
  await cancelEmailSend(USER, fromCard.id);
  check("a card whose marking died halfway waits again too", await cardsAre(benWaits));

  await queuedFromCard();
  mode = "http400";
  check("an email Gmail refuses does the same", (await flush()).join() === "failed" && (await cardsAre(benWaits)));
  await queuedFromCard();
  mode = "network";
  const unsure = [...(await flush()), ...(await flushBlind())].join();
  check("one that may have gone leaves its card done", unsure === "retry,failed" && (await cardsAre(allDone)), unsure);
  fromCard = await queuedFromCard();
  mode = "network";
  const retried = (await flush()).join();
  const stopped = await cancelEmailSend(USER, fromCard.id);
  check("and so does cancelling it before it is tried again", retried === "retry" && stopped === "maybe_sent" && (await cardsAre(allDone)), `${retried} ${stopped}`);

  fromCard = await queuedFromCard();
  await db.update(emailSends).set({ originRef: theirCardMsg }).where(eq(emailSends.id, fromCard.id));
  await cancelEmailSend(USER, fromCard.id);
  check("nobody else’s card is touched", (await cardsAre(allDone, theirCardMsg)) && (await cardsAre(allDone)));

  const reopen = async (id = cardMsg) => (await reopenProposedEmail(id, allDone[1]!.id, contact!.id)).ok;
  await queuedFromCard();
  check("a card isn’t reopened while its email is waiting to go", !(await reopen()) && (await cardsAre(allDone)));
  await flush();
  check("nor once it has gone", !(await reopen()) && (await cardsAre(allDone)));
  await reset();
  const marked = await completeFollowUpWithTouch(contact!.id, { channel: "email", notes: "Hi Ben", chatMessageId: cardMsg });
  check("nor while it is marked as sent", !(await reopen()) && (await cardsAre(allDone)));
  await undoFollowUpTouchAction(marked.snapshot);
  check("it is once the mark is undone, and his other card stays done", (await reopen()) && (await cardsAre(withWaiting(1))));
  check("and a card already waiting is fine", (await reopen()) && (await cardsAre(withWaiting(1))));
  await reopen(theirCardMsg);
  check("someone else’s card stays as it is", await cardsAre(allDone, theirCardMsg));

  console.log("an answer deleted while its email waits");
  await queuedFromCard();
  const [tied] = await listContactPendingSends(USER, contact!.id);
  await db.delete(chatMessages).where(eq(chatMessages.id, cardMsg));
  const [loose] = await listContactPendingSends(USER, contact!.id);
  check("the waiting email stops naming it", tied?.chatMessageId === cardMsg && loose?.id === tied.id && loose.chatMessageId === null, JSON.stringify([tied, loose]));
  await cancelEmailSend(USER, loose!.id);
  const edited = await compose({ chat: editRequest(contact!.id, loose!).chat });
  check("so Edit opens an email that can be sent", edited.ok, JSON.stringify(edited));

  const long = await outboxAfter({ body: "x".repeat(4_001) });
  check("an email over 4,000 characters goes out whole", long.origin === "chat" && long.bodyText.length === 4_001, String(long.bodyText.length));

  console.log("the source");
  const src = await import("node:fs").then((fs) => fs.readFileSync("src/actions/chat-send.ts", "utf8"));
  check("the action takes no recipient argument", !/\bto\??:\s*string/.test(src.slice(src.indexOf("export async function sendChatDraftViaGmail"), src.indexOf("}): Promise<ChatSendResult>"))));
  check("the send goes through the outbox, keyed per message and person", /enqueueEmail\(/.test(src) && /idempotencyKey: chatSendExternalId\(/.test(src) && !/sendGmailMessage/.test(src));

  if (failures) throw new Error(`${failures} check(s) failed`);
  console.log("\nAll chat send checks passed");
}

// Every script of a run shares one database: the next one's drain would send what waits here, and
// a script that connects its own Gmail for `demo-user` would find this one's in the way.
run(() =>
  main().finally(async () => {
    const db = await getDb();
    await db.delete(emailSends).where(eq(emailSends.userId, USER));
    await db.delete(gmailConnections).where(eq(gmailConnections.userId, USER));
  })
);
