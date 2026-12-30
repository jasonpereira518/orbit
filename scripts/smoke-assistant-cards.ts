/**
 * Which Radar cards, opportunities, reminders, events and recruiters Claude and ChatGPT may see.
 *
 *  - A card is held when its lead line rests on mail, on a conversation that may not be quoted, on
 *    a held employer, or on a row that can't be found or belongs to someone else. Any other such
 *    line is left out instead, with the AI's words, unless it is mail's.
 *  - A line that names a project says so without the name while any project may hold mail, and a
 *    person's next step goes with their description. Neither holds a card.
 *  - The words of Radar's AI are given only on an account with no mail at all. That goes for a
 *    find's reason in the notes or the reminder it was saved to, and for why two people should meet.
 *  - An opportunity saved from a card is held with the card, however the card's words got there.
 *  - A limit is filled with rows that may be shown, and the number left out comes after it.
 *  - An event an email reported keeps its title and date, not where it is.
 *  - A recruiter's firm is given only when the person wrote it, and their specialties never.
 *  - Orbit's own chat gets every row.
 *
 * PGlite, no AI key. Run: npx tsx scripts/smoke-assistant-cards.ts
 */
import "./smoke/_env";

import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import {
  actionItems,
  aiSuggestions,
  contactBriefs,
  contactCareerMoves,
  contactChanges,
  contactExperiences,
  contactOpportunities,
  contacts,
  emailEvents,
  emailThreads,
  eventAliases,
  eventAttendees,
  events,
  gmailConnections,
  interactions,
  memoryChunks,
  noteBatches,
  radarOpportunities,
  recommendations,
  recruiters,
  reminders,
  userProjects,
  userRecruiterLinks,
  userSettings,
  type SuggestionType,
} from "../src/db/schema";
import { askMail, mailReminderSql, origin } from "../src/lib/assistants/account-mail";
import { heldOpportunityIds, mailAbout } from "../src/lib/assistants/mail-about";
import { placesFor, sharedCards, sharedReminders, splitRecruiters } from "../src/lib/assistants/share-data";
import { CARD_LINES } from "../src/lib/assistants/share-cards";
import { isMailReminder, textClassOf } from "../src/lib/assistants/share-rules";
import { deleteOpportunityForUser, insertOpportunities, legacyOpportunityDrafts, restoreOpportunityForUser } from "../src/lib/contact-opportunities";
import { deleteInteractionForUser, updateContactForUser } from "../src/lib/contact-writes";
import { deleteEmailIntelData, upsertThreadResult } from "../src/lib/email-intel/store";
import { applyRecruiterVerdict } from "../src/lib/gmail-scan-processor";
import { recordDiscoveryCandidates } from "../src/lib/events/discovery/record";
import type { DiscoveryCandidate } from "../src/lib/events/discovery/types";
import { deleteEventForUser, listEventsForUser } from "../src/lib/events/store";
import { JOB_SIGNAL_SUGGESTION_TYPE } from "../src/lib/jobs/matcher";
import { emptyNoteBatchResult } from "../src/lib/note-batches";
import { capturedQueries, startQueryCount, stopQueryCount } from "../src/lib/query-counter";
import { saveOpportunityForUser } from "../src/lib/radar/opportunity-actions";
import { trackRadarOpportunityForUser } from "../src/lib/radar/plays";
import { logRecruiterForUser, removeMyLinkForUser } from "../src/lib/recruiter-writes";
import type { RadarEvidence, RadarProofTable, RadarReason } from "../src/lib/radar/types";
import { ORBIT_TOOLS } from "../src/lib/tools/definitions";
import { isToolError, runTool, type ToolSurface } from "../src/lib/tools/registry";
import { ensureUserSettings } from "../src/lib/user-settings";
import { checker } from "./smoke/check";

const USER = "smoke-assistant-cards-user";
const OTHER = "smoke-assistant-cards-other";
/** An account that starts with no mail. The other two have some. */
const CLEAN = "smoke-assistant-cards-clean";
const DAY = 86_400_000;
const NOBODY = "00000000-0000-4000-8000-000000000000";
const t = checker();
const soon = () => new Date(Date.now() + 5 * DAY);
/** For rules about one card's lines, on an account that has mail. */
const noMail = async () => false;
const someMail = async () => true;

async function clear() {
  const db = await getDb();
  const mine = [USER, OTHER, CLEAN];
  await db.delete(reminders).where(inArray(reminders.userId, mine));
  await db.delete(userRecruiterLinks).where(inArray(userRecruiterLinks.userId, mine));
  await db.delete(recruiters).where(inArray(recruiters.createdByUserId, mine));
  await db.delete(radarOpportunities).where(inArray(radarOpportunities.userId, mine));
  await db.delete(aiSuggestions).where(inArray(aiSuggestions.userId, mine));
  await db.delete(noteBatches).where(inArray(noteBatches.userId, mine));
  await db.delete(eventAliases).where(inArray(eventAliases.userId, mine));
  await db.delete(events).where(inArray(events.userId, mine));
  await db.delete(contacts).where(inArray(contacts.userId, mine));
  await db.delete(userProjects).where(inArray(userProjects.userId, mine));
  await db.delete(emailThreads).where(inArray(emailThreads.userId, mine));
  await db.delete(gmailConnections).where(inArray(gmailConnections.userId, mine));
}

type Line = [code: string, label: string, points?: number];
const proof = (table: RadarProofTable, id: string, quote?: string) =>
  quote === undefined ? { type: "record" as const, table, id } : { type: "quote" as const, table, id, quote };
const line = (code: string, table: RadarProofTable, id: string, quote?: string): RadarEvidence => ({ code, label: "A label", at: null, proof: proof(table, id, quote) });

let ada = ""; // works at Acme, as she says
let sam = ""; // works at Heldco, read out of a signature
const card = (contactId: string, lines: Line[], evidence: RadarEvidence[] = []) => ({
  id: randomUUID(),
  contactId,
  reasons: lines.map(([code, label, points = 10]): RadarReason => ({ code, label, points })),
  evidence,
});
type Card = ReturnType<typeof card>;
/** What the AI wrote about a card. */
const AI = {
  aiNote: { why: "AI why", nextStep: "AI step", opener: "AI opener", talkingPoints: ["AI point"], inputsHash: "x", generatedAt: "2026-01-01" },
  aiAngle: "AI angle",
};

/** The first reason of each card as an assistant would read it, or "held". */
async function shownAs(cards: Card[]): Promise<string[]> {
  const { shown, heldBack } = await sharedCards(USER, cards);
  if (shown.length + heldBack !== cards.length) throw new Error("a card is neither shown nor counted");
  const lines = new Map(shown.map((c) => [c.id, c.reasons[0].label]));
  return cards.map((c) => lines.get(c.id) ?? "held");
}

async function conversation(userId: string, contactId: string, values: Partial<typeof interactions.$inferInsert>) {
  const db = await getDb();
  const [row] = await db
    .insert(interactions)
    .values({ userId, contactId, interactionType: "note", interactionDate: new Date(), aiSummary: "a summary", ...values })
    .returning();
  return row.id;
}

/** An email sent from Orbit, all but its line. */
const SENT = { interactionType: "email", source: "email_send", direction: "out" as const, rawNotes: "what it said" };

/** One of each row a card can rest on, for one account. */
async function plantRows(userId: string, contactId: string) {
  const db = await getDb();
  const talk = {
    note: await conversation(userId, contactId, { source: "capture", rawNotes: "my note" }),
    calendar: await conversation(userId, contactId, { interactionType: "meeting", source: "google_calendar", rawNotes: "an agenda someone else wrote" }),
    bareCalendar: await conversation(userId, contactId, { interactionType: "meeting", source: "google_calendar" }),
    api: await conversation(userId, contactId, { interactionType: "meeting", source: "api:x" }),
    message: await conversation(userId, contactId, { interactionType: "linkedin_message", source: "linkedin_messages" }),
    mail: await conversation(userId, contactId, { interactionType: "email", source: "gmail_activity" }),
    sent: await conversation(userId, contactId, { ...SENT, aiSummary: "Emailed: Lunch" }),
    reply: await conversation(userId, contactId, { ...SENT, aiSummary: "Emailed: Re: Heldword" }),
  };
  const item = async (interactionId: string) =>
    (await db.insert(actionItems).values({ userId, contactId, interactionId, text: "Send it", itemHash: randomUUID() }).returning())[0].id;
  const passage = async (sourceKind: "interaction" | "note_batch" | "brief" | "email_event", sourceId: string) =>
    (await db.insert(memoryChunks).values({ userId, sourceKind, sourceId, contactId, content: "words", contentHash: randomUUID() }).returning())[0].id;
  const event = async (discoveredVia: "gcal" | "gmail" | null) => {
    const [row] = await db.insert(events).values({ userId, title: "Mixer", startsAt: soon(), discoveredVia, rsvpStatus: "going" }).returning();
    const [guest] = await db.insert(eventAttendees).values({ userId, eventId: row.id, fullName: "Ada", contactId, identityKey: "ada" }).returning();
    return { id: row.id, guest: guest.id };
  };
  const opening = async (company: string, suggestionType: SuggestionType = JOB_SIGNAL_SUGGESTION_TYPE) =>
    (await db.insert(aiSuggestions).values({ userId, suggestionType, title: `2 new roles at ${company}`, description: "Works there — Intern", relatedContactIds: [contactId] }).returning())[0].id;
  const move = async (over: Partial<typeof contactCareerMoves.$inferInsert>) =>
    (
      await db
        .insert(contactCareerMoves)
        .values({ userId, contactId, kind: "joined", toOrg: "Newco", toTitle: "Lead", fromOrg: "Oldco", source: "web", dedupeKey: randomUUID(), ...over })
        .returning()
    )[0].id;
  const [job] = await db
    .insert(contactExperiences)
    .values({ userId, contactId, kind: "role", organization: "Acme", organizationNormalized: "acme", source: "extension" })
    .returning();
  return {
    talk,
    items: { note: await item(talk.note), message: await item(talk.message), sent: await item(talk.sent), reply: await item(talk.reply) },
    passages: {
      note: await passage("interaction", talk.note),
      agenda: await passage("interaction", talk.calendar),
      calendarLine: await passage("interaction", talk.bareCalendar),
      message: await passage("interaction", talk.message),
      batch: await passage("note_batch", randomUUID()),
      brief: await passage("brief", randomUUID()),
      mail: await passage("email_event", randomUUID()),
      orphan: await passage("interaction", randomUUID()),
    },
    events: { own: await event(null), calendar: await event("gcal"), mail: await event("gmail") },
    openings: { acme: await opening("Acme, Inc."), heldco: await opening("Heldco"), other: await opening("Acme", "awaiting_reply") },
    moves: { joined: await move({}), left: await move({ kind: "left", toOrg: null, toTitle: null }), nowhere: await move({ toOrg: null }) },
    job: job.id,
  };
}

