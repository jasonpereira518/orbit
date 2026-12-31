/**
 * Compose: context, recipient search, sending (signature, CC/BCC, contact matching, the
 * follow-up it answers), and what the contact page says about an email that hasn't gone —
 * through the real outbox with a fake Gmail provider.
 * Run: npx tsx scripts/smoke-email-compose.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

import { eq, sql } from "drizzle-orm";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PendingSends } from "../src/components/email/pending-sends";
import { getDb, rowsOf } from "../src/db";
import * as schema from "../src/db/schema";
import { encrypt } from "../src/lib/crypto";
import { GOOGLE_SCOPES } from "../src/lib/google-scopes";
import "../src/lib/email/origin-registrations";
import {
  dismissFailedSend,
  getComposeContext,
  listContactPendingSends,
  retryFailedSend,
  searchRecipients,
  sendComposed,
  type PendingSend,
} from "../src/lib/email/compose";
import { composeSendInputSchema } from "../src/lib/email/action-input";
import { attachmentPrefixFor } from "../src/lib/email/attachment-paths";
import { setAttachmentBlobClientForTests } from "../src/lib/email/attachments";
import { cancelEmailSend, dispatchEmailSend } from "../src/lib/email/outbox";
import { setProviderOverride } from "../src/lib/email/providers";
import { MailProviderError, type MailProvider, type OutboundMessage, type ProviderSendOptions } from "../src/lib/email/providers/types";
import { saveEmailSignature } from "../src/lib/email/settings";
import { setOutlookSendOverride } from "../src/lib/email/sender";
import { MICROSOFT_SCOPES } from "../src/lib/microsoft-scopes";
import { purgeUserData } from "../src/lib/user-data";

const USER = "smoke-email-compose-user";
const OTHER = "smoke-email-compose-other";
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}
const sent: OutboundMessage[] = [];
const sentOpts: ProviderSendOptions[] = [];
/** Set to make the next send fail that way. */
let failNext: "ambiguous" | "transient" | null = null;
const fake: MailProvider = {
  id: "gmail",
  async identity() {
    return { email: "me@acme-corp.io" };
  },
  async send(_u, msg, opts) {
    const kind = failNext;
    failNext = null;
    if (kind) throw new MailProviderError(kind, `fake ${kind}`);
    sent.push(msg);
    sentOpts.push(opts);
    return { providerMessageId: `pm-${sent.length}`, providerThreadId: "pt" };
  },
  async findSent() {
    return null;
  },
};
async function resetBucket() {
  const db = await getDb();
  await db.execute(sql`DELETE FROM rate_limit_buckets WHERE bucket = ${`emailSend:${USER}`}`);
}
async function flush() {
  const db = await getDb();
  await db.execute(sql`UPDATE email_sends SET send_at = now() - interval '1 second' WHERE user_id = ${USER} AND status = 'queued'`);
  const rows = rowsOf<{ id: string }>(await db.execute(sql`SELECT id FROM email_sends WHERE user_id = ${USER} AND status = 'queued'`));
  for (const r of rows) await dispatchEmailSend(r.id);
}
/** One pending email as the contact page draws it: its words, and which buttons it offers. */
function drawn(send: PendingSend) {
  const html = renderToStaticMarkup(
    createElement(
      AppRouterContext.Provider,
      { value: { refresh() {} } as AppRouterInstance },
      createElement(PendingSends, { contactId: "c", contactName: "Maya", sends: [send] })
    )
  );
  const buttons = [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, "")).join();
  return { text: html.replace(/<button.*?<\/button>/g, "").replace(/<[^>]+>/g, " "), buttons };
}

