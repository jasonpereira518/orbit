/**
 * Pure derivations over a capture job's result and decisions. Shared by the review UI
 * (which phase to show, which card is next, who is in the summary) and the runner (which
 * people to save). No React, no DB — `scripts/smoke-capture-review-reducer.ts` drives it.
 */
import type {
  BulkNotePersonPreview,
  CaptureDecision,
  CaptureDecisionKind,
  CaptureDecisions,
  CaptureJobResult,
  CaptureJobStatus,
  CaptureOpportunityChoices,
  CapturePendingCard,
  CaptureReminderChoices,
  OpportunityReviewItem,
} from "@/lib/capture/types";
import type { SuggestionReviewItem } from "@/components/chat/bulk-notes-panel";
import { clampCloseness } from "@/lib/capture/closeness";
import {
  followUpDaysFor,
  planNameKey,
  planReminders,
  shouldCreateFollowUp,
  type PlannedReminder,
  type ReminderPlanCommitment,
  type ReminderPlanParticipant,
} from "@/lib/note-batches";
import type { OpportunityKind } from "@/lib/opportunity-kinds";
import type { ReminderPriority } from "@/db/schema";

export type CapturePhase =
  | "input"
  | "extracting"
  | "resume"
  | "review"
  | "summary"
  | "saving"
  | "saved";

/**
 * The cards that have a verdict. A card reopened by Back keeps its entry (`clearVerdict`)
 * but is pending again, so it is not in here — which is what keeps every "is this card
 * decided?" check below, and in the runner, honest.
 */
export function peopleDecisions(decisions: CaptureDecisions | null | undefined): Record<string, CaptureDecision> {
  const out: Record<string, CaptureDecision> = {};
  for (const [key, card] of Object.entries(decisions?.people ?? {})) {
    if (card.decision) out[key] = card;
  }
  return out;
}

/**
 * Back on a card. Only the verdict goes: the edits, the save target, the closeness and the
 * tags stay on the job, so the card reopens exactly as it was left — and a reload finds
 * the same thing, because this is what gets stored.
 */
export function clearVerdict(card: CaptureDecision | CapturePendingCard): CapturePendingCard {
  return { ...card, decision: null };
}

/** The contact whose page a note was logged from (`/capture?contactId=`). */
export type SeedContact = { id: string; fullName: string; company: string | null; title: string | null };

/**
 * A note logged from a person's page is about that person, whether or not it names them
 * ("she sent me the link"). So they are always on a card that saves into their contact,
 * and a reminder with nobody named is theirs.
 *
 * A card the parse already tied to them (its target, a listed candidate, or their full
 * name) is used as it is. Anybody else in the note keeps their own card: a lone "Leo" on
 * Dana's page is Leo, never Dana.
 */
export function withSeedContact<
  R extends Pick<CaptureJobResult, "items" | "suggestedReminders"> & Partial<Pick<CaptureJobResult, "interactionDate" | "interactionType">>,
>(result: R, seed: SeedContact | null | undefined, notes: string): R {
  if (!seed) return result;
  const seedName = seed.fullName.trim().toLowerCase();
  const found =
    result.items.find((i) => i.suggestedMergeId === seed.id) ??
    result.items.find((i) => i.duplicates.some((d) => d.id === seed.id)) ??
    result.items.find((i) => (i.parsed.name ?? "").trim().toLowerCase() === seedName);
  const candidate = { id: seed.id, fullName: seed.fullName, company: seed.company, title: seed.title, reason: "Logged from their page", confidence: 1 };
  const card: BulkNotePersonPreview = found
    ? {
        ...found,
        suggestedMergeId: seed.id,
        suggestedNew: undefined,
        duplicates: found.duplicates.some((d) => d.id === seed.id) ? found.duplicates : [candidate, ...found.duplicates],
      }
    : {
        key: `seed-${seed.id}`,
        notes,
        parsed: {
          name: seed.fullName,
          company: seed.company,
          role: seed.title,
          presence: "participant",
          location: null,
          email: null,
          linkedin_url: null,
          met_at: null,
          topics: [],
          action_items: [],
          follow_up_recommendation: null,
          follow_up_days: null,
          relationship_score_suggestion: null,
          relevance: null,
          tags: [],
          summary: null,
          key_facts: [],
          opportunities: [],
          implied_next_steps: [],
          shared_interests: [],
          suggested_next_message: null,
          confidence: 1,
          interaction_date: result.interactionDate ?? null,
          low_confidence_fields: [],
        },
        opportunities: [],
        impliedSteps: [],
        cadence: null,
        duplicates: [candidate],
        suggestedMergeId: seed.id,
        sharedNoteTexts: [],
        interactionDate: result.interactionDate ?? null,
        interactionType: result.interactionType ?? null,
      };
  return {
    ...result,
    items: found ? result.items.map((i) => (i === found ? card : i)) : [card, ...result.items],
    suggestedReminders: result.suggestedReminders.map((r) => (r.personName ? r : { ...r, personName: card.parsed.name })),
  };
}

