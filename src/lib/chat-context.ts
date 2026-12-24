import { listMemories } from "@/lib/chat-memory";
import { audienceRole, audienceTerms, recentProject, strategyPlan, useHybridOrder, expertiseTerms, complementaryExperts, quickPlanEnabled, disciplineHints, evidenceFirst, focusEnabled, balancedEnabled, balancedExpertise } from "./strategy";
import { strategyContext } from "./strategy-store";
import { historicalContext } from "./knowledge-history";
import { memorySourceHash } from "./memory-chunks";
import { memoriesForPrompt } from "@/lib/chat-memory-text";
import { attachmentsForPrompt, type ChatAttachment } from "@/lib/chat-attachments";
import { nowInZone } from "@/lib/user-clock";
import { loadChatCalendar, type ChatCalendar } from "@/lib/chat-calendar";
import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { listSchools } from "@/lib/events/target-companies";
import {
  chatMessages,
  chatThreads,
  contacts,
  interactions,
  reminders,
  type CareerProfile,
  type ChatRecommendation,
} from "@/db/schema";
import { getContactBrief } from "@/lib/contact-brief";
import { normalizeSenderBio } from "@/lib/sender-profile";
import { EMPTY_PREFETCH, loadChatPrefetch } from "@/lib/chat-prefetch";
import { userTimeZone } from "@/lib/meeting-context";
import { isValidTimeZone, resolveTimeZone, ymdInZone } from "@/lib/reminder-due-bucket";
import {
  loadAttachedPeople,
  renderAttachedPeople,
  type AttachedPerson,
} from "@/lib/chat-attached";
import {
  getAttentionBrief,
  renderAttentionLite,
  type AttentionBrief,
} from "@/lib/chat-attention";
import {
  budgetContactsContext,
  CANDIDATE_POOL,
  FINAL_CONTACT_COUNT,
  rerankCandidatesWithEngine,
  type RankEngine,
  understandQuery,
  type ChatTimelineEntry,
  type ParsedQuery,
} from "@/lib/chat-retrieval";
import { openDecider, type Decider } from "@/lib/decisions/jev";
import { gateRosters, routeFromParsed, type ChatRoute, type PriorTurn } from "@/lib/decisions/chat-route";
import { findOrgRosters, type OrgRoster } from "@/lib/chat-roster";
import { factLane, filterLane, personLane, type NotePassage } from "@/lib/chat-lanes";
import type { ChatBlocks } from "@/lib/chat-directives";
import { attachPhotos, createPhotoCache, type PhotoCache } from "@/lib/chat-photos";
import {
  countFound,
  describeArms,
  describeQuestion,
  NULL_STEPS,
  plural,
  toRefs,
  type StepEmitter,
} from "@/lib/chat-steps";
import { getClosenessCohort } from "@/lib/closeness-cohort";
import { isSurfaceLive } from "@/lib/surface-visibility";
import { getCareerLines, getContactProfile } from "@/lib/contact-profile";
import { getRecentMoveLines } from "@/lib/job-changes";
import {
  formatExperienceDates,
  sanitizeProfileLine,
  sanitizeProfileText,
} from "@/lib/contact-profile-format";
import { embeddingFailureNotice } from "@/lib/chat-search-notice";
import { completeJsonOn, createEmbedding } from "@/lib/ai";
import { resolveAiAccess, type AiAccess } from "@/lib/ai-access";
import { defaultResolveScope, getQueryEmbedding } from "@/lib/embedding-cache";
import { interactionTypeLabel } from "@/lib/interaction-types";
import { isoDay } from "@/lib/suggested-reminder-utils";
import { hybridSearchContacts, type RankedContact } from "@/lib/hybrid-search";
import { listActiveGoalTextsForUser } from "@/lib/user-goals";
import { loadRecruitersForChat } from "@/actions/recruiters";
import { loadWritingInstructions, writingInstructionsFromRow } from "@/lib/writing-instructions-store";
import { sanitizeDraft } from "@/lib/chat-draft";
import { loadRelationshipContexts, renderRelationshipBlock, type RelationshipContext } from "@/lib/relationship-context";

/**
 * Everything the model is shown for one question, assembled with the independent lookups
 * running side by side.
 *
 * Used by the streaming route (`/api/chat`). The chain used to run strictly in sequence — search, then rosters,
 * then the attention brief, then recruiters, then the thread — although only the knowledge
 * snippets depend on the search results; the rest read `q` and `userId` alone.
 *
 * Retrieval is itself a three-stage pipeline (query embedding + parse, hybrid search, flash
 * rerank) that runs as one unit alongside everything else here — none of the other lookups
 * depend on it, so it competes for time rather than blocking any of them.
 */

const PRIOR_TURN_LIMIT = 8;
/** Search hits a meeting-prep answer keeps beside the meeting's own people. */
const PREP_SEARCH_KEEP = 3;
/** Characters of each earlier turn replayed as history. */
const PRIOR_TURN_CHARS = 3000;
const ABOUT_USER_MAX_CHARS = 600;

/**
 * Who "I" is, as one line for the query parse and the answer: the user's own words
 * (`sender_bio`) and what their LinkedIn import recorded (`career_profile`). Without it,
 * "my company" and "people like me" had nothing to resolve against. Null when neither exists
 * — the prompt then says nothing, rather than "unknown".
 */
export function renderAboutUser(
  row:
    | { senderBio?: string | null; careerProfile?: CareerProfile | null; firstName?: string | null; lastName?: string | null }
    | null
    | undefined
): string | null {
  const parts: string[] = [];
  // Their real name, so an email draft is signed by them rather than "[Your Name]" or nobody.
  const name = sanitizeProfileLine([row?.firstName, row?.lastName].filter(Boolean).join(" "));
  if (name) parts.push(`name: ${name} (sign any email draft with this full name)`);
  const bio = normalizeSenderBio(row?.senderBio);
  if (bio) parts.push(`in their own words: ${bio}`);
  const career = row?.careerProfile;
  const role = career?.role
    ? [career.role.title, career.role.company].map((v) => sanitizeProfileLine(v ?? "")).filter(Boolean).join(" at ")
    : "";
  if (role) parts.push(`current role: ${role}`);
  // LinkedIn deep read (PR 1 history): up to three past roles and two schools.
  const years = (a?: { year: number }, b?: { year: number }) =>
    a ? (b && b.year !== a.year ? `${a.year}–${b.year}` : `${a.year}`) : "";
  const past = (career?.positions ?? [])
    .filter((p) => p.end)
    .slice(0, 3)
    .map((p) => {
      const what = [p.title, p.company].map((v) => sanitizeProfileLine(v ?? "")).filter(Boolean).join(" at ");
      const when = years(p.start, p.end);
      return what ? `${what}${when ? ` (${when})` : ""}` : "";
    })
    .filter(Boolean);
  if (past.length) parts.push(`previously: ${past.join(", ")}`);
  const studied = (career?.education ?? [])
    .slice(0, 2)
    .map((e) => [e.degree, e.school].map((v) => sanitizeProfileLine(v ?? "")).filter(Boolean).join(" at "))
    .filter(Boolean);
  if (studied.length) parts.push(`studied: ${studied.join(", ")}`);
  for (const [label, value] of [
    ["headline", career?.profile?.headline],
    ["based in", career?.profile?.location],
  ] as const) {
    const clean = value ? sanitizeProfileLine(value) : "";
    if (clean) parts.push(`${label}: ${clean}`);
  }
  return parts.length ? `About the user — ${parts.join("; ")}`.slice(0, ABOUT_USER_MAX_CHARS) : null;
}

type PriorRow = {
  role: string;
  content: string;
  recommendations?: ChatRecommendation[] | null;
  attachments?: ChatAttachment[] | null;
};

/**
 * Oldest first, and an assistant turn carries the names it suggested. The cards are not in
 * the prose, so without them "the second one" pointed at nothing the parse could read.
 */
function rowsToTurns(rows: PriorRow[]): ChatTurn[] {
  return rows
    .slice()
    .reverse()
    .map((m) => {
      const names = (m.recommendations ?? []).map((r) => r.name).filter(Boolean);
      // Capped: a stored answer can hold a 200-row list table, and replaying it whole would
      // crowd this question's own context out of the prompt.
      const content = m.content.length > PRIOR_TURN_CHARS ? `${m.content.slice(0, PRIOR_TURN_CHARS)}…` : m.content;
      // Only the names here: the files' text returns inside the prompt's fenced files block.
      const files = (m.attachments ?? []).map((a) => a.name);
      return {
        role: m.role as ChatTurn["role"],
        content:
          m.role === "assistant" && names.length
            ? `${content}\n(Suggested, in order: ${names.join(", ")})`
            : files.length
              ? `${content}\n(Attached: ${files.join(", ")})`
              : content,
      };
    });
}

