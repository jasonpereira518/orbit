/**
 * What Claude and ChatGPT may see. Text from mail, transcripts and imported messages never
 * reaches them, and anything this module does not recognise is held back. Pure: no database,
 * no Next.
 */
import type { EmailSendRecord, Recruiter, RecruiterLinkSource, SuggestionType, UserRecruiterLink } from "@/db/schema";
import { FIELD_KEYS, type FieldKey, type FieldSource, type FieldSources } from "@/lib/contact-fields";
import { EMAIL_INTEL_CONTACT_SOURCE } from "@/lib/email-intel/types";
import { REPLY_PREFIXES } from "@/lib/email/reply-subject";
import type { DiscoverySource } from "@/lib/events/discovery/types";
import { companiesMatch, jobCompanyKeys } from "@/lib/jobs/company-match";
import { isEmailDerived, isEmailReasonCode } from "@/lib/radar/email-text";
import type { RadarEvidence, RadarProof, RadarProofTable, RadarReason } from "@/lib/radar/types";

export type TextClass = "note" | "orbit" | "calendar" | "own_send" | "mail" | "message" | "raw";
export type ConversationRow = {
  interactionType: string;
  source: string | null;
  direction: string | null;
  externalId: string | null;
  aiSummary: string | null;
  /** Read for a job move only, to tell whether its line is still Orbit's. Never part of an answer. */
  rawNotes?: string | null;
};

/** An AI writes the subject from what Orbit read in the recruiter's mail, so it is never the owner's. */
const RECRUITER_SEND_SOURCE = "recruiter_send";
/** `interactions.source` by class. A database filter is built from these too: keep one copy. */
export const OWN_SEND_SOURCES = ["email_send", "chat_send", RECRUITER_SEND_SOURCE] as const;
export const OWN_SEND_ID_PREFIX = "email-send:";
/** An assistant's draft the owner approved. One from before the outbox has no line, and stays the assistant's note. */
export const APPROVED_SEND_ID_PREFIX = "mcp:send:";
/** What the outbox writes before the subject of an email it sent. */
export const SENT_LINE = "Emailed: ";
/**
 * The start of a subject that isn't the owner's: a reply takes the other person's, and a forward can.
 * Some mail apps count them, as in "Re[2]:". For a `RegExp` and for Postgres, ignoring case. The two
 * don't agree on what `\s` is.
 */
export const TAKEN_SUBJECT = `^[^a-z0-9]*(${[...REPLY_PREFIXES, "fwd?", "wg", "vb", "vs"].join("|")})[^a-z0-9]*((\\[[0-9]+\\]|\\([0-9]+\\))[^a-z0-9]*)?:`;
const TAKEN = new RegExp(TAKEN_SUBJECT, "i");
const isTakenSubject = (subject: string) => TAKEN.test(subject);
/** Whether the subject of an email Orbit sent may be shared. Its row also says what it answers. */
export const mayShareSubject = (send: Pick<EmailSendRecord, "origin" | "subject" | "inReplyToRfcId">): boolean =>
  send.origin !== "recruiter" && send.inReplyToRfcId === null && !isTakenSubject(send.subject);
export const MAIL_SOURCES = ["gmail_activity", "inbound_mail"] as const;
export const MESSAGE_SOURCES = ["linkedin_messages", "whatsapp", "imessage"] as const;
/** Model output over messages, except job moves: one writer keeps the message's first words. */
export const DERIVED_SOURCE = "ai_derived";
export const DERIVED_ORBIT_TYPE = "job_change";
export const ORBIT_SOURCES = ["follow_up", "linkedin_export"] as const;
export const ORBIT_SOURCE_PREFIXES = ["outreach:"] as const;
export const CALENDAR_SOURCES = [
  "google_calendar",
  "microsoft_calendar",
  "apple_calendar",
  "calendar_sync",
  "calendar_import",
  "event",
] as const;
/** Rows Orbit once logged for each guest of an event, with the event's title as their words. */
const EVENT_SOURCE = "event";
export const CALENDAR_SOURCE_PREFIXES = ["event:"] as const;
export const NOTE_SOURCES = ["capture", "ai_capture", "chat_proposed", "chrome_extension", "granola", "mcp"] as const;
/** Orbit's own sample conversations (`DEMO_SOURCE`), read like a row with no source. */
export const SAMPLE_SOURCE = "demo-seed";
/** A row with no source was typed by the person, unless its type says it is someone's message. */
export const UNSOURCED_RAW_TYPES = ["email", "message", "linkedin_message"] as const;

const has = (list: readonly string[], value: string) => list.includes(value);
const startsWithAny = (prefixes: readonly string[], value: string) => prefixes.some((p) => value.startsWith(p));

