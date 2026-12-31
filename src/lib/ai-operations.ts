/**
 * Every AI call Orbit makes, by the `operation` id it records in `usage_events`.
 *
 * One registry because three hand-kept lists drifted apart: the settings usage card's
 * labels, the admin adoption screen's `KNOWN_OPERATIONS`, and the managed allowance's
 * background set each missed a different handful of operations (extension.*, meeting.*,
 * chat.understand/rerank, recruiter.*…), so the card showed raw ids and adoption showed
 * live features as never used. Now each list is derived from this one, and `operation` is
 * typed as `AiOperationId` at the AI entry points, so an unregistered id fails `tsc`.
 *
 * Pure and client-importable: no `@/db`, no env, no SDKs.
 */
import type { ThinkingLevel } from "@/lib/ai-request-options";

/**
 * Which model an operation runs on.
 *
 *  - `user`        the model the person picked in Settings
 *  - `fast`        `FAST_MODELS[provider]` — the cheap tier
 *  - `vision`      `VISION_MODELS[provider]` — OCR, where a misread name can't be recovered
 *  - `embed`       the embedding model for the account's embedding backend
 *  - `transcribe`  the transcription chain (Whisper → Gemini)
 *  - `decision`    TypeSafe's Jev (`JEV_MODEL`), the decision model: typed questions in,
 *                  calibrated probabilities out. Runs only on the account's own TypeSafe key,
 *                  and every decision operation has the pre-Jev path to fall back to.
 *
 * This DRIVES routing: `modelForOperation` in `ai-models.ts` reads the tier, and the AI
 * entry points read that — there is no per-call-site model argument to disagree with it.
 */
export type AiTier = "user" | "fast" | "vision" | "embed" | "transcribe" | "decision";

type OperationSpec = {
  /** In words a person would use — the settings usage card shows this. */
  label: string;
  tier: AiTier;
  /**
   * How hard a thinking model should think, where the model has a dial (`ai-request-options`).
   * Absent = the provider's default, which for Gemini 3.x is to think at length. Set only
   * where the eval (`scripts/eval-ai.ts`) showed the lower level loses nothing.
   */
  thinking?: ThinkingLevel;
  /**
   * Bulk work running on the person's behalf rather than something they are waiting on.
   * On Orbit's keys it runs only while more than `BACKGROUND_FLOOR_SHARE` of the monthly
   * credits remain (`src/lib/managed-ai-policy.ts`).
   */
  background?: boolean;
  /**
   * What a JSON call does when the model ran into its output cap. `retry` (the default) asks
   * once more with double the cap, then fails; `fail` fails at once. Never "accept": a reply
   * cut off mid-JSON used to be patched into a valid, shorter one and recorded as a success.
   */
  onTruncate?: "retry" | "fail";
};

/**
 * WHY SO MANY OPERATIONS THINK "minimal".
 *
 * Gemini 3.x thinks by default — 3.5 Flash at "medium" — and a thinking token bills at the
 * output rate, $9 per million on that model, for extraction work whose visible answer is a
 * few hundred tokens. The Sep 19 2026 eval (docs/ai-evals/) measured it: turning thinking
 * down made these tasks CHEAPER AND BETTER, not cheaper and worse. Recruiter classification
 * went from 56% recall to 100%, voice-note name recall from 70% to 100%, capture reminders
 * from 83% to 100%, at a fraction of the cost. Long thinking was talking these tasks out of
 * answers that were in front of them.
 *
 * The meeting digest is deliberately NOT on this list: it is the one task where turning
 * thinking down cost something (action items 100% → 92%), and the eval that would settle it
 * is still owed. It stays on its provider's default until then.
 */