export type ChatTurn = { role: "user" | "assistant"; content: string };

export type { ChatTimelineEntry };

type Recruiters = Awaited<ReturnType<typeof loadRecruitersForChat>>;
type BudgetedContact = ReturnType<typeof budgetContactsContext>[number];

export type ChatContext = {
  q: string;
  /** The user's IANA zone: what "today" and any time a change names are read in. */
  timeZone: string;
  /** `temporaryUntil` set: a temporary chat, which may not propose remembering anything. */
  thread: { id: string; title: string | null; temporaryUntil?: Date | null } | null;
  priorTurns: ChatTurn[];
  retrieved: RankedContact[];
  /** Recent interactions per retrieved contact, as dated lines. */
  snippets: Map<string, { timeline: ChatTimelineEntry[] }>;
  scopedQuestion: string;
  /** Freeform context the user typed for this conversation, if any — never extracted into contacts. */
  userContext: string | null;
  /** What the person asked Orbit to keep in mind across chats, for the prompt's fenced block. */
  memories: string | null;
  historicalRecords?: string | null;
  historicalLines?: Awaited<ReturnType<typeof historicalContext>>;
  /** The text of files attached to this question and earlier in the thread, for the prompt's fenced block. */
  attachedFiles: string | null;
  /** One line to show under the answer when the semantic arm was unavailable. */
  searchNotice: string | null;
  /**
   * The user's active networking goals, newest first.
   *
   * Trusted text: the user typed these into their own settings, so unlike notes and profile
   * prose they are not fenced as untrusted in the prompt. The `goals` prompt argument.
   */
  goals: string[];
  /** `user_settings.schools`, so "my school" means something in the answer too. Trusted, like goals. */
  userSchools: string[];
  orgRosters: OrgRoster[];
  attention: AttentionBrief | null;
  /**
   * The user's meetings: the window a schedule question asked about, or for any other
   * question the last two days and the next week when there is anything in them; else null.
   */
  calendar: ChatCalendar | null;
  /**
   * The overdue queue as one line, present for every question.
   *
   * Distinct from `attention`, which is the full brief and only loads for questions that ask
   * — the full brief comes with an instruction to answer FROM it, and that instruction has
   * to stay behind a narrow gate. This is the same facts with no instruction attached, so
   * the model can answer a differently-worded question about who is slipping instead of
   * pleading ignorance. Null only if the read failed.
   */
  attentionLite: string | null;
  recruitersForChat: Recruiters;
  /**
   * People the user attached with the composer's `+`, with their role and timeline.
   *
   * Deliberately not folded into `retrieved`: an attachment is the user naming someone
   * outright, not a guess, so it carries a fuller record than a relevance-ranked row can
   * afford and is exempt from the retrieval budget.
   */
  attachedPeople: AttachedPerson[];
  /** The `attachedContext` prompt argument (`ChatPromptArgs`) — the block above, as text. */
  attachedContext: string | null;
  /**
   * How this question was routed — its shape, whether the attention brief and the recruiter
   * list loaded — and which engine decided. Optional so hand-built contexts in tests work.
   */
  route?: ChatRoute;
  /**
   * Passages from the notes (and meetings) the fact lane found for a fact question, or for a
   * person question once the name resolved, handed to the answer as citable passages.
   * Optional so hand-built contexts in tests work.
   */
  notePassages?: NotePassage[];
  /** Contacts the model may recommend: budgeted-in, on a roster, or in the attention brief. */
  allowedContacts: Set<string>;
  /** A name for every id in `allowedContacts` — the names proposal cards are written with. */
  contactNames: Map<string, string>;
  allowedRecruiters: Set<string>;
  /** The `contactsContext` prompt argument (`ChatPromptArgs`). */
  modelContacts: BudgetedContact[];
  /**
   * The user's reminders across views — counts, then the nearest open ones by id — or null
   * when they have none. See `renderReminders` (@/lib/chat-prefetch).
   */
  openReminders?: string | null;
  /** Ids of `openReminders`, id → title: the allowlist for a reminder proposal. */
  reminderTitles?: Map<string, string>;
  /** Open action items from notes, as prompt lines, or null. See `@/lib/chat-prefetch`. */
  commitments?: string | null;
  /** The user's upcoming and recent events, as prompt lines, or null. */
  events?: string | null;
  /** Ids the commitments section shows, id → text — what a chat write may tick off. */
  commitmentIds?: Map<string, string>;
  /** Ids the events section shows, id → title — what a chat write may name. */
  eventIds?: Map<string, string>;
  /** The `recruitersContext` prompt argument (`ChatPromptArgs`). */
  modelRecruiters: Array<{
    id: string;
    fullName: string;
    firm: string | null;
    specialty: string[];
    avgRating: number;
    logCount: number;
    personalRating: number | null;
    status: string | null;
    notes: string | null;
    piiUnlocked: boolean;
    relevance: number;
  }>;
  /** Drop recommendations pointing at people the user does not actually have. */
  filterRecommendations: (raw: ChatRecommendation[]) => ChatRecommendation[];
  /**
   * The focused contact's whole LinkedIn profile, already rendered as text.
   *
   * Deliberately outside `budgetContactsContext`: it is one contact, asked about directly
   * on their own page, and the tiered trimming exists to ration space across many
   * retrieved people. Rationing the subject of the question is the wrong trade.
   */
  focusProfile: string | null;
  /**
   * The user's own notes on how answers should read (`user_settings.writing_instructions`),
   * or null. Read here, beside the rest of the request's context, so every answer agrees
   * about whether it applies. The client never sends it.
   */
  writingInstructions: string | null;
  /**
   * The account's AI access this context was built with — the one settings read the whole
   * question shares (see `prepareChatContext`). Absent when that open failed, in which case
   * every call resolves its own, as before. Optional so hand-built contexts in tests work.
   */
  access?: AiAccess;
};

/** Per contact, before the rank tiers trim it further. */
const TIMELINE_FETCH_PER_CONTACT = 8;

/**
 * What has actually happened with each retrieved contact.
 *
 * This used to filter to `interaction_type = 'linkedin_message'`, which meant the coffee
 * you logged on Tuesday never reached the model: unless a contact was explicitly attached,
 * every answer about them was written from a free-text notes blob. That was a quality
 * ceiling on the whole feature, not a gap in one corner of it. Lines are shaped like the
 * attached block's (`renderAttachedPeople`) so a contact reads the same however they got
 * into the prompt.
 *
 * The `row_number()` window is what makes it fair. A flat `LIMIT contactIds.length * N`
 * ordered by date takes the most recent rows across everyone, so one contact you message
 * daily can fill the whole allowance and leave eleven others with nothing. Partitioning
 * gives each contact their own N.
 */
async function loadRecentInteractions(
  userId: string,
  contactIds: string[],
  strategic = false
): Promise<Map<string, { timeline: ChatTimelineEntry[] }>> {
  const result = new Map<string, { timeline: ChatTimelineEntry[] }>();
  if (!contactIds.length) return result;

  const db = await getDb();
  const ranked = db
    .select({
      id: interactions.id,
      contactId: interactions.contactId,
      interactionDate: interactions.interactionDate,
      interactionType: interactions.interactionType,
      aiSummary: interactions.aiSummary,
      rawNotes: interactions.rawNotes,
      rn: sql<number>`row_number() over (
        partition by ${interactions.contactId}
        order by ${interactions.interactionDate} desc, ${interactions.sameDayOrder} desc
      )`.as("rn"),
    })
    .from(interactions)
    .where(
      and(eq(interactions.userId, userId), inArray(interactions.contactId, contactIds),
        strategic ? sql`not exists (
          select 1 from contact_opportunities o where o.user_id=${userId}
          and o.source_interaction_id=${interactions.id}
          and (o.status not in ('open','in_progress') or o.due_date < now())
        )` : undefined)
    )
    .as("ranked");

  const rows = await db
    .select({
      id: ranked.id,
      contactId: ranked.contactId,
      interactionDate: ranked.interactionDate,
      interactionType: ranked.interactionType,
      aiSummary: ranked.aiSummary,
      rawNotes: ranked.rawNotes,
    })
    .from(ranked)
    .where(sql`${ranked.rn} <= ${TIMELINE_FETCH_PER_CONTACT}`)
    .orderBy(desc(ranked.interactionDate));

  const byContact = new Map<string, ChatTimelineEntry[]>();
  for (const row of rows) {
    const text = (row.aiSummary || row.rawNotes || "").trim();
    if (!text) continue;
    const list = byContact.get(row.contactId) || [];
    // Sanitized for the same reason the attached block sanitizes: a newline inside a note
    // would otherwise forge a row of its own inside the fenced contacts list.
    const date = isoDay(new Date(row.interactionDate));
    const line = `${date} · ${interactionTypeLabel(
      row.interactionType
    )}: ${sanitizeProfileLine(text)}`;
    list.push({ id: row.id, date, line, location: {
      revision: memorySourceHash({text, occurredAt: new Date(row.interactionDate),
        interactionType: row.interactionType, contactId: row.contactId}),
      textKind: row.aiSummary ? "summary" : "notes", start: 0, length: Math.min(text.length,600),
    } });
    byContact.set(row.contactId, list);
  }

  for (const id of contactIds) {
    result.set(id, { timeline: byContact.get(id) || [] });
  }
  return result;
}