function isOwnSend({ source, externalId, aiSummary }: ConversationRow): boolean {
  if (has(OWN_SEND_SOURCES, source ?? "") || externalId?.startsWith(OWN_SEND_ID_PREFIX)) return true;
  return Boolean(aiSummary && externalId?.startsWith(APPROVED_SEND_ID_PREFIX));
}

/**
 * An email sent from Orbit is `own_send` only while its line is the one Orbit wrote about a new
 * message. A reply repeats the subject of theirs, and "Summarize" or an email to a recruiter may, so
 * all three are mail.
 * `account-mail.ts` asks the same of the line in a query (`sentLine`).
 */
export function textClassOf(row: ConversationRow): TextClass {
  const source = row.source ?? "";
  if (isOwnSend(row)) {
    const isNew = row.aiSummary?.startsWith(SENT_LINE) && !isTakenSubject(row.aiSummary.slice(SENT_LINE.length));
    return isNew && source !== RECRUITER_SEND_SOURCE ? "own_send" : "mail";
  }
  if (!source || source === SAMPLE_SOURCE) return has(UNSOURCED_RAW_TYPES, row.interactionType) ? "raw" : "note";
  if (has(MAIL_SOURCES, source)) return "mail";
  if (source === DERIVED_SOURCE) return row.interactionType === DERIVED_ORBIT_TYPE ? "orbit" : "message";
  if (has(MESSAGE_SOURCES, source)) return "message";
  if (has(ORBIT_SOURCES, source) || startsWithAny(ORBIT_SOURCE_PREFIXES, source)) return "orbit";
  if (has(CALENDAR_SOURCES, source) || startsWithAny(CALENDAR_SOURCE_PREFIXES, source)) return "calendar";
  if (has(NOTE_SOURCES, source)) return "note";
  return "raw";
}

const MESSAGE_KINDS: Record<string, string> = {
  linkedin_messages: "LinkedIn message",
  whatsapp: "WhatsApp message",
  imessage: "iMessage",
};
const DIRECTION_WORDS: Record<string, string> = { in: " received", out: " sent" };

/** Whether a class's own words may be shared. Every class is listed so a new one has to be decided. */
const CLASS_IS_QUOTABLE: Record<TextClass, boolean> = {
  note: true,
  orbit: true,
  calendar: true,
  own_send: true,
  mail: false,
  message: false,
  raw: false,
};

export function mayQuote(row: ConversationRow): boolean {
  return CLASS_IS_QUOTABLE[textClassOf(row)] === true;
}

/**
 * The new half of a job move, from the sentence `jobChangeSentence` wrote. The old half can be the
 * contact's own field from before the move, and nothing recorded where that came from. Names may
 * hold brackets of their own, so it is cut at the first place the old half could begin.
 */
