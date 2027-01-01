"use client";

import { Check, ClipboardList, Clock, Loader2, NotebookPen, Undo2, Users, Video, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";

import { getMeetingPrep, type MeetingPrep } from "@/actions/calendar-prep";

import {
  getChatCompanyCard,
  getChatMeetingCards,
  getChatReminderCards,
  logChatMeetingNotes,
  undoChatMeetingNotes,
  type ChatCardFace,
  type ChatCompanyCard,
  type ChatMeetingCard,
  type ChatReminderCard,
} from "@/actions/chat-cards";
import { markReminderDone, rescheduleReminderAction, reopenReminderAction, unsnoozeReminderAction } from "@/actions/reminders";
import { ChatButton, ChatPanel, ChatRow, UndoLine, chatButton } from "@/components/chat/cards/chat-card";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { PrepBrief } from "@/components/calendar/meeting-prep-card";
import { CompanyMark } from "@/components/recruiters/company-chip";
import { ReminderSnoozeMenu } from "@/components/reminders/reminder-snooze-menu";
import { toLocalYmd } from "@/components/ui/date-picker";
import { Textarea } from "@/components/ui/textarea";
import type { AnswerSegment, ChatBlocks } from "@/lib/chat-directives";
import { companyBrandText } from "@/lib/company-brand";
import { companyMarkSpec } from "@/lib/company-mark";
import { formatDay, formatMonth, formatTime } from "@/lib/dates";
import { UserFacingError, friendlyError } from "@/lib/errors";
import { TEXT_LIMITS } from "@/lib/input/text";
import { plainErrorRead } from "@/lib/plain-error";
import { daysBetweenYmd, dueDayOf, dueLabelFor } from "@/lib/reminder-due-bucket";
import { endReminderSaves, runEdit, toast } from "@/lib/toast";
import { useNewSave } from "@/lib/use-new-save";
import { cn } from "@/lib/utils";

/**
 * Meeting, reminder and company panels: the `::meeting`, `::reminder` and `::company` blocks of
 * an answer (`@/lib/chat-directives`). Each reads its row when drawn (`@/actions/chat-cards`),
 * so a reloaded thread shows how things stand now. While the read is out, a quiet placeholder
 * holds the card's place; a row that is gone draws nothing.
 */
export type ThingSegment = Extract<AnswerSegment, { kind: "meeting" | "reminder" | "company" }>;

export function ChatThingBlock({
  segment,
  blocks,
}: {
  segment: ThingSegment;
  blocks?: ChatBlocks | null;
}) {
  if (segment.kind === "meeting") return <MeetingCards ids={segment.ids} />;
  if (segment.kind === "reminder") return <ReminderCards ids={segment.ids} />;
  // While streaming the key is the roster's (`r1`); a stored answer has the name itself.
  const list = blocks?.lists[segment.key];
  return <CompanyCardBlock name={list?.kind === "company" ? list.label : segment.key} />;
}

/** The read behind a card, keyed on what it asks for; `undefined` while it is out. */
function useCardRead<T>(key: string, read: () => Promise<T>): [T | null | undefined, (next: T) => void] {
  const [state, setState] = useState<{ key: string; value: T | null } | null>(null);
  useEffect(() => {
    let live = true;
    read().then(
      (value) => live && setState({ key, value }),
      // A card that cannot load is left out; the answer's words still stand.
      () => live && setState({ key, value: null })
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands in for `read`.
  }, [key]);
  return [state?.key === key ? state.value : undefined, (value) => setState({ key, value })];
}

function Placeholder({ count }: { count: number }) {
  return (
    <ChatPanel aria-hidden>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="h-19 animate-pulse bg-muted/40 motion-reduce:animate-none" />
      ))}
    </ChatPanel>
  );
}

/** A first name, past a title: "Dr. Kai Ito" is Kai. */
const firstName = (name: string) => name.split(/\s+/).find((w) => w && !w.endsWith(".")) ?? name;

/** The quiet line under a title, led by whoever it is about. */
function FacesLine({ people, children }: { people: ChatCardFace[]; children: ReactNode }) {
  return (
    <div className="mt-1 flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
      {people.length > 0 && (
        <span className="flex shrink-0 items-center" aria-hidden>
          {people.map((p, i) => (
            <ContactAvatar
              key={p.id}
              contactId={p.id}
              fullName={p.name}
              profileImageUrl={p.photoUrl}
              size="sm"
              className={cn("size-5.5 ring-2 ring-card dark:ring-muted", i > 0 && "-ml-1.5")}
            />
          ))}
        </span>
      )}
      <span className="min-w-0">{children}</span>
    </div>
  );
}

