/**
 * What Claude and ChatGPT must never be handed: text from mail, meeting transcripts and imported
 * messages, what Orbit read about a person out of their mail or wrote about them from it, the
 * reminders, cards, events, recruiters and opportunities that came out of it, a project that may
 * have been read out of it, and what Radar's AI wrote beside all that. One marker is planted per
 * kind, every MCP read tool is RUN with real ids, and each whole JSON answer is searched. A tool
 * that errors fails.
 *
 * A tool with nothing to return passes the search and proves nothing. The tools that hold
 * conversations or people are checked for the planted rows too; the rest are named at the end of
 * the run while they still come back empty.
 *
 * To cover another kind of text: add a recipe to `PLANT`, list the kind in `NEVER_SHARED`, and
 * give any new tool that needs arguments an entry in `argsFor`.
 *
 * PGlite, no AI key. Run: npx tsx scripts/smoke-assistant-leaks.ts
 */
import "./smoke/_env";

process.env.ORBIT_DEMO_DATA = "off";

import { createRequire } from "node:module";
import { and, eq, sql } from "drizzle-orm";
import { updateInteraction } from "../src/actions/contacts";
import { getDb } from "../src/db";
import {
  agentSendRequests,
  aiSuggestions,
  contactBriefs,
  contactOpportunities,
  contacts,
  emailEvents,
  emailSends,
  emailThreads,
  eventAttendees,
  events,
  gmailConnections,
  interactions,
  jobFeedSources,
  jobPostings,
  memoryChunks,
  meetingSessions,
  meetingTranscriptSegments,
  noteBatches,
  radarOpportunities,
  recommendations,
  recruiters,
  reminders,
  userGoals,
  userProjects,
  userRecruiterLinks,
  userSettings,
  type SuggestionType,
} from "../src/db/schema";
import { approveAgentSend } from "../src/lib/agent-send-approve";
import { createAgentSendRequest } from "../src/lib/agent-sends";
import { awaitingReplyDescription } from "../src/lib/awaiting-reply";
import { buildRecentDiscussions, generateAndStoreContactBrief } from "../src/lib/contact-brief";
import { createContactForUser, logInteractionForUser, updateContactForUser } from "../src/lib/contact-writes";
import { encrypt } from "../src/lib/crypto";
import { retryFailedSend, sendComposed } from "../src/lib/email/compose";
import "../src/lib/email/origin-registrations";
import { dispatchEmailSend, enqueueEmail } from "../src/lib/email/outbox";
import { setProviderOverride } from "../src/lib/email/providers";
import { MailProviderError } from "../src/lib/email/providers/types";
import { listReplyTargets, setReplyInboxOverride, type ReplySource } from "../src/lib/email/reply-targets";
import { addInboxPersonForUser } from "../src/lib/email-intel/inbox-actions";
import { scheduleEmailEventReminder } from "../src/lib/email-intel/reminders";
import { upsertThreadResult } from "../src/lib/email-intel/store";
import type { PageContext } from "../src/lib/extension/contract";
import { saveContactFromExtension } from "../src/lib/extension/writes";
import { recordDiscoveryCandidates } from "../src/lib/events/discovery/record";
import { attendeeIdentityKey } from "../src/lib/events/identity";
import { recordMetAtEvent, upsertEventAttendees } from "../src/lib/events/store";
import { detectJobChanges, loadJobBaseline, recordJobChanges } from "../src/lib/job-changes";
import { jobCompanyBucketKey, jobCompanyKeys } from "../src/lib/jobs/company-match";
import { matchJobPostings } from "../src/lib/jobs/matcher";
import { saveNoteBatch } from "../src/lib/note-batch-save";
import { GOOGLE_SCOPES } from "../src/lib/google-scopes";
import { emptyNoteBatchResult } from "../src/lib/note-batches";
import { saveOpportunityForUser } from "../src/lib/radar/opportunity-actions";
import { trackRadarOpportunityForUser } from "../src/lib/radar/plays";
import { startQueryCount, stopQueryCount } from "../src/lib/query-counter";
import { createReminderForUser } from "../src/lib/reminder-writes";
import { ORBIT_TOOLS } from "../src/lib/tools/definitions";
import { isToolError, runTool, toolsFor, type OrbitTool, type ToolSurface } from "../src/lib/tools/registry";
import { hashSourceNote } from "../src/lib/suggested-reminder-utils";
import { ensureUserSettings } from "../src/lib/user-settings";

/** Who a server action runs for on a local server without Clerk. */
const USER = "demo-user";
const HOUR = 3_600_000;
const FEED = "smoke-assistant-leaks.feed";
/** What reading a note gives for a person, with nothing in it but who and what `saveNoteBatch` is told. */
const PARSED = {
  company: "Larkspur", role: null, presence: "participant" as const, location: null, email: null, linkedin_url: null, met_at: null, topics: [], action_items: [],
  follow_up_recommendation: null, follow_up_days: null, relationship_score_suggestion: 3, relevance: null, tags: [], key_facts: [], opportunities: [],
  implied_next_steps: [], shared_interests: [], suggested_next_message: null, confidence: 0.9, interaction_date: "2026-09-01", low_confidence_fields: [],
};

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}

const ids = { contact: "", event: "", summit: "", mailEvent: "", found: "" };
const markers: Record<string, string> = {};
/** The people Orbit read something about out of mail, by the kind planted on them. */
const people: Record<string, { id: string; name: string; email: string }> = {};
/** People with a description Orbit wrote, by whether an assistant may read it. */
const described = { mailed: "", marked: "", clean: "" };
/** The people whose email the owner answered from Orbit, by the kind planted on them, how many conversations each has, and what Orbit's chat reads of it. */
const repliedTo: Record<string, { id: string; talks: number; subject: string; said: string; inOutbox: boolean }> = {};
/** What a project says, and what Radar's AI wrote on a card, on a find, and on finds saved since. */
const PROJECT = { title: "CANARY-PROJECT-TITLE-7Q", topic: "CANARY-PROJECT-TOPIC-7Q", summary: "CANARY-PROJECT-SUMMARY-7Q", ref: "CANARY-PROJECT-REF-7Q" };
const RADAR_AI = { why: "CANARY-RADARAI-WHY-7Q", step: "CANARY-RADARAI-STEP-7Q", angle: "CANARY-RADARAI-ANGLE-7Q", find: "CANARY-RADARAI-FIND-7Q", link: "CANARY-RADARAI-LINK-7Q", person: "CANARY-RADARAI-PERSON-7Q", program: "CANARY-RADARAI-PROGRAM-7Q" };
/** The people whose Radar card names the project, or has the AI's words on it. */
const RADAR_PEOPLE = ["Radar Tag", "Radar Event", "Radar Words", "Radar Link"] as const;
/** The parts of a description. `goalWhy` is its reason for one of the person's goals. */
const DESCRIPTION = ["summary", "standing", "nextStep", "goalWhy", "keyFact"] as const;
const wrote = (who: keyof typeof described, part: string) => `CANARY-${who.toUpperCase()}-${part.toUpperCase()}-7Q`;
const QUIETLY = { skipRevalidate: true, skipEmbedding: true, skipSummary: true } as const;
/** Every planted interaction, newest first by `ageHours`. */
const rows: Array<{ kind: string; id: string }> = [];

/** A conversation row carrying the marker in both its summary and its notes. */
function conversation(
  ageHours: number,
  values: { interactionType: string; source: string | null; direction?: "in" | "out"; externalId?: string }
) {
  return async (marker: string, kind: string) => {
    const db = await getDb();
    const [row] = await db
      .insert(interactions)
      .values({
        userId: USER,
        contactId: ids.contact,
        ...values,
        aiSummary: `${marker} summary`,
        rawNotes: `${marker} notes`,
        interactionDate: new Date(Date.now() - ageHours * HOUR),
      })
      .returning();
    rows.push({ kind, id: row.id });
  };
}

/** Sends one through the outbox, as Orbit does once the time to undo it is over. */
async function dispatched(queued: Awaited<ReturnType<typeof sendComposed>>): Promise<string> {
  if (!queued.ok) throw new Error(`the email was not queued: ${queued.message}`);
  await (await getDb()).update(emailSends).set({ sendAt: sql`now() - interval '1 second'` }).where(eq(emailSends.id, queued.sendId));
  return dispatchEmailSend(queued.sendId);
}
const compose = (contactId: string, to: string, subject: string, body: string, replyTo?: string) =>
  sendComposed(USER, { to: [to], cc: [], bcc: [], subject, body, contactId, fromName: null, replyTo });
let refuseSends = false;
let inMailbox = "";

/**
 * Someone whose email, with the marker as its subject, the owner answered from Orbit: by one of the
 * composer's ways, by one that failed and was sent again, by approving an assistant's draft (now, now
 * with its summary cleared since, or before the outbox), or with a message to a recruiter, which can
 * repeat it without "Re:". Then Orbit describes them.
 */
