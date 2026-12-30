/**
 * Which Radar cards Claude and ChatGPT may see. A card repeats words from rows Orbit read, and
 * some of those rows came out of a mailbox, so every line is checked against the row it rests on.
 * The rows are named by the card's own proofs and read with one query per table for a whole list.
 * A lead line whose row can't be found holds the card. Any other line is left out instead, since a
 * card keeps only two proofs. A line from mail, or a proof that fails, always holds it.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { actionItems, aiSuggestions, contactBriefs, contactCareerMoves, contactExperiences, contacts, eventAliases, eventAttendees, events, interactions, memoryChunks, userProjects, userSettings } from "@/db/schema";
import { cardTouchesMail, isMailReport, isPassageSource, loggedEventId, mayNameEvent, mayQuote, sharedFields, sharedJobMove, sharedJobSignal, type ConversationRow } from "@/lib/assistants/share-rules";
import { jobChangeSentence } from "@/lib/contact-profile-format";
import { isUuid } from "@/lib/input/ids";
import { JOB_SIGNAL_SUGGESTION_TYPE } from "@/lib/jobs/matcher";
import type { MemorySourceKind } from "@/lib/memory-chunks";
import { ALIGNS_WITH, FOCUS_TAG, leadReason, NO_PROJECT, PROJECT_LINE, PROJECT_TAG, type RadarAiNote, type RadarEvidence, type RadarProofTable, type RadarReason } from "@/lib/radar/types";

export type RadarCard = {
  contactId: string;
  reasons: RadarReason[];
  evidence: RadarEvidence[];
  aiNote?: RadarAiNote | null;
  aiAngle?: string | null;
};

/** What a line's words rest on, with how many of the card's proofs each such line has to have. */
const PROOFS_NEEDED = {
  /** Counts, dates and Orbit's own words, whatever row is behind them. */
  fixed: 0,
  /** Words that may always be shared: public posts and mentions, and the LinkedIn deep read. */
  shared: 0,
  /** Fixed words. Only the proof under them repeats the conversation. */
  meeting: 0,
  task: 1,
  event: 1,
  guest: 1,
  opportunity: 1,
  passage: 1,
  /** One passage about each of two people. */
  two_passages: 2,
  opening: 1,
  move: 1,
  path: 1,
  /** Where the person works, checked against where they may be shown to work. */
  company: 0,
  /** One of the person's projects, named only while none of them may hold mail. */
  project: 0,
  /** The person's description. The line goes with it. */
  description: 0,
  mail: 0,
} as const;
type LineRests = keyof typeof PROOFS_NEEDED;

/**
 * Every reason `radar/score.ts` can write. One that isn't here holds its card, and
 * `share-cards.test.ts` fails until a new one is added.
 */
export const CARD_LINES: Record<string, LineRests> = {
  upcoming_meeting: "meeting",
  event_upcoming: "event",
  post_event: "event",
  event_leverage: "guest",
  action_item_open: "task",
  opportunity_due: "opportunity",
  opportunity_overdue: "opportunity",
  open_opportunity: "opportunity",
  semantic_match: "passage",
  connect_introduce: "two_passages",
  connect_ask: "two_passages",
  connect_share: "two_passages",
  job_posting: "opening",
  job_change: "move",
  job_change_left: "move",
  warm_path: "path",
  target_company: "company",
  open_thread: "shared",
  social_post: "shared",
  public_mention: "shared",
  met_recently: "fixed",
  inbound_unanswered: "fixed",
  linkedin_thread_quiet: "fixed",
  dormant: "fixed", // may repeat the rhythm the person set themselves
  tier: "fixed",
  priority: "fixed",
  stated_close: "fixed",
  goal_match: "fixed",
  focus_match: "fixed",
  semantic_fit: "fixed",
  steering_match: "fixed",
  touched_recently: "fixed",
  dismissed_recently: "fixed",
  already_scheduled: "fixed",
  email_prep: "mail",
  email_followup: "mail",
  email_job: "mail",
  email_process: "mail",
  email_news: "mail",
  email_event: "mail",
  project_match: "project",
  brief_next_step: "description",
};

/** The reason for the person's next best card, told as one extra line on this one. */
const isAlso = (code: string) => code.startsWith("also:");
const plainCode = (code: string) => (isAlso(code) ? code.slice("also:".length) : code);
const restsOn = (code: string): LineRests | undefined => (Object.hasOwn(CARD_LINES, plainCode(code)) ? CARD_LINES[plainCode(code)] : undefined);

