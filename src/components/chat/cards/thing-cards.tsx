"use client";

import { Bell, CalendarDays, Check, Clock, Loader2, Users, Video } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import {
  getChatCompanyCard,
  getChatMeetingCards,
  getChatReminderCards,
  type ChatCardFace,
  type ChatCompanyCard,
  type ChatMeetingCard,
  type ChatReminderCard,
} from "@/actions/chat-cards";
import { markReminderDone, rescheduleReminderAction, reopenReminderAction, unsnoozeReminderAction } from "@/actions/reminders";
import { CHAT_CHIP, ChatCard, ChatChip, KindMark, UndoLine, type CardDensity } from "@/components/chat/cards/chat-card";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { CompanyMark } from "@/components/recruiters/company-chip";
import { ReminderSnoozeMenu } from "@/components/reminders/reminder-snooze-menu";
import { buttonVariants } from "@/components/ui/button";
import { toLocalYmd } from "@/components/ui/date-picker";
import type { AnswerSegment, ChatBlocks } from "@/lib/chat-directives";
import { companyBrandText } from "@/lib/company-brand";
import { companyMarkSpec } from "@/lib/company-mark";
import { friendlyError } from "@/lib/errors";
import { dueDayOf, dueLabelFor } from "@/lib/reminder-due-bucket";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

/**
 * Meeting, reminder and company cards: the `::meeting`, `::reminder` and `::company` blocks of
 * an answer (`@/lib/chat-directives`). Each reads its row when drawn (`@/actions/chat-cards`),
 * so a reloaded thread shows how things stand now. While the read is out, a quiet placeholder
 * holds the card's place; a row that is gone draws nothing.
 */
export type ThingSegment = Extract<AnswerSegment, { kind: "meeting" | "reminder" | "company" }>;

export function ChatThingBlock({
  segment,
  blocks,
  density = "full",
}: {
  segment: ThingSegment;
  blocks?: ChatBlocks | null;
  density?: CardDensity;
}) {
  if (segment.kind === "meeting") return <MeetingCards ids={segment.ids} density={density} />;
  if (segment.kind === "reminder") return <ReminderCards ids={segment.ids} density={density} />;
  // While streaming the key is the roster's (`r1`); a stored answer has the name itself.
  const list = blocks?.lists[segment.key];
  return <CompanyCardBlock name={list?.kind === "company" ? list.label : segment.key} density={density} />;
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

function Placeholder({ count, density }: { count: number; density: CardDensity }) {
  return (
    <div className="space-y-2" aria-hidden>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className={cn("animate-pulse rounded-xl border border-border/70 bg-muted/30", density === "compact" ? "h-14" : "h-[60px]")} />
      ))}
    </div>
  );
}

