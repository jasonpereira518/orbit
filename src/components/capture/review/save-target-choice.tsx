"use client";

/**
 * Where this person goes: onto an existing contact, or in as a new one. Defaults to the
 * existing contact whenever the parse found one ("save to the same contact if they're
 * already there"), switchable with one click.
 */
import { useState } from "react";
import { SimpleSelect } from "@/components/ui/select";
import Link from "next/link";
import { motion } from "motion/react";
import { ReminderContactPicker } from "@/components/reminders/reminder-contact-picker";
import type { BulkNoteDuplicate } from "@/lib/capture/types";
import { SPRING_PILL } from "@/lib/motion";
import { cn } from "@/lib/utils";

export function SaveTargetChoice({
  candidates: matched,
  value,
  onChange,
  name,
  lockedName,
}: {
  candidates: BulkNoteDuplicate[];
  /** A contact id to update, or null to create. */
  value: string | null;
  onChange: (next: string | null) => void;
  name: string;
  /** Opened from this contact's profile: the choice is made. */
  lockedName?: string | null;
}) {
  // A contact the matcher missed, chosen by search. Kept beside the matcher's candidates so
  // the card can name them.
  const [picked, setPicked] = useState<BulkNoteDuplicate | null>(null);
  if (lockedName) {
    return (
      <p className="text-xs text-muted-foreground">
        Logging on <span className="font-medium text-foreground">{lockedName}</span>&apos;s timeline
      </p>
    );
  }
  const pickOther = (
    <ReminderContactPicker
      value={null}
      placeholder="Someone else…"
      triggerClassName="h-8 rounded-full text-sm"
      onChange={(next) => {
        if (!next) return;
        setPicked({ id: next.id, fullName: next.name, company: null, title: null, reason: "Picked by you", confidence: 1 });
        onChange(next.id);
      }}
    />
  );
  const candidates = picked && !matched.some((c) => c.id === picked.id) ? [picked, ...matched] : matched;
  if (!candidates.length) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <p>
          Nobody by this name yet, so this adds a <span className="font-medium text-foreground">new contact</span>.
        </p>
        {pickOther}
      </div>
    );
  }
  const selected = candidates.find((c) => c.id === value) ?? null;
  const updating = value !== null;
  const lowConfidence = selected ? selected.confidence < 0.85 : false;
  return (
    <div className="space-y-2">
      <div className="inline-flex w-full rounded-full bg-card p-[3px]" role="radiogroup" aria-label="Save as">
        <Segment name={name} active={updating} onSelect={() => onChange(selected?.id ?? candidates[0].id)} pill={`${name}-target`}>
          Update {selected ? shortName(selected.fullName) : "existing"}
        </Segment>
        <Segment name={name} active={!updating} onSelect={() => onChange(null)} pill={`${name}-target`}>
          Create new
        </Segment>
      </div>
      {updating && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
          {candidates.length > 1 ? (
            <SimpleSelect
              aria-label="Which contact to update"
              className="w-auto"
              value={value ?? ""}
              onValueChange={(v) => onChange(v || null)}
              options={candidates.map((c) => ({
                value: c.id,
                label: `${c.fullName}${c.company ? ` · ${c.company}` : c.title ? ` · ${c.title}` : ""}`,
              }))}
            />
          ) : (
            selected && (
              <span>
                {selected.company ? `${selected.company} · ` : selected.title ? `${selected.title} · ` : ""}
                {selected.reason.toLowerCase()}
              </span>
            )
          )}
          {selected && (
            <Link href={`/contacts/${selected.id}`} className="font-medium text-primary underline-offset-2 hover:underline" target="_blank">
              Open profile
            </Link>
          )}
          {lowConfidence && (
            <span className="text-warning">Looks like a match, but check it</span>
          )}
          {pickOther}
        </div>
      )}
    </div>
  );
}

function shortName(full: string) {
  const first = full.trim().split(/\s+/)[0] ?? full;
  return first.length > 14 ? `${first.slice(0, 13)}…` : first;
}

function Segment({
  name,
  active,
  onSelect,
  pill,
  children,
}: {
  name: string;
  active: boolean;
  onSelect: () => void;
  pill: string;
  children: React.ReactNode;
}) {
  return (
    <label
      className={cn(
        "relative flex flex-1 cursor-pointer items-center justify-center rounded-full px-3 py-1.5 text-sm font-medium transition-colors",
        active ? "text-accent-foreground" : "text-muted-foreground hover:text-foreground"
      )}
    >
      <input type="radio" name={name} checked={active} onChange={onSelect} className="peer sr-only" />
      {active && (
        <motion.span
          layoutId={pill}
          className="absolute inset-0 rounded-full bg-accent peer-focus-visible:ring-[3px] peer-focus-visible:ring-ring/50"
          transition={SPRING_PILL}
        />
      )}
      <span className="relative z-10 truncate">{children}</span>
    </label>
  );
}