/* ---------------------------------------------------------------- the rows ----- */

/** The events among these that may be named: this account's own, and not found in its mailbox. */
export async function nameableEvents(userId: string, ids: readonly (string | null)[]): Promise<Set<string>> {
  const asked = [...new Set(ids.filter(isUuid))];
  if (!asked.length) return new Set();
  const db = await getDb();
  const rows = await db
    .select({ id: events.id, discoveredVia: events.discoveredVia })
    .from(events)
    .where(and(eq(events.userId, userId), inArray(events.id, asked)));
  return new Set(rows.filter((r) => mayNameEvent(r.discoveredVia)).map((r) => r.id));
}

/** The events among these that an email has reported, so where they are may be that email's words. */
export async function mailReportedEvents(userId: string, ids: readonly string[]): Promise<Set<string | null>> {
  if (!ids.length) return new Set();
  const db = await getDb();
  const rows = await db
    .select({ eventId: eventAliases.eventId, kind: eventAliases.kind, value: eventAliases.value, source: eventAliases.source })
    .from(eventAliases)
    .where(and(eq(eventAliases.userId, userId), inArray(eventAliases.eventId, [...ids])));
  return new Set(rows.filter(isMailReport).map((r) => r.eventId));
}

type Conversation = Omit<ConversationRow, "aiSummary"> & { id: string; hasNotes: boolean };

export async function conversationsOf(userId: string, ids: readonly (string | null)[]): Promise<Conversation[]> {
  const asked = [...new Set(ids.filter(isUuid))];
  if (!asked.length) return [];
  const db = await getDb();
  return db
    .select({
      id: interactions.id,
      interactionType: interactions.interactionType,
      source: interactions.source,
      direction: interactions.direction,
      externalId: interactions.externalId,
      hasNotes: sql<boolean>`coalesce(${interactions.rawNotes}, '') <> ''`,
    })
    .from(interactions)
    .where(and(eq(interactions.userId, userId), inArray(interactions.id, asked)));
}

/** `mayQuote`, and the event the conversation is named after may be named too. */
export function mayRepeat(row: Omit<ConversationRow, "aiSummary">, nameable: ReadonlySet<string>): boolean {
  const event = loggedEventId(row);
  return mayQuote(row) && (event === null || nameable.has(event));
}

/** What a stored passage was cut from. `null` means its conversation decides. */
const PASSAGE_IS_SHARED: Record<MemorySourceKind, boolean | null> = { interaction: null, note_batch: true, brief: false, email_event: false };

/** Whether any project was, or may have been, written from mail. One that isn't active counts: a card can still name it. */
export async function hasHeldProjects(userId: string): Promise<boolean> {
  const db = await getDb();
  const rows = await db
    .select({ id: userProjects.id })
    .from(userProjects)
    .where(and(eq(userProjects.userId, userId), sql`${userProjects.mailInInput} is distinct from 0`))
    .limit(1);
  return rows.length > 0;
}

type ProjectNames = { titles: ReadonlySet<string>; words: ReadonlySet<string> };

/**
 * What a line may say of the person's projects: nothing while any is held. After that only what
 * the projects say now, because a card outlives the title and topics a run has since replaced.
 */
async function projectNames(userId: string): Promise<ProjectNames> {
  if (await hasHeldProjects(userId)) return { titles: new Set(), words: new Set() };
  const db = await getDb();
  const [projects, settings] = await Promise.all([
    db.select({ title: userProjects.title, topics: userProjects.topics }).from(userProjects).where(and(eq(userProjects.userId, userId), eq(userProjects.mailInInput, 0))),
    // The scorer lists the topics the person set for Radar among a project's.
    db.select({ steering: userSettings.radarSteering }).from(userSettings).where(eq(userSettings.userId, userId)),
  ]);
  return {
    titles: new Set(projects.map((p) => p.title)),
    words: new Set([...projects.flatMap((p) => [p.title, ...p.title.toLowerCase().split(/\s+/), ...p.topics]), ...settings.flatMap((s) => s.steering?.topics ?? [])]),
  };
}