async function cardLines() {
  console.log("\nWhat holds a card");
  const mine = await plantRows(USER, ada);
  const db = await getDb();
  const [stranger] = await db.insert(contacts).values({ userId: OTHER, fullName: "Bea", company: "Acme" }).returning();
  const theirs = await plantRows(OTHER, stranger.id);

  const cases: Array<[what: string, card: Card, shown: string]> = [];
  const add = (what: string, shown: string | true, lines: Line[], evidence: RadarEvidence[] = [], contactId = ada) =>
    cases.push([what, card(contactId, lines, evidence), shown === true ? lines[0][1] : shown]);

  // [the code, what it says, and the rows it can name: which clear it, which hold it]
  const rested: Array<[code: string, table: RadarProofTable, clears: string[], holds: string[]]> = [
    ["action_item_open", "action_items", [mine.items.note, mine.items.sent], [mine.items.message, mine.items.reply, theirs.items.note]],
    ["event_upcoming", "events", [mine.events.own.id, mine.events.calendar.id], [mine.events.mail.id, theirs.events.own.id]],
    ["post_event", "events", [mine.events.own.id], [mine.events.mail.id]],
    ["event_leverage", "event_attendees", [mine.events.own.guest], [mine.events.mail.guest, theirs.events.own.guest]],
    [
      "semantic_match",
      "memory_chunks",
      [mine.passages.note, mine.passages.batch, mine.passages.calendarLine],
      [mine.passages.agenda, mine.passages.message, mine.passages.brief, mine.passages.mail, mine.passages.orphan, theirs.passages.note, theirs.passages.batch],
    ],
    ["job_posting", "ai_suggestions", [mine.openings.acme], [mine.openings.heldco, mine.openings.other, theirs.openings.acme]],
    ["warm_path", "contact_career_moves", [mine.moves.joined], [mine.moves.nowhere, theirs.moves.joined]],
    ["warm_path", "contact_experiences", [mine.job], [theirs.job]],
  ];
  for (const [code, table, clears, holds] of rested) {
    // As the scorer writes them: a career move or a job is pointed at, never quoted.
    const words = table.startsWith("contact_") ? undefined : "words";
    clears.forEach((id, i) => add(`${code} on a row that may be shared (${i + 1})`, true, [[code, code === "semantic_match" ? "Strong match with your focus" : `a line for ${code}`]], [line(code, table, id, words)]));
    [...holds, NOBODY, "not an id"].forEach((id, i) => add(`${code} on one that may not (${i + 1})`, "held", [[code, `a line for ${code}`]], [line(code, table, id, words)]));
    add(`${code} that names no row`, "held", [[code, `a line for ${code}`]]);
    add(`${code} that rests on another table`, "held", [[code, `a line for ${code}`]], [line(code, "target_companies", ada)]);
    // A proof names its line's code, not the line, so nothing says which of the two this one backs.
    add(`two ${code} lines and one row`, "held", [[code, "one"], [code, "two"]], [line(code, table, clears[0], words)]);
  }

  // The day is the card's own; only the evidence repeats the conversation.
  for (const [id, shown] of [[mine.talk.note, true], [mine.talk.calendar, true], [mine.talk.api, "held"], [mine.talk.mail, "held"], [mine.talk.sent, true], [mine.talk.reply, "held"], [theirs.talk.note, "held"]] as const)
    add("a meeting ahead", shown, [["upcoming_meeting", "You’re meeting Friday"]], [line("upcoming_meeting", "interactions", id)]);
  // Orbit once logged a conversation for each guest of an event, in the event's own words.
  const logged = (externalId: string | null) => conversation(USER, ada, { interactionType: "meeting", source: "event", externalId });
  for (const [externalId, shown] of [[`evt:${mine.events.own.id}:${ada}`, true], [`evt:${mine.events.mail.id}:${ada}`, "held"], [`evt:${NOBODY}:${ada}`, "held"], [null, "held"]] as const)
    add(`a conversation logged from an event (${shown})`, shown, [["upcoming_meeting", "You’re meeting Friday"]], [line("upcoming_meeting", "interactions", await logged(externalId))]);
  add("a meeting ahead, on another card", true, [["dormant", "Quiet"], ["also:upcoming_meeting", "You’re meeting Friday", 0]]);

  const both = (a: string, b: string) => [line("connect_introduce", "memory_chunks", a, "words"), line("connect_introduce", "memory_chunks", b, "words")];
  const introduce: Line[] = [["connect_introduce", "Introduce to Bo"]];
  add("two people, both from notes", true, introduce, both(mine.passages.note, mine.passages.batch));
  add("two people, the other from a message", "held", introduce, both(mine.passages.note, mine.passages.message));
  add("two people, one note missing", "held", introduce, [both(mine.passages.note, "")[0]]);

  add("a way in that quotes the move", "held", [["warm_path", "Recently joined Newco"]], [line("warm_path", "contact_career_moves", mine.moves.joined, "from Oldco")]);
  add("a match read off the LinkedIn deep read", true, [["semantic_match", "Strong match with your focus"]], [line("semantic_match", "relationship_digests", ada, "words")]);
  add("a match that quotes nothing", true, [["semantic_match", "Strong match with your focus"]], [line("semantic_match", "contacts", ada)]);
  add("a match that quotes the person's record", "held", [["semantic_match", "Strong match with your focus"]], [line("semantic_match", "contacts", ada, "words")]);

  const target: Line = ["target_company", "Works at Acme, on your target list", 5];
  add("their company, as they may be shown", true, [["dormant", "Quiet"], target]);
  add("no company named", true, [["dormant", "Quiet"], ["target_company", "At a company on your target list", 5]], [], sam);
  const guest = line("event_leverage", "event_attendees", mine.events.own.guest);
  add("the company in an event line", true, [["event_leverage", "At Mixer — works at target org Acme"]], [guest]);
  // The scorer cuts the line at 200 characters, which can cut the name.
  const cut = (named: string, length: number) => " — works at target org ".padStart(length - named.length, "x") + named;
  add("a company cut short with its line", true, [["event_leverage", cut("Ac", 200)]], [guest]);
  add("a name that only starts the same", "held", [["event_leverage", cut("Ac", 60)]], [guest]);
  add("a held company cut short", "held", [["event_leverage", cut("Hel", 200)]], [guest], sam);
  add("a held company in an event line", "held", [["event_leverage", "At Mixer — works at target org Heldco"]], [guest], sam);

  add("a job move, its old half left out", "Joined Newco as Lead", [["job_change", "Joined Newco as Lead (from Oldco)"]], [line("job_change", "contact_career_moves", mine.moves.joined)]);
  add("a job move, reworded since", "Joined Newco as Lead", [["job_change", "Left Oldco for Newco"]], [line("job_change", "contact_career_moves", mine.moves.joined)]);
  add("someone who left", "Left their last job", [["job_change_left", "Left Oldco"]], [line("job_change_left", "contact_career_moves", mine.moves.left)]);
  for (const id of [NOBODY, theirs.moves.joined]) add("a job move whose row is gone", "held", [["job_change", "Joined Newco"]], [line("job_change", "contact_career_moves", id)]);

  // Only a day or a count, even when the record behind it is mail.
  add("a date on a mail row", true, [["met_recently", "You met 3 days ago"]], [line("met_recently", "interactions", mine.talk.mail)]);
  add("the same line, quoting the row", "held", [["met_recently", "You met 3 days ago"]], [line("met_recently", "interactions", mine.talk.mail, "words")]);
  add("what they owe, from Orbit's digest", true, [["open_thread", "You owe them: a reply"]], [line("open_thread", "relationship_digests", ada, "a reply")]);
  add("a post of theirs", true, [["social_post", "Posted on LinkedIn: “hi”"]], [line("social_post", "contact_signals", NOBODY, "hi")]);
  add("an email", "held", [["email_job", "Heldco is hiring"]]);
  add("an email behind the evidence alone", "held", [["dormant", "Quiet"]], [{ label: "x", at: null, code: "dormant", ref: { emailEventId: NOBODY, onThread: true } }]);

  // Nobody has decided on these.
  for (const code of ["a_new_code", "constructor", ""]) add(`the code "${code}"`, "held", [[code, "words"], ["dormant", "Quiet", 5]]);
  add("evidence with an unknown code", "held", [["dormant", "Quiet"]], [line("a_new_code", "interactions", mine.talk.note)]);
  add("evidence with no code", "held", [["dormant", "Quiet"]], [{ label: "x", at: null }]);

  const got = await shownAs(cases.map(([, c]) => c));
  cases.forEach(([what, , want], i) => t.check(what, got[i] === want, got[i]));
  t.check("no cards, no answer", (await sharedCards(USER, [])).shown.length === 0);

  console.log("\nThe lines beside the lead, and the AI's words");
  const quiet: Line = ["dormant", "Quiet"];
  const joined = line("job_change", "contact_career_moves", mine.moves.joined);
  const also = (code: string, label = "a line"): Line => [`also:${code}`, label, 0];
  // [what, the card, the lines left on it or "held", whether the AI's words stay]
  const extras: Array<[what: string, card: Card, left: string[] | "held", ai: boolean]> = [
    ...[...Object.keys(CARD_LINES).filter((c) => !["fixed", "shared", "meeting", "mail", "project", "description"].includes(CARD_LINES[c])), "a_new_code", "constructor", ""].flatMap(
      (code): typeof extras => [
        [`also:${code}, which can't be checked, is left out`, card(ada, [quiet, also(code)]), ["Quiet"], false],
        [`and so is ${code} below the lead`, card(ada, [quiet, [code, "a line", 5]]), ["Quiet"], false],
      ]
    ),
    ...Object.keys(CARD_LINES).filter((c) => CARD_LINES[c] === "mail").flatMap((code): typeof extras => [
      [`also:${code} holds the card`, card(ada, [quiet, also(code)]), "held", false],
      [`and so does ${code} below the lead`, card(ada, [quiet, [code, "a line", 5]]), "held", false],
    ]),
    // Only the person's own data, on a card that keeps two proofs.
    [
      "an open thread, a to-do and an opportunity due",
      card(ada, [["open_thread", "You owe them: a reply", 30], ["action_item_open", "Open item: send it", 20], ["opportunity_due", "Referral is due Friday", 10]], [
        line("open_thread", "relationship_digests", ada, "a reply"), line("action_item_open", "action_items", mine.items.note),
      ]),
      ["You owe them: a reply", "Open item: send it"], false,
    ],
    ["a proof that fails still holds the card", card(ada, [quiet, ["action_item_open", "Open item: send it", 5]], [line("action_item_open", "action_items", mine.items.message)]), "held", false],
    ["two lines that share one proof are both left out", card(ada, [quiet, ["action_item_open", "one", 6], ["action_item_open", "two", 5]], [line("action_item_open", "action_items", mine.items.note)]), ["Quiet"], false],
    // As the scorer can leave it: the lead is the third of its kind, and only the first two proofs are kept.
    [
      "a lead whose own proof was cut",
      card(ada, [["warm_path", "Recently joined Heldco", 40], ["warm_path", "Previously at Acme", 30], ["warm_path", "Previously at Acme too", 30]], [
        line("warm_path", "contact_experiences", mine.job), line("warm_path", "contact_experiences", mine.job),
      ]),
      "held", false,
    ],
    ["a held company above the lead is left out", card(sam, [["target_company", "Works at Heldco, on your target list", 20], quiet]), ["Quiet"], false],
    ["one read out of a signature, below it", card(sam, [quiet, ["target_company", "Works at Heldco, on your target list", 5]]), ["Quiet"], false],
    ["one they have since left", card(ada, [quiet, ["target_company", "Works at Oldco, on your target list", 5]]), ["Quiet"], false],
    ["one for a person who is gone", card(NOBODY, [quiet, target]), ["Quiet"], false],
    ["a card with no lead needs every line", card(sam, [["goal_match", "Fits a goal", 9], ["target_company", "Works at Heldco, on your target list", 5]]), "held", false],
    ["even one with no points", card(ada, [["goal_match", "Fits a goal", 9], ["a_new_code", "words", 0]]), "held", false],
    ["  though not its also: line", card(ada, [["goal_match", "Fits a goal", 9], also("a_new_code")]), ["Fits a goal"], false],
    ["  and stays when they all clear", card(ada, [["goal_match", "Fits a goal", 9], target]), ["Fits a goal", "Works at Acme, on your target list"], true],
    ["also:open_thread stays", card(ada, [quiet, also("open_thread")]), ["Quiet", "a line"], true],
    ["also:upcoming_meeting stays", card(ada, [quiet, also("upcoming_meeting")]), ["Quiet", "a line"], true],
    ["their company stays", card(ada, [quiet, also("target_company", "Works at Acme, on your target list")]), ["Quiet", "Works at Acme, on your target list"], true],
    ["a company that is held is left out", card(sam, [quiet, also("target_company", "Works at Heldco, on your target list")]), ["Quiet"], false],
    ["the lead still holds it", card(ada, [["a_new_code", "words"], also("open_thread")]), "held", false],
    ["and evidence that can't be checked", card(ada, [quiet, also("open_thread")], [line("a_new_code", "interactions", mine.talk.note)]), "held", false],
    ["a job move said again", card(ada, [["job_change", "Joined Newco as Lead (from Oldco)"]], [joined]), ["Joined Newco as Lead"], false],
    ["a job move said again further down", card(ada, [quiet, ["job_change", "Joined Newco as Lead (from Oldco)"]], [joined]), ["Quiet", "Joined Newco as Lead"], false],
    ["a job move with nothing to leave out", card(ada, [["job_change", "Joined Newco as Lead"]], [joined]), ["Joined Newco as Lead"], true],
    ["a card with nothing left out", card(ada, [quiet]), ["Quiet"], true],
  ];
  const judged = await sharedCards(USER, extras.map(([, c]) => ({ ...c, ...AI })), noMail);
  const byId = new Map(judged.shown.map((c) => [c.id, c]));
  for (const [what, { id }, left, ai] of extras) {
    const shown = byId.get(id);
    const words = JSON.stringify(shown ?? "").match(/AI \w+/g) ?? [];
    const right = left === "held" ? !shown : JSON.stringify(shown?.reasons.map((r) => r.label)) === JSON.stringify(left);
    t.check(what, right && words.length === (ai ? 5 : 0), JSON.stringify(shown ?? "held"));
  }
  const heldExtras = extras.filter(([, , left]) => left === "held").length;
  t.check("only the held ones are counted", judged.heldBack === heldExtras, `${judged.heldBack} of ${heldExtras}`);
  const withMail = await sharedCards(USER, extras.map(([, c]) => ({ ...c, ...AI })));
  const reasonsOf = (cards: typeof judged) => JSON.stringify(cards.shown.map((c) => c.reasons));
  t.check("with mail on the account the same cards are shown, and none has the AI's words",
    withMail.heldBack === heldExtras && reasonsOf(withMail) === reasonsOf(judged) && !/AI \w+/.test(JSON.stringify(withMail)), JSON.stringify(withMail).slice(0, 300));
}

