"use client";

import { Bell, CalendarDays, CalendarPlus, Check, Ellipsis, Handshake, Loader2, NotebookPen, Sunrise, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { deleteInteraction, logInteraction } from "@/actions/contacts";
import {
  completeFollowUpWithTouch,
  createReminder,
  deleteReminderAction,
  undoFollowUpTouchAction,
} from "@/actions/reminders";
import { CardAction, ChatButton, UndoLine, chatButton } from "@/components/chat/cards/chat-card";
import { MonthCalendar, toLocalYmd } from "@/components/ui/date-picker";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { friendlyError } from "@/lib/errors";
import { TEXT_LIMITS } from "@/lib/input/text";
import { shortDayLabel, snoozePresets } from "@/lib/reminder-due-bucket";
import { endReminderSaves, toast } from "@/lib/toast";

/** What the buttons under a person are doing. Anything but `idle` has taken their place. */
export type PersonMode = "idle" | "remind" | "more" | "note";

type Result = { key: number; text: string; kind: "touch" | "remind" | "note"; undo: () => Promise<void> };

/**
 * What you can do about a person without leaving chat. Two actions are in view (draft a
 * message, set a reminder), two more behind the dots (log that you talked, add a note). An open
 * draft sits above the buttons and turns the first into Send; the rest open one at a time, in
 * place of the buttons. Each saves at once and leaves a line saying what happened, with Undo,
 * rather than asking first.
 */
export function PersonActions({
  contactId,
  name,
  suggestedAction,
  mode,
  setMode,
  main,
  draft,
  draftOpen,
  closeDraft,
}: {
  contactId: string;
  name: string;
  suggestedAction?: string | null;
  mode: PersonMode;
  setMode: (mode: PersonMode) => void;
  /** The first button: Draft message, or Send email while the draft is open. */
  main: ReactNode;
  /** The draft, which the caller holds. */
  draft: ReactNode;
  draftOpen: boolean;
  closeDraft: () => void;
}) {
  const [results, setResults] = useState<Result[]>([]);
  const [busy, setBusy] = useState<Result["kind"] | "undo" | null>(null);
  const [note, setNote] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const view = `${mode}${draftOpen ? " draft" : ""}`;
  const lastView = useRef(view);

  // The button just pressed is gone, so focus moves to what replaced it. Only when focus was
  // here (or nowhere): a draft that lands late must not take it from the question being typed.
  useEffect(() => {
    if (lastView.current === view) return;
    lastView.current = view;
    const at = document.activeElement;
    if (at && at !== document.body) return;
    // `offsetParent` skips a closed draft, which stays mounted.
    [...(root.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])]
      .find((b) => b.offsetParent)
      ?.focus({ preventScroll: true });
  }, [view]);

  async function run(kind: Result["kind"], fallback: string, act: () => Promise<Omit<Result, "key" | "kind">>) {
    if (busy) return false;
    setBusy(kind);
    try {
      const done = await act();
      setResults((prev) => [...prev, { ...done, kind, key: Date.now() }]);
      setMode("idle");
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
    run("touch", "Couldn’t log that — try again?", async () => {
      // The app's own meaning of a touch: logged, Radar told, a due follow-up cleared.
      endReminderSaves("any");
      const res = await completeFollowUpWithTouch(contactId, { channel: "note" });
      const closed = res.remindersClosed;
      return {
        text: `Logged that you talked today${closed ? ` · closed ${closed} ${closed === 1 ? "reminder" : "reminders"}` : ""}`,
        undo: async () => {
          endReminderSaves("any");
          const { restored } = await undoFollowUpTouchAction(res.snapshot);
          if (!restored) toast.message("That was already undone", { keep: false });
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
        text: "Note saved",
        undo: async () => {
          await deleteInteraction(row.id);
        },
      };
    });
    if (ok) setNote("");
  }

  const spin = <Loader2 className="animate-spin" aria-hidden />;
  const close = (
    <CardAction label="Close" onClick={() => setMode("idle")}>
      <X aria-hidden />
    </CardAction>
  );
  const rowClass = "flex flex-wrap items-center gap-2 pointer-coarse:gap-1.5";

  return (
    <div
      ref={root}
      className="@container space-y-3"
      onKeyDown={(e) => {
        // Escape backs out of the action, and must not also close the ask bar around it.
        if (e.key !== "Escape" || (mode === "idle" && !draftOpen)) return;
        e.stopPropagation();
        if (mode === "idle") closeDraft();
        else setMode("idle");
      }}
    >
      {/* Kept mounted once opened, so closing a draft or looking at someone else loses nothing. */}
      <div hidden={!draftOpen}>{draft}</div>

      <ul aria-live="polite" className="space-y-1 empty:hidden">
        {results.map((r) => (
          <UndoLine key={r.key} text={r.text} onUndo={() => void undo(r)} busy={Boolean(busy)} undoing={busy === "undo"} />
        ))}
      </ul>

      <div>
        {mode === "idle" && (
          <div className={rowClass}>
            {main}
            <ChatButton onClick={() => setMode("remind")} disabled={Boolean(busy)}>
              <Bell aria-hidden /> Remind me
            </ChatButton>
            <CardAction label={`More for ${name}`} onClick={() => setMode("more")} disabled={Boolean(busy)}>
              <Ellipsis aria-hidden />
            </CardAction>
          </div>
        )}

        {mode === "more" && (
          <div className={rowClass}>
            <ChatButton onClick={() => void logTouch()} disabled={Boolean(busy) || results.some((r) => r.kind === "touch")}>
              {busy === "touch" ? spin : <Handshake aria-hidden />} We talked
            </ChatButton>
            <ChatButton onClick={() => setMode("note")} disabled={Boolean(busy)}>
              <NotebookPen aria-hidden /> Add a note
            </ChatButton>
            {close}
          </div>
        )}

        {mode === "remind" && <RemindChoices busy={busy === "remind"} onPick={(ymd) => void remind(ymd)} close={close} />}

        {mode === "note" && (
          <form onSubmit={saveNote} className="space-y-2.5">
            <Textarea
              autoFocus
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={TEXT_LIMITS.shortParagraph}
              aria-label={`Note about ${name}`}
              placeholder="What should you remember?"
              className="min-h-0 rounded-xl px-3 py-2.5 text-base md:text-[0.9375rem]"
            />
            <div className={rowClass}>
              <ChatButton type="submit" kind="primary" disabled={!note.trim() || Boolean(busy)}>
                {busy === "note" ? spin : <Check aria-hidden />} Save note
              </ChatButton>
              <ChatButton kind="bare" onClick={() => setMode("idle")}>
                <X aria-hidden /> Cancel
              </ChatButton>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function RemindChoices({ busy, onPick, close }: { busy: boolean; onPick: (ymd: string) => void; close: ReactNode }) {
  const presets = snoozePresets(toLocalYmd(new Date()));
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => new Date(`${presets.tomorrow}T12:00:00`));
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ChatButton onClick={() => onPick(presets.tomorrow)} disabled={busy}>
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Sunrise aria-hidden />} Tomorrow
      </ChatButton>
      <ChatButton onClick={() => onPick(presets.nextWeek)} disabled={busy}>
        <CalendarDays aria-hidden /> Next week
      </ChatButton>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger type="button" disabled={busy} aria-label="Pick a date" title="Pick a date" className={chatButton("line", true)}>
          <CalendarPlus aria-hidden />
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto panel p-2 shadow-lg ring-0">
          <MonthCalendar
            month={month}
            onMonthChange={setMonth}
            minDate={new Date(`${presets.tomorrow}T00:00:00`)}
            onSelect={(day) => {
              setOpen(false);
              onPick(toLocalYmd(day));
            }}
          />
        </PopoverContent>
      </Popover>
      {close}
    </div>
  );
}