// ---------------------------------------------------------------- meetings

const localTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The meeting's day in the viewer's zone. An all-day one is a date, not an instant. */
function dayOf(m: ChatMeetingCard): string {
  return (m.allDay ? dueDayOf(m.startAt, localTz()) : null) ?? toLocalYmd(new Date(m.startAt));
}

/** Weekday over day number. The time and, for a far day, the month are in the row's words. */
function DateTile({ ymd }: { ymd: string }) {
  const day = new Date(`${ymd}T12:00:00`);
  const words = formatDay(day);
  return (
    <time
      dateTime={ymd}
      aria-label={words}
      className="flex size-11.5 shrink-0 flex-col items-center justify-center rounded-xl bg-kind-meeting/12 text-kind-meeting-ink"
    >
      <span className="text-xs leading-none font-medium">{words.split(",")[0]}</span>
      <span className="mt-1 text-lg leading-none font-semibold tabular-nums">{day.getDate()}</span>
    </time>
  );
}

/** "in 25 min", "in 3 hours", "now"; nothing further out than a day, or once it is over. */
function soonText(m: ChatMeetingCard, now: number): string | null {
  const start = Date.parse(m.startAt);
  const end = m.endAt ? Date.parse(m.endAt) : start + 30 * 60_000;
  if (now >= end || m.allDay) return null;
  if (now >= start) return "now";
  const mins = Math.round((start - now) / 60_000);
  if (mins < 60) return `in ${Math.max(1, mins)} min`;
  const hours = Math.round(mins / 60);
  return hours <= 24 ? `in ${hours} hour${hours === 1 ? "" : "s"}` : null;
}

/** "6:30 PM", "Mon, Jan 4, 6:30 PM" when the tile's day alone could be this week or next month. */
function whenText(m: ChatMeetingCard): string {
  const ymd = dayOf(m);
  const time = m.allDay ? "All day" : formatTime(m.startAt);
  const near = Math.abs(daysBetweenYmd(toLocalYmd(new Date()), ymd)) < 7;
  return near ? time : `${formatDay(`${ymd}T12:00:00`)}, ${time}`;
}

/** "Sofia and Rachel", "Sofia, Rachel and 3 more", "4 guests". */
function guestsText(m: ChatMeetingCard): string {
  const names = m.attendees.slice(0, 2).map((p) => firstName(p.name));
  const rest = m.attendees.length - names.length + m.others;
  if (!names.length) return rest ? `${rest} guest${rest === 1 ? "" : "s"}` : "";
  return rest ? `${names.join(", ")} and ${rest} more` : names.join(" and ");
}

function MeetingCards({ ids }: { ids: string[] }) {
  // Stamped when the read lands: "in 2 hours" is as of then, which is when the panel appears.
  const [read] = useCardRead(ids.join(","), async () => ({ cards: await getChatMeetingCards(ids), now: Date.now() }));
  if (read === undefined) return <Placeholder count={ids.length} />;
  if (!read?.cards.length) return null;
  return (
    <ChatPanel>
      {read.cards.map((m) => (
        <MeetingRow key={m.id} meeting={m} now={read.now} />
      ))}
    </ChatPanel>
  );
}

type PrepState = { kind: "closed" } | { kind: "loading" } | { kind: "open"; prep: MeetingPrep } | { kind: "error"; message: string };

/**
 * One meeting. Coming up: what was said last time, Join (the row's one filled button) and Prep,
 * the prep card's brief (`getMeetingPrep`: stored facts, no model call). Over: Add notes, one
 * note for every guest who is a contact, saved at once with Undo.
 */
