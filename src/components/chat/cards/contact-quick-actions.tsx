"use client";

import { Bell, Check, Handshake, Loader2, NotebookPen, Undo2 } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { deleteInteraction, logInteraction } from "@/actions/contacts";
import {
  completeFollowUpWithTouch,
  createReminder,
  deleteReminderAction,
  undoClearContactFollowUpAction,
} from "@/actions/reminders";
import { CHAT_CHIP, ChatChip } from "@/components/chat/cards/chat-card";
import { ReminderSnoozeMenu } from "@/components/reminders/reminder-snooze-menu";
import { Button } from "@/components/ui/button";
import { toLocalYmd } from "@/components/ui/date-picker";
import { Textarea } from "@/components/ui/textarea";
import { friendlyError } from "@/lib/errors";
import { TEXT_LIMITS } from "@/lib/input/text";
import { shortDayLabel } from "@/lib/reminder-due-bucket";
import { toast } from "@/lib/toast";

type Result = { key: number; text: string; kind: "touch" | "remind" | "note"; undo: () => Promise<void> };

/**
 * A contact card's quick actions: Log touch, Remind (a day from the reminders page's own
 * menu), and Note. Each saves at once and leaves a line on the card saying what happened,
 * with Undo, rather than asking first or toasting somewhere else.
 *
 * Returns the chips (for the card's action row) and the panel (result lines, note box) for
 * its body, so both halves share one state.
 */
export function useQuickActions({
  contactId,
  name,
  suggestedAction,
}: {
  contactId: string;
  name: string;
  suggestedAction?: string | null;
}): { chips: ReactNode; panel: ReactNode } {
  const [results, setResults] = useState<Result[]>([]);
  const [busy, setBusy] = useState<Result["kind"] | "undo" | null>(null);
  const [remindOpen, setRemindOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");

  async function run(kind: Result["kind"], fallback: string, act: () => Promise<Omit<Result, "key" | "kind">>) {
    if (busy) return false;
    setBusy(kind);
    try {
      const done = await act();
      setResults((prev) => [...prev, { ...done, kind, key: Date.now() }]);
      return true;
    } catch (err) {
      toast.error(friendlyError(err, fallback));
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function undo(result: Result) {
    if (busy) return;
    setBusy("undo");
    try {
      await result.undo();
      setResults((prev) => prev.filter((r) => r.key !== result.key));
    } catch (err) {
      toast.error(friendlyError(err, "Couldn’t undo that — try again?"));
    } finally {
      setBusy(null);
    }
  }

  const logTouch = () =>
    run("touch", "Couldn’t log that touch — try again?", async () => {
      // The app's own meaning of a touch: logged, Radar told, a due follow-up cleared.
      const res = await completeFollowUpWithTouch(contactId, { channel: "note" });
      const closed = res.remindersClosed;
      return {
        text: `Logged a touch today${closed ? ` · closed ${closed} ${closed === 1 ? "reminder" : "reminders"}` : ""}`,
        undo: async () => {
          await deleteInteraction(res.interactionId);
          await undoClearContactFollowUpAction(res.snapshot);
        },
      };
    });

  const remind = (ymd: string) =>
    run("remind", "Couldn’t set that reminder — try again?", async () => {
      const row = await createReminder({
        contactId,
        title: `Reach out to ${name}`,
        description: suggestedAction || undefined,
        // Noon UTC: the codebase's date-only convention (`dayToDue` in actions/reminders).
        dueDate: `${ymd}T12:00:00.000Z`,
      });
      return {
        text: `Reminder set for ${shortDayLabel(ymd)}`,
        undo: async () => {
          await deleteReminderAction(row.id);
        },
      };
    });

  async function saveNote(e: FormEvent) {
    e.preventDefault();
    const text = note.trim();
    if (!text) return;
    const ok = await run("note", "Couldn’t save that note — try again?", async () => {
      const row = await logInteraction({ contactId, rawNotes: text, interactionType: "note" });
      return {
        text: "Note added",
        undo: async () => {
          await deleteInteraction(row.id);
        },
      };
    });
    if (ok) {
      setNote("");
      setNoteOpen(false);
    }
  }

  const spin = <Loader2 className="size-3.5 animate-spin" aria-hidden />;
  const touched = results.some((r) => r.kind === "touch");

  const chips = (
    <>
      <ReminderSnoozeMenu
        today={toLocalYmd(new Date())}
        open={remindOpen}
        onOpenChange={setRemindOpen}
        onPick={(ymd) => void remind(ymd)}
        disabled={Boolean(busy)}
        heading="Remind me"
        icon={busy === "remind" ? Loader2 : Bell}
        triggerLabel="Remind"
        triggerClassName={CHAT_CHIP}
        align="start"
      />
      <ChatChip onClick={() => void logTouch()} disabled={Boolean(busy) || touched}>
        {busy === "touch" ? spin : <Handshake className="size-3.5" aria-hidden />}
        Log touch
      </ChatChip>
      <ChatChip onClick={() => setNoteOpen((v) => !v)} disabled={Boolean(busy)} aria-expanded={noteOpen}>
        <NotebookPen className="size-3.5" aria-hidden />
        Note
      </ChatChip>
    </>
  );

  const panel =
    noteOpen || results.length > 0 ? (
      <div className="space-y-2">
        {noteOpen && (
          <form onSubmit={saveNote} className="space-y-2">
            <Textarea
              autoFocus
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={TEXT_LIMITS.shortParagraph}
              aria-label={`Note about ${name}`}
              placeholder={`Something to remember about ${name}`}
              className="min-h-0 text-sm"
            />
            <div className="flex items-center gap-2">
              <Button type="submit" size="sm" disabled={!note.trim() || Boolean(busy)}>
                {busy === "note" ? spin : <Check className="size-3.5" aria-hidden />}
                Save note
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setNoteOpen(false)}>
                Cancel
              </Button>
            </div>
          </form>
        )}
        <ul aria-live="polite" className="space-y-1">
          {results.map((r) => (
            // One sentence that wraps as text, so Undo stays beside the words it undoes.
            <li key={r.key} className="flex items-start gap-1.5 text-xs leading-5 text-muted-foreground">
              <Check className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
              <span>
                {r.text} ·{" "}
                <button
                  type="button"
                  onClick={() => void undo(r)}
                  disabled={Boolean(busy)}
                  className="relative inline-flex tap-target items-center gap-1 align-bottom text-primary underline underline-offset-2 disabled:opacity-50"
                  aria-label={`Undo: ${r.text}`}
                >
                  {busy === "undo" ? <Loader2 className="size-3 animate-spin" aria-hidden /> : <Undo2 className="size-3" aria-hidden />}
                  Undo
                </button>
              </span>
            </li>
          ))}
        </ul>
      </div>
    ) : null;

  return { chips, panel };
}
