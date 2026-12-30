/**
 * The wire contract between the Orbit web app and the browser extension.
 *
 * TYPES ONLY. This file must not import anything — not zod, not `@/db`, not
 * `next/*` — because the extension bundle imports it directly via a path alias
 * and every `import type` here erases to nothing at build time. The runtime
 * validation lives in `./contract.schema.ts`, which the server uses and the
 * extension never loads.
 *
 * Bump EXTENSION_CONTRACT_VERSION on any breaking change. `GET /me` returns it
 * so an outdated installed extension can tell the user to update instead of
 * failing in confusing ways.
 *
 * 2 added Home and Done with Undo, each on a route of its own: a version 1 panel
 * works as it did.
 */

export const EXTENSION_CONTRACT_VERSION = 2;

/* -------------------------------------------------------------------------- */
/* Envelope                                                                   */
/* -------------------------------------------------------------------------- */

export type ExtensionErrorCode =
  | "unauthorized"
  | "invalid_request"
  | "rate_limited"
  | "not_found"
  | "duplicate"
  | "limit_exceeded"
  | "payload_too_large"
  /** The account's plan does not include the extension. */
  | "payment_required"
  | "server_error";

export type ExtensionError = {
  code: ExtensionErrorCode;
  message: string;
  retryAfterSeconds?: number;
  /** Present on `duplicate`: the existing contacts that blocked the create. */
  candidates?: MatchCandidate[];
};

export type ExtensionResponse<T> =
  | { ok: true; data: T }
  | { ok: false; error: ExtensionError };

/* -------------------------------------------------------------------------- */
/* Page context — what the injected extractor sends up                        */
/* -------------------------------------------------------------------------- */

export type FieldConfidence = "high" | "medium" | "low";

/**
 * A single extracted value plus where it came from. Provenance travels with the
 * value so the server can decide what to trust without re-implementing the
 * adapter's knowledge: a slug parsed from the URL is authoritative, an og: tag
 * scraped from a logged-out render is not.
 */
export type ExtractedField = {
  value: string;
  /** Extractor-defined origin, e.g. "url", "ld+json", "h1", "og:title". */
  source: string;
  confidence: FieldConfidence;
} | null;

export type PageSite = "linkedin" | "x" | "gmail" | "luma" | "partiful" | "generic";

/**
 * What kind of thing the page is. Drives which popup state renders, and keeps
 * the extension honest — a post is labelled as a post, never as a profile.
 */
export type PageKind =
  | "person"
  | "thread"
  | "list"
  | "company"
  | "post"
  | "unknown";

export type PageIdentity = {
  name: ExtractedField;
  headline: ExtractedField;
  title: ExtractedField;
  company: ExtractedField;
  location: ExtractedField;
  school: ExtractedField;
  email: ExtractedField;
  /** LinkedIn slug or X handle, already canonicalized by the adapter. */
  handle: ExtractedField;
  profileUrl: ExtractedField;
  photoUrl: ExtractedField;
};

/** A person visible on a list/thread page that the user may want to pick. */
export type PageCandidate = {
  name: string;
  profileUrl?: string;
  subtitle?: string;
};

export type PageText = {
  blob: string;
  truncated: boolean;
  charCount: number;
  /** True when the blob came from the user's selection rather than the page. */
  fromSelection: boolean;
  /**
   * On a LinkedIn post page, the post's own text: the blob is the whole update, author
   * header and reactions included, which is right for parsing and wrong for quoting. Absent
   * elsewhere, and from older extension builds.
   */
  postBody?: string;
};

export type PageContext = {
  schemaVersion: 1;
  site: PageSite;
  /** Bumped by the adapter on selector changes; logged so DOM churn is visible. */
  adapterVersion: string;
  kind: PageKind;
  /** Canonical, tracking-params stripped. */
  url: string;
  /** Raw location.href, for debugging only. */
  sourceUrl: string;
  capturedAt: string;
  identity: PageIdentity;
  candidates?: PageCandidate[];
  /**
   * On a Luma or Partiful event page: the guest list the user has open, as their own session
   * renders it. Read only when they click the icon, and saved only when they press Save.
   */
  roster?: EventRoster;
  text: PageText;
  /** Extractor diagnostics: "login-wall", "opaque-slug", "no-main", … */
  warnings: string[];
};

export type EventRoster = {
  /** The event's name as the page shows it. */
  title: string;
  guests: PageCandidate[];
};