/** What a line that names a project says, by whether any project may hold mail. */
async function projectLines() {
  console.log("\nLines that name a project");
  const db = await getDb();
  await ensureUserSettings(USER);
  await db.update(userSettings).set({ radarSteering: { topics: ["Wind"] } }).where(eq(userSettings.userId, USER));
  const project = async (title: string, topics: string[], mailInInput: number | null, userId = USER) =>
    (await db.insert(userProjects).values({ userId, title, topics, mailInInput, detectedFrom: "notes" }).returning())[0].id;
  await project("Kite shop", ["Tailfin", "sails"], 0);
  await project("Boat", [], 0);
  const [event] = await db.insert(events).values({ userId: USER, title: "Mixer", startsAt: soon() }).returning();
  const [guest] = await db.insert(eventAttendees).values({ userId: USER, eventId: event.id, fullName: "Ada", contactId: ada, identityKey: "ada-2" }).returning();

  const NAMELESS = "Matches something you’re working on";
  const AT = "At Mixer — aligns with your current focus";
  const long = "Kite shop ".repeat(18);
  // [the line, whether it may be said as it is while no project is held, what is said otherwise]
  const lines: Array<[code: string, label: string, asIs: boolean, else_: string]> = [
    ["project_match", "Matches your active project: Kite shop", true, NAMELESS],
    ["semantic_match", "Project match (Kite shop)", true, NAMELESS],
    ["semantic_match", "Project match (Kite shop): Kite shop", true, NAMELESS],
    ["semantic_match", "Project match (Kite shop): Boat, Tailfin, kite", true, NAMELESS],
    ["semantic_match", "Project match (Kite shop): Wind, shop, sails", true, NAMELESS],
    ["event_leverage", "At Mixer — aligns with Kite shop", true, AT],
    // What a project was called, or was about, before it was written again without mail.
    ["project_match", "Matches your active project: Heldword", false, NAMELESS],
    ["semantic_match", "Project match (Heldword): Tailfin", false, NAMELESS],
    ["semantic_match", "Project match (Kite shop): Tailfin, Heldword", false, NAMELESS],
    ["event_leverage", "At Mixer — aligns with Heldword", false, AT],
    ["event_leverage", "At Mixer — aligns with Heldword — aligns with Kite shop", false, AT],
    // Cut by the scorer, and words it has never written.
    ["semantic_match", `Project match (${long}): Tailfin`.slice(0, 200), false, NAMELESS],
    ["semantic_match", "About Kite shop", false, NAMELESS],
    ["project_match", "About Kite shop", false, NAMELESS],
    // These name none.
    ["semantic_match", "Strong match with your focus: Wind", true, "Strong match with your focus: Wind"],
    ["event_leverage", AT, true, AT],
    ["event_leverage", "At Mixer — works at target org Acme", true, "At Mixer — works at target org Acme"],
  ];
  const rests: Record<string, RadarEvidence[]> = {
    project_match: [], semantic_match: [line("semantic_match", "contacts", ada)], event_leverage: [line("event_leverage", "event_attendees", guest.id)],
  };
  const quiet: Line = ["dormant", "Quiet"];
  /** Each line leading its card, or below the lead where it never leads, and again as its `also:` line. */
  const cards = lines.flatMap(([code, label]) => [
    card(ada, code === "project_match" ? [quiet, [code, label, 5]] : [[code, label], quiet], rests[code]),
    card(ada, [quiet, [`also:${code}`, label, 0]], rests[code].map((e) => ({ ...e, code: `also:${code}` }))),
  ]);
  const judge = async (what: string, held: boolean, hasMail = noMail) => {
    const { shown, heldBack } = await sharedCards(USER, cards.map((c) => ({ ...c, ...AI })), hasMail);
    t.check(`${what}: every card is shown, and none counted`, shown.length === cards.length && heldBack === 0, `${shown.length} of ${cards.length}, ${heldBack}`);
    lines.forEach(([code, label, asIs, otherwise], i) => {
      const want = asIs && !held ? label : otherwise;
      const said = shown.filter((c) => [cards[2 * i].id, cards[2 * i + 1].id].includes(c.id));
      const words = said.map((c) => c.reasons.find((r) => r.code.replace("also:", "") === code)?.label);
      const ai = said.map((c) => c.aiNote !== null && c.aiAngle !== null);
      t.check(`  ${code} "${label.slice(0, 60)}" ${want === label ? "stays" : "loses the name, and the AI's words"}`,
        words.join("|") === [want, want].join("|") && ai.every((kept) => kept === (want === label && hasMail === noMail)), JSON.stringify([words, ai]));
    });
  };
  await judge("with every project marked 0", false);
  await judge("  and mail on the account", false, someMail);
  for (const [mark, hasMail, held] of [[1, noMail, true], [1, someMail, true], [null, someMail, true], [null, noMail, false]] as const) {
    const id = await project("Something else", ["Tools"], mark);
    await judge(`with one marked ${mark}, and ${hasMail === noMail ? "no" : "some"} mail on the account`, held, hasMail);
    const [own] = (await sharedCards(USER, [card(ada, [["semantic_match", "Project match (Something else): Tools"]], rests.semantic_match)], hasMail)).shown;
    t.check(`  its own name is ${held ? "left out" : "said"}`, own.reasons[0].label === (held ? NAMELESS : "Project match (Something else): Tools"), own.reasons[0].label);
    await db.delete(userProjects).where(eq(userProjects.id, id));
  }
  await project("Heldword", ["Heldword"], 0, OTHER);
  await judge("with another account's", false);
  const { shown } = await sharedCards(USER, cards.map((c) => ({ ...c, ...AI })));
  t.check("on an account with mail none has the AI's words, whoever it names", !/AI \w+/.test(JSON.stringify(shown)));

  console.log("\nThe next step in someone's description");
  const [cleo] = await db.insert(contacts).values({ userId: USER, fullName: "Cleo" }).returning();
  const [marked, other] = await db.insert(contacts).values([{ userId: USER, fullName: "Mara" }, { userId: USER, fullName: "Omar" }]).returning();
  await db.insert(contactBriefs).values([{ contactId: cleo.id, userId: USER, standing: "Warm.", nextStep: "Call" }, { contactId: marked.id, userId: USER, standing: "Warm.", nextStep: "Call", mailFree: 1 }, { contactId: other.id, userId: USER, standing: "Warm.", nextStep: "Write", mailFree: 1 }, { contactId: ada, userId: USER, standing: "Warm.", nextStep: "Call" }]);
  await conversation(USER, marked.id, { interactionType: "email", source: "gmail_activity" });
  const step: Line = ["also:brief_next_step", "Next step: Call", 0];
  for (const [what, id, kept] of [
    ["someone with no mail", cleo.id, true], ["one with mail, described without it", marked.id, true], ["one with mail", ada, false], ["one who is gone", NOBODY, false], ["someone described again since", other.id, false],
  ] as const) {
    const said = await sharedCards(USER, [{ ...card(id, [quiet, step]), ...AI }], noMail);
    t.check(`${what}: it ${kept ? "stays" : "is left out, with the AI's words"}, and the card is shown`,
      said.heldBack === 0 && said.shown[0].reasons.map((r) => r.label).join() === (kept ? "Quiet,Next step: Call" : "Quiet") && (said.shown[0].aiNote !== null) === kept, JSON.stringify(said));
  }
  await db.delete(userProjects).where(eq(userProjects.userId, USER));
}

/** Why two people should meet is the AI's, and follows the colon. */
async function connectLines() {
  console.log("\nLines about two people");
  const db = await getDb();
  const [a, b] = (await db.insert(memoryChunks).values([1, 2].map(() => ({ userId: USER, contactId: ada, sourceKind: "note_batch" as const, sourceId: randomUUID(), content: "words", contentHash: randomUUID() }))).returning()).map((c) => c.id);
  const quiet: Line = ["dormant", "Quiet", 20];
  let asked = 0;
  const counted = (mail: boolean) => async () => ((asked += 1), mail);
  for (const [code, said, why] of [
    ["connect_introduce", "Introduce to Bo", ": AI link"],
    ["connect_ask", "Ask, with Bo in mind", ": AI link: with a colon"],
    ["connect_share", "Share what Bo told you", ": AI link"],
    ["connect_share", "Share what Bo told you", ""],
    ["connect_introduce", "Introduce to Bo", `: ${"AI link ".repeat(40)}`.slice(0, 185)],
  ] as const) {
    const label = `${said}${why}`;
    const proofs = (as: string) => [line(as, "memory_chunks", a, "words"), line(as, "memory_chunks", b, "words")];
    const cards = [card(ada, [[code, label]], proofs(code)), card(ada, [quiet, [code, label, 5]], proofs(code)), card(ada, [quiet, [`also:${code}`, label, 0]], proofs(`also:${code}`))];
    for (const mail of [true, false]) {
      asked = 0;
      const { shown, heldBack } = await sharedCards(USER, cards, counted(mail));
      const words = shown.map((c) => c.reasons.find((r) => r.code.replace("also:", "") === code)?.label);
      const want = mail ? said : label;
      t.check(`${code} "${label.slice(0, 40)}", with ${mail ? "some" : "no"} mail: ${mail && why ? "only what comes before the colon" : "as it is"}, and no card is held`,
        heldBack === 0 && words.join("|") === [want, want, want].join("|") && asked <= 1, JSON.stringify([words, heldBack, asked]));
    }
    const { shown } = await sharedCards(USER, cards.map((c) => ({ ...c, ...AI })), noMail);
    const [below] = (await sharedCards(USER, [cards[2]], noMail)).shown;
    t.check("  and where it is only below another card's line", below.reasons[1].label === label, below.reasons[1].label);
    t.check("  with no mail the AI's words on the card stay too", shown.length === 3 && shown.every((c) => c.aiNote && c.aiAngle));
  }
}

