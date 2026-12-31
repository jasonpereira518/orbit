/**
 * Who, out of everyone in the network, is worth a message this week — and why.
 *
 * ## A score, not a model
 *
 * Same reasoning as `src/lib/events/relevance.ts`, which this mirrors. The answer has to be
 * EXPLAINABLE: every point arrives with a reason a person can read, and the card shows the
 * reasons rather than the number. It has to be STABLE: the same inputs rank the same way on
 * every run, because a list that reshuffles overnight teaches people to stop reading it. The
 * optional AI line (`src/lib/radar/explain.ts`) writes prose about a row this has already
 * chosen; it never changes the choosing.
 *
 * ## One recommendation per person
 *
 * Signals are scored per KIND of recommendation (`src/lib/radar/types.ts`). A person with a
 * meeting on Thursday and an open action item has two candidate kinds; the higher score wins,
 * ties go to the more time-bound kind, and the loser's best reason rides along as an "also"
 * line on the winning card rather than becoming a second card about the same person.
 *
 * ## What the person already said wins
 *
 * Pinned off the constellation: nothing, ever. "Not for this person": nothing, ever.
 * Dismissed: that kind is gone for two weeks, then penalised until a month has passed.
 * Accepted: gone for a week. A follow-up already on the calendar: Reminders owns them, so
 * only a meeting or news can still surface them. Snoozed: gone until the snooze ends.
 *
 * Pure: no database, no network, no AI, and `now` is always an argument.
 */
import { daysBetweenYmd, ymdInZone } from "@/lib/reminder-due-bucket";
import {
  CONNECT_WHY,
  CONTEXT_CODES,
  FOCUS_TAG,
  JOB_LEFT_CODE,
  JOB_MOVE_CODE,
  KIND_PRIORITY,
  LANE_OF_KIND,
  leadReason,
  PROJECT_LINE,
  PROJECT_TAG,
  type RadarAiNote,
  type RadarCalendarInvite,
  type RadarEvidence,
  type RadarModel,
  type RadarPlayState,
  type RadarPlayType,
  type RadarProof,
  type RadarReason,
  type RadarSignal,
  type RecommendationBucket,
  type RecommendationKind,
} from "@/lib/radar/types";
import { isLearnableReason, kindMultiplier, kindTierMultiplier, reasonMultiplier } from "@/lib/radar/model";
import {
  DORMANT_DAYS,
  LINKEDIN_QUIET_MAX_DAYS,
  LINKEDIN_QUIET_MIN_DAYS,
  idleThresholdFor,
} from "@/lib/outreach-thresholds";

const DAY_MS = 86_400_000;

/**
 * Every weight in one object, because they only make sense relative to each other. Exported
 * so the harness asserts ORDERINGS rather than re-typing numbers. Starting values.
 */
export const RADAR_WEIGHTS = {
  // prep
  upcomingMeeting: 40,
  upcomingMeetingWithin48h: 8,
  eventUpcoming: 24,
  // follow_up
  opportunityDue: 26,
  opportunityOverdue: 30,
  actionItemOpen: 20,
  actionItemStale: 6,
  // follow_up: a loop in their messages the person owes a reply on.
  openThread: 30,
  // opportunity & graph v2
  jobPosting: 28,
  warmPath: 34,
  warmPathMoveBonus: 6,
  eventLeverage: 30,
  openOpportunity: 28,
  semanticMatch: 26,
  // heads_up: a job move. A new employer is news; a new title at the same one, less so.
  jobChange: { joined: 32, left: 24, title_change: 18 },
  // Connect: a link between two of the person's notes.
  connect: { introduce: 36, ask: 32, share: 28 },
  // heads_up: a LinkedIn post the person chose to save with the extension.
  savedPost: 16,
  publicMention: 18,
  // An event read from the user's own mail, scaled by how well the ranker matched the person
  // (60% to 100% of the base). An interview coming up outranks a reply you owe; both outrank
  // a colleague's opening, which is a chance rather than a debt.
  email: { prep: 34, followUp: 30, jobOnThread: 26, jobNetwork: 20, processNetwork: 18, news: 16, event: 14 },
  // reach_out
  inboundUnanswered: 34,
  metRecently: 24,
  postEvent: 26,
  linkedinThreadQuiet: 22,
  // reconnect
  dormantBase: 16,
  dormantOverdueStep: 7,
  dormantOverdueCap: 14,
  // context, added to every kind a person already has a reason for
  tier: { inner: 8, mid: 4, outer: 0 },
  priorityHigh: 8,
  priorityMedium: 4,
  statedClose: 4,
  targetCompany: { 1: 14, 2: 10, 3: 5 },
  goalFit: 10,
  // skills and watched job titles from the LinkedIn export; smaller than goals, which the user typed
  focusFit: 8,
  projectFit: 12,
  steeringFit: 12,
  semanticContextBoost: 12,
  // what the person already did or has
  recentTouchPenalty: -25,
  dismissedPenalty: -30,
  scheduledPenalty: -15,
} as const;

/** Half-lives for facts whose value fades. Everything else holds until it stops being true. */
export const RADAR_HALF_LIFE_DAYS = { jobPosting: 21, jobChange: 10, socialPost: 4, publicMention: 7, emailJob: 14, emailProcess: 21, emailNews: 5, emailEvent: 7 } as const;

