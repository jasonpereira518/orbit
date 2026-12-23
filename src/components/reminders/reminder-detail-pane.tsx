"use client";

import { PriorityChip } from "@/components/reminders/priority-chip";
import Link from "next/link";
import { IntentLink } from "@/components/ui/intent-link";
import { useMemo, useState } from "react";
import { longRelativeLabel } from "@/lib/relative-date";
import {
  Check,
  Coffee,
  FileText,
  Mail,
  NotebookPen,
  Phone,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { preloadComposer } from "@/components/email/compose-host";
import { useComposeLive } from "@/components/email/use-compose-live";
import { openReminderDraft } from "@/components/reminders/reminder-card";
import { Button, buttonVariants } from "@/components/ui/button";
import { ReminderFormFields } from "@/components/reminders/reminder-form-dialog";
import { ReminderSnoozeMenu } from "@/components/reminders/reminder-snooze-menu";
import { dueLabelFor } from "@/lib/reminder-due-bucket";
import { reminderTypeLabel, reminderTypeStyle } from "@/lib/reminder-display";
import type { ReminderRow } from "@/lib/reminders-page";
import { cn } from "@/lib/utils";

/**
 * Everything about one reminder, editable in place: the fields, the person it's about,
 * where it came from, and the way to draft a follow-up. The same component fills the inline pane
 * on wide screens and the sheet on narrow ones.
 */
export function ReminderDetailPane({
  item,
  today,
  lists,
  onClose,
  onDone,
  onReopen,
  onSnooze,
  onDelete,
  snoozeOpen,
  onSnoozeOpenChange,
}: {
  item: ReminderRow;
  today: string;
  lists: Array<{ id: string; name: string }>;
  onClose: () => void;
  onDone: (id: string) => void;
  onReopen: (id: string) => void;
  onSnooze: (id: string, ymd: string, label: string) => void;
  onDelete: (id: string) => void;
  snoozeOpen: boolean;
  onSnoozeOpenChange: (open: boolean) => void;
}) {
  const due = dueLabelFor(item.dueDay, today);
  // Bumped by Cancel: remounting the form is how its edits are discarded.
  const [formKey, setFormKey] = useState(0);
  const isDone = item.status === "done";

  // Stable while the row is unchanged: the form re-initializes whenever `initial` changes
  // identity, and a new object on every parent render would wipe what's being typed.
  const initial = useMemo(
    () => ({
      id: item.id,
      title: item.title,
      description: item.description,
      dueDate: item.dueDate,
      listId: item.listId,
      contactId: item.contactId,
      contactName: item.contactName,
      actionKind: item.actionKind,
    }),
    [item]
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-center gap-1 border-b border-border/60 px-3 py-2 pointer-coarse:gap-4">
        <h2 className="sr-only">Reminder details</h2>
        {!isDone && (
          <Button size="sm" variant="ghost" className="tap-target relative h-7 gap-1.5 px-2 text-xs" onClick={() => onDone(item.id)}>
            <Check className="size-3.5" /> Done
          </Button>
        )}
        {isDone && (
          <Button size="sm" variant="ghost" className="tap-target relative h-7 gap-1.5 px-2 text-xs" onClick={() => onReopen(item.id)}>
            <RotateCcw className="size-3.5" /> Reopen
          </Button>
        )}
        {!isDone && (
          <ReminderSnoozeMenu
            today={today}
            open={snoozeOpen}
            onOpenChange={onSnoozeOpenChange}
            onPick={(ymd, label) => onSnooze(item.id, ymd, label)}
            triggerLabel="Snooze"
            align="start"
          />
        )}
        <div className="flex-1" />
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Delete reminder"
          title="Delete (#)"
          className="tap-target relative text-muted-foreground hover:text-destructive"
          onClick={() => onDelete(item.id)}
        >
          <Trash2 className="size-3.5" />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Close details" title="Close (Esc)" className="tap-target relative" onClick={onClose}>
          <X className="size-3.5" />
        </Button>
      </header>

      <div className="min-h-0 flex-1 basis-0 space-y-5 overflow-y-auto overscroll-contain px-4 py-4">
        {due && (
          <p
            className={cn(
              "text-xs font-medium",
              due.bucket === "overdue" ? "text-warning" : "text-muted-foreground"
            )}
          >
            {due.bucket === "overdue" || due.bucket === "today" || due.bucket === "tomorrow"
              ? due.text
              : `Due ${due.text}`}
          </p>
        )}

        <ReminderFormFields
          key={formKey}
          open
          onClose={() => {}}
          onCancel={() => setFormKey((k) => k + 1)}
          mode="edit"
          lists={lists}
          defaultListId={item.listId}
          initial={initial}
          idPrefix={`reminder-pane-${item.id}`}
          autoFocusTitle={false}
          compact
        />

        {item.contactId && <ContactSection item={item} />}
        <ProvenanceSection item={item} />
      </div>
    </div>
  );
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="mb-2 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
      {children}
    </h3>
  );
}

