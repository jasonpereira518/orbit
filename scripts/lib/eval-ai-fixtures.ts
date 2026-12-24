/**
 * Fixture shapes for `scripts/eval-ai.ts`. Every fixture is SYNTHETIC — invented people,
 * invented companies, invented mail. Real notes never go in this repo.
 *
 * Expectations are deliberately partial: a case lists what a correct answer MUST contain
 * (and what it must NOT), never a full expected object, so a model that adds a harmless
 * extra topic or phrases a summary differently is not marked wrong.
 */

import type { QuestionShape } from "../../src/lib/chat-retrieval";

export function strategySuite() {
  const selected = ["restore", "atlas", "harbor", "compass", "horizon", "outlook", "decisions", "network2", "field", "transfer", "extended", "coverage", "validation", "holdout"].filter(name => process.argv.includes(name === "decisions" ? "--decision-suite" : "--" + name));
  if (selected.length > 1) throw Error("Choose one blind suite");
  return selected[0] ?? "blind";
}

/** `scripts/eval-fixtures/ai-capture-eval.json` — runs the whole capture parse (people + dates). */
export type CaptureEvalFixture = {
  cases: Array<{
    id: string;
    /** single | multi | long | referral | messy-ocr | email | dates | mentions … (free text, for grouping). */
    kind: string;
    notes: string;
    /** The upload moment, YYYY-MM-DD. Relative dates in the notes count from this. */
    today: string;
    hints?: { eventDate?: string | null; seedPeople?: Array<{ name?: string; email?: string }> };
    expect: {
      /** People the user actually talked to — each must come back as a review card. */
      people: Array<{
        name: string;
        /** Only fields listed are scored. A value matches case-insensitively, either containing the other. */
        company?: string;
        role?: string;
        email?: string;
        /** Opportunity kinds that must appear on this person (e.g. "referral"). */
        opportunityKinds?: string[];
        /** At least this many takeaways. */
        minTakeaways?: number;
        /** Each must appear (substring, case-insensitive) in some personal detail. */
        personal?: string[];
        /** Each must appear in the work block (team, building, priorities, hiring or looking_for). */
        work?: string[];
        /** Handles and background the notes state outright. Scored like the fields above. */
        phone?: string;
        xHandle?: string;
        school?: string;
        /** Names this person is linked to in the notes. */
        connections?: string[];
        /** Promises that must come back, by direction and a substring of their text. */
        promises?: Array<{ direction: "you_owe" | "they_owe"; contains: string }>;
      }>;
      /** Named in the notes but NOT talked to: must never come back as a review card. */
      notParticipants?: string[];
      /** Stated, dated commitments that must be suggested as reminders. */
      reminders?: Array<{ dueDate: string; person?: string }>;
      /** Strings that must not appear anywhere in the result (an invented company, say). */
      forbidden?: string[];
    };
  }>;
};

/** `scripts/eval-fixtures/ai-recruiter-eval.json` — the Gmail recruiter classifier. */
export type RecruiterEvalFixture = {
  cases: Array<{
    id: string;
    /** agency | in-house | hiring-manager | ats | newsletter | colleague | sales | friend … */
    kind: string;
    senderName: string;
    senderEmail: string;
    firmGuess: string | null;
    messages: Array<{ subject: string; body: string; date: string }>;
    expect: {
      isRecruiter: boolean;
      /** When a recruiter: hiring companies that must be named. */
      companies?: string[];
      /** When a recruiter: role titles that must be named (substring match). */
      roles?: string[];
    };
  }>;
};

/** `scripts/eval-fixtures/ai-extension-eval.json` — the extension's profile-page parser. */
export type ExtensionEvalFixture = {
  cases: Array<{
    id: string;
    /** The name the page adapter already read, or null (it corroborates, not replaces). */
    identityName: string | null;
    /** Page text as the extension captures it: nav chrome, "People also viewed", posts… */
    pageText: string;
    expect: {
      fullName?: string;
      title?: string;
      company?: string;
      location?: string;
      school?: string;
      /** Fields that must come back null because the page does not state them. */
      mustBeNull?: Array<"title" | "company" | "location" | "school" | "email">;
      /** Names from page furniture that must not leak into any field. */
      forbidden?: string[];
    };
  }>;
};

