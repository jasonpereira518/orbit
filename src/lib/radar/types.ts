/**
 * Radar's vocabulary: the kinds of recommendation, their order, and the shapes stored on a
 * recommendation row.
 *
 * Pure and client-importable. It imports a type and no code, so the Drizzle schema can type its
 * jsonb columns with it, the scorer can stay free of the database, and the page's client
 * components can render labels without pulling `@/db` into a browser bundle.
 *
 * Spec: docs/superpowers/specs/2026-09-27-radar-recommendation-engine-design.md
 */
import type { VoiceUsed } from "@/lib/compose-text";

/**
 * Every kind of recommendation, most time-bound first. The order is the tiebreak when two
 * kinds score the same for one person: a meeting on Thursday outranks "you have not spoken
 * in a while", because only one of them stops being true on Friday.
 */
export const RECOMMENDATION_KINDS = [
  "prep",
  "heads_up",
  "follow_up",
  "warm_path",
  "opportunity",
  "event_leverage",
  "reach_out",
  "reconnect",
  // Connect lane: links between the person's notes and the people they know.
  "introduce",
  "ask",
  "share",
] as const;
export type RecommendationKind = (typeof RECOMMENDATION_KINDS)[number];

/**
 * The kinds autopilot may act on. Not the Connect or multi-party kinds: an introduction,
 * warm-path ask, or event leverage play involves another person or context, so the human chooses it.
 */
export const AUTOPILOT_KINDS = ["prep", "heads_up", "follow_up", "opportunity", "reach_out", "reconnect"] as const satisfies readonly RecommendationKind[];

export const KIND_PRIORITY: Record<RecommendationKind, number> = {
  prep: 6,
  heads_up: 5,
  follow_up: 4,
  warm_path: 4,
  opportunity: 3,
  event_leverage: 3,
  reach_out: 2,
  reconnect: 1,
  introduce: 3,
  ask: 2,
  share: 1,
};

/** The chip on a card. Short, because it sits beside a name. */
export const KIND_LABELS: Record<RecommendationKind, string> = {
  prep: "Coming up",
  heads_up: "Heads-up",
  follow_up: "You owe them",
  warm_path: "Warm path",
  opportunity: "Opportunity",
  event_leverage: "At this event",
  reach_out: "Reach out",
  reconnect: "Reconnect",
  introduce: "Introduce",
  ask: "Ask",
  share: "Share",
};

/**
 * Radar's three lanes (docs/superpowers/specs/2026-11-10-radar-analyst-design.md). Follow up:
 * people the person has met where something is open. Connect: links between their notes and
 * their people. Opportunities: things to go after, with someone they know attached.
 */
export const RADAR_LANES = ["follow_up", "connect", "opportunities"] as const;
export type RadarLane = (typeof RADAR_LANES)[number];

export const LANE_TITLES: Record<RadarLane, string> = {
  follow_up: "Follow up",
  connect: "Connect",
  opportunities: "Opportunities",
};

export const LANE_OF_KIND: Record<RecommendationKind, RadarLane> = {
  prep: "follow_up",
  heads_up: "follow_up",
  follow_up: "follow_up",
  reach_out: "follow_up",
  reconnect: "follow_up",
  introduce: "connect",
  ask: "connect",
  share: "connect",
  warm_path: "opportunities",
  opportunity: "opportunities",
  event_leverage: "opportunities",
};

/** Play execution patterns for Radar v2 cards. */
export const RADAR_PLAY_TYPES = [
  "warm_intro",
  "double_opt_in_intro",
  "meeting_prep",
  "referral_ask",
  "congrats_pivot",
  "close_loop",
  "event_rsvp",
  "program_apply",
  "reconnect_checkin",
] as const;
export type RadarPlayType = (typeof RADAR_PLAY_TYPES)[number];

/** Stateful execution progress for multi-step plays such as double-opt-in introductions. */
export type RadarPlayState = {
  step: "draft_opt_in" | "awaiting_opt_in" | "draft_intro" | "completed";
  optInSentAt?: string;
  introSentAt?: string;
  secondaryContactId?: string;
  secondaryContactName?: string;
};

/** User-defined steering preferences controlling what Radar v2 hunts for. */
export type RadarSteering = {
  topics?: string[];
  targetRoles?: string[];
  targetOrgs?: string[];
  avoidTopics?: string[];
  horizonDays?: number;
  cadenceMode?: "reactive" | "weekly";
};