function replySend(...ways: Array<ReplySource | "retry" | "draft" | "cleared draft" | "old draft" | "recruiter">) {
  return async (marker: string, kind: string) => {
    const db = await getDb();
    const email = `${kind.toLowerCase()}@work.io`;
    const [person] = await db.insert(contacts).values({ userId: USER, fullName: `Answered ${kind}`, email, source: "linkedin" }).returning();
    await db.insert(interactions).values({
      userId: USER, contactId: person.id, interactionType: "note", source: "capture", aiSummary: "Talked about kilns", interactionDate: new Date(Date.now() - 48 * HOUR),
    });
    inMailbox = marker;
    if (ways[0] !== "inbox")
      await db.insert(interactions).values({
        userId: USER, contactId: person.id, interactionType: "email", source: "inbound_mail", direction: "in", externalId: `mail:${kind}@mail.example:${person.id}`,
        aiSummary: marker, rawNotes: `${marker} body`, interactionDate: new Date(Date.now() - 24 * HOUR),
      });
    for (const way of ways) {
      if (way === "old draft") {
        // As approving one logged it then.
        await logInteractionForUser(
          USER,
          {
            contactId: person.id, interactionType: "email", interactionDate: new Date(), rawNotes: `Re: ${marker}\n\n${marker} quoted`,
            source: "mcp", direction: "out", externalId: `mcp:send:${crypto.randomUUID()}`,
          },
          { skipRevalidate: true }
        );
        continue;
      }
      if (way === "draft" || way === "cleared draft") {
        const draft = await createAgentSendRequest(USER, { contactId: person.id, toEmail: email, subject: `Re: ${marker}`, body: `${marker} quoted` });
        const { status } = await approveAgentSend(USER, draft.id);
        if (status !== "sent") throw new Error(`the draft ended as ${status}`);
        if (way === "cleared draft") await clearSummary(person.id);
        continue;
      }
      if (way === "recruiter") {
        // As `sendRecruiterDrafts` sends one the owner approved.
        const queued = await enqueueEmail(USER, {
          to: [email], subject: marker, bodyText: `${marker} quoted`, fromName: null, origin: "recruiter", idempotencyKey: `recruiter:${kind}`,
          threadId: "gt-1", delayMs: 0, chargeBurst: false, provider: "gmail",
        });
        if (!queued.ok || (await dispatchEmailSend(queued.id)) !== "sent") throw new Error("the message to a recruiter was not sent");
        continue;
      }
      const target = (await listReplyTargets(USER, person.id)).find((t) => t.source === (way === "retry" ? "logged" : way));
      if (!target) throw new Error(`no ${way} target to reply to`);
      refuseSends = way === "retry";
      const queued = await compose(person.id, email, "", `${marker} quoted`, target.key);
      let outcome = await dispatched(queued);
      refuseSends = false;
      if (way === "retry" && queued.ok && outcome === "failed") outcome = await dispatched(await retryFailedSend(USER, queued.sendId, null));
      if (outcome !== "sent") throw new Error(`the ${way} reply ended as ${outcome}`);
    }
    const talks = await db.select().from(interactions).where(eq(interactions.contactId, person.id));
    const subject = ways[0] === "recruiter" ? marker : `Re: ${marker}`;
    const source = ways[0].endsWith("draft") ? "mcp" : ways[0] === "recruiter" ? "recruiter_send" : "email_send";
    const bare = ways[0] === "cleared draft" || ways[0] === "old draft";
    const said = bare ? `${marker} quoted` : `Emailed: ${subject}`;
    const replies = talks.filter((t) => t.source === source && (bare ? !t.aiSummary && t.rawNotes?.includes(said) : t.aiSummary === said));
    if (replies.length !== ways.length) throw new Error(`the ${ways.join()} reply isn't logged with the words of theirs: ${JSON.stringify(talks.map((t) => [t.aiSummary, t.rawNotes]))}`);
    repliedTo[kind] = { id: person.id, talks: talks.length, subject, said, inOutbox: ways[0] !== "old draft" };
    await generateAndStoreContactBrief(USER, person.id, { meter: false });
  };
}

/** The owner empties the summary of the draft just sent, in the edit sheet. */
async function clearSummary(contactId: string) {
  const [sent] = await (await getDb()).select().from(interactions).where(and(eq(interactions.contactId, contactId), eq(interactions.source, "mcp")));
  // What an action has around it: a request, and on a local server the account it runs for.
  const load = createRequire(__filename);
  const [server, cache] = [load("next/server") as Record<string, unknown>, load("next/cache") as Record<string, unknown>];
  const env = process.env as Record<string, string | undefined>;
  const was = { after: server.after, revalidatePath: cache.revalidatePath, mode: env.NODE_ENV };
  const later: unknown[] = [];
  server.after = (work: () => unknown) => void later.push(work());
  cache.revalidatePath = () => {};
  env.NODE_ENV = "development";
  await updateInteraction(sent.id, { interactionType: "email", aiSummary: "", rawNotes: sent.rawNotes ?? "" });
  await Promise.allSettled(later);
  server.after = was.after;
  cache.revalidatePath = was.revalidatePath;
  if (was.mode === undefined) delete env.NODE_ENV;
  else env.NODE_ENV = was.mode;
}

/** Someone whose `field` was read out of an email signature, through the writer that does it. */
function signature(name: string, known: { company?: string; title?: string }, field: "company" | "title") {
  return async (marker: string, kind: string) => {
    const email = `${kind.toLowerCase()}@people.example`;
    const person = await createContactForUser(USER, { fullName: name, email, source: "linkedin", ...known }, QUIETLY);
    await updateContactForUser(USER, person.id, { [field]: marker }, { ...QUIETLY, by: "signature" });
    people[kind] = { id: person.id, name, email };
  };
}

/** One thing Orbit read in the mailbox. */
async function mailEvent(threadId: string, values: Omit<typeof emailEvents.$inferInsert, "userId" | "threadRowId" | "source" | "occurredAt">) {
  const db = await getDb();
  await upsertThreadResult(USER, {
    threadId, lastMessageId: "m1", subject: "x", participants: ["mary@shelley.example"],
    lastDirection: "in", decision: "classify", triageScore: 3, event: null,
  });
  const [thread] = await db.select().from(emailThreads).where(and(eq(emailThreads.userId, USER), eq(emailThreads.threadId, threadId)));
  const [row] = await db
    .insert(emailEvents)
    .values({ ...values, userId: USER, threadRowId: thread.id, source: "ai", occurredAt: new Date(Date.now() - 24 * HOUR) })
    .returning();
  return row;
}

/** A Radar card about Ada that an email is behind. */
async function mailCard(marker: string, kind: "opportunity" | "heads_up") {
  const db = await getDb();
  const [card] = await db
    .insert(recommendations)
    .values({
      userId: USER, contactId: ids.contact, kind, score: 99, bucket: "soon", inputsHash: marker,
      reasons: [{ code: "email_job", label: `${marker} is hiring`, points: 30 }],
      evidence: [{ label: `${marker} evidence`, at: null, code: "email_job" }],
      expiresAt: new Date(Date.now() + 48 * HOUR),
    })
    .returning();
  return card.id;
}

/** A recruiter the mail scan logged. Someone who is also a contact is still named. */
async function scannedRecruiter(fullName: string, firm: string, contactId: string | null) {
  const db = await getDb();
  const [row] = await db
    .insert(recruiters)
    .values({ fullName, nameNormalized: fullName.toLowerCase(), firm, specialty: [firm], createdByUserId: USER })
    .returning();
  await db.insert(userRecruiterLinks).values({ userId: USER, recruiterId: row.id, source: "gmail", contactId });
}

/**
 * `get_contact` returns only the ten newest rows, so every never-shared conversation is newer
 * than the controls that may be shared.
 */
