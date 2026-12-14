"use client";

import Link from "next/link";
import { IntentLink } from "@/components/ui/intent-link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  Copy,
  Mail,
  Pencil,
  Phone,
  Sparkles,
  NotebookPen,
  Coffee,
} from "lucide-react";
import { runToastAction, toast } from "@/lib/toast";
import { copyText } from "@/lib/clipboard";
import {
  draftFollowUpResponse,
  moveReminderToList,
} from "@/actions/reminders";
import type { ReminderActionKind, ReminderPriority, ReminderCategory } from "@/db/schema";
import { ACTION_KIND_LABELS } from "@/lib/reminder-action-kind";
import { dueDayOf, dueLabelFor, ymdInZone } from "@/lib/reminder-due-bucket";
import { reminderTypeLabel, reminderTypeStyle } from "@/lib/reminder-display";
import { ReminderDoneSnooze } from "@/components/reminders/reminder-done-snooze";
import { ReminderFormDialog } from "@/components/reminders/reminder-form-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { ExpandableText } from "@/components/ui/expandable-text";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";
import { TOAST_COPY } from "@/lib/toast-copy";

/**
 * Due text on the viewer's calendar — the same rule the reminders page uses
 * (`reminder-due-bucket.ts`), so a card and a row never disagree about "overdue". Computed
 * in the browser's zone, which the server can't know; the span suppresses the hydration
 * warning for the one render where the two differ.
 */
function dueLabel(dueDate: Date | string | null | undefined) {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const label = dueLabelFor(dueDayOf(dueDate, tz), ymdInZone(new Date(), tz));
  if (!label) return null;
  return {
    text: label.bucket === "overdue" || label.bucket === "today" || label.bucket === "tomorrow"
      ? label.text
      : `Due ${label.text}`,
    overdue: label.bucket === "overdue",
  };
}

export type ReminderCardListOption = {
  id: string;
  name: string;
};

