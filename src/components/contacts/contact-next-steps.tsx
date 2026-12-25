"use client";

import dynamic from "next/dynamic";
import { useState, useTransition } from "react";
import { Plus } from "lucide-react";
import { setActionItemStatus } from "@/actions/action-items";
import { markReminderDone, reopenReminderAction } from "@/actions/reminders";
import { PROFILE_ACTION, PROFILE_ROWS, ProfileSection } from "@/components/contacts/profile-section";
import { revealInteraction } from "@/components/contacts/reveal-interaction";
import { useHiddenSurfaces } from "@/components/layout/hidden-surfaces";
import { DoneCircle } from "@/components/ui/done-circle";
import type { ProfileNextStep } from "@/lib/contact-profile-view";
import { useIsQueuedOffline } from "@/lib/offline-queue-store";
import type { ReminderActionKind } from "@/db/schema";
import { runToastAction } from "@/lib/toast";
import { emitTourEvent } from "@/lib/tour/tour-events";
import { cn } from "@/lib/utils";

const ReminderFormDialog = dynamic(
  () => import("@/components/reminders/reminder-form-dialog").then((m) => ({ default: m.ReminderFormDialog })),
  { ssr: false, loading: () => null }
);

/** What the edit dialog needs of a reminder, beyond what its row shows. */
export type ProfileReminder = {
  id: string;
  title: string;
  description: string | null;
  dueDate: Date | string | null;
  listId: string | null;
  actionKind: ReminderActionKind | null;
};

type Dialog = { open: boolean; reminder: ProfileReminder | null };

/**
 * What is still open with someone: their reminders and the steps found in your notes, as one
 * list. Ticking one draws its check, strikes it through and folds it away (`.step-leave`),
 * with Undo in the toast.
 */