/** How many active goals reach a prompt. Newest first; the rest are still the user's, just not steering this answer. */
const GOAL_LIMIT = 5;

async function loadActiveGoalTexts(userId: string): Promise<string[]> {
  return listActiveGoalTextsForUser(userId, { limit: GOAL_LIMIT }).catch(() => []);
}

/** Stage 0-3: query embedding + parse (parallel), wide hybrid retrieval, flash rerank. */
/** The rank step's detail line: which engine put these contacts in this order. */
const RANK_ENGINE_DETAIL: Record<RankEngine, string> = {
  jev: "Ranked by the decision model",
  llm: "Ranked by your AI model",
  search: "Not ranked by AI this time",
};

async function retrieveRankedContacts(
  userId: string,
  q: string,
  steps: StepEmitter = NULL_STEPS,
  photos: PhotoCache = createPhotoCache(),
  /**
   * Shared with the router (`prepareChatContext`): the decider it already opened, the earlier
   * turns the parser reads, and a hook that hands the router the parse the moment it exists.
   */
  routing?: {
    decider: Promise<Decider | null>;
    projects?: ReturnType<typeof strategyContext>;
    priorTurns?: Promise<PriorTurn[]>;
    onParsed: (parsed: ParsedQuery | null) => void;
    /** The account read the question shares; undefined means each call opens its own. */
    access?: Promise<AiAccess | undefined>;
    /** The request's signal: the parse and the rerank are cancelled when the caller leaves. */
    signal?: AbortSignal;
    /** The user's zone, so the parse resolves "tomorrow" on the user's day. */
    timeZone?: Promise<string>;
  }
): Promise<{
  ranked: RankedContact[];
  searchNotice: string | null;
  goals: string[];
  userSchools: string[];
  /** Everyone matching a list or count question's filters, as a roster. */
  filterRoster: OrgRoster | null;
  /** The contact a person question resolved to. */
  personId: string | null;
  notePassages: NotePassage[];
  notePeople: Array<{ id: string; name: string }>;
  /** The question as searched: the standalone rewrite of a follow-up, else `q`. */
  searchQuery: string;
  aboutUser: string | null;
}> {
  const [activeGoals, userSchools, access] = await Promise.all([
    loadActiveGoalTexts(userId),
    listSchools(userId),
    routing?.access,
  ]);
  const aboutUser = renderAboutUser(access?.settings);
  // Every model call below shares the one account read; each still mints its own grant.
  const complete = completeJsonOn(access);
  let searchNotice: string | null = null;
  steps.start("understand", "Reading your question");
  // The embedding still degrades to keywords — but now says so, instead of letting the
  // model conclude the user knows nobody like that. (The comment lives above the call:
  // smoke-chat-pipeline asserts these two run in one Promise.all by source shape.)
  const [queryEmbedding, parsedQuery, decider] = await Promise.all([
    getQueryEmbedding(userId, q, createEmbedding, defaultResolveScope, { access, softTimeoutMs: QUERY_EMBED_SOFT_TIMEOUT_MS }).catch((err) => {
      searchNotice = embeddingFailureNotice(err);
      return null;
    }),
    // The earlier turns are one indexed read the parser alone waits on (for "she" and "the
    // second one"); the embedding beside it does not.
    Promise.all([
      (routing?.priorTurns ?? Promise.resolve([] as PriorTurn[])).catch(() => [] as PriorTurn[]),
      (routing?.timeZone ?? Promise.resolve(undefined)).catch(() => undefined),
    ])
      .then(([priorTurns, timeZone]) =>
        understandQuery(userId, q, activeGoals, complete, { priorTurns, userSchools, aboutUser, timeZone, signal: routing?.signal, compact: quickPlanEnabled(userId) })
      )
      .then((parsed) => {
        routing?.onParsed(parsed);
        return parsed;
      }),
    // Beside the two above, so an account read costs the question no time. Null (no
    // TypeSafe key) for most accounts, and the rank step then runs the LLM rerank.
    routing?.decider ?? openDecider(userId, access),
  ]);
  const asked = describeQuestion(parsedQuery, q);
  steps.done("understand", {
    // Without a reading (no key, too short, timed out) the search runs on the words alone —
    // say so, rather than claiming an understanding nothing produced.
    label: asked.interpreted ? "Read your question" : "Used your question as written",
    detail: asked.detail,
  });

  // A follow-up is searched as what it stands for ("where is she moving?" -> "where is
  // Amelia Brooks moving?"); every other question as asked. Never a prep question: its rewrite
  // drags in whoever the last turns were about, and the meeting decides who it is about.
  const searchQuery = routeFromParsed(parsedQuery, q).prep ? q : (parsedQuery.standaloneQuery ?? q);
  const strategy = strategyPlan(q, userId);
  const projectTurn = strategy?.growth && routing?.priorTurns
    ? recentProject(await routing.priorTurns.catch(() => []))
    : null;
  const audience = audienceTerms(projectTurn?.content ?? "");
  const focused = strategy && process.env.ORBIT_STRATEGY_DECISIONS === "on";
  const hints = focused ? disciplineHints(q) : [];
  const expertise = strategy ? [...new Set([...hints, ...expertiseTerms([q, ...audience].join(" "))])] : [];
  const expertiseP = expertise.length >= 2
    ? hybridSearchContacts(userId, {
        ...(balancedEnabled(userId) ? balancedExpertise(expertise) :
          {query: expertise.slice(-8).join(" "), expansionTerms: expertise.slice(0,4)}),
        filters: parsedQuery.filters, limit: 24,
      }).catch(() => [] as RankedContact[])
    : Promise.resolve([] as RankedContact[]);
  // An investor's sector focus can be recorded in notes while their
  // employer is classified under venture capital. Preserve other constraints.
  const capitalP = strategy?.funding && !strategy.growth && !strategy.career &&
    !/\b(?:only|strictly|must be|industry is)\b/i.test(q)
    ? hybridSearchContacts(userId, {
      query: "investor venture capital " + strategy.terms.join(" "),
      filters: {...parsedQuery.filters, industries: undefined},
      expansionTerms: ["investments","investors","venture capital"], limit:24,
    }).catch(() => [] as RankedContact[]) : Promise.resolve([] as RankedContact[]);
  const secondAsk = strategy && !audience.length
    ? q.split(/\b(?:and|versus|vs\.?)\s+(?=who\b|what\b|which\b)/i)[1]?.split(/[?.!]/)[0] : null;
  const otherTerms = audienceTerms(secondAsk ?? "").filter(t =>
    !/^(ask|advice|should|talk|contact|person|does|each|separate)$/.test(t));
  const otherP = otherTerms.length ? hybridSearchContacts(userId, {
    query: otherTerms.join(" "), filters: parsedQuery.filters, limit: 12,
  }).catch(() => [] as RankedContact[]) : Promise.resolve([] as RankedContact[]);
  const audienceP = audience.length ? hybridSearchContacts(userId, {
    query: audience.join(" "), filters: parsedQuery.filters, limit: 16,
    expansionTerms: ["organizer", "community", "pilot"],
  }).catch(() => [] as RankedContact[]) : Promise.resolve([] as RankedContact[]);
  // The shape's own lanes run beside the search (see `@/lib/chat-lanes`). Each narrates
  // itself and settles to "nothing" on failure, so the search alone still answers.
  const personP = personLane(userId, parsedQuery, steps).catch(() => null);
  const lanesP = Promise.all([
    filterLane(userId, parsedQuery, steps).catch(() => null),
    personP,
    personP.then((person) =>
      factLane(userId, strategy ? [q, ...audience].join(" ") : searchQuery, parsedQuery, { embedding: queryEmbedding, person, projects: routing?.projects, original: q }, steps).catch(() => ({
        passages: [] as NotePassage[],
        people: [] as Array<{ id: string; name: string }>,
      }))
    ),
  ]);

  steps.start("search", `Searching for ${asked.subject}`);
  const candidates = await hybridSearchContacts(userId, {
    query: searchQuery,
    embedding: await semanticEmbedding(userId, quickPlanEnabled(userId) ? q : searchQuery, parsedQuery.semanticQuery, queryEmbedding, access),
    filters: parsedQuery.filters,
    expansionTerms: parsedQuery.expansionTerms,
    limit: CANDIDATE_POOL,
  });
  // The strongest few candidates, so the activity scene can show who is in play the moment
  // they are found rather than waiting for the rerank. They are candidates, not answers —
  // the rank step below replaces them with whoever survives — so the summary and the
  // finished view deliberately ignore this step's refs.
  const candidateRefs = toRefs(
    candidates.map((c) => ({ id: c.id, name: c.fullName })),
    "contact"
  );
  steps.done("search", {
    label: candidates.length
      ? `Found ${countFound(candidates.length, CANDIDATE_POOL, "possible match", "possible matches")}`
      : "No one in your network matched",
    detail: describeArms(candidates.flatMap((c) => c.matchedArms ?? [])),
    refs: candidateRefs,
  });
  attachPhotos(steps, "search", candidateRefs, userId, photos);

  // Only an open question is ranked by a model. Every other shape has its own lane carrying
  // the answer — the list, the person, the passages — so the contacts here are background,
  // and search order is good enough for background. This is the fast path's biggest saving.
  // At or under the final count there is nothing to choose between either. In both cases no
  // step claims a ranking that never happened.
  // In the routing experiment the role-aware selector below already
  // promotes complementary matches. Preserve dedicated rankers.
  const localRanking = strategy && expertise.length >= 2 && !decider &&
    focusEnabled(userId) && quickPlanEnabled(userId) && process.env.ORBIT_STRATEGY_ROUTING === "on";
  const ranks = !localRanking && parsedQuery.shape === "open" && candidates.length > FINAL_CONTACT_COUNT;
  if (ranks) {
    steps.start(
      "rank",
      `Picking the best ${FINAL_CONTACT_COUNT} of ${countFound(candidates.length, CANDIDATE_POOL, "match", "matches")}`
    );
  }
  const { contacts: ranked, engine: rankEngine } = ranks
    ? await rerankCandidatesWithEngine(userId, searchQuery, candidates, complete, parsedQuery.semanticQuery, decider, routing?.signal, useHybridOrder(userId, !!decider))
    : { contacts: candidates.slice(0, FINAL_CONTACT_COUNT), engine: null };
  if (expertise.length >= 2) {
    const experts = complementaryExperts(expertise, [...candidates, ...await expertiseP].filter(c => c.filterMatched));
    if (focused && experts.length) {
      const rest = ranked.filter(r => !experts.some(e => e.id === r.id));
      ranked.splice(0, ranked.length, ...[...experts,...rest].slice(0, FINAL_CONTACT_COUNT));
    }
    const missing = experts.filter(c => !ranked.some(r => r.id === c.id));
    if (missing.length) ranked.splice(Math.min(ranked.length, FINAL_CONTACT_COUNT - missing.length), missing.length, ...missing);
  }
  const specialists = (await capitalP).filter(c => {
    const role = [c.title,c.industry,...c.tags].join(" ");
    const profile = [c.notes,c.aiSummary,...c.keyFacts].join(" ").toLowerCase();
    return /\b(venture capital|investor|vc|angel|investments?)\b/i.test(role) &&
      strategy?.terms.some(t => t.length >= 4 && !/^(invest\w*|round|seed|rais\w*|fund\w*)$/.test(t) && profile.includes(t));
  }).slice(0,2);
  if (specialists.length) {
    const rest = ranked.filter(c=>!specialists.some(s=>s.id===c.id));
    ranked.splice(0,ranked.length,...[...specialists,...rest].slice(0,FINAL_CONTACT_COUNT));
  }
  // Reserve at most two slots for people who both match the audience
  // and have evidence of a useful role. Keep the original contact budget.
  const audienceMatches = (await audienceP).filter(c => {
    const evidence = [c.notes, c.title, c.school, c.company].join(" ");
    return audienceRole(evidence, audience);
  }).slice(0, 2);
  if (otherTerms.length) {
    const additional = (await otherP).find(c => {
      const words = audienceTerms([c.notes, c.title, c.company].join(" "));
      return otherTerms.some(t => t.length > 3 && words.includes(t));
    });
    if (additional && !ranked.some(c => c.id === additional.id)) {
      ranked.splice(FINAL_CONTACT_COUNT-1, 1, additional);
    }
  }
  if (audienceMatches.length) {
    const rest = ranked.filter(c => !audienceMatches.some(a => a.id === c.id));
    ranked.splice(0, ranked.length, ...[...audienceMatches, ...rest].slice(0, FINAL_CONTACT_COUNT));
  }
  if (ranks) {
    // Every survivor, not the default handful: the finished summary counts these refs.
    const keptRefs = toRefs(
      ranked.map((c) => ({ id: c.id, name: c.fullName })),
      "contact",
      FINAL_CONTACT_COUNT
    );
    steps.done("rank", {
      label:
        rankEngine === "search"
          ? `Kept the top ${ranked.length} in search order`
          : `Kept the ${plural(ranked.length, "best fit")}`,
      // Which engine ranked, so a surprising order can be traced to it.
      ...(rankEngine ? { detail: RANK_ENGINE_DETAIL[rankEngine] } : {}),
      refs: keptRefs,
    });
    attachPhotos(steps, "rank", keptRefs, userId, photos);
  }
  // The goals come back out because they belong in the ANSWER prompt too, not just in the
  // query parse. They were loaded here and used only to help `understandQuery` read the
  // question, so the model that actually wrote the answer never learned what the user was
  // trying to accomplish — every other AI surface in the product (outreach, starters,
  // follow-up drafts) has been given them for months.
  const [filterRoster, person, facts] = await lanesP;
  // Keep all notes (including counter-evidence) about each matching person.
  const matched = new Set(audienceMatches.map(c => c.id));
  const requested = evidenceFirst(userId) ? new Set(expertiseTerms(q)) : null;
  for (const p of facts.passages) {
    if (p.contactId && audienceRole(p.snippet, audience)) matched.add(p.contactId);
    if (requested && p.contactId && (p.location?.disposition === "withdrawal" ||
        expertiseTerms(p.snippet).filter(t => requested.has(t)).length >= 2)) matched.add(p.contactId);
  }
  const scoped = audienceMatches.length > 0 && !person;
  return {
    ranked,
    searchNotice,
    goals: activeGoals,
    userSchools,
    filterRoster,
    personId: person?.id ?? null,
    notePassages: scoped ? facts.passages.filter(p => !p.contactId || matched.has(p.contactId)) : facts.passages,
    notePeople: scoped ? facts.people.filter(p => matched.has(p.id)) : facts.people,
    searchQuery,
    aboutUser,
  };
}