function MeetingRow({ meeting: m, now }: { meeting: ChatMeetingCard; now: number }) {
  const [prep, setPrep] = useState<PrepState>({ kind: "closed" });
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"note" | "undo" | null>(null);
  /** The notes of each save, one for every guest. More than one when newer words were in the box as the first were saved. */
  const [logged, setLogged] = useState<string[][]>([]);
  const written = { meetingId: m.id, text: note.trim() };
  const newNotes = useNewSave(written);

  const soon = soonText(m, now);
  const guests = guestsText(m);
  const over = Date.parse(m.endAt ?? m.startAt) < now;
  const spin = <Loader2 className="animate-spin" aria-hidden />;

  async function togglePrep() {
    if (prep.kind === "open" || prep.kind === "error") return setPrep({ kind: "closed" });
    setPrep({ kind: "loading" });
    const res = await getMeetingPrep(m.id);
    if (!res.ok) {
      setPrep({ kind: "error", message: res.error });
      plainErrorRead(res);
    } else if (!res.prep) setPrep({ kind: "error", message: "That meeting is no longer on your calendar" });
    else setPrep({ kind: "open", prep: res.prep });
  }

  async function saveNote(e: FormEvent) {
    e.preventDefault();
    if (!written.text || busy) return;
    setBusy("note");
    const failure = "Couldn’t save those notes — try again?";
    const { card, saveKey, saved } = newNotes.start(written);
    await runEdit({
      key: card,
      failure,
      save: async () => {
        const { interactionIds } = await logChatMeetingNotes(written.meetingId, written.text, saveKey);
        // No guest is a contact any more. That is the server's answer, which it would only give again.
        if (!interactionIds.length) throw new UserFacingError(failure);
        // Pressed while Try again ran, both came back with the same notes.
        setLogged((prev) => [...prev.filter((ids) => !ids.includes(interactionIds[0])), interactionIds]);
        if (!saved()) return;
        setNote("");
        setNoteOpen(false);
      },
    });
    setBusy(null);
  }

  async function undo() {
    if (!logged.length || busy) return;
    setBusy("undo");
    const failures: unknown[] = [];
    // A save at a time: the server takes back no more than one's worth. One that is gone can't be
    // taken back again, which is no reason to keep the others.
    for (const ids of logged) {
      try {
        await undoChatMeetingNotes(ids);
        setLogged((prev) => prev.filter((kept) => kept !== ids));
      } catch (err) {
        failures.push(err);
      }
    }
    if (failures.length) toast.error(friendlyError(failures[0], "Couldn’t undo that — try again?"));
    setBusy(null);
  }

  const who = m.attendees.length === 1 ? m.attendees[0].name : "your guests";
  const guestsLogged = logged.at(-1)?.length ?? 0;
  // Once they are logged, only to get back to something written since.
  const canLog = over && m.attendees.length > 0 && (!guestsLogged || Boolean(written.text));

  return (
    <ChatRow
      mark={<DateTile ymd={dayOf(m)} />}
      title={m.title}
      actions={
        !over ? (
          <>
            <ChatButton onClick={() => void togglePrep()} disabled={prep.kind === "loading"} aria-expanded={prep.kind === "open"}>
              {prep.kind === "loading" ? spin : <ClipboardList aria-hidden />}
              {prep.kind === "open" ? "Hide prep" : "Prep"}
            </ChatButton>
            {m.joinUrl && (
              <a href={m.joinUrl} target="_blank" rel="noopener noreferrer" className={chatButton("primary")}>
                <Video aria-hidden /> Join
              </a>
            )}
          </>
        ) : canLog ? (
          <ChatButton onClick={() => setNoteOpen((v) => !v)} disabled={Boolean(busy)} aria-expanded={noteOpen}>
            <NotebookPen aria-hidden /> Add notes
          </ChatButton>
        ) : undefined
      }
      below={
        <>
          {prep.kind === "open" && (
            <PrepBrief prep={prep.prep} eventId={m.id} className="mt-3 pt-3 text-sm" />
          )}
          {prep.kind === "error" && <p className="mt-3 text-sm text-destructive">{prep.message}</p>}
          {/* Open after they were logged too, while it holds something written since. */}
          {noteOpen && over && (
            <form onSubmit={saveNote} className="mt-3 space-y-2">
              <Textarea
                autoFocus
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={TEXT_LIMITS.shortParagraph}
                aria-label={`Notes from ${m.title}`}
                placeholder={`What came up with ${who}?`}
                className="min-h-0 text-base"
              />
              <div className="flex items-center gap-2">
                <ChatButton type="submit" kind="primary" disabled={!note.trim() || Boolean(busy)}>
                  {busy === "note" ? spin : <Check aria-hidden />} Save notes
                </ChatButton>
                <ChatButton kind="bare" onClick={() => setNoteOpen(false)}>
                  <X aria-hidden /> Cancel
                </ChatButton>
              </div>
            </form>
          )}
          {guestsLogged > 0 && (
            <ul aria-live="polite" className="mt-3">
              <UndoLine
                text={guestsLogged === 1 ? `Notes added for ${m.attendees[0]?.name ?? "1 person"}` : `Notes added for ${guestsLogged} people`}
                onUndo={() => void undo()}
                busy={Boolean(busy)}
                undoing={busy === "undo"}
              />
            </ul>
          )}
        </>
      }
    >
      {over ? (
        <FacesLine people={m.attendees}>
          {[guests, !m.noted && !guestsLogged && "no notes yet"].filter(Boolean).join(", ") || whenText(m)}
        </FacesLine>
      ) : (
        <FacesLine people={m.attendees}>
          {whenText(m)}
          {soon && (
            <>
              , <span className="font-medium text-kind-meeting-ink">{soon}</span>
            </>
          )}
          {m.attendees.length === 1 && !m.others ? <span className="sr-only">, with {m.attendees[0].name}</span> : guests && `, with ${guests}`}
        </FacesLine>
      )}
      {m.lastTime && (
        <p className="mt-1 line-clamp-2 text-[0.9375rem] leading-snug text-muted-foreground">
          Last time{m.attendees.length > 1 && ` with ${firstName(m.lastTime.name)}`}: {m.lastTime.text}
        </p>
      )}
    </ChatRow>
  );
}

