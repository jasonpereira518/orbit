"use client";

import { useState } from "react";
import { useGuardedTransition } from "@/lib/single-flight";
import { useRouter } from "next/navigation";
import { Check, Pencil, Plus, X } from "lucide-react";
import { friendlyError } from "@/lib/errors";
import { toast } from "@/lib/toast";
import { updateContact } from "@/actions/contacts";
import { Button } from "@/components/ui/button";
import { ProfileSection } from "@/components/contacts/profile-section";
import { FACT_LIST_CAP, normalizeFactList } from "@/lib/fact-lists";
import { cn } from "@/lib/utils";

/** The three free-text lists a contact carries. All are extracted by AI and correctable here. */
export type FactField = "keyFacts" | "sharedInterests" | "opportunities";

/**
 * One editable list on a contact profile.
 *
 * These lists are written by AI extraction — from a pasted note, a capture, the browser
 * extension — and until now they could only be read. A wrong fact that the user could see
 * and not correct is worse than no fact: it goes on to feed the contact brief, the chat
 * context and every generated draft, so the mistake is repeated back to them in the
 * follow-ups they send.
 *
 * Saving here REPLACES the list, which is the whole point — the user is stating what is
 * true, so removing an entry removes it. Extraction paths union instead and can never
 * delete; see `mergeFactLists` in `@/lib/contact-writes` and the note in `@/lib/fact-lists`.
 */
export function EditableFactList({
  contactId,
  field,
  title,
  emptyHint,
  addLabel,
  items,
  inline = false,
}: {
  contactId: string;
  field: FactField;
  title: string;
  emptyHint: string;
  addLabel: string;
  items: string[];
  /** Short words, read as one line: "AI infrastructure, developer tools". */
  inline?: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string[]>(items);
  const [pending, start] = useGuardedTransition();

  function beginEdit() {
    // Seed from the prop rather than from the last draft: a cancelled edit must not be the
    // starting point for the next one.
    setDraft(items.length > 0 ? items : [""]);
    setEditing(true);
  }

  function save() {
    const next = normalizeFactList(draft);
    start(async () => {
      try {
        await updateContact(contactId, { [field]: next });
        setEditing(false);
        toast.success(`${title} saved`);
        router.refresh();
      } catch (err) {
        toast.error(
          friendlyError(err, `Couldn’t save those ${title.toLowerCase()} — try again?`)
        );
      }
    });
  }

  return (
    <ProfileSection
      side
      title={title}
      className="group/facts"
      action={
        editing ? null : (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            // Quiet until the block is pointed at. With nothing in it, or on a touch screen,
            // there is no hover to wait for.
            className={cn(
              "-my-1 -mr-1.5 text-muted-foreground",
              items.length > 0 &&
                "opacity-0 group-hover/facts:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
            )}
            onClick={beginEdit}
            aria-label={`Edit ${title.toLowerCase()}`}
            title="Edit"
          >
            <Pencil aria-hidden />
          </Button>
        )
      }
    >
      {editing ? (
          <div className="space-y-2">
            {draft.map((value, i) => (
              <div key={i} className="flex items-center gap-2">
                <input
                  type="text"
                  aria-label={`${title}, line ${i + 1}`}
                  value={value}
                  autoFocus={i === 0}
                  onChange={(e) =>
                    setDraft((prev) => prev.map((v, j) => (j === i ? e.target.value : v)))
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      // Enter adds the next bullet, the way a list wants to behave. Saving
                      // is the explicit button — Enter-to-save would make a stray keypress
                      // in the middle of editing commit a half-finished list.
                      setDraft((prev) => [...prev.slice(0, i + 1), "", ...prev.slice(i + 1)]);
                    }
                  }}
                  className="w-full rounded-lg border border-border/70 bg-transparent px-3 py-1.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-8 shrink-0 px-2 text-muted-foreground"
                  aria-label="Remove"
                  onClick={() => setDraft((prev) => prev.filter((_, j) => j !== i))}
                >
                  <X className="size-3.5" aria-hidden />
                </Button>
              </div>
            ))}
            {draft.length < FACT_LIST_CAP ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 gap-1.5"
                onClick={() => setDraft((prev) => [...prev, ""])}
              >
                <Plus className="size-3.5" aria-hidden />
                {addLabel}
              </Button>
            ) : (
              <p className="type-meta">
                That is the most {title.toLowerCase()} Orbit will keep for one person.
              </p>
            )}
            <div className="flex items-center gap-1 pt-1">
              <Button type="button" size="sm" disabled={pending} onClick={save}>
                <Check aria-hidden />
                {pending ? "Saving…" : "Save"}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : items.length === 0 ? (
          <p className="type-support">{emptyHint}</p>
        ) : inline && !items.some((item) => item.includes(",")) ? (
          <p className="text-[0.9375rem]/5.5">{items.join(", ")}</p>
        ) : (
          <ul className="space-y-2.5 text-[0.9375rem]/5.5">
            {items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
    </ProfileSection>
  );
}