/* -------------------------------------------------------------------------- */
/* Event roster                                                               */
/* -------------------------------------------------------------------------- */

export type EventRosterRequest = { page: PageContext };
export type EventRosterResponse = {
  eventId: string;
  /** The guests now on the event in Orbit — new and already there. */
  saved: number;
  /** True when the event was already in Orbit (found by its link). */
  existingEvent: boolean;
};

/* -------------------------------------------------------------------------- */
/* Log connections at an event (LinkedIn → Connections)                       */
/* -------------------------------------------------------------------------- */

/** GET /events: the events the user could have just been at, to pick one from. */
export type RecentEventsResponse = {
  events: Array<{ id: string; title: string; startsAt: string | null }>;
};

/** The connections the user ticked: names and LinkedIn profile links, nothing else. */
export type LogConnectionsRequest = { eventId: string; people: PageCandidate[] };
export type LogConnectionsResponse = {
  eventId: string;
  /** Their rows on the event's guest list, for the debrief link (`/capture?attendees=`). */
  attendeeIds: string[];
  /** How many were not on the list yet. */
  added: number;
};

/* -------------------------------------------------------------------------- */
/* Resolve                                                                    */
/* -------------------------------------------------------------------------- */

export type MatchStatus = "none" | "confident" | "ambiguous";

export type MatchCandidate = {
  id: string;
  fullName: string;
  company: string | null;
  title: string | null;
  /** Verbatim from DuplicateMatch.reason, e.g. "Same name + company". */
  reason: string;
  confidence: number;
};

export type ClosenessTier = "inner" | "mid" | "outer";

export type SnapshotInteraction = {
  id: string;
  interactionType: string;
  interactionDate: string | null;
  summary: string | null;
};

export type SnapshotReminder = {
  id: string;
  title: string;
  dueDate: string | null;
};

/**
 * The relationship at a glance. Deliberately excludes `notes` in full — it is
 * unbounded and the user's most sensitive field; `notesPreview` is capped.
 */
export type ContactSnapshot = {
  id: string;
  fullName: string;
  preferredName: string | null;
  company: string | null;
  title: string | null;
  location: string | null;
  linkedinUrl: string | null;
  xHandle: string | null;
  photoUrl: string | null;
  relationshipScore: number;
  priorityLevel: number;
  closeness: number;
  closenessTier: ClosenessTier;
  lastInteractionAt: string | null;
  daysSinceLastInteraction: number | null;
  nextFollowUpAt: string | null;
  followUpStatus: string | null;
  isFollowUpOverdue: boolean;
  tags: string[];
  keyFacts: string[];
  sharedInterests: string[];
  opportunities: string[];
  openActionItems: string[];
  aiSummary: string | null;
  notesPreview: string | null;
  recentInteractions: SnapshotInteraction[];
  openReminders: SnapshotReminder[];
};

/** Field values proposed for the create form, derived from the page. */
export type ContactFieldSuggestion = {
  fullName: string | null;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  title: string | null;
  location: string | null;
  school: string | null;
  email: string | null;
  linkedinUrl: string | null;
  xHandle: string | null;
  website: string | null;
  photoUrl: string | null;
  tagNames: string[];
  howMet: string | null;
};

/**
 * A field where the live page disagrees with the stored record — "now VP Eng at
 * Stripe". The highest-signal thing the extension can surface about someone you
 * already know, so it gets a first-class field rather than being buried in prose.
 */
export type FieldChange = {
  field: "title" | "company" | "location";
  from: string | null;
  to: string;
};

export type ResolveRequest = {
  page: PageContext;
  /**
   * The contact the panel already shows for this page, or has just added from it. One that
   * isn't this user's, or is gone, counts for nothing: the page is looked up as without it.
   */
  contactId?: string;
};

export type ResolveResponse = {
  status: MatchStatus;
  contact: ContactSnapshot | null;
  candidates: MatchCandidate[];
  suggested: ContactFieldSuggestion;
  changes: FieldChange[];
  /**
   * Deterministic starters computed with no AI and no extra queries, so the
   * panel paints real content immediately. `POST /starters` may replace them.
   */
  startersSeed: ConversationStarter[];
};

/* -------------------------------------------------------------------------- */
/* Conversation starters                                                      */
/* -------------------------------------------------------------------------- */

export type StarterKind =
  | "opener"
  | "question"
  | "offer"
  | "reconnect"
  | "congrats"
  | "nudge";