export const RADAR_BUCKETS = { today: 50, soon: 32, later: 18 } as const;

export const RADAR_CAPS = {
  /** Live recommendations kept per person-account after a run. */
  pending: 15,
  /** Per kind, so one busy kind cannot crowd out the rest. */
  perKind: 5,
  /** Cards in the page's Today section. */
  today: 5,
} as const;

/** Windows, in days. */
export const RADAR_WINDOWS = {
  touchedRecently: 7,
  /** After a real encounter: too soon before this, gone cold after that. */
  metRecentlyMin: 7,
  metRecentlyMax: 21,
  /** An open thread older than this is history (the relationship engine's own RECENT_DAYS). */
  openThreadMax: 45,
  dismissExclude: 14,
  dismissPenalty: 30,
  acceptExclude: 7,
  prepAhead: 7,
  within48h: 2,
  actionItemStale: 14,
  expiry: 7,
  /** An unanswered message is worth a nudge after this long, and stops being one after the upper bound. */
  inboundMin: 5,
  inboundMax: LINKEDIN_QUIET_MAX_DAYS,
  /** A contact added at an event is not a follow-up; a touch a day or more after it is. */
  postEventGrace: 1,
  /** A job move older than this is history, not a reason to write. */
  jobChangeMax: 30,
  /** A post older than this is not a reason to write. */
  postMax: 7,
  mentionMax: 14,
  /** How long an event read from mail still makes someone worth a message. */
  emailJobMax: 21,
  emailProcessMax: 21,
  emailNewsMax: 7,
  emailEventMax: 14,
} as const;

/** Headlines about money or a deal: worth a little more than a product launch. */

/** A reason below this after decay is not worth a line. */
const MIN_REASON_POINTS = 4;

export type RadarTier = "inner" | "mid" | "outer";

/** Everything the scorer needs to know about one person, beyond their signals. */
export type RadarContact = {
  id: string;
  company: string | null;
  tier: RadarTier | null;
  priorityLevel: number;
  relationshipScore: number;
  statedCloseness: number | null;
  firstInteractionAt: Date | null;
  lastInteractionAt: Date | null;
  nextFollowUpAt: Date | null;
  constellationPin: "in" | "out" | null;
  cadenceDays: number | null;
  cadencePhrase: string | null;
  /** 1 dream, 2 target, 3 curious — from `target_companies`, or null. */
  targetPriority: 1 | 2 | 3 | null;
  /** 0..1 from `goalRelevanceComponent`. */
  goalFit: number;
  /** 0..1 from `focusFitComponent` (skills + watched job titles). Absent means 0. */
  focusFit?: number;
  /** Score and title from matching user's active projects. */
  projectFit?: { score: number; projectTitle: string };
  /** Observed median interaction gap for adaptive personal cadence. */
  personalCadence?: { medianDays: number; gapCount: number } | null;
  /** 0..1 semantic similarity across embeddings, memory chunks, and relationship digests. */
  semanticFit?: number;
  /** 0..1 match against user's explicit radar_steering topics/roles/orgs. */
  steeringFit?: number;
  /**
   * Whether the closeness score rests on real evidence (`closeness_evidence` at or above
   * `EVIDENCE_FLOOR`). Every import stamps `last_interaction_at`, so without this a month-old
   * LinkedIn import would make hundreds of placed-by-guess contacts look "dormant".
   */
  hasEvidence: boolean;
};

/** What this person already did with Radar about this contact. */
export type RadarSuppression = {
  /** "Not for this person": every kind, or specific kinds. */
  never: "all" | ReadonlySet<RecommendationKind> | null;
  /** Most recent dismissal per kind. */
  dismissedAt: Partial<Record<RecommendationKind, Date>>;
  /** Most recent accept per kind. */
  acceptedAt: Partial<Record<RecommendationKind, Date>>;
  /** Live snoozes per kind. */
  snoozedUntil: Partial<Record<RecommendationKind, Date>>;
};

export const NO_SUPPRESSION: RadarSuppression = Object.freeze({
  never: null,
  dismissedAt: {},
  acceptedAt: {},
  snoozedUntil: {},
});

export type KindScore = {
  kind: RecommendationKind;
  /** After this account's learned multipliers. What ranks and buckets the card. */
  score: number;
  /** The scorer's own number, before learning: what a neutral model would have given. */
  baseScore: number;
  reasons: RadarReason[];
  evidence: RadarEvidence[];
  /** The date the most time-bound reason is about, for expiry (a meeting's start). */
  anchorAt: Date | null;
  secondaryContactId?: string | null;
  playType?: RadarPlayType | null;
  playState?: RadarPlayState | null;
};

export type RadarPick = {
  contactId: string;
  kind: RecommendationKind;
  score: number;
  baseScore: number;
  /** What the AI rerank moved the score by, and its one-line angle. Unset without it. */
  aiDelta?: number | null;
  aiAngle?: string | null;
  /** The editor's why and opener, tied to this card's facts. Unset without the editor. */
  aiNote?: RadarAiNote | null;
  bucket: RecommendationBucket;
  reasons: RadarReason[];
  evidence: RadarEvidence[];
  expiresAt: Date;
  suggestedCalendarInvite?: RadarCalendarInvite | null;
  secondaryContactId?: string | null;
  playType?: RadarPlayType | null;
  playState?: RadarPlayState | null;
};

