/**
 * The Server Actions that send mail, save a draft that will be sent, or log recruiters check
 * their arguments' shape before anything runs (batch 3 of the action input-validation plan).
 * Schemas: `src/lib/email/action-input.ts`, `src/lib/recruiter-action-input.ts`, and
 * `startOpenRouterConnectInputSchema` in `src/lib/connectors/action-input.ts`.
 *
 * For each action, malformed calls (an extra key, a wrong type, an oversized string, a value
 * outside a closed set) are refused per the action's own convention, change no rows, are not
 * reported as a fault, and make NO outbound request: `fetch` is replaced by a recorder.
 *
 * Positive controls run where nothing is sent or fetched:
 *   - `logRecruiter`, `updateMyLink` and `updateRecruiterDraft` write for real;
 *   - the send actions get a well-formed call that passes the schema and stops at the next
 *     check (no mailbox connected, no such draft or message), proven by the absence of the
 *     shape gate's `invalid-input` report. Each runs BEFORE that action's malformed calls,
 *     because the report is throttled per action;
 *   - `startOpenRouterConnect` has none: past the schema it sets a cookie, which needs a request.
 *
 * Refusal shapes:
 *   - throws `INVALID_INPUT_MESSAGE`: updateRecruiterDraft, updateMyLink, startOpenRouterConnect;
 *   - `{ ok: false, error }` (asActionResult): approveAgentDraft, logRecruiter;
 *   - `{ ok: false, reason: "invalid_input", message }`: sendComposedEmail (ComposeResult);
 *   - `{ ok: false, message }`: draftComposeWithAi;
 *   - `{ ok: false, reason: "invalid" }`: sendChatDraftViaGmail ("can't be sent as written");
 *   - `{ saved: false }`: saveChatDraftBlock and saveProposedEmail, both quiet;
 *   - `{ ok: false }`: reopenProposedEmail, the same.
 *
 * Runs as `demo-user` (no Clerk keys), the same way `smoke-action-malformed-input.ts` does.
 *
 * Run: npx tsx scripts/smoke-action-input-sending.ts
 */
import "./smoke/_env";

process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import { createRequire } from "node:module";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "../src/db";
import {
  chatMessages,
  emailSends,
  gmailConnections,
  outlookConnections,
  recruiterMessages,
  recruiters,
  userRecruiterLinks,
} from "../src/db/schema";
import { INVALID_INPUT_MESSAGE } from "../src/lib/action";
import { approveAgentDraft } from "../src/actions/agent-sends";
import { sendChatDraftViaGmail } from "../src/actions/chat-send";
import { saveChatDraftBlock } from "../src/actions/chat";
import { reopenProposedEmail, saveProposedEmail } from "../src/actions/chat-actions";
import { draftComposeWithAi, sendComposedEmail } from "../src/actions/email-compose";
import { updateRecruiterDraft } from "../src/actions/recruiter-messages";
import { logRecruiter, updateMyLink } from "../src/actions/recruiters";
import { startOpenRouterConnect } from "../src/actions/openrouter";

// `after()` only works inside a request; run its callback inline, and keep hold of it: work one
// call leaves behind must finish before the next is judged, or it is blamed on that one. The real
// module object (not an ESM namespace): the app reads the property at call time.
const pending: Promise<unknown>[] = [];
(createRequire(__filename)("next/server") as { after: (fn: () => unknown) => void }).after = (fn) => {
  pending.push(Promise.resolve(typeof fn === "function" ? fn() : fn).catch(() => {}));
};
async function settle() {
  while (pending.length) await Promise.all(pending.splice(0));
}
(createRequire(__filename)("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};

// No call in this smoke may leave the machine.
const fetched: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  fetched.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  throw new TypeError("fetch disabled in this smoke");
}) as typeof fetch;

const USER = "demo-user";
let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) return void console.log(`  ok   ${label}`);
  failures++;
  console.log(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
}

// A fault report is a console.error line; an input refusal is a console.warn line.
const realError = console.error;
const realWarn = console.warn;
let faults: string[] = [];
let warnings: string[] = [];
console.error = (...args: unknown[]) => {
  faults.push(String(args[0]));
};
console.warn = (...args: unknown[]) => {
  warnings.push(String(args[0]));
};