export type StarterMode = "cold" | "warm";

export type ConversationStarter = {
  id: string;
  text: string;
  kind: StarterKind;
  /** The specific fact this came from — "Both worked at Stripe." Rendered as a
   *  caption. A starter without a grounded basis is dropped, not shown. */
  basis: string;
  source: "ai" | "heuristic";
};

export type StartersDegradedReason = "no_api_key" | "ai_error" | "no_signal";

export type StartersRequest = {
  contactId?: string | null;
  page: PageContext;
  limit?: number;
  channel?: "linkedin" | "email";
};

export type StartersResponse = {
  mode: StarterMode;
  starters: ConversationStarter[];
  /** True when these are heuristic rather than AI-generated. Not an error —
   *  it is the normal path for a user with no provider key configured. */
  degraded: boolean;
  degradedReason?: StartersDegradedReason;
};

/* -------------------------------------------------------------------------- */
/* Reading the page with a model                                              */
/* -------------------------------------------------------------------------- */

export type ParseDegradedReason = "no_api_key" | "no_text" | "ai_error";

/**
 * Fields a model read out of the page text.
 *
 * Separate from `/resolve` on purpose: resolution is a slug lookup that must
 * stay fast, while this costs a model call. The panel fires them in parallel
 * and the record fills in as each lands.
 */
export type ParsedProfileFields = {
  fullName: string | null;
  title: string | null;
  company: string | null;
  location: string | null;
  school: string | null;
  email: string | null;
  keyFacts: string[];
  sharedInterests: string[];
  /** Field keys the model flagged as uncertain. */
  lowConfidence: string[];
  degraded: boolean;
  degradedReason?: ParseDegradedReason;
};

export type ParseRequest = { page: PageContext };
export type ParseResponse = ParsedProfileFields;

/* -------------------------------------------------------------------------- */
/* Writes                                                                     */
/* -------------------------------------------------------------------------- */

export type FollowUpInput =
  | { at: string | null }
  | { inDays: number };

export type InlineNote = {
  rawNotes: string;
  interactionType?: string;
  interactionDate?: string;
};

export type SaveContactFields = {
  fullName: string;
  firstName?: string;
  lastName?: string;
  company?: string;
  title?: string;
  location?: string;
  school?: string;
  email?: string;
  phone?: string;
  linkedinUrl?: string;
  xHandle?: string;
  website?: string;
  photoUrl?: string;
  relationshipScore?: number;
  metContext?: string;
  howMet?: string;
  dateMet?: string;
  notes?: string;
  /** A manual revision of the person's summary. Overwrites, not appended —
   *  see `saveContactFromExtension`, which also skips the AI regen this save
   *  would otherwise trigger so the edit isn't clobbered seconds later. */
  aiSummary?: string;
  tagNames?: string[];
  keyFacts?: string[];
  sharedInterests?: string[];
};

export type SaveContactRequest = {
  mode: "create" | "merge";
  /** Required when mode is "merge". */
  contactId?: string;
  page: PageContext;
  fields: SaveContactFields;
  note?: InlineNote;
  followUp?: FollowUpInput;
  /** Override the server-side duplicate guard after the user confirms. */
  force?: boolean;
};

export type SaveContactResponse = {
  contact: ContactSnapshot;
  created: boolean;
  /**
   * Neon HTTP has no cross-statement transactions, so a create + note +
   * follow-up is three writes that can partially fail. Anything that did not
   * land is reported here rather than pretended to be atomic.
   */
  warnings: string[];
};

export type LogInteractionRequest = {
  contactId: string;
  rawNotes: string;
  interactionType?: string;
  interactionDate?: string;
  followUp?: FollowUpInput;
};

export type LogInteractionResponse = {
  interaction: { id: string; interactionDate: string | null };
  contact: {
    id: string;
    lastInteractionAt: string | null;
    nextFollowUpAt: string | null;
  };
  warnings: string[];
};

export type FollowUpRequest = {
  contactId: string;
  /** Snooze an existing generated reminder instead of creating a new one. */
  reminderId?: string;
  title?: string;
} & FollowUpInput;

export type FollowUpResponse = {
  contactId: string;
  nextFollowUpAt: string | null;
  reminderId: string | null;
};

/**
 * What completing a reminder changed, handed back so an Undo can reverse exactly that.
 * `clearedFollowUp` is there when the reminder WAS the contact's follow-up, so completing it
 * cleared their follow-up date too.
 */