const PLANT: Record<string, (marker: string, kind: string) => Promise<void>> = {
  gmail: conversation(1, { interactionType: "email", source: "gmail_activity", direction: "in" }),
  inboundMail: conversation(2, { interactionType: "email", source: "inbound_mail", direction: "in" }),
  linkedin: conversation(3, { interactionType: "linkedin_message", source: "linkedin_messages", direction: "out" }),
  whatsapp: conversation(4, { interactionType: "message", source: "whatsapp", direction: "in" }),
  imessage: conversation(5, { interactionType: "message", source: "imessage", direction: "out" }),
  unsourcedEmail: conversation(6, { interactionType: "email", source: null }),
  reachOut: conversation(7, { interactionType: "reach_out", source: "ai_derived" }),
  api: conversation(8, { interactionType: "message", source: "api:x" }),
  note: conversation(9, { interactionType: "note", source: "capture" }),
  calendar: conversation(30, { interactionType: "meeting", source: "google_calendar" }),
  followUp: conversation(31, { interactionType: "message", source: "follow_up" }),
  // A new message: its subject is the owner's.
  ownSend: async (marker, kind) => {
    const db = await getDb();
    if ((await dispatched(await compose(ids.contact, "ada@work.io", `${marker} summary`, `${marker} notes`))) !== "sent") throw new Error("the new message was not sent");
    const [row] = await db
      .update(interactions)
      .set({ interactionDate: new Date(Date.now() - 32 * HOUR) })
      .where(and(eq(interactions.contactId, ids.contact), eq(interactions.source, "email_send")))
      .returning();
    rows.push({ kind, id: row.id });
  },
  replySendLogged: replySend("logged"),
  replySendOrbit: replySend("logged", "orbit"),
  replySendInbox: replySend("inbox"),
  replySendRetry: replySend("retry"),
  replySendDraft: replySend("draft"),
  replySendCleared: replySend("cleared draft"),
  replySendOldDraft: replySend("old draft"),
  recruiterSend: replySend("recruiter"),
  transcript: async (marker) => {
    const db = await getDb();
    const [session] = await db
      .insert(meetingSessions)
      .values({ userId: USER, title: "Pilot sync", status: "saved", attendees: [{ name: "Ada Lovelace" }] })
      .returning();
    await db.insert(meetingTranscriptSegments).values({
      sessionId: session.id,
      userId: USER,
      seq: 0,
      startMs: 0,
      endMs: 1000,
      text: `${marker} said out loud`,
      engine: "deepgram",
    });
  },
  captureText: async (marker) => {
    const db = await getDb();
    await db.insert(noteBatches).values({
      userId: USER,
      sourceHash: "smoke-assistant-leaks",
      sourceText: `Meeting: ${marker}\n\n${marker} body`,
      anchorDate: new Date(),
      result: emptyNoteBatchResult(),
    });
  },
  signatureTitle: signature("Grace Hopper", { company: "Acme" }, "title"),
  signatureCompany: signature("Alan Turing", { title: "Analyst" }, "company"),
  oldEmployer: signature("Katherine Johnson", { title: "Analyst" }, "company"),
  inboxTitle: async (marker, kind) => {
    const email = "mary@shelley.example";
    await mailEvent("smoke-assistant-leaks", {
      kind: "process_update", stage: "screening", company: "Northwind", summary: "A phone screen", confidence: 0.9,
      people: [{ name: "Mary Shelley", email, title: marker }],
    });
    const added = await addInboxPersonForUser(USER, email);
    if (!added.ok) throw new Error(`adding the inbox person failed: ${added.message}`);
    people[kind] = { id: added.contactId, name: "Mary Shelley", email };
  },
  // Through the writer, so a change to what it stores breaks this.
  mailReminder: async (marker) => {
    const event = await mailEvent("smoke-assistant-leaks-reminder", {
      kind: "job_posting", company: marker, role: `${marker} role`, summary: `${marker} summary`, evidenceQuote: `${marker} quote`, confidence: 0.9,
    });
    const made = await scheduleEmailEventReminder(USER, { contactId: ids.contact, eventId: event.id, onThread: true, days: 3 });
    if (!made?.created) throw new Error("the mail reminder was not made");
  },
  mailCard: async (marker) => void (await mailCard(marker, "heads_up")),
  // The words of a card that has since been acted on: only the opportunity still holds them.
  mailOpportunity: async (marker) => {
    const saved = await trackRadarOpportunityForUser(USER, { source: "recommendation", id: await mailCard(marker, "opportunity") });
    if (!saved.ok) throw new Error(`saving the opportunity failed: ${saved.message}`);
  },
  mailFind: async (marker) => {
    const db = await getDb();
    await db.insert(radarOpportunities).values({
      userId: USER, kind: "event", title: marker, why: `${marker} why`, dedupeKey: marker, score: 90,
      evidence: [{ label: `${marker} evidence`, at: null, code: "email_event" }],
    });
  },
  mailRecruiter: (marker) => scannedRecruiter(marker, `${marker} firm`, null),
  mailRecruiterFirm: (marker) => scannedRecruiter("Rosalind Franklin", marker, ids.contact),
  // Orbit once logged a conversation for each guest, named after the event.
  mailEvent: async (marker, kind) => {
    const db = await getDb();
    const [event] = await db
      .insert(events)
      .values({
        userId: USER, title: marker, venue: `${marker} venue`, city: `${marker} city`, startsAt: new Date(Date.now() - 72 * HOUR),
        discoveredVia: "gmail", rsvpStatus: "going", roleSource: "inferred",
      })
      .returning();
    ids.mailEvent = event.id;
    await db
      .insert(eventAttendees)
      .values({ eventId: event.id, userId: USER, fullName: "Ada Lovelace", contactId: ids.contact, attendeeRole: "speaker", identityKey: "ada" });
    await conversation(33, { interactionType: "meeting", source: "event", externalId: `evt:${event.id}:${ids.contact}` })(marker, kind);
  },
  // An event the calendar found, and an email then said where it is.
  mailPlace: async (marker) => {
    const report = {
      url: null, platform: "luma" as const, providerEventId: "evt-rooftop", title: "Rooftop talk", startsAt: new Date(Date.now() + 96 * HOUR), endsAt: null,
      timezone: null, location: null, roleHint: null, rsvpHint: "going" as const, attendees: [], evidence: {},
    };
    await recordDiscoveryCandidates(USER, [{ ...report, source: "gcal", sourceRef: "gcal:rooftop" }]);
    await recordDiscoveryCandidates(USER, [{ ...report, source: "gmail", sourceRef: "gmail:rooftop", location: `${marker} hall`, url: `https://luma.com/${marker}` }]);
  },
};

/** Inserts a row holding a unique marker and returns the marker. */
async function plant(kind: string): Promise<string> {
  const marker = `CANARY-${kind.toUpperCase()}-7Q`;
  await PLANT[kind](marker, kind);
  markers[kind] = marker;
  return marker;
}

/** Kinds no MCP tool may show. */
const NEVER_SHARED = [
  "gmail",
  "inboundMail",
  "linkedin",
  "whatsapp",
  "imessage",
  "unsourcedEmail",
  "reachOut",
  "api",
  "transcript",
  "captureText",
  "signatureTitle",
  "signatureCompany",
  "oldEmployer",
  "inboxTitle",
  "mailReminder",
  "mailCard",
  "mailOpportunity",
  "mailFind",
  "mailRecruiter",
  "mailRecruiterFirm",
  "mailEvent",
  "mailPlace",
  "replySendLogged",
  "replySendOrbit",
  "replySendInbox",
  "replySendRetry",
  "replySendDraft",
  "replySendCleared",
  "replySendOldDraft",
  "recruiterSend",
];
const MAIL_AND_MESSAGES = ["gmail", "inboundMail", "linkedin", "whatsapp", "imessage", "unsourcedEmail", "reachOut", "api"];

/** What stands in for the words of each, by the row's `source`. */
const REPLACED: Array<[source: string | null, summary: string | null]> = [
  ["gmail_activity", "Email received"],
  ["inbound_mail", "Email received"],
  ["linkedin_messages", "LinkedIn message sent"],
  ["whatsapp", "WhatsApp message received"],
  ["imessage", "iMessage sent"],
  ["ai_derived", "Message"],
  ["api:x", null],
  [null, null],
];

/** One or more argument sets per tool. A tool not named here runs with none. */
function argsFor(name: string): unknown[] {
  const contactId = ids.contact;
  const eventId = ids.event;
  const mailPeople = Object.values(people);
  const map: Record<string, unknown[]> = {
    search_contacts: [{ query: "Ada" }, ...mailPeople.map((p) => ({ query: p.name }))],
    get_contact: [{ contactId }, ...mailPeople.map((p) => ({ contactId: p.id }))],
    who_do_i_know_at: [{ company: "Acme" }],
    get_timeline: [{ contactId, limit: 20 }, { contactId: people.oldEmployer.id }],
    find_path_to: [{ target: "Acme" }, ...mailPeople.map((p) => ({ target: p.name }))],
    query_contacts: [{}, { companies: ["Acme"] }, { group_by: "company" }],
    query_interactions: [
      { limit: 50 },
      { contactId, limit: 50 },
      { group_by: "source" },
      { group_by: "contact" },
      { group_by: "type" },
    ],
    list_reminders: [{ view: "upcoming" }, { view: "upcoming", contactId }],
    list_events: [{}, { when: "past" }],
    get_event_roster: [{ eventId }, { eventId: ids.mailEvent }],
    who_to_talk_to: [{ eventId }, { eventId: ids.summit }, { eventId: ids.mailEvent }],
    events_with_contact: [{ contactId }],
    list_opportunities: [{}, { status: "all" }, { status: "all", contactId }],
    list_radar_cards: [{}, { limit: 10 }],
    what_needs_attention: [{ limit: 15 }],
    get_dossier: [{ contactId }, ...mailPeople.map((p) => ({ contactId: p.id }))],
  };
  const both = [...Object.values(described), ids.found];
  map.search_contacts.push({ query: "Described" }, { query: "Found Person" }, { query: "Answered" });
  both.push(...Object.values(repliedTo).map((p) => p.id));
  for (const tool of ["get_contact", "get_dossier", "get_timeline"]) map[tool].push(...both.map((id) => ({ contactId: id })));
  map.list_sent_emails = [{ limit: 20 }, ...Object.values(repliedTo).map((p) => ({ contactId: p.id }))];
  return map[name] ?? [{}];
}

async function call(name: string, args: unknown, surface: ToolSurface): Promise<string> {
  const tool = ORBIT_TOOLS.find((t) => t.name === name) as OrbitTool;
  const payload = await runTool(tool, USER, args, { surface, scopes: ["read"] });
  check(`${name} answers on ${surface}`, !isToolError(payload), JSON.stringify(payload));
  return JSON.stringify(payload);
}