/** Everything these actions could change for this user, background work included, as one comparable string. */
async function state() {
  await settle();
  const db = await getDb();
  const [r, l, m, s, c] = await Promise.all([
    db
      .select({ id: recruiters.id, name: recruiters.fullName, firm: recruiters.firm })
      .from(recruiters)
      .where(eq(recruiters.createdByUserId, USER))
      .orderBy(asc(recruiters.id)),
    db
      .select({
        id: userRecruiterLinks.id,
        status: userRecruiterLinks.status,
        notes: userRecruiterLinks.notes,
        rating: userRecruiterLinks.personalRating,
        source: userRecruiterLinks.source,
      })
      .from(userRecruiterLinks)
      .where(eq(userRecruiterLinks.userId, USER))
      .orderBy(asc(userRecruiterLinks.id)),
    db
      .select({ id: recruiterMessages.id, subject: recruiterMessages.subject, body: recruiterMessages.body })
      .from(recruiterMessages)
      .where(eq(recruiterMessages.userId, USER))
      .orderBy(asc(recruiterMessages.id)),
    db.select({ id: emailSends.id }).from(emailSends).where(eq(emailSends.userId, USER)),
    db
      .select({ id: chatMessages.id, content: chatMessages.content })
      .from(chatMessages)
      .where(eq(chatMessages.userId, USER))
      .orderBy(asc(chatMessages.id)),
  ]);
  return JSON.stringify({ r, l, m, s: s.length, c });
}

type Outcome = { threw?: unknown; value?: unknown };
async function attempt(call: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { value: await call() };
  } catch (threw) {
    return { threw };
  }
}

const value = (o: Outcome) => o.value as Record<string, unknown> | undefined;
const CONVENTION = {
  throws: {
    test: (o: Outcome) => o.threw instanceof Error && o.threw.message === INVALID_INPUT_MESSAGE,
    says: `throws "${INVALID_INPUT_MESSAGE}"`,
  },
  result: {
    test: (o: Outcome) => o.threw === undefined && value(o)?.ok === false && value(o)?.error === INVALID_INPUT_MESSAGE,
    says: `returns { ok: false, error: "${INVALID_INPUT_MESSAGE}" }`,
  },
  compose: {
    test: (o: Outcome) =>
      o.threw === undefined &&
      value(o)?.ok === false &&
      value(o)?.reason === "invalid_input" &&
      value(o)?.message === INVALID_INPUT_MESSAGE,
    says: `returns { ok: false, reason: "invalid_input", message: "${INVALID_INPUT_MESSAGE}" }`,
  },
  draft: {
    test: (o: Outcome) => o.threw === undefined && value(o)?.ok === false && value(o)?.message === INVALID_INPUT_MESSAGE,
    says: `returns { ok: false, message: "${INVALID_INPUT_MESSAGE}" }`,
  },
  chatSend: {
    test: (o: Outcome) => o.threw === undefined && value(o)?.ok === false && value(o)?.reason === "invalid",
    says: `returns { ok: false, reason: "invalid" }`,
  },
  notSaved: {
    test: (o: Outcome) => o.threw === undefined && value(o)?.saved === false,
    says: "returns { saved: false }",
  },
  notOk: {
    test: (o: Outcome) => o.threw === undefined && value(o)?.ok === false,
    says: "returns { ok: false }",
  },
} as const;

/** One malformed call: refused per the action's convention, writes, reports and fetches nothing. */
async function malformed(label: string, convention: keyof typeof CONVENTION, call: () => Promise<unknown>) {
  const before = await state();
  faults = [];
  fetched.length = 0;
  const outcome = await attempt(call);
  const after = await state();
  const { test, says } = CONVENTION[convention];
  check(`${label}: ${says}`, test(outcome), {
    threw: outcome.threw instanceof Error ? outcome.threw.message : outcome.threw,
    value: outcome.value,
  });
  check(`${label}: changes no rows`, before === after);
  check(`${label}: is not reported as a fault`, faults.length === 0, faults);
  check(`${label}: makes no outbound request`, fetched.length === 0, fetched);
}

/**
 * A well-formed call that cannot complete here (nothing to send from, no such row): it must get
 * past the shape gate (no `invalid-input` report) and send and fetch nothing.
 */