function daysBetween(later: Date, earlier: Date): number {
  return Math.floor((later.getTime() - earlier.getTime()) / DAY_MS);
}

/** Days since a date, clamped at zero: calendar sync writes meetings up to 60 days ahead. */
function daysSince(date: Date | null, now: Date): number | null {
  if (!date) return null;
  return Math.max(0, daysBetween(now, date));
}

export function decayed(points: number, ageDays: number, halfLifeDays: number): number {
  if (ageDays <= 0) return points;
  return Math.round(points * Math.pow(0.5, ageDays / halfLifeDays));
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** Calendar days on the user's clock: a 9am meeting seen at 8pm the night before is "tomorrow". */
function dayLabel(date: Date, now: Date, timeZone: string): string {
  const days = daysBetweenYmd(ymdInZone(now, timeZone), ymdInZone(date, timeZone));
  if (days <= 0) return "today";
  if (days === 1) return "tomorrow";
  return `in ${days} days`;
}

export function bucketFor(score: number): RecommendationBucket | null {
  if (score >= RADAR_BUCKETS.today) return "today";
  if (score >= RADAR_BUCKETS.soon) return "soon";
  if (score >= RADAR_BUCKETS.later) return "later";
  return null;
}

type EmailEventSignal = Extract<RadarSignal, { kind: "email_event" }>;

/** The card an email event becomes for one person, and what it is worth before scaling. */
export type EmailCard = {
  kind: RecommendationKind;
  code: string;
  base: number;
  /** Null for a fact that does not fade (an interview on Thursday). */
  halfLifeDays: number | null;
  anchorAt: Date | null;
};

/**
 * Which card, if any, an email event calls for, for one person. Every rule about mail lives
 * here so the producer stays a query and the table in the P4 plan has one implementation.
 * Null means the event is over, out of its window, or has nothing for this person to do.
 */
export function emailCardFor(s: EmailEventSignal, now: Date): EmailCard | null {
  const W = RADAR_WEIGHTS.email;
  const H = RADAR_HALF_LIFE_DAYS;
  const age = daysSince(s.at, now) ?? 0;

  if (s.eventKind === "news") {
    if (age > RADAR_WINDOWS.emailNewsMax) return null;
    return { kind: "heads_up", code: "email_news", base: W.news, halfLifeDays: H.emailNews, anchorAt: null };
  }
  if (s.eventKind === "event") {
    if (age > RADAR_WINDOWS.emailEventMax) return null;
    return { kind: "heads_up", code: "email_event", base: W.event, halfLifeDays: H.emailEvent, anchorAt: null };
  }
  if (s.eventKind === "process_update") {
    if (age > RADAR_WINDOWS.emailProcessMax) return null;
    const stage = s.stage;
    // Nothing to do about a no: a thank-you note is the person's call, not a nag.
    if (stage === "rejected" || stage === "withdrawn") return null;
    // A colleague at the company you are in a process with: an opening to ask for help.
    if (!s.onThread) {
      return { kind: "opportunity", code: "email_process", base: W.processNetwork, halfLifeDays: H.emailJob, anchorAt: null };
    }
    const ahead = s.at.getTime() - now.getTime();
    if ((stage === "interviewing" || stage === "screening") && ahead > 0 && ahead <= RADAR_WINDOWS.prepAhead * DAY_MS) {
      return { kind: "prep", code: "email_prep", base: W.prep, halfLifeDays: null, anchorAt: s.at };
    }
    if (s.hasAsk || stage === "screening" || stage === "interviewing" || stage === "offer") {
      return { kind: "follow_up", code: "email_followup", base: W.followUp, halfLifeDays: H.emailProcess, anchorAt: null };
    }
    // An automated "we received your application": informative, nothing to do.
    return null;
  }
  // job_posting
  if (age > RADAR_WINDOWS.emailJobMax) return null;
  if (s.onThread && s.hasAsk) {
    return { kind: "follow_up", code: "email_followup", base: W.followUp, halfLifeDays: H.emailProcess, anchorAt: null };
  }
  return {
    kind: "opportunity",
    code: "email_job",
    base: s.onThread ? W.jobOnThread : W.jobNetwork,
    halfLifeDays: H.emailJob,
    anchorAt: null,
  };
}

type Draft = {
  reasons: RadarReason[];
  evidence: RadarEvidence[];
  anchorAt: Date | null;
  secondaryContactId?: string | null;
  playType?: RadarPlayType | null;
  playState?: RadarPlayState | null;
};

function add(
  drafts: Map<RecommendationKind, Draft>,
  kind: RecommendationKind,
  reason: RadarReason,
  evidence?: RadarEvidence,
  anchorAt?: Date | null,
  meta?: { secondaryContactId?: string | null; playType?: RadarPlayType | null; playState?: RadarPlayState | null }
) {
  if (reason.points < MIN_REASON_POINTS) return;
  let draft = drafts.get(kind);
  if (!draft) {
    draft = { reasons: [], evidence: [], anchorAt: null };
    drafts.set(kind, draft);
  }
  draft.reasons.push(reason);
  // Evidence names the reason it backs, so the proof check can find the lead's.
  if (evidence) draft.evidence.push({ ...evidence, code: reason.code });
  if (anchorAt && (!draft.anchorAt || anchorAt < draft.anchorAt)) draft.anchorAt = anchorAt;
  if (meta?.secondaryContactId && !draft.secondaryContactId) draft.secondaryContactId = meta.secondaryContactId;
  if (meta?.playType && !draft.playType) draft.playType = meta.playType;
  if (meta?.playState && !draft.playState) draft.playState = meta.playState;
}

/** A signal's source as proof: a quote when the card quotes the row, else the record itself. */
function proofFor(s: RadarSignal): RadarProof | undefined {
  const src = s.source;
  if (!src) return undefined;
  return src.quote ? { type: "quote", table: src.table, id: src.id, quote: src.quote } : { type: "record", table: src.table, id: src.id };
}

/**
 * Score every kind this person has a reason for. Returns one entry per surviving kind, each
 * with at least one base reason; context points never create a kind on their own.
 */
export function scoreContactKinds(
  contact: RadarContact,
  signals: readonly RadarSignal[],
  suppression: RadarSuppression,
  now: Date,
  /** What this account has taught Radar (`src/lib/radar/model.ts`). Null scores neutrally. */
  model: RadarModel | null = null,
  /** The user's zone, for "today" / "tomorrow" in the reasons. */
  timeZone = "UTC"
): KindScore[] {
  if (contact.constellationPin === "out") return [];
  if (suppression.never === "all") return [];

  const W = RADAR_WEIGHTS;
  const drafts = new Map<RecommendationKind, Draft>();
  const iso = (d: Date | null) => (d ? d.toISOString() : null);

  // A brief's next step is never a card on its own (it carries no proof): it rides along as an
  // "also" line on whatever card this person gets.
  let briefNextStep: string | null = null;

  for (const s of signals) {
    const proof = proofFor(s);
    const put = (
      kind: RecommendationKind,
      reason: RadarReason,
      evidence?: RadarEvidence,
      anchorAt?: Date | null,
      meta?: { secondaryContactId?: string | null; playType?: RadarPlayType | null; playState?: RadarPlayState | null }
    ) => add(drafts, kind, reason, evidence && { ...evidence, proof }, anchorAt, meta);
    switch (s.kind) {
      case "upcoming_meeting": {
        const within48h = s.at.getTime() - now.getTime() <= RADAR_WINDOWS.within48h * DAY_MS;
        put(
          "prep",
          {
            code: "upcoming_meeting",
            label: `You’re meeting ${dayLabel(s.at, now, timeZone)}`,
            points: W.upcomingMeeting + (within48h ? W.upcomingMeetingWithin48h : 0),
          },
          { label: s.title ? `Meeting: ${s.title}` : "Meeting on your calendar", at: iso(s.at) },
          s.at
        );
        break;
      }
      case "event_upcoming":
        put(
          "prep",
          { code: "event_upcoming", label: `You’ll both be at ${s.title} ${dayLabel(s.at, now, timeZone)}`, points: W.eventUpcoming },
          { label: `Event: ${s.title}`, at: iso(s.at) },
          s.at
        );
        break;
      case "post_event": {
        const days = daysSince(s.at, now) ?? 0;
        const followedUp =
          contact.lastInteractionAt !== null &&
          contact.lastInteractionAt.getTime() > s.at.getTime() + RADAR_WINDOWS.postEventGrace * DAY_MS;
        if (followedUp) break;
        put(
          "reach_out",
          { code: "post_event", label: `You were both at ${s.title} ${plural(days, "day")} ago`, points: W.postEvent },
          { label: `Event: ${s.title}`, at: iso(s.at) }
        );
        break;
      }
      case "action_item_open": {
        const age = daysSince(s.at, now) ?? 0;
        const more = s.count > 1 ? ` (and ${plural(s.count - 1, "more")})` : "";
        put(
          "follow_up",
          {
            code: "action_item_open",
            label: `Open item: ${s.text}${more}`,
            points: W.actionItemOpen + (age > RADAR_WINDOWS.actionItemStale ? W.actionItemStale : 0),
          },
          { label: `Open for ${plural(age, "day")}`, at: iso(s.at) }
        );
        break;
      }
      case "opportunity_due": {
        const overdue = s.at.getTime() < now.getTime();
        put(
          "follow_up",
          {
            code: overdue ? "opportunity_overdue" : "opportunity_due",
            label: overdue ? `${s.label} was due ${plural(daysSince(s.at, now) ?? 0, "day")} ago` : `${s.label} is due ${dayLabel(s.at, now, timeZone)}`,
            points: overdue ? W.opportunityOverdue : W.opportunityDue,
          },
          { label: `Opportunity: ${s.label}`, at: iso(s.at) }
        );
        break;
      }
      case "brief_next_step":
        briefNextStep = s.text;
        break;
      case "job_posting": {
        const age = daysSince(s.at, now) ?? 0;
        put(
          "opportunity",
          { code: "job_posting", label: s.text, points: decayed(W.jobPosting, age, RADAR_HALF_LIFE_DAYS.jobPosting) },
          { label: "New roles at their company", at: iso(s.at) }
        );
        break;
      }
      case "connect": {
        const code = `connect_${s.connectType}`;
        const verb = s.connectType === "introduce" ? `Introduce to ${s.other.name}` : s.connectType === "ask" ? `Ask, with ${s.other.name} in mind` : `Share what ${s.other.name} told you`;
        const playType: RadarPlayType = s.playType ?? (s.connectType === "introduce" ? "double_opt_in_intro" : s.connectType === "ask" ? "referral_ask" : "reconnect_checkin");
        const playState: RadarPlayState | null =
          s.connectType === "introduce"
            ? { step: "draft_opt_in", secondaryContactId: s.other.contactId, secondaryContactName: s.other.name }
            : null;
        put(
          s.connectType,
          { code, label: `${verb}${s.why ? `${CONNECT_WHY}${s.why}` : ""}`.slice(0, 200), points: W.connect[s.connectType] },
          { label: "From your note on them", at: iso(s.at) },
          null,
          { secondaryContactId: s.other.contactId, playType, playState }
        );
        // The other side's note, proven against the other person.
        const otherProof: RadarProof | undefined = s.other.source.quote
          ? { type: "quote", table: s.other.source.table, id: s.other.source.id, quote: s.other.source.quote }
          : undefined;
        drafts.get(s.connectType)?.evidence.push({ label: `From your note on ${s.other.name}`, at: null, code, proof: otherProof, aboutContactId: s.other.contactId });
        break;
      }
      case "warm_path": {
        const points = W.warmPath + (s.viaMove ? W.warmPathMoveBonus : 0);
        put(
          "warm_path",
          { code: "warm_path", label: s.reasonText.slice(0, 200), points },
          { label: s.viaMove ? `Career move · ${s.org}` : `Experience · ${s.org}`, at: iso(s.at) },
          null,
          { playType: "warm_intro" }
        );
        break;
      }
      case "event_leverage": {
        put(
          "event_leverage",
          { code: "event_leverage", label: s.reasonText.slice(0, 200), points: W.eventLeverage },
          { label: `Event: ${s.eventTitle}`, at: iso(s.at) },
          s.at,
          { playType: "meeting_prep" }
        );
        break;
      }
      case "open_opportunity": {
        put(
          "opportunity",
          { code: "open_opportunity", label: `Open ${s.oppKind}: ${s.label}`.slice(0, 200), points: W.openOpportunity },
          { label: "Open opportunity", at: iso(s.at) },
          null,
          { playType: "referral_ask" }
        );
        break;
      }
      case "semantic_match": {
        const pts = Math.round(W.semanticMatch * Math.min(1, Math.max(0.4, s.similarity)));
        const tag = s.projectTitle ? `${PROJECT_TAG}${s.projectTitle})` : FOCUS_TAG;
        const detail = s.matchedLabels.length ? `: ${s.matchedLabels.join(", ")}` : "";
        put(
          "opportunity",
          { code: "semantic_match", label: `${tag}${detail}`.slice(0, 200), points: pts },
          { label: s.source?.table === "memory_chunks" ? "From your notes" : "From their profile", at: iso(s.at) },
          null,
          { playType: "referral_ask" }
        );
        break;
      }
      case "open_thread": {
        const age = daysSince(s.at, now) ?? 0;
        if (age > RADAR_WINDOWS.openThreadMax) break;
        put(
          "follow_up",
          { code: "open_thread", label: `You owe them: ${s.text}`.slice(0, 200), points: W.openThread },
          { label: "From your messages", at: iso(s.at) }
        );
        break;
      }
      case "met_recently": {
        const days = daysSince(s.at, now) ?? 0;
        if (days < RADAR_WINDOWS.metRecentlyMin || days > RADAR_WINDOWS.metRecentlyMax) break;
        // Already followed up: anything on record after the encounter (a grace day for the
        // thank-you sent that evening) means the loop is closed.
        const followedUp =
          contact.lastInteractionAt !== null &&
          contact.lastInteractionAt.getTime() > s.at.getTime() + RADAR_WINDOWS.postEventGrace * DAY_MS;
        if (followedUp) break;
        put(
          "reach_out",
          { code: "met_recently", label: `You met ${plural(days, "day")} ago and haven’t followed up`, points: W.metRecently },
          { label: "When you met", at: iso(s.at) }
        );
        break;
      }
      case "social_post": {
        const age = daysSince(s.at, now) ?? 0;
        if (age > RADAR_WINDOWS.postMax) break;
        put(
          "heads_up",
          { code: "social_post", label: `Posted on LinkedIn: “${s.excerpt.slice(0, 140)}${s.excerpt.length > 140 ? "…" : ""}”`, points: decayed(W.savedPost, age, RADAR_HALF_LIFE_DAYS.socialPost) },
          { label: "LinkedIn", at: iso(s.at), url: s.url }
        );
        break;
      }
      case "public_mention": {
        const age = daysSince(s.at, now) ?? 0;
        if (age > RADAR_WINDOWS.mentionMax) break;
        const what = s.mentionKind === "talk" ? "Gave a talk" : s.mentionKind === "news" ? "In the news" : "Posted";
        put(
          "heads_up",
          { code: "public_mention", label: `${what}: “${s.text.slice(0, 140)}${s.text.length > 140 ? "…" : ""}”`, points: decayed(W.publicMention, age, RADAR_HALF_LIFE_DAYS.publicMention) },
          { label: "From the web", at: iso(s.at), url: s.url }
        );
        break;
      }
      case "job_change": {
        const age = daysSince(s.at, now) ?? 0;
        if (age > RADAR_WINDOWS.jobChangeMax) break;
        put(
          "heads_up",
          { code: s.move === "left" ? JOB_LEFT_CODE : JOB_MOVE_CODE, label: s.text, points: decayed(W.jobChange[s.move], age, RADAR_HALF_LIFE_DAYS.jobChange) },
          { label: "Job move", at: iso(s.at) }
        );
        break;
      }
      case "email_event": {
        const card = emailCardFor(s, now);
        if (!card) break;
        const age = daysSince(s.at, now) ?? 0;
        // 60% to 100% of the base, by how well the ranker matched this person.
        const scaled = Math.round(card.base * (0.6 + 0.4 * Math.min(1, Math.max(0, s.fit))));
        const soon = card.kind === "prep" && s.at.getTime() - now.getTime() <= RADAR_WINDOWS.within48h * DAY_MS;
        const points = (card.halfLifeDays ? decayed(scaled, age, card.halfLifeDays) : scaled) + (soon ? W.upcomingMeetingWithin48h : 0);
        put(
          card.kind,
          { code: card.code, label: `${s.text}${s.why ? ` — ${s.why}` : ""}`.slice(0, 200), points },
          // The label is fixed on purpose: evidence labels reach the AI prompts, and nothing
          // from the mail itself belongs in one. The ref is how an accept finds the email.
          { label: "From your email", at: iso(s.at), ref: { emailEventId: s.eventId, onThread: s.onThread } },
          card.anchorAt
        );
        break;
      }
      case "inbound_unanswered": {
        const days = daysSince(s.at, now) ?? 0;
        if (days < RADAR_WINDOWS.inboundMin || days > RADAR_WINDOWS.inboundMax) break;
        put(
          "reach_out",
          { code: "inbound_unanswered", label: `They messaged you ${plural(days, "day")} ago and haven’t heard back`, points: W.inboundUnanswered },
          { label: "LinkedIn message", at: iso(s.at) }
        );
        break;
      }
      case "linkedin_thread_quiet": {
        const days = daysSince(s.at, now) ?? 0;
        // Only the lower bound bends to a stated rhythm; see `outreach-thresholds.ts`.
        if (days < idleThresholdFor(contact.cadenceDays, LINKEDIN_QUIET_MIN_DAYS) || days > LINKEDIN_QUIET_MAX_DAYS) break;
        if (s.count < 2) break;
        put(
          "reach_out",
          { code: "linkedin_thread_quiet", label: `Your LinkedIn thread went quiet ${plural(days, "day")} ago`, points: W.linkedinThreadQuiet },
          { label: `${plural(s.count, "message")} on LinkedIn`, at: iso(s.at) }
        );
        break;
      }
    }
  }

  // No "recent intro" reason any more: first and last interaction both equal the import time for
  // any contact an importer created, so it read "you met N days ago" about people never met.

  // Dormancy, against the rhythm the person stated or the default window. Going quiet is only a
  // reason for someone with a stated rhythm or an inner-circle tie with real evidence: everyone
  // else's silence is normal. Unknown recency is not dormancy either.
  const idle = daysSince(contact.lastInteractionAt, now);
  const silenceMatters = contact.cadenceDays !== null || (contact.tier === "inner" && contact.hasEvidence);
  if (idle !== null && silenceMatters) {
    const adaptiveDefault =
      contact.cadenceDays === null && contact.personalCadence && contact.personalCadence.gapCount >= 3
        ? Math.max(14, Math.min(90, Math.round(contact.personalCadence.medianDays * 1.35)))
        : DORMANT_DAYS;
    const window = idleThresholdFor(contact.cadenceDays, adaptiveDefault);
    if (idle >= window) {
      const overdue = Math.min(W.dormantOverdueCap, Math.round(W.dormantOverdueStep * (idle / window - 1)));
      const silenceLabel = contact.cadencePhrase
        ? `You said “${contact.cadencePhrase}”, and it’s been ${plural(idle, "day")}`
        : contact.cadenceDays === null && contact.personalCadence && contact.personalCadence.gapCount >= 3
        ? `${plural(idle, "day")} since you last spoke (usually every ~${contact.personalCadence.medianDays}d)`
        : `${plural(idle, "day")} since you last spoke`;
      add(
        drafts,
        "reconnect",
        {
          code: "dormant",
          label: silenceLabel,
          points: W.dormantBase + overdue,
        },
        { label: "Last in touch", at: iso(contact.lastInteractionAt), proof: { type: "record", table: "contacts", id: contact.id } }
      );
    }
  }

  // Context, suppression and totals, per kind.
  const touchedRecently = idle !== null && idle < RADAR_WINDOWS.touchedRecently;
  const scheduled = contact.nextFollowUpAt !== null;
  const out: KindScore[] = [];

  for (const [kind, draft] of drafts) {
    if (suppression.never !== null && suppression.never.has(kind)) continue;
    const snoozed = suppression.snoozedUntil[kind];
    if (snoozed && snoozed > now) continue;
    const accepted = suppression.acceptedAt[kind];
    if (accepted && daysBetween(now, accepted) < RADAR_WINDOWS.acceptExclude) continue;
    const dismissed = suppression.dismissedAt[kind];
    const dismissedDays = dismissed ? daysBetween(now, dismissed) : null;
    if (dismissedDays !== null && dismissedDays < RADAR_WINDOWS.dismissExclude) continue;
    if (scheduled && kind !== "prep" && kind !== "heads_up") continue;

    const reasons = [...draft.reasons];
    const tierPoints = contact.tier ? W.tier[contact.tier] : 0;
    if (tierPoints > 0) {
      reasons.push({ code: "tier", label: contact.tier === "inner" ? "One of your closest" : "A solid connection", points: tierPoints });
    }
    if (contact.priorityLevel >= 3) reasons.push({ code: "priority", label: "Marked high priority", points: W.priorityHigh });
    else if (contact.priorityLevel === 2) reasons.push({ code: "priority", label: "Marked a priority", points: W.priorityMedium });
    if ((contact.statedCloseness ?? 0) >= 4) reasons.push({ code: "stated_close", label: "You rated them close", points: W.statedClose });
    if (contact.targetPriority !== null) {
      reasons.push({
        code: "target_company",
        label: contact.company ? `Works at ${contact.company}, on your target list` : "At a company on your target list",
        points: W.targetCompany[contact.targetPriority],
      });
    }
    const goalPoints = Math.round(W.goalFit * Math.min(1, Math.max(0, contact.goalFit)));
    if (goalPoints > 0) reasons.push({ code: "goal_match", label: "Fits what you’re working on", points: goalPoints });
    const focusPoints = Math.round(W.focusFit * Math.min(1, Math.max(0, contact.focusFit ?? 0)));
    if (focusPoints > 0) {
      reasons.push({ code: "focus_match", label: "Fits your skills and the roles you’re watching", points: focusPoints });
    }
    if (contact.projectFit && contact.projectFit.score > 0) {
      reasons.push({
        code: "project_match",
        label: `${PROJECT_LINE}${contact.projectFit.projectTitle}`,
        points: Math.min(contact.projectFit.score, 18),
      });
    }
    const semPoints = Math.round(W.semanticContextBoost * Math.min(1, Math.max(0, contact.semanticFit ?? 0)));
    if (semPoints >= 4) {
      reasons.push({ code: "semantic_fit", label: "Deep alignment with what you’re working on", points: semPoints });
    }
    const steerPoints = Math.round(W.steeringFit * Math.min(1, Math.max(0, contact.steeringFit ?? 0)));
    if (steerPoints >= 4) {
      reasons.push({ code: "steering_match", label: "Matches your Radar steering focus", points: steerPoints });
    }
    if (touchedRecently && (kind === "reach_out" || kind === "reconnect")) {
      reasons.push({ code: "touched_recently", label: "You spoke recently", points: W.recentTouchPenalty });
    }
    if (dismissedDays !== null && dismissedDays < RADAR_WINDOWS.dismissPenalty) {
      reasons.push({ code: "dismissed_recently", label: "You dismissed this recently", points: W.dismissedPenalty });
    }
    if (briefNextStep) reasons.push({ code: "also:brief_next_step", label: `Next step: ${briefNextStep}`, points: 0 });
    if (scheduled) reasons.push({ code: "already_scheduled", label: "A follow-up is already set", points: W.scheduledPenalty });

    const baseScore = clampScore(reasons.reduce((sum, r) => sum + r.points, 0));
    const score = learnedScore(reasons, kind, contact.tier, model);
    reasons.sort((a, b) => b.points - a.points || a.code.localeCompare(b.code));
    out.push({
      kind,
      score,
      baseScore,
      reasons,
      evidence: draft.evidence,
      anchorAt: draft.anchorAt,
      secondaryContactId: draft.secondaryContactId ?? null,
      playType: draft.playType ?? null,
      playState: draft.playState ?? null,
    });
  }

  return out.sort(compareKindScores);
}

function clampScore(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)));
}

