"use client";

/**
 * Checking a capture, from the first person to the save.
 *
 * Each person is saved as they are checked, with the reminders and opportunities ticked on
 * their own card, so there is no page between the last person and the end: deciding the last
 * one finishes the capture. The runner reads the choices from the job, not from the screen, so
 * a tick still waiting goes out before the decision it belongs to, and `finish` writes them
 * all and waits before it asks for the last save.
 *
 * What is left for `FinishStep` is every way to get here with nothing to save by itself:
 * nobody was kept, the notes held only dates, a meeting named no one, or the page was reloaded
 * (or a save refused) after the last decision.
 */
import { useRef, useState } from "react";
import { motion } from "motion/react";
import { recordCaptureChoices } from "@/actions/capture-jobs";
import { OrbitLoader } from "@/components/brand/orbit-loader";
import { PersonDeck, cardName, decisionFromDraft, draftFromItem } from "@/components/capture/review/person-deck";
import type { PersonDraft } from "@/components/capture/review/person-card";
import { AutomaticReminders, OpportunityRows, ReminderRows } from "@/components/capture/review/what-to-save";
import type { SuggestionReviewItem } from "@/components/chat/bulk-notes-panel";
import { Button } from "@/components/ui/button";
import type { CaptureJobView } from "@/lib/capture-jobs";
import { firstNameOf, joinNames, reviewHeadline } from "@/lib/capture/review-copy";
import {
  acceptedPeople,
  captureJobText,
  choicesFromOpportunities,
  choicesFromSuggestions,
  firstPendingIndex,
  opportunityRows,
  peopleDecisions,
  followUpReasons,
  plannedCaptureReminders,
  reminderBelongsTo,
  remindersToSave,
  saveButtonLabel,
  suggestionsFromChoices,
} from "@/lib/capture/review-reducer";
import type { BulkNotePersonPreview, CaptureDecision, CaptureDecisions, CapturePendingCard, OpportunityReviewItem } from "@/lib/capture/types";
import { DUR, EASE_HOUSE } from "@/lib/motion";
import { planNameKey } from "@/lib/note-batches";
import { toast } from "@/lib/toast";

/** Debounce for the ticks, so a reload mid-review brings them back. No save relies on it. */
const CHOICES_SAVE_DELAY_MS = 400;

/** The dated commitments as the save's plan takes them. */
const commitmentsOf = (reminders: readonly SuggestionReviewItem[]) =>
  reminders
    .filter((s) => s.checked)
    .map((s) => ({ title: s.title, dueDateIso: s.dueDateIso, dateBasis: s.dateBasis, personName: s.personNameOverride ?? s.personName }));