export function ReminderCard({
  id,
  title,
  description,
  dueDate,
  reminderType,
  actionKind = "task",
  contactId,
  contactName,
  contactEmail,
  contactPhone,
  listId,
  lists,
  showListMove = false,
  compact = false,
  noteBatchId,
  priority,
  category,
  timingRationale,
}: {
  id: string;
  title: string;
  description?: string | null;
  dueDate?: Date | string | null;
  reminderType: string;
  actionKind?: ReminderActionKind;
  contactId?: string | null;
  contactName?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  listId?: string | null;
  lists?: ReminderCardListOption[];
  showListMove?: boolean;
  compact?: boolean;
  /** When this reminder came from a confirmed note paste, links the type chip back to its results page. */
  noteBatchId?: string | null;
  priority?: ReminderPriority;
  category?: ReminderCategory;
  timingRationale?: string | null;
  importanceReason?: string | null;
}) {
  const due = dueLabel(dueDate);
  const typeLabel = reminderTypeLabel(reminderType, noteBatchId);
  const router = useRouter();
  const [pending, start] = useTransition();
  const [draft, setDraft] = useState<string | null>(null);
  const [purpose, setPurpose] = useState("");
  const [moving, startMove] = useTransition();
  const [editing, setEditing] = useState(false);

  function generateDraft() {
    start(async () => {
      try {
        const result = await draftFollowUpResponse(id);
        setDraft(result.body);
        setPurpose(result.purpose);
      } catch (err) {
        toast.error(
          friendlyError(err, TOAST_COPY.draftFollowUpFailed)
        );
      }
    });
  }

  const kindLabel = ACTION_KIND_LABELS[actionKind] ?? "Task";
  const showDraft =
    actionKind === "follow_up" ||
    actionKind === "email" ||
    (Boolean(contactId) && actionKind === "task");

  const actionClass = cn(
    buttonVariants({ variant: "outline", size: "sm" }),
    "h-8"
  );

  return (
    <div className="rounded-xl border border-border/60 bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium">{title}</p>
            {priority === "critical" && (
              <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-3xs font-semibold uppercase tracking-wide text-rose-700 dark:text-rose-300">
                Critical
              </span>
            )}
            {priority === "high" && (
              <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-3xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300">
                High
              </span>
            )}
            {category === "waiting_on" && (
              <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-3xs font-medium text-sky-700 dark:text-sky-300">
                Waiting on them
              </span>
            )}
            {noteBatchId ? (
              <Link
                href={`/capture/${noteBatchId}`}
                className={cn(
                  "rounded-full px-2 py-0.5 text-3xs font-medium uppercase tracking-wide hover:underline",
                  reminderTypeStyle(reminderType)
                )}
              >
                {typeLabel}
              </Link>
            ) : (
              <span
                className={cn(
                  "rounded-full px-2 py-0.5 text-3xs font-medium uppercase tracking-wide",
                  reminderTypeStyle(reminderType)
                )}
              >
                {typeLabel}
              </span>
            )}
            {!compact && (
              <span className="rounded-full bg-muted/80 px-2 py-0.5 text-3xs font-medium uppercase tracking-wide text-muted-foreground">
                {kindLabel}
              </span>
            )}
          </div>
          {contactId && contactName && (
            <IntentLink
              href={`/contacts/${contactId}`}
              // 6px under the chips: the "From notes" chip above is a link too, and two small
              // tap targets need 24px between their centres (WCAG 2.5.8, axe target-size).
              className="mt-1.5 block text-xs text-primary hover:underline"
            >
              {contactName}
            </IntentLink>
          )}
          {description && (
            <ExpandableText text={description} lines={2} className="mt-1" />
          )}
          {due && (
            // The label is the viewer's calendar day (see `dueLabel` above), which the
            // server can't know — it renders in its own zone — so the one hydrating render
            // may differ. That's a timezone difference, not a data mismatch.
            <p
              suppressHydrationWarning
              className={cn(
                "mt-1 text-xs",
                due.overdue
                  ? "font-medium text-amber-700 dark:text-warning"
                  : "text-muted-foreground"
              )}
            >
              {due.text}
              {timingRationale && (
                <span className="ml-1.5 italic text-3xs text-muted-foreground-subtle">
                  · {timingRationale}
                </span>
              )}
            </p>
          )}

          <div className="mt-2 flex flex-wrap gap-1.5">
            {/* The contact name above is already a link to /contacts/{id}; a second
                "Open" button three lines below it was the same destination twice.
                For `meet` this used to render BOTH "Log" and "Log meeting" pointing
                at the identical /capture url — now one control, labelled for the
                kind. */}
            {contactId && (
              <Link
                href={`/capture?contactId=${contactId}`}
                className={actionClass}
              >
                {actionKind === "meet" ? (
                  <Coffee className="mr-1.5 h-3.5 w-3.5" />
                ) : (
                  <NotebookPen className="mr-1.5 h-3.5 w-3.5" />
                )}
                {actionKind === "meet" ? "Log meeting" : "Log a note"}
              </Link>
            )}
            {actionKind === "call" && contactPhone && (
              <a href={`tel:${contactPhone}`} className={actionClass}>
                <Phone className="mr-1.5 h-3.5 w-3.5" />
                Call
              </a>
            )}
            {actionKind === "email" && contactEmail && (
              <a
                href={`mailto:${contactEmail}?subject=${encodeURIComponent(title)}`}
                className={actionClass}
              >
                <Mail className="mr-1.5 h-3.5 w-3.5" />
                Email
              </a>
            )}
            {showDraft && contactId && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending}
                className="h-8"
                onClick={generateDraft}
              >
                <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                {pending
                  ? "Drafting…"
                  : draft
                    ? "Regenerate draft"
                    : "Draft follow-up"}
              </Button>
            )}
          </div>

          {showListMove && lists && lists.length > 1 && (
            <div className="mt-2">
              <label className="sr-only" htmlFor={`move-${id}`}>
                Move to list
              </label>
              <select
                id={`move-${id}`}
                className="h-8 rounded-lg border border-input bg-transparent px-2 text-xs"
                disabled={moving}
                value={listId ?? ""}
                onChange={(e) => {
                  const next = e.target.value;
                  if (!next || next === listId) return;
                  const previous = listId;
                  const nextName = lists.find((l) => l.id === next)?.name;
                  startMove(() =>
                    runToastAction({
                      run: () => moveReminderToList(id, next),
                      success: nextName ? `Moved to ${nextName}` : "Moved",
                      failure: "Couldn’t move that reminder — try again?",
                      refresh: () => router.refresh(),
                      // The prior list is already on the card, so the inverse is just
                      // a move back. Offered only when there was a list to return to.
                      undo: () =>
                        previous ? () => moveReminderToList(id, previous) : null,
                    }).then(() => undefined)
                  );
                }}
              >
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-start gap-1 pointer-coarse:gap-4">
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className="tap-target relative text-muted-foreground"
            aria-label="Edit reminder"
            onClick={() => setEditing(true)}
          >
            <Pencil className="size-3.5" />
          </Button>
          <ReminderDoneSnooze id={id} />
        </div>
      </div>

      <ReminderFormDialog
        open={editing}
        onOpenChange={setEditing}
        mode="edit"
        lists={lists ?? []}
        defaultListId={listId}
        initial={{
          id,
          title,
          description,
          dueDate,
          listId,
          contactId,
          contactName,
          actionKind,
        }}
      />

      {draft && (
        <div className="mt-3 rounded-lg bg-muted/50 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-3xs font-medium uppercase tracking-wide text-muted-foreground">
              Draft follow-up
            </p>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={async () => {
                if (await copyText(draft)) toast.success(TOAST_COPY.copied);
                else toast.error(TOAST_COPY.copyFailed);
              }}
            >
              <Copy className="mr-1 h-3 w-3" />
              Copy
            </Button>
          </div>
          {purpose ? (
            <p className="mb-1.5 text-xs text-muted-foreground">
              <span className="font-medium">Purpose</span> · {purpose}
            </p>
          ) : null}
          <p className="whitespace-pre-wrap text-sm text-muted-foreground">
            {draft}
          </p>
        </div>
      )}
    </div>
  );
}