async function savedOpportunities() {
  console.log("\nOpportunities");
  const db = await getDb();
  await db.delete(contactOpportunities).where(eq(contactOpportunities.userId, USER));
  const [mailEvent] = await db.insert(events).values({ userId: USER, title: "Secret dinner", startsAt: soon(), discoveredVia: "gmail" }).returning();
  const [move] = await db.select().from(contactCareerMoves).where(and(eq(contactCareerMoves.userId, USER), eq(contactCareerMoves.kind, "joined"))).limit(1);

  /** Saves a card through Radar's own writer and returns the opportunity. */
  const save = async (lines: Line[], evidence: RadarEvidence[] = [], ai: Partial<typeof AI> = {}, about = ada) => {
    const [rec] = await db
      .insert(recommendations)
      .values({ ...card(about, lines, evidence), ...ai, userId: USER, kind: "opportunity", score: 1, bucket: "soon", inputsHash: "x", expiresAt: soon() })
      .returning();
    const saved = await trackRadarOpportunityForUser(USER, { source: "recommendation", id: rec.id });
    if (!saved.ok) throw new Error(saved.message);
    const [row] = await db.select().from(contactOpportunities).where(eq(contactOpportunities.userId, USER)).orderBy(sql`created_at desc`).limit(1);
    return { row, recId: rec.id };
  };
  const held = async (id: string, hasMail?: () => Promise<boolean>) => (await heldOpportunityIds(USER, [id], hasMail)).has(id);

  const quiet = await save([["dormant", "Quiet for a while"]]);
  t.check("saved from a card that may be shown", !(await held(quiet.row.id)), quiet.row.label);
  const mail = await save([["email_job", "Heldco is hiring"]]);
  t.check("saved from a card made from mail", await held(mail.row.id), mail.row.label);
  const dinner = await save([["event_upcoming", "You’ll both be at Secret dinner"]], [line("event_upcoming", "events", mailEvent.id)]);
  t.check("saved from a card that names an event found in the mailbox", (await held(dinner.row.id)) && dinner.row.label.includes("Secret dinner"));
  const moved = await save([["job_change", "Joined Newco (from Oldco)"]], [line("job_change", "contact_career_moves", move.id)]);
  t.check("saved with the half of a job move that is left out", (await held(moved.row.id)) && moved.row.label.includes("Oldco"));

  // What matters is the line it was saved with, not the others on that card.
  const [other, oldJob, task, oldCompany]: Line[] = [
    ["also:event_upcoming", "You’ll both be at a dinner", 0], ["job_change", "Joined Newco (from Oldco)", 5],
    ["action_item_open", "Open item: send it", 5], ["target_company", "Works at Oldco, on your target list", 20],
  ];
  const joined = line("job_change", "contact_career_moves", move.id);
  for (const [what, saved, want] of [
    ["a line that stays, beside one left out", await save([["dormant", "Quiet"], other]), false],
    ["a line that stays, beside one below it left out", await save([["dormant", "Quiet"], task]), false],
    ["a line left out from above the lead", await save([oldCompany, ["dormant", "Quiet"]]), true],
    ["the AI's words, on a card with a line below the lead left out", await save([["dormant", "Quiet"], task], [], AI), true],
    ["a line that stays, beside a job move said again", await save([["dormant", "Quiet"], oldJob], [joined]), false],
    ["the AI's words, on a card that keeps them", await save([["dormant", "Quiet"]], [], AI), false],
    ["the AI's words, on a card with a line left out", await save([["dormant", "Quiet"], other], [], AI), true],
    ["the AI's reason alone, on such a card", await save([["dormant", "Quiet"], other], [], { aiNote: { ...AI.aiNote, nextStep: "" } }), true],
    ["the AI's words, beside a job move said again", await save([["dormant", "Quiet"], oldJob], [joined], AI), true],
  ] as const)
    t.check(`saved with ${what}`, (await held(saved.row.id, noMail)) === want, saved.row.label);
  t.check("saved with the AI's words, on an account with mail", await held((await save([["dormant", "Quiet"]], [], AI)).row.id));
  // The words left out of a card are left out of what was saved from it.
  const step: Line = ["also:brief_next_step", "Next step: Call", 0];
  // Not Ada, who has mail of her own whatever the account is said to have.
  const [kim] = await db.insert(contacts).values({ userId: USER, fullName: "Kim" }).returning();
  await db.insert(contactBriefs).values({ contactId: kim.id, userId: USER, standing: "x", nextStep: "Call" });
  const stepped = await save([["dormant", "Quiet"], step], [], AI, kim.id);
  t.check("saved with the AI's words, beside a next step that may be given", !(await held(stepped.row.id, noMail)));
  await db.update(contacts).set({ mergeUndone: 1 }).where(eq(contacts.id, kim.id));
  t.check("  and beside one from a description that is held", await held(stepped.row.id, noMail));
  await db.delete(contacts).where(eq(contacts.id, kim.id));
  const named = await save([["semantic_match", "Project match (Kite shop)"]], [line("semantic_match", "contacts", ada)]);
  t.check("saved under the name of a project that is gone", (await held(named.row.id)) && named.row.label.includes("Kite shop"), named.row.label);
  const [kite] = await db.insert(userProjects).values({ userId: USER, title: "Kite shop", detectedFrom: "notes", mailInInput: 0 }).returning();
  t.check("  or of one written without mail", !(await held(named.row.id)));
  await db.update(userProjects).set({ mailInInput: 1 }).where(eq(userProjects.id, kite.id));
  t.check("  or of one that may hold some", await held(named.row.id));
  await db.update(userProjects).set({ mailInInput: null }).where(eq(userProjects.id, kite.id));
  t.check("  or of one with no mark, which may only where there is mail", (await held(named.row.id)) && !(await held(named.row.id, noMail)));
  await db.delete(userProjects).where(eq(userProjects.id, kite.id));

  // A card about a saved opportunity follows it back to the first card.
  for (const [what, from, want] of [["may be shown", quiet, "Open referral"], ["was made from mail", mail, "held"]] as const) {
    const about = line("open_opportunity", "contact_opportunities", from.row.id, from.row.label);
    const [shown] = await shownAs([card(ada, [["open_opportunity", "Open referral"]], [about])]);
    t.check(`a card about an opportunity whose own card ${what}`, shown === want, shown);
    const again = await save([["open_opportunity", "Open referral"]], [about]);
    t.check("  and one saved from that card", (await held(again.row.id)) === (want === "held"));
  }

  // Rows no writer makes: a card about the opportunity saved from it, and another account's card.
  const hashOf = (kind: "rec" | "opp", id: string) => createHash("sha256").update(`radar:${kind}:${id}`).digest("hex").slice(0, 32);
  const [bea] = await db.select().from(contacts).where(eq(contacts.userId, OTHER)).limit(1);
  const stored = async (userId: string, contactId: string, evidence: RadarEvidence[]) =>
    (
      await db
        .insert(recommendations)
        .values({ ...card(contactId, [["open_opportunity", "Open referral"]], evidence), userId, kind: "reconnect", score: 1, bucket: "soon", inputsHash: "x", expiresAt: soon() })
        .returning()
    )[0].id;
  const circular = randomUUID();
  await db.insert(contactOpportunities).values({
    id: circular, userId: USER, contactId: ada, kind: "referral", label: "x",
    itemHash: hashOf("rec", await stored(USER, ada, [line("open_opportunity", "contact_opportunities", circular)])),
  });
  t.check("one whose card is about itself", await held(circular));
  const [theirCard] = await db
    .insert(recommendations)
    .values({ ...card(bea.id, [["dormant", "Quiet"]]), userId: OTHER, kind: "reconnect", score: 1, bucket: "soon", inputsHash: "x", expiresAt: soon() })
    .returning();
  const [theirFind] = await db.insert(radarOpportunities).values({ userId: OTHER, kind: "event", title: "x", dedupeKey: "x" }).returning();
  for (const itemHash of [hashOf("rec", theirCard.id), hashOf("opp", theirFind.id)]) {
    const [row] = await insertOpportunities(USER, [{ contactId: ada, kind: "referral", label: "x", itemHash }]);
    t.check("one that points at another account's", await held(row.id));
  }

  const deleted = await deleteOpportunityForUser(USER, mail.row.id);
  const undone = await restoreOpportunityForUser(USER, deleted!);
  t.check("deleting it and undoing that doesn't free it", await held(undone.id), String(undone.itemHash));

  await db.delete(recommendations).where(eq(recommendations.id, quiet.recId));
  t.check("saved from a card that is gone", await held(quiet.row.id));

  const find = async (evidence: RadarEvidence[]) => {
    const [row] = await db
      .insert(radarOpportunities)
      .values({ userId: USER, kind: "person", title: "Someone to meet", dedupeKey: randomUUID(), relatedContactIds: [ada], evidence })
      .returning();
    const saved = await trackRadarOpportunityForUser(USER, { source: "opportunity", id: row.id });
    if (!saved.ok) throw new Error(saved.message);
    const [made] = await db.select().from(contactOpportunities).where(eq(contactOpportunities.userId, USER)).orderBy(sql`created_at desc`).limit(1);
    return made.id;
  };
  t.check("saved from a web find", !(await held(await find([{ label: "x", at: null, code: "person_to_meet", proof: { type: "url", url: "https://x.example" } }]))));
  t.check("saved from a find an email is behind", await held(await find([{ label: "x", at: null, code: "email_event" }])));

  const [batch] = await db
    .insert(noteBatches)
    .values({ userId: USER, sourceHash: "x", sourceText: "x", anchorDate: new Date(), result: emptyNoteBatchResult() })
    .returning();
  const theirs = (await db.select().from(contacts).where(eq(contacts.userId, OTHER)).limit(1))[0].id;
  const make = async (over: Partial<Parameters<typeof insertOpportunities>[1][number]>, userId = USER) =>
    (await insertOpportunities(userId, [{ contactId: userId === USER ? ada : theirs, kind: "referral", label: "x", ...over }]))[0].id;
  const talk = (source: string) => conversation(USER, ada, { source });
  for (const [what, id, want] of [
    ["one the person added", await make({}), false],
    ["one from a note", await make({ createdBy: "ai", noteBatchId: batch.id, itemHash: "a" }), false],
    ["one from a conversation that may be quoted", await make({ createdBy: "ai", sourceInteractionId: await talk("capture"), itemHash: "b" }), false],
    ["one from a message", await make({ createdBy: "ai", sourceInteractionId: await talk("whatsapp"), itemHash: "c" }), true],
    ["one from a reply", await make({ createdBy: "ai", sourceInteractionId: await conversation(USER, ada, { ...SENT, aiSummary: "Emailed: Re: Heldword" }), itemHash: "e" }), true],
    ["one a model made, from nothing it says", await make({ createdBy: "ai" }), true],
    ["one with a hash that matches no card", await make({ itemHash: "d" }), true],
    ["one carried over from before opportunities had rows", await make(legacyOpportunityDrafts(ada, ["can refer me"])[0]), true],
    ["another account's", await make({}, OTHER), true],
    ["one that is gone", NOBODY, true],
  ] as const)
    t.check(what, (await held(id)) === want);
  t.check("none asked, none held", (await heldOpportunityIds(USER, [])).size === 0);
}

async function ask<T>(name: string, args: unknown, surface: ToolSurface = "mcp", userId = USER): Promise<T> {
  const out = await runTool(ORBIT_TOOLS.find((o) => o.name === name)!, userId, args, { surface, scopes: ["read"] });
  if (isToolError(out)) throw new Error(`${name}: ${out.error}`);
  return out as T;
}
type Row = Record<string, unknown>;
/** An opportunity can be one Orbit lost track of, so that list says so. */
const COUNT = (n: number, tool: string) =>
  JSON.stringify({ heldBack: n, why: tool === "list_opportunities" ? "from your email, or Orbit can't tell where it came from" : "from your email" });

/** `n` rows are listed, then how many were left out. */
async function lists(tool: string, args: Row, n: number, heldBack: number, stored: number) {
  const answer = await ask<Row[]>(tool, args);
  const what = `${tool} ${JSON.stringify(args)}`;
  const last = heldBack ? answer.pop() : undefined;
  t.check(`${what}: ${n} rows, ${heldBack} left out`, answer.length === n && (!heldBack || JSON.stringify(last) === COUNT(heldBack, tool)), JSON.stringify([...answer, last]).slice(0, 400));
  t.check("  none of them the held ones", !JSON.stringify(answer).includes("Heldword"), JSON.stringify(answer).slice(0, 400));
  const chat = await ask<Row[]>(tool, args, "chat");
  t.check("  Orbit's chat lists them all and counts none", chat.length === stored && !JSON.stringify(chat).includes("heldBack"), String(chat.length));
}

async function tools() {
  console.log("\nLimits and totals");
  await clear();
  await people();
  const db = await getDb();
  await ensureUserSettings(USER);
  await db.update(userSettings).set({ radarEnabledAt: new Date(), radarLastRunAt: new Date() }).where(eq(userSettings.userId, USER));

  const quiet = [{ code: "dormant", label: "Quiet", points: 10 }];
  const fromMail = [{ code: "email_job", label: "Heldword is hiring", points: 10 }];
  const kinds = ["heads_up", "follow_up", "reach_out", "reconnect", "share", "ask"] as const;
  // The best three are held, one of them for today, so a list cut before the check would be short.
  await db.insert(recommendations).values(
    kinds.map((kind, i) => ({
      userId: USER, contactId: ada, kind, score: 90 - i, bucket: i === 0 || i === 5 ? ("today" as const) : ("soon" as const), inputsHash: "x", expiresAt: soon(),
      reasons: i < 3 ? fromMail : quiet, draft: { body: "x", channel: "email" as const, inputsHash: "x", generatedAt: "2026-01-01" },
    }))
  );
  await lists("list_radar_cards", { limit: 2 }, 2, 3, 2);
  await lists("list_radar_cards", { limit: 10 }, 3, 3, 6);

  const find = (title: string, code: string, score: number) => ({ userId: USER, kind: "event" as const, title, score, dedupeKey: title, evidence: [{ label: "x", at: null, code }] });
  await db.insert(radarOpportunities).values([find("Heldword", "email_event", 99), ...[1, 2, 3, 4, 5, 6, 7].map((n) => find(`Find ${n}`, "event_near_you", 50 - n))]);
  await lists("list_radar_finds", {}, 6, 1, 6);
  await db.delete(radarOpportunities).where(and(eq(radarOpportunities.userId, USER), sql`title > 'Find 1' and title <> 'Heldword'`));

  type Briefing = { today: number; total: number; drafts: number; top: unknown[]; topFinds: unknown[]; heldBack?: number };
  const [shown, whole] = [await ask<Briefing>("radar_briefing", {}), await ask<Briefing>("radar_briefing", {}, "chat")];
  const counts = (b: Briefing) => [b.today, b.total, b.drafts, b.top.length, b.topFinds.length, b.heldBack ?? "none"].join();
  t.check("radar_briefing counts only what it may show", counts(shown) === "1,4,3,1,1,4", counts(shown));
  t.check("  Orbit's chat counts everything", counts(whole) === "2,8,6,2,2,none", counts(whole));

  await insertOpportunities(USER, [1, 2, 3].map((n) => ({ contactId: ada, kind: "referral" as const, label: `Heldword ${n}`, itemHash: `h${n}`, dueDate: soon() })));
  await insertOpportunities(USER, [1, 2, 3].map((n) => ({ contactId: ada, kind: "referral" as const, label: `Own ${n}` })));
  await lists("list_opportunities", { limit: 2 }, 2, 3, 2);
  await lists("list_opportunities", { limit: 30, contactId: ada }, 3, 3, 6);
  await lists("list_opportunities", { contactId: sam }, 0, 0, 0);

  const event = (title: string, discoveredVia: "gmail" | "gcal" | null, days: number) => ({ userId: USER, title, discoveredVia, rsvpStatus: "going" as const, startsAt: new Date(Date.now() + days * DAY), notes: "my notes" });
  const made = await db.insert(events).values([event("Heldword 1", "gmail", 1), event("Heldword 2", "gmail", 2), event("Mixer", null, 3), event("Dinner", "gcal", 4), event("Heldword 3", "gmail", -4)]).returning();
  await db.insert(eventAttendees).values(made.map((e) => ({ userId: USER, eventId: e.id, fullName: "Ada", contactId: ada, identityKey: "ada" })));
  await lists("list_events", { when: "upcoming", limit: 1 }, 1, 2, 1);
  await lists("list_events", { when: "past" }, 0, 1, 1);
  await lists("events_with_contact", { contactId: ada }, 2, 3, 5);
  for (const tool of ["get_event_roster", "who_to_talk_to"]) {
    const { event: heldEvent } = await ask<{ event: Row }>(tool, { eventId: made[0].id });
    const { event: ownEvent } = await ask<{ event: Row }>(tool, { eventId: made[2].id });
    t.check(`${tool} doesn't name an event found in the mailbox`, heldEvent.title === "An event from an email" && Boolean(heldEvent.date) && ownEvent.title === "Mixer", JSON.stringify(heldEvent));
  }

  const recruiter = async (fullName: string, source: "gmail" | "outlook" | "manual" | "chat", contactId: string | null) => {
    const [row] = await db.insert(recruiters).values({ fullName, nameNormalized: fullName, firm: `${fullName} firm`, specialty: ["x"], createdByUserId: USER }).returning();
    await db.insert(userRecruiterLinks).values({ userId: USER, recruiterId: row.id, source, contactId });
  };
  await recruiter("Rosa", "manual", null);
  await recruiter("Rui", "chat", null);
  await recruiter("Ada", "gmail", ada);
  await recruiter("Heldword G", "gmail", null);
  await recruiter("Heldword O", "outlook", null);
  await lists("list_my_recruiters", { limit: 2 }, 2, 2, 2);
  await lists("list_my_recruiters", {}, 3, 2, 5);
  const listed = await ask<Row[]>("list_my_recruiters", {});
  const firm = (name: string) => JSON.stringify(listed.filter((r) => r.name === name).map((r) => r.firm));
  t.check("a recruiter who is a contact is named, without what the mail said of them", firm("Ada") === "[null]", firm("Ada"));
  t.check("one the person logged keeps their firm", firm("Rosa") === '["Rosa firm"]', firm("Rosa"));
  const split = splitRecruiters([
    { source: "gmail", contactId: null }, { source: "gmail", contactId: ada }, { source: "a_new_source", contactId: null }, { source: "manual", contactId: null },
  ]);
  t.check("splitRecruiters holds a source nobody has decided on", split.heldBack === 2 && split.shown.length === 2, JSON.stringify(split));
}