/** The next step these people's descriptions give now, in the scorer's words, where it may be shared. */
async function nextStepLines(userId: string, contactIds: string[], held: CardQuestions["heldDescriptions"]): Promise<Map<string, string>> {
  const back = await held(contactIds);
  const clear = contactIds.filter((id) => isUuid(id) && !back.has(id));
  if (!clear.length) return new Map();
  const db = await getDb();
  const rows = await db
    .select({ id: contactBriefs.contactId, line: sql<string>`'Next step: ' || left(${contactBriefs.nextStep}, 160)` })
    .from(contactBriefs)
    .where(and(eq(contactBriefs.userId, userId), inArray(contactBriefs.contactId, clear)));
  return new Map(rows.map((r) => [r.id, r.line]));
}

/** What judging a card asks about the account. Passed in, because each answer can rest on cards in turn. */
export type CardQuestions = {
  /** Which of these opportunities are held: one can have been saved from a card. */
  heldOpportunities: (ids: string[]) => Promise<ReadonlySet<string>>;
  /** Which of these people's descriptions are held. */
  heldDescriptions: (contactIds: string[]) => Promise<ReadonlySet<string>>;
  /** Whether there is any mail on the account at all. */
  hasMail: () => Promise<boolean>;
};

/** What the cards' proofs name: for each table, the rows whose words may be repeated. */
async function readRows(userId: string, cards: readonly RadarCard[], ask: CardQuestions) {
  const db = await getDb();
  const named = (table: RadarProofTable) => [
    ...new Set(cards.flatMap((c) => c.evidence.flatMap(({ proof }) => (proof && proof.type !== "url" && proof.table === table && isUuid(proof.id) ? [proof.id] : [])))),
  ];
  const read = async <T>(ids: string[], query: (ids: string[]) => Promise<T[]>) => (ids.length ? query(ids) : []);
  const opportunityIds = named("contact_opportunities");
  const described = [...new Set(cards.filter((c) => c.reasons.some((r) => restsOn(r.code) === "description")).map((c) => c.contactId))];
  const NONE: ReadonlySet<string> = new Set();

  const [tasks, passages, guests, openings, moves, jobs, people, heldSaved, nextSteps, projects, hasMail] = await Promise.all([
    read(named("action_items"), (ids) =>
      db.select({ id: actionItems.id, from: actionItems.interactionId }).from(actionItems).where(and(eq(actionItems.userId, userId), inArray(actionItems.id, ids)))
    ),
    read(named("memory_chunks"), (ids) =>
      db
        .select({ id: memoryChunks.id, kind: memoryChunks.sourceKind, from: memoryChunks.sourceId })
        .from(memoryChunks)
        .where(and(eq(memoryChunks.userId, userId), inArray(memoryChunks.id, ids)))
    ),
    read(named("event_attendees"), (ids) =>
      db.select({ id: eventAttendees.id, eventId: eventAttendees.eventId }).from(eventAttendees).where(and(eq(eventAttendees.userId, userId), inArray(eventAttendees.id, ids)))
    ),
    read(named("ai_suggestions"), (ids) =>
      db
        .select({ id: aiSuggestions.id, type: aiSuggestions.suggestionType, title: aiSuggestions.title, body: aiSuggestions.description })
        .from(aiSuggestions)
        .where(and(eq(aiSuggestions.userId, userId), inArray(aiSuggestions.id, ids)))
    ),
    read(named("contact_career_moves"), (ids) => db.select().from(contactCareerMoves).where(and(eq(contactCareerMoves.userId, userId), inArray(contactCareerMoves.id, ids)))),
    read(named("contact_experiences"), (ids) =>
      db.select({ id: contactExperiences.id }).from(contactExperiences).where(and(eq(contactExperiences.userId, userId), inArray(contactExperiences.id, ids)))
    ),
    read([...new Set(cards.map((c) => c.contactId).filter(isUuid))], (ids) =>
      db
        .select({ id: contacts.id, name: contacts.fullName, company: contacts.company, source: contacts.source, fieldSources: contacts.fieldSources })
        .from(contacts)
        .where(and(eq(contacts.userId, userId), inArray(contacts.id, ids)))
    ),
    opportunityIds.length ? ask.heldOpportunities(opportunityIds) : NONE,
    described.length ? nextStepLines(userId, described, ask.heldDescriptions) : new Map<string, string>(),
    cards.some((c) => c.reasons.some(mayNameProject)) ? projectNames(userId) : { titles: NONE, words: NONE },
    cards.some((c) => c.aiNote || c.aiAngle) ? ask.hasMail() : true,
  ]);
  const conversations = await conversationsOf(userId, [
    ...named("interactions"),
    ...tasks.map((t) => t.from),
    ...passages.flatMap((p) => (p.kind === "interaction" ? [p.from] : [])),
  ]);
  const nameable = await nameableEvents(userId, [...named("events"), ...guests.map((g) => g.eventId), ...conversations.map(loggedEventId)]);

  const repeatable = conversations.filter((c) => mayRepeat(c, nameable));
  const quotable = new Set(repeatable.map((c) => c.id));
  // A passage is cut from a conversation's notes, and a calendar entry's notes are its invite.
  const citable = new Set(repeatable.filter((c) => isPassageSource(c) || !c.hasNotes).map((c) => c.id));
  const idsOf = <T extends { id: string }>(rows: readonly T[], may: (row: T) => boolean) => new Set(rows.filter(may).map((r) => r.id));
  return {
    conversations: quotable,
    tasks: idsOf(tasks, (t) => quotable.has(t.from)),
    passages: idsOf(passages, (p) => PASSAGE_IS_SHARED[p.kind] ?? (p.kind === "interaction" && citable.has(p.from))),
    events: nameable,
    guests: idsOf(guests, (g) => nameable.has(g.eventId)),
    opportunities: new Set(opportunityIds.filter((id) => !heldSaved.has(id))),
    openings: new Map(openings.filter((o) => o.type === JOB_SIGNAL_SUGGESTION_TYPE).map((o) => [o.id, o])),
    moves: new Map(moves.map((m) => [m.id, m])),
    jobs: idsOf(jobs, () => true),
    people: new Map(people.map((p) => [p.id, sharedFields(p)])),
    nextSteps,
    projects,
    hasMail,
  };
}
type Rows = Awaited<ReturnType<typeof readRows>>;