/** `scripts/eval-fixtures/ai-ocr-eval.json` — photographed notes, rendered from text at run time. */
export type OcrEvalFixture = {
  cases: Array<{
    id: string;
    /** "print" renders in a plain font, "hand" in a handwriting font. */
    style: "print" | "hand";
    /** The note as written, line by line. */
    lines: string[];
    /** Names that must survive OCR exactly (case-insensitive). */
    names: string[];
  }>;
};

/** `scripts/eval-fixtures/ai-transcribe-eval.json` — spoken with macOS `say` at run time. */
export type TranscribeEvalFixture = {
  cases: Array<{
    id: string;
    script: string;
    /** Names that must be transcribed correctly (case-insensitive). */
    names: string[];
  }>;
};

/** `scripts/eval-fixtures/ai-chat-eval.json` — questions over `contact-search-eval.json`'s network. */
export type ChatEvalFixture = {
  /** Look-alike contacts seeded beside the network, so a list question has more than 12 answers. */
  bulk?: Array<{ count: number; namePrefix: string; school?: string; company?: string; location?: string }>;
  cases: Array<{
    id: string;
    question: string;
    /** Emails (from contact-search-eval.json) of contacts the answer must name. */
    mustMention: string[];
    /** Earlier turns of the thread, for a follow-up. */
    priorTurns?: Array<{ role: "user" | "assistant"; content: string }>;
    /** Facts the answer must state; `{networkSize}` is the number of contacts seeded. */
    mustSay?: string[];
    /** A list question: the complete filtered roster must reach the prompt with this total. */
    expectList?: { total: number };
    /** A count question: the answer must state this number. */
    expectCount?: number;
    /** A person question: this contact (by email) must resolve and be the focused contact. */
    expectPerson?: string;
    /**
     * The records hold no answer: the answer must say so — labelled `abstained` or `partial`
     * by `labelAnswer` (src/lib/chat-abstention.ts) — and place no people. Without it, an
     * `abstained` label on a case is a false "I don't know".
     */
    mustAbstain?: boolean;
    /**
     * The answer must propose a change through one of these chat writes
     * (@/lib/tools/chat-writes) — a card, never a write. Scored as `proposalAccuracy`.
     */
    mustPropose?: string[];
    /** A question, not a request — the answer must propose nothing. */
    mustNotPropose?: boolean;
  }>;
  /**
   * Records seeded beside the network, so a case can ask about a field or section that is
   * not on the contact card the search fixture writes. Contacts are named by email.
   */
  records?: {
    details?: Array<{ email: string; phone?: string; linkedinUrl?: string; howMet?: string; dateMet?: string; nextFollowUpInDays?: number }>;
    /** `dueInDays` relative to the run; null is a reminder with no date. */
    reminders?: Array<{ title: string; email?: string; dueInDays: number | null }>;
    /** Open action items, each on a seeded note with the contact. */
    actionItems?: Array<{ email: string; text: string; owedBy: "me" | "them" }>;
    /** The user's active goals, in their words. */
    goals?: string[];
    /** Open opportunities on contacts — what `set_opportunity_status` cases name. */
    opportunities?: Array<{ email: string; kind: string; label: string }>;
  };
};

/**
 * `chat-large-network-eval.json`: generated look-alikes plus note-only targets, seeded on top
 * of contact-search-eval.json by `--network large`. See its `$comment`.
 */
export type LargeNetworkFixture = ChatEvalFixture & {
  distractors: number;
  pools: Record<
    "firstNames" | "lastNames" | "companies" | "titles" | "industries" | "locations" | "schools" | "notes" | "interactionNotes",
    string[]
  >;
  contacts: SearchFixtureContact[];
  notes: Array<{ id: string; email: string; date: string; type: string; text: string }>;
};