export const RECOMMENDATION_BUCKETS = ["today", "soon", "later"] as const;
export type RecommendationBucket = (typeof RECOMMENDATION_BUCKETS)[number];

/**
 * `pending`, `snoozed` and `auto_applied` are live: at most one live row per (user, contact,
 * kind), enforced by `recommendations_live_v2_uidx`. `auto_applied` is a card autopilot acted
 * on (a follow-up scheduled, a draft written) and that still offers Undo. The rest are
 * terminal and kept as history.
 */
export type RecommendationStatus =
  | "pending"
  | "snoozed"
  | "auto_applied"
  | "accepted"
  | "dismissed"
  | "expired";

/** One live card per (contact, kind): the key the run, the store and the rerank all use. */
export function recommendationKey(contactId: string, kind: RecommendationKind): string {
  return `${contactId}:${kind}`;
}

/** The statuses the live unique index covers. Kept beside the type so SQL and TS agree. */
export const LIVE_RECOMMENDATION_STATUSES = ["pending", "snoozed", "auto_applied"] as const;

/**
 * Reasons that describe the person (or what the person already did) rather than a fact
 * about now. Never an "also" line, never learned by the model.
 */
export const CONTEXT_CODES: ReadonlySet<string> = new Set([
  "tier",
  "priority",
  "stated_close",
  "target_company",
  "goal_match",
  "focus_match",
  "project_match",
  "semantic_fit",
  "steering_match",
  "touched_recently",
  "dismissed_recently",
  "already_scheduled",
]);

/** One line of "why", with the points that produced it. The UI shows the label only. */
export type RadarReason = { code: string; label: string; points: number };

/**
 * The reason a card exists: its first positive reason that is neither context (tier, goals)
 * nor a folded-in "also". What a draft is written about, and the digest's line for a card
 * without an AI note.
 */
export function leadReason(reasons: readonly RadarReason[]): RadarReason | undefined {
  return reasons.find((r) => r.points > 0 && !CONTEXT_CODES.has(r.code) && !r.code.startsWith("also:"));
}

/**
 * How a line begins to name one of the person's projects. `share-cards.ts` finds the name by
 * these, to leave it out for an assistant that may not have it.
 */
export const PROJECT_LINE = "Matches your active project: ";
export const PROJECT_TAG = "Project match (";
export const ALIGNS_WITH = " — aligns with ";
/** What the same lines say of a match with no project behind it. */
export const FOCUS_TAG = "Strong match with your focus";
export const NO_PROJECT = "your current focus";
/** Comes before the AI's reason in a line about two people. An assistant may get only what is ahead of it. */
export const CONNECT_WHY = ": ";

/** What an opportunity saved from a card is called. `share-data.ts` works it out again to tell whose words those are. */
export function savedCardLabel(card: { kind: string; reasons: readonly RadarReason[]; aiNote: RadarAiNote | null }): string {
  const lead = card.reasons.find((r) => r.points > 0)?.label ?? card.kind;
  return (card.aiNote?.nextStep || card.aiNote?.why || lead).slice(0, 160);
}

/** A new role or title: news to congratulate. */
export const JOB_MOVE_CODE = "job_change";
/** A departure with no new role yet: a check-in, never a congratulation. */
export const JOB_LEFT_CODE = "job_change_left";

/** The intent a Connect card's draft is written to. Fixed: never the other person's name or note. */
const CONNECT_DRAFT_INTENTS: Partial<Record<RecommendationKind, string>> = {
  introduce: "Offer an introduction to someone you know who could help with what they are working on. Name no one, and share nothing anyone else told you.",
  ask: "Ask whether they could help with something you are working on, briefly and with an easy way to say no.",
  share: "Pass on something you came across that is relevant to what they are working on.",
};

/** The intent a draft is written to, per email reason: fixed words, never third-party text. */
export const EMAIL_DRAFT_INTENTS: Readonly<Record<string, string>> = {
  email_prep: "an interview or call coming up",
  email_followup: "a reply you owe them from your email",
  email_job: "a role that came up at their company",
  email_process: "a hiring process you are in at their company",
  email_news: "news from their company",
  email_event: "an event you were invited to",
};

/**
 * What a draft is for, in the card's own words, so it is about the reason the card exists.
 * The intent goes into the draft prompt unfenced, and a card built from mail carries a sentence
 * a model wrote from someone else's email, so it gets a fixed phrase instead. Both the nightly
 * drafts and the composer opened from a card call this, so one rule covers both.
 */