/**
 * The score after learning. Each learnable (signal) reason's points are scaled by the
 * geometric mean of its kind's multiplier and its own: a reconnect card nearly always
 * carries the dormancy reason, so multiplying by both would count the same votes twice.
 * The mean keeps each reason inside the model's bounds. Context reasons and penalties are
 * added back unchanged. With a neutral model every multiplier is 1 and this is exactly the
 * base score. Reason `points` stay the scorer's own, so the card, the "also" line and the AI
 * note key never move with it.
 */
function learnedScore(
  reasons: readonly RadarReason[],
  kind: RecommendationKind,
  tier: RadarTier | null,
  model: RadarModel | null
): number {
  if (!model) return clampScore(reasons.reduce((sum, r) => sum + r.points, 0));
  const k = kindMultiplier(model, kind);
  const kt = kindTierMultiplier(model, kind, tier);
  const hasKindTier = Boolean(model.kindTiers && Object.keys(model.kindTiers).length > 0);
  let total = 0;
  for (const r of reasons) {
    if (r.points > 0 && isLearnableReason(r.code)) {
      const rm = reasonMultiplier(model, r.code);
      total += r.points * (hasKindTier ? Math.cbrt(k * rm * kt) : Math.sqrt(k * rm));
    } else {
      total += r.points;
    }
  }
  return clampScore(total);
}