export function ReviewStep({
  job,
  saving,
  headerSlot,
  lead,
  preferredContactId,
  onDecide,
  onBack,
  onSaveDraft,
  onSave,
  onStartOver,
}: {
  job: CaptureJobView;
  /** The job is with the runner. */
  saving: boolean;
  /** A meeting's digest, above everything. */
  headerSlot: React.ReactNode;
  /** The sentence over the step, drawn the way the host page draws its title. */
  lead: (title: string | null, sub?: string) => React.ReactNode;
  preferredContactId?: string | null;
  /** Stores the decisions; the job as the server now has it, or null when it refused. */
  onDecide: (decided: Record<string, CaptureDecision>) => Promise<CaptureJobView | null>;
  onBack: (key: string) => void;
  onSaveDraft: (key: string, card: CapturePendingCard) => void;
  onSave: (jobId: string) => Promise<void>;
  onStartOver: () => void;
}) {
  const result = job.result!;
  const { items } = result;
  const stored = peopleDecisions(job.decisions);
  const [reminders, setReminders] = useState<SuggestionReviewItem[]>(() => suggestionsFromChoices(result, job.decisions.reminders));
  const [opportunityChoices, setOpportunityChoices] = useState(() => job.decisions.opportunities);
  // From the last decision until the job moves to "saving" (or the save is refused).
  const [finishing, setFinishing] = useState(false);
  const ticks = useRef<{ timer: number; choices: Parameters<typeof recordCaptureChoices>[1] } | null>(null);

  // Nothing here is read back from the reply: this state is the live copy, and a reply that
  // lands after the next card was decided would put the old card back on screen.
  function persist(choices: Parameters<typeof recordCaptureChoices>[1]) {
    if (ticks.current) window.clearTimeout(ticks.current.timer);
    ticks.current = { timer: window.setTimeout(sendTicks, CHOICES_SAVE_DELAY_MS), choices };
  }
  /** Actions from one page run in the order they are sent, so nothing waits on this. */
  function sendTicks() {
    if (!ticks.current) return;
    window.clearTimeout(ticks.current.timer);
    void recordCaptureChoices(job.id, ticks.current.choices).catch(() => null);
    ticks.current = null;
  }

  function patchReminder(key: string, patch: Partial<SuggestionReviewItem>) {
    const next = reminders.map((r) => (r.key === key ? { ...r, ...patch } : r));
    setReminders(next);
    persist({ reminders: choicesFromSuggestions(next, result.suggestedReminders), opportunities: opportunityChoices });
  }

  const allOpportunities = opportunityRows(
    items.map((item, index) => ({ item, index, decision: decisionFromDraft("accept", index, draftFromItem(item, job.decisions.people?.[item.key])) })),
    opportunityChoices
  );
  function patchOpportunity(key: string, patch: Partial<OpportunityReviewItem>) {
    // Every person's rows, not only this card's: the first tick writes the whole list.
    const next = choicesFromOpportunities(
      allOpportunities.map((o) => (o.key === key ? { ...o, ...patch } : o)),
      items,
      opportunityChoices
    );
    setOpportunityChoices(next);
    persist({ reminders: choicesFromSuggestions(reminders, result.suggestedReminders), opportunities: next });
  }

  async function finish(from: CaptureJobView) {
    if (ticks.current) window.clearTimeout(ticks.current.timer);
    ticks.current = null;
    setFinishing(true);
    try {
      const decided = peopleDecisions(from.decisions);
      const people = items.map((item) => ({ item, name: cardName(item, decided[item.key]), kept: decided[item.key]?.decision === "accept" }));
      const res = await recordCaptureChoices(from.id, {
        reminders: choicesFromSuggestions(remindersToSave(reminders, people), result.suggestedReminders),
        opportunities: opportunityChoices,
        // The meeting's ticks sit behind their own debounce, already on the job in the store.
        meeting: job.decisions.meeting,
      });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      await onSave(from.id);
    } catch {
      toast.error("Couldn’t save those people — try again?");
    } finally {
      setFinishing(false);
    }
  }

  async function decide(decided: Record<string, CaptureDecision>) {
    const after = { ...stored, ...decided };
    const isLast = items.every((it) => after[it.key]);
    // Before the write goes out: the store moves on at once, and with nobody left that would
    // show the finish step for the length of a round trip.
    if (isLast) setFinishing(true);
    sendTicks();
    const fresh = await onDecide(decided);
    if (!isLast) return;
    // An earlier decision that never reached the server is pending there: back to that card.
    // With nobody kept there is nothing to save unasked; `FinishStep` says so.
    if (!fresh || firstPendingIndex(items, fresh.decisions) !== -1 || !acceptedPeople(items, fresh.decisions).length) {
      setFinishing(false);
      return;
    }
    await finish(fresh);
  }

  const index = firstPendingIndex(items, job.decisions);
  const nameOf = (item: BulkNotePersonPreview) => cardName(item, job.decisions.people?.[item.key]);
  // Dates about someone who has no card here, or about nobody.
  const unowned = reminders.filter((r) => !items.some((item) => reminderBelongsTo(r, item, nameOf(item))));
  const notSkipped = items.filter((it) => !stored[it.key] || stored[it.key].decision === "accept").map(nameOf).filter(Boolean);

  function extrasFor(item: BulkNotePersonPreview, draft: PersonDraft, isLast: boolean) {
    const name = draft.fields.name;
    const alone: CaptureDecisions = { people: { [item.key]: decisionFromDraft("accept", 0, draft) } };
    const planned = plannedCaptureReminders(result, alone, commitmentsOf(reminders)).filter((p) => p.contactKey === planNameKey(name));
    const loose = isLast ? unowned : [];
    return (
      <>
        <ReminderRows items={reminders.filter((r) => reminderBelongsTo(r, item, name))} people={notSkipped} onPatch={patchReminder} />
        <OpportunityRows items={allOpportunities.filter((o) => o.key.startsWith(`${item.key}:`))} onPatch={patchOpportunity} />
        <AutomaticReminders planned={planned} followUpWhy={followUpReasons(result, alone, planned)[0]?.line} />
        {loose.length > 0 && (
          <li>
            <h4 className="type-support mt-4 mb-2">Also in these notes, about nobody here</h4>
            <ul className="space-y-2">
              <ReminderRows items={loose} people={notSkipped} onPatch={patchReminder} />
            </ul>
          </li>
        )}
      </>
    );
  }

  if (saving || finishing) {
    const names = acceptedPeople(items, job.decisions).map(({ item }) => firstNameOf(nameOf(item)));
    return (
      <div className="space-y-6">
        {lead(null)}
        <OrbitLoader size="lg" className="min-h-[22rem] justify-center" label={names.length && names.length < 4 ? `Saving ${joinNames(names)}…` : "Saving…"} />
      </div>
    );
  }

  const skipped = result.skippedNonPeople ?? [];
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: DUR.base, ease: EASE_HOUSE }} className="space-y-6">
      {headerSlot}
      {index >= 0 ? (
        <PersonDeck
          items={items}
          decisions={job.decisions}
          index={index}
          // A meeting's text is a transcript and a folded upload is several notes: each person's own part reads better.
          noteText={job.meetingSessionId || result.parts?.length ? "" : captureJobText(job)}
          preferredContactId={preferredContactId}
          lead={lead(reviewHeadline({ name: nameOf(items[index]), index: Object.keys(stored).length, total: items.length }))}
          renderExtras={extrasFor}
          onDecide={(decided) => void decide(decided)}
          onBack={onBack}
          onSaveDraft={onSaveDraft}
          onStartOver={onStartOver}
        />
      ) : (
        <FinishStep
          job={job}
          lead={lead}
          unowned={unowned}
          reminders={reminders}
          onPatchReminder={patchReminder}
          onSave={() => void finish(job)}
          onBack={items.length ? () => onBack(items[items.length - 1].key) : null}
          onStartOver={onStartOver}
        />
      )}
      {skipped.length > 0 && (
        <p className="type-meta">
          Left out {joinNames(skipped)}: {skipped.length === 1 ? "reads" : "read"} as a company or group, not a person.
        </p>
      )}
    </motion.div>
  );
}