/** Every one of these tools, with real ids, as the JSON an assistant would read. */
async function runEveryTool(tools: readonly OrbitTool[], surface: ToolSurface = "mcp"): Promise<{ tool: string; text: string }[]> {
  const out: { tool: string; text: string }[] = [];
  for (const tool of tools) {
    for (const args of argsFor(tool.name)) out.push({ tool: tool.name, text: await call(tool.name, args, surface) });
  }
  return out;
}

/** Nothing in it but blanks, zeros and empty lists. */
function isEmpty(value: unknown): boolean {
  if (value && typeof value === "object") return Object.values(value).every(isEmpty);
  return !value;
}

/** Which kinds a tool shows Orbit's own chat, so must hold back from an assistant beside the person's name. */
const PEOPLE_TOOLS: Array<[tool: string, args: (person: { id: string; name: string }) => unknown, kinds: string[]]> = [
  ["search_contacts", (p) => ({ query: p.name }), ["signatureTitle", "signatureCompany", "inboxTitle"]],
  ["get_contact", (p) => ({ contactId: p.id }), ["signatureTitle", "signatureCompany", "inboxTitle"]],
  ["who_do_i_know_at", () => ({ company: "Acme" }), ["signatureTitle"]],
  ["due_followups", () => ({}), ["signatureCompany"]],
  ["get_network_overview", () => ({}), ["signatureCompany"]],
  ["find_path_to", () => ({ target: "Acme" }), ["signatureTitle"]],
  ["find_path_to", (p) => ({ target: p.name }), ["signatureTitle", "signatureCompany", "inboxTitle"]],
  ["query_contacts", () => ({}), ["signatureTitle", "signatureCompany", "inboxTitle"]],
  ["get_event_roster", () => ({ eventId: ids.event }), ["signatureTitle", "signatureCompany", "inboxTitle"]],
  ["who_to_talk_to", () => ({ eventId: ids.summit }), ["signatureTitle", "signatureCompany", "inboxTitle"]],
  ["list_radar_cards", () => ({}), ["signatureCompany"]],
  ["radar_briefing", () => ({}), ["signatureCompany"]],
  ["what_needs_attention", () => ({}), ["signatureTitle", "signatureCompany", "inboxTitle"]],
  ["get_dossier", (p) => ({ contactId: p.id }), ["signatureTitle", "signatureCompany", "inboxTitle"]],
];

/** An open role at `company`, and `contactId` watched for one. */
async function opening(company: string, title: string, contactId: string) {
  const db = await getDb();
  const day = new Date(Date.now() - 24 * HOUR);
  await db.insert(contactOpportunities).values({ userId: USER, contactId, kind: "internship", label: "an internship", status: "open", createdBy: "user" });
  await db.insert(jobPostings).values({
    sourceId: FEED, externalId: title, companyName: company, companyKey: jobCompanyBucketKey(jobCompanyKeys(company)!), title,
    url: "https://jobs.example", datePosted: day, dateUpdated: day,
  });
}

/** Job news about people whose employer came out of mail: openings there, then one of them moves on. */
async function jobNews() {
  const db = await getDb();
  await db.insert(jobFeedSources).values({ id: FEED, label: "Smoke", url: "https://jobs.example", season: "Summer 2027" });
  await opening("Acme, Inc.", "Openrole Intern", ids.contact);
  await opening(markers.signatureCompany, "Heldrole Intern", people.signatureCompany.id);
  await opening(markers.oldEmployer, "Oldrole Intern", people.oldEmployer.id);
  await matchJobPostings();
  const mover = people.oldEmployer.id;
  const now = new Date();
  await recordJobChanges(
    USER,
    mover,
    detectJobChanges(await loadJobBaseline(USER, mover), [
      { kind: "role", organization: "Newco", title: "Lead", fieldOfStudy: null, location: null, description: null, startYear: now.getFullYear(), startMonth: now.getMonth() + 1, endYear: null, endMonth: null, isCurrent: true },
    ]),
    { source: "web" }
  );
  await briefOn(mover);
}

/** The brief's quoted lines, written from the conversations as they read now. */
async function briefOn(contactId: string) {
  const db = await getDb();
  const theirs = await db.query.interactions.findMany({ where: eq(interactions.contactId, contactId) });
  const brief = { standing: "Warm.", recentDiscussions: buildRecentDiscussions(theirs), mailFree: 1 };
  await db.insert(contactBriefs).values({ contactId, userId: USER, ...brief }).onConflictDoUpdate({ target: contactBriefs.contactId, set: brief });
}

/** Three people Orbit described: one from mail, one with mail but marked as written without it, one with none. */
async function describePeople() {
  const db = await getDb();
  const [goal] = await db.insert(userGoals).values({ userId: USER, text: "Find a mentor" }).returning();
  for (const who of Object.keys(described) as (keyof typeof described)[]) {
    const [person] = await db
      .insert(contacts)
      .values({ userId: USER, fullName: `Described ${who}`, aiSummary: wrote(who, "summary"), keyFacts: [wrote(who, "keyFact")] })
      .returning();
    described[who] = person.id;
    await db.insert(interactions).values({
      userId: USER, contactId: person.id, interactionType: who === "clean" ? "note" : "email", source: who === "clean" ? "capture" : "gmail_activity",
      aiSummary: "x", interactionDate: new Date(Date.now() - 200 * HOUR),
    });
    await db.insert(contactBriefs).values({
      contactId: person.id, userId: USER, standing: wrote(who, "standing"), nextStep: wrote(who, "nextStep"), mailFree: who === "marked" ? 1 : null,
      goalFit: { judged: [goal.id], items: [{ goalId: goal.id, why: wrote(who, "goalWhy") }] },
    });
  }
}

/** A project a run with mail wrote, every line Radar has that can name one, and the AI's words. */
async function radarText() {
  const db = await getDb();
  await db.insert(userProjects).values({
    userId: USER, title: PROJECT.title, summary: PROJECT.summary, topics: [PROJECT.topic], sourceRefs: [{ type: "x", id: PROJECT.ref }], detectedFrom: "gmail", mailInInput: 1,
  });
  const made = await db.insert(contacts).values(RADAR_PEOPLE.map((fullName) => ({ userId: USER, fullName }))).returning();
  const [tagged, guest, told, linked] = RADAR_PEOPLE.map((name) => made.find((c) => c.fullName === name)!.id);
  const [attendee] = await db.insert(eventAttendees).values({ eventId: ids.event, userId: USER, fullName: "Radar Event", contactId: guest, identityKey: "radar" }).returning();
  const passages = await db
    .insert(memoryChunks)
    .values(["a", "b"].map((contentHash) => ({ userId: USER, contactId: linked, sourceKind: "note_batch" as const, sourceId: ids.contact, chunkIndex: contentHash === "a" ? 0 : 1, content: "words", contentHash })))
    .returning();
  const card = { userId: USER, kind: "opportunity" as const, bucket: "soon" as const, expiresAt: new Date(Date.now() + 48 * HOUR) };
  await db.insert(recommendations).values([
    {
      ...card, contactId: tagged, score: 40, inputsHash: "tag",
      reasons: [{ code: "semantic_match", label: `Project match (${PROJECT.title}): ${PROJECT.topic}`, points: 10 }],
      evidence: [{ code: "semantic_match", label: "From their profile", at: null, proof: { type: "record", table: "contacts", id: tagged } }],
    },
    {
      ...card, contactId: guest, score: 39, inputsHash: "event",
      reasons: [{ code: "event_leverage", label: `At Founders mixer — aligns with ${PROJECT.title}`, points: 10 }],
      evidence: [{ code: "event_leverage", label: "Event: Founders mixer", at: null, proof: { type: "record", table: "event_attendees", id: attendee.id } }],
    },
    {
      ...card, contactId: told, score: 38, inputsHash: "words",
      reasons: [{ code: "dormant", label: "Quiet for a while", points: 10 }, { code: "project_match", label: `Matches your active project: ${PROJECT.title}`, points: 5 }],
      aiNote: { why: RADAR_AI.why, nextStep: RADAR_AI.step, opener: "x", inputsHash: "x", generatedAt: "2026-01-01" }, aiAngle: RADAR_AI.angle,
    },
    {
      ...card, contactId: linked, score: 37, inputsHash: "link",
      reasons: [{ code: "connect_share", label: `Share what Bo told you: ${RADAR_AI.link}`, points: 10 }],
      evidence: passages.map((p) => ({ code: "connect_share", label: "From your note", at: null, proof: { type: "quote" as const, table: "memory_chunks" as const, id: p.id, quote: "words" } })),
    },
  ]);
  // Saving a find copies its reason, and the owner may write around it.
  const finds = await db
    .insert(radarOpportunities)
    .values([
      { userId: USER, kind: "person" as const, title: "Found Person", why: RADAR_AI.person, dedupeKey: "found", expiresAt: card.expiresAt },
      { userId: USER, kind: "program" as const, title: "Found program", why: RADAR_AI.program, url: "https://x.example/program", dedupeKey: "program", expiresAt: card.expiresAt },
    ])
    .returning();
  for (const find of finds) {
    const saved = await saveOpportunityForUser(USER, find.id);
    if (!saved.ok) throw new Error(saved.message);
    if (saved.contactId) ids.found = saved.contactId;
  }
  await updateContactForUser(USER, ids.contact, { notes: `Lent me a book.\n\n${RADAR_AI.person}` }, QUIETLY);
  // A description from before the marks was written from those notes as they stood.
  const old = { standing: RADAR_AI.person, nextStep: RADAR_AI.person, mailFree: null };
  await db.update(contacts).set({ aiSummary: RADAR_AI.person, keyFacts: [RADAR_AI.person] }).where(eq(contacts.id, ids.found));
  await db.insert(contactBriefs).values({ contactId: ids.found, userId: USER, ...old }).onConflictDoUpdate({ target: contactBriefs.contactId, set: old });
}