function compareKindScores(a: KindScore, b: KindScore): number {
  return b.score - a.score || KIND_PRIORITY[b.kind] - KIND_PRIORITY[a.kind];
}

/** When a recommendation stops being worth showing if nothing refreshes it. */
export function expiryFor(kind: RecommendationKind, anchorAt: Date | null, now: Date): Date {
  if (kind === "prep" && anchorAt) return new Date(anchorAt.getTime() + DAY_MS);
  return new Date(now.getTime() + RADAR_WINDOWS.expiry * DAY_MS);
}

function buildPickFromKind(contactId: string, winner: KindScore, runnerUp: KindScore | undefined, now: Date): RadarPick | null {
  const bucket = bucketFor(winner.score);
  if (!bucket) return null;
  const reasons = [...winner.reasons];
  const also = runnerUp?.reasons.find(
    (r) => r.points > 0 && !CONTEXT_CODES.has(r.code) && !REDUNDANT_ALSO[winner.kind]?.has(r.code)
  );
  if (also) reasons.push({ code: `also:${also.code}`, label: also.label, points: 0 });
  return {
    contactId,
    kind: winner.kind,
    score: winner.score,
    baseScore: winner.baseScore,
    bucket,
    reasons,
    // The lead reason's evidence first, so the two kept always include the one that proves it.
    evidence: leadFirst(winner.evidence, leadReason(reasons)?.code).slice(0, 2),
    expiresAt: expiryFor(winner.kind, winner.anchorAt, now),
    secondaryContactId: winner.secondaryContactId ?? null,
    playType: winner.playType ?? null,
    playState: winner.playState ?? null,
  };
}