// ---------------------------------------------------------------- reminders

function ReminderCards({ ids }: { ids: string[] }) {
  const [cards, setCards] = useCardRead(ids.join(","), () => getChatReminderCards(ids));
  if (cards === undefined) return <Placeholder count={ids.length} />;
  if (!cards?.length) return null;
  const replace = (next: ChatReminderCard) => setCards(cards.map((c) => (c.id === next.id ? next : c)));
  return (
    <ChatPanel>
      {cards.map((r) => (
        <ReminderRow key={r.id} reminder={r} onChange={replace} />
      ))}
    </ChatPanel>
  );
}

type ReminderResult = { text: string; undo: () => Promise<unknown>; before: ChatReminderCard };

/** One reminder. The circle marks it done, Snooze moves it; either way the row keeps its Undo. */
function ReminderRow({
  reminder: r,
  onChange,
}: {
  reminder: ChatReminderCard;
  onChange: (next: ChatReminderCard) => void;
}) {
  const [busy, setBusy] = useState<"done" | "snooze" | "undo" | null>(null);
  const [result, setResult] = useState<ReminderResult | null>(null);
  const [snoozeOpen, setSnoozeOpen] = useState(false);

  const today = toLocalYmd(new Date());
  const dueDay = dueDayOf(r.dueDate, localTz());
  const due = dueLabelFor(dueDay, today);
  const done = r.status === "done";
  const overdue = !done && due?.bucket === "overdue";
  const late = overdue && dueDay ? daysBetweenYmd(dueDay, today) : 0;

  async function run(kind: "done" | "snooze", act: () => Promise<ReminderResult | null>) {
    setBusy(kind);
    endReminderSaves([r.id]);
    try {
      const next = await act();
      if (next) setResult(next);
    } catch (err) {
      toast.error(friendlyError(err, "Couldn’t update the reminder"));
    } finally {
      setBusy(null);
    }
  }

  const finish = () =>
    run("done", async () => {
      const snapshot = await markReminderDone(r.id);
      if (!snapshot) return null;
      onChange({ ...r, status: "done" });
      return { text: "Marked done", undo: () => reopenReminderAction(snapshot), before: r };
    });

  const snooze = (ymd: string, phrase: string) =>
    run("snooze", async () => {
      const snapshot = await rescheduleReminderAction(r.id, ymd);
      if (!snapshot) return null;
      onChange({ ...r, dueDate: `${ymd}T12:00:00.000Z` });
      return { text: `Moved to ${phrase}`, undo: () => unsnoozeReminderAction(snapshot), before: r };
    });

  async function undo() {
    if (!result) return;
    setBusy("undo");
    endReminderSaves([r.id]);
    try {
      await result.undo();
      onChange(result.before);
      setResult(null);
    } catch (err) {
      toast.error(friendlyError(err, "Couldn’t undo that"));
    } finally {
      setBusy(null);
    }
  }

  const when = done ? "Done" : (result?.text ?? (late ? `${late} day${late === 1 ? "" : "s"} late` : (due?.text ?? "No date")));
  // The face is only a picture: say whose it is unless the reminder already does.
  const who = r.contact && !r.title.includes(firstName(r.contact.name)) ? r.contact.name : null;

  return (
    <ChatRow
      inline
      mark={
        done ? (
          <span className="flex size-8.5 items-center justify-center pointer-coarse:size-11" aria-hidden>
            <span className="flex size-5.5 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <Check className="size-3.5" />
            </span>
          </span>
        ) : (
          <ChatButton
            kind="bare"
            icon
            onClick={() => void finish()}
            disabled={Boolean(busy)}
            aria-label={`Mark done: ${r.title}`}
            title="Mark done"
            className="group/tick hover:bg-transparent dark:hover:bg-transparent"
          >
            {busy === "done" ? (
              <Loader2 className="animate-spin" aria-hidden />
            ) : (
              <span
                aria-hidden
                className="flex size-5.5 items-center justify-center rounded-full border-[1.5px] border-muted-foreground transition-colors group-hover/tick:border-primary group-hover/tick:text-primary"
              >
                <Check className="size-3.5! opacity-0 transition-opacity group-hover/tick:opacity-100" />
              </span>
            )}
          </ChatButton>
        )
      }
      title={<span className={cn(done && "text-muted-foreground line-through")}>{r.title}</span>}
      actions={
        result ? (
          <ChatButton kind="bare" autoFocus onClick={() => void undo()} disabled={Boolean(busy)} aria-label={`Undo: ${result.text}, ${r.title}`}>
            {busy === "undo" ? <Loader2 className="animate-spin" aria-hidden /> : <Undo2 aria-hidden />} Undo
          </ChatButton>
        ) : done ? undefined : (
          <ReminderSnoozeMenu
            today={today}
            open={snoozeOpen}
            onOpenChange={setSnoozeOpen}
            onPick={(ymd, phrase) => {
              setSnoozeOpen(false);
              void snooze(ymd, phrase);
            }}
            disabled={Boolean(busy)}
            icon={busy === "snooze" ? Loader2 : Clock}
            // Where the panel is narrow only the clock shows; the word is still its name.
            triggerLabel={<span className="sr-only @md:not-sr-only">Snooze</span>}
            triggerClassName={cn(chatButton(), "text-foreground @max-md:border-transparent @max-md:bg-transparent")}
          />
        )
      }
      // The buttons sit a little into the row's padding so their icons line up with its edge.
      className="pl-3"
    >
      <FacesLine people={r.contact ? [r.contact] : []}>
        <span aria-live="polite" className={cn(late > 0 && !result && "font-medium text-warning")}>
          {[who, when].filter(Boolean).join(" · ")}
        </span>
      </FacesLine>
    </ChatRow>
  );
}