async function pastTheGate(label: string, where: string, call: () => Promise<unknown>, reached: (o: Outcome) => boolean) {
  const before = await state();
  warnings = [];
  faults = [];
  fetched.length = 0;
  const outcome = await attempt(call);
  const after = await state();
  check(`${label}: passes the input schema`, !warnings.some((w) => w.includes(`${where}.invalid-input`)), warnings);
  check(`${label}: stops at the next check`, reached(outcome), {
    threw: outcome.threw instanceof Error ? outcome.threw.message : outcome.threw,
    value: outcome.value,
  });
  check(`${label}: sends nothing and changes no rows`, before === after);
  check(`${label}: makes no outbound request`, fetched.length === 0, fetched);
}

const huge = (n: number) => "x".repeat(n);
const UUID_A = "00000000-0000-4000-8000-00000000000a";
const UUID_B = "00000000-0000-4000-8000-00000000000b";

async function main() {
  const db = await getDb();
  // The suite shares one database, and `smoke-chat-send` leaves this user a mailbox.
  await db.delete(gmailConnections).where(eq(gmailConnections.userId, USER));
  await db.delete(outlookConnections).where(eq(outlookConnections.userId, USER));

  // ── logRecruiter ── (positive control first: it writes the rows the next actions edit)
  const logged = await logRecruiter({
    fullName: "Grace Hopper",
    firm: "Harbor Talent",
    roleInterviewingFor: "Staff engineer",
    specialty: ["Compilers", "Developer tools"],
    email: undefined,
    linkedinUrl: undefined,
    phone: undefined,
    notes: "Met at the systems meetup",
    status: "planned",
    personalRating: 4,
    source: "manual",
  });
  check("logRecruiter: the log form's input saves", logged.ok === true, logged);
  const recruiterId = logged.ok ? logged.value.id : UUID_A;
  {
    const [link] = await db
      .select()
      .from(userRecruiterLinks)
      .where(and(eq(userRecruiterLinks.userId, USER), eq(userRecruiterLinks.recruiterId, recruiterId)));
    check("logRecruiter: the link is the person's, logged by hand", link?.source === "manual" && link.status === "planned", link);
  }
  await malformed("logRecruiter(extra key)", "result", () =>
    logRecruiter({ fullName: "Ada Byron", userId: "someone-else" } as never));
  await malformed("logRecruiter(source: gmail)", "result", () =>
    logRecruiter({ fullName: "Ada Byron", source: "gmail" } as never));
  await malformed("logRecruiter(status: unknown)", "result", () =>
    logRecruiter({ fullName: "Ada Byron", status: "hired" } as never));
  await malformed("logRecruiter(fullName: number)", "result", () => logRecruiter({ fullName: 7 } as never));
  await malformed("logRecruiter(notes: 1 MB)", "result", () =>
    logRecruiter({ fullName: "Ada Byron", notes: huge(1_000_000) }));
  await malformed("logRecruiter(recruiterId: not a uuid)", "result", () =>
    logRecruiter({ fullName: "Ada Byron", recruiterId: "1 OR 1=1" }));
  await malformed("logRecruiter(null)", "result", () => logRecruiter(null as never));

  // ── updateMyLink ──
  {
    const o = await attempt(() => updateMyLink(recruiterId, { status: "contacted", notes: "Called back", personalRating: 5 }));
    const [link] = await db
      .select()
      .from(userRecruiterLinks)
      .where(and(eq(userRecruiterLinks.userId, USER), eq(userRecruiterLinks.recruiterId, recruiterId)));
    check(
      "updateMyLink: the link editor's input saves",
      o.threw === undefined && link?.status === "contacted" && link.notes === "Called back" && link.personalRating === 5,
      { threw: o.threw instanceof Error ? o.threw.message : o.threw, link }
    );
    const cleared = await attempt(() => updateMyLink(recruiterId, { status: "contacted", notes: "", personalRating: null }));
    check("updateMyLink: a cleared rating (null) is accepted", cleared.threw === undefined, cleared.threw);
  }
  await malformed("updateMyLink(status: unknown)", "throws", () => updateMyLink(recruiterId, { status: "hired" } as never));
  await malformed("updateMyLink(extra key)", "throws", () =>
    updateMyLink(recruiterId, { status: "active", recruiterId: UUID_B } as never));
  await malformed("updateMyLink(notes: 1 MB)", "throws", () => updateMyLink(recruiterId, { notes: huge(1_000_000) }));
  await malformed("updateMyLink(personalRating: string)", "throws", () =>
    updateMyLink(recruiterId, { personalRating: "5" } as never));

  // ── updateRecruiterDraft ──
  const [draft] = await db
    .insert(recruiterMessages)
    .values({ userId: USER, recruiterId, intent: "set_up_chat", subject: "Quick chat?", body: "Hi Grace", status: "draft" })
    .returning();
  {
    const o = await attempt(() => updateRecruiterDraft(draft.id, { subject: "Coffee next week?" }));
    const o2 = await attempt(() => updateRecruiterDraft(draft.id, { body: "Hi Grace, would you have 20 minutes?" }));
    const [row] = await db.select().from(recruiterMessages).where(eq(recruiterMessages.id, draft.id));
    check(
      "updateRecruiterDraft: the workspace's subject and body edits save",
      o.threw === undefined && o2.threw === undefined && row.subject === "Coffee next week?" && row.body.startsWith("Hi Grace, would"),
      { row, threw: [o.threw, o2.threw].map((t) => (t instanceof Error ? t.message : t)) }
    );
  }
  await malformed("updateRecruiterDraft(extra key: status)", "throws", () =>
    updateRecruiterDraft(draft.id, { status: "sent" } as never));
  await malformed("updateRecruiterDraft(body: number)", "throws", () => updateRecruiterDraft(draft.id, { body: 1 } as never));
  await malformed("updateRecruiterDraft(body: 1 MB)", "throws", () =>
    updateRecruiterDraft(draft.id, { body: huge(1_000_000) }));
  await malformed("updateRecruiterDraft(null)", "throws", () => updateRecruiterDraft(draft.id, null as never));

  // ── approveAgentDraft ──
  await pastTheGate(
    "approveAgentDraft(the card's edits, no such draft)",
    "agent-sends.approveAgentDraft",
    () => approveAgentDraft(UUID_A, { body: "Thanks — talk soon", confirmRecipient: true }),
    (o) => value(o)?.ok === false && value(o)?.error !== INVALID_INPUT_MESSAGE
  );
  await malformed("approveAgentDraft(extra key: to)", "result", () =>
    approveAgentDraft(UUID_A, { body: "hi", to: "someone@example.com" } as never));
  await malformed("approveAgentDraft(confirmRecipient: string)", "result", () =>
    approveAgentDraft(UUID_A, { confirmRecipient: "yes" } as never));
  await malformed("approveAgentDraft(body: 1 MB)", "result", () => approveAgentDraft(UUID_A, { body: huge(1_000_000) }));
  await malformed("approveAgentDraft(edits: string)", "result", () => approveAgentDraft(UUID_A, "send it" as never));

  // ── sendChatDraftViaGmail ──
  await pastTheGate(
    "sendChatDraftViaGmail(the dialog's input, no such message)",
    "chat-send.sendChatDraftViaGmail",
    () =>
      sendChatDraftViaGmail({ messageId: UUID_A, contactId: UUID_B, subject: null, body: "Hi Grace", shownTo: "grace@example.com" }),
    (o) => value(o)?.ok === false && value(o)?.reason === "invalid"
  );
  const chatSend = { messageId: UUID_A, contactId: UUID_B, subject: "Hello", body: "Hi", shownTo: "grace@example.com" };
  await malformed("sendChatDraftViaGmail(extra key: to)", "chatSend", () =>
    sendChatDraftViaGmail({ ...chatSend, to: "someone@example.com" } as never));
  await malformed("sendChatDraftViaGmail(body: number)", "chatSend", () =>
    sendChatDraftViaGmail({ ...chatSend, body: 5 } as never));
  await malformed("sendChatDraftViaGmail(body: 1 MB)", "chatSend", () =>
    sendChatDraftViaGmail({ ...chatSend, body: huge(1_000_000) }));
  await malformed("sendChatDraftViaGmail(shownTo missing)", "chatSend", () =>
    sendChatDraftViaGmail({ messageId: UUID_A, contactId: UUID_B, body: "Hi" } as never));

  // ── saveChatDraftBlock ──
  await pastTheGate(
    "saveChatDraftBlock(the block's edit, no such message)",
    "chat.saveChatDraftBlock",
    () => saveChatDraftBlock(UUID_A, 0, { subject: "Hello", body: "Hi Grace" }),
    (o) => value(o)?.saved === false
  );
  await malformed("saveChatDraftBlock(extra key)", "notSaved", () =>
    saveChatDraftBlock(UUID_A, 0, { body: "Hi", contactId: UUID_B } as never));
  await malformed("saveChatDraftBlock(body: number)", "notSaved", () => saveChatDraftBlock(UUID_A, 0, { body: 9 } as never));
  await malformed("saveChatDraftBlock(body: 1 MB)", "notSaved", () =>
    saveChatDraftBlock(UUID_A, 0, { body: huge(1_000_000) }));
  await malformed("saveChatDraftBlock(index: -1)", "notSaved", () => saveChatDraftBlock(UUID_A, -1, { body: "Hi" }));

  // ── saveProposedEmail, reopenProposedEmail ──
  await pastTheGate(
    "saveProposedEmail(the composer's text, no such message)",
    "chat.saveProposedEmail",
    () => saveProposedEmail(UUID_A, UUID_B, { subject: "Hello", body: "Hi Grace" }),
    (o) => value(o)?.saved === false
  );
  await malformed("saveProposedEmail(extra key: contactId)", "notSaved", () =>
    saveProposedEmail(UUID_A, UUID_B, { body: "Hi", contactId: UUID_B } as never));
  await malformed("saveProposedEmail(body: number)", "notSaved", () => saveProposedEmail(UUID_A, UUID_B, { body: 9 } as never));
  await malformed("saveProposedEmail(body: 1 MB)", "notSaved", () =>
    saveProposedEmail(UUID_A, UUID_B, { body: huge(1_000_000) }));
  await malformed("saveProposedEmail(messageId: not a uuid)", "notSaved", () =>
    saveProposedEmail("1 OR 1=1", UUID_B, { body: "Hi" }));
  await malformed("saveProposedEmail(actionId: object)", "notSaved", () =>
    saveProposedEmail(UUID_A, {} as never, { body: "Hi" }));
  await pastTheGate(
    "reopenProposedEmail(no such message)",
    "chat.reopenProposedEmail",
    () => reopenProposedEmail(UUID_A, UUID_B, UUID_B),
    // Nothing is on record as sent, and there is no card to put back.
    (o) => value(o)?.ok === true
  );
  await malformed("reopenProposedEmail(messageId: not a uuid)", "notOk", () => reopenProposedEmail("1 OR 1=1", UUID_B, UUID_B));
  await malformed("reopenProposedEmail(actionId: object)", "notOk", () => reopenProposedEmail(UUID_A, {} as never, UUID_B));
  await malformed("reopenProposedEmail(contactId: not a uuid)", "notOk", () => reopenProposedEmail(UUID_A, UUID_B, "1 OR 1=1"));
  await malformed("reopenProposedEmail(contactId: 1 MB)", "notOk", () => reopenProposedEmail(UUID_A, UUID_B, huge(1_000_000)));

  // ── sendComposedEmail ──
  await pastTheGate(
    "sendComposedEmail(the composer's input, no mailbox connected)",
    "email-compose.sendComposedEmail",
    () =>
      sendComposedEmail({
        to: ["grace@example.com"],
        cc: [],
        bcc: [],
        subject: "Coffee?",
        body: "Hi Grace",
        contactId: null,
        provider: undefined,
        attachments: [],
        scheduledFor: undefined,
        replyTo: undefined,
        written: { aiBody: null, handed: false },
      }),
    (o) => value(o)?.ok === false && value(o)?.reason !== "invalid_input"
  );
  const compose = { to: ["grace@example.com"], cc: [], bcc: [], subject: "Hi", body: "Hi", contactId: null };
  await malformed("sendComposedEmail(extra key: fromName)", "compose", () =>
    sendComposedEmail({ ...compose, fromName: "The CEO" } as never));
  await malformed("sendComposedEmail(extra key: from)", "compose", () =>
    sendComposedEmail({ ...compose, from: "ceo@example.com" } as never));
  await malformed("sendComposedEmail(to: string)", "compose", () =>
    sendComposedEmail({ ...compose, to: "grace@example.com" } as never));
  await malformed("sendComposedEmail(bcc: 500 addresses)", "compose", () =>
    sendComposedEmail({ ...compose, bcc: Array.from({ length: 500 }, (_, i) => `p${i}@example.com`) }));
  await malformed("sendComposedEmail(provider: unknown)", "compose", () =>
    sendComposedEmail({ ...compose, provider: "smtp" } as never));
  await malformed("sendComposedEmail(body: 1 MB)", "compose", () => sendComposedEmail({ ...compose, body: huge(1_000_000) }));
  await malformed("sendComposedEmail(attachment extra key)", "compose", () =>
    sendComposedEmail({ ...compose, attachments: [{ pathname: "a", filename: "a.pdf", url: "https://example.com" }] } as never));
  await malformed("sendComposedEmail(written without aiBody)", "compose", () =>
    sendComposedEmail({ ...compose, written: { handed: false } } as never));
  await malformed("sendComposedEmail(chat extra key)", "compose", () =>
    sendComposedEmail({ ...compose, chat: { messageId: UUID_A, extra: 1 } } as never));
  await malformed("sendComposedEmail(origin: chat)", "compose", () =>
    sendComposedEmail({ ...compose, origin: "chat" } as never));
  await malformed("sendComposedEmail(null)", "compose", () => sendComposedEmail(null as never));

  // ── draftComposeWithAi ──
  const revise = { how: "custom", instruction: "Mention the meetup", subject: "Hi", body: "Hi Grace" } as const;
  await pastTheGate(
    "draftComposeWithAi(every field, no such contact)",
    "email-compose.draftComposeWithAi",
    () =>
      draftComposeWithAi({
        contactId: UUID_A,
        channel: "linkedin",
        about: "They changed jobs",
        purpose: "Ask how it is going",
        reminderId: undefined,
        reuse: true,
        revise,
      }),
    (o) => value(o)?.ok === false && value(o)?.message !== INVALID_INPUT_MESSAGE
  );
  const draftInput = { contactId: UUID_A, channel: "email" } as const;
  await malformed("draftComposeWithAi(a bare id, as it used to take)", "draft", () => draftComposeWithAi(UUID_A as never));
  await malformed("draftComposeWithAi(extra key: meter)", "draft", () =>
    draftComposeWithAi({ ...draftInput, meter: "draft" } as never));
  await malformed("draftComposeWithAi(channel: unknown)", "draft", () =>
    draftComposeWithAi({ ...draftInput, channel: "whatsapp" } as never));
  await malformed("draftComposeWithAi(contactId: 1 KB)", "draft", () =>
    draftComposeWithAi({ ...draftInput, contactId: huge(1_000) }));
  await malformed("draftComposeWithAi(reminderId: 1 KB)", "draft", () =>
    draftComposeWithAi({ ...draftInput, reminderId: huge(1_000) }));
  await malformed("draftComposeWithAi(about: 10 KB)", "draft", () => draftComposeWithAi({ ...draftInput, about: huge(10_000) }));
  await malformed("draftComposeWithAi(instruction: 501 characters)", "draft", () =>
    draftComposeWithAi({ ...draftInput, revise: { ...revise, instruction: huge(501) } }));
  await malformed("draftComposeWithAi(revise body: 1 MB)", "draft", () =>
    draftComposeWithAi({ ...draftInput, revise: { ...revise, body: huge(1_000_000) } }));
  await malformed("draftComposeWithAi(revise how: formal)", "draft", () =>
    draftComposeWithAi({ ...draftInput, revise: { ...revise, how: "formal" } } as never));
  await malformed("draftComposeWithAi(revise extra key)", "draft", () =>
    draftComposeWithAi({ ...draftInput, revise: { ...revise, system: "x" } } as never));

  // ── startOpenRouterConnect ── (no positive control: past the schema it sets a cookie)
  await malformed("startOpenRouterConnect(extra key)", "throws", () =>
    startOpenRouterConnect({ returnTo: "/settings", userId: "someone-else" } as never));
  await malformed("startOpenRouterConnect(returnTo: number)", "throws", () =>
    startOpenRouterConnect({ returnTo: 5 } as never));
  await malformed("startOpenRouterConnect(returnTo: 10 KB)", "throws", () =>
    startOpenRouterConnect({ returnTo: `/${huge(10_000)}` }));

  console.error = realError;
  console.warn = realWarn;
  if (failures) {
    console.log(`${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("All sending and recruiter action input checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error = realError;
  console.error(err);
  process.exit(1);
});
