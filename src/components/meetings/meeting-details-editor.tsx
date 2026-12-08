"use client";

/**
 * A past meeting's title and guest list, editable in place. Before this only chat could rename
 * a meeting or fix who was in it (`saveMeetingDetails` had no UI), so a mis-heard name stayed
 * on the page, and on the speaker labels the transcript derives from the guest list.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Pencil, Plus, Users, X } from "lucide-react";
import { saveMeetingDetails } from "@/actions/meetings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(title);
  const [guests, setGuests] = useState<MeetingAttendee[]>(attendees);
  const [newGuest, setNewGuest] = useState("");
  const [saving, setSaving] = useState(false);
  const flight = useSingleFlight();

  function startEditing() {
    setDraftTitle(title);
    setGuests(attendees);
    setNewGuest("");
    setEditing(true);
  }

  function addGuest() {
    const name = newGuest.trim();
    if (!name) return;
    if (guests.length >= MAX_GUESTS) {
      toast.error(`A meeting can list up to ${MAX_GUESTS} guests`);
      return;
    }
    if (guests.some((g) => g.name.toLowerCase() === name.toLowerCase())) {
      setNewGuest("");
      return;
    }
    setGuests((prev) => [...prev, { name }]);
    setNewGuest("");
  }

  async function save() {
    setSaving(true);
    const res = await saveMeetingDetails(sessionId, {
      title: draftTitle.trim() || null,
      // A name still in the box counts: leaving it there and pressing Save means "add them".
      attendees: newGuest.trim() && !guests.some((g) => g.name.toLowerCase() === newGuest.trim().toLowerCase())
        ? [...guests, { name: newGuest.trim() }]
        : guests,
    });
    setSaving(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    setEditing(false);
    toast.success("Meeting updated");
    router.refresh();
  }

  if (!editing) {
    return (
      <div className="space-y-2">
        <div className="flex items-start gap-2">
          <h1 className="min-w-0 flex-1 font-heading text-3xl text-ink">{title}</h1>
          <Button type="button" variant="ghost" size="sm" className="mt-1 h-8 shrink-0" onClick={startEditing}>
            <Pencil className="size-3.5" aria-hidden />
            Edit
          </Button>
        </div>
        {children}
        {attendees.length > 0 ? (
          <p className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
            <Users className="size-4" aria-hidden /> {attendees.map((a) => a.name).join(", ")}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <form
      className="space-y-3 rounded-2xl border border-border/70 bg-card p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void flight.run(save);
      }}
    >
      <div className="space-y-1.5">
        <label htmlFor="meeting-title" className="text-xs font-medium text-muted-foreground">
          Title
        </label>
        <Input
          id="meeting-title"
          value={draftTitle}
          onChange={(e) => setDraftTitle(e.target.value)}
          maxLength={200}
          placeholder="Untitled meeting"
        />
      </div>

      <div className="space-y-1.5">
        <span className="text-xs font-medium text-muted-foreground">Who was there</span>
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
                  onClick={() => setGuests((prev) => prev.filter((x) => x !== g))}
                >
                  <X className="size-3" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">No guests listed.</p>
        )}
        <div className="flex gap-2">
          <Input
            value={newGuest}
            onChange={(e) => setNewGuest(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addGuest();
              }
            }}
            maxLength={120}
            placeholder="Add a name"
            aria-label="Add a guest"
            className="h-8 text-sm"
          />
          <Button type="button" variant="outline" size="sm" className="h-8" onClick={addGuest} disabled={!newGuest.trim()}>
            <Plus className="size-3.5" aria-hidden />
            Add
          </Button>
        </div>
      </div>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}
