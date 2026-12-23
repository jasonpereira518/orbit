"use client";

/**
 * "What to save": the takeaways, reminders and opportunities a note gave one person, ticked on
 * their own card. A reminder the notes stated and one Orbit inferred are told apart in words on
 * the row, because an inference read as a fact is the mistake to prevent.
 */
import { useId, useState } from "react";
import { Bell, Plus } from "lucide-react";
import { BARE_INPUT, PILL_ROW } from "@/components/capture/review/person-fields";
import type { SuggestionReviewItem } from "@/components/chat/bulk-notes-panel";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DatePickerButton } from "@/components/ui/date-picker";
import { SimpleSelect } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { REMINDER_TITLE_MAX } from "@/lib/capture/review-reducer";
import type { OpportunityReviewItem } from "@/lib/capture/types";
import { formatDay } from "@/lib/dates";
import type { PlannedReminder } from "@/lib/note-batches";
import { OPPORTUNITY_KINDS, type OpportunityKind } from "@/lib/opportunity-kinds";
import { shortDayLabel } from "@/lib/reminder-due-bucket";
import { cn } from "@/lib/utils";

/** One takeaway as the card holds it: unticked ones stay on screen so they can come back. */
export type TakeawayRow = { text: string; on: boolean };

function CheckRow({
  checked,
  onChecked,
  label,
  aside,
  children,
}: {
  checked: boolean;
  onChecked: (checked: boolean) => void;
  /** What the tick saves, for a screen reader. */
  label: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <li className={cn(PILL_ROW, "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[1.625rem] px-3.5 py-3 @lg:flex-nowrap")}>
      <Checkbox checked={checked} onCheckedChange={(v) => onChecked(Boolean(v))} aria-label={label} className="size-6 rounded-full border-foreground/25 bg-card" />
      <div className={cn("min-w-0 flex-1 transition-opacity duration-fast", !checked && "opacity-60")}>{children}</div>
      {aside && <div className="ml-9 shrink-0 @lg:ml-0">{aside}</div>}
    </li>
  );
}

/** A row's words, editable in place. One line that wraps, never a paragraph. */
function RowText({ id, value, onChange, label, maxLength, placeholder }: { id?: string; value: string; onChange: (v: string) => void; label: string; maxLength?: number; placeholder?: string }) {
  return (
    <Textarea
      id={id}
      rows={1}
      value={value}
      maxLength={maxLength}
      aria-label={label}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value.replace(/\n/g, " "))}
      onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
      className={cn(BARE_INPUT, "min-h-6 resize-none leading-snug md:text-base")}
    />
  );
}

export function TakeawayRows({ idPrefix, rows, onChange }: { idPrefix: string; rows: TakeawayRow[]; onChange: (rows: TakeawayRow[]) => void }) {
  const patch = (i: number, next: Partial<TakeawayRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...next } : r)));
  return (
    <>
      {rows.map((row, i) => (
        <CheckRow key={i} checked={row.on} onChecked={(on) => patch(i, { on })} label={`Save takeaway: ${row.text || "empty"}`}>
          <RowText
            id={`${idPrefix}-takeaway-${i}`}
            value={row.text}
            onChange={(text) => patch(i, { text })}
            label={`Takeaway ${i + 1}`}
            placeholder="Something worth remembering before you talk again"
          />
          <p className="type-meta">Goes on their timeline</p>
        </CheckRow>
      ))}
    </>
  );
}

export function AddTakeaway({ idPrefix, rows, onChange }: { idPrefix: string; rows: TakeawayRow[]; onChange: (rows: TakeawayRow[]) => void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      className="rounded-full text-muted-foreground"
      onClick={() => {
        onChange([...rows, { text: "", on: true }]);
        requestAnimationFrame(() => document.getElementById(`${idPrefix}-takeaway-${rows.length}`)?.focus());
      }}
    >
      <Plus /> Add a takeaway
    </Button>
  );
}

export function ReminderRows({
  items,
  people,
  onPatch,
}: {
  items: readonly SuggestionReviewItem[];
  /** Everyone in this capture who is not skipped, for moving a reminder to the right person. */
  people: readonly string[];
  onPatch: (key: string, patch: Partial<SuggestionReviewItem>) => void;
}) {
  return (
    <>
      {items.map((item) => (
        <ReminderRow key={item.key} item={item} people={people} onPatch={(patch) => onPatch(item.key, patch)} />
      ))}
    </>
  );
}