/** The row a recruiter is on is shared between accounts, and a mail scan fills it in. */
async function recruiterDetails() {
  console.log("\nWhat is said of a recruiter");
  const db = await getDb();
  await db.delete(userRecruiterLinks).where(inArray(userRecruiterLinks.userId, [USER, OTHER]));
  await db.delete(recruiters).where(inArray(recruiters.createdByUserId, [USER, OTHER]));
  await ensureUserSettings(OTHER);
  const share = async (mine: boolean, theirs: boolean) => {
    await db.update(userSettings).set({ recruiterSharing: mine ? 1 : 0 }).where(eq(userSettings.userId, USER));
    await db.update(userSettings).set({ recruiterSharing: theirs ? 1 : 0 }).where(eq(userSettings.userId, OTHER));
  };
  const scan = async (userId: string, fullName: string, firm: string, email: string) => {
    const said = await applyRecruiterVerdict(
      userId,
      { kind: "gmail_sender", email, name: fullName, firm, messageIds: ["m1"] },
      { dates: [Date.now() - DAY], threadId: "t1", messageCount: 1 },
      {
        isRecruiter: true, confidence: 0.95, fullName, firm, roleInterviewingFor: null, linkedinUrl: null,
        companiesMentioned: [], rolesDiscussed: [`Heldword role for ${fullName}`], summary: null,
      }
    );
    if (said !== "recruiter") throw new Error(`the scan did not save ${fullName}`);
  };

  // Logged by hand with no firm, then found by the person's own scan.
  await share(true, false);
  await logRecruiterForUser(USER, { fullName: "Nora Blank", email: "nora@blank.example" });
  await scan(USER, "Nora Blank", "Heldword Alpha Partners", "nora@blank.example");
  // Found by that scan, removed, and logged by hand a day later.
  await share(false, false);
  await scan(USER, "Olga Twice", "Heldword Beta Partners", "olga@twice.example");
  const [olga] = await db.select().from(recruiters).where(eq(recruiters.fullName, "Olga Twice"));
  await removeMyLinkForUser(USER, olga.id);
  await db.update(recruiters).set({ createdAt: new Date(Date.now() - DAY) }).where(eq(recruiters.id, olga.id));
  await logRecruiterForUser(USER, { fullName: "Olga Twice", firm: "Beta" });
  // Found by someone else's scan, then logged here under a similar firm.
  await scan(OTHER, "Petra Vance", "Heldword Gamma Partners", "petra@vance.example");
  await logRecruiterForUser(USER, { fullName: "Petra Vance", firm: "Gamma" });
  // Logged here, then given roles by the scan of someone else who shares.
  await share(false, true);
  await logRecruiterForUser(USER, { fullName: "Quinn Marsh", firm: "Delta Search", specialty: ["Design"] });
  await scan(OTHER, "Quinn Marsh", "Delta Search", "quinn@marsh.example");
  // Logged by hand, and never in anyone's mail.
  await logRecruiterForUser(USER, { fullName: "Rhea Stone", firm: "Epsilon Search", specialty: ["Sales"] });
  await share(false, false);

  const firms = (rows: Row[]) => JSON.stringify(Object.fromEntries(rows.map((r) => [String(r.name), r.firm] as const).sort(([a], [b]) => (a < b ? -1 : 1))));
  const listed = await ask<Row[]>("list_my_recruiters", {});
  for (const [what, name, want] of [
    ["logged by hand, its firm filled in by their own scan", "Nora Blank", null],
    ["made by their scan, removed and logged again", "Olga Twice", null],
    ["made by someone else's scan", "Petra Vance", null],
    ["logged by hand, given roles by someone else's scan", "Quinn Marsh", "Delta Search"],
    ["logged by hand and never scanned", "Rhea Stone", "Epsilon Search"],
  ] as const) {
    const rows = listed.filter((r) => r.name === name);
    t.check(`${what}: ${want ? "the firm is given" : "no firm"}`, rows.length === 1 && rows[0].firm === want, JSON.stringify(rows));
  }
  t.check("no specialty on any, and nothing a scan read", listed.length === 5 && !listed.some((r) => "specialty" in r) && !/Heldword/.test(JSON.stringify(listed)), JSON.stringify(listed));
  const inChat = await ask<Row[]>("list_my_recruiters", {}, "chat");
  t.check(
    "Orbit's chat still gives every firm",
    firms(inChat) === JSON.stringify({ "Nora Blank": "Heldword Alpha Partners", "Olga Twice": "Heldword Beta Partners", "Petra Vance": "Heldword Gamma Partners", "Quinn Marsh": "Delta Search", "Rhea Stone": "Epsilon Search" }),
    firms(inChat)
  );
  const roles = (name: string) => JSON.stringify(inChat.find((r) => r.name === name)?.specialty);
  t.check("  and every specialty", ["Nora Blank", "Olga Twice", "Petra Vance"].every((n) => roles(n) === JSON.stringify([`Heldword role for ${n}`])) && roles("Quinn Marsh") === '["Design","Heldword role for Quinn Marsh"]' && roles("Rhea Stone") === '["Sales"]', JSON.stringify(inChat));
}

async function cardWords() {
  console.log("\nThe AI's words, through the tools");
  const db = await getDb();
  await db.delete(recommendations).where(eq(recommendations.userId, USER));
  await db.delete(radarOpportunities).where(eq(radarOpportunities.userId, USER));
  const [move] = await db
    .insert(contactCareerMoves)
    .values({ userId: USER, contactId: ada, kind: "joined", toOrg: "Newco", toTitle: "Lead", fromOrg: "Oldco", source: "web", dedupeKey: "words" })
    .returning();
  const cards = [
    ["reconnect", 90, card(ada, [["dormant", "Quiet"], ["also:action_item_open", "You owe them: the Heldword deck", 0]])],
    ["heads_up", 80, card(ada, [["job_change", "Joined Newco as Lead (from Oldco)"]], [line("job_change", "contact_career_moves", move.id)])],
    ["share", 70, card(ada, [["goal_match", "Fits a goal"]])],
    ["ask", 60, card(ada, [["dormant", "Quiet"], ["also:email_job", "Heldword is hiring", 0]])],
    ["follow_up", 50, card(ada, [["dormant", "Quiet too"], ["opportunity_due", "Heldword is due Friday", 5]])],
  ] as const;
  await db.insert(recommendations).values(
    cards.map(([kind, score, c]) => ({ ...c, ...AI, userId: USER, kind, score, bucket: "soon" as const, inputsHash: "x", expiresAt: soon() }))
  );
  const told = (rows: Row[]) => JSON.stringify(rows.map((r) => [r.why, r.nextStep ?? null]));
  const listed = await ask<Row[]>("list_radar_cards", { limit: 10 });
  const count = listed.pop();
  t.check("list_radar_cards tells each card by its own line, as the account has mail", told(listed) === '[["Quiet",null],["Joined Newco as Lead",null],[null,null],["Quiet too",null]]', told(listed));
  t.check("  and counts only the one an email is on", JSON.stringify(count) === COUNT(1, "list_radar_cards"), JSON.stringify(count));
  const inChat = await ask<Row[]>("list_radar_cards", { limit: 10 }, "chat");
  t.check("  Orbit's chat reads the AI's words on all five", inChat.length === 5 && inChat.every((r) => r.why === "AI why" && r.nextStep === "AI step"), told(inChat));
  const { top, heldBack } = await ask<{ top: Row[]; heldBack?: number }>("radar_briefing", {});
  t.check("radar_briefing does the same", told(top) === '[["Quiet",null],["Joined Newco as Lead",null],[null,null]]' && heldBack === 1, `${told(top)} ${heldBack}`);
}

/** What the queries read of a conversation gives the class its row has, and leaving mail out of one leaves out the same rows. */
async function sentLines() {
  console.log("\nThe line of an email sent from Orbit, in a query and in the rules");
  const db = await getDb();
  const [person] = await db.insert(contacts).values({ userId: USER, fullName: "Lines", source: "linkedin" }).returning();
  const subjects = [
    "Lunch", "", "(no subject)", "Regarding", "Reach: x", "Svelte: x", "About Re: x", "Forward: x", "Étude: x", "Ré: x", "2 Re: x", "Vs 2026: plans", "Reminder: x", "Re 2: x", "Re[2: x",
    "Re: x", "RE : x", "re:x", "Aw: x", "SV: x", " Re: x", "\u00a0Re: x", "Re\u00a0: x", "\tRe:\nx", "Fwd: x", "FW: x", "WG: x", "Vb: x", "[Fwd: x]", "📩 Re: x", "Re[2]: x", "RE [12] : x", "Re(3): x",
  ];
  const lines = [...subjects.map((subject) => `Emailed: ${subject}`), "emailed: x", " Emailed: x", "Emailed:x", "Emailed", "Asked about x", "Sent from Chat: x", "", null];
  const from = [SENT, { ...SENT, source: "chat_send" }, { ...SENT, source: "recruiter_send" }, { ...SENT, source: "follow_up", externalId: "email-send:" }, { ...SENT, source: "mcp", externalId: "mcp:send:" }, { source: "capture" }, { interactionType: "email", source: "gmail_activity" }, { interactionType: "email", source: null }];
  await db.insert(interactions).values(from.flatMap((values) => lines.map((aiSummary, i) => ({ userId: USER, contactId: person.id, interactionType: "note", interactionDate: new Date(), ...values, aiSummary, externalId: "externalId" in values ? `${values.externalId}${i}` : null }))));
  const theirs = eq(interactions.contactId, person.id);
  const [rows, read, mail] = [await db.select().from(interactions).where(theirs), await db.select({ id: interactions.id, ...origin }).from(interactions).where(theirs), await mailAbout(USER, [person.id])];
  const classes = new Map(read.map((row) => [row.id, textClassOf(row)]));
  const apart = rows.filter((row) => classes.get(row.id) !== textClassOf(row)).map((row) => [row.source, row.aiSummary]);
  t.check("each has the class its row has", rows.length === from.length * lines.length && !apart.length, JSON.stringify(apart));
  const sends = rows.filter((row) => row.source === "email_send");
  t.check("  and both classes are among them", sends.filter((row) => textClassOf(row) === "own_send").length === 15 && sends.filter((row) => textClassOf(row) === "mail").length === lines.length - 15, JSON.stringify(sends.map((row) => [row.aiSummary, textClassOf(row)])));
  t.check("  every one to a recruiter is mail", read.filter((row) => row.source === "recruiter_send" && textClassOf(row) === "mail").length === lines.length);
  const bare = rows.filter((row) => row.source === "mcp" && !row.aiSummary);
  t.check("  and so is an assistant's draft without a line", bare.length === 2 && bare.every((row) => classes.get(row.id) === "mail" && mail.isMail(row)), JSON.stringify(bare.map((row) => classes.get(row.id))));
  const left = await db.select({ id: interactions.id }).from(interactions).where(and(theirs, mail.notMail));
  t.check("the rest without mail is the rest", left.map((row) => row.id).sort().join() === rows.filter((row) => !mail.isMail(row)).map((row) => row.id).sort().join(), `${left.length} of ${rows.length}`);
  await db.delete(contacts).where(eq(contacts.id, person.id));
}