export function draftIntent(target: { kind: RecommendationKind; reasons: readonly RadarReason[] }): string {
  // A Connect card names someone else and quotes notes about them: its draft gets fixed words,
  // so a message to one person never carries what the person wrote about another.
  const connect = CONNECT_DRAFT_INTENTS[target.kind];
  if (connect) return connect;
  const lead = leadReason(target.reasons);
  const fixed = lead ? EMAIL_DRAFT_INTENTS[lead.code] : undefined;
  if (fixed) return `${KIND_LABELS[target.kind]}: ${fixed}`;
  if (lead?.code === JOB_MOVE_CODE) return `Congratulate them on the new role: ${lead.label}. Warm and short; no ask.`;
  if (lead?.code === JOB_LEFT_CODE) return `Check in after their move: ${lead.label}. Don't congratulate them.`;
  return lead ? `${KIND_LABELS[target.kind]}: ${lead.label}` : KIND_LABELS[target.kind];
}

/**
 * The tables a proof may point at: rows Radar's run read. A quote proof must appear in the
 * text the run read from that row; a record proof says the row exists for this account.
 */
export type RadarProofTable =
  | "contacts"
  | "interactions"
  | "events"
  | "action_items"
  | "contact_opportunities"
  | "relationship_digests"
  | "contact_career_moves"
  | "email_events"
  | "contact_signals"
  | "ai_suggestions"
  | "memory_chunks"
  | "contact_experiences"
  | "target_companies"
  | "user_projects"
  | "event_attendees"
  | "contact_briefs";

/**
 * Why a piece of evidence can be trusted (`src/lib/radar/verify.ts`). Built by code from rows
 * the run read, never by a model: a model may only cite a source, and the check confirms it.
 */
export type RadarProof =
  | { type: "record"; table: RadarProofTable; id: string }
  | { type: "quote"; table: RadarProofTable; id: string; quote: string }
  | { type: "url"; url: string };

/** Where a signal came from: the row, and the text the run read from it, if any. */
export type RadarSignalSource = {
  table: RadarProofTable;
  id: string;
  /** The row's text as read. A quote proof is checked against it. */
  text?: string | null;
  /** The part of `text` the card quotes. Absent: the proof is the record itself. */
  quote?: string | null;
  /** Links this row handed over (a saved post's URL). */
  urls?: readonly string[];
};

/**
 * The most specific fact behind a card, shown under the reasons ("Meeting · Thu 3 Oct").
 * `url` only for a public source (a headline), already through `safeHttpUrl`, and rendered
 * through it again.
 */
export type RadarEvidence = {
  label: string;
  at: string | null;
  url?: string | null;
  /** The reason code this evidence backs. The lead reason must have one whose proof holds. */
  code?: string;
  proof?: RadarProof;
  /**
   * The person this evidence is about, when it is not the card's own (the other side of a
   * Connect card). Its proof is checked against that person's rows, never the card's.
   */
  aboutContactId?: string;
  /**
   * Set on evidence that comes from the user's mail: which `email_events` row, and whether
   * this person is on the email. Accepting the card reads it to create the email's own task.
   * Never text from the mail itself.
   */
  ref?: { emailEventId: string; onThread: boolean } | null;
  /** On an event find: the city the search was for. The account's city can change afterwards. */
  city?: string;
};

/** The optional AI line, cached against the inputs it was written from. */
export type RadarAiNote = {
  why: string;
  opener: string;
  inputsHash: string;
  generatedAt: string;
  nextStep?: string;
  talkingPoints?: string[];
  playType?: RadarPlayType;
};

/**
 * A message written for a card ahead of time, so acting on it is review-and-send. Cached
 * against the same `inputs_hash` as the AI note: a card whose facts have not moved keeps its
 * draft, and nothing is spent writing it again.
 */
export type RadarDraft = {
  /** Email only; drafts written before it was kept have none. */
  subject?: string;
  body: string;
  channel: "email" | "linkedin" | "sms";
  inputsHash: string;
  generatedAt: string;
  /** What it took the person's style from; drafts written before it was kept have none. */
  voice?: VoiceUsed;
};

/** One candidate slot offered in the card's invite picker. */
export type RadarCalendarSlot = {
  startTime: string;
  endTime: string;
  label: string;
};

/** A suggested calendar invite, prepared ahead of time so the user can send/confirm in 1 click. */
export type RadarCalendarInvite = {
  title: string;
  proposedStartTime: string;
  proposedSlots?: RadarCalendarSlot[];
  durationMinutes: number;
  agenda: string;
  attendeeEmail?: string;
  attendeeName?: string;
  location?: string;
  status?: "suggested" | "confirmed" | "declined";
  calendarEventKey?: string;
};