/** How long the rewritten query's embedding may hold up the search before the question's own is used. */
/**
 * How long the question's own embedding may hold up the whole turn. Past it the turn answers
 * from keyword search and says so (`embeddingFailureNotice`), rather than waiting out the
 * provider's 45 s deadline plus rate-limit backoff.
 */
const QUERY_EMBED_SOFT_TIMEOUT_MS = 1500;

const SEMANTIC_EMBED_WAIT_MS = 600;

/**
 * The parser's rewrite ("a fintech founder in New York who raised a seed round") is a better
 * meaning query than the question as typed, so the semantic arm uses it — when it arrives in
 * time. Otherwise, or when the rewrite is the question itself, the question's own embedding.
 */
async function semanticEmbedding(
  userId: string,
  q: string,
  rewrite: string,
  fallback: number[] | null,
  access: AiAccess | undefined
): Promise<number[] | null> {
  if (!fallback || rewrite.trim() === q.trim()) return fallback;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), SEMANTIC_EMBED_WAIT_MS);
  });
  try {
    const rewritten = await Promise.race([
      getQueryEmbedding(userId, rewrite, createEmbedding, defaultResolveScope, { access }).catch(() => null),
      late,
    ]);
    return rewritten ?? fallback;
  } finally {
    clearTimeout(timer);
  }
}