export const AI_OPERATIONS = {
  "capture.parse": { label: "Capture: reading notes", tier: "user", thinking: "minimal" },
  "capture.parse.identify": { label: "Capture: finding people", tier: "user", thinking: "minimal" },
  "capture.parse.details": { label: "Capture: details per person", tier: "user", thinking: "minimal" },
  "capture.parse.excerpt-retry": { label: "Capture: re-reading a person’s notes", tier: "user", thinking: "minimal" },
  "capture.dates": { label: "Capture: dates and reminders", tier: "fast", thinking: "minimal" },
  // The same five calls when nothing is waiting on them and nobody reviews the result (a Drive
  // import), so the managed background floor applies: `ai_result_cache` and the credit gate key
  // on the operation id. Same tiers and thinking as the ones above.
  "capture.parse.bg": { label: "Capture: reading notes (unattended)", tier: "user", thinking: "minimal", background: true },
  "capture.parse.identify.bg": { label: "Capture: finding people (unattended)", tier: "user", thinking: "minimal", background: true },
  "capture.parse.details.bg": { label: "Capture: details per person (unattended)", tier: "user", thinking: "minimal", background: true },
  "capture.parse.excerpt-retry.bg": { label: "Capture: re-reading a person’s notes (unattended)", tier: "user", thinking: "minimal", background: true },
  "capture.dates.bg": { label: "Capture: dates and reminders (unattended)", tier: "fast", thinking: "minimal", background: true },
  "capture.transcribe.page": { label: "Capture: reading photos", tier: "vision", thinking: "minimal" },
  "capture.transcribe.audio": { label: "Capture: voice notes", tier: "transcribe", thinking: "minimal" },
  "meeting.transcribe": { label: "Meeting transcription", tier: "transcribe", thinking: "minimal" },
  "meeting.digest": { label: "Meeting summaries", tier: "user" },
  "meeting.digest.map": { label: "Meeting summaries (long, per part)", tier: "user" },
  "meeting.digest.reduce": { label: "Meeting summaries (long, combined)", tier: "user" },
  "chat.answer": { label: "Chat answers", tier: "user" },
  "chat.understand": { label: "Chat: understanding the question", tier: "fast", thinking: "minimal" },
  "chat.rerank": { label: "Chat: ranking results", tier: "fast", thinking: "minimal" },
  "chat.title": { label: "Chat: naming the conversation", tier: "fast", thinking: "minimal" },
  // The research rounds before a multi-step answer: which lookups to make, not the answer
  // itself. On the user's model, because a weak tool choice wastes the rounds it costs. No
  // thinking level: this file only sets one where the eval showed it loses nothing, and this
  // operation has not been through the eval yet.
  "chat.gather": { label: "Chat: looking things up", tier: "user" },
  // scripts/eval-voice.ts --score only: Cosmo's prompt and orbit_tool, replayed on the account's
  // own model to compare Deepgram's think models. Never called by the product.
  "voice.eval": { label: "Cosmo test set (eval only)", tier: "user" },
  // scripts/eval-draft-voice.ts only: a judge says which of two drafts is closer to how the
  // person writes. Never called by the product.
  "draft.eval": { label: "Draft voice test (eval only)", tier: "user" },
  "chat.refine": { label: "Chat: rewriting a draft", tier: "fast", thinking: "minimal" },
  "search.embed": { label: "Search indexing", tier: "embed" },
  "search.embed.batch": { label: "Search indexing (bulk)", tier: "embed", background: true },
  "contact.brief": { label: "Contact briefs", tier: "user" },
  // A real name for a contact saved under a handle ("jsmith42"), when the address book and
  // the handle itself say nothing. A few words out; `@/lib/contact-name-sweep`.
  "contact.name_guess": { label: "Contacts: reading names from handles", tier: "fast", thinking: "minimal", background: true },
  // How Cosmo should say contacts' names: broad American IPA for up to 25 names a call, only for
  // the ones a US English voice would get wrong. Unattended, a few words out each; same sweep.
  "contact.name_pronounce": { label: "Contacts: how Cosmo says names", tier: "fast", thinking: "minimal", background: true },
  // Reading a feedback report for the operator: a one-line summary, a kind, a severity and an
  // earlier report it repeats. Runs on the OPERATOR's account, never the reporter's — see
  // `src/lib/feedback-triage.ts`. Unattended and a few dozen tokens out, so the fast tier.
  "feedback.triage": { label: "Feedback: reading reports for the operator", tier: "fast", thinking: "minimal", background: true },
  // The fast tier, like the other background extraction: nobody reads this answer directly,
  // it runs unattended on the person's own key, and the costly part of a searched answer is
  // the result pages it reads as input — which cost per token on the pricier model too. The
  // namesake risk is carried by the prompt's "confident or nothing" rule, not model size.
  "contact.work_history": { label: "Work history (web search)", tier: "fast", thinking: "minimal", background: true },
  // Briefing someone who is not a contact yet (/find), grounded in a web search on the
  // account's own key. Same cost reasoning as work history: the searches dominate the bill,
  // and the namesake risk is carried by the prompt's "confident or nothing" rule.
  "research.person": { label: "Research a person (web search)", tier: "fast", thinking: "minimal" },
  "research.company": { label: "Research a company (web search)", tier: "fast", thinking: "minimal" },
  "research.discover": { label: "Find people by description (web search)", tier: "fast", thinking: "minimal" },
  "events.why": { label: "Events: why talk to them", tier: "fast", thinking: "minimal" },
  // One sentence about a Radar card the scorer already chose, written during the nightly
  // pass on the account's own key: work on the person's behalf, not something they wait on.
  "radar.why": { label: "Radar: why this person", tier: "fast", thinking: "minimal", background: true },
  // The same sentence when the person clicks "Write a one-line why": they asked, so it may
  // spend starter credits like any foreground operation (radar.why above may not).
  "radar.why.ask": { label: "Radar: why this person", tier: "fast", thinking: "minimal" },
  // One call per nightly run: nudges the scorer's shortlist within ±15 points, given the
  // account's goals. It can reorder cards the rules already chose; it can never add one.
  "radar.rerank": { label: "Radar: ranking the shortlist", tier: "fast", thinking: "minimal", background: true },
  // A follow-up written overnight for a Today card, on the account's own key, so acting on
  // the card is review-and-send. The same prompt as "followup.draft"; background because
  // nobody is waiting on it.
  "radar.draft": { label: "Radar: drafts for Today", tier: "user", background: true },
  // The weekly Connect judge: which pairs of the person's notes are a real reason to introduce,
  // ask or share, with one quote from each side (src/lib/radar/connect.ts).
  "radar.connect": { label: "Radar: connecting your notes", tier: "fast", thinking: "minimal", background: true },
  // Extracts ongoing user projects from interactions, calendar, and notes during Radar runs.
  "radar.projects.extract": { label: "Radar: extracting active projects", tier: "fast", thinking: "minimal", background: true },
  // Radar's weekly web pass: events near the person, people to meet, open programs
  // (src/lib/radar/opportunities.ts). Every link it keeps is one the search cited.
  "radar.web": { label: "Radar: events, people and programs (web search)", tier: "fast", thinking: "minimal", background: true },
  "extension.parse": { label: "Extension: reading profiles", tier: "fast", thinking: "minimal" },
  "extension.starters": { label: "Extension: conversation starters", tier: "user" },
  // "Talking points" on a meeting's prep card: the user asked, so a foreground operation.
  "meeting.talking_points": { label: "Meeting: talking points", tier: "fast", thinking: "minimal" },
  "followup.draft": { label: "Follow-up drafts", tier: "user" },
  // One call that reads ~20 recent sent emails and writes a short description of how the user
  // writes (`@/lib/writing-style-profile`). Runs after a draft the user asked for, or on
  // Refresh: foreground, on their own model, because the profile shapes every draft after it.
  "style.profile": { label: "Writing style from sent mail", tier: "user" },
  // Reads up to 30 pairs (Orbit's draft, what the user sent) and writes down the changes they
  // made in at least 3 (`@/lib/draft-edits`). Fast tier: a comparison, not writing; one call
  // per 3 edited drafts, after the send that triggered it.
  "style.edits": { label: "Learning from your edits", tier: "fast", thinking: "minimal" },
  "outreach.draft": { label: "Outreach drafts", tier: "user" },
  "outreach.apollo": { label: "Outreach: prospect search", tier: "user" },
  "recruiter.scan": { label: "Recruiter scan", tier: "fast", thinking: "minimal", background: true },
  // Reads the newest messages of a hiring thread and returns events, people and asks. The fast
  // tier like the recruiter scan it descends from: nobody waits on it, it runs unattended on
  // the person's own key, and the guarantee is the TypeScript validator, not model size.
  "email.understand": { label: "Email insights: reading hiring threads", tier: "fast", thinking: "minimal", background: true },
  "recruiter.draft": { label: "Recruiter drafts", tier: "user" },
  // No producer since the relationship engine (2026-09-30); kept for usage history.
  "import.enrich": { label: "LinkedIn import summaries", tier: "fast", thinking: "minimal", background: true },
  // Jev (the decision model). Own ids, never an LLM operation's: `ai_result_cache` keys on
  // the operation and not the model, so a shared id would replay one engine's answer as the
  // other's.
  "recruiter.prefilter": { label: "Recruiter scan: spotting recruiters", tier: "decision", background: true },
  "recruiter.gate": { label: "Recruiter scan: ruling out non-recruiters", tier: "decision", background: true },
  "chat.rerank.decide": { label: "Chat: ranking results (decision model)", tier: "decision" },
  "chat.route": { label: "Chat: routing the question (decision model)", tier: "decision" },
  "chat.roster": { label: "Chat: company rosters (decision model)", tier: "decision" },
  "duplicates.same_person": { label: "Duplicates: same person? (decision model)", tier: "decision", background: true },
  "mentions.resolve": { label: "Capture: linking mentions (decision model)", tier: "decision" },
  "capture.merge_target": { label: "Capture: matching existing contacts (decision model)", tier: "decision" },
  "capture.checks": { label: "Capture: checking people, tags and referrals (decision model)", tier: "decision" },
  "calendar.kind": { label: "Calendar: which events are meetings (decision model)", tier: "decision", background: true },
  "notes.detect": { label: "Cloud notes: which docs are meeting notes (decision model)", tier: "decision", background: true },
  "capture.dates.gate": { label: "Capture: any dates to extract? (decision model)", tier: "decision" },
  "contact.brief.gate": { label: "Contact briefs: anything new? (decision model)", tier: "decision" },
  "extension.starters.gate": { label: "Extension: enough for openers? (decision model)", tier: "decision" },
  "import.enrich.gate": { label: "LinkedIn import: worth summarizing? (decision model)", tier: "decision", background: true },
  // The two work-history gates — the only decisions Orbit's own TypeSafe key answers
  // (`ORBIT_PAID_DECISIONS`, ai-access.ts; spec 2026-11-10-jev-work-history-design.md).
  "contact.work_history.recheck.gate": {
    label: "Work history: re-check needed? (decision model)",
    tier: "decision",
    background: true,
  },
  "contact.work_history.verify.gate": {
    label: "Work history: same person? (decision model)",
    tier: "decision",
    background: true,
  },
  "import.linkedin.timeline.decide": {
    label: "LinkedIn timeline events (decision model)",
    tier: "decision",
    background: true,
  },
  // The same decisions answered by the person's own model when there is no TypeSafe key
  // (decisions/llm.ts). Own ids: the answer cache keys on the operation, not the model.
  // Not `background`: it runs when the review queue renders, so a person is waiting on it, and
  // the managed floor would silently switch the ranking off once half the allowance is spent.
  "duplicates.same_person.llm": { label: "Duplicates: same person?", tier: "fast", thinking: "minimal" },
  "mentions.resolve.llm": { label: "Capture: linking mentions", tier: "fast", thinking: "minimal" },
  "notes.detect.llm": { label: "Cloud notes: which docs are meeting notes", tier: "fast", thinking: "minimal", background: true },
  "import.linkedin.timeline": {
    label: "LinkedIn timeline events",
    tier: "fast",
    thinking: "minimal",
    background: true,
  },
  "relationship.digest": {
    label: "Relationship analysis (conversations)",
    tier: "fast",
    thinking: "minimal",
    background: true,
  },
  // LinkedIn deep read, launch catch-up: one read of each already-summarised conversation's opening.
  "relationship.origin": {
    label: "Relationship analysis (how you met, one-time)",
    tier: "fast",
    thinking: "minimal",
    background: true,
  },
  // Radar v3: async batch strategist (scores, angles, why, opener) + Jev candidate/connect gates.
  "radar.analyst": { label: "Radar: strategist batch review", tier: "fast", background: true },
  "radar.candidate.worthy": { label: "Radar: candidate gate (decision model)", tier: "decision", background: true },
  "radar.connect.gate": { label: "Radar: connect gate (decision model)", tier: "decision", background: true },
} as const satisfies Record<string, OperationSpec>;