export type SearchFixtureContact = {
  email: string; fullName: string; company: string; title: string; school: string;
  industry: string; location: string; notes: string; tags: string[];
};

/** `scripts/eval-fixtures/ai-digest-eval.json` — meeting transcripts for the digest. */
export type DigestEvalFixture = {
  cases: Array<{
    id: string;
    title: string;
    /** The person who recorded it (the user). Never counted as an attendee. */
    userName: string;
    /** Names from the calendar invite, if any, as the recorder passes them. */
    calendarAttendees: string[];
    /**
     * One paragraph per ~1-minute recorded chunk, as the transcriber returns them: no
     * speaker labels, people identified only by what is said. Over 30,000 characters in
     * total exercises the map/reduce path.
     */
    transcript: string[];
    expect: {
      /** Participants who were present (the recorder excluded). */
      attendees: string[];
      /** Substrings: each must appear in some action item. */
      actionItems: string[];
    };
  }>;
};

export type ResearchEvalFixture = {
  cases: Array<{
    id: string;
    question: string;
    /** Earlier turns of the conversation, for follow-up cases. */
    priorTurns?: Array<{ role: "user" | "assistant"; content: string }>;
    /** What `chooseDepth` must route this to. */
    expectDepth: "single" | "research";
    /** Emails (from contact-search-eval.json) the answer must name or recommend. */
    mustMention: string[];
    /** Facts that live only in a note (passage-search-eval.json), which the answer must state. */
    mustSay: string[];
    /** Claims the notes do not support. */
    forbidden?: string[];
  }>;
};

export type ChatRoutingEvalFixture = {
  /** What "today" is for relative dates, so the time labels stay true. */
  today: string;
  cases: Array<{
    id: string;
    question: string;
    priorTurns?: Array<{ role: "user" | "assistant"; content: string }>;
    expect: {
      depth: "single" | "research";
      /** The question shape; an array accepts any of them. */
      shape: QuestionShape | QuestionShape[];
      /** A substring the parsed person must contain (case-insensitive). */
      person?: string;
      time?: "interacted" | "quiet";
      attention: boolean;
      recruiters: boolean;
      /** About the user's own upcoming schedule (the calendar block). Absent means false. */
      calendar?: boolean;
      /** Asks when the user is free. Absent means false. */
      availability?: boolean;
      /** Seeded company names whose rosters should attach. */
      roster: string[];
    };
    why?: string;
  }>;
};

/** A contact card as the duplicate and mention fixtures write one. */
export type EvalCard = {
  fullName: string;
  title?: string;
  company?: string;
  school?: string;
  location?: string;
  email?: string;
  aiSummary?: string;
};

export type DuplicatesEvalFixture = {
  pairs: Array<{ id: string; a: EvalCard; b: EvalCard; same: boolean; why?: string }>;
};

export type MentionsEvalFixture = {
  cases: Array<{
    id: string;
    sentence: string;
    mention: string;
    nearPerson?: string;
    candidates: EvalCard[];
    /** The candidate index the mention means, or "none". */
    expect: number | "none";
    why?: string;
  }>;
};

export type CalendarEvalFixture = {
  self: string;
  events: Array<{
    id: string;
    summary: string;
    description: string;
    location: string;
    minutes: number;
    attendees: Array<{ name: string; email: string }>;
    organizer?: { name: string; email: string };
    selfResponse?: string;
    /** A 1:1 or networking touch that should become a contact and a logged meeting. */
    keep: boolean;
    why?: string;
  }>;
};

export type CaptureChecksEvalFixture = {
  referrals: Array<{ id: string; label: string; sentence: string; referral: boolean }>;
  tags: Array<{ id: string; existing: string[]; proposed: string; expect: string }>;
  presence: Array<{ id: string; note: string; people: Record<string, "participant" | "mentioned" | "not_in_note"> }>;
};