// Every field below is written by the profile's owner, so it is exactly as
// attacker-controlled as the scraped page text `untrustedPageBlock` sanitizes — same
// treatment here, applied at render time so the write path (`saveContactProfile`) does not
// have to know which of its callers eventually reach a model prompt.
/** A value that must render on one line — headings, org/title/field names. */
function focusLine(value: string | null | undefined): string | null {
  if (!value) return null;
  const clean = sanitizeProfileLine(value);
  return clean || null;
}
/** A value that may be prose spanning multiple lines — About, a role's description. */
function focusProse(value: string | null | undefined): string | null {
  if (!value) return null;
  const clean = sanitizeProfileText(value);
  return clean || null;
}

// Generous but real ceilings: `saveContactProfile` bounds each individual field's length
// but not the number of experience rows, and `about` alone can already be 8000 chars. A
// pathological profile (dozens of roles, max-length text everywhere) must not be able to
// blow the prompt out to hundreds of KB or a provider's context limit for one contact — so
// this block gets its own cap even though it deliberately sits outside the shared budget in
// `budgetContactsContext`.
const FOCUS_PROFILE_MAX_ROLES = 20;
const FOCUS_PROFILE_MAX_SCHOOLS = 10;
const FOCUS_PROFILE_MAX_CHARS = 12_000;
/** Per-interaction cap for the focused person's history: enough for a real meeting note. */
const FOCUS_ENTRY_CHARS = 600;

function day(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : isoDay(d);
}

/**
 * The relationship half of the focused person: how you met, when you first and last
 * talked, what is open, and where Orbit's brief says things stand. Everything here is the
 * user's own record (or derived from it), which is what turns "tell me about @Ana" from a
 * LinkedIn summary into an answer about the two of you. Null when there is nothing to say.
 */
export function renderFocusRelationship(
  row: {
    howMet: string | null;
    metContext: string | null;
    dateMet: Date | string | null;
    firstInteractionAt: Date | string | null;
    lastInteractionAt: Date | string | null;
    nextFollowUpAt: Date | string | null;
  } | null,
  openReminders: readonly { title: string; dueDate: Date | string | null }[],
  brief: { standing: string; nextStep: string | null } | null
): string | null {
  const lines: string[] = [];
  if (row) {
    const how = [focusLine(row.howMet), focusLine(row.metContext)].filter(Boolean).join(", ");
    const met = day(row.dateMet);
    if (how || met) lines.push(`How you met: ${how || "not recorded"}${met ? ` (${met})` : ""}`);
    const first = day(row.firstInteractionAt);
    const last = day(row.lastInteractionAt);
    if (first || last) {
      lines.push(`Known since ${first ?? "?"}; last in touch ${last ?? "?"}`);
    }
    const followUp = day(row.nextFollowUpAt);
    if (followUp) lines.push(`Follow-up due ${followUp}`);
  }
  if (openReminders.length) {
    lines.push(
      `Open reminders: ${openReminders
        .map((r) => {
          const due = day(r.dueDate);
          return `${focusLine(r.title) ?? ""}${due ? ` (due ${due})` : ""}`;
        })
        .join("; ")}`
    );
  }
  if (brief?.standing?.trim()) {
    lines.push(`Where things stand: ${focusLine(brief.standing)}`);
    if (brief.nextStep?.trim()) lines.push(`Suggested next step: ${focusLine(brief.nextStep)}`);
  }
  return lines.length ? `Relationship:\n${lines.join("\n")}` : null;
}

/**
 * The focused contact's profile as plain text — one section per heading, no JSON.
 * Exported so a smoke test can drive it directly with a hostile profile and inspect the
 * sanitized output, without going through the DB-backed `prepareChatContext`.
 */
export function renderFocusProfile(profile: Awaited<ReturnType<typeof getContactProfile>>): string | null {
  if (!profile) return null;
  const lines: string[] = [];
  const headline = focusLine(profile.headline);
  if (headline) lines.push(headline);
  const about = focusProse(profile.about);
  if (about) lines.push(`About: ${about}`);

  const roles = profile.experiences.filter((e) => e.kind === "role");
  if (roles.length) {
    lines.push("Experience:");
    for (const role of roles.slice(0, FOCUS_PROFILE_MAX_ROLES)) {
      const dates = formatExperienceDates(role);
      const head = [focusLine(role.title), focusLine(role.organization)]
        .filter(Boolean)
        .join(" at ");
      lines.push(`- ${head}${dates ? ` (${dates})` : ""}`);
      const description = focusProse(role.description);
      if (description) lines.push(`  ${description}`);
    }
    if (roles.length > FOCUS_PROFILE_MAX_ROLES) {
      lines.push(`  (+${roles.length - FOCUS_PROFILE_MAX_ROLES} more roles omitted)`);
    }
  }

  const schools = profile.experiences.filter((e) => e.kind === "education");
  if (schools.length) {
    lines.push("Education:");
    for (const school of schools.slice(0, FOCUS_PROFILE_MAX_SCHOOLS)) {
      const detail = [focusLine(school.title), focusLine(school.fieldOfStudy)]
        .filter(Boolean)
        .join(", ");
      const dates = formatExperienceDates(school);
      const organization = focusLine(school.organization) ?? "";
      lines.push(`- ${organization}${detail ? ` — ${detail}` : ""}${dates ? ` (${dates})` : ""}`);
    }
    if (schools.length > FOCUS_PROFILE_MAX_SCHOOLS) {
      lines.push(`  (+${schools.length - FOCUS_PROFILE_MAX_SCHOOLS} more schools omitted)`);
    }
  }

  if (profile.skills.length) {
    const names = profile.skills.map((s) => focusLine(s.name)).filter(Boolean);
    if (names.length) lines.push(`Skills: ${names.join(", ")}`);
  }
  if (profile.certifications.length) {
    const items = profile.certifications
      .map((c) => [focusLine(c.name), focusLine(c.issuer)].filter(Boolean).join(" — "))
      .filter(Boolean);
    if (items.length) lines.push(`Certifications: ${items.join("; ")}`);
  }
  if (profile.volunteering.length) {
    const items = profile.volunteering
      .map((v) => [focusLine(v.role), focusLine(v.organization)].filter(Boolean).join(" at "))
      .filter(Boolean);
    if (items.length) lines.push(`Volunteering: ${items.join("; ")}`);
  }
  if (profile.publications.length) {
    const titles = profile.publications.map((p) => focusLine(p.title)).filter(Boolean);
    if (titles.length) lines.push(`Publications: ${titles.join("; ")}`);
  }

  // Provenance, so the model does not present an Apollo guess as the person's own words.
  lines.push(
    profile.source === "extension"
      ? "(Captured from their LinkedIn profile page.)"
      : profile.source === "web"
        ? "(Found by a web search, not their LinkedIn page directly.)"
        : "(From a third-party data provider, not their LinkedIn page directly.)"
  );

  const rendered = lines.join("\n");
  if (rendered.length <= FOCUS_PROFILE_MAX_CHARS) return rendered;
  return `${rendered.slice(0, FOCUS_PROFILE_MAX_CHARS)}\n(profile truncated at ${FOCUS_PROFILE_MAX_CHARS} characters)`;
}


