"use client";

/**
 * One person to check: who they are, the five fields worth a look, what the note gave them, and
 * the rest behind a disclosure. Presentational; `person-deck.tsx` owns the drafts and the order.
 */
import { useState } from "react";
import { ChevronDown, Pencil } from "lucide-react";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { ClosenessControl } from "@/components/capture/review/closeness-control";
import { PersonCoreFields, PersonMoreFields, moreFieldsFilled, type FieldSource, type PersonFieldValues } from "@/components/capture/review/person-fields";
import { SaveTargetChoice } from "@/components/capture/review/save-target-choice";
import { AddTakeaway, TakeawayRows, type TakeawayRow } from "@/components/capture/review/what-to-save";
import type { ClosenessLevel } from "@/lib/capture/closeness";
import { inNote } from "@/lib/capture/note-marks";
import { firstNameOf } from "@/lib/capture/review-copy";
import type { BulkNotePersonPreview } from "@/lib/capture/types";

export type PersonDraft = {
  fields: PersonFieldValues;
  /** The card's takeaways with their ticks; `fields.takeaways` is the ticked ones. */
  takeawayRows?: TakeawayRow[];
  mergeContactId: string | null;
  closeness: ClosenessLevel;
  closenessChosen?: boolean;
};

/** The ticked takeaways first, then any the note offered that are not on the card any more. */
function rowsFor(item: BulkNotePersonPreview, draft: PersonDraft): TakeawayRow[] {
  if (draft.takeawayRows) return draft.takeawayRows;
  const on = draft.fields.takeaways;
  return [...on.map((text) => ({ text, on: true })), ...(item.parsed.takeaways ?? []).filter((t) => !on.includes(t)).map((text) => ({ text, on: false }))];
}