function Faces({ people, more = 0 }: { people: ChatCardFace[]; more?: number }) {
  if (!people.length && !more) return null;
  // A first name, past a title: "Dr. Kai Ito" is Kai.
  const names = people.slice(0, 2).map((p) => p.name.split(/\s+/).find((w) => w && !w.endsWith(".")) ?? p.name);
  const rest = people.length - names.length + more;
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      {people.length > 0 && (
        <span className="flex shrink-0 items-center pl-1.5">
          {people.map((p) => (
            <ContactAvatar
              key={p.id}
              contactId={p.id}
              fullName={p.name}
              profileImageUrl={p.photoUrl}
              size="sm"
              className="-ml-1.5 size-6 ring-2 ring-background"
            />
          ))}
        </span>
      )}
      <span className="truncate">
        {names.length ? `with ${names.join(", ")}` : `${rest} guest${rest === 1 ? "" : "s"}`}
        {names.length > 0 && rest > 0 && ` +${rest} other${rest === 1 ? "" : "s"}`}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------- meetings

const timeFmt = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" });

function whenLine(m: ChatMeetingCard): string {
  const start = new Date(m.startAt);
  const dayText = toLocalYmd(start) === toLocalYmd(new Date()) ? "Today" : dayFmt.format(start);
  if (m.allDay) return `${dayText} · all day`;
  const end = m.endAt ? new Date(m.endAt) : null;
  return `${dayText} · ${timeFmt.format(start)}${end ? `–${timeFmt.format(end)}` : ""}`;
}

/** "in 25 min", "in 3 h", "Now"; nothing further out than a day, or once it is over. */
function soonPill(m: ChatMeetingCard, now: number): string | null {
  const start = Date.parse(m.startAt);
  const end = m.endAt ? Date.parse(m.endAt) : start + 30 * 60_000;
  if (now >= end || m.allDay) return null;
  if (now >= start) return "Now";
  const mins = Math.round((start - now) / 60_000);
  if (mins < 60) return `in ${Math.max(1, mins)} min`;
  const hours = Math.round(mins / 60);
  return hours <= 24 ? `in ${hours} h` : null;
}

function MeetingCards({ ids, density }: { ids: string[]; density: CardDensity }) {
  // Stamped when the read lands: "in 2 h" is as of then, which is when the card appears.
  const [read] = useCardRead(ids.join(","), async () => ({ cards: await getChatMeetingCards(ids), now: Date.now() }));
  if (read === undefined) return <Placeholder count={ids.length} density={density} />;
  if (!read?.cards.length) return null;
  const { cards, now } = read;
  return (
    <div className="space-y-2">
      {cards.map((m) => {
        const pill = soonPill(m, now);
        const over = Date.parse(m.endAt ?? m.startAt) < now;
        return (
          <ChatCard
            key={m.id}
            density={density}
            mark={<KindMark icon={CalendarDays} tone="meeting" density={density} />}
            title={m.title}
            subtitle={whenLine(m)}
            trailing={
              pill && (
                <span className="shrink-0 rounded-full bg-kind-meeting/12 px-2 py-0.5 text-[0.6875rem] font-medium text-kind-meeting-ink">
                  {pill}
                </span>
              )
            }
            actions={
              m.joinUrl && !over ? (
                <a
                  href={m.joinUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={cn(buttonVariants({ size: "sm" }), "relative h-7 tap-target gap-1.5 px-2.5 text-xs")}
                >
                  <Video className="size-3.5" aria-hidden />
                  Join
                </a>
              ) : undefined
            }
          >
            <Faces people={m.attendees} more={m.others} />
          </ChatCard>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- reminders

function ReminderCards({ ids, density }: { ids: string[]; density: CardDensity }) {
  const [cards, setCards] = useCardRead(ids.join(","), () => getChatReminderCards(ids));
  if (cards === undefined) return <Placeholder count={ids.length} density={density} />;
  if (!cards?.length) return null;
  const replace = (next: ChatReminderCard) => setCards(cards.map((c) => (c.id === next.id ? next : c)));
  return (
    <div className="space-y-2">
      {cards.map((r) => (
        <ReminderCard key={r.id} reminder={r} density={density} onChange={replace} />
      ))}
    </div>
  );
}

type ReminderResult = { text: string; undo: () => Promise<unknown>; before: ChatReminderCard };

function ReminderCard({
  reminder: r,
  density,
  onChange,
}: {
  reminder: ChatReminderCard;
  density: CardDensity;
  onChange: (next: ChatReminderCard) => void;
}) {
  const [busy, setBusy] = useState<"done" | "snooze" | "undo" | null>(null);
  const [result, setResult] = useState<ReminderResult | null>(null);
  const [snoozeOpen, setSnoozeOpen] = useState(false);

  const today = toLocalYmd(new Date());
  const due = dueLabelFor(dueDayOf(r.dueDate, Intl.DateTimeFormat().resolvedOptions().timeZone), today);
  const done = r.status === "done";
  const overdue = !done && due?.bucket === "overdue";

  async function run(kind: "done" | "snooze", act: () => Promise<ReminderResult | null>) {
    setBusy(kind);
    try {
      const next = await act();
      if (next) setResult(next);
    } catch (err) {
      toast.error(friendlyError(err, "Couldn't update the reminder"));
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
    try {
      await result.undo();
      onChange(result.before);
      setResult(null);
    } catch (err) {
      toast.error(friendlyError(err, "Couldn't undo that"));
    } finally {
      setBusy(null);
    }
  }

  const subtitle = [done ? "Done" : (due?.text ?? "No date"), r.contact?.name].filter(Boolean).join(" · ");

  return (
    <ChatCard
      density={density}
      mark={<KindMark icon={done ? Check : overdue ? Clock : Bell} tone={done ? "neutral" : overdue ? "overdue" : "reminder"} density={density} />}
      title={<span className={cn(done && "text-muted-foreground line-through")}>{r.title}</span>}
      subtitle={<span className={cn(overdue && "font-medium text-warning")}>{subtitle}</span>}
      actions={
        done || result ? undefined : (
          <>
            <ChatChip onClick={() => void finish()} disabled={Boolean(busy)}>
              {busy === "done" ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Check className="size-3.5" aria-hidden />}
              Done
            </ChatChip>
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
              triggerLabel="Snooze"
              triggerClassName={CHAT_CHIP}
              align="start"
            />
          </>
        )
      }
    >
      {result && (
        <ul aria-live="polite">
          <UndoLine text={result.text} onUndo={() => void undo()} busy={Boolean(busy)} undoing={busy === "undo"} />
        </ul>
      )}
    </ChatCard>
  );
}

// ---------------------------------------------------------------- company

function CompanyCardBlock({ name, density }: { name: string; density: CardDensity }) {
  const [card] = useCardRead(name, () => getChatCompanyCard(name));
  if (card === undefined) return <Placeholder count={1} density={density} />;
  if (!card) return null;
  return <CompanyCard card={card} density={density} />;
}

function CompanyCard({ card, density }: { card: ChatCompanyCard; density: CardDensity }) {
  const brand = companyMarkSpec(card.name).color;
  const text = companyBrandText(card.name);
  const total = card.total.toLocaleString("en-US");
  return (
    <ChatCard
      density={density}
      // A faint wash of the brand: decoration only, every label reads without it.
      style={brand ? { backgroundColor: `color-mix(in srgb, ${brand} 7%, var(--background))` } : undefined}
      mark={<CompanyMark name={card.name} size="lg" />}
      title={
        <span className={text?.className} style={text?.style}>
          {card.name}
        </span>
      }
      subtitle={`${total} ${card.total === 1 ? "person" : "people"} you know`}
      actions={
        <Link href={`/contacts?company=${encodeURIComponent(card.name)}`} className={CHAT_CHIP}>
          <Users className="size-3.5" aria-hidden />
          See all {total}
        </Link>
      }
    >
      <Faces people={card.people} more={Math.max(0, card.total - card.people.length)} />
    </ChatCard>
  );
}