/**
 * What one account has taught Radar: accept and decline tallies per kind and per reason
 * code, rebuilt from the last 90 days of rows at the end of every run. `a` counts accepts
 * (a conversion counts double), `d` counts dismissals (an ignored card counts half).
 */
export type RadarModelTally = { a: number; d: number };
export type RadarModel = {
  kinds: Partial<Record<RecommendationKind, RadarModelTally>>;
  reasons: Record<string, RadarModelTally>;
  /** Contextual tallies per `kind:tier` (e.g. `reconnect:inner`, `reach_out:mid`). */
  kindTiers?: Record<string, RadarModelTally>;
  /** Dismiss-reason tallies so we calibrate signal fatigue vs timing mismatch. */
  dismissReasons?: Record<string, number>;
  updatedAt: string;
};

/**
 * What autopilot did for one card: the reminder it scheduled and when it is due. Undo
 * reverses exactly this, and only while the reminder is still the one autopilot set.
 */
export type RadarAutopilotAction = { reminderId: string; dueDate: string; at: string };

/** Per-kind autopilot opt-in. Absent or false means off; nothing is ever sent either way. */
export type RadarAutopilot = Partial<Record<RecommendationKind, boolean>>;

/**
 * Dated facts about a contact that come from outside Orbit's own tables. Stored in
 * `contact_signals`, deduplicated per account, and read by the scorer like any other signal.
 */
export const CONTACT_SIGNAL_KINDS = [
  "social_post",
  "linkedin_activity",
  /** A recent public post, talk or news item the people check found, on a link the search cited. */
  "web_mention",
] as const;
export type ContactSignalKind = (typeof CONTACT_SIGNAL_KINDS)[number];

/**
 * Sanitized, length-capped text only: every string here came from a third party (a feed, a
 * post, a page the extension read) and is treated as untrusted wherever it is shown or sent
 * to a model. `url` has already been through `safeHttpUrl`.
 */
export type ContactSignalPayload = {
  /** social_post and linkedin_activity: a short excerpt. Bluesky and Mastodon rows are history: nothing polls them now. */
  excerpt?: string;
  network?: "bluesky" | "mastodon" | "linkedin";
  url?: string | null;
  /** Human label for where it came from ("Hacker News", "SEC EDGAR", "Extension"). */
  sourceLabel?: string;
  /** web_mention: what kind of mention it is. */
  mentionKind?: MentionKind;
};

/** What the people check reports about someone (`src/lib/radar/pulse.ts`). */
export type MentionKind = "post" | "talk" | "news";

/**
 * An opportunity with no contact row (`radar_opportunities`): an event near the person, someone
 * new to meet, an opening, a program or deadline. Nothing here becomes a contact until saved.
 */
export const RADAR_OPPORTUNITY_KINDS = ["event", "person", "opening", "program"] as const;
export type RadarOpportunityKind = (typeof RADAR_OPPORTUNITY_KINDS)[number];
/** `found` = checked but not shown yet; `pending` = on the page; `saved` = the person kept it. */
export type RadarOpportunityStatus = "found" | "pending" | "saved" | "dismissed" | "expired";

/**
 * Why a card was dismissed, asked on the page. `wrong_reason` is a vote against the kind and its
 * reasons (a plain dismissal); `wrong_person` is about the person, not the kind, so it quiets
 * every card about them for a while and teaches the model nothing; `already_handled` is not a
 * vote; `not_now` is a week's snooze.
 */
export const RADAR_DISMISS_REASONS = ["wrong_person", "wrong_reason", "already_handled", "not_now"] as const;
export type RadarDismissReason = (typeof RADAR_DISMISS_REASONS)[number];
export const RADAR_DISMISS_LABELS: Record<RadarDismissReason, string> = {
  wrong_person: "Wrong person",
  wrong_reason: "Wrong reason",
  already_handled: "Already handled",
  not_now: "Not now",
};

export function isRadarDismissReason(v: unknown): v is RadarDismissReason {
  return typeof v === "string" && (RADAR_DISMISS_REASONS as readonly string[]).includes(v);
}

/** What a person did with a recommendation, recorded so the next run respects it. */
export type RadarFeedbackAction = "accepted" | "dismissed" | "snoozed" | "never";