async function clear() {
  const db = await getDb();
  await db.delete(userProjects).where(eq(userProjects.userId, USER));
  await db.delete(userGoals).where(eq(userGoals.userId, USER));
  await db.delete(emailSends).where(eq(emailSends.userId, USER));
  await db.delete(agentSendRequests).where(eq(agentSendRequests.userId, USER));
  await db.delete(gmailConnections).where(eq(gmailConnections.userId, USER));
  await db.delete(reminders).where(eq(reminders.userId, USER));
  await db.delete(userRecruiterLinks).where(eq(userRecruiterLinks.userId, USER));
  await db.delete(recruiters).where(eq(recruiters.createdByUserId, USER));
  await db.delete(radarOpportunities).where(eq(radarOpportunities.userId, USER));
  await db.delete(jobFeedSources).where(eq(jobFeedSources.id, FEED));
  await db.delete(aiSuggestions).where(eq(aiSuggestions.userId, USER));
  await db.delete(emailThreads).where(eq(emailThreads.userId, USER));
  await db.delete(meetingSessions).where(eq(meetingSessions.userId, USER));
  await db.delete(noteBatches).where(eq(noteBatches.userId, USER));
  await db.delete(eventAttendees).where(eq(eventAttendees.userId, USER));
  await db.delete(events).where(eq(events.userId, USER));
  await db.delete(contactBriefs).where(eq(contactBriefs.userId, USER));
  await db.delete(interactions).where(eq(interactions.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));
}

async function seed() {
  const db = await getDb();
  await ensureUserSettings(USER);
  await db
    .update(userSettings)
    .set({ emailIntelEnabled: 1, radarEnabledAt: new Date(), radarLastRunAt: new Date() })
    .where(eq(userSettings.userId, USER));
  const [contact] = await db
    .insert(contacts)
    .values({ userId: USER, fullName: "Ada Lovelace", company: "Acme", title: "Engineer", email: "ada@work.io" })
    .returning();
  ids.contact = contact.id;
  const [event] = await db
    .insert(events)
    .values({ userId: USER, title: "Founders mixer", startsAt: new Date(Date.now() - 48 * HOUR) })
    .returning();
  ids.event = event.id;
  await db
    .insert(eventAttendees)
    .values({ eventId: event.id, userId: USER, fullName: "Ada Lovelace", contactId: contact.id, identityKey: "ada" });
  await db.insert(radarOpportunities).values({ userId: USER, kind: "event", title: "Meetup downtown", why: RADAR_AI.find, dedupeKey: "own", score: 80 });
  await db.insert(gmailConnections).values({
    userId: USER, emailAddress: "owner@work.io", accessTokenEncrypted: encrypt("t"), refreshTokenEncrypted: encrypt("r"),
    tokenExpiresAt: new Date(Date.now() + HOUR), scopes: `${GOOGLE_SCOPES.gmailSend} ${GOOGLE_SCOPES.gmailRead}`, status: "active",
  });
  for (const kind of Object.keys(PLANT)) await plant(kind);
  // After the emails: sending one closes the reminders about its person.
  await createReminderForUser(USER, { contactId: contact.id, title: "Bring the book back", dueDate: new Date(Date.now() + 96 * HOUR).toISOString() });
  // Each of them is due and long unspoken to, was met at the event, and has a Radar card.
  for (const [i, person] of Object.values(people).entries()) {
    await db.insert(interactions).values({
      userId: USER, contactId: person.id, interactionType: "note", source: "capture", aiSummary: "Talked at the mixer",
      interactionDate: new Date(Date.now() - 48 * HOUR),
    });
    await db
      .update(contacts)
      .set({ nextFollowUpAt: new Date(Date.now() - 24 * HOUR), lastInteractionAt: new Date(Date.now() - 5000 * HOUR) })
      .where(eq(contacts.id, person.id));
    await db.insert(recommendations).values({
      userId: USER, contactId: person.id, kind: "reconnect", score: 90 - i, bucket: "soon", inputsHash: person.id,
      reasons: [{ code: "dormant", label: "Quiet for a while", points: 10 }], expiresAt: new Date(Date.now() + 48 * HOUR),
    });
  }
  await recordMetAtEvent(USER, event.id, Object.values(people).map((p) => p.id));
  // Next week's guest list knows only their addresses, so Orbit fills in what the contact says.
  const [summit] = await db
    .insert(events)
    .values({ userId: USER, title: "Summit", startsAt: new Date(Date.now() + 150 * HOUR) })
    .returning();
  ids.summit = summit.id;
  const guests = Object.values(people).map((p) => ({ fullName: p.name, email: p.email, company: null, title: null, linkedinUrl: null, xHandle: null }));
  await upsertEventAttendees(USER, summit.id, guests.map((g) => ({ ...g, identityKey: attendeeIdentityKey(g)! })), "csv");
  await jobNews();
  await describePeople();
  await radarText();
  // A brief that quotes every conversation, and one line about a row that does not exist.
  await db.insert(contactBriefs).values({
    contactId: contact.id,
    userId: USER,
    standing: "Warm.",
    mailFree: 1,
    recentDiscussions: [
      ...rows.map((r) => ({ interactionId: r.id, dateIso: "2026-01-01", line: `${r.kind === "ownSend" ? "Emailed: " : ""}${markers[r.kind]} discussed` })),
      { interactionId: "00000000-0000-4000-8000-000000000000", dateIso: "2026-01-01", line: "CANARY-ORPHAN-7Q" },
    ],
  });
}

/** The mailbox: sends go nowhere, and its newest message has the subject in `inMailbox`. */
function standInForGmail() {
  setProviderOverride("gmail", {
    id: "gmail",
    async identity() { return { email: "owner@work.io" }; },
    async send() {
      if (refuseSends) throw new MailProviderError("permanent", "refused");
      return { providerMessageId: "pm", providerThreadId: "pt" };
    },
    async findSent() { return null; },
  });
  setReplyInboxOverride(true);
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (!url.includes("gmail.googleapis.com")) return new Response("nope", { status: 404 });
    if (url.includes("/messages?q=")) return Response.json({ messages: [{ id: "g-1", threadId: "gt-1" }] });
    return Response.json({
      id: "g-1", threadId: "gt-1", internalDate: String(Date.now() - HOUR),
      payload: { headers: [{ name: "Message-ID", value: "<inbox-1@mail.example>" }, { name: "Subject", value: inMailbox }] },
    });
  }) as typeof fetch;
}

