"use client";

/**
 * A past meeting's header, with its title and guest list editable in place. Before this only
 * chat could rename a meeting or fix who was in it (`saveMeetingDetails` had no UI), so a
 * mis-heard name stayed on the page, and on the speaker labels the transcript derives from the
 * guest list.
 */

import { useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Pencil, Plus, Users, X } from "lucide-react";
import { saveMeetingDetails } from "@/actions/meetings";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Field, FormError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { friendlyError } from "@/lib/errors";
import { plainErrorRead } from "@/lib/plain-error";
import type { MeetingAttendee } from "@/lib/meeting-sessions";
import { useSingleFlight } from "@/lib/single-flight";
import { toast } from "@/lib/toast";

const MAX_GUESTS = 50;

export function MeetingDetailsEditor({
  sessionId,
  title,
  attendees,
  children,
}: {
  sessionId: string;
  /** What the page shows: the stored title, else the summary's, else "Untitled meeting". */
  title: string;
  attendees: MeetingAttendee[];
  /** The date and length line, shown under the title in both modes. */
  children?: ReactNode;
}) {
  const router = useRouter();
  const editButton = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(title);
  const [guests, setGuests] = useState<MeetingAttendee[]>(attendees);
  const [newGuest, setNewGuest] = useState("");
  const [guestError, setGuestError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const flight = useSingleFlight();

  function startEditing() {
    setDraftTitle(title);
    setGuests(attendees);
    setNewGuest("");
    setGuestError(null);
    setFormError(null);
    setEditing(true);
  }

  function stopEditing() {
    setEditing(false);
    // The form that held focus is gone; put it back on the button that opened it.
    requestAnimationFrame(() => editButton.current?.focus());
  }

  /** The list with the name in the box on it, or null (and says why) when the list is full. */
  function withNewGuest(): MeetingAttendee[] | null {
    const name = newGuest.trim();
    if (!name || guests.some((g) => g.name.toLowerCase() === name.toLowerCase())) return guests;
    if (guests.length >= MAX_GUESTS) {
      setGuestError(`A meeting can list up to ${MAX_GUESTS} guests`);
      return null;
    }
    return [...guests, { name }];
  }

  function addGuest() {
    const next = withNewGuest();
    if (!next) return;
    setGuests(next);
    setNewGuest("");
  }

  async function save() {
    // A name still in the box counts: leaving it there and pressing Save means "add them".
    const next = withNewGuest();
    if (!next) return;
    setFormError(null);
    setSaving(true);
    try {
      const res = await saveMeetingDetails(sessionId, { title: draftTitle.trim() || null, attendees: next });
      if (!res.ok) {
        setFormError(res.error);
        plainErrorRead(res);
        return;
      }
      stopEditing();
      toast.success("Meeting updated");
      router.refresh();
    } catch (error) {
      const words = friendlyError(error, "Couldn’t update the meeting — try again?");
      setFormError(words);
      plainErrorRead({ error: words });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        back={{ fallbackHref: "/meetings", label: "Meetings" }}
        title={title}
        actions={
          editing ? null : (
            <Button ref={editButton} type="button" variant="outline" size="sm" onClick={startEditing}>
              <Pencil className="size-3.5" aria-hidden />
              Edit
            </Button>
          )
        }
      >
        <div className="mt-2 space-y-2 text-sm text-muted-foreground">
          {children}
          {!editing && attendees.length > 0 ? (
            <p className="flex items-start gap-1.5">
              <Users className="mt-0.5 size-4 shrink-0" aria-hidden /> {attendees.map((a) => a.name).join(", ")}
            </p>
          ) : null}
        </div>
      </PageHeader>

      {editing ? (
        <form
          aria-label="Edit meeting"
          className="panel space-y-4 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void flight.run(save);
          }}
        >
          <Field label="Title">
            <Input
              autoFocus
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              maxLength={200}
              placeholder="Untitled meeting"
            />
          </Field>

          <Field label="Who was there" error={guestError}>
            {guests.length > 0 ? (
              <ul className="flex flex-wrap gap-1.5" aria-label="Guests">
                {guests.map((g) => (
                  <li
                    key={g.name}
                    className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-background py-0.5 pr-1 pl-2.5 text-sm text-ink"
                  >
                    {g.name}
                    <button
                      type="button"
                      className="tap-target rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-ink"
                      aria-label={`Remove ${g.name}`}
                      onClick={() => {
                        setGuests((prev) => prev.filter((x) => x !== g));
                        setGuestError(null);
                      }}
                    >
                      <X className="size-3" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="flex gap-2">
              <Input
                value={newGuest}
                onChange={(e) => {
                  setNewGuest(e.target.value);
                  setGuestError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addGuest();
                  }
                }}
                maxLength={120}
                placeholder="Add a name"
              />
              <Button type="button" variant="outline" onClick={addGuest} disabled={!newGuest.trim()}>
                <Plus className="size-3.5" aria-hidden />
                Add
              </Button>
            </div>
          </Field>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <FormError className="mr-auto">{formError}</FormError>
            <Button type="button" variant="ghost" size="sm" onClick={stopEditing} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