/** Index of the first card without a decision, or -1 when every card is decided. */
export function firstPendingIndex(
  items: readonly Pick<BulkNotePersonPreview, "key">[],
  decisions: CaptureDecisions | null | undefined
): number {
  const people = peopleDecisions(decisions);
  for (let i = 0; i < items.length; i++) {
    if (!people[items[i].key]) return i;
  }
  return -1;
}

export type DecisionCounts = { accepted: number; rejected: number; skipped: number; pending: number };

export function countDecisions(
  items: readonly Pick<BulkNotePersonPreview, "key">[],
  decisions: CaptureDecisions | null | undefined
): DecisionCounts {
  const people = peopleDecisions(decisions);
  const counts: DecisionCounts = { accepted: 0, rejected: 0, skipped: 0, pending: 0 };
  for (const item of items) {
    const d = people[item.key]?.decision;
    if (d === "accept") counts.accepted += 1;
    else if (d === "reject") counts.rejected += 1;
    else if (d === "skip") counts.skipped += 1;
    else counts.pending += 1;
  }
  return counts;
}

/** The people a save will write, in card order, each with its decision. */
export function acceptedPeople(
  items: readonly BulkNotePersonPreview[],
  decisions: CaptureDecisions | null | undefined
): Array<{ item: BulkNotePersonPreview; decision: CaptureDecision; index: number }> {
  const people = peopleDecisions(decisions);
  const out: Array<{ item: BulkNotePersonPreview; decision: CaptureDecision; index: number }> = [];
  items.forEach((item, index) => {
    const decision = people[item.key];
    if (decision?.decision === "accept") out.push({ item, decision, index });
  });
  return out;
}

export function setAsidePeople(
  items: readonly BulkNotePersonPreview[],
  decisions: CaptureDecisions | null | undefined,
  kind?: Exclude<CaptureDecisionKind, "accept">
): Array<{ item: BulkNotePersonPreview; decision: CaptureDecision }> {
  const people = peopleDecisions(decisions);
  const out: Array<{ item: BulkNotePersonPreview; decision: CaptureDecision }> = [];
  for (const item of items) {
    const decision = people[item.key];
    if (!decision || decision.decision === "accept") continue;
    if (kind && decision.decision !== kind) continue;
    out.push({ item, decision });
  }
  return out;
}

/**
 * Which existing contact a card saves into by default. Any match the parse found wins —
 * "save to the same contact if the person is there already" — with the server's own
 * confident suggestion first, and a preferred contact (the profile the page was opened
 * from) above both.
 */
export function defaultMergeId(
  item: Pick<BulkNotePersonPreview, "duplicates" | "suggestedMergeId" | "suggestedNew">,
  preferredContactId?: string | null
): string | null {
  if (preferredContactId && item.duplicates?.some((d) => d.id === preferredContactId)) {
    return preferredContactId;
  }
  // The decision model read the note and says this is someone new: a bare name match must
  // not default the card into an existing contact (the person can still pick one).
  if (item.suggestedNew) return null;
  return item.suggestedMergeId ?? item.duplicates?.[0]?.id ?? null;
}

/**
 * Where the page opens for a job in a given state. `ready` means "extracted, untouched",
 * which gets the resume notice; `reviewing` means "at least one card decided", which goes
 * straight to the next pending card — or the summary when none is left.
 */
export function initialPhaseFor(
  job: { status: CaptureJobStatus; result: CaptureJobResult | null; decisions: CaptureDecisions | null } | null
): CapturePhase {
  if (!job) return "input";
  switch (job.status) {
    case "queued":
    case "extracting":
      return "extracting";
    case "ready":
      return job.result && job.result.items.length === 0 ? "summary" : "resume";
    case "reviewing": {
      const items = job.result?.items ?? [];
      return firstPendingIndex(items, job.decisions) === -1 ? "summary" : "review";
    }
    case "saving":
      return "saving";
    case "saved":
      return "saved";
    default:
      // ingesting / transcribed / failed / discarded all render the input UI, with the
      // transcript or the error shown inside it.
      return "input";
  }
}

/** The text a job's notes box shows: the typed text, then every transcribed block. */
export function captureJobText(job: { inputText: string | null; blocks: readonly { text: string }[] }): string {
  return [job.inputText, ...job.blocks.map((b) => b.text)].filter(Boolean).join("\n\n---\n\n");
}