export function sharedJobMove(sentence: string | null): string | null {
  if (sentence?.startsWith("Left ")) return "Left their last job";
  return /^(?:Joined .+?(?= \(from |$)|New role at .+?: .+?(?= \(was |$))/.exec(sentence ?? "")?.[0] ?? null;
}

export function sharedSummary(row: ConversationRow): string | null {
  if (mayQuote(row)) {
    if (row.interactionType !== DERIVED_ORBIT_TYPE) return row.aiSummary;
    // Orbit writes a move's line in both places. "Summarize" rewords this one, and the old half can
    // then be anywhere in it. A row read without its notes counts as reworded.
    return row.aiSummary === row.rawNotes ? sharedJobMove(row.aiSummary) : null;
  }
  const direction = DIRECTION_WORDS[row.direction ?? ""] ?? "";
  switch (textClassOf(row)) {
    case "mail":
      return `Email${isOwnSend(row) ? DIRECTION_WORDS.out : direction}`;
    case "message":
      return `${MESSAGE_KINDS[row.source ?? ""] ?? "Message"}${direction}`;
    default:
      return null;
  }
}

/** Where an event was first seen, and whether it may be named. Listed so a new one has to be decided. */
const EVENT_IS_SHARED: Record<DiscoverySource, boolean> = {
  gcal: true,
  ics: true,
  luma_ics: true,
  partiful_ics: true,
  gmail: false,
};
/** An event no search found was added by the person. */
export function mayNameEvent(discoveredVia: string | null): boolean {
  return discoveredVia === null || (Object.hasOwn(EVENT_IS_SHARED, discoveredVia) && EVENT_IS_SHARED[discoveredVia as DiscoverySource]);
}
export const HELD_EVENT_TITLE = "An event from an email";
/**
 * Whether a key in `event_aliases` was left by an email about the event. The email's own key says
 * so even when its report was joined with a calendar's and saved under the calendar's name.
 */
export function isMailReport(alias: { kind: string; value: string; source: string }): boolean {
  return alias.source === "gmail" || (alias.kind === "source_ref" && alias.value.startsWith("gmail:"));
}

/**
 * The event a conversation was logged from (`eventExternalIdBase`), because its words are that
 * event's title. Empty when it came from an event and doesn't say which; null for any other row.
 */
export function loggedEventId(row: Pick<ConversationRow, "source" | "externalId">): string | null {
  const id = /^evt:([^:]+)/.exec(row.externalId ?? "")?.[1];
  if (id) return id;
  return row.source === EVENT_SOURCE || startsWithAny(CALENDAR_SOURCE_PREFIXES, row.source ?? "") ? "" : null;
}

/**
 * Whether a conversation is an email. One from a source Orbit doesn't know counts only when its
 * type is `email`. Imported messages aren't mail: a description may be written from them.
 */
export function isEmail(row: ConversationRow): boolean {
  const words = textClassOf(row);
  return words === "mail" || (words === "raw" && row.interactionType === "email");
}

/** Whether a conversation's words are mail, for the list in `mail-about.ts`: it is an email, or named after an event that may not be named. */
export function isMailConversation(row: ConversationRow, nameable: ReadonlySet<string>): boolean {
  const event = loggedEventId(row);
  return isEmail(row) || (event !== null && !nameable.has(event));
}

export function isPassageSource(row: ConversationRow): boolean {
  return textClassOf(row) === "note" && row.interactionType !== DERIVED_ORBIT_TYPE;
}

/** `contacts.source` of people who came out of a mailbox. */
export const MAILBOX_CONTACT_SOURCES = [EMAIL_INTEL_CONTACT_SOURCE, "inbound_mail"] as const;
/**
 * Whether a field that doesn't say where it came from is held: what is known about someone out of
 * the mailbox was read there, all but the address, which is their own.
 */
export const unstampedIsHeld = (source: string | null | undefined, key: FieldKey) =>
  key !== "email" && has(MAILBOX_CONTACT_SOURCES, source ?? "");

export type PersonRow = { source: string | null; fieldSources: FieldSources | null } & Partial<Record<FieldKey, string | null>>;

/** Whether a value so stamped may be shared. Every source is listed so a new one has to be decided. */
const STAMP_IS_SHARED: Record<FieldSource, boolean> = {
  user: true,
  extension: true,
  linkedin_export: true,
  linkedin_refresh: true,
  capture: true,
  job_move: true,
  address_book: true,
  import: true,
  calendar: true,
  unattended_capture: true,
  web: true,
  signature: false,
  email_domain: true,
};
/** The same decision as a list, for a database filter. */
export const SHARED_STAMPS = (Object.keys(STAMP_IS_SHARED) as FieldSource[]).filter((s) => STAMP_IS_SHARED[s]);

/**
 * Held fields become null: anything stamped by a source not marked shared, and for someone who
 * came out of the mailbox, everything but the address that carries no stamp.
 */
export function sharedFields<T extends PersonRow>(person: T): T {
  const out: PersonRow = { ...person };
  for (const key of FIELD_KEYS) {
    const stamp = person.fieldSources?.[key]?.s;
    const held = stamp ? STAMP_IS_SHARED[stamp] !== true : unstampedIsHeld(person.source, key);
    if (key in out && held) out[key] = null;
  }
  return out as T;
}

/** Whether `sharedFields` holds any detail of this person. A blank one counts: its old value may have been read. */
export function hasHeldFields({ source, fieldSources }: Pick<PersonRow, "source" | "fieldSources">): boolean {
  const filled = Object.fromEntries(FIELD_KEYS.map((key) => [key, "filled"]));
  const shown: PersonRow = sharedFields({ ...filled, source, fieldSources });
  return FIELD_KEYS.some((key) => shown[key] === null);
}

/** The title `matchJobPostings` writes, around the company it names. */
const JOB_SIGNAL_TITLE = /^\d+ new roles? at (.+)$/;

/**
 * An opening where someone works, named only if that is where they may be shown to work now. The
 * stored words follow the contact as it was, so a held company outlives the move that replaced it.
 */
export function sharedJobSignal(
  signal: { title: string; body: string | null },
  person: { name: string; company: string | null }
): { title: string; body: string | null } {
  const [named, shown] = [jobCompanyKeys(JOB_SIGNAL_TITLE.exec(signal.title)?.[1]), jobCompanyKeys(person.company)];
  if (named && shown && companiesMatch(named, shown)) return { title: signal.title, body: signal.body };
  return { title: `New roles at a company linked to ${person.name}`, body: null };
}

/**
 * Whether a suggestion's words may be given as they are stored. Listed so a new one has to be
 * decided. Job news can name a held company, so its words are written again (`sharedBellItems`).
 */
const SUGGESTION_IS_SHARED: Record<SuggestionType, boolean> = {
  dormant_high_value: true,
  post_event: true,
  linkedin_thread_quiet: true,
  awaiting_reply: true,
  job_change_congrats: false,
  job_posting_signal: false,
  score_bump: false, // a score a model read out of their messages
};
export function maySaySuggestion(type: string | undefined): boolean {
  return type !== undefined && Object.hasOwn(SUGGESTION_IS_SHARED, type) && SUGGESTION_IS_SHARED[type as SuggestionType];
}

/** How a recruiter was logged, and whether that is the person's own doing. Listed as above. */
const RECRUITER_IS_SHARED: Record<RecruiterLinkSource, boolean> = { manual: true, chat: true, gmail: false, outlook: false };
export function isMailRecruiter(source: string): boolean {
  return !(Object.hasOwn(RECRUITER_IS_SHARED, source) && RECRUITER_IS_SHARED[source as RecruiterLinkSource]);
}

/** Who logged a recruiter and when, with the columns only a mail scan fills (`saveScannedRecruiter`). */
export type RecruiterLinkOrigin = { source: string } & Pick<
  UserRecruiterLink,
  "createdAt" | "aiSummary" | "companiesMentioned" | "rolesDiscussed" | "emailCount" | "firstEmailAt" | "lastEmailAt" | "gmailThreadId"
>;
/** A link is saved right after the row it was logged with. */
const LOGGED_TOGETHER_MS = 2 * 60_000;
/**
 * Whether a recruiter's firm is what this account wrote. The row holding it is shared: a scan of
 * anyone's mail can have made it, or filled in its firm, and the row doesn't say which.
 */
export function mayNameFirm(link: RecruiterLinkOrigin, recruiter: Pick<Recruiter, "createdByUserId" | "createdAt">, userId: string): boolean {
  const scanned =
    link.aiSummary || link.companiesMentioned?.length || link.rolesDiscussed?.length || link.emailCount || link.firstEmailAt || link.lastEmailAt || link.gmailThreadId;
  if (isMailRecruiter(link.source) || scanned || recruiter.createdByUserId !== userId) return false;
  const after = link.createdAt.getTime() - recruiter.createdAt.getTime();
  return after >= 0 && after <= LOGGED_TOGETHER_MS;
}

export type ReminderRow = {
  title: string;
  description: string | null;
  createdBy: string;
  reminderType: string;
  origin: string | null;
  itemHash: string | null;
  noteBatchId: string | null;
  sourceInteractionId: string | null;
  importId: string | null;
};

/**
 * The shape `email-intel/reminders.ts` writes. Read from the reminder alone, so it still holds
 * after the email it came from is deleted.
 */
export function isMailReminder(row: ReminderRow): boolean {
  return (
    row.createdBy === "ai" &&
    row.reminderType === "ai_suggested" &&
    row.origin === "implied" &&
    Boolean(row.itemHash) &&
    !row.noteBatchId &&
    !row.sourceInteractionId &&
    !row.importId
  );
}

/** What is said of a mail reminder. Its person and its date are the owner's own. */
export const MAIL_REMINDER_WORDS = { title: "A reminder from an email", description: null } as const;

export function sharedReminder<T extends ReminderRow>(row: T): T {
  if (!isMailReminder(row)) return row;
  // A whole row also carries the email's own quote.
  const quote = "sourceExcerpt" in row ? { sourceExcerpt: null } : {};
  return { ...row, ...quote, ...MAIL_REMINDER_WORDS };
}

/**
 * Whether a proof's table holds mail. Every table is listed so a new one has to be decided.
 * `interactions`, `memory_chunks`, `contact_opportunities`, `events`, `user_projects` and
 * `contact_briefs` hold mail beside other things, and a proof does not say which row it is: a
 * caller that shows their words has to check the row.
 */
const PROOF_TABLE_IS_MAIL: Record<RadarProofTable, boolean> = {
  email_events: true,
  contacts: false,
  interactions: false,
  events: false,
  action_items: false,
  contact_opportunities: false,
  relationship_digests: false,
  contact_career_moves: false,
  contact_signals: false,
  ai_suggestions: false,
  memory_chunks: false,
  contact_experiences: false,
  target_companies: false,
  user_projects: false,
  event_attendees: false,
  contact_briefs: false,
};

function proofIsMail(proof: RadarProof): boolean {
  switch (proof.type) {
    case "url":
      return false; // a public page
    case "record":
    case "quote":
      return PROOF_TABLE_IS_MAIL[proof.table] !== false;
    default:
      return true;
  }
}

export function cardTouchesMail(card: { reasons: readonly RadarReason[]; evidence: readonly RadarEvidence[] }): boolean {
  return (
    isEmailDerived(card.reasons) ||
    card.evidence.some(
      (e) =>
        Boolean(e.ref) || // set only on evidence from the user's mail
        (e.code !== undefined && isEmailReasonCode(e.code)) ||
        (e.proof !== undefined && proofIsMail(e.proof)),
    )
  );
}