function ContactSection({ item }: { item: ReminderRow }) {
  const composeLive = useComposeLive();
  const action = cn(buttonVariants({ variant: "outline", size: "sm" }), "h-8 gap-1.5");
  const showDraft =
    item.actionKind === "follow_up" || item.actionKind === "email" || item.actionKind === "task";

  return (
    <section aria-labelledby={`contact-${item.id}`}>
      <SectionHeading>
        <span id={`contact-${item.id}`}>Person</span>
      </SectionHeading>
      <div className="rounded-xl border border-border/70 p-3">
        <IntentLink href={`/contacts/${item.contactId}`} className="text-sm font-medium text-primary hover:underline">
          {item.contactName ?? "Linked contact"}
        </IntentLink>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {item.contactLastTouch
            ? `Last in touch ${longRelativeLabel(new Date(item.contactLastTouch))}`
            : "No logged conversations yet"}
        </p>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Link href={`/capture?contactId=${item.contactId}`} className={action}>
            {item.actionKind === "meet" ? <Coffee className="size-3.5" /> : <NotebookPen className="size-3.5" />}
            {item.actionKind === "meet" ? "Log meeting" : "Log a note"}
          </Link>
          {item.contactPhone && (
            <a href={`tel:${item.contactPhone}`} className={action}>
              <Phone className="size-3.5" /> Call
            </a>
          )}
          {item.contactEmail && (
            <a
              href={`mailto:${item.contactEmail}?subject=${encodeURIComponent(item.title)}`}
              className={action}
            >
              <Mail className="size-3.5" /> Email
            </a>
          )}
          {composeLive && showDraft && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 gap-1.5"
              onPointerEnter={preloadComposer}
              onFocus={preloadComposer}
              onClick={() =>
                openReminderDraft({ contactId: item.contactId!, reminderId: item.id, title: item.title, description: item.description })
              }
            >
              <Sparkles className="size-3.5" />
              Draft follow-up
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}

function ProvenanceSection({ item }: { item: ReminderRow }) {
  const label = reminderTypeLabel(item.reminderType, item.noteBatchId);
  const hasDetail = item.noteBatchId || item.sourceExcerpt || item.origin === "implied";
  if (!hasDetail && item.reminderType === "manual") return null;

  return (
    <section aria-labelledby={`source-${item.id}`}>
      <SectionHeading>
        <span id={`source-${item.id}`}>Where it came from</span>
      </SectionHeading>
      <div className="space-y-2 text-sm">
        <div className="flex flex-wrap items-center gap-1.5">
          <PriorityChip priority={item.priority} />
          {item.category === "waiting_on" && (
            <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-3xs font-medium text-sky-700 dark:text-sky-300">
              Waiting on them
            </span>
          )}
          <span
            className={cn(
              "rounded-full px-2 py-0.5 text-3xs font-medium uppercase tracking-wide",
              reminderTypeStyle(item.reminderType)
            )}
          >
            {label}
          </span>
          {item.origin === "implied" && (
            <span
              className="rounded-full bg-muted px-2 py-0.5 text-3xs font-medium uppercase tracking-wide text-muted-foreground"
              title="Orbit inferred this from what was discussed; the notes didn't say it outright."
            >
              Implied
              {item.confidenceScore != null ? ` · ${item.confidenceScore}%` : ""}
            </span>
          )}
        </div>
        {item.timingRationale && (
          <p className="text-xs text-muted-foreground">
            <span className="font-medium text-foreground">Timing:</span> {item.timingRationale}
          </p>
        )}
        {item.importanceReason && (
          <p className="text-xs text-muted-foreground">
            <span className="font-medium text-foreground">Why it matters:</span> {item.importanceReason}
          </p>
        )}
        {item.sourceExcerpt && (
          <blockquote className="rounded-lg border-l-2 border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            {item.rawDatePhrase && (
              <span className="mb-1 block font-medium text-foreground">“{item.rawDatePhrase}”</span>
            )}
            {item.sourceExcerpt}
          </blockquote>
        )}
        {item.noteBatchId && (
          <Link
            href={`/capture/${item.noteBatchId}`}
            className="inline-flex items-center gap-1.5 text-xs text-primary hover:underline"
          >
            <FileText className="size-3.5" /> Open the notes it came from
          </Link>
        )}
      </div>
    </section>
  );
}