async function main() {
  const db = await getDb();
  for (const u of [USER, OTHER]) await purgeUserData(u, { keepSettings: false }).catch(() => {});
  await resetBucket();
  setProviderOverride("gmail", fake);
  try {
    const [maya] = await db
      .insert(schema.contacts)
      .values({ userId: USER, fullName: "Maya Lin", firstName: "Maya", email: "Maya@Work.io", followUpStatus: "due", nextFollowUpAt: new Date(), linkedinUrl: "https://www.linkedin.com/in/maya-lin", phone: "+1 555 0100" })
      .returning();
    await db.insert(schema.contactIdentities).values({ userId: USER, contactId: maya!.id, kind: "email", value: "maya@home.io" });
    const [sam] = await db.insert(schema.contacts).values({ userId: USER, fullName: "Sam Ortiz", email: "sam@work.io" }).returning();
    const [foreign] = await db.insert(schema.contacts).values({ userId: OTHER, fullName: "Maya Other", email: "maya@else.io" }).returning();

    console.log("context");
    const noConn = await getComposeContext(USER, maya!.id);
    check("not connected is reported, not thrown", noConn?.capability.ok === false);
    check(
      "the contact's addresses, primary first",
      JSON.stringify(noConn?.contact?.emails) === JSON.stringify(["maya@work.io", "maya@home.io"]),
      JSON.stringify(noConn?.contact?.emails)
    );
    check(
      "their LinkedIn and phone",
      noConn?.contact?.linkedinUrl === "https://www.linkedin.com/in/maya-lin" && noConn.contact.phone === "+1 555 0100",
      JSON.stringify(noConn?.contact)
    );
    check("no history, no last channel", noConn?.contact?.lastChannel === null);
    const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
    await db.insert(schema.interactions).values(
      (["email", "linkedin_message", "note"] as const).map((interactionType, i) => ({
        userId: USER,
        contactId: maya!.id,
        interactionType,
        interactionDate: daysAgo(3 - i),
      }))
    );
    const lastChannel = (await getComposeContext(USER, maya!.id))?.contact?.lastChannel;
    check("the newest message says where, a newer note doesn't", lastChannel === "linkedin", String(lastChannel));
    // The send checks below count Maya's history.
    await db.delete(schema.interactions).where(eq(schema.interactions.contactId, maya!.id));
    check("someone else's contact gives no context", (await getComposeContext(USER, foreign!.id)) === null);
    check("compose without a contact works", (await getComposeContext(USER, null))?.contact === null);

    await db.insert(schema.gmailConnections).values({
      userId: USER,
      emailAddress: "me@acme-corp.io",
      accessTokenEncrypted: encrypt("t"),
      refreshTokenEncrypted: encrypt("r"),
      tokenExpiresAt: new Date(Date.now() + 3_600_000),
      scopes: GOOGLE_SCOPES.gmailSend,
      status: "active",
    });
    await saveEmailSignature(USER, "Jason\nOrbit");
    const ctx = await getComposeContext(USER, maya!.id);
    check("connected capability and signature", ctx?.capability.ok === true && ctx.signature === "Jason\nOrbit");

    console.log("recipient search");
    const byName = await searchRecipients(USER, "maya");
    check("a name finds every address of that person", byName.map((r) => r.email).sort().join() === "maya@home.io,maya@work.io", JSON.stringify(byName));
    check("never another user's contacts", !byName.some((r) => r.email === "maya@else.io"));
    const byEmail = await searchRecipients(USER, "sam@");
    check("an address fragment finds it", byEmail.length === 1 && byEmail[0]!.contactId === sam!.id, JSON.stringify(byEmail));
    check("a blank query finds nothing", (await searchRecipients(USER, "  ")).length === 0);

    console.log("send");
    const bad = await sendComposed(USER, { to: ["not an address"], cc: [], bcc: [], subject: "Hi", body: "Hello", contactId: maya!.id, fromName: "Jason" });
    check("a bad address is refused with copy", !bad.ok && bad.reason === "invalid_recipient" && !bad.message.endsWith("."), JSON.stringify(bad));
    const empty = await sendComposed(USER, { to: ["maya@work.io"], cc: [], bcc: [], subject: "Hi", body: "  ", contactId: maya!.id, fromName: "Jason" });
    check("an empty body is refused", !empty.ok && empty.reason === "empty_body");
    const long = await sendComposed(USER, { to: ["maya@work.io"], cc: [], bcc: [], subject: "x".repeat(201), body: "Hi", contactId: null, fromName: null });
    check("an over-long subject is refused", !long.ok && long.reason === "too_long");
    const letter = await sendComposed(USER, { to: ["maya@work.io"], cc: [], bcc: [], subject: "Hi", body: `${"An update. ".repeat(460)}Reply by Friday.`, contactId: null, fromName: null });
    check("so is an over-long body, never sent without its ending", !letter.ok && letter.reason === "too_long", JSON.stringify(letter));

    await resetBucket();
    const ok = await sendComposed(USER, {
      to: ["maya@work.io"],
      cc: ["sam@work.io"],
      bcc: ["boss@acme-corp.io"],
      subject: "Coffee next week?",
      body: "Hi Maya,\n\nCoffee next week?",
      contactId: maya!.id,
      fromName: "Jason",
    });
    check("queued", ok.ok, JSON.stringify(ok));
    check("nothing goes out during the undo window", sent.length === 0);
    await flush();
    const msg = sent[0];
    check("sent once", sent.length === 1);
    check("signature appended with the delimiter", msg?.bodyText === "Hi Maya,\n\nCoffee next week?\n\n-- \nJason\nOrbit", JSON.stringify(msg?.bodyText));
    check("cc and bcc carried", msg?.cc.join() === "sam@work.io" && msg.bcc.join() === "boss@acme-corp.io");
    check("from name carried", msg?.from.name === "Jason");
    const mayaLog = await db.select().from(schema.interactions).where(eq(schema.interactions.contactId, maya!.id));
    const samLog = await db.select().from(schema.interactions).where(eq(schema.interactions.contactId, sam!.id));
    check("logged on the To contact and the CC contact", mayaLog.length === 1 && samLog.length === 1 && mayaLog[0]!.source === "email_send");
    const after = await db.query.contacts.findFirst({ where: eq(schema.contacts.id, maya!.id) });
    check("emailing someone answers their due follow-up", after?.followUpStatus === "none");

    console.log("whose timeline it lands on");
    const person = async (fullName: string, email: string | null) =>
      (await db.insert(schema.contacts).values({ userId: USER, fullName, email, followUpStatus: "due", nextFollowUpAt: new Date() }).returning())[0]!;
    const sendFrom = async (contactId: string, to: string[]) => {
      await resetBucket();
      const r = await sendComposed(USER, { to, cc: [], bcc: [], subject: "Hi", body: "Hello", contactId, fromName: null });
      if (!r.ok) throw new Error(r.message);
      await flush();
    };
    const logged = async (contactId: string) =>
      (await db.select().from(schema.interactions).where(eq(schema.interactions.contactId, contactId))).length;
    const ada = await person("Ada NoEmail", null);
    await sendFrom(ada.id, ["ada@newplace.io"]);
    const adaAfter = await db.query.contacts.findFirst({ where: eq(schema.contacts.id, ada.id) });
    check("a typed address for someone with none saved is theirs", (await logged(ada.id)) === 1 && adaAfter?.followUpStatus === "none", JSON.stringify([await logged(ada.id), adaAfter?.followUpStatus]));
    const samBefore = await logged(sam!.id);
    await sendFrom(ada.id, ["sam@work.io"]);
    check("…unless it is someone else's", (await logged(ada.id)) === 1 && (await logged(sam!.id)) === samBefore + 1);
    const alice = await person("Alice Shared", "team@smallfirm.io");
    const bob = await person("Bob Shared", "team@smallfirm.io");
    await sendFrom(bob.id, ["team@smallfirm.io"]);
    check("an address two people share is the one's you wrote from", (await logged(alice.id)) === 0 && (await logged(bob.id)) === 1, JSON.stringify([await logged(alice.id), await logged(bob.id)]));
    await sendFrom(alice.id, ["team@smallfirm.io"]);
    check("…whichever of them it is", (await logged(alice.id)) === 1 && (await logged(bob.id)) === 1, JSON.stringify([await logged(alice.id), await logged(bob.id)]));
    await sendFrom(alice.id, ["stranger@nowhere.io"]);
    check("a new address for someone who has one is not", (await logged(alice.id)) === 1);
    const foreignBefore = await logged(foreign!.id);
    await sendFrom(foreign!.id, ["someone@nowhere.io"]);
    check("another user's contact is never logged on", (await logged(foreign!.id)) === foreignBefore);
    sent.length = 1;
    sentOpts.length = 1;

    console.log("choosing the mailbox");
    setOutlookSendOverride(true);
    setProviderOverride("outlook", { ...fake, id: "outlook" });
    await db.insert(schema.outlookConnections).values({
      userId: USER,
      emailAddress: "me@contoso.io",
      accessTokenEncrypted: encrypt("t"),
      refreshTokenEncrypted: encrypt("r"),
      tokenExpiresAt: new Date(Date.now() + 3_600_000),
      scopes: MICROSOFT_SCOPES.contacts,
      status: "active",
    });
    await resetBucket();
    const noSend = await sendComposed(USER, { to: ["maya@work.io"], cc: [], bcc: [], subject: "Via Outlook", body: "Hi", contactId: maya!.id, fromName: null, provider: "outlook" });
    check("choosing Outlook without Mail.Send is refused, not sent from Gmail", !noSend.ok && noSend.reason === "not_connected", JSON.stringify(noSend));
    await db.update(schema.outlookConnections).set({ scopes: MICROSOFT_SCOPES.mailSend }).where(eq(schema.outlookConnections.userId, USER));
    const viaOutlook = await sendComposed(USER, { to: ["maya@work.io"], cc: [], bcc: [], subject: "Via Outlook", body: "Hi", contactId: maya!.id, fromName: null, provider: "outlook" });
    const outlookRow = viaOutlook.ok ? await db.query.emailSends.findFirst({ where: eq(schema.emailSends.id, viaOutlook.sendId) }) : null;
    check("choosing Outlook queues from Outlook", outlookRow?.provider === "outlook" && outlookRow.fromEmail === "me@contoso.io", JSON.stringify(viaOutlook));
    if (!viaOutlook.ok) throw new Error("stop");
    const failOutlook = (id: string) => db.update(schema.emailSends).set({ status: "failed", failureKind: "permanent" }).where(eq(schema.emailSends.id, id));
    await failOutlook(viaOutlook.sendId);
    const outlookRetry = await retryFailedSend(USER, viaOutlook.sendId, null);
    const outlookRetryRow = outlookRetry.ok ? await db.query.emailSends.findFirst({ where: eq(schema.emailSends.id, outlookRetry.sendId) }) : null;
    check("a retry goes from the mailbox it was written in", outlookRetryRow?.provider === "outlook" && outlookRetryRow.fromEmail === "me@contoso.io", JSON.stringify({ outlookRetry, from: outlookRetryRow?.fromEmail }));
    if (!outlookRetry.ok) throw new Error("stop");
    await failOutlook(outlookRetry.sendId);
    await db.update(schema.outlookConnections).set({ scopes: MICROSOFT_SCOPES.contacts }).where(eq(schema.outlookConnections.userId, USER));
    const lost = await retryFailedSend(USER, outlookRetry.sendId, null);
    const lostRow = await db.query.emailSends.findFirst({ where: eq(schema.emailSends.id, outlookRetry.sendId) });
    check("  and when that mailbox can't send any more, it is refused, not sent from another", !lost.ok && lost.reason === "not_connected" && lostRow?.status === "failed", JSON.stringify(lost));
    await db.update(schema.outlookConnections).set({ scopes: MICROSOFT_SCOPES.mailSend, emailAddress: "new@contoso.io" }).where(eq(schema.outlookConnections.userId, USER));
    const swapped = await retryFailedSend(USER, outlookRetry.sendId, null);
    check("  nor from a different account since connected", !swapped.ok, JSON.stringify(swapped));
    await db.delete(schema.outlookConnections).where(eq(schema.outlookConnections.userId, USER));
    setOutlookSendOverride(null);
    setProviderOverride("outlook", null);

    console.log("pending on the contact page");
    await resetBucket();
    const q = await sendComposed(USER, { to: ["maya@work.io"], cc: [], bcc: [], subject: "Queued one", body: "Later", contactId: maya!.id, fromName: null });
    if (!q.ok) throw new Error("stop");
    const pending = await listContactPendingSends(USER, maya!.id);
    check("a queued send shows on the contact", pending.some((p) => p.id === q.sendId && p.status === "queued"));
    check("not on another contact", !(await listContactPendingSends(USER, sam!.id)).some((p) => p.id === q.sendId));
    check("not for another user", (await listContactPendingSends(OTHER, maya!.id)).length === 0);
    check("sent emails are not pending", !pending.some((p) => p.subject === "Coffee next week?"));

    await db.execute(sql`UPDATE email_sends SET status = 'failed', failure_kind = 'permanent' WHERE id = ${q.sendId}::uuid`);
    const failed = await listContactPendingSends(USER, maya!.id);
    check("a failed send shows as failed", failed.some((p) => p.id === q.sendId && p.status === "failed"));
    const retried = await retryFailedSend(USER, q.sendId, "Jason");
    check("retry queues a fresh copy", retried.ok && retried.sendId !== q.sendId, JSON.stringify(retried));
    if (!retried.ok) throw new Error("stop");
    const afterRetry = await listContactPendingSends(USER, maya!.id);
    check("and the failed one leaves the list", !afterRetry.some((p) => p.id === q.sendId));
    check("retrying it twice is refused", !(await retryFailedSend(USER, q.sendId, null)).ok);

    await db.execute(sql`UPDATE email_sends SET status = 'failed', failure_kind = 'ambiguous' WHERE id = ${retried.sendId}::uuid`);
    const amb = await retryFailedSend(USER, retried.sendId, "Jason");
    check("a possibly-sent email cannot be retried", !amb.ok && amb.reason === "not_retryable");
    check("another user cannot dismiss it", !(await dismissFailedSend(OTHER, retried.sendId)));
    check("but its owner can", await dismissFailedSend(USER, retried.sendId));
    check("dismissed rows leave the list", !(await listContactPendingSends(USER, maya!.id)).some((p) => p.id === retried.sendId));

    console.log("attachments and scheduling");
    setAttachmentBlobClientForTests({
      async head(p) { return { pathname: p, url: p, size: 4, contentType: "application/pdf" }; },
      async get() { return { bytes: new Uint8Array([37, 80, 68, 70]) }; },
      async del() {},
      async list() { return { blobs: [], hasMore: false }; },
    });
    await resetBucket();
    const file = { pathname: `${attachmentPrefixFor(USER)}a-x1.pdf`, filename: "a.pdf" };
    const withFile = await sendComposed(USER, { to: ["maya@work.io"], cc: [], bcc: [], subject: "Deck", body: "Attached", contactId: maya!.id, fromName: null, attachments: [file] });
    check("a send with a file queues", withFile.ok && !withFile.scheduled, JSON.stringify(withFile));
    if (!withFile.ok) throw new Error("stop");
    const [fileRow] = await db.select().from(schema.emailSends).where(eq(schema.emailSends.id, withFile.sendId));
    check("the row keeps the file", fileRow?.attachments?.[0]?.filename === "a.pdf", JSON.stringify(fileRow?.attachments));
    const theirs = await sendComposed(USER, { to: ["maya@work.io"], cc: [], bcc: [], subject: "Deck", body: "Attached", contactId: null, fromName: null, attachments: [{ pathname: `${attachmentPrefixFor(OTHER)}b.pdf`, filename: "b.pdf" }] });
    check("someone else's upload is refused", !theirs.ok, JSON.stringify(theirs));

    await resetBucket();
    const later = new Date(Date.now() + 2 * 3_600_000);
    const scheduled = await sendComposed(USER, { to: ["maya@work.io"], cc: [], bcc: [], subject: "Later", body: "Hi", contactId: maya!.id, fromName: null, scheduledFor: later.toISOString() });
    check("scheduledFor two hours out is scheduled", scheduled.ok && scheduled.scheduled && Math.abs(new Date(scheduled.sendAt).getTime() - later.getTime()) < 1000, JSON.stringify(scheduled));
    const tooSoon = await sendComposed(USER, { to: ["maya@work.io"], cc: [], bcc: [], subject: "Later", body: "Hi", contactId: null, fromName: null, scheduledFor: new Date(Date.now() - 60_000).toISOString() });
    check("a time in the past is refused", !tooSoon.ok, JSON.stringify(tooSoon));
    const listed = await listContactPendingSends(USER, maya!.id);
    check("the pending list shows the schedule", listed.some((p) => scheduled.ok && p.id === scheduled.sendId && p.scheduledFor !== null));
    check("and the file", listed.some((p) => p.id === withFile.sendId && p.attachments[0]?.filename === "a.pdf"));

    await db.execute(sql`UPDATE email_sends SET status = 'failed', failure_kind = 'permanent' WHERE id = ${withFile.sendId}::uuid`);
    await resetBucket();
    const again = await retryFailedSend(USER, withFile.sendId, null);
    if (!again.ok) throw new Error(`retry refused: ${JSON.stringify(again)}`);
    const [copy] = await db.select().from(schema.emailSends).where(eq(schema.emailSends.id, again.sendId));
    check("retry copies the files", copy?.attachments?.[0]?.blobKey === file.pathname);

    console.log("waiting for a retry");
    const listedNow = async (id: string) => (await listContactPendingSends(USER, maya!.id)).find((p) => p.id === id)!;
    /** The first attempt on a queued email, failing as told. The outbox queues it again for later. */
    const attempt = async (id: string, kind: "ambiguous" | "transient") => {
      await db.execute(sql`UPDATE email_sends SET send_at = now() - interval '1 second' WHERE id = ${id}::uuid`);
      failNext = kind;
      const outcome = await dispatchEmailSend(id);
      if (outcome !== "retry") throw new Error(`expected a retry, got ${outcome}`);
      return listedNow(id);
    };
    const queue = async (subject: string) => {
      await resetBucket();
      const res = await sendComposed(USER, { to: ["maya@work.io"], cc: [], bcc: [], subject, body: "Hi", contactId: maya!.id, fromName: null });
      if (!res.ok) throw new Error(`send refused: ${JSON.stringify(res)}`);
      return res.sendId;
    };
    if (!scheduled.ok) throw new Error("stop");
    const untried = await listedNow(scheduled.sendId);
    const untriedRow = drawn(untried);
    check("a scheduled email nobody has tried says when", untriedRow.text.includes("Scheduled "), untriedRow.text);
    check("  and offers Edit and Cancel", untriedRow.buttons === "Edit,Cancel", untriedRow.buttons);

    const maybe = await attempt(await queue("Timed out"), "ambiguous");
    check("a send that may have arrived is not a scheduled one", maybe.scheduledFor === null, String(maybe.scheduledFor));
    const maybeRow = drawn(maybe);
    check("  it says so, and that Orbit is trying again", /May have sent.*trying again/.test(maybeRow.text) && !maybeRow.text.includes("Scheduled"), maybeRow.text);
    check("  and offers no Edit: that text is a second email", maybeRow.buttons === "Cancel", maybeRow.buttons);

    const definite = await attempt(await queue("Refused for now"), "transient");
    check("a send that definitely didn't go is not a scheduled one either", definite.scheduledFor === null, String(definite.scheduledFor));
    const definiteRow = drawn(definite);
    check("  it says Orbit is trying again", /Didn’t send yet.*trying again/.test(definiteRow.text), definiteRow.text);
    check("  and can still be edited", definiteRow.buttons === "Edit,Cancel", definiteRow.buttons);

    // The page can be older than the first attempt, and still offer Edit on what was only scheduled.
    const tried = await attempt(scheduled.sendId, "ambiguous");
    check("once tried, a scheduled email is waiting for a retry", tried.scheduledFor === null && drawn(tried).buttons === "Cancel", drawn(tried).buttons);
    const staleEdit = await cancelEmailSend(USER, scheduled.sendId, { forEdit: true });
    check("Edit from a page that hasn't caught up is told it may have sent", staleEdit === "maybe_sent", staleEdit);
    check("  and leaves the email where it was", (await listedNow(scheduled.sendId))?.status === "queued");
    const definiteEdit = await cancelEmailSend(USER, definite.id, { forEdit: true });
    check("Edit takes one that definitely didn't go off the queue", definiteEdit === "canceled" && !(await listedNow(definite.id)), definiteEdit);
    for (const id of [maybe.id, scheduled.sendId]) await cancelEmailSend(USER, id);

    console.log("reply in thread");
    // Earlier scenarios leave queued sends. Drain them before creating this fixture so
    // unordered dispatch cannot make an older scenario the latest reply target.
    await flush();
    await resetBucket();
    const first = await sendComposed(USER, { to: ["maya@work.io"], cc: [], bcc: [], subject: "Coffee?", body: "Hi", contactId: maya!.id, fromName: null });
    if (!first.ok) throw new Error(`first send refused: ${JSON.stringify(first)}`);
    await flush();
    const replyCtx = await getComposeContext(USER, maya!.id);
    const target = replyCtx?.replyTargets.find((t) => t.source === "orbit");
    check("the composer offers the thread it just sent", target?.key === `orbit:${first.sendId}` && target.subject === "Coffee?", JSON.stringify(replyCtx?.replyTargets));
    check("no targets without a contact", (await getComposeContext(USER, null))?.replyTargets.length === 0);
    const reply = await sendComposed(USER, { to: ["maya@work.io"], cc: [], bcc: [], subject: "ignored", body: "Following up", contactId: maya!.id, fromName: null, replyTo: target!.key });
    check("a reply queues", reply.ok, JSON.stringify(reply));
    if (!reply.ok) throw new Error("stop");
    const [row] = await db.select().from(schema.emailSends).where(eq(schema.emailSends.id, reply.sendId));
    const [parent] = await db.select().from(schema.emailSends).where(eq(schema.emailSends.id, first.sendId));
    check("subject is Re: the original, not what was typed", row?.subject === "Re: Coffee?", row?.subject);
    check("it points at the parent", row?.inReplyToRfcId === parent?.rfcMessageId && row?.inReplyToSendId === first.sendId);
    check("same Gmail mailbox → the thread id rides along", row?.providerThreadId === "pt" && parent?.providerThreadId === "pt", `${row?.providerThreadId}/${parent?.providerThreadId}`);
    await flush();
    check("the provider gets In-Reply-To", sent[sent.length - 1]?.inReplyTo === parent?.rfcMessageId && sent[sent.length - 1]?.subject === "Re: Coffee?");
    check("and the thread id", sentOpts[sentOpts.length - 1]?.threadId === "pt");

    const gone = await sendComposed(USER, { to: ["maya@work.io"], cc: [], bcc: [], subject: "x", body: "y", contactId: maya!.id, fromName: null, replyTo: `orbit:${crypto.randomUUID()}` });
    check("an unknown key is refused, not sent as new", !gone.ok && gone.reason === "reply_gone", JSON.stringify(gone));
    const notTheirs = await sendComposed(OTHER, { to: ["maya@work.io"], cc: [], bcc: [], subject: "x", body: "y", contactId: null, fromName: null, replyTo: `orbit:${first.sendId}` });
    check("another user cannot reply into it", !notTheirs.ok && notTheirs.reason === "reply_gone");

    // Thread id only for the same mailbox: pretend the parent went from another address.
    await db.update(schema.emailSends).set({ fromEmail: "old@acme-corp.io" }).where(eq(schema.emailSends.id, first.sendId));
    await resetBucket();
    const cross = await sendComposed(USER, { to: ["maya@work.io"], cc: [], bcc: [], subject: "", body: "z", contactId: maya!.id, fromName: null, replyTo: `orbit:${first.sendId}` });
    const [crossRow] = cross.ok ? await db.select().from(schema.emailSends).where(eq(schema.emailSends.id, cross.sendId)) : [];
    check("another mailbox's thread → headers only, no thread id", crossRow?.inReplyToRfcId === parent?.rfcMessageId && crossRow?.providerThreadId === null, JSON.stringify(cross));
    if (cross.ok) await db.update(schema.emailSends).set({ status: "canceled" }).where(eq(schema.emailSends.id, cross.sendId));

    await db.execute(sql`UPDATE email_sends SET status = 'failed', failure_kind = 'permanent', provider_thread_id = 'pt' WHERE id = ${reply.sendId}::uuid`);
    await db.execute(sql`UPDATE email_sends SET dismissed_at = NULL WHERE id = ${reply.sendId}::uuid`);
    await resetBucket();
    const retriedReply = await retryFailedSend(USER, reply.sendId, null);
    check("retry queues", retriedReply.ok, JSON.stringify(retriedReply));
    const [retryRow] = retriedReply.ok ? await db.select().from(schema.emailSends).where(eq(schema.emailSends.id, retriedReply.sendId)) : [];
    check("retry keeps In-Reply-To and the parent", retryRow?.inReplyToRfcId === parent?.rfcMessageId && retryRow?.inReplyToSendId === first.sendId);
    const pendingReply = (await listContactPendingSends(USER, maya!.id)).find((p) => retriedReply.ok && p.id === retriedReply.sendId);
    check("a pending reply carries a copy key for Edit", retriedReply.ok && pendingReply?.replyKey === `copy:${retriedReply.sendId}`, JSON.stringify(pendingReply));
    check("a plain pending send has none", (await listContactPendingSends(USER, maya!.id)).filter((p) => p.id !== (retriedReply.ok ? retriedReply.sendId : "")).every((p) => p.replyKey === null));
    console.log("follow-up origin");
    // Nothing from the earlier scenarios may go out in the middle of these.
    await flush();
    const due = new Date();
    await db.update(schema.contacts).set({ followUpStatus: "due", nextFollowUpAt: due }).where(eq(schema.contacts.id, maya!.id));
    await db.insert(schema.reminders).values(
      ["Send Maya the deck", "Ask Maya about June"].map((title) => ({ userId: USER, contactId: maya!.id, title, dueDate: due, status: "pending" as const }))
    );
    const [card] = await db
      .insert(schema.recommendations)
      .values({ userId: USER, contactId: maya!.id, kind: "heads_up", score: 40, bucket: "today", expiresAt: new Date(Date.now() + 86_400_000), inputsHash: "h" })
      .returning();
    const followUpState = async () => {
      const rs = await db.select({ status: schema.reminders.status }).from(schema.reminders).where(eq(schema.reminders.contactId, maya!.id));
      const c = await db.query.contacts.findFirst({ where: eq(schema.contacts.id, maya!.id) });
      const r = await db.query.recommendations.findFirst({ where: eq(schema.recommendations.id, card!.id) });
      return { reminders: rs.map((x) => x.status).join(), status: c?.followUpStatus, due: c?.nextFollowUpAt?.getTime() ?? null, radar: r?.status };
    };
    const untouched = JSON.stringify({ reminders: "pending,pending", status: "due", due: due.getTime(), radar: "pending" });
    const send = async (over: Partial<Parameters<typeof sendComposed>[1]> = {}) => {
      await resetBucket();
      const res = await sendComposed(USER, { to: ["maya@work.io"], cc: [], bcc: [], subject: "", body: "Hi", contactId: maya!.id, fromName: null, origin: "follow_up", ...over });
      if (!res.ok) throw new Error(`send refused: ${JSON.stringify(res)}`);
      const [sendRow] = await db.select().from(schema.emailSends).where(eq(schema.emailSends.id, res.sendId));
      return sendRow!;
    };

    const undone = await send();
    check("a follow-up can be undone", (await cancelEmailSend(USER, undone.id)) === "canceled");
    await flush();
    check("an undone follow-up leaves everything due", JSON.stringify(await followUpState()) === untouched, JSON.stringify(await followUpState()));

    // Each of these is queued as an ordinary email, then taken back so the state stays put.
    const notHonoured = async (label: string, over: Parameters<typeof send>[0]) => {
      const r = await send(over);
      check(label, r.origin === "compose", `${r.origin} ${r.subject}`);
      await cancelEmailSend(USER, r.id);
      return r;
    };
    const samOnly = await notHonoured("their id with someone else's address is an ordinary email", { to: ["sam@work.io"] });
    check("an ordinary email keeps an empty subject", samOnly.subject === "(no subject)", samOnly.subject);
    await notHonoured("being in Cc or Bcc doesn't count", { to: ["sam@work.io"], cc: ["maya@work.io"], bcc: ["maya@home.io"] });
    await notHonoured("another account's contact is an ordinary email", { to: ["maya@else.io"], contactId: foreign!.id });
    await notHonoured("a contact id that isn't one is an ordinary email", { contactId: "nope" });
    await notHonoured("no contact is an ordinary email", { contactId: null });
    const byIdentity = await send({ to: [" Maya@Home.io "], subject: "Mine" });
    check("an identity address counts, however it is typed", byIdentity.origin === "follow_up" && byIdentity.subject === "Mine", `${byIdentity.origin} ${byIdentity.subject}`);
    await cancelEmailSend(USER, byIdentity.id);

    const followUp = await send();
    check("stored as a follow-up for them", followUp.origin === "follow_up" && followUp.originRef === maya!.id, `${followUp.origin} ${followUp.originRef}`);
    check("a blank subject says who it follows up with", followUp.subject === "Following up · Maya Lin", followUp.subject);
    check("while queued, everything is still due", JSON.stringify(await followUpState()) === untouched, JSON.stringify(await followUpState()));
    await flush();
    const done = await followUpState();
    check("once sent, both reminders are done", done.reminders === "done,done", done.reminders);
    check("the follow-up is cleared", done.due === null && done.status === "none", JSON.stringify(done));
    check("their Radar card is answered", done.radar === "accepted", done.radar);

    const reply2 = await send({ replyTo: `orbit:${followUp.id}` });
    check("a reply keeps its thread's subject", reply2.subject === "Re: Following up · Maya Lin", reply2.subject);
    await cancelEmailSend(USER, reply2.id);

    const base = { to: ["maya@work.io"] };
    check(
      "the client may ask for compose or follow_up only",
      ["compose", "follow_up"].every((origin) => composeSendInputSchema.safeParse({ ...base, origin }).success) &&
        ["chat", "agent", "recruiter", "digest"].every((origin) => !composeSendInputSchema.safeParse({ ...base, origin }).success)
    );
    // Left out, `aiBody` would read as "Orbit drafted nothing", which is the one thing it must not say by accident.
    const says = (written: unknown) => composeSendInputSchema.safeParse({ ...base, written }).success;
    check("how it was written may be left out, but never said halfway", says(undefined) && says({ aiBody: null }) && says({ aiBody: "Hi", handed: true }) && !says({}) && !says({ handed: false }) && !says({ aiBody: undefined }) && !says({ aiBody: null, own: true }) && !says({ aiBody: "x".repeat(100_001) }));
  } finally {
    setAttachmentBlobClientForTests(null);
    setProviderOverride("gmail", null);
    setProviderOverride("outlook", null);
    setOutlookSendOverride(null);
    await resetBucket();
    for (const u of [USER, OTHER]) await purgeUserData(u, { keepSettings: false }).catch(() => {});
  }
  if (failures) throw new Error(`${failures} check(s) failed`);
  console.log("\nAll compose checks passed.");
}

run(main);