/** The words of Radar's AI go out only where there is no sign of mail. */
async function accountMail() {
  console.log("\nWhether there is any mail on an account");
  const db = await getDb();
  await ensureUserSettings(CLEAN);
  await db.update(userSettings).set({ radarEnabledAt: new Date(), radarLastRunAt: new Date() }).where(eq(userSettings.userId, CLEAN));
  const [bo] = await db.insert(contacts).values({ userId: CLEAN, fullName: "Bo", company: "Acme", source: "linkedin", fieldSources: { company: { s: "user", at: "2026-01-01" } } }).returning();
  const hers = { ...card(bo.id, [["dormant", "Quiet"]]), ...AI, userId: CLEAN, score: 9, bucket: "soon" as const, inputsHash: "x", expiresAt: soon() };
  await db.insert(recommendations).values({ ...hers, kind: "reconnect" });
  await db.insert(radarOpportunities).values({ userId: CLEAN, kind: "event", title: "Kite fair", why: "AI find", url: "https://x.example", startsAt: soon(), dedupeKey: "x", score: 9 });
  /** What an assistant is told of the first card and find, on every way out these words have. */
  const told = async (surface: ToolSurface = "mcp") => {
    const [cards, finds, briefing] = [
      await ask<Row[]>("list_radar_cards", {}, surface, CLEAN), await ask<Row[]>("list_radar_finds", {}, surface, CLEAN), await ask<{ top: Row[]; topFinds: Row[] }>("radar_briefing", {}, surface, CLEAN),
    ];
    const [[one], [find], [top], [topFind]] = [cards, finds, briefing.top, briefing.topFinds];
    return JSON.stringify([one.why, one.nextStep, top.why, find.why, topFind.why, find.title, find.url, Boolean(find.when), topFind.title]);
  };
  const kept = ["Kite fair", "https://x.example", true, "Kite fair"];
  const [WITH, WITHOUT] = [JSON.stringify(["AI why", "AI step", "AI angle", "AI find", "AI find", ...kept]), JSON.stringify(["Quiet", null, "Quiet", null, null, ...kept])];

  const talk = (values: Partial<typeof interactions.$inferInsert>) => conversation(CLEAN, bo.id, values);
  const event = async (over: Partial<typeof events.$inferInsert>) => (await db.insert(events).values({ userId: CLEAN, title: "Mixer", startsAt: soon(), ...over }).returning())[0].id;
  const change = (source: string | null) => db.insert(contactChanges).values({ userId: CLEAN, contactId: bo.id, field: "company", source });
  const someone = (over: Partial<typeof contacts.$inferInsert>) => db.insert(contacts).values({ userId: CLEAN, fullName: "Di", ...over });
  const reminder = (over: Partial<typeof reminders.$inferInsert>) => db.insert(reminders).values({ userId: CLEAN, title: "x", dueDate: soon(), reminderType: "manual", ...over });
  const project = (mailInInput: number | null, status: "active" | "completed" = "active", userId = CLEAN) =>
    db.insert(userProjects).values({ userId, title: "Shed", detectedFrom: "notes", mailInInput, status });
  const readMail = async (userId = CLEAN) => {
    await upsertThreadResult(userId, { threadId: "t", lastMessageId: "m", subject: "x", participants: [], lastDirection: "in", decision: "classify", triageScore: 3, event: null });
    const [thread] = await db.select().from(emailThreads).where(eq(emailThreads.userId, userId));
    await db.insert(emailEvents).values({ userId, threadRowId: thread.id, source: "ai", kind: "other", summary: "x", confidence: 0.9, occurredAt: new Date() });
  };
  /** Every sign there is, on somebody else's account. */
  const theirs = async () => {
    await readMail(OTHER);
    const [person] = await db.insert(contacts).values({ userId: OTHER, fullName: "Eve", source: "email_intel" }).returning();
    await conversation(OTHER, person.id, { interactionType: "email", source: "gmail_activity" });
    await db.insert(contactChanges).values({ userId: OTHER, contactId: person.id, field: "title", source: "signature" });
    await db.insert(reminders).values({ userId: OTHER, title: "x", dueDate: soon(), reminderType: "ai_suggested", createdBy: "ai", origin: "implied", itemHash: "h2" });
    await db.insert(events).values({ userId: OTHER, title: "Mixer", startsAt: soon(), discoveredVia: "gmail" });
    await saved([["email_job", "Heldco is hiring"]], [], { userId: OTHER, contactId: person.id });
    await project(1, "active", OTHER);
  };
  /** An opportunity saved from a card through Radar's own writer. Gives the card. */
  const saved = async (lines: Line[], evidence: RadarEvidence[] = [], whose = { userId: CLEAN, contactId: bo.id }) => {
    const [rec] = await db.insert(recommendations).values({ ...hers, ...card(whose.contactId, lines, evidence), userId: whose.userId, kind: "ask", score: 1 }).returning();
    if (!(await trackRadarOpportunityForUser(whose.userId, { source: "recommendation", id: rec.id })).ok) throw new Error("the card was not saved");
    return rec.id;
  };
  const drop = (rec: string) => db.delete(recommendations).where(eq(recommendations.id, rec));
  /** One the model read in a conversation. */
  const readIn = async (from: Partial<typeof interactions.$inferInsert>) => {
    const sourceInteractionId = await talk(from);
    await insertOpportunities(CLEAN, [{ contactId: bo.id, kind: "referral", label: "x", createdBy: "ai", sourceInteractionId, itemHash: "e" }]);
    return sourceInteractionId;
  };
  const reset = async () => {
    await db.delete(contacts).where(and(eq(contacts.userId, CLEAN), sql`${contacts.id} <> ${bo.id}::uuid`));
    for (const table of [interactions, reminders, events, eventAliases, emailThreads, contactChanges, contactOpportunities, gmailConnections, userProjects, memoryChunks] as const) await db.delete(table).where(eq(table.userId, CLEAN));
    await db.delete(recommendations).where(and(eq(recommendations.userId, CLEAN), eq(recommendations.kind, "ask")));
    await db.delete(radarOpportunities).where(and(eq(radarOpportunities.userId, CLEAN), eq(radarOpportunities.kind, "person")));
  };
  const cases: Array<[what: string, plant: () => Promise<unknown>, mail: boolean]> = [
    ["nothing", async () => {}, false],
    ["notes, a meeting, an imported message and a send from Orbit", async () => {
      await talk({ source: "capture" });
      await talk({ interactionType: "meeting", source: "google_calendar" });
      await talk({ interactionType: "message", source: "whatsapp" });
      await talk({ ...SENT, aiSummary: "Emailed: Lunch" });
    }, false],
    ["an event the calendar found, and a conversation at it", async () => talk({ interactionType: "meeting", source: "event", externalId: `evt:${await event({ discoveredVia: "gcal" })}:x` }), false],
    ["a mailbox that is connected and was never read", () => db.insert(gmailConnections).values({ userId: CLEAN, emailAddress: "x@x.example", accessTokenEncrypted: "x", refreshTokenEncrypted: "x", tokenExpiresAt: soon(), scopes: null }), false],
    ["a change the owner made", () => change("user"), false],
    ["the owner's reminder and opportunity", async () => (await reminder({}), insertOpportunities(CLEAN, [{ contactId: bo.id, kind: "referral", label: "x" }])), false],
    ["an opportunity saved in the AI's words", () => saved([["dormant", "Quiet"]]), false],
    ["a project no one can vouch for", () => project(null), false],
    ["a project written without mail", () => project(0), false],
    ["an opportunity saved under the name of an unmarked project", async () => (await project(null), saved([["project_match", "Matches your active project: Shed"]])), false],
    ["an opportunity saved in the AI's words about two people", async () => {
      const chunks = await db.insert(memoryChunks).values([1, 2].map(() => ({ userId: CLEAN, contactId: bo.id, sourceKind: "note_batch" as const, sourceId: randomUUID(), content: "words", contentHash: randomUUID() }))).returning();
      await saved([["connect_share", "Share what Cy told you: AI link"]], chunks.map((c) => line("connect_share", "memory_chunks", c.id, "words")));
    }, false],
    // Orbit can't tell where these came from, or keeps their source to itself. Neither says there was mail.
    ["an opportunity from a conversation that was deleted", async () => deleteInteractionForUser(CLEAN, await readIn({ source: "capture" }), { skipRevalidate: true, skipEmbedding: true, skipSummary: true }), false],
    ["one from a message", () => readIn({ interactionType: "message", source: "whatsapp" }), false],
    ["one saved from a card that is gone", async () => drop(await saved([["dormant", "Quiet"]])), false],
    ["one saved from an email's card that is gone, with nothing else left of it", async () => drop(await saved([["email_job", "Heldco is hiring"]])), false],
    // The words of one of these are an event's title, and nothing says any more who found that event.
    ["a conversation at an event the owner has deleted", async () => {
      const id = await event({ discoveredVia: "gcal" });
      await talk({ interactionType: "meeting", source: "event", externalId: `evt:${id}:x` });
      await deleteEventForUser(CLEAN, id);
    }, false],
    ["one that doesn't say which event", () => talk({ interactionType: "meeting", source: "event" }), false],
    ["one with a hash that matches no card", () => insertOpportunities(CLEAN, [{ contactId: bo.id, kind: "referral", label: "x", itemHash: "d" }]), false],
    ["an email's card nobody here saved, though another account's opportunity points at it", async () => {
      await saved([["email_job", "Heldco is hiring"]]);
      await db.update(contactOpportunities).set({ userId: OTHER }).where(eq(contactOpportunities.userId, CLEAN));
    }, false],
    ["mail on another account", theirs, false],
    ["something read in an email", readMail, true],
    ["an email", () => talk({ interactionType: "email", source: "gmail_activity" }), true],
    ["a reply sent from Orbit", () => talk({ ...SENT, aiSummary: "Emailed: Re: Heldword" }), true],
    ["an email to a recruiter", () => talk({ ...SENT, source: "recruiter_send", aiSummary: "Emailed: Heldword" }), true],
    ["a send whose line was written again", () => talk({ ...SENT, aiSummary: "Told them Heldword is fine" }), true],
    ["an assistant's draft the owner approved, without a line", () => talk({ ...SENT, source: "mcp", externalId: "mcp:send:1", aiSummary: null }), true],
    ["an email with no source", () => talk({ interactionType: "email", source: null }), true],
    ["a conversation at an event found by email", async () => talk({ interactionType: "meeting", source: "event", externalId: `evt:${await event({ discoveredVia: "gmail" })}:x` }), true],
    ["a reminder from an email", () => reminder({ createdBy: "ai", reminderType: "ai_suggested", origin: "implied", itemHash: "h" }), true],
    ["someone found in the mailbox", () => someone({ source: "email_intel" }), true],
    ["someone who wrote in", () => someone({ source: "inbound_mail" }), true],
    ["a detail out of a signature", () => someone({ fieldSources: { title: { s: "signature", at: "2026-01-01" } } }), true],
    ["a detail from a source nobody has decided on", () => someone({ fieldSources: { title: { s: "a_new_source" as "user", at: "2026-01-01" } } }), true],
    ["an event found by email", () => event({ discoveredVia: "gmail" }), true],
    ["an event an email reported too", async () => db.insert(eventAliases).values({ userId: CLEAN, kind: "url", value: "x", source: "gmail", eventId: await event({ discoveredVia: "gcal" }) }), true],
    ["a detail out of a signature, typed over since", () => change("signature"), true],
    ["a change that doesn't say where from", () => change(null), true],
    ["an opportunity saved from an email's card", () => saved([["email_job", "Heldco is hiring"]]), true],
    ["one saved from a find an email is behind", async () => {
      const [row] = await db.insert(radarOpportunities).values({ userId: CLEAN, kind: "person", title: "Someone to meet", dedupeKey: randomUUID(), relatedContactIds: [bo.id], evidence: [{ label: "x", at: null, code: "email_event" }] }).returning();
      if (!(await trackRadarOpportunityForUser(CLEAN, { source: "opportunity", id: row.id })).ok) throw new Error("the find was not saved");
    }, true],
    ["a project written from mail", () => project(1), true],
    ["one that is finished", () => project(1, "completed"), true],
  ];
  for (const [what, plant, mail] of cases) {
    await reset();
    await plant();
    const [has, said] = [await askMail(CLEAN)(), await told()];
    t.check(`${what}: ${mail ? "none of the AI's words" : "the AI's words"}`, has === mail && said === (mail ? WITHOUT : WITH), `${has} ${said}`);
  }
  // It is still held itself, and what is said of its person with it.
  await reset();
  await drop(await saved([["dormant", "Quiet"]]));
  const [lost] = await db.select().from(contactOpportunities).where(eq(contactOpportunities.userId, CLEAN));
  t.check("one Orbit can't trace is held itself, on an account with no mail", (await heldOpportunityIds(CLEAN, [lost.id])).has(lost.id) && (await mailAbout(CLEAN, [bo.id])).people.has(bo.id));

  // So is a conversation at an event that is gone, and whatever was written about its person since.
  await reset();
  await db.insert(contactBriefs).values({ contactId: bo.id, userId: CLEAN, standing: "Standing", nextStep: "Call" });
  await db.update(contacts).set({ aiSummary: "Described" }).where(eq(contacts.id, bo.id));
  const step = await saved([["dormant", "Quiet"], ["also:brief_next_step", "Next step: Call", 0]]);
  const rests = async () => {
    const [{ id }] = await db.select().from(contactOpportunities).where(eq(contactOpportunities.userId, CLEAN));
    const got = await ask<Row & { interactions: Row[] }>("get_contact", { contactId: bo.id }, "mcp", CLEAN);
    const [one] = await db.select().from(recommendations).where(eq(recommendations.id, step));
    const { shown } = await sharedCards(CLEAN, [one]);
    return JSON.stringify([await askMail(CLEAN)(), got.summary, got.interactions.map((i) => i.summary), shown[0].reasons.length, (await heldOpportunityIds(CLEAN, [id])).has(id)]);
  };
  t.check("a description, its next step and an opportunity saved beside that are told where there is no mail", (await rests()) === '[false,"Described",[],2,false]', await rests());
  await talk({ interactionType: "meeting", source: "event", externalId: `evt:${NOBODY}:x`, aiSummary: "Heldword mixer" });
  t.check("  and all held with a conversation at an event that is gone, which is held itself", (await rests()) === '[false,null,[null],1,true]', await rests());
  await db.delete(contactBriefs).where(eq(contactBriefs.userId, CLEAN));
  await db.update(contacts).set({ aiSummary: null }).where(eq(contacts.id, bo.id));

  await reset();
  await readMail();
  t.check("Orbit's chat has them either way", (await told("chat")) === WITH, await told("chat"));

  console.log("\nOnce mail insights are deleted");
  for (const [what, mark, hadMail, now] of [
    ["an unmarked project, on file beside that mail", null, true, 1],
    ["one written from mail", 1, true, 1],
    ["an unmarked one, on an account that had none", null, false, null],
  ] as const) {
    await reset();
    await db.insert(recommendations).values({ ...hers, ...card(bo.id, [["semantic_match", "Project match (Shed)"]], [line("semantic_match", "contacts", bo.id)]), aiNote: null, aiAngle: null, kind: "ask", score: 8 });
    if (hadMail) await readMail();
    await project(mark);
    await deleteEmailIntelData(CLEAN);
    const [row] = await db.select().from(userProjects).where(eq(userProjects.userId, CLEAN));
    const text = JSON.stringify([await ask("list_radar_cards", {}, "mcp", CLEAN), await ask("list_radar_finds", {}, "mcp", CLEAN), await ask("radar_briefing", {}, "mcp", CLEAN)]);
    t.check(`${what}: marked ${now}`, row.mailInInput === now, String(row.mailInInput));
    t.check(`  it is ${now ? "not named, and none of the AI's words is given" : "named, and the AI's words are given"}`,
      now ? !/Shed|AI \w+/.test(text) && text.includes("something you’re working on") : text.includes("Project match (Shed)") && text.includes("AI why") && text.includes("AI find"), text);
  }

  await reset();
  const cost = async () => { startQueryCount(); const said = await askMail(CLEAN)(); return [said, stopQueryCount()] as const; };
  const signs = async () => { await talk({ source: "capture" }); await event({}); await insertOpportunities(CLEAN, [{ contactId: bo.id, kind: "referral", label: "x" }]); await someone({}); };
  await signs();
  const few = await cost();
  for (let i = 0; i < 5; i++) await signs();
  const many = await cost();
  t.check("asking costs the same however much there is", !few[0] && !many[0] && few[1] === many[1] && few[1] > 0 && few[1] <= 14, `${few} ${many}`);
  const asked = async (tool: string, args: Row = {}) => {
    startQueryCount({ captureText: true });
    await ask(tool, args, "mcp", CLEAN);
    stopQueryCount();
    return capturedQueries().filter((q) => /from "email_events"/.test(q)).length;
  };
  t.check("one answer asks once", (await asked("radar_briefing")) === 1 && (await asked("list_radar_cards")) === 1 && (await asked("list_radar_finds")) === 1);
  // Someone saved from a find, whose card has their next step and the AI's words, as does an opportunity saved from it.
  await db.insert(contactBriefs).values({ contactId: bo.id, userId: CLEAN, standing: "Standing", nextStep: "Call" });
  await db.update(contacts).set({ source: "radar" }).where(eq(contacts.id, bo.id));
  await saved([["dormant", "Quiet"], ["also:brief_next_step", "Next step: Call", 0]]);
  await db.update(recommendations).set({ status: "pending" }).where(eq(recommendations.userId, CLEAN));
  const [inCards, inContact] = [await asked("list_radar_cards"), await asked("get_contact", { contactId: bo.id })];
  t.check("  also where three things in it rest on that", inCards === 1 && inContact === 1, `${inCards} ${inContact}`);
  await reset();
  await db.delete(contactBriefs).where(eq(contactBriefs.userId, CLEAN));
  await db.update(contacts).set({ source: "linkedin" }).where(eq(contacts.id, bo.id));
  await db.update(recommendations).set({ aiNote: null, aiAngle: null }).where(eq(recommendations.userId, CLEAN));
  await db.update(radarOpportunities).set({ why: null }).where(eq(radarOpportunities.userId, CLEAN));
  t.check("  and not at all where nothing rests on it", (await asked("radar_briefing")) === 0);
  await db.update(recommendations).set({ ...AI }).where(eq(recommendations.userId, CLEAN));

  const proto = Object.getPrototypeOf(db) as { selectDistinct: (...args: unknown[]) => unknown };
  const { selectDistinct } = proto;
  proto.selectDistinct = () => { throw new Error("the database is away"); };
  const failed = await ask<Row[]>("list_radar_cards", {}, "mcp", CLEAN).finally(() => { proto.selectDistinct = selectDistinct; });
  t.check("a check that fails counts as mail", failed[0]?.why === "Quiet" && failed[0]?.nextStep === null, JSON.stringify(failed));
}