export function ContactNextSteps({
  contactId,
  contactName,
  steps,
  reminders,
  finished,
}: {
  contactId: string;
  contactName: string;
  steps: ProfileNextStep[];
  /** The rows behind the reminders in `steps` and `finished`, for editing. */
  reminders: ProfileReminder[];
  finished: Array<{ id: string; title: string; when: string | null }>;
}) {
  const hidden = useHiddenSurfaces();
  const canRemind = !hidden.has("page.reminders");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  // Ticked rows, held where they were while they fold: the action's own response already
  // carries a page without them. `gone` once folded, for a response that is slower than that.
  const [leaving, setLeaving] = useState<ReadonlyArray<{ step: ProfileNextStep; at: number }>>([]);
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
  // "Nothing open" rises only when the last one was ticked off here.
  const [emptiedHere, setEmptiedHere] = useState(false);

  // Once the page has caught up, a row that comes back was reopened somewhere else.
  const caughtUp = [...gone].filter((id) => !steps.some((s) => s.id === id));
  if (caughtUp.length > 0) setGone(new Set([...gone].filter((id) => !caughtUp.includes(id))));

  const rows = steps.filter((s) => !gone.has(s.id) && !leaving.some((l) => l.step.id === s.id));
  for (const l of leaving) rows.splice(Math.min(l.at, rows.length), 0, l.step);

  const comeBack = (id: string) => {
    setLeaving((prev) => prev.filter((l) => l.step.id !== id));
    setGone((prev) => new Set([...prev].filter((g) => g !== id)));
  };
  const edit = (id: string) => {
    const reminder = reminders.find((r) => r.id === id);
    if (reminder) setDialog({ open: true, reminder });
  };

  return (
    <ProfileSection
      title="Next steps"
      action={
        canRemind && (
          <button type="button" className={PROFILE_ACTION} onClick={() => setDialog({ open: true, reminder: null })}>
            Add a step <Plus aria-hidden />
          </button>
        )
      }
    >
      {rows.length === 0 ? (
        <p className={cn("text-base text-muted-foreground", emptiedHere && "reveal-mount")}>
          Nothing open. Steps from your notes and reminders show up here.
        </p>
      ) : (
        <ul className="border-t border-border">
          {rows.map((step, at) => (
            <Step
              key={`${step.kind}-${step.id}`}
              step={step}
              leaving={leaving.some((l) => l.step.id === step.id)}
              onLeave={() => {
                setEmptiedHere(true);
                setLeaving((prev) => [...prev, { step, at }]);
              }}
              onReturn={() => comeBack(step.id)}
              onFolded={() => {
                setGone((prev) => new Set(prev).add(step.id));
                setLeaving((prev) => prev.filter((l) => l.step.id !== step.id));
              }}
              onEdit={() => edit(step.id)}
            />
          ))}
        </ul>
      )}

      {finished.length > 0 && (
        <details className="mt-3">
          <summary className="type-support w-fit cursor-pointer rounded-md py-1 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
            {finished.length} finished {finished.length === 1 ? "reminder" : "reminders"}
          </summary>
          <ul className={cn(PROFILE_ROWS, "mt-2")}>
            {finished.map((r) => (
              <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2.5">
                <button type="button" className={cn(STEP_TITLE, "text-sm text-muted-foreground")} onClick={() => edit(r.id)}>
                  {r.title}
                </button>
                {r.when && <span className="type-support">{r.when}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}

      {dialog && (
        <ReminderFormDialog
          open={dialog.open}
          onOpenChange={(open) => setDialog((prev) => prev && { ...prev, open })}
          mode={dialog.reminder ? "edit" : "create"}
          title={dialog.reminder ? undefined : "Add a step"}
          // Left in whichever list it is in; a new one goes to the Inbox.
          lists={[]}
          defaultListId={dialog.reminder?.listId}
          initial={{
            ...(dialog.reminder ?? {}),
            actionKind: dialog.reminder?.actionKind ?? undefined,
            contactId,
            contactName,
          }}
        />
      )}
    </ProfileSection>
  );
}

const STEP_TITLE =
  "min-w-0 cursor-pointer rounded-sm text-left max-sm:-my-1 max-sm:py-1 underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50";

function Step({
  step,
  leaving,
  onLeave,
  onReturn,
  onFolded,
  onEdit,
}: {
  step: ProfileNextStep;
  leaving: boolean;
  onLeave: () => void;
  onReturn: () => void;
  onFolded: () => void;
  onEdit: () => void;
}) {
  const [pending, start] = useTransition();
  const waiting = useIsQueuedOffline(step.id);

  const finish = () => {
    if (pending || leaving) return;
    // Before the transition, not in it: what a transition sets shows only once it has finished.
    onLeave();
    start(async () => {
      const back = <T,>(undo: () => Promise<T>) => async () => {
        const undone = await undo();
        onReturn();
        return undone;
      };
      const shared = { success: "Marked done", failure: "Couldn’t mark that done — try again?" };
      const result =
        step.kind === "reminder"
          ? await runToastAction({
              ...shared,
              run: () => markReminderDone(step.id),
              undo: (snap) => (snap ? back(() => reopenReminderAction(snap)) : null),
              offline: { kind: "reminder.done", args: [step.id], subject: step.id },
            })
          : await runToastAction({
              ...shared,
              run: () => setActionItemStatus(step.id, "done"),
              undo: () => back(() => setActionItemStatus(step.id, "open")),
            });
      if (result === undefined) onReturn();
      else if (step.kind === "reminder") emitTourEvent("reminder.done");
    });
  };

  return (
    <li
      className={cn("grid grid-rows-[1fr]", leaving && "step-leave")}
      onAnimationEnd={(e) => {
        const row = e.currentTarget;
        if (e.target !== row || e.animationName !== "pair-fold") return;
        // The row takes the focus with it: hand it to the next one, or to the heading.
        if (row.contains(document.activeElement)) {
          const next = row.nextElementSibling ?? row.previousElementSibling;
          (next?.querySelector("button") ?? row.closest("section")?.querySelector("h2"))?.focus();
        }
        onFolded();
      }}
    >
      <div className="min-h-0 overflow-hidden">
        <div className="flex items-start gap-3.5 border-b border-border py-3.5">
          <DoneCircle done={leaving} aria-disabled={pending || leaving} aria-label={`Mark “${step.title}” done`} onClick={finish} className="mt-px" />
          <div className="flex min-w-0 flex-1 flex-col gap-x-6 gap-y-0.5 sm:flex-row sm:items-baseline sm:justify-between">
            <div className="min-w-0">
              <button
                type="button"
                title={step.kind === "reminder" ? "Edit reminder" : "Show where this came from"}
                onClick={step.kind === "reminder" ? onEdit : () => step.interactionId && revealInteraction(step.interactionId)}
                // The strike fades in rather than appearing, so its line is always there.
                className={cn(
                  STEP_TITLE,
                  "type-row line-through decoration-transparent transition-[color,text-decoration-color] duration-base ease-house",
                  leaving ? "text-muted-foreground decoration-current hover:line-through" : "hover:decoration-current"
                )}
              >
                {step.title}
              </button>
              {step.detail && <p className="type-support mt-0.5 line-clamp-2">{step.detail}</p>}
            </div>
            {(waiting || step.when) && (
              <p className={cn("shrink-0 text-sm tabular-nums", step.overdue && !waiting ? "font-medium text-warning" : "text-muted-foreground")}>
                {waiting ? "Waiting to sync" : step.when}
              </p>
            )}
          </div>
        </div>
      </div>
    </li>
  );
}