export type AiOperationId = keyof typeof AI_OPERATIONS;

/** The operations that run on the decision model — the only ids `Decider.ask` accepts. */
export type DecisionOperationId = {
  [K in AiOperationId]: (typeof AI_OPERATIONS)[K]["tier"] extends "decision" ? K : never;
}[AiOperationId];

/**
 * Ids that only exist in history: rows written before a call site was renamed or given its
 * own id. Labelled so old usage still reads as words, never offered to new code.
 */
const RETIRED_OPERATION_LABELS: Record<string, string> = {
  "capture.transcribe.images": "Capture: reading photos",
  "contact.summary": "Contact briefs",
  completeJson: "Other AI",
  completeMultimodalJson: "Other AI (images)",
};

export const AI_OPERATION_IDS = Object.keys(AI_OPERATIONS) as AiOperationId[];

export function isAiOperationId(value: string): value is AiOperationId {
  return Object.prototype.hasOwnProperty.call(AI_OPERATIONS, value);
}

export function aiOperationLabel(operation: string): string {
  if (isAiOperationId(operation)) return AI_OPERATIONS[operation].label;
  return RETIRED_OPERATION_LABELS[operation] ?? operation;
}

export function aiOperationTier(operation: AiOperationId): AiTier {
  return AI_OPERATIONS[operation].tier;
}

export function aiOperationThinking(operation: string): ThinkingLevel | undefined {
  return isAiOperationId(operation) ? (AI_OPERATIONS[operation] as OperationSpec).thinking : undefined;
}

export function aiOperationOnTruncate(operation: string): "retry" | "fail" {
  return (isAiOperationId(operation) ? (AI_OPERATIONS[operation] as OperationSpec).onTruncate : undefined) ?? "retry";
}

export const BACKGROUND_AI_OPERATIONS: ReadonlySet<string> = new Set(
  AI_OPERATION_IDS.filter((id) => (AI_OPERATIONS[id] as OperationSpec).background === true)
);