export type RadarRunTrigger = "schedule" | "page" | "manual" | "first_visit" | "event_dirty";
export type RadarRunStatus = "running" | "ok" | "partial" | "failed";

/**
 * A dated fact about one contact that the scorer turns into points, read from a table Orbit
 * already keeps. Dormancy is not a signal; the scorer derives it from the contact's own dates.
 * `source` is the row it came from and the text read from it: the scorer turns it into the
 * evidence's proof, and `verify.ts` checks that proof before a card is written.
 */
export type RadarSignal = RadarSignalFact & { source?: RadarSignalSource };

type RadarSignalFact =
  | { kind: "upcoming_meeting"; contactId: string; at: Date; title: string | null }
  | { kind: "event_upcoming"; contactId: string; at: Date; title: string }
  | { kind: "post_event"; contactId: string; at: Date; title: string }
  | { kind: "action_item_open"; contactId: string; at: Date; text: string; count: number }
  | { kind: "opportunity_due"; contactId: string; at: Date; label: string }
  | { kind: "brief_next_step"; contactId: string; at: Date | null; text: string }
  | { kind: "inbound_unanswered"; contactId: string; at: Date }
  | { kind: "linkedin_thread_quiet"; contactId: string; at: Date; count: number }
  | { kind: "job_posting"; contactId: string; at: Date; text: string }
  /** An unresolved loop in their messages that the person owes (`relationship_digests.open_threads`). */
  | { kind: "open_thread"; contactId: string; at: Date; text: string }
  /** The person's latest real encounter with them (a meeting, call, coffee, event). */
  | { kind: "met_recently"; contactId: string; at: Date }
  /**
   * A link between two of the person's notes (`src/lib/radar/connect.ts`): one about this contact,
   * one about `other`. `quote` and `otherQuote` are each from its own note; `other.source` is
   * the other note, checked against the other person.
   */
  | {
      kind: "connect";
      contactId: string;
      at: Date;
      connectType: "introduce" | "ask" | "share";
      why: string;
      playType?: RadarPlayType;
      optInTarget?: "a" | "b";
      other: { contactId: string; name: string; source: RadarSignalSource };
    }
  /** A structural warm path via target companies, career moves, or past experience. */
  | {
      kind: "warm_path";
      contactId: string;
      at: Date;
      org: string;
      reasonText: string;
      isTarget: boolean;
      viaMove?: boolean;
    }
  /** An upcoming event where a known contact is high-leverage for goals/projects/targets. */
  | {
      kind: "event_leverage";
      contactId: string;
      at: Date;
      eventId: string;
      eventTitle: string;
      reasonText: string;
    }
  /** An open contact_opportunity without a near due date that aligns with user intent. */
  | {
      kind: "open_opportunity";
      contactId: string;
      at: Date;
      oppKind: string;
      label: string;
    }
  /** Semantic match between user's goals/projects and contact's embeddings/memory chunks. */
  | {
      kind: "semantic_match";
      contactId: string;
      at: Date;
      similarity: number;
      matchedLabels: string[];
      projectTitle?: string | null;
    }
  /** A LinkedIn post of theirs the person saved with the extension. */
  | {
      kind: "social_post";
      contactId: string;
      at: Date;
      excerpt: string;
      network: "linkedin";
      url: string | null;
    }
  /** A public post, talk or news item the people check found (`web_mention`); `url` is a cited link. */
  | { kind: "public_mention"; contactId: string; at: Date; text: string; url: string; mentionKind: MentionKind }
  /** A move the work-history check logged (`contact_career_moves`); `text` is its sentence. */
  | { kind: "job_change"; contactId: string; at: Date; move: "joined" | "left" | "title_change"; text: string }
  /**
   * An event read from the user's own mail (`email_events`), for a contact the ranker chose
   * (`src/lib/radar/signals/email.ts`). `at` is when it happened, or will (an interview date).
   * `text` is the model's one-line summary, cleaned and injection-checked; it is the only
   * mail-derived text a card carries.
   */
  | {
      kind: "email_event";
      contactId: string;
      at: Date;
      eventId: string;
      eventKind: "job_posting" | "process_update" | "news" | "event";
      stage: string | null;
      text: string;
      company: string | null;
      /** Why this person, from the ranker's top reason ("Works at Northwind"). */
      why: string;
      /** They are on the email. */
      onThread: boolean;
      /** The email asks the user for something, and this person is on it. */
      hasAsk: boolean;
      /** 0..1: how relevant the ranker found this person. */
      fit: number;
    };

export type RadarSignalKind = RadarSignal["kind"];