function ReminderRow({ item, people, onPatch }: { item: SuggestionReviewItem; people: readonly string[]; onPatch: (patch: Partial<SuggestionReviewItem>) => void }) {
  const uid = useId();
  const [open, setOpen] = useState(false);
  const implied = item.origin === "implied";
  const why = implied
    ? "Nobody said this. Orbit thinks it follows"
    : item.rawDatePhrase
      ? `Reminder, from “${item.rawDatePhrase}”`
      : "Reminder, no date given";
  return (
    <CheckRow
      checked={item.checked}
      onChecked={(checked) => onPatch({ checked })}
      label={`Set reminder: ${item.title}`}
      aside={
        <DatePickerButton
          aria-label={`Due date for ${item.title}`}
          aria-describedby={item.yearInferred ? `${uid}-year` : undefined}
          value={item.dueDateIso}
          onSelect={(dueDateIso) => onPatch({ dueDateIso })}
          label={item.dueDateIso ? shortDayLabel(item.dueDateIso) : "Pick a date"}
          className="rounded-full border-transparent bg-card"
        />
      }
    >
      <RowText value={item.title} onChange={(title) => onPatch({ title })} label="Reminder" maxLength={REMINDER_TITLE_MAX} />
      <p className="type-meta">
        <button type="button" aria-expanded={open} aria-controls={`${uid}-more`} onClick={() => setOpen((v) => !v)} className="rounded underline-offset-2 hover:text-foreground hover:underline">
          {why}
        </button>
        {item.priority === "critical" && <span className="font-medium text-destructive">. Critical</span>}
        {item.category === "waiting_on" && ". Waiting on them"}
        {item.yearInferred && (
          <span id={`${uid}-year`} className="text-warning">
            . Year not stated, so {item.dueDateIso.slice(0, 4)}
          </span>
        )}
      </p>
      {open && (
        <div id={`${uid}-more`} className="mt-2 space-y-2">
          <p className="type-support">{implied && item.rationale ? item.rationale : `“${item.sourceExcerpt}”`}</p>
          <div className="flex items-center gap-2">
            <span className="type-meta shrink-0">About</span>
            <SimpleSelect
              size="sm"
              aria-label="Who this reminder is about"
              className="w-auto max-w-full rounded-full bg-card"
              value={item.personNameOverride ?? ""}
              onValueChange={(v) => onPatch({ personNameOverride: v || null })}
              placeholder={item.personName ?? "Nobody"}
              // The empty value keeps the name the notes gave, so it is not listed twice.
              options={[
                { value: "", label: item.personName ?? "Nobody" },
                ...people.filter((p) => p.trim().toLowerCase() !== item.personName?.trim().toLowerCase()).map((p) => ({ value: p, label: p })),
              ]}
            />
          </div>
        </div>
      )}
    </CheckRow>
  );
}

/**
 * Reminders the save makes by itself: the note's action items, and a follow-up for someone you
 * had a real conversation with. They have no tick to clear, so they are said rather than
 * offered, and can be dismissed on the next screen.
 */
export function AutomaticReminders({ planned, followUpWhy }: { planned: readonly PlannedReminder[]; followUpWhy?: string }) {
  const own = planned.filter((p) => p.kind !== "dated");
  if (!own.length) return null;
  return (
    <li>
      <ul className="space-y-1 px-3.5">
        {own.map((p) => (
          <li key={`${p.kind}-${p.title}`} className="type-support flex items-start gap-2">
            <Bell aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0">
              {p.title}, <span className="whitespace-nowrap">{formatDay(p.dueDate)}</span>
              {p.kind === "follow_up" && followUpWhy && <span className="type-meta block">{followUpWhy}</span>}
            </span>
          </li>
        ))}
      </ul>
    </li>
  );
}

export function OpportunityRows({ items, onPatch }: { items: readonly OpportunityReviewItem[]; onPatch: (key: string, patch: Partial<OpportunityReviewItem>) => void }) {
  return (
    <>
      {items.map((item) => (
        <CheckRow
          key={item.key}
          checked={item.checked}
          onChecked={(checked) => onPatch(item.key, { checked })}
          label={`Save opportunity: ${item.label}`}
          aside={
            <SimpleSelect
              size="sm"
              aria-label={`Kind of opportunity: ${item.label}`}
              className="w-auto rounded-full border-transparent bg-card"
              value={item.kind}
              onValueChange={(v) => v && onPatch(item.key, { kind: v as OpportunityKind })}
              options={OPPORTUNITY_KINDS.map((k) => ({ value: k.value, label: k.label }))}
            />
          }
        >
          {/* The note's own words, never edited: the label is part of the hash that stops a
              re-pasted note from opening the same opportunity twice. */}
          <p className="text-base leading-snug">{item.label}</p>
          <p className="type-meta">
            Opportunity on their profile
            {item.dueDateIso ? `, by ${shortDayLabel(item.dueDateIso)}` : ""}
            {item.rawDatePhrase ? ` (“${item.rawDatePhrase}”)` : ""}
          </p>
        </CheckRow>
      ))}
    </>
  );
}