/* --------------------------------------------------------------- the lines ----- */

/** Tables whose words may always be shared, for a line that quotes them. */
const SHARED_QUOTES: ReadonlySet<RadarProofTable> = new Set<RadarProofTable>(["relationship_digests", "contact_signals"]);

function proofClears(evidence: RadarEvidence, card: RadarCard, rows: Rows): boolean {
  const rests = evidence.code === undefined ? undefined : restsOn(evidence.code);
  const { proof } = evidence;
  const from = (table: RadarProofTable, ids: { has(id: string): boolean }) => proof !== undefined && proof.type !== "url" && proof.table === table && ids.has(proof.id);
  switch (rests) {
    case "fixed":
      return proof?.type !== "quote";
    case "shared":
      return proof?.type !== "quote" || SHARED_QUOTES.has(proof.table);
    case "meeting":
      return from("interactions", rows.conversations);
    case "task":
      return from("action_items", rows.tasks);
    case "event":
      return from("events", rows.events);
    case "guest":
      return from("event_attendees", rows.guests);
    case "opportunity":
      return from("contact_opportunities", rows.opportunities);
    case "passage":
      // Without a passage it quotes the LinkedIn deep read, or names only the person's record.
      if (proof?.type === "quote" && proof.table === "relationship_digests") return true;
      if (proof?.type === "record" && proof.table === "contacts") return true;
      return from("memory_chunks", rows.passages);
    case "two_passages":
      return from("memory_chunks", rows.passages);
    case "opening": {
      const opening = proof && proof.type !== "url" && proof.table === "ai_suggestions" ? rows.openings.get(proof.id) : undefined;
      const person = rows.people.get(card.contactId);
      return Boolean(opening && person && sharedJobSignal(opening, person).title === opening.title);
    }
    case "move":
      return from("contact_career_moves", rows.moves);
    case "path":
      // A move that names no employer borrows the one on the person's record.
      if (proof?.type === "record" && proof.table === "contact_career_moves") return Boolean(rows.moves.get(proof.id)?.toOrg);
      return from("contact_experiences", rows.jobs);
    default:
      return false;
  }
}

/** `score.ts` cuts an event line here, which can cut the company's name. */
const LINE_MAX = 200;
const AT_TARGET = " — works at target org ";

/** Whether the employer a line names is the one the person may be shown to have. */
function companyClears(label: string, rests: LineRests, person: { company: string | null } | undefined): boolean {
  const shown = person?.company;
  if (rests === "company") return label === "At a company on your target list" || (Boolean(shown) && label === `Works at ${shown}, on your target list`);
  const at = rests === "guest" ? label.lastIndexOf(AT_TARGET) : -1;
  if (at < 0) return true;
  const named = label.slice(at + AT_TARGET.length);
  return Boolean(shown) && (named === shown || (label.length === LINE_MAX && shown!.startsWith(named)));
}