export function PersonCard({
  item,
  draft,
  onDraft,
  idPrefix,
  handleProps,
  nextUp,
  children,
}: {
  item: BulkNotePersonPreview;
  draft: PersonDraft;
  onDraft: (patch: Partial<PersonDraft>) => void;
  idPrefix: string;
  /** Goes on the header, the one part of the card a drag may start from. */
  handleProps?: React.HTMLAttributes<HTMLDivElement>;
  /** Who comes after this person, top right. */
  nextUp?: React.ReactNode;
  /** The reminders and opportunities for this person, after the takeaways. */
  children?: React.ReactNode;
}) {
  const { fields } = draft;
  const who = firstNameOf(fields.name);
  const target = item.duplicates.find((d) => d.id === draft.mergeContactId) ?? null;
  // A weak match, or more than one, is worth deciding on purpose: the choice starts open.
  const [choosing, setChoosing] = useState(() => item.duplicates.length > 1 || (target ? target.confidence < 0.85 : false));
  const rows = rowsFor(item, draft);
  const filled = moreFieldsFilled(fields);

  const setRows = (takeawayRows: TakeawayRow[]) =>
    onDraft({ takeawayRows, fields: { ...fields, takeaways: takeawayRows.filter((r) => r.on).map((r) => r.text) } });

  const parsed = item.parsed as unknown as Record<string, unknown>;
  function sourceOf(field: string, value: string): FieldSource {
    if (!value.trim() || parsed[field] !== value) return null; // typed here
    if (item.parsed.low_confidence_fields?.includes(field)) return "check";
    if (inNote([item.notes, ...item.sharedNoteTexts].join(" "), value)) return "notes";
    if (target && ((field === "company" && target.company === value) || (field === "role" && target.title === value))) return "profile";
    return item.web?.filled.some((f) => f.toLowerCase() === field.replace("_url", "").replace("_", " ")) ? "web" : null;
  }

  return (
    <div className="@container rounded-[1.875rem] border border-border/70 bg-card p-5 shadow-md @2xl:rounded-[2.25rem] sm:p-7">
      <div className="flex touch-pan-y items-start gap-4" {...handleProps}>
        <ContactAvatar
          key={draft.mergeContactId ?? "new"}
          contactId={draft.mergeContactId}
          fullName={fields.name || "Unnamed person"}
          resolveOnDemand={Boolean(draft.mergeContactId)}
          className="size-14 @lg:size-[4.5rem]"
        />
        <div className="min-w-0 flex-1">
          <label className="group/name flex max-w-full items-center gap-2">
            <span className="sr-only">Name</span>
            <input
              id={`${idPrefix}-name`}
              value={fields.name}
              onChange={(e) => onDraft({ fields: { ...fields, name: e.target.value } })}
              autoComplete="off"
              dir="auto"
              placeholder="Add a name"
              className="field-sizing-content max-w-full min-w-0 truncate rounded-lg bg-transparent font-heading text-[1.5625rem] leading-tight text-ink outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-4 focus-visible:ring-offset-card @lg:text-3xl"
            />
            <Pencil aria-hidden className="size-4 shrink-0 text-muted-foreground opacity-60 transition-opacity duration-fast group-hover/name:opacity-100 group-focus-within/name:opacity-0" />
          </label>
          <p className="type-support mt-1">
            {draft.mergeContactId
              ? `Already in your contacts${target && target.fullName !== fields.name.trim() ? ` as ${target.fullName}` : ""}. This adds to that profile.`
              : "New to your contacts."}{" "}
            <button
              type="button"
              aria-expanded={choosing}
              aria-controls={`${idPrefix}-target`}
              onClick={() => setChoosing((v) => !v)}
              className="rounded font-medium text-primary underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              {draft.mergeContactId ? "Change" : "Already know them?"}
            </button>
          </p>
          {/* A combined upload has a card per person per note: say which note. */}
          {item.noteLabel && <p className="type-meta mt-1 truncate">From {item.noteLabel}</p>}
          {item.web?.filled.length ? (
            <p className="type-meta mt-1">
              Looked up on the web: {item.web.filled.join(", ")}
              {item.web.sourceUrl && (
                <>
                  .{" "}
                  <a href={item.web.sourceUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">
                    See the page
                  </a>
                </>
              )}
            </p>
          ) : null}
        </div>
        {nextUp}
      </div>

      {choosing && (
        <div id={`${idPrefix}-target`} className="mt-4 rounded-[1.25rem] bg-muted/70 p-4">
          <SaveTargetChoice name={`${idPrefix}-target`} candidates={item.duplicates} value={draft.mergeContactId} onChange={(mergeContactId) => onDraft({ mergeContactId })} />
        </div>
      )}

      <div className="mt-5">
        <PersonCoreFields idPrefix={idPrefix} value={fields} onChange={(patch) => onDraft({ fields: { ...fields, ...patch } })} sourceOf={sourceOf} />
      </div>

      <h3 className="type-section mt-7 mb-3">What to save</h3>
      <ul className="space-y-2">
        <TakeawayRows idPrefix={idPrefix} rows={rows} onChange={setRows} />
        {children}
      </ul>
      <div className="mt-1">
        <AddTakeaway idPrefix={idPrefix} rows={rows} onChange={setRows} />
      </div>

      <details className="group/more mt-4 border-t border-border/70 pt-4">
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg text-sm font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
          <ChevronDown aria-hidden className="size-4 text-muted-foreground transition-transform duration-base group-open/more:rotate-180" />
          Location, tags and more
          {filled > 0 && <span className="type-support font-normal">{filled} filled in</span>}
        </summary>
        <div className="mt-4 space-y-6">
          <ClosenessControl name={`${idPrefix}-closeness`} value={draft.closeness} label={`How close are you and ${who}?`} onChange={(closeness) => onDraft({ closeness, closenessChosen: true })} />
          <PersonMoreFields
            idPrefix={idPrefix}
            value={fields}
            onChange={(patch) => onDraft({ fields: { ...fields, ...patch } })}
            sourceOf={sourceOf}
            topics={item.parsed.topics}
            sharedNoteTexts={item.sharedNoteTexts}
            connections={item.parsed.connections ?? []}
          />
        </div>
      </details>
    </div>
  );
}