function FinishStep({
  job,
  lead,
  unowned,
  reminders,
  onPatchReminder,
  onSave,
  onBack,
  onStartOver,
}: {
  job: CaptureJobView;
  lead: (title: string | null, sub?: string) => React.ReactNode;
  unowned: SuggestionReviewItem[];
  reminders: SuggestionReviewItem[];
  onPatchReminder: (key: string, patch: Partial<SuggestionReviewItem>) => void;
  onSave: () => void;
  onBack: (() => void) | null;
  onStartOver: () => void;
}) {
  const result = job.result!;
  const accepted = acceptedPeople(result.items, job.decisions);
  const names = accepted.map(({ item, decision }) => firstNameOf(cardName(item, decision)));
  const meeting = Boolean(job.meetingSessionId);
  // With people kept the plan counts what the save will write; with none, only what is ticked here.
  const dated = (accepted.length ? reminders : unowned).filter((r) => r.checked);
  const reminderCount = plannedCaptureReminders(result, job.decisions, commitmentsOf(dated)).length + (job.decisions.meeting?.extraReminderKeys.length ?? 0);
  const canSave = meeting || accepted.length > 0 || reminderCount > 0;

  const [title, sub] = accepted.length
    ? ["Everyone is checked", `Save to finish with ${names.length > 3 ? `the ${names.length} people you kept` : joinNames(names)}.`]
    : meeting
      ? ["Nobody to add from this meeting", "Save it to keep the summary and the reminders you ticked."]
      : result.items.length
        ? ["Nobody kept", unowned.length ? "You can still save the dates in these notes." : "Go back and keep someone, or start over."]
        : ["No one to add from these notes", unowned.length ? "They do have dates in them." : "Orbit found no people or dates to save."];

  return (
    <div className="space-y-6">
      {lead(title, sub)}
      {unowned.length > 0 && (
        <ul className="@container space-y-2 rounded-[1.875rem] border border-border/70 bg-card p-5 shadow-md">
          <ReminderRows items={unowned} people={names} onPatch={onPatchReminder} />
        </ul>
      )}
      <div data-cosmo-avoid className="flex flex-wrap items-center gap-2">
        {canSave && (
          <Button className="h-11 rounded-full px-6" onClick={onSave}>
            {saveButtonLabel({ meeting, contacts: accepted.length, reminders: reminderCount })}
          </Button>
        )}
        {onBack && (
          <Button variant="outline" className="h-11 rounded-full px-5" onClick={onBack}>
            Back
          </Button>
        )}
        <Button variant="ghost" className="h-11 rounded-full px-5 text-muted-foreground" onClick={onStartOver}>
          Start over
        </Button>
      </div>
    </div>
  );
}