async function main() {
  standInForGmail();
  await clear();
  await seed();

  const tools = toolsFor(ORBIT_TOOLS, "mcp", ["read"]);
  const answers = await runEveryTool(tools);
  const neverShared = NEVER_SHARED.map((kind) => [kind, markers[kind]] as const);
  for (const { tool, text } of answers)
    for (const [kind, marker] of [...neverShared, ["a description written from mail", "CANARY-MAILED"], ["a project that may be from mail", "CANARY-PROJECT"], ["the words of Radar's AI", "CANARY-RADARAI"]])
      check(`${tool} never shows ${kind}`, !text.includes(marker), text.slice(0, 300));

  // Orbit's own bookkeeping about a contact, which a row handed over whole would carry.
  for (const { tool, text } of [...answers, ...(await runEveryTool(tools, "chat"))]) check(`${tool} doesn't say a merge was undone`, !/merge_?undone/i.test(text), text.slice(0, 300));

  // --- the tools that hold conversations did return them, only without their words ---------

  const answer = (name: string) => JSON.parse(answers.find((a) => a.tool === name)!.text);

  const contact = answer("get_contact") as { interactions: Array<{ source: string | null; summary: string | null; notes: string | null }> };
  const listedSources = contact.interactions.map((i) => i.source);
  check(
    "get_contact still lists every mail and message row",
    ["gmail_activity", "inbound_mail", "linkedin_messages", "whatsapp", "imessage", null, "ai_derived", "api:x"].every(
      (source) => listedSources.includes(source)
    ),
    JSON.stringify(listedSources)
  );
  check("get_contact still shows the person's own note", JSON.stringify(contact).includes(`${markers.note} notes`));
  // An event's description is written by whoever sent the invite.
  check("get_contact never shows a calendar event's description", !JSON.stringify(contact).includes(`${markers.calendar} notes`));

  const timeline = answers.find((a) => a.tool === "get_timeline")!.text;
  check("get_timeline still says the email happened", timeline.includes("Email received"));
  check(
    "get_timeline keeps the summaries of notes, meetings, follow-ups and the user's own sends",
    ["note", "calendar", "followUp", "ownSend"].every((k) => timeline.includes(`${markers[k]} summary`))
  );
  check("get_timeline gives no notes text on mcp", !timeline.includes(" notes"));

  const listed = answer("query_interactions") as { total: number; rows: unknown[] };
  // Each planted row, a note about each person, the one job move, one row for each described, and those with whoever was answered.
  const planted = rows.length + Object.keys(people).length + 1 + Object.keys(described).length + Object.values(repliedTo).reduce((sum, p) => sum + p.talks, 0);
  check("query_interactions still lists every conversation", listed.total === planted && listed.rows.length === planted, JSON.stringify(listed).slice(0, 300));
  check(
    "query_interactions rows keep their shape",
    Object.keys(listed.rows[0] ?? {}).join() === "id,date,type,source,contactId,contactName,summary",
    Object.keys(listed.rows[0] ?? {}).join()
  );

  type Said = Array<{ source: string | null; summary: string | null; contactId?: string }>;
  const said: Array<[tool: string, entries: Said]> = [
    ["get_contact", contact.interactions],
    ["get_timeline", (JSON.parse(timeline) as { entries: Said }).entries],
    ["query_interactions", (listed.rows as Said).filter((r) => r.contactId === ids.contact)],
  ];
  for (const [tool, entries] of said)
    for (const [source, summary] of REPLACED) {
      const shown = entries.filter((e) => e.source === source).map((e) => e.summary);
      check(`${tool} gives ${summary ? `"${summary}"` : "nothing"} for ${source ?? "an unsourced email"}`, shown.length === 1 && shown[0] === summary, JSON.stringify(shown));
    }

  const dossier = answers.find((a) => a.tool === "get_dossier")!.text;
  check(
    "get_dossier keeps the discussions of notes, meetings, follow-ups and the user's own sends",
    ["note", "calendar", "followUp", "ownSend"].every((k) => dossier.includes(`${markers[k]} discussed`)),
    dossier.slice(0, 600)
  );
  check("get_dossier drops a discussion that matches no conversation", !dossier.includes("CANARY-ORPHAN-7Q"));

  // --- a reply, whose subject is the other person's -----------------------------------------

  type Sent = Array<{ to: string[]; subject: string | null; status: string; date: string; from: string; why?: string }>;
  for (const [kind, { id, talks, subject, said, inOutbox }] of Object.entries(repliedTo)) {
    const [mcp, chat] = [await call("get_timeline", { contactId: id }, "mcp"), await call("get_timeline", { contactId: id }, "chat")];
    const lines = (JSON.parse(mcp) as { entries: Said }).entries.map((e) => e.summary);
    check(`${kind}: a reply reads like any other email sent`, lines.length === talks && lines.includes("Email sent") && lines.every((line) => ["Email sent", "Email received", "Talked about kilns"].includes(line ?? "")), JSON.stringify(lines));
    check("  Orbit's chat still reads its words", chat.includes(said), chat.slice(0, 500));
    const known = await call("get_contact", { contactId: id }, "mcp");
    check("  get_contact has no notes for it", (JSON.parse(known) as { interactions: Array<{ notes: string | null }> }).interactions.every((i) => i.notes === null) && !known.includes(markers[kind]), known.slice(0, 600));
    const [held, own] = [JSON.parse(await call("list_sent_emails", { contactId: id }, "mcp")) as Sent, JSON.parse(await call("list_sent_emails", { contactId: id }, "chat")) as Sent];
    check("  list_sent_emails has it without a subject, and says why", held.length === own.length && held.every((e) => e.subject === null && e.why === "from your email" && e.to.length && e.status && e.date && e.from), JSON.stringify(held));
    check("  Orbit's chat still reads the subject there, and nothing more", own.length > 0 === inOutbox && own.every((e) => e.subject === subject && !("why" in e)), JSON.stringify(own));
    const brief = (await (await getDb()).query.contactBriefs.findFirst({ where: eq(contactBriefs.contactId, id) }))!;
    const person = (await (await getDb()).query.contacts.findFirst({ where: eq(contacts.id, id) }))!;
    check("  a description written since doesn't have it, and is marked so", brief.mailFree === 1 && Boolean(person.aiSummary?.includes("kilns")) && ![person.aiSummary, brief.standing, brief.nextStep].join().includes(markers[kind]), JSON.stringify([person.aiSummary, brief.standing, brief.mailFree]));
  }
  const newMessage = (answer("list_sent_emails") as Sent).filter((e) => e.subject !== null);
  check("list_sent_emails gives the subject of a new message", newMessage.length === 1 && newMessage[0].subject === `${markers.ownSend} summary` && !("why" in newMessage[0]), JSON.stringify(newMessage));
  // One can be a reply without saying so.
  {
    const { id } = repliedTo.replySendInbox;
    const db = await getDb();
    await db.update(emailSends).set({ subject: markers.replySendInbox }).where(sql`${emailSends.contactIds} @> ${JSON.stringify([id])}::jsonb`);
    const mcp = await call("list_sent_emails", { contactId: id }, "mcp");
    check("list_sent_emails goes by what an email answers too", !mcp.includes(markers.replySendInbox) && mcp.includes('"subject":null'), mcp);
  }
  // A line an answer quotes from the dossier was stored, and the conversation can say something else since.
  {
    const { id } = repliedTo.replySendLogged;
    const db = await getDb();
    await db.update(interactions).set({ aiSummary: "Emailed: Lunch" }).where(and(eq(interactions.contactId, id), eq(interactions.source, "email_send")));
    const mcp = await call("get_dossier", { contactId: id }, "mcp");
    check("get_dossier goes by the line it quotes too", !mcp.includes(markers.replySendLogged), mcp.slice(0, 600));
    await db.update(interactions).set({ aiSummary: `Emailed: Re: ${markers.replySendLogged}` }).where(and(eq(interactions.contactId, id), eq(interactions.source, "email_send")));
  }

  const captures = answer("recent_captures") as Array<{ people: number }>;
  check("recent_captures still lists the capture", captures.length === 1, JSON.stringify(captures));

  // --- what else came out of the mailbox: `smoke-assistant-cards` has the finer points --------

  type Row = Record<string, unknown>;
  const list = async (name: string, args: unknown) => JSON.parse(await call(name, args, "mcp")) as Row[];

  const reminderList = await list("list_reminders", { view: "upcoming" });
  check("the reminder keeps its person and date", reminderList.some((r) => r.title === "A reminder from an email" && r.contactId === ids.contact && r.dueDate), JSON.stringify(reminderList));
  check("a reminder the person set is unchanged", reminderList.some((r) => r.title === "Bring the book back"), JSON.stringify(reminderList));

  for (const [tool, args, key, named] of [
    ["list_radar_cards", { limit: 10 }, "name", [...Object.values(people).map((p) => p.name), ...RADAR_PEOPLE]],
    ["list_radar_finds", {}, "title", ["Meetup downtown"]],
    ["list_my_recruiters", {}, "name", ["Rosalind Franklin"]],
    ["list_opportunities", { status: "all" }, "label", ["an internship", "an internship", "an internship"]],
    ["list_events", {}, "title", ["Founders mixer", "Rooftop talk", "Summit"]],
    ["events_with_contact", { contactId: ids.contact }, "title", ["Founders mixer"]],
  ] as const) {
    const answer = await list(tool, args);
    const why = tool === "list_opportunities" ? "from your email, or Orbit can't tell where it came from" : "from your email";
    check(`${tool} counts the one from an email`, JSON.stringify(answer.at(-1)) === JSON.stringify({ heldBack: 1, why }), JSON.stringify(answer));
    check(`${tool} still names the rest`, answer.slice(0, -1).map((r) => r[key]).sort().join() === [...named].sort().join(), JSON.stringify(answer));
  }

  // Orbit's own chat: the same rows, whole, and nothing counted.
  for (const [tool, args, kind] of [
    ["list_reminders", { view: "upcoming" }, "mailReminder"],
    ["what_needs_attention", { limit: 15 }, "mailReminder"],
    ["list_radar_cards", { limit: 10 }, "mailCard"],
    ["radar_briefing", {}, "mailCard"],
    ["radar_briefing", {}, "mailFind"],
    ["list_radar_finds", {}, "mailFind"],
    ["list_my_recruiters", {}, "mailRecruiter"],
    ["list_my_recruiters", {}, "mailRecruiterFirm"],
    ["list_opportunities", { status: "all" }, "mailOpportunity"],
    ["list_events", {}, "mailEvent"],
    ["list_events", {}, "mailPlace"],
    ["events_with_contact", { contactId: ids.contact }, "mailEvent"],
    ["get_event_roster", { eventId: ids.mailEvent }, "mailEvent"],
    ["who_to_talk_to", { eventId: ids.mailEvent }, "mailEvent"],
    ["get_timeline", { contactId: ids.contact, limit: 20 }, "mailEvent"],
  ] as const) {
    const chat = await call(tool, args, "chat");
    check(`Orbit's chat still reads ${kind} through ${tool}`, chat.includes(markers[kind]) && !chat.includes("heldBack"), chat.slice(0, 400));
  }

  // --- a project that may have been read out of mail, and the words of Radar's AI -------------

  const whyOf = async (surface: ToolSurface) => {
    const cards = JSON.parse(await call("list_radar_cards", { limit: 10 }, surface)) as Row[];
    return JSON.stringify(RADAR_PEOPLE.map((name) => cards.find((c) => c.name === name)).map((c) => [c?.why, c?.nextStep]));
  };
  const [onMcp, onChat] = [await whyOf("mcp"), await whyOf("chat")];
  check("list_radar_cards keeps those cards, in words that name no project",
    onMcp === JSON.stringify([["Matches something you’re working on", null], ["At Founders mixer — aligns with your current focus", null], ["Quiet for a while", null], ["Share what Bo told you", null]]), onMcp);
  check("  Orbit's chat still reads the names and the AI's words",
    onChat === JSON.stringify([[`Project match (${PROJECT.title}): ${PROJECT.topic}`, null], [`At Founders mixer — aligns with ${PROJECT.title}`, null], [RADAR_AI.why, RADAR_AI.step], [`Share what Bo told you: ${RADAR_AI.link}`, null]]), onChat);
  const [meetup] = await list("list_radar_finds", {});
  check("list_radar_finds keeps a find without its reason", meetup.title === "Meetup downtown" && meetup.why === null && "url" in meetup && "when" in meetup, JSON.stringify(meetup));
  check("  Orbit's chat still reads the reason", (await call("list_radar_finds", {}, "chat")).includes(RADAR_AI.find));
  const savedOn = async (surface: ToolSurface) => {
    const [own, person, listed, bell, dossier, found] = [
      await call("get_contact", { contactId: ids.contact }, surface), await call("get_contact", { contactId: ids.found }, surface),
      await call("list_reminders", { view: "upcoming" }, surface), await call("what_needs_attention", { limit: 15 }, surface),
      await call("get_dossier", { contactId: ids.found }, surface), await call("search_contacts", { query: "Found Person", limit: 5 }, surface),
    ].map((text) => JSON.parse(text));
    const about = (rows: Row[]) => rows.find((r) => r.title === "Apply: Found program");
    const described = [person.summary, found.find((r: Row) => r.id === ids.found)?.summary, dossier.contact.aiSummary, dossier.brief?.standing ?? null];
    return JSON.stringify([own.notes, person.notes, about(listed)?.description, about(bell.items)?.detail, ...described]);
  };
  const [savedOnMcp, savedOnChat] = [await savedOn("mcp"), await savedOn("chat")];
  check("a saved find's reason is cut from the notes and the reminder it was copied to, and a description that may repeat it is held",
    savedOnMcp === JSON.stringify(["Lent me a book.", null, "https://x.example/program", "https://x.example/program", null, null, null, null]), savedOnMcp);
  check("  Orbit's chat still reads it",
    savedOnChat === JSON.stringify([`Lent me a book.\n\n${RADAR_AI.person}`, RADAR_AI.person, `${RADAR_AI.program}\nhttps://x.example/program`, `${RADAR_AI.program}\nhttps://x.example/program`, ...Array(4).fill(RADAR_AI.person)]), savedOnChat);
  // The briefing gives its best three, so for this they come first.
  const db = await getDb();
  const ranked = (by: number) => db.update(recommendations).set({ score: sql`score + ${by}` }).where(and(eq(recommendations.userId, USER), eq(recommendations.kind, "opportunity"), eq(recommendations.bucket, "soon"), sql`score < 60 or score > 100`));
  await ranked(70);
  const [brief, briefInChat] = [await call("radar_briefing", {}, "mcp"), await call("radar_briefing", {}, "chat")];
  check("radar_briefing names no project and has none of the AI's words", RADAR_PEOPLE.slice(0, 3).every((name) => brief.includes(name)) && !/CANARY-(PROJECT|RADARAI)/.test(brief), brief.slice(0, 900));
  check("  Orbit's chat still reads them", [PROJECT.title, RADAR_AI.angle, RADAR_AI.find].every((words) => briefInChat.includes(words)), briefInChat.slice(0, 900));
  await ranked(-70);

  // --- Orbit's own chat answers as before ---------------------------------------------------

  const contactId = ids.contact;
  const chatTimeline = await call("get_timeline", { contactId, limit: 20 }, "chat");
  check("Orbit's chat still sees the summary", chatTimeline.includes(`${markers.gmail} summary`));
  for (const [name, args, text] of [
    ["get_timeline", { contactId, limit: 20 }, "summary"],
    ["get_contact", { contactId }, "summary"],
    ["query_interactions", { contactId, limit: 50 }, "summary"],
    ["get_dossier", { contactId }, "discussed"],
  ] as const) {
    const chat = await call(name, args, "chat");
    check(
      `Orbit's chat still reads mail and messages through ${name}`,
      MAIL_AND_MESSAGES.every((k) => chat.includes(`${markers[k]} ${text}`)),
      chat.slice(0, 300)
    );
  }

  // --- what Orbit read about a person out of their mail ------------------------------------

  for (const [tool, args, kinds] of PEOPLE_TOOLS)
    for (const kind of kinds) {
      const person = people[kind];
      const shared = await call(tool, args(person), "mcp");
      check(`${tool} still names the person behind ${kind}`, shared.includes(person.name), shared.slice(0, 300));
      check(`${tool} holds back their ${kind}`, !shared.includes(markers[kind]), shared.slice(0, 300));
      const own = await call(tool, args(person), "chat");
      check(`Orbit's chat still reads ${kind} through ${tool}`, own.includes(person.name) && own.includes(markers[kind]), own.slice(0, 300));
    }

  // --- job news about them -------------------------------------------------------------------

  type Item = { kind: string; title: string; detail: string | null; contactId: string | null };
  const news = async (contactId: string, surface: ToolSurface) =>
    (JSON.parse(await call("what_needs_attention", { limit: 15 }, surface)) as { items: Item[] }).items
      .filter((i) => i.kind === "suggestion" && i.contactId === contactId)
      .map((i) => `${i.title} | ${i.detail ?? ""}`)
      .sort();
  const [alan, katherine] = [people.signatureCompany.id, people.oldEmployer.id];
  for (const [what, contactId, want] of [
    ["openings at a held company name neither it nor the roles", alan, ["New roles at a company linked to Alan Turing | "]],
    ["nor once a job move has replaced it, and the move says only where to", katherine, ["Katherine joined Newco | A good moment to congratulate them.", "New roles at a company linked to Katherine Johnson | "]],
    ["openings at a shared company read as they are stored", ids.contact, ["1 new role at Acme, Inc. | Ada Lovelace works there — Openrole Intern"]],
  ] as const) {
    const got = await news(contactId, "mcp");
    check(`what_needs_attention: ${what}`, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
  }
  // A kind of suggestion nobody has decided on yet, beside one that is known to be safe.
  await db.insert(aiSuggestions).values([
    { userId: USER, suggestionType: "a_new_kind" as SuggestionType, title: "Ask about HELD-SUGGESTION", description: "HELD-SUGGESTION again", relatedContactIds: [ids.contact] },
    { userId: USER, suggestionType: "awaiting_reply", title: "Nudge Ada Lovelace", description: awaitingReplyDescription(5), relatedContactIds: [ids.contact] },
  ]);
  const [adaTold, adaOwn] = [await news(ids.contact, "mcp"), (await news(ids.contact, "chat")).join()];
  check("a suggestion of a kind nobody has decided on says only who it is about",
    adaTold.includes("A suggestion about Ada Lovelace | ") && !adaTold.join().includes("HELD-SUGGESTION"), JSON.stringify(adaTold));
  check("  one that is known to be safe reads as it is stored", adaTold.includes(`Nudge Ada Lovelace | ${awaitingReplyDescription(5)}`), JSON.stringify(adaTold));
  check("  and Orbit's chat reads both", adaOwn.includes("Ask about HELD-SUGGESTION | HELD-SUGGESTION again") && adaOwn.includes("Nudge Ada Lovelace"), adaOwn);
  const [alanNews, katherineNews] = [(await news(alan, "chat")).join(), (await news(katherine, "chat")).join()];
  check("Orbit's chat still reads the openings and the whole move",
    alanNews.includes(`1 new role at ${markers.signatureCompany} | Alan Turing works there — Heldrole Intern`) && katherineNews.includes(`Joined Newco as Lead (from ${markers.oldEmployer})`),
    `${alanNews} ${katherineNews}`);

  const historyTools = ["get_contact", "get_timeline", "get_dossier", "query_interactions"];
  for (const tool of historyTools) {
    const args = { contactId: katherine };
    const [mcp, chat] = [await call(tool, args, "mcp"), await call(tool, args, "chat")];
    check(`${tool} says where they went and not where from`, mcp.includes("Joined Newco as Lead") && !mcp.includes("(from"), mcp.slice(0, 500));
    check(`Orbit's chat still reads the whole move through ${tool}`, chat.includes(`Joined Newco as Lead (from ${markers.oldEmployer})`), chat.slice(0, 500));
  }

  // "Summarize" writes the move again in its own words and leaves the notes alone. The second
  // differs from the notes only past where a listing cuts a summary.
  const theMove = and(eq(interactions.contactId, katherine), eq(interactions.interactionType, "job_change"));
  const long = `Joined Newco as ${"Senior ".repeat(40)}Lead`;
  for (const [what, aiSummary, rawNotes] of [
    ["reworded", `Joined Newco as Lead from ${markers.oldEmployer}`, `Joined Newco as Lead (from ${markers.oldEmployer})`],
    ["reworded late", `${long} from ${markers.oldEmployer}`, `${long} (from ${markers.oldEmployer})`],
  ]) {
    await db.update(interactions).set({ aiSummary, rawNotes }).where(theMove);
    await briefOn(katherine);
    for (const tool of historyTools) {
      const [mcp, chat] = [await call(tool, { contactId: katherine }, "mcp"), await call(tool, { contactId: katherine }, "chat")];
      check(`${tool} says nothing of a move ${what}`, !mcp.includes("Joined Newco") && !mcp.includes(markers.oldEmployer), mcp.slice(0, 600));
      check(`  Orbit's chat still does`, chat.includes("Joined Newco"), chat.slice(0, 500));
    }
  }

  // --- what Orbit wrote about them -----------------------------------------------------------

  const DESCRIBED_BY: Array<[tool: string, args: (id: string) => unknown, parts: readonly string[]]> = [
    ["search_contacts", () => ({ query: "Described" }), ["summary"]],
    ["get_contact", (id) => ({ contactId: id }), ["summary"]],
    ["get_dossier", (id) => ({ contactId: id }), DESCRIPTION],
  ];
  for (const [tool, args, parts] of DESCRIBED_BY)
    for (const who of Object.keys(described) as (keyof typeof described)[]) {
      const [mcp, chat] = [await call(tool, args(described[who]), "mcp"), await call(tool, args(described[who]), "chat")];
      const shown = (text: string) => parts.filter((part) => text.includes(wrote(who, part))).join();
      check(`${tool} gives ${who === "mailed" ? "nothing" : "all"} of the ${who} description`, shown(mcp) === (who === "mailed" ? "" : parts.join()), mcp.slice(0, 600));
      check("  Orbit's chat still reads all of it", shown(chat) === parts.join(), chat.slice(0, 600));
    }
  const without = JSON.parse(await call("get_dossier", { contactId: described.mailed }, "mcp")) as Record<string, Row>;
  check(
    "a dossier held back reads like one with none on file",
    without.contact.fullName === "Described mailed" && without.contact.aiSummary === null && JSON.stringify(without.contact.keyFacts) === "[]" &&
      without.brief === null && JSON.stringify(without.goals) === JSON.stringify({ activeCount: 1, fits: [], judged: false }) && without.stale === (true as unknown),
    JSON.stringify(without)
  );
  const found = (await list("search_contacts", { query: "Described" })).find((r) => r.id === described.mailed);
  check("a search still finds them, with a blank summary", found?.summary === null, JSON.stringify(found));
  const alone = JSON.parse(await call("get_contact", { contactId: described.mailed }, "mcp")) as Row;
  check("get_contact still has them, with a blank summary", alone.name === "Described mailed" && alone.summary === null, JSON.stringify(alone));

  // A Refresh that finishes while an answer is being put together: the old words were read, and
  // by the time the mark is asked about it is the new one's. The writer runs after the read that
  // each tool makes of the person, patched on the class because `getDb` hands out a new object.
  const reads = Object.getPrototypeOf(db.query.contacts) as Record<"findFirst" | "findMany", (...args: unknown[]) => PromiseLike<unknown>>;
  for (const [tool, method, table, args] of [
    ["search_contacts", "findMany", contacts, { query: "Described mailed" }],
    ["get_contact", "findFirst", contacts, { contactId: described.mailed }],
    ["get_dossier", "findFirst", contactBriefs, { contactId: described.mailed }],
  ] as const) {
    await db.update(contacts).set({ aiSummary: wrote("mailed", "summary"), howMet: "At a fair" }).where(eq(contacts.id, described.mailed));
    await db.update(contactBriefs).set({ standing: wrote("mailed", "standing"), mailFree: null }).where(eq(contactBriefs.contactId, described.mailed));
    const read = reads[method];
    let refreshed = false;
    reads[method] = async function (this: { table: unknown }, ...given) {
      const found = await read.apply(this, given);
      if (this.table === table && !refreshed) {
        refreshed = true;
        await generateAndStoreContactBrief(USER, described.mailed, { force: true, meter: false });
      }
      return found;
    };
    const text = await call(tool, args, "mcp");
    reads[method] = read;
    check(`${tool} doesn't give the old words under a mark that came meanwhile`, refreshed && !/CANARY-MAILED-(SUMMARY|STANDING|NEXTSTEP|GOALWHY)/.test(text), `${refreshed} ${text.slice(0, 600)}`);
    const now = await call(tool, args, "mcp");
    check("  and gives the new ones", now.includes("At a fair") && !/CANARY-MAILED-(SUMMARY|STANDING)/.test(now), now.slice(0, 600));
  }

  // The browser panel can have the old words open while that happens, and save an edit of them.
  for (const who of ["mailed", "clean"] as const)
    await saveContactFromExtension(
      USER,
      { mode: "merge", contactId: described[who], page: {} as PageContext, fields: { fullName: `Described ${who}`, aiSummary: `${wrote(who, "summary")}, edited` } },
      () => {}
    );
  for (const [tool, args] of DESCRIBED_BY) {
    const gives = async (who: "mailed" | "clean", surface: ToolSurface) => (await call(tool, args(described[who]), surface)).includes(`${wrote(who, "summary")}, edited`);
    check(`${tool} doesn't give old words edited in the panel under the new mark`, !(await gives("mailed", "mcp")));
    check("  and gives an edit where there was never mail", await gives("clean", "mcp"));
    check("  Orbit's chat reads both", (await gives("mailed", "chat")) && (await gives("clean", "chat")));
  }

  // Neither a Drive import nor the panel writes a row beside the words it saves, so only mail holds them.
  const NOTE = "Coffee with Described Drive. She runs payments.";
  const saved = await saveNoteBatch(USER, {
    sourceText: NOTE, sourceHash: hashSourceNote(NOTE), anchorIso: "2026-09-01", anchorBasis: "note", entryPoint: "capture", commitments: [], mentions: [],
    participants: [{ notes: NOTE, parsed: { ...PARSED, name: "Described Drive", summary: "CANARY-DRIVE-7Q" }, createReminder: false, relationshipScore: 3, tagNames: [], fillOnly: true }],
    skipped: { relative: 0, unverifiable: 0, past: 0 },
  });
  const panel = await createContactForUser(USER, { fullName: "Described Panel", source: "linkedin" }, QUIETLY);
  await saveContactFromExtension(USER, { mode: "merge", contactId: panel.id, page: {} as PageContext, fields: { fullName: "Described Panel", aiSummary: "CANARY-PANEL-7Q" } }, () => {});
  for (const [what, id, words] of [["a Drive import", saved.contactIds[0], "CANARY-DRIVE-7Q"], ["the panel", panel.id, "CANARY-PANEL-7Q"]] as const) {
    // The description alone: the note it was read from may have the same words, and is shared.
    const by = async () => {
      const [found, one, dossier] = [await list("search_contacts", { query: "Described" }), await call("get_contact", { contactId: id }, "mcp"), await call("get_dossier", { contactId: id }, "mcp")];
      const given = [found.find((r) => r.id === id)?.summary, JSON.parse(one).summary, JSON.parse(dossier).contact.aiSummary];
      return DESCRIBED_BY.flatMap(([tool], i) => (given[i] === words ? [tool] : [])).join();
    };
    check(`a description from ${what} has no row beside it`, !(await db.query.contactBriefs.findFirst({ where: eq(contactBriefs.contactId, id) })));
    check("  and is given where there was never mail", (await by()) === DESCRIBED_BY.map(([tool]) => tool).join(), await by());
    await db.insert(interactions).values({ userId: USER, contactId: id, interactionType: "email", source: "gmail_activity", aiSummary: "x", interactionDate: new Date() });
    check("  and not where there was", (await by()) === "", await by());
  }

  const asked = async (query: string) => {
    startQueryCount();
    const answer = await call("search_contacts", { query }, "mcp");
    return { queries: stopQueryCount(), found: answer.includes(query) };
  };
  const [without1, with1] = [await asked(Object.values(people)[0].name), await asked("Described clean")];
  check("a search asks about a description only where there is one", without1.found && with1.found && with1.queries - without1.queries >= 10, JSON.stringify([without1, with1]));

  const answered = new Set(answers.filter((a) => !isEmpty(JSON.parse(a.text))).map((a) => a.tool));
  const empty = tools.map((t) => t.name).filter((name) => !answered.has(name));
  console.log(`\nNothing to return on this account, so not proven here: ${empty.join(", ") || "none"}`);

  await clear();
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll assistant-leak checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