export type ReminderCompletion = {
  reminderId: string;
  previousStatus: string;
  closedActionItemIds: string[];
  clearedFollowUp?: {
    contactId: string;
    previousNextFollowUpAt: string;
    previousFollowUpStatus: string | null;
  };
};

export type ReminderActionRequest =
  | { action: "complete"; reminderId: string }
  | { action: "reopen"; completion: ReminderCompletion };

export type ReminderActionResponse = {
  reminderId: string;
  /** On complete: send it back as `reopen` to undo. Null when there is nothing to undo. */
  completion: ReminderCompletion | null;
  /** On reopen: false when the reminder has changed since, so it was left alone. */
  restored: boolean;
};

/* -------------------------------------------------------------------------- */
/* Radar activity — additive; v1 clients never call it                         */
/* -------------------------------------------------------------------------- */

/**
 * A post by a known contact that the person chose to keep ("Save as Radar activity"). The
 * server refuses unless the person turned activity capture on in Radar's settings. Only the
 * excerpt they saw is stored (at most 280 characters), never the page.
 */
export type SaveActivityRequest = {
  contactId: string;
  excerpt: string;
  url?: string | null;
  /** When they saw it, ISO. Defaults to now. */
  seenAt?: string | null;
};

export type SaveActivityResponse = {
  saved: boolean;
  /** True when the same post was already saved for this contact. */
  duplicate: boolean;
};

/**
 * "Scan this page for people I know", step one: the authors' LinkedIn profile links only.
 * Orbit answers which are the person's contacts and keeps none of them.
 */
export type ScanMatchRequest = { authors: string[] };
export type ScanMatchResponse = { contacts: { profileUrl: string; contactId: string; name: string }[] };

/** Step two: only the matched contacts' posts. Each author is matched again on the server. */
export type ScanSaveRequest = { posts: { authorProfileUrl: string; excerpt: string; url?: string | null }[] };
export type ScanSaveResponse = {
  /** New posts kept. */
  saved: number;
  /** Posts already kept from an earlier save or scan. */
  duplicate: number;
  /** Who they were by, for the panel's "Saved 3 posts from …". */
  people: string[];
};

/* -------------------------------------------------------------------------- */
/* Search + session                                                           */
/* -------------------------------------------------------------------------- */

export type ContactSearchResult = {
  id: string;
  fullName: string;
  company: string | null;
  title: string | null;
  photoUrl: string | null;
};

export type ContactSearchResponse = {
  results: ContactSearchResult[];
};

export type HomeReminder = {
  id: string;
  title: string;
  dueDate: string | null;
  /** Due before the viewer's today. */
  overdue: boolean;
  contact: { id: string; fullName: string; photoUrl: string | null } | null;
};

/** `GET /home?tz=<IANA zone>`: what the panel shows when the page isn't about a person. */
export type HomeResponse = {
  /** The viewer's day, YYYY-MM-DD. */
  today: string;
  /**
   * Due today, then overdue, in the Reminders page's own order, at most 10. Null when the plan
   * has no Reminders page.
   */
  dueReminders: HomeReminder[] | null;
  /** All of them: the list above is capped, this is not. 0 when the list is null. */
  dueReminderTotal: number;
  /** Most recently updated first, at most 8. */
  recentContacts: ContactSearchResult[];
};

export type MeResponse = {
  contractVersion: number;
  user: {
    /** Display name only — never the raw Clerk id, which leaks into logs and
     *  screenshots and is useless to the extension. */
    name: string | null;
    email: string | null;
    imageUrl: string | null;
  };
  capabilities: {
    hasAiKey: boolean;
    hasApolloKey: boolean;
    aiProvider: string;
    /** The person let the extension save LinkedIn posts to Radar (Radar's settings). */
    radarCaptureLinkedinActivity: boolean;
  };
  stats: {
    contactCount: number;
    dueFollowUpCount: number;
  };
  /**
   * The account's plan (pricing v2), so the extension can gate its depth on Pro, Max and
   * Lifetime when it ships. Optional and additive: builds that predate it ignore it, so the
   * contract version does not move.
   */
  plan?: {
    id: "free" | "orbit" | "max" | "lifetime";
    label: string;
    /** Any plan beyond Free — what "Pro depth" means for the extension. */
    paid: boolean;
  };
};