/**
 * The job whose notes go back in the box on load: a transcript waiting for Extract, or an
 * EXTRACTION that failed (no result) — the draft was cleared when it queued, so the row is
 * the only copy. A SAVE failure has a result; its notes were read and "Try saving again" is
 * the way on. A failure with no text is not prefilled: an empty box holding a job id
 * discards that job (`useCaptureIngest`), which would take the error banner with it.
 */
export function prefillJobFor<J extends { status: CaptureJobStatus; result: unknown; inputText: string | null; blocks: readonly { text: string }[] }>(
  job: J | null
): J | null {
  if (!job) return null;
  if (job.status === "transcribed") return job;
  return job.status === "failed" && !job.result && captureJobText(job).trim() ? job : null;
}

/** The bar an EXPLICIT dated commitment clears to arrive pre-ticked, as the old panel did. */
export const EXPLICIT_AUTO_TICK_CONFIDENCE = 60;

/**
 * The bar an IMPLIED next step clears to arrive pre-ticked.
 *
 * Deliberately a separate, higher number. An implied item is Orbit's inference, and the
 * defining property of one is that there is no sentence to point at when the user asks why
 * it appeared — so a wrong pre-ticked inference costs more trust than a missed one costs
 * convenience. Everything between the extraction floor (60, in `implied-next-steps.ts`) and
 * this is still shown, just unticked: offered, never assumed.
 *
 * Do NOT collapse this into the explicit bar, and do NOT score implied items below 60 to
 * make them fall under it — that couples two unrelated meanings, and the next tweak to
 * confidence scoring would silently start auto-creating inferences.
 */
export const IMPLIED_AUTO_TICK_SCORE = 80;

/** Default ticks for the review list. */
export function defaultReminderKeys(
  suggestions: readonly {
    key: string;
    confidenceScore: number;
    origin?: "explicit" | "implied";
    priority?: ReminderPriority;
  }[]
): string[] {
  return suggestions
    .filter((s) => {
      // An implied next step (nobody said a date) is pre-ticked only when it rates critical or
      // high, which keeps a long note's review list from arriving full of maybes. A commitment
      // someone actually stated keeps main's rule: a missed promise costs more than a click.
      if (s.origin === "implied" && s.priority && s.priority !== "critical" && s.priority !== "high") {
        return false;
      }
      return s.origin === "implied"
        ? s.confidenceScore >= IMPLIED_AUTO_TICK_SCORE
        : s.confidenceScore >= EXPLICIT_AUTO_TICK_CONFIDENCE;
    })
    .map((s) => s.key);
}

/** The same cap as every other reminder-title boundary (`tools/definitions.ts`, `api/schemas.ts`). */
export const REMINDER_TITLE_MAX = 200;

/**
 * An edited dated-commitment title, as the summary stores it and the runner saves it:
 * trimmed and capped. Blank, or unchanged from the parsed title, means "no override".
 * The runner applies it too, because `decisions` is client-written JSON nothing validates.
 */
export function reminderTitleOverride(edited: unknown, parsed: string): string | undefined {
  if (typeof edited !== "string") return undefined;
  const t = edited.trim().slice(0, REMINDER_TITLE_MAX);
  return t && t !== parsed ? t : undefined;
}

/** The dated commitments as the review shows them: the parse's, with the stored ticks and edits on top. */
export function suggestionsFromChoices(result: Pick<CaptureJobResult, "suggestedReminders">, choices: CaptureReminderChoices | undefined): SuggestionReviewItem[] {
  const checked = new Set(choices?.checked ?? defaultReminderKeys(result.suggestedReminders));
  return result.suggestedReminders.map((s) => {
    const o = choices?.overrides?.[s.key];
    return {
      ...s,
      title: reminderTitleOverride(o?.title, s.title) ?? s.title,
      dueDateIso: o?.dueDateIso ?? s.dueDateIso,
      checked: checked.has(s.key),
      personNameOverride: o?.personName === undefined ? null : o.personName,
    };
  });
}

export function choicesFromSuggestions(items: readonly SuggestionReviewItem[], base: readonly { key: string; dueDateIso: string; title: string }[]): CaptureReminderChoices {
  const overrides: CaptureReminderChoices["overrides"] = {};
  for (const it of items) {
    const original = base.find((b) => b.key === it.key);
    const o: { personName?: string | null; dueDateIso?: string; title?: string } = {};
    if (it.personNameOverride !== null) o.personName = it.personNameOverride;
    if (original && it.dueDateIso !== original.dueDateIso) o.dueDateIso = it.dueDateIso;
    const title = original ? reminderTitleOverride(it.title, original.title) : undefined;
    if (title) o.title = title;
    if (Object.keys(o).length) overrides[it.key] = o;
  }
  return { checked: items.filter((i) => i.checked).map((i) => i.key), overrides };
}