// ---------------------------------------------------------------- company

function CompanyCardBlock({ name }: { name: string }) {
  const [card] = useCardRead(name, () => getChatCompanyCard(name));
  if (card === undefined) return <Placeholder count={1} />;
  if (!card) return null;
  return <CompanyPanel card={card} />;
}

/** "Spoke in November"; the year too when it is not this one. */
function spokeText(iso: string): string {
  return `Spoke in ${formatMonth(iso)}`;
}

function CompanyPanel({ card }: { card: ChatCompanyCard }) {
  const brand = companyMarkSpec(card.name).color;
  const text = companyBrandText(card.name);
  return (
    <ChatPanel>
      <ChatRow
        inline
        // A faint wash of the brand: decoration only, every label reads without it.
        style={brand ? { backgroundColor: `color-mix(in srgb, ${brand} 7%, transparent)` } : undefined}
        mark={<CompanyMark name={card.name} size="lg" />}
        title={
          <span className={cn("text-[1.0625rem]", text?.className)} style={text?.style}>
            {card.name}
          </span>
        }
        actions={
          card.total > card.people.length && (
            <Link href={`/contacts?company=${encodeURIComponent(card.name)}`} className={chatButton()}>
              <Users aria-hidden /> See all
            </Link>
          )
        }
      >
        <p className="text-sm text-muted-foreground">
          You know {card.total.toLocaleString("en-US")} {card.total === 1 ? "person" : "people"} here
        </p>
      </ChatRow>
      {card.people.map((p) => (
        <Link
          key={p.id}
          href={`/contacts/${p.id}`}
          className="group/person flex min-h-13.5 items-center gap-3 px-4 py-2.5 transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none focus-visible:ring-inset dark:hover:bg-foreground/5"
        >
          <span aria-hidden className="shrink-0">
            <ContactAvatar contactId={p.id} fullName={p.name} profileImageUrl={p.photoUrl} size="sm" className="size-8.5" />
          </span>
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 text-sm text-muted-foreground">
            <span className="text-[0.9375rem] font-medium text-ink underline-offset-4 group-hover/person:underline">{p.name}</span>
            {p.title && <span className="min-w-0">{p.title}</span>}
            {p.lastSpokeAt && <span className="w-full @md:ml-auto @md:w-auto">{spokeText(p.lastSpokeAt)}</span>}
          </span>
        </Link>
      ))}
    </ChatPanel>
  );
}