/** An event Orbit knew, or found in two places at once, can have been filled in from an email. */
async function eventPlaces() {
  console.log("\nWhere an event is");
  const db = await getDb();
  await db.delete(events).where(eq(events.userId, USER));
  const report = (slug: string, source: DiscoveryCandidate["source"], over: Partial<DiscoveryCandidate> = {}): DiscoveryCandidate => ({
    source, sourceRef: `${source}:${slug}`, url: `https://luma.com/${slug}`, platform: null, providerEventId: null, title: slug, startsAt: soon(), endsAt: null,
    timezone: null, location: null, roleHint: null, rsvpHint: "going", attendees: [], evidence: {}, ...over,
  });
  // Through the writer, so a change to what it leaves behind breaks this.
  await recordDiscoveryCandidates(USER, [report("filled", "gcal"), report("calendar", "gcal", { location: "Calendar hall" })]);
  await recordDiscoveryCandidates(USER, [report("filled", "gmail", { location: "Heldword hall" })]);
  await recordDiscoveryCandidates(USER, [report("joined", "gcal"), report("joined", "gmail", { location: "Heldword hall" })]);
  const byHand = async (title: string, alias?: Partial<typeof eventAliases.$inferInsert>) => {
    const [row] = await db.insert(events).values({ userId: USER, title, venue: `${title} hall`, url: "https://x.example", startsAt: soon(), rsvpStatus: "going" }).returning();
    if (alias) await db.insert(eventAliases).values({ userId: USER, kind: "url", value: title, source: "manual", eventId: row.id, ...alias });
  };
  await byHand("Own");
  await byHand("Pasted", {});
  await byHand("Heldword", { source: "gmail" });
  await byHand("Lookalike", { value: "gmail:x" }); // a link, whatever it looks like
  await byHand("Theirs", { userId: OTHER, source: "gmail" });
  await db.update(events).set({ city: "Town" }).where(eq(events.userId, USER));

  const joined = await db.select().from(eventAliases).where(and(eq(eventAliases.userId, USER), eq(eventAliases.value, "gmail:joined")));
  t.check("two reports joined in one go keep the calendar's name on the email's key", joined.length === 1 && joined[0].source === "gcal", JSON.stringify(joined));

  const places = (rows: Row[]) => JSON.stringify(Object.fromEntries(rows.map((r) => [r.title, [r.venue, r.city]] as const).sort(([a], [b]) => (String(a) < String(b) ? -1 : 1))));
  const own = { Lookalike: ["Lookalike hall", "Town"], Own: ["Own hall", "Town"], Pasted: ["Pasted hall", "Town"], Theirs: ["Theirs hall", "Town"], calendar: ["Calendar hall", "Town"] };
  const inOrder = (all: Record<string, unknown>) => JSON.stringify(Object.fromEntries(Object.entries(all).sort(([a], [b]) => (a < b ? -1 : 1))));
  const listed = await ask<Row[]>("list_events", { limit: 20 });
  t.check("list_events leaves out where an event is once an email has reported it", places(listed) === inOrder({ ...own, Heldword: [null, null], filled: [null, null], joined: [null, null] }), places(listed));
  t.check("  keeps its title and date, and counts nothing", listed.length === 8 && listed.every((e) => e.title && e.date), JSON.stringify(listed).slice(0, 400));
  const inChat = await ask<Row[]>("list_events", { limit: 20 }, "chat");
  const whole = inOrder({ ...own, Heldword: ["Heldword hall", "Town"], filled: ["Heldword hall", "Town"], joined: ["Heldword hall", "Town"] });
  t.check("  Orbit's chat still reads it", places(inChat) === whole, places(inChat));

  const rows = await listEventsForUser(USER);
  const linked = async (surface: ToolSurface) => (await placesFor(surface, USER, rows)).filter((e) => e.url).map((e) => e.title).sort().join();
  t.check("a link goes with the place", (await linked("mcp")) === "Lookalike,Own,Pasted,Theirs,calendar", await linked("mcp"));
  t.check("  and stays in Orbit's chat", (await linked("chat")).split(",").length === 8, await linked("chat"));
  t.check("no events, no answer", (await placesFor("mcp", USER, [])).length === 0);
}

async function mailReminders() {
  console.log("\nReminders");
  const db = await getDb();
  await db.delete(reminders).where(eq(reminders.userId, USER));
  const talk = await conversation(USER, ada, {});
  // The shape the mail reminder has, and that shape with one thing changed.
  const mail = { createdBy: "ai", reminderType: "ai_suggested", origin: "implied", itemHash: "h" } as const;
  const shapes: Array<Partial<typeof reminders.$inferInsert>> = [
    mail, { ...mail, createdBy: "user" }, { ...mail, reminderType: "capture" }, { ...mail, origin: "explicit" },
    { ...mail, itemHash: null }, { ...mail, itemHash: "" }, { ...mail, sourceInteractionId: talk }, {},
  ];
  const rows = await db
    .insert(reminders)
    .values(shapes.map((shape, i) => ({ userId: USER, contactId: ada, title: `Heldword ${i}`, description: "Heldword too", dueDate: soon(), reminderType: "manual", ...shape, ...(shape.itemHash ? { itemHash: `h${i}` } : {}) }) as typeof reminders.$inferInsert))
    .returning();
  const read = await db.select({ id: reminders.id, held: sql<boolean>`${mailReminderSql}` }).from(reminders).where(eq(reminders.userId, USER));
  const inSql = new Map(read.map((r) => [r.id, r.held]));
  rows.forEach((row, i) => t.check(`shape ${i}: the database and the rule agree`, inSql.get(row.id) === isMailReminder(row), `${inSql.get(row.id)} ${isMailReminder(row)}`));
  t.check("one of them is from mail", rows.filter(isMailReminder).length === 1);

  const [mailOne, second] = rows;
  const [first, own, gone] = await sharedReminders(USER, [
    { reminderId: mailOne.id, title: "x", description: "x" }, { reminderId: second.id, title: "x", description: "x" }, { reminderId: NOBODY, title: "x", description: "x" },
  ], (r) => r.reminderId);
  t.check("sharedReminders: the mail one, one of the person's, one that is gone", [first, own, gone].map((r) => `${r.title}|${r.description}`).join() === "A reminder from an email|null,x|x,A reminder from an email|null");

  const search = async (query: string, surface: ToolSurface) => (await ask<Row[]>("list_reminders", { view: "upcoming", query }, surface)).length;
  t.check("a word search doesn't match the hidden title", (await search("heldword 0", "mcp")) === 0 && (await search("heldword 0", "chat")) === 1);
  t.check("nor the hidden description", (await search("heldword too", "mcp")) === shapes.length - 1 && (await search("heldword too", "chat")) === shapes.length);
  t.check("the person's name still matches", (await search("ada", "mcp")) === shapes.length);
}

