/**
 * The input boundary of the Server Actions that send mail or save a draft that will be sent:
 * Compose (`src/actions/email-compose.ts`), Send from chat (`src/actions/chat-send.ts`), a chat
 * draft block's edit (`saveChatDraftBlock` in `src/actions/chat.ts`), a proposed email's
 * (`saveProposedEmail` in `src/actions/chat-actions.ts`) and the approval of a draft an agent
 * wrote (`src/actions/agent-sends.ts`).
 *
 * A Server Action is a public POST endpoint, so its arguments are whatever got posted. These
 * schemas are the SHAPE gate `parseInput(schema, …)` runs before an action does anything: the
 * right keys (`.strict()`, so a key the app never sends is refused rather than carried along,
 * the audit H-01 lesson), the right types, bounded strings and lists, and the closed set of
 * mailboxes taken from its own type.
 *
 * Value-level rules stay where they were and still run after this, with the messages a person
 * can act on: every recipient goes through `normalizeRecipients` (one mailbox each, at most
 * `MAX_RECIPIENTS`), subject and body through `sanitizeDraft` and their caps ("That subject is
 * too long"), attachments through `verifyAttachmentRefs` (at most `MAX_ATTACHMENTS`, the user's
 * own uploads), a reply key through `resolveReplyTarget`, a chat send's recipient comes from the
 * contact record and never from the client (from the composer, To is only checked against it), and an agent draft's recipient is the one on the
 * stored draft. Ceilings here sit well above those caps, so only what no screen produces gets
 * the generic refusal.
 *
 * Pure (zod, constants and types only), so smoke tests can import it without a database.
 */
import { z } from "zod";
import { COMPOSE_CHANNELS } from "@/lib/compose-text";
import type { MailboxId } from "@/lib/email/sender";
import { TEXT_LIMITS } from "@/lib/input/text";

/** The mailboxes a send may go out through (the From picker). */
export const MAILBOX_IDS = ["gmail", "outlook"] as const satisfies readonly MailboxId[];
type MissingMailbox = Exclude<MailboxId, (typeof MAILBOX_IDS)[number]>;
/** Fails to compile when `MailboxId` gains a mailbox this list does not name. */
const _everyMailboxListed: [MissingMailbox] extends [never] ? true : never = true;
void _everyMailboxListed;

/** A subject line: the send path cuts it to 200 characters and says so past that. */
const subject = z.string().max(TEXT_LIMITS.shortParagraph);
/** A message body: the send path refuses past 5,000 characters in its own words. */
const body = z.string().max(TEXT_LIMITS.rawNotes);
/** One address chip as typed (`checkRecipient` decides whether it is one mailbox). */
const address = z.string().max(1_000);
/** More chips per field than `MAX_RECIPIENTS` (20 across all three), so its message still shows. */
const addressList = z.array(address).max(100);
/** A row id the server looks up and checks belongs to the caller. */
const lookupId = z.string().max(100);

/**
 * How a text that is leaving was written (`Written`). Left out, nobody can say. `aiBody` may not
 * be: without it the text would pass for one Orbit drafted nothing of.
 */
export const writtenInputSchema = z.object({ aiBody: body.nullable(), handed: z.boolean().optional() }).strict().optional();

/** `sendComposedEmail`: the composer's To/CC/BCC, subject, body and send options. */
export const composeSendInputSchema = z
  .object({
    to: addressList,
    cc: addressList.optional(),
    bcc: addressList.optional(),
    subject: subject.optional(),
    body: body.optional(),
    contactId: lookupId.nullable().optional(),
    provider: z.enum(MAILBOX_IDS).optional(),
    /** Uploaded files under the user's prefix; more than `MAX_ATTACHMENTS` still gets its own message. */
    attachments: z
      .array(z.object({ pathname: z.string().max(1_000), filename: z.string().max(500) }).strict())
      .max(50)
      .optional(),
    scheduledFor: z.string().max(64).optional(),
    /** A reply key from the compose context; one longer than this was never a real one. */
    replyTo: z.string().max(600).optional(),
    /** The only origins a client may ask for; the rest are set server-side. */
    origin: z.enum(["compose", "follow_up"]).optional(),
    written: writtenInputSchema,
    /** A draft from a chat answer: which answer. The server checks the rest against it. */
    chat: z.object({ messageId: lookupId }).strict().optional(),
  })
  .strict();

/** `draftComposeWithAi`: who and which tab, what it is about, and the change to the text on screen. */
export const composeDraftInputSchema = z
  .object({
    contactId: lookupId,
    channel: z.enum(COMPOSE_CHANNELS),
    /** On LinkedIn, a connection note instead of a message. */
    note: z.boolean().optional(),
    /** The opener's reason, a hint to the drafter. */
    about: z.string().max(TEXT_LIMITS.shortParagraph).optional(),
    /** What the person typed. Only its first line, cut to 140 characters, is used (`normalizePurpose`). */
    purpose: z.string().max(TEXT_LIMITS.shortParagraph).optional(),
    reminderId: lookupId.optional(),
    reuse: z.boolean().optional(),
    revise: z
      .object({
        how: z.enum(["shorter", "warmer", "direct", "custom"]),
        instruction: z.string().max(500).optional(),
        subject,
        body,
      })
      .strict()
      .optional(),
  })
  .strict();

/** `getVoiceMessages`: the messages one draft was modelled on. */
export const voiceMessageIdsSchema = z.array(z.string().uuid()).min(1).max(3);

/** `sendChatDraftViaGmail`: which draft, for whom, and the address `getChatSendContext` gave. */
export const chatSendInputSchema = z
  .object({
    messageId: lookupId,
    contactId: lookupId,
    subject: subject.nullable().optional(),
    body,
    /** Compared with the contact's address only; it is never where the mail goes. */
    shownTo: z.string().max(1_000),
  })
  .strict();

/** `saveChatDraftBlock` and `saveProposedEmail`: the edited text of one draft in a saved answer. */
export const chatDraftBlockEditSchema = z
  .object({
    subject: subject.optional(),
    body,
  })
  .strict();

/** `saveProposedEmail`: which proposal, on which answer. */
export const proposedEmailRefSchema = z.object({ messageId: z.string().uuid(), actionId: lookupId }).strict();

/** `reopenProposedEmail`: which answer's email, and to whom, as its send is recorded. */
export const proposedEmailReopenSchema = z.object({ messageId: z.string().uuid(), contactId: z.string().uuid() }).strict();

/** Which draft block in the answer; an answer holds a handful. */
export const chatDraftBlockIndexSchema = z.number().int().min(0).max(1_000);

/**
 * `approveAgentDraft`'s edits. The recipient is not among them: it is the stored draft's, and
 * one the user's contacts cannot vouch for still needs `confirmRecipient`.
 */
export const agentDraftEditsSchema = z
  .object({
    subject: subject.optional(),
    body: body.optional(),
    confirmRecipient: z.boolean().optional(),
  })
  .strict()
  .optional();