/**
 * The winning kind for one person, with the runner-up's best base reason carried as a
 * zero-point "also" line. Null when nothing clears the lowest bucket.
 */
export function pickWinner(contactId: string, kinds: readonly KindScore[], now: Date): RadarPick | null {
  const ranked = [...kinds].sort(compareKindScores);
  const winner = ranked[0];
  if (!winner) return null;
  return buildPickFromKind(contactId, winner, ranked[1], now);
}

const SECONDARY_OPPORTUNITY_MIN_SCORE = 36;

/**
 * Radar v2 multi-slot selector: allows one Relationship/Timing card (`follow_up` lane) AND
 * one Opportunity/Connect card (`opportunities` or `connect` lane) per contact when the
 * second clears `SECONDARY_OPPORTUNITY_MIN_SCORE`, so a routine meeting never hides an
 * opportunity or warm intro.
 */
export function pickContactCards(contactId: string, kinds: readonly KindScore[], now: Date): RadarPick[] {
  const ranked = [...kinds].sort(compareKindScores);
  const primary = ranked[0];
  if (!primary) return [];
  const firstPick = buildPickFromKind(contactId, primary, ranked[1], now);
  if (!firstPick) return [];

  const primaryIsFollowUp = LANE_OF_KIND[primary.kind] === "follow_up";
  const secondary = ranked.find((k) => {
    if (k.kind === primary.kind) return false;
    const isFollowUp = LANE_OF_KIND[k.kind] === "follow_up";
    return primaryIsFollowUp ? !isFollowUp : isFollowUp;
  });

  if (secondary && secondary.score >= SECONDARY_OPPORTUNITY_MIN_SCORE) {
    const secondPick = buildPickFromKind(contactId, secondary, undefined, now);
    if (secondPick) return [firstPick, secondPick];
  }
  return [firstPick];
}