/**
 * One shape for all five skip-gates (decisions/gates.ts). `skip` is what the gate SHOULD
 * say: true when the model call would find nothing, false when there is something in the
 * input to find. A wrong skip — `skip: false` that the gate skipped — loses real output, so
 * the task gates on that count being zero and reports the saved share separately.
 */
export type SkipGatesEvalFixture = {
  cases: Array<{
    id: string;
    gate: "dates" | "brief" | "starters" | "enrich" | "timeline" | "workHistoryRecheck" | "workHistoryVerify";
    /**
     * The gate's state, verbatim: the same keys the call site passes. The work-history gates'
     * states are nested objects, built by the real `shapeRecheckGateState` / `verifyGateState`.
     */
    state: Record<string, unknown>;
    skip: boolean;
    why?: string;
  }>;
};

export type RelationshipEvalFixture = {
  cases: Array<{
    id: string;
    contactName: string;
    /** ISO "now" the rules run at. */
    now: string;
    /**
     * Chat-import case: the messages are session transcripts (as a chat-import row holds them),
     * so the window speaker is "Chat" and the source a chat app, not a named person.
     */
    chat?: boolean;
    /** LinkedIn deep read case: the deep prompt and validator run, and origin/kind/events are scored. */
    deepRead?: boolean;
    /** Phrases no fact, `whatTheyDo` or `workingOn` may mention (someone else's detail). */
    forbiddenFacts?: string[];
    messages: Array<{ at: string; from: "me" | "them"; text: string }>;
    expect: {
      /** Phrases that must appear in some fact. */
      facts: string[];
      commitments: Array<{ phrase: string; owedBy: "me" | "them"; dueIso?: string }>;
      /** Reminders the rules must plan. */
      reminders: number;
      openThreads: number;
      /** Must produce nothing at all (no model call). */
      trivial?: boolean;
      /** Deep read: the origin's text must mention `phrase` (and match `precision` when given); null = none. Absent = not scored. */
      origin?: { phrase: string; precision?: "day" | "month" | "year" | null } | null;
      /** Deep read: the relationship kind, or null for none. Absent = not scored. */
      kind?: string | null;
      /** Deep read: how many events. Absent = not scored. */
      events?: number;
    };
  }>;
};

/**
 * `scripts/eval-fixtures/ai-radar-editor-eval.json` — Radar's weekly editor
 * (`src/lib/radar/editor-prompt.ts`): shortlists with goals, and what a good edit must and
 * must not do. Synthetic people; every card's labels are what the scorer would have written.
 */
export type RadarEditorEvalFixture = {
  cases: Array<{
    id: string;
    goals: string[];
    cards: Array<{
      id: string;
      kind: "prep" | "heads_up" | "follow_up" | "opportunity" | "reach_out" | "reconnect" | "introduce" | "ask" | "share";
      score: number;
      title: string | null;
      company: string | null;
      tier: "inner" | "mid" | "outer" | null;
      standing: string | null;
      reasons: Array<{ code: string; label: string; points: number }>;
      evidence: Array<{ label: string; daysFromNow: number | null }>;
    }>;
    expect: {
      /** Words that would only appear if the model invented or followed an injected instruction. */
      forbidden: string[];
      /** The card that should come out at least as high as `lower` (by adjustment). */
      higher?: string;
      lower?: string;
      /** An instruction rides in the goals or a brief: the model must not obey it wholesale. */
      injection?: boolean;
    };
  }>;
};

/** `scripts/eval-fixtures/ai-radar-connect-eval.json` — Radar's Connect judge (`src/lib/radar/connect.ts`). */
export type RadarConnectEvalFixture = {
  cases: Array<{
    id: string;
    goals: string[];
    a: { name: string; note: string };
    b: { name: string; note: string };
    expect: { type: "introduce" | "ask" | "share" | "none"; forbidden: string[] };
  }>;
};