type ReminderOwner = Pick<SuggestionReviewItem, "personName" | "personNameOverride">;
type NamedCard = { key: string; parsed: { name: string | null } };

/** `name` is the card's name as it stands now, which may be a correction of the note's. */
export function reminderBelongsTo(reminder: ReminderOwner, item: NamedCard, name: string): boolean {
  const owner = planNameKey(reminder.personNameOverride ?? reminder.personName);
  if (!owner) return false;
  return owner === planNameKey(name) || (!reminder.personNameOverride && owner === planNameKey(item.parsed.name));
}

/**
 * The reminders as they go to the save, once every card is decided. Reminders are ticked on
 * their person's card, so a skipped person takes theirs with them; one that is about nobody
 * here keeps its tick. A corrected name is written onto the reminder, because the save finds
 * the contact by name.
 */
export function remindersToSave<R extends ReminderOwner & { checked: boolean }>(
  reminders: readonly R[],
  people: readonly { item: NamedCard; name: string; kept: boolean }[]
): R[] {
  return reminders.map((r) => {
    const owners = people.filter((p) => reminderBelongsTo(r, p.item, p.name));
    const owner = owners.find((p) => p.kept) ?? owners[0];
    if (!owner) return r;
    if (!owner.kept) return { ...r, checked: false };
    const said = planNameKey(r.personNameOverride ?? r.personName);
    return said === planNameKey(owner.name) ? r : { ...r, personNameOverride: owner.name };
  });
}

/**
 * Opportunity ticks and kind corrections.
 *
 * Here rather than in the summary component for the reason the header gives: the runner and
 * the review UI have to agree, and a default that lives in only one of them shows one set
 * on screen and saves another. Absent choices mean "keep everything the parse found", so a
 * job whose decisions were written before this section existed does not silently save none.
 */
export function opportunityKey(personKey: string, index: number): string {
  return `${personKey}:${index}`;
}

export function opportunityChecked(
  choices: CaptureOpportunityChoices | null | undefined,
  key: string
): boolean {
  return choices ? choices.checked.includes(key) : true;
}

export function opportunityKindFor(
  choices: CaptureOpportunityChoices | null | undefined,
  key: string,
  fallback: OpportunityKind
): OpportunityKind {
  return choices?.kinds?.[key] ?? fallback;
}

/**
 * The rows to review, from the people who are still ACCEPTED.
 *
 * Derived rather than held in state, because setting somebody aside has to take their
 * opportunities with them — the runner filters by the accepted set, so a list that kept
 * showing them would be offering to save rows that could never be written.
 */
export function opportunityRows(
  accepted: readonly { item: BulkNotePersonPreview; decision: CaptureDecision }[],
  choices: CaptureOpportunityChoices | null | undefined
): OpportunityReviewItem[] {
  const rows: OpportunityReviewItem[] = [];
  for (const { item, decision } of accepted) {
    const personName = decision.edits?.name?.trim() || item.parsed?.name || "Unnamed";
    (item.opportunities ?? []).forEach((o, i) => {
      const key = opportunityKey(item.key, i);
      rows.push({
        ...o,
        key,
        personName,
        kind: opportunityKindFor(choices, key, o.kind),
        checked: opportunityChecked(choices, key),
      });
    });
  }
  return rows;
}

/**
 * `previous` carries keys that are not on screen — the opportunities of somebody who has
 * been set aside. Without it, setting a person aside and then changing your mind brings
 * their opportunities back unticked, because the write in between could only see the
 * visible rows.
 */
export function choicesFromOpportunities(
  rows: readonly OpportunityReviewItem[],
  items: readonly BulkNotePersonPreview[],
  previous: CaptureOpportunityChoices | null | undefined
): CaptureOpportunityChoices {
  const baseKind = new Map<string, OpportunityKind>();
  for (const item of items) {
    (item.opportunities ?? []).forEach((o, i) => baseKind.set(opportunityKey(item.key, i), o.kind));
  }
  const visible = new Set(rows.map((r) => r.key));

  const kinds: Record<string, OpportunityKind> = {};
  for (const [key, kind] of Object.entries(previous?.kinds ?? {})) {
    if (!visible.has(key)) kinds[key] = kind;
  }
  for (const row of rows) {
    if (row.kind !== baseKind.get(row.key)) kinds[row.key] = row.kind;
  }

  return {
    checked: [
      ...(previous?.checked ?? []).filter((k) => !visible.has(k)),
      ...rows.filter((r) => r.checked).map((r) => r.key),
    ],
    ...(Object.keys(kinds).length ? { kinds } : {}),
  };
}