export async function prepareChatContext(
  userId: string,
  question: string,
  options: {
    threadId?: string | null;
    focusContactId?: string | null;
    /** Contact ids the user attached with the composer's `+`. See `@/lib/chat-attached`. */
    contextContactIds?: readonly string[] | null;
    /**
     * Narrates each stage as it runs. Supplied by the streaming route; omitted by
     * callers with no channel to report on. See `@/lib/chat-steps`.
     */
    steps?: StepEmitter;
    /**
     * Prior-turn history omits every row in this slot — both the version being replaced and
     * the not-yet-committed one being written. Set only on a version request; otherwise the
     * turn being asked about is not in history anyway (it has not been sent yet).
     */
    excludeSlot?: string | null;
    /**
     * The account's AI access, when the caller already resolved it for this request (the
     * streaming route builds it from the settings row its auth gate read). Otherwise it is
     * opened here, once, beside the other first reads.
     */
    access?: AiAccess;
    /** The browser's zone, sent with the question. Checked; the stored one stands in without it. */
    timeZone?: string | null;
    /** The request's own signal, passed to the model calls retrieval makes. */
    signal?: AbortSignal;
    /** Files attached to this question, already checked (`sanitizeAttachments`). */
    attachments?: readonly ChatAttachment[];
  }
): Promise<ChatContext> {
  const db = await getDb();
  const q = question.trim();
  if (!q) throw new Error("Question is required");
  const threadId = options.threadId ?? null;
  const attachedIds = (options.contextContactIds ?? []).filter(
    (id): id is string => typeof id === "string" && id.trim().length > 0
  );
  // "Tell me more about @Ana" is a question about Ana. One @mention is pinned like the contact
  // page's ask bar — full LinkedIn profile, how you met, open reminders, a long dated history,
  // first place — and it outranks the person lane's guess from the wording. Two or more stay
  // attached: there is no single person to answer "primarily about". The mention is still
  // loaded as attached (the step, the thread's mark) but not rendered twice.
  const pinnedContactId =
    options.focusContactId?.trim() || (attachedIds.length === 1 ? attachedIds[0].trim() : null);
  const steps = options.steps ?? NULL_STEPS;
  const photos = createPhotoCache();

  // ROUTING (decisions/chat-route.ts). Read from the question parse retrieval already makes,
  // so it costs no extra round trip; the branches it gates (attention brief, recruiter list)
  // chain off it while the search runs. A failed parse routes to the one-pass default.
  // Read beside everything else; an answer never fails because memories could not be read.
  const memoriesP = listMemories(userId).catch(() => []);
  const projectsP = strategyPlan(q, userId) ? strategyContext(userId).catch(() => []) : Promise.resolve([]);
  const priorRowsP = threadId
    ? db.query.chatMessages
        .findMany({
          where: and(
            eq(chatMessages.threadId, threadId),
            eq(chatMessages.userId, userId),
            eq(chatMessages.isActive, true),
            options.excludeSlot ? sql`${chatMessages.slot} is distinct from ${options.excludeSlot}` : undefined
          ),
          orderBy: [desc(chatMessages.createdAt)],
          limit: PRIOR_TURN_LIMIT,
          columns: { role: true, content: true, recommendations: true, attachments: true },
        })
        .then((rows) =>
          // A stopped turn persists its question with no reply. Newest-first, so that is
          // only ever the first row — never orphan it into history as an unanswered ask.
          // The router reads these too: an unanswered question is not a turn to follow up on.
          rows.length && rows[0].role === "user" ? rows.slice(1) : rows
        )
    : Promise.resolve([] as PriorRow[]);
  // ONE account read for the whole question. The decider, the query embedding and its cache
  // scope, the query parse, the rerank and the writing notes each used to open the account
  // for themselves — five-plus `user_settings` reads, several of them in series. Only the
  // read is shared: every model call still mints its own grant, so the managed allowance is
  // still checked per call. A failed open is `undefined`, and each consumer then opens its
  // own exactly as it did before, so a bad read degrades the way it always did.
  const accessP: Promise<AiAccess | undefined> = options.access
    ? Promise.resolve(options.access)
    : resolveAiAccess(userId).catch(() => undefined);
  const deciderP = accessP.then((access) => openDecider(userId, access));
  // The user's zone for "today" and for meeting times, from the row the access already read —
  // the prefetch and the calendar run on every question, and must not each re-read it.
  const tzP: Promise<string> = isValidTimeZone(options.timeZone)
    ? Promise.resolve(options.timeZone)
    : accessP
        .then((access) => (access?.settings ? resolveTimeZone(access.settings.radarDigestTz) : userTimeZone(userId)))
        .catch(() => "UTC");
  let settleParsed: (parsed: ParsedQuery | null) => void = () => {};
  const parsedP = new Promise<ParsedQuery | null>((resolve) => {
    settleParsed = resolve;
  });
  const routeP: Promise<ChatRoute> = parsedP.then((parsed) => routeFromParsed(parsed, q));

  // Everything that depends only on the question and the user, at once. Retrieval is its
  // own multi-stage pipeline (see retrieveRankedContacts) that runs as one unit here.
  const [
    thread,
    priorRows,
    retrieval,
    orgRosters,
    attention,
    attentionLite,
    recruitersForChat,
    calendar,
    attachedPeople,
    writingInstructions,
    networkSize,
    prefetch,
  ] = await Promise.all([
      threadId
        ? db.query.chatThreads.findFirst({
            where: and(eq(chatThreads.id, threadId), eq(chatThreads.userId, userId)),
            columns: { id: true, title: true, contextNote: true, temporaryUntil: true },
          })
        : Promise.resolve(null),
      priorRowsP,
      // Whatever happens to retrieval, the router is never left waiting on the parser.
      retrieveRankedContacts(userId, q, steps, photos, {
        decider: deciderP,
        projects: projectsP,
        priorTurns: priorRowsP.then(rowsToTurns),
        onParsed: settleParsed,
        access: accessP,
        signal: options.signal,
        timeZone: tzP,
      }).finally(() => settleParsed(null)),
      // Exhaustive membership for any organisation the question names — the one thing a
      // relevance-ranked top-K cannot supply. Never fatal.
      // Runs for every question, but only worth reporting when it actually names an org.
      findOrgRosters(userId, q)
        .catch(() => [] as OrgRoster[])
        // Only rosters the question is ABOUT — an org name used as an ordinary word, or
        // named in passing, no longer attaches an "authoritative" roster (decision model).
        .then((matched) => deciderP.then((decider) => gateRosters(decider, q, matched)))
        .then(({ rosters }) => {
          const named = rosters[0];
          if (named) {
            steps.done("roster", {
              label: `You know ${plural(named.total, "person", "people")} at ${named.name}`,
              refs: toRefs([{ id: named.name, name: named.name }], "org"),
            });
          }
          return rosters;
        }),
      // Who the dashboard would say needs attention, only for questions that ask.
      routeP.then((route) =>
      route.attention
        ? (() => {
            steps.start("attention", "Checking who is overdue");
            return Promise.all([
              getClosenessCohort(userId).catch(() => null),
              isSurfaceLive(userId, "page.radar").catch(() => false),
            ])
              .then(([cohort, radar]) => getAttentionBrief(userId, cohort?.interactedIds, { radar }))
              .catch(() => null)
              .then((brief) => {
                const overdueRefs = brief
                  ? toRefs(
                      brief.overdue.map((c) => ({ id: c.id, name: c.name })),
                      "contact"
                    )
                  : undefined;
                steps.done("attention", {
                  label: !brief
                    ? "Checked overdue follow-ups"
                    : brief.overdue.length
                      ? `Found ${plural(brief.overdue.length, "overdue follow-up")}`
                      : "No one is overdue",
                  refs: overdueRefs,
                });
                attachPhotos(steps, "attention", overdueRefs, userId, photos);
                return brief;
              });
          })()
        : Promise.resolve(null)),
      // The same queue as one line, for every other question — see `renderAttentionLite`.
      // Never fatal, and never carries an instruction to act on it.
      renderAttentionLite(userId).catch(() => null),
      routeP.then((route) =>
      route.recruiters && !/\brecruit(?:ing)? (?:a |the |my |our )?(?:first |initial |pilot )?(?:cohort|users?|participants?|testers?|customers?)\b/i.test(q)
        ? (() => {
            steps.start("recruiters", "Checking your recruiter list");
            return loadRecruitersForChat(q, 8).then((list) => {
              steps.done("recruiters", {
                label: list.length ? `Found ${plural(list.length, "recruiter")}` : "No recruiters matched",
                refs: toRefs(
                  list.map((r) => ({ id: r.id, name: r.fullName })),
                  "recruiter"
                ),
              });
              return list;
            });
          })()
        : Promise.resolve([] as Recruiters)),
      // The stored calendar window, for a schedule question. Never fatal.
      Promise.all([routeP, parsedP, tzP]).then(([route, parsed, tz]) =>
        route.calendar
          ? (() => {
              steps.start("calendar", "Checking your calendar");
              return loadChatCalendar(userId, parsed, route.availability, new Date(), tz, { recentPast: true })
                .catch(() => null)
                .then((cal) => {
                  const refs = cal?.people.length ? toRefs(cal.people, "contact") : undefined;
                  steps.done("calendar", {
                    label: cal ? `Checked ${plural(cal.eventCount, "meeting")}` : "Checked your calendar",
                    refs,
                  });
                  attachPhotos(steps, "calendar", refs, userId, photos);
                  return cal;
                });
            })()
          : // Every other question still sees the next week and the last two days, quietly — no
            // step, and no block at all when there is nothing in it, so a user with no calendar
            // is never told they have "no meetings".
            loadChatCalendar(userId, null, false, new Date(), tz, { recentPast: true })
              .then((cal) => (cal.eventCount > 0 ? cal : null))
              .catch(() => null)
      ),
      // Depends on ids the client already resolved, so it needs neither the question nor
      // the search. Never fatal: a question with a dead attachment is still a question.
      attachedIds.length
        ? (() => {
            steps.start("attached", `Reading ${plural(attachedIds.length, "person", "people")} you named`);
            return loadAttachedPeople(userId, attachedIds)
              .catch(() => [] as AttachedPerson[])
              .then((people) => {
                const namedRefs = toRefs(
                  people.map((p) => ({ id: p.id, name: p.name })),
                  "contact"
                );
                steps.done("attached", {
                  label: `Read ${plural(people.length, "person", "people")} you named`,
                  refs: namedRefs,
                });
                attachPhotos(steps, "attached", namedRefs, userId, photos);
                return people;
              });
          })()
        : Promise.resolve([] as AttachedPerson[]),
      // Style notes never block an answer: a failed read is "no preferences". A column of
      // the row the access was built from, so no read of their own when that open worked.
      accessP
        .then((access) =>
          access ? writingInstructionsFromRow(access.settings) : loadWritingInstructions(userId)
        )
        .catch(() => null),
      // How big the network is, so "I don't see anyone" is never read off a 12-row page.
      db
        .select({ n: count() })
        .from(contacts)
        .where(eq(contacts.userId, userId))
        .then(([row]) => row?.n ?? null)
        .catch(() => null),
      // Reminders across every view, open commitments and events — on every question, in
      // the user's own zone so "today" is their today. See `@/lib/chat-prefetch`.
      tzP
        .then((tz) => loadChatPrefetch(userId, { tz }))
        .catch(() => EMPTY_PREFETCH),
    ]);

  if (threadId && !thread) throw new Error("Chat not found");
  // Prep is about the meeting's people (meeting_context, in research); the search keeps a few.
  const retrieved = (await routeP).prep ? retrieval.ranked.slice(0, PREP_SEARCH_KEEP) : retrieval.ranked;
  // The contact page's pin wins; otherwise the person a person question resolved to gets the
  // same deeper slice — profile, sixteen interactions, first place in the list.
  const focusContactId = pinnedContactId ?? retrieval.personId;
  // Everyone matching a list or count question, beside any organisation the question named.
  if (retrieval.filterRoster) orgRosters.push(retrieval.filterRoster);

  const priorTurns = rowsToTurns(priorRows);

  let focusRelationship: {
    howMet: string | null;
    metContext: string | null;
    dateMet: Date | string | null;
    firstInteractionAt: Date | string | null;
    lastInteractionAt: Date | string | null;
    nextFollowUpAt: Date | string | null;
  } | null = null;
  if (focusContactId) {
    // Exactly the fields the RankedContact entry below is built from — not the whole row
    // (inline avatar, enrichment blobs) and whole tag rows, to read these.
    const focused = await db.query.contacts.findFirst({
      where: and(eq(contacts.id, focusContactId), eq(contacts.userId, userId)),
      columns: {
        id: true,
        fullName: true,
        preferredName: true,
        company: true,
        school: true,
        title: true,
        location: true,
        email: true,
        phone: true,
        linkedinUrl: true,
        industry: true,
        notes: true,
        aiSummary: true,
        keyFacts: true,
        opportunities: true,
        relationshipScore: true,
        priorityLevel: true,
        closenessTier: true,
        howMet: true,
        metContext: true,
        dateMet: true,
        firstInteractionAt: true,
        lastInteractionAt: true,
        nextFollowUpAt: true,
      },
      with: {
        contactTags: { columns: { tagId: true }, with: { tag: { columns: { name: true } } } },
      },
    });
    if (focused) {
      focusRelationship = focused;
      const focusEntry: RankedContact = {
        id: focused.id,
        fullName: focused.fullName,
        preferredName: focused.preferredName,
        company: focused.company,
        school: focused.school,
        title: focused.title,
        location: focused.location,
        email: focused.email,
        industry: focused.industry,
        notes: focused.notes,
        aiSummary: focused.aiSummary,
        keyFacts: focused.keyFacts || [],
        opportunities: focused.opportunities || [],
        relationshipScore: focused.relationshipScore,
        priorityLevel: focused.priorityLevel,
        closenessTier: focused.closenessTier,
        phone: focused.phone,
        linkedinUrl: focused.linkedinUrl,
        howMet: focused.howMet,
        dateMet: focused.dateMet,
        nextFollowUpAt: focused.nextFollowUpAt,
        tags: focused.contactTags.map((ct) => ct.tag.name),
        rrfScore: 1,
        relevance: 1,
        matchedArms: [],
        filterMatched: true,
      };
      const without = retrieved.filter((c) => c.id !== focusContactId);
      retrieved.splice(0, retrieved.length, focusEntry, ...without.slice(0, 11));
    }
  }

  // Depends on the retrieval above, so it runs after — with the pinned contact's own
  // interactions, the retrieved page's career lines, and the pinned contact's own full
  // profile alongside, since all four are independent of each other and of the search.
  // `getContactProfile` does not depend on `focused` above — it is scoped by userId and
  // contactId and simply returns null for a contact the user does not own — so it belongs
  // in this parallel batch rather than a serial await gated on that lookup.
  const retrievedIds = retrieved.map((c) => c.id);
  const historyP = historicalContext(userId, q, new Map(retrieved.map(c => [c.id, c.fullName]))).catch(() => []);
  if (retrievedIds.length) {
    steps.start("read", `Reading notes on ${plural(retrievedIds.length, "person", "people")}`);
  }
  const [snippets, careerLines, moveLines, focusMsgs, focusProfileData, focusReminders, focusBrief, focusDeep] = await Promise.all([
    loadRecentInteractions(userId, retrievedIds, !!strategyPlan(retrieval.searchQuery, userId)),
    getCareerLines(userId, retrievedIds).catch(() => new Map<string, string>()),
    getRecentMoveLines(userId, retrievedIds).catch(() => new Map<string, string>()),
    focusContactId
      ? db.query.interactions.findMany({
          where: and(eq(interactions.userId, userId), eq(interactions.contactId, focusContactId)),
          // What the timeline lines below read.
          columns: {
            id: true,
            interactionDate: true,
            interactionType: true,
            aiSummary: true,
            rawNotes: true,
          },
          orderBy: [desc(interactions.interactionDate)],
          limit: 16,
        })
      : Promise.resolve([]),
    focusContactId
      ? getContactProfile(userId, focusContactId).catch(() => null)
      : Promise.resolve(null),
    focusContactId
      ? db.query.reminders
          .findMany({
            where: and(
              eq(reminders.userId, userId),
              eq(reminders.contactId, focusContactId),
              eq(reminders.status, "pending")
            ),
            columns: { title: true, dueDate: true },
            orderBy: [reminders.dueDate],
            limit: 5,
          })
          .catch(() => [])
      : Promise.resolve([]),
    focusContactId ? getContactBrief(userId, focusContactId).catch(() => null) : Promise.resolve(null),
    // LinkedIn deep read: how you met, kind, overlap, topics. Empty when it is off.
    focusContactId
      ? loadRelationshipContexts(userId, [focusContactId]).catch(() => new Map<string, RelationshipContext>())
      : Promise.resolve(new Map<string, RelationshipContext>()),
  ]);
  if (retrievedIds.length) {
    // Count the people who actually had something written about them, not the page size —
    // "read notes on 9 people" when six of them are blank would be a lie.
    const withNotes = retrieved.filter((c) => (snippets.get(c.id)?.timeline?.length ?? 0) > 0);
    const focusName = focusProfileData ? retrieved.find((c) => c.id === focusContactId)?.fullName : undefined;
    const readDetail = [
      careerLines.size ? plural(careerLines.size, "career history", "career histories") : null,
      focusName ? `${focusName}'s full profile` : null,
    ].filter(Boolean);
    steps.done("read", {
      label: withNotes.length
        ? `Read notes on ${plural(withNotes.length, "person", "people")}`
        : "No notes written on these people yet",
      detail: readDetail.length ? readDetail.join(" · ") : undefined,
      refs: toRefs(
        withNotes.map((c) => ({ id: c.id, name: c.fullName })),
        "contact",
        FINAL_CONTACT_COUNT
      ),
    });
  }
  const focusProfile =
    [
      renderFocusRelationship(focusRelationship, focusReminders, focusBrief),
      focusContactId ? renderRelationshipBlock(focusDeep.get(focusContactId)) : null,
      renderFocusProfile(focusProfileData),
    ]
      .filter((block): block is string => Boolean(block))
      .join("\n\n") || null;
  if (focusContactId) {
    // The focused contact still gets a deeper slice than the tiers would allow, and now in
    // the same dated shape as everyone else.
    snippets.set(focusContactId, {
      timeline: focusMsgs
        .map((m): ChatTimelineEntry | null => {
          const text = (m.aiSummary || m.rawNotes || "").trim();
          if (!text) return null;
          const date = isoDay(new Date(m.interactionDate));
          const line = `${date} · ${interactionTypeLabel(
            m.interactionType
          )}: ${sanitizeProfileLine(text).slice(0, FOCUS_ENTRY_CHARS)}`;
          return { id: m.id, date, line, location: {
            revision: memorySourceHash({text, occurredAt: new Date(m.interactionDate),
              interactionType: m.interactionType, contactId: focusContactId}),
            textKind: m.aiSummary ? "summary" : "notes", start: 0, length: Math.min(text.length,600),
          } };
        })
        .filter((entry): entry is ChatTimelineEntry => entry !== null)
        .slice(0, 12),
    });
  }

  const userContext = thread?.contextNote?.trim() || null;
  const timeZone = await tzP;
  const scopedQuestion = [
    // Trusted, computed here: the date (relative dates and proposed due dates were guesses
    // without it), who the user is, and how big the network is beyond the ranked page.
    `[Today is ${ymdInZone(new Date(), timeZone)}. Now: ${nowInZone(new Date(), timeZone)} in the user's time zone, ${timeZone}.]`,
    retrieval.aboutUser ? `[${retrieval.aboutUser}]` : null,
    networkSize
      ? `[The user has ${networkSize} contacts in total; the Contacts list below is only the ${retrieved.length} most relevant to this question.]`
      : null,
    focusContactId
      ? `[Focus: answer primarily about the pinned contact id=${focusContactId}. You may use other contacts only for intros/context.]`
      : null,
    userContext ? `[Context provided by the user for this conversation: ${userContext}]` : null,
  ]
    .filter((line): line is string => Boolean(line))
    .concat(q)
    .join("\n\n");

  // Sized by rank under a total char budget — a later, cheaper contact must not be
  // appended out of rank order once the budget runs dry, so this can be a strict prefix
  // of `retrieved`.
  // A recent job move rides on the career line — one short line per person, the same slot
  // and the same budget, so "who just changed jobs?" is answerable without a new field.
  for (const [id, moves] of moveLines) {
    const career = careerLines.get(id);
    careerLines.set(id, career ? `${career} · recent moves: ${moves}` : `Recent moves: ${moves}`);
  }
  const modelContacts = budgetContactsContext(retrieved, snippets, careerLines, retrieval.searchQuery, focusContactId);

  // Roster and attention contacts are as legitimate a recommendation as retrieved ones —
  // they came from the same user's own rows — so they must not be filtered out for being
  // outside the retrieval pass. But the retrieval side of the allow-list must reflect what
  // the model actually saw, not everything retrieved — budgetContactsContext can drop
  // trailing contacts once the char budget runs out.
  const allowedContacts = new Set([
    ...modelContacts.map((c) => c.id),
    // An attached person is in the prompt whether or not retrieval found them, so they
    // must be recommendable — otherwise the model names them and the filter drops the card.
    ...attachedPeople.map((p) => p.id),
    ...orgRosters.flatMap((r) => r.people.map((p) => p.id)),
    ...(attention?.overdue.map((c) => c.id) ?? []),
    ...(attention?.suggestions.map((c) => c.id) ?? []),
    // On a meeting the calendar block lists: someone the user knows, by their own invite.
    ...(calendar?.people.map((p) => p.id) ?? []),
    // Someone a cited note is about is someone the user knows, found or not by the search.
    ...retrieval.notePeople.map((p) => p.id),
  ]);
  // Every name paired with an id in `allowedContacts`, for a proposed action's preview text
  // ("Log a note on Ada Lovelace…") — same sources, same order, so a name is never missing
  // for an id the allowlist itself accepts.
  // The calendar's names first: it says "a contact" for someone it cannot name, and a later
  // source's real name must win.
  const contactNames = new Map<string, string>([
    ...(calendar?.people.map((p): [string, string] => [p.id, p.name]) ?? []),
    ...modelContacts.map((c): [string, string] => [c.id, c.fullName]),
    ...attachedPeople.map((p): [string, string] => [p.id, p.name]),
    ...orgRosters.flatMap((r) => r.people.map((p): [string, string] => [p.id, p.name])),
    ...(attention?.overdue.map((c): [string, string] => [c.id, c.name]) ?? []),
    ...(attention?.suggestions.map((c): [string, string] => [c.id, c.name]) ?? []),
    ...retrieval.notePeople.map((p): [string, string] => [p.id, p.name]),
  ]);
  const reminderTitles = new Map(prefetch.reminderRows.map((r) => [r.id, r.title]));
  const openReminders = prefetch.reminders;
  const allowedRecruiters = new Set(recruitersForChat.map((r) => r.id));
  const maxScore = Math.max(1, ...recruitersForChat.map((r) => r.score));

  return {
    q,
    timeZone,
    thread: thread ?? null,
    priorTurns,
    route: await routeP,
    retrieved,
    snippets,
    scopedQuestion,
    userContext,
    historicalRecords: memoriesForPrompt(await historyP),
    historicalLines: await historyP,
    memories: memoriesForPrompt([
      ...await memoriesP,
      ...(await projectsP).filter(p=>p.decision!=="forgotten").slice(0,5).map(p=>({
        text: ["ended","rejected"].includes(p.decision)
          ? "User marked this priority "+p.decision+": "+p.title
          : "Possible priority ("+p.decision+", "+p.date.toISOString().slice(0,10)+"): "+(p.detail || [p.title,p.summary].filter(Boolean).join(" — "))
      })),
    ]),
    attachedFiles: attachmentsForPrompt(
      options.attachments ?? [],
      priorRows.flatMap((row) => (row.role === "user" ? (row.attachments ?? []) : []))
    ),
    searchNotice: retrieval.searchNotice,
    goals: retrieval.goals,
    userSchools: retrieval.userSchools,
    orgRosters,
    attention,
    attentionLite,
    calendar,
    recruitersForChat,
    attachedPeople,
    // The promoted @mention is already the focus; rendering it again would double its weight.
    attachedContext: renderAttachedPeople(attachedPeople.filter((p) => p.id !== focusContactId)),
    notePassages: retrieval.notePassages,
    allowedContacts,
    contactNames,
    allowedRecruiters,
    modelContacts,
    openReminders,
    reminderTitles,
    commitments: prefetch.commitments,
    events: prefetch.events,
    commitmentIds: prefetch.commitmentIds,
    eventIds: prefetch.eventIds,
    focusProfile,
    writingInstructions,
    access: await accessP,
    modelRecruiters: recruitersForChat.map((r) => ({
      id: r.id,
      fullName: r.fullName,
      firm: r.firm,
      specialty: r.specialty,
      avgRating: r.avgRating,
      logCount: r.logCount,
      personalRating: r.personalRating,
      status: r.status,
      notes: r.notes,
      piiUnlocked: r.piiUnlocked,
      relevance: r.score / maxScore,
    })),
    filterRecommendations: (raw) =>
      (raw || [])
        .filter((r) => {
          if (r.recruiter_id) return allowedRecruiters.has(r.recruiter_id);
          if (r.contact_id) return allowedContacts.has(r.contact_id);
          return false;
        })
        // The draft is text a model wrote from records that can carry text someone else typed,
        // and it becomes an editable, sendable message. Strip what a reader cannot see.
        .map((r) =>
          typeof r.draft_message === "string"
            ? { ...r, draft_message: sanitizeDraft(r.draft_message) }
            : r
        ),
  };
}

/**
 * What the answer's directives may point at (`@/lib/chat-directives`): every person the
 * answer may name, with the role line retrieval or a roster knows, and every roster keyed
 * the way the prompt showed it (`r1`, `r2`, …). Built from the context alone — nothing here
 * is new to the user, it is what the model was already shown.
 */
export function buildChatBlocks(ctx: ChatContext): ChatBlocks {
  const subtitle = new Map<string, string>();
  for (const roster of ctx.orgRosters) {
    for (const p of roster.people) if (p.title) subtitle.set(p.id, p.title);
  }
  // Retrieval's own row wins: the same "title · company" line the cards have always shown.
  for (const c of ctx.retrieved) {
    const line = [c.title, c.company].filter(Boolean).join(" · ");
    if (line) subtitle.set(c.id, line);
  }
  return {
    people: Object.fromEntries(
      [...ctx.contactNames].map(([id, name]) => [id, { name, subtitle: subtitle.get(id) ?? null }])
    ),
    lists: Object.fromEntries(
      ctx.orgRosters.map((r, i) => [
        `r${i + 1}`,
        { label: r.name, total: r.total, truncated: r.truncated, people: r.people },
      ])
    ),
  };
}
