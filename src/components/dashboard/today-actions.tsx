"use client";

import Link from "next/link";
import { useState, useTransition, type ComponentProps, type ReactNode } from "react";
import { CalendarCheck, Check, Mail, Sparkles } from "lucide-react";
import {
  clearContactFollowUp,
  markReminderDone,
  reopenReminderAction,
  scheduleContactFollowUp,
  snoozeReminderAction,
  undoClearContactFollowUpAction,
  unsnoozeReminderAction,
} from "@/actions/reminders";
import {
  FollowUpDraftSheetLazy,
  preloadFollowUpDraftSheet,
} from "@/components/follow-up/follow-up-draft-sheet-lazy";
import { useHiddenSurfaces } from "@/components/layout/hidden-surfaces";
import { Button, buttonVariants } from "@/components/ui/button";
import { promptNotificationsAfterFollowUpAction } from "@/lib/browser-notifications";
import type { DayPerson, DueRow, Lead } from "@/lib/dashboard-day";
import { runToastAction } from "@/lib/toast";
import { emitTourEvent } from "@/lib/tour/tour-events";
import { cn } from "@/lib/utils";

/**
 * What can be done to one due thing, for its row and for the button beside the headline, so
 * both say and undo the same. `onLeave` folds the row as soon as it is pressed; `onReturn`
 * brings it back when the change fails, waits for a connection, or is undone.
 */
export function useDueActions(
  row: Pick<DueRow, "kind" | "id">,
  { onLeave, onReturn }: { onLeave?: () => void; onReturn?: () => void } = {}
) {
  const [pending, start] = useTransition();

  // No `refresh` for the toast: every action here revalidates the dashboard, so its own
  // response already carries the new page, and a second read of it would be wasted.
  const leave = <T,>(options: Omit<Parameters<typeof runToastAction<T>>[0], "refresh">, then?: () => void) => {
    // Before the transition, not in it: what a transition sets shows only once it has finished.
    onLeave?.();
    start(async () => {
      const result = await runToastAction<T>({
        ...options,
        undo: (r) => {
          const inverse = options.undo?.(r);
          if (!inverse) return null;
          return async () => {
            const undone = await inverse();
            onReturn?.();
            return undone;
          };
        },
      });
      if (result === undefined) onReturn?.();
      else then?.();
    });
  };

  return {
    pending,
    done: () =>
      row.kind === "follow-up"
        ? leave({
            run: () => clearContactFollowUp(row.id),
            // Clearing one also closes that person's pending reminders, so it says how many.
            success: ({ remindersClosed: n }) =>
              n > 0 ? `Follow-up cleared, and ${n} ${n === 1 ? "reminder" : "reminders"} with it` : "Follow-up cleared",
            failure: "Couldn’t clear that follow-up — try again?",
            undo: ({ snapshot }) => () => undoClearContactFollowUpAction(snapshot),
          })
        : leave(
            {
              run: () => markReminderDone(row.id),
              success: "Marked done",
              failure: "Couldn’t mark that done — try again?",
              undo: (snap) => (snap ? () => reopenReminderAction(snap) : null),
              offline: { kind: "reminder.done", args: [row.id], subject: row.id },
            },
            () => emitTourEvent("reminder.done")
          ),
    snooze: () =>
      leave({
        run: () => snoozeReminderAction(row.id, 7),
        success: "Snoozed for a week",
        failure: "Couldn’t snooze that — try again?",
        undo: (snap) => (snap ? () => unsnoozeReminderAction(snap) : null),
        offline: { kind: "reminder.snooze", args: [row.id, 7], subject: row.id },
      }),
    remindIn: (days: number) =>
      leave({
        run: async () => {
          const result = await scheduleContactFollowUp(row.id, days);
          const alerts = await promptNotificationsAfterFollowUpAction();
          return { ...result, alerts };
        },
        success: ({ alerts }) =>
          `Follow-up set for ${days} days from now${alerts === "granted" ? " — desktop alerts are on" : ""}`,
        failure: "Couldn’t set that follow-up — try again?",
      }),
  };
}

/** Opens the draft for one person. The sheet's code loads on the way to the press, not with the page. */
export function WriteButton({
  person,
  intent,
  onSent,
  onUndone,
  finalFocus,
  children,
  ...button
}: {
  person: DayPerson;
  /** Why they are being written to, for the draft: a reminder's own words. */
  intent?: string;
  children: ReactNode;
} & Pick<ComponentProps<typeof WriteSheet>, "onSent" | "onUndone" | "finalFocus"> &
  ComponentProps<typeof Button>) {
  const [open, setOpen] = useState<boolean | null>(null);
  return (
    <>
      <Button
        type="button"
        {...button}
        onPointerEnter={preloadFollowUpDraftSheet}
        onFocus={preloadFollowUpDraftSheet}
        onClick={() => setOpen(true)}
      >
        {children}
      </Button>
      {open !== null && (
        <WriteSheet person={person} intent={intent} open={open} onOpenChange={setOpen} onSent={onSent} onUndone={onUndone} finalFocus={finalFocus} />
      )}
    </>
  );
}

export function WriteSheet({
  person,
  title,
  ...sheet
}: { person: DayPerson; title?: string } & Omit<ComponentProps<typeof FollowUpDraftSheetLazy>, "contactId" | "contactName" | "title">) {
  return (
    <FollowUpDraftSheetLazy
      {...sheet}
      contactId={person.id}
      contactName={person.name}
      title={title ?? `Write to ${person.first}`}
    />
  );
}

/** The brief a row hands its draft: a reminder's own title. "Follow up with X" adds nothing. */
export const writeIntent = (row: DueRow) => (row.kind === "reminder" ? row.title : undefined);

const NIGHT_BUTTON =
  "h-11 gap-2 rounded-xl border-transparent bg-night-ink px-4 text-[0.9375rem] font-medium text-night-sky hover:bg-white focus-visible:ring-night-ink/60 @xl/band:h-9.5 [&_svg]:size-[1.125rem]";

/** The button beside the headline: what the sentence asks for, done from here. */
export function LeadButton({ lead, fresh }: { lead: Lead; fresh: boolean }) {
  const hidden = useHiddenSurfaces();
  if (lead.do === "due") return <DueLead key={lead.row.id} row={lead.row} />;
  if (lead.do === "reach") return <WriteLead person={lead.person} />;
  const add = hidden.has("page.capture") ? "/contacts/new" : "/capture";
  return (
    <Link href={lead.do === "prepare" ? lead.href : add} className={cn(buttonVariants(), NIGHT_BUTTON)}>
      {lead.do === "prepare" ? <CalendarCheck aria-hidden /> : <Sparkles aria-hidden />}
      {lead.do === "prepare" ? "Prepare for it" : fresh ? "Add your first person" : "Add someone I met"}
    </Link>
  );
}

function DueLead({ row }: { row: DueRow }) {
  const { pending, done } = useDueActions(row);
  if (row.action === "write" && row.person) return <WriteLead person={row.person} intent={writeIntent(row)} />;
  return (
    <Button type="button" className={NIGHT_BUTTON} disabled={pending} onClick={done}>
      <Check aria-hidden />
      Mark it done
    </Button>
  );
}

function WriteLead({ person, intent }: { person: DayPerson; intent?: string }) {
  return (
    <WriteButton person={person} intent={intent} className={NIGHT_BUTTON}>
      <Mail aria-hidden />
      Write to {person.first}
    </WriteButton>
  );
}