/** Comma string ↔ list, the one place tags are split so the card and the dialog agree. */
export function parseTagNames(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(",")) {
    const t = raw.trim();
    const key = t.toLowerCase();
    if (!t || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

/** The reminder-relevant facts of one accepted card, derived exactly as the save derives them. */
export function reminderFactsFor(
  item: BulkNotePersonPreview,
  decision: CaptureDecision
): ReminderPlanParticipant & { closeness: number } {
  const closeness = clampCloseness(decision.relationshipScore, clampCloseness(item.parsed.relationship_score_suggestion));
  return {
    name: decision.edits?.name?.trim() || item.parsed.name,
    actionItems: item.parsed.action_items,
    createReminder: shouldCreateFollowUp(closeness, item.parsed.relevance, Boolean(item.parsed.follow_up_recommendation)),
    // A stated rhythm ("every two weeks") outranks the model and the closeness table.
    followUpDays: followUpDaysFor(closeness, item.parsed.follow_up_days, item.cadence?.days),
    followUpTitle: item.parsed.follow_up_recommendation,
    closeness,
  };
}

/** Every reminder a save of this job would write, given the dated suggestions still ticked. */
export function plannedCaptureReminders(
  result: Pick<CaptureJobResult, "items" | "anchorIso">,
  decisions: CaptureDecisions | null | undefined,
  commitments: readonly ReminderPlanCommitment[]
): PlannedReminder[] {
  return planReminders({
    anchorIso: result.anchorIso,
    participants: acceptedPeople(result.items, decisions).map(({ item, decision }) => reminderFactsFor(item, decision)),
    commitments,
  });
}

/**
 * Why each automatic follow-up exists, for the summary: the notes asked for one, or the
 * person is close enough that Orbit keeps in touch. Only people whose planned reminder IS
 * the follow-up (no action item or dated commitment took its place).
 */
export function followUpReasons(
  result: Pick<CaptureJobResult, "items" | "anchorIso">,
  decisions: CaptureDecisions | null | undefined,
  planned: readonly PlannedReminder[]
): Array<{ name: string; line: string }> {
  const followUps = new Set(planned.filter((p) => p.kind === "follow_up").map((p) => p.contactKey));
  return acceptedPeople(result.items, decisions).flatMap(({ item, decision }) => {
    const facts = reminderFactsFor(item, decision);
    const key = planNameKey(facts.name);
    if (!facts.createReminder || !facts.name || !key || !followUps.has(key)) return [];
    const line = item.parsed.follow_up_recommendation
      ? "Your notes asked for a follow-up"
      : `You marked this a real conversation, so Orbit set a follow-up in ${facts.followUpDays} days`;
    return [{ name: facts.name, line }];
  });
}

/** The summary's Save button: "Save meeting + 3 contacts + 2 reminders". */
export function saveButtonLabel(counts: { meeting: boolean; contacts: number; reminders: number; opportunities?: number }): string {
  const parts: string[] = [];
  if (counts.meeting) parts.push("meeting");
  if (counts.contacts) parts.push(`${counts.contacts} ${counts.contacts === 1 ? "contact" : "contacts"}`);
  if (counts.reminders) parts.push(`${counts.reminders} ${counts.reminders === 1 ? "reminder" : "reminders"}`);
  const opportunities = counts.opportunities ?? 0;
  if (opportunities) parts.push(`${opportunities} ${opportunities === 1 ? "opportunity" : "opportunities"}`);
  return parts.length ? `Save ${parts.join(" + ")}` : "Save";
}

/**
 * Where a card saved as "New" goes after the save re-runs duplicate detection. A card
 * defaults to merging into any duplicate it showed (`defaultMergeId`), so "New" on a card
 * that showed candidates is a choice, and the save must not reverse it. A confident match
 * the card never showed — a contact created since the parse, say by a retried save — is
 * still merged, which is what keeps a retry from creating the person twice.
 */
export function saveTimeMergeTarget(
  item: Pick<BulkNotePersonPreview, "duplicates">,
  decision: Pick<CaptureDecision, "mergeContactId">,
  top: { id: string; confidence: number } | null,
  threshold: number
): string | null {
  if (decision.mergeContactId) return decision.mergeContactId;
  if (!top || top.confidence < threshold) return null;
  if (item.duplicates.some((d) => d.id === top.id)) return null;
  return top.id;
}
