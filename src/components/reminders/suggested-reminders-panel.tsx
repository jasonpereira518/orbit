"use client";

import { PriorityChip } from "@/components/reminders/priority-chip";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { formatDay } from "@/lib/dates";
import { Check, ChevronDown, ChevronUp, Pencil, X } from "lucide-react";
import { runToastAction } from "@/lib/toast";
import {
  confirmSuggestedReminder,
  discardSuggestedReminder,
  restoreSuggestedReminder,
  type SuggestedReminderRow,
} from "@/actions/suggested-reminders";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DatePickerButton } from "@/components/ui/date-picker";
import { EmptyState } from "@/components/ui/empty-state";
import { shortDayLabel } from "@/lib/reminder-due-bucket";
import { cn } from "@/lib/utils";

function isoDayValue(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Dates found in notes, waiting for a yes or no: the reminders page's Suggested view. */
export function SuggestedRemindersPanel({ items }: { items: SuggestedReminderRow[] }) {
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const visible = items.filter((i) => !dismissed.has(i.id));

  if (!visible.length) {
    return (
      <EmptyState
        art="moon"
        headingLevel={3}
        title="All reviewed"
        description="Dates Orbit finds in your notes will wait here for you."
      />
    );
  }

  return (
    <section aria-labelledby="suggested-reminders">
      <div className="flex items-baseline gap-2.5">
        <h3 id="suggested-reminders" className="type-section">
          Suggested from your notes
        </h3>
        <span className="type-support tabular-nums">{visible.length}</span>
      </div>
      <p className="type-support mt-1 pb-3">Nothing is scheduled until you confirm it.</p>
      <ul className="divide-y divide-border/70 border-t border-border/70">
        {visible.map((item) => (
          <SuggestionRow
            key={item.id}
            item={item}
            onResolved={() =>
              setDismissed((prev) => new Set(prev).add(item.id))
            }
            // Hiding is local, so an Undo has to un-hide it here too: the refreshed
            // props bring the row back, but it would stay filtered out of `visible`.
            onRestored={() =>
              setDismissed((prev) => {
                const next = new Set(prev);
                next.delete(item.id);
                return next;
              })
            }
          />
        ))}
      </ul>
    </section>
  );
}

function SuggestionRow({
  item,
  onResolved,
  onRestored,
}: {
  item: SuggestedReminderRow;
  onResolved: () => void;
  onRestored: () => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [title, setTitle] = useState(item.title);
  const [dueDate, setDueDate] = useState(isoDayValue(new Date(item.dueDate)));

  function run(
    label: string,
    failure: string,
    fn: () => Promise<unknown>,
    undo?: () => Promise<{ restored: boolean }>
  ) {
    start(() =>
      runToastAction({
        run: async () => {
          await fn();
          onResolved();
        },
        success: label,
        failure,
        refresh: () => router.refresh(),
        undo: undo
          ? () => async () => {
              const result = await undo();
              if (result.restored) onRestored();
              return result;
            }
          : undefined,
      }).then(() => undefined)
    );
  }

  return (
    <li className="py-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          {editing ? (
            <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                aria-label="Reminder title"
              />
              <DatePickerButton
                value={dueDate}
                onSelect={setDueDate}
                label={shortDayLabel(dueDate)}
                className={cn(
                  "h-8 font-normal",
                  item.yearInferred && "ring-1 ring-warning/50"
                )}
              />
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <PriorityChip priority={item.priority} />
                <p className="type-row">{title}</p>
              </div>
              <p className="type-support">
                {[formatDay(item.dueDate), item.contactName, item.timingRationale].filter(Boolean).join(", ")}
              </p>
            </>
          )}

          {item.yearInferred && (
            <p className="text-sm text-warning">
              Year not stated in the notes — assumed{" "}
              {new Date(item.dueDate).getFullYear()}
            </p>
          )}

          <button
            type="button"
            onClick={() => setShowSource((v) => !v)}
            className="inline-flex items-center gap-1 text-left text-sm text-muted-foreground hover:text-foreground"
          >
            {showSource ? (
              <ChevronUp className="size-3" />
            ) : (
              <ChevronDown className="size-3" />
            )}
            from &ldquo;{item.rawDatePhrase}&rdquo;
          </button>
          {showSource && (
            <p className="rounded-lg bg-muted/50 p-3 text-sm text-muted-foreground">
              {item.sourceExcerpt}
            </p>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1 pointer-coarse:gap-4">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Edit"
            className="tap-target relative"
            disabled={pending}
            onClick={() => setEditing((v) => !v)}
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Confirm reminder"
            className="tap-target relative"
            disabled={pending || !title.trim()}
            onClick={() =>
              run("Reminder added", "Couldn’t add that reminder — try again?", () =>
                confirmSuggestedReminder(item.id, {
                  title: title.trim(),
                  dueDate,
                })
              )
            }
          >
            <Check className="size-3.5" />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Discard suggestion"
            className="tap-target relative"
            disabled={pending}
            onClick={() =>
              run(
                "Dismissed",
                "Couldn’t dismiss that — try again?",
                () => discardSuggestedReminder(item.id),
                () => restoreSuggestedReminder(item.id)
              )
            }
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>
    </li>
  );
}