function leadFirst(evidence: readonly RadarEvidence[], code: string | undefined): RadarEvidence[] {
  return [...evidence].sort((a, b) => Number(b.code === code) - Number(a.code === code));
}

/**
 * An "also" line that would only restate the winner's lead. A reach-out already dates the
 * silence ("They messaged you 43 days ago…"), so "43 days since you last spoke" under it
 * says the same thing twice. Under a prep or follow-up card the same line is real news.
 */
const REDUNDANT_ALSO: Partial<Record<RecommendationKind, ReadonlySet<string>>> = {
  reach_out: new Set(["dormant"]),
};

/** Re-exported from the vocabulary module, where the model can read it without a cycle. */
export { CONTEXT_CODES };

/**
 * The run's final list: best first, at most `perKind` of any kind, at most `pending` total.
 * Ties break on kind priority, then contact id, so the order is total and repeatable.
 */
export function rankPicks<T extends RadarPick>(
  picks: readonly T[],
  caps: { pending: number; perKind: number } = RADAR_CAPS,
  /** What a pick is ranked on. The slate passes a score that favours a card already shown. */
  scoreOf: (pick: T) => number = (pick) => pick.score
): T[] {
  const sorted = [...picks].sort(
    (a, b) => scoreOf(b) - scoreOf(a) || KIND_PRIORITY[b.kind] - KIND_PRIORITY[a.kind] || a.contactId.localeCompare(b.contactId)
  );
  const perKind = new Map<RecommendationKind, number>();
  const out: T[] = [];
  for (const pick of sorted) {
    if (out.length >= caps.pending) break;
    const n = perKind.get(pick.kind) ?? 0;
    if (n >= caps.perKind) continue;
    perKind.set(pick.kind, n + 1);
    out.push(pick);
  }
  return out;
}