/** The lines that can name a project: its own, and two whose proof is about something else. */
const PROJECT_CODES: ReadonlySet<string> = new Set(["project_match", "semantic_match", "event_leverage"]);
const mayNameProject = ({ code }: RadarReason) => PROJECT_CODES.has(plainCode(code));
/** Said of a match in place of the project's name and topics, much as `goal_match` says it. */
const SOME_PROJECT = "Matches something you’re working on";

/** A line without the project it names, unless every word it has of one may be shared. */
function withoutProject(reason: RadarReason, { titles, words }: ProjectNames): string {
  const { label } = reason;
  switch (plainCode(reason.code)) {
    case "project_match":
      return label.startsWith(PROJECT_LINE) && titles.has(label.slice(PROJECT_LINE.length)) ? label : SOME_PROJECT;
    case "semantic_match": {
      if (label.startsWith(FOCUS_TAG)) return label;
      const title = [...titles].find((t) => label === `${PROJECT_TAG}${t})` || label.startsWith(`${PROJECT_TAG}${t}): `));
      const matched = title === undefined ? undefined : label.slice(`${PROJECT_TAG}${title}): `.length);
      return matched !== undefined && (!matched || matched.split(", ").every((word) => words.has(word))) ? label : SOME_PROJECT;
    }
    case "event_leverage": {
      const at = label.indexOf(ALIGNS_WITH);
      const named = label.slice(at + ALIGNS_WITH.length);
      return at < 0 || titles.has(named) ? label : `${label.slice(0, at)}${ALIGNS_WITH}${NO_PROJECT}`;
    }
    default:
      return label;
  }
}

/** One line of a card in words that may be shared, or null. */
function sharedLine(card: RadarCard, reason: RadarReason, rows: Rows): RadarReason | null {
  const rests = restsOn(reason.code);
  if (!rests || rests === "mail" || !companyClears(reason.label, rests, rows.people.get(card.contactId))) return null;
  // A card outlives the description it was scored with, so the line has to be what that says now.
  if (rests === "description" && rows.nextSteps.get(card.contactId) !== reason.label) return null;
  // A proof names its line's code, not the line. So with several lines of one code, any of them,
  // the lead too, can be the one whose proof was cut: they clear together or not at all.
  const alike = card.reasons.filter((r) => r.code === reason.code);
  const proofs = card.evidence.filter((e) => e.code === reason.code);
  if (proofs.length < PROOFS_NEEDED[rests] * alike.length) return null;
  if (mayNameProject(reason)) return { ...reason, label: withoutProject(reason, rows.projects) };
  if (rests !== "move") return reason;
  // Said again from the move itself: the stored line can name the job they left.
  const proof = proofs[alike.indexOf(reason)].proof;
  const move = proof && proof.type !== "url" ? rows.moves.get(proof.id) : undefined;
  const label = move ? sharedJobMove(jobChangeSentence(move)) : null;
  return label ? { ...reason, label } : null;
}

/** The card as it may be shared, or null when a line on it may not be. */
function sharedCard<T extends RadarCard>(card: T, rows: Rows): T | null {
  if (cardTouchesMail(card) || !card.evidence.every((e) => proofClears(e, card, rows))) return null;
  const lead = leadReason(card.reasons);
  const isNeeded = (reason: RadarReason) => (lead ? reason === lead : !isAlso(reason.code));
  const lines = card.reasons.map((reason) => sharedLine(card, reason, rows));
  if (lines.some((line, i) => !line && isNeeded(card.reasons[i]))) return null;
  const shared = { ...card, reasons: lines.filter((line) => line !== null) };
  // The AI wrote from the stored lines, so it can repeat what one that changed or went had said. It
  // wrote about many people at once too, so on an account with mail its words can be anyone's.
  return !rows.hasMail && lines.every((line, i) => line?.label === card.reasons[i].label) ? shared : { ...shared, aiNote: null, aiAngle: null };
}

/** Each card as it may be shared, or null, in the order given. */
export async function judgeCards<T extends RadarCard>(userId: string, cards: readonly T[], ask: CardQuestions): Promise<Array<T | null>> {
  if (!cards.length) return [];
  const rows = await readRows(userId, cards, ask);
  return cards.map((card) => sharedCard(card, rows));
}