/** Why a find fits is the AI's, and saving the find copies it into a contact's notes or a reminder. */
async function savedReasons() {
  console.log("\nA find's reason, once the find is saved");
  await clear();
  const db = await getDb();
  await ensureUserSettings(CLEAN);
  const find = async (kind: "person" | "program", title: string, why: string | null, over: Partial<typeof radarOpportunities.$inferInsert> = {}) =>
    (await db.insert(radarOpportunities).values({ userId: CLEAN, kind, title, why, url: "https://x.example/find", dedupeKey: randomUUID(), expiresAt: soon(), ...over }).returning())[0].id;
  const save = async (id: string) => {
    const saved = await saveOpportunityForUser(CLEAN, id);
    if (!saved.ok) throw new Error(saved.message);
    return saved.contactId ?? "";
  };
  const PAINTS = "AI reason: she paints sails";
  const KITES = "AI reason: they fund kites";
  const LONGER = `${KITES} and boats`;
  const [ACCENT, CLEANED] = ["AI reason: a cafe\u0301 for\u200b makers", "AI reason: a caf\u00e9 for makers"];
  const saved = await save(await find("person", "Cora Lane", PAINTS));
  const tracked = await trackRadarOpportunityForUser(CLEAN, { source: "opportunity", id: await find("person", "Dov Marsh", ` ${KITES} `) });
  const unclean = await save(await find("person", "Edda Moss", ACCENT));
  await find("person", "Someone else", LONGER, { status: "dismissed" });
  await find("person", "No reason", " ");
  await find("person", "Not theirs", "Words of the owner's", { userId: OTHER });
  await find("person", "One word", "Founder");
  await find("person", "A number", "Top 5");
  await find("person", "Marks at both ends", "(AI) reason: does she sail? Yes.");
  await find("person", "An accent", "\u00c9ric Mor\u00e9");
  // The accent that makes this a longer name has no letter of its own.
  await find("person", "A loose accent", "Ad\u1ecd");
  await save(await find("program", "Sail grant", KITES));
  await save(await find("program", "Cafe grant", ACCENT, { url: null }));
  await db.insert(reminders).values([
    { userId: CLEAN, title: "Own", description: "Bring\n\n\n\nthe kite ", dueDate: soon(), reminderType: "manual" },
    { userId: CLEAN, title: "Read in mail", description: "Heldword", dueDate: soon(), reminderType: "ai_suggested", createdBy: "ai", origin: "implied", itemHash: "h" },
  ]);
  const someone = async (notes: string | null) => (await db.insert(contacts).values({ userId: CLEAN, fullName: "Fay", notes }).returning())[0].id;
  const around = await someone(null);
  await updateContactForUser(CLEAN, around, { notes: `Met at the fair.\n\n${PAINTS}\n\nCall in May.` }, { skipRevalidate: true, skipEmbedding: true, skipSummary: true });
  const [clean, blank, bare] = [await someone("  Mine\n\n\n\nalone "), await someone("  "), await someone(null)];

  // [what, whose notes, as they are stored, as they are told on an account with mail]
  const notes: Array<[what: string, id: string, stored: string | null, told: string | null]> = [
    ["saved as a contact", saved, PAINTS, null],
    ["tracked as one", tracked.ok ? (tracked.contactId ?? "") : "", ` ${KITES} `, null],
    ["written with marks that saving takes out", unclean, CLEANED, null],
    ["with the owner's words around it", around, `Met at the fair.\n\n${PAINTS}\n\nCall in May.`, "Met at the fair.\n\nCall in May."],
    ["in the middle of a line, twice", await someone(`Orbit said "${PAINTS}", and ${PAINTS}!`), `Orbit said "${PAINTS}", and ${PAINTS}!`, 'Orbit said "", and !'],
    ["one that starts like another", await someone(LONGER), LONGER, null],
    ["two of them", await someone(`${LONGER}\n${PAINTS}\nMine`), `${LONGER}\n${PAINTS}\nMine`, "Mine"],
    ["after more than an answer has room for", await someone(`${"x".repeat(1989)} ${PAINTS}`), `${"x".repeat(1989)} ${PAINTS}`.slice(0, 2000), "x".repeat(1989)],
    ["an edited copy, which can't be told", await someone("AI reason: she paints"), "AI reason: she paints", "AI reason: she paints"],
    ["with a reason of one word, and longer words it is in", await someone("Founder of Founders Fund. CoFounder, non-Founder, Founder's dinner, Founder-led. Top 50, Top 5! (Founder)"),
      "Founder of Founders Fund. CoFounder, non-Founder, Founder's dinner, Founder-led. Top 50, Top 5! (Founder)", "of Founders Fund. CoFounder, non-Founder, Founder's dinner, Founder-led. Top 50, ! ()"],
    ["with one that no word begins or ends, close up against others", await someone("Mine(AI) reason: does she sail? Yes.Call her"), "Mine(AI) reason: does she sail? Yes.Call her", "MineCall her"],
    ["with one that is a name with accents, and longer names", await someone("\u00c9ric Mor\u00e9 and \u00c9ric Mor\u00e9\u00e8s, Fr\u00e9d\u00c9ric Mor\u00e9, Ad\u1ecd\u0301la"),
      "\u00c9ric Mor\u00e9 and \u00c9ric Mor\u00e9\u00e8s, Fr\u00e9d\u00c9ric Mor\u00e9, Ad\u1ecd\u0301la", "and \u00c9ric Mor\u00e9\u00e8s, Fr\u00e9d\u00c9ric Mor\u00e9, Ad\u1ecd\u0301la"],
    ["another account's reason", await someone("Words of the owner's"), "Words of the owner's", "Words of the owner's"],
    ["the owner's notes, with room around them", clean, "  Mine\n\n\n\nalone ", "  Mine\n\n\n\nalone "],
    ["blank notes", blank, "  ", "  "],
    ["no notes", bare, null, null],
  ];
  // Descriptions from before the marks, when the notes went into the prompt as they stood.
  const described = async (id: string, mailFree: number | null = null) => {
    await db.update(contacts).set({ company: "Kiteco", aiSummary: `Told ${PAINTS}`, keyFacts: [PAINTS] }).where(eq(contacts.id, id));
    await db.insert(contactBriefs).values({ contactId: id, userId: CLEAN, standing: `Stands ${PAINTS}`, nextStep: PAINTS, mailFree });
    return id;
  };
  const fromRadar = async (notes: string | null) => (await db.insert(contacts).values({ userId: CLEAN, fullName: "Gil", notes, source: "radar" }).returning())[0].id;
  // [what, whose, whether it is held on an account with mail]
  const descriptions: Array<[what: string, id: string, held: boolean]> = [
    ["someone saved from a find", await described(saved), true],
    ["someone tracked from one", await described(tracked.ok ? (tracked.contactId ?? "") : ""), true],
    ["one whose notes the owner has written over since", await described(await fromRadar("Mine")), true],
    ["one whose notes the owner has emptied", await described(await fromRadar(null)), true],
    ["someone Orbit knew, with a reason in their notes", await described(around), true],
    ["the same, written again since", await described(await someone(PAINTS), 1), false],
    ["someone saved from a find, written again since", await described(await fromRadar(PAINTS), 1), false],
    ["someone with only the owner's notes", await described(await someone("Mine")), false],
    ["someone whose notes hold a reason's word inside another", await described(await someone("Founders Fund")), false],
    ["someone with another account's reason", await described(await someone("Words of the owner's")), false],
    ["someone with no notes", await described(await someone(null)), false],
  ];
  const grant = { "Apply: Sail grant": [`${KITES}\nhttps://x.example/find`, "https://x.example/find"], "Apply: Cafe grant": [CLEANED, null], Own: ["Bring\n\n\n\nthe kite ", "Bring\n\n\n\nthe kite "] } as const;
  const judge = async (mail: boolean, surface: ToolSurface = "mcp") => {
    const cut = mail && surface === "mcp";
    const where = `${surface === "chat" ? "Orbit's chat" : "an assistant"}, with ${mail ? "some" : "no"} mail`;
    for (const [what, id, stored, told] of notes) {
      const got = (await ask<{ notes: string | null }>("get_contact", { contactId: id }, surface, CLEAN)).notes;
      const whole = surface === "chat" && stored?.startsWith("xx") ? `${"x".repeat(1989)} ${PAINTS}` : stored;
      t.check(`${where}: notes ${what}`, got === (cut ? told : whole), JSON.stringify(got)?.slice(-120));
    }
    const found = await ask<Array<{ id: string; summary: string | null }>>("search_contacts", { query: "Kiteco", limit: 25 }, surface, CLEAN);
    for (const [what, id, held] of descriptions) {
      const one = await ask<{ summary: string | null }>("get_contact", { contactId: id }, surface, CLEAN);
      const dossier = await ask<{ contact: { aiSummary: string | null; keyFacts: string[] }; brief: { standing: string } | null }>("get_dossier", { contactId: id }, surface, CLEAN);
      const got = [one.summary, found.find((r) => r.id === id)?.summary, dossier.contact.aiSummary, dossier.brief?.standing ?? null, dossier.contact.keyFacts];
      const whole = [`Told ${PAINTS}`, `Told ${PAINTS}`, `Told ${PAINTS}`, `Stands ${PAINTS}`, [PAINTS]];
      t.check(`${where}: the description of ${what}${cut && held ? ", held" : ""}`, JSON.stringify(got) === JSON.stringify(cut && held ? [null, null, null, null, []] : whole), JSON.stringify(got));
    }
    const listed = await ask<Row[]>("list_reminders", { view: "upcoming" }, surface, CLEAN);
    const { items } = await ask<{ items: Row[] }>("what_needs_attention", { limit: 15 }, surface, CLEAN);
    for (const [title, [stored, told]] of Object.entries(grant)) {
      const [one, item] = [listed.find((r) => r.title === title), items.find((r) => r.title === title)];
      t.check(`  the reminder "${title}", in both lists`, one?.description === (cut ? told : stored) && item?.detail === (cut ? told : stored) && Boolean(one?.dueDate && item?.due), JSON.stringify([one, item]));
    }
    return JSON.stringify([listed, items]);
  };
  // The reminder read in mail is a sign of it by itself.
  t.check("one read in mail is still replaced whole", !(await judge(true)).includes("Heldword"));
  await judge(true, "chat");

  // One with no mark is looked at for a reason as well, which `smoke-contact-brief.ts` counts.
  await db.insert(contactBriefs).values({ contactId: clean, userId: CLEAN, standing: "x", mailFree: 1 });
  const reads = async (what: string, tool: string, args: Row) => {
    startQueryCount({ captureText: true });
    await ask(tool, args, "mcp", CLEAN);
    stopQueryCount();
    return capturedQueries().filter((q) => q.includes(what)).length;
  };
  const asks = async (tool: string, args: Row) => [await reads('"why" from "radar_opportunities"', tool, args), await reads('from "email_events"', tool, args)].join();
  t.check("the reasons are read once an answer, and mail is asked about once", (await asks("list_reminders", { view: "upcoming" })) === "1,1" && (await asks("get_contact", { contactId: saved })) === "1,1", `${await asks("list_reminders", { view: "upcoming" })} ${await asks("get_contact", { contactId: saved })}`);
  t.check("  not about mail where none is found", (await asks("get_contact", { contactId: clean })) === "1,0", await asks("get_contact", { contactId: clean }));
  t.check("  and nothing where there is no text", (await asks("get_contact", { contactId: bare })) === "0,0" && (await asks("get_contact", { contactId: blank })) === "0,0", `${await asks("get_contact", { contactId: bare })} ${await asks("get_contact", { contactId: blank })}`);

  await db.delete(reminders).where(and(eq(reminders.userId, CLEAN), eq(reminders.title, "Read in mail")));
  t.check("without it the account has none", !(await askMail(CLEAN)()));
  await judge(false);
}

async function people() {
  const db = await getDb();
  const signature = { company: { s: "signature" as const, at: "2026-01-01T00:00:00.000Z" } };
  const rows = await db
    .insert(contacts)
    .values([
      { userId: USER, fullName: "Ada", company: "Acme", source: "linkedin" },
      { userId: USER, fullName: "Sam", company: "Heldco", source: "linkedin", fieldSources: signature },
    ])
    .returning();
  [ada, sam] = rows.map((r) => r.id);
}

async function main() {
  await clear();
  await people();
  await cardLines();
  await projectLines();
  await connectLines();
  await savedOpportunities();
  await tools();
  await recruiterDetails();
  await cardWords();
  await sentLines();
  await accountMail();
  await eventPlaces();
  await mailReminders();
  await savedReasons();
  await clear();
  t.done("Assistant card checks");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
