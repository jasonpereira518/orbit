"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef, useState, useTransition, type ReactNode, type RefObject } from "react";
import { CalendarDays, Check, Ellipsis, ListTodo, Users, type LucideIcon } from "lucide-react";
import { createContact } from "@/actions/contacts";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { GenerateFollowUpsButton, useGenerateFollowUps } from "@/components/dashboard/generate-follow-ups-button";
import { MoreLink } from "@/components/dashboard/section";
import { useDueActions, WriteButton, writeIntent, WriteSheet } from "@/components/dashboard/today-actions";
import { PriorityChip } from "@/components/reminders/priority-chip";
import { ReminderFormDialog } from "@/components/reminders/reminder-form-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IntentLink } from "@/components/ui/intent-link";
import type { DashboardDay, DayPerson, DueRow } from "@/lib/dashboard-day";
import { friendlyError } from "@/lib/errors";
import { displayNameFor } from "@/lib/names/from-identifier";
import { useIsQueuedOffline } from "@/lib/offline-queue-store";
import { toast } from "@/lib/toast";
import { TOAST_COPY } from "@/lib/toast-copy";
import type { TodayMeeting } from "@/lib/today-meetings";
import { cn } from "@/lib/utils";

/**
 * The dashboard's one Today list: what is left of today's meetings, then what is due. Each row
 * has one button; everything else its item can do is in the row's menu.
 */
export function TodayList({ day, dueShown }: { day: Pick<DashboardDay, "rows" | "more" | "next">; dueShown: boolean }) {
  // Rows already dealt with, folded at once while the server catches up. Once it has, they are
  // forgotten: the same person can come due again, and must not come back folded.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [rows, setRows] = useState(day.rows);
  if (rows !== day.rows) {
    setRows(day.rows);
    const sent = new Set(day.rows.map(rowKey));
    setGone((was) => new Set([...was].filter((key) => sent.has(key))));
  }
  const fold = (key: string, away: boolean) =>
    setGone((was) => {
      const now = new Set(was);
      if (away) now.add(key);
      else now.delete(key);
      return now;
    });

  if (!day.rows.length) return <CaughtUp next={day.next} />;
  return (
    <div className="panel @container/today px-4 pt-1 sm:px-6 sm:pt-1.5">
      <ul className="divide-y divide-border/70">
        {day.rows.map((row) => {
          const key = rowKey(row);
          const away = gone.has(key);
          const props = { away, onLeave: () => fold(key, true), onReturn: () => fold(key, false) };
          return row.kind === "meeting" ? (
            <MeetingRow key={key} meeting={row.meeting} also={row.also} {...props} />
          ) : (
            <DueItem key={key} row={row.due} {...props} />
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 border-t border-border/70 py-3">
        {day.more > 0 && <span className="type-support tabular-nums">{day.more} more</span>}
        {dueShown && (
          <span className="ml-auto flex items-center gap-x-4 sm:gap-x-6">
            <MoreLink href="/reminders">All reminders</MoreLink>
            <MoreLink href="/contacts?followUp=due">All follow-ups</MoreLink>
            <GenerateMenu />
          </span>
        )}
      </div>
    </div>
  );
}

const rowKey = (row: DashboardDay["rows"][number]) => (row.kind === "meeting" ? row.meeting.id : `${row.due.kind}:${row.due.id}`);

type RowProps = { away: boolean; onLeave: () => void; onReturn: () => void };

function DueItem({ row, away, onLeave, onReturn }: { row: DueRow } & RowProps) {
  const { pending, done, snooze, remindIn } = useDueActions(row, { onLeave, onReturn });
  const queued = useIsQueuedOffline(row.id);
  const [writing, setWriting] = useState<boolean | null>(null);
  const [editing, setEditing] = useState<boolean | null>(null);
  const { person, reminder } = row;
  const li = useRef<HTMLLIElement>(null);

  return (
    <Row
      ref={li}
      away={away}
      first={
        <button
          type="button"
          aria-label={`Mark “${row.title}” done`}
          title="Mark done"
          disabled={pending}
          onClick={done}
          className="tap-target group/check relative flex size-6 shrink-0 items-center justify-center rounded-full border-[1.5px] border-muted-foreground/70 text-primary outline-none transition-colors duration-fast hover:border-primary hover:bg-primary/10 focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <Check
            aria-hidden
            strokeWidth={2.5}
            className="size-3.5 opacity-0 transition-opacity duration-fast group-hover/check:opacity-100 group-focus-visible/check:opacity-100"
          />
        </button>
      }
      person={person}
      title={row.title}
      sub={row.sub}
      when={
        <span className="flex items-center gap-2.5">
          <PriorityChip priority={row.priority} />
          <span className={cn("text-sm whitespace-nowrap", queued ? "text-muted-foreground" : row.overdue ? "font-medium text-warning" : "font-medium text-ink")}>
            {queued ? "Waiting to sync" : row.when}
          </span>
        </span>
      }
      action={
        row.action === "write" && person ? (
          <WriteButton variant="outline" className={ROW_BUTTON} person={person} intent={writeIntent(row)} onSent={onLeave} onUndone={onReturn} finalFocus={() => focusOnClose(li)} aria-label={`Write to ${person.name}`}>
            Write
          </WriteButton>
        ) : (
          <Button type="button" variant="outline" className={ROW_BUTTON} disabled={pending} onClick={done}>
            Done
          </Button>
        )
      }
      menu={
        <>
          {row.action === "done" && person && <DropdownMenuItem onClick={() => setWriting(true)}>Write to {person.first}</DropdownMenuItem>}
          {person && (
            <>
              <DropdownMenuItem render={<Link href={`/contacts/${person.id}`} />}>Open profile</DropdownMenuItem>
              <DropdownMenuItem render={<Link href={`/capture?contactId=${person.id}`} />}>
                {reminder?.actionKind === "meet" ? "Log meeting" : "Log a note"}
              </DropdownMenuItem>
            </>
          )}
          {reminder ? (
            <ReminderItems reminder={reminder} divided={!!person} pending={pending} onEdit={() => setEditing(true)} onSnooze={snooze} />
          ) : (
            <>
              <DropdownMenuSeparator />
              {[3, 7, 14, 30].map((days) => (
                <DropdownMenuItem key={days} disabled={pending} onClick={() => remindIn(days)}>
                  Remind me in {days} days
                </DropdownMenuItem>
              ))}
            </>
          )}
        </>
      }
    >
      {writing !== null && person && (
        <WriteSheet person={person} intent={writeIntent(row)} open={writing} onOpenChange={setWriting} onSent={onLeave} onUndone={onReturn} finalFocus={() => focusOnClose(li)} />
      )}
      {editing !== null && reminder && (
        <EditReminder id={row.id} title={row.title} person={person} reminder={reminder} open={editing} onOpenChange={setEditing} />
      )}
    </Row>
  );
}

type Reminder = NonNullable<DueRow["reminder"]>;

/** What only a reminder can do, whichever row it is in. */
function ReminderItems({
  reminder,
  divided,
  pending,
  onEdit,
  onSnooze,
}: {
  reminder: Reminder;
  divided: boolean;
  pending: boolean;
  onEdit: () => void;
  onSnooze: () => void;
}) {
  return (
    <>
      {reminder.noteBatchId && (
        <DropdownMenuItem render={<Link href={`/capture/${reminder.noteBatchId}`} />}>See the notes it came from</DropdownMenuItem>
      )}
      {divided && <DropdownMenuSeparator />}
      <DropdownMenuItem onClick={onEdit}>Edit reminder</DropdownMenuItem>
      <DropdownMenuItem disabled={pending} onClick={onSnooze}>
        Snooze for a week
      </DropdownMenuItem>
    </>
  );
}

function EditReminder({
  id,
  title,
  person,
  reminder,
  open,
  onOpenChange,
}: {
  id: string;
  title: string;
  person: DayPerson | null;
  reminder: Reminder;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <ReminderFormDialog
      open={open}
      onOpenChange={onOpenChange}
      mode="edit"
      lists={[]}
      defaultListId={reminder.listId}
      initial={{
        id,
        title,
        description: reminder.description,
        dueDate: reminder.dueDate,
        listId: reminder.listId,
        contactId: person?.id ?? null,
        contactName: person?.name ?? null,
        actionKind: reminder.actionKind,
      }}
    />
  );
}

function MeetingRow({ meeting: m, also, away, onLeave, onReturn }: { meeting: TodayMeeting; also: DueRow | null } & RowProps) {
  const router = useRouter();
  const [adding, startAdding] = useTransition();
  const [writing, setWriting] = useState<boolean | null>(null);
  const [editing, setEditing] = useState<boolean | null>(null);
  const li = useRef<HTMLLIElement>(null);
  const started = m.time === "Now";
  // Once it has started, getting into the call beats preparing for it.
  const primary = started && m.join ? "join" : m.prep ? "prep" : m.join ? "join" : m.record ? "record" : null;
  const look = cn(buttonVariants({ variant: "outline" }), ROW_BUTTON);

  const add = (guest: TodayMeeting["strangers"][number]) =>
    startAdding(async () => {
      try {
        await createContact({ fullName: displayNameFor(guest), email: guest.email });
        toast.success(TOAST_COPY.contactAdded);
        router.refresh();
      } catch (err) {
        toast.error(friendlyError(err, TOAST_COPY.saveFailed));
      }
    });

  return (
    <Row
      ref={li}
      away={away}
      first={
        <span className="flex size-6 items-center justify-center text-primary">
          <CalendarDays className="size-5" aria-hidden />
        </span>
      }
      person={m.person}
      fallback={Users}
      title={m.title}
      sub={m.sub}
      also={also && `Also due: ${also.title}, ${also.when.toLowerCase()}`}
      when={
        <span className={cn("text-sm font-semibold whitespace-nowrap tabular-nums", started ? "text-primary" : "text-ink")}>{m.time}</span>
      }
      action={
        primary === "join" ? (
          <a href={m.join!} target="_blank" rel="noopener noreferrer" className={look} aria-label={`Join ${m.title}`}>
            Join
          </a>
        ) : primary ? (
          <Link
            href={primary === "prep" ? m.prep! : m.record!}
            className={look}
            aria-label={`${primary === "prep" ? "Prepare for" : "Record"} ${m.title}`}
          >
            {primary === "prep" ? "Prepare" : "Record"}
          </Link>
        ) : null
      }
      menu={
        <>
          {m.join && primary !== "join" && (
            <DropdownMenuItem render={<a href={m.join} target="_blank" rel="noopener noreferrer" />}>Join the call</DropdownMenuItem>
          )}
          {m.prep && primary !== "prep" && <DropdownMenuItem render={<Link href={m.prep} />}>Prepare</DropdownMenuItem>}
          {m.record && primary !== "record" && <DropdownMenuItem render={<Link href={m.record} />}>Record it</DropdownMenuItem>}
          {m.reminderId && m.reminder && (
            <KeptMeetingItems id={m.reminderId} person={m.person} reminder={m.reminder} onEdit={() => setEditing(true)} onLeave={onLeave} onReturn={onReturn} />
          )}
          {m.person && (
            <DropdownMenuItem render={<Link href={`/contacts/${m.person.id}`} />}>Open {m.person.first}’s profile</DropdownMenuItem>
          )}
          {m.strangers.map((g) => (
            <DropdownMenuItem key={g.email} disabled={adding} onClick={() => add(g)}>
              <span className="truncate">Add {g.name || g.email} to contacts</span>
            </DropdownMenuItem>
          ))}
          {also && <AlsoItems row={also} onWrite={() => setWriting(true)} />}
        </>
      }
    >
      {writing !== null && also?.person && (
        <WriteSheet person={also.person} intent={writeIntent(also)} open={writing} onOpenChange={setWriting} />
      )}
      {editing !== null && m.reminderId && m.reminder && (
        <EditReminder id={m.reminderId} title={m.title} person={m.person} reminder={m.reminder} open={editing} onOpenChange={setEditing} />
      )}
    </Row>
  );
}

/** A meeting Orbit keeps is a reminder underneath, so it can do what one can. */
function KeptMeetingItems({
  id,
  person,
  reminder,
  onEdit,
  onLeave,
  onReturn,
}: { id: string; person: DayPerson | null; reminder: Reminder; onEdit: () => void } & Omit<RowProps, "away">) {
  const { pending, done, snooze } = useDueActions({ kind: "reminder", id }, { onLeave, onReturn });
  return (
    <>
      <DropdownMenuItem disabled={pending} onClick={done}>
        Mark done
      </DropdownMenuItem>
      {person && <DropdownMenuItem render={<Link href={`/capture?contactId=${person.id}`} />}>Log meeting</DropdownMenuItem>}
      <ReminderItems reminder={reminder} divided={false} pending={pending} onEdit={onEdit} onSnooze={snooze} />
    </>
  );
}

/** What the "Also due" line can do: something due with the person you are meeting anyway. */
function AlsoItems({ row, onWrite }: { row: DueRow; onWrite: () => void }) {
  const { done } = useDueActions(row);
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>
        {row.title}, {row.when.toLowerCase()}
      </DropdownMenuLabel>
      {row.person && <DropdownMenuItem onClick={onWrite}>Write to {row.person.first}</DropdownMenuItem>}
      <DropdownMenuItem onClick={done}>Mark that done</DropdownMenuItem>
    </>
  );
}

const ROW_BUTTON = "h-9 px-3 @xl/today:h-8";

function Row({
  ref: li,
  away,
  first,
  person,
  fallback: Fallback = ListTodo,
  title,
  sub,
  also,
  when,
  action,
  menu,
  children,
}: {
  ref: RefObject<HTMLLIElement | null>;
  away: boolean;
  first: ReactNode;
  person: DayPerson | null;
  /** Stands in for a face when the row is about nobody in particular. */
  fallback?: LucideIcon;
  title: string;
  sub: string | null;
  /** A second thing due with the same person, said under the first. */
  also?: string | null;
  when: ReactNode;
  action: ReactNode;
  menu: ReactNode;
  children?: ReactNode;
}) {
  // A row that leaves takes the focus with it, so it is passed on before it is lost.
  useLayoutEffect(() => {
    if (away && li.current?.contains(document.activeElement)) focusAfter(li.current)?.focus();
  }, [away, li]);
  // On a phone the second line shows only when it says who: there is no face there to tell you.
  const saysWho = !!person && !!sub?.startsWith(person.name);
  const about = (
    <>
      <span aria-hidden className="hidden shrink-0 @xl/today:block">
        {person ? (
          <ContactAvatar contactId={person.id} fullName={person.name} profileImageUrl={person.photo} />
        ) : (
          <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Fallback className="size-4.5" />
          </span>
        )}
      </span>
      <span className="min-w-0">
        <span title={title} className="type-row line-clamp-2 underline-offset-4 group-hover/about:underline">
          {title}
        </span>
        {sub && <span className={cn("type-support truncate @xl/today:block", saysWho ? "block" : "hidden")}>{sub}</span>}
        {also && <span className="type-support line-clamp-2 font-medium text-ink">{also}</span>}
      </span>
    </>
  );
  const aboutLook = "flex min-w-0 items-center gap-3.5";
  return (
    <li
      ref={li}
      inert={away}
      className={cn(
        "-mx-2 grid transition-[grid-template-rows,opacity] duration-slow ease-house motion-reduce:transition-none",
        away ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr]"
      )}
    >
      {/* The side padding is room for a focus ring inside the clip that folding needs. */}
      <div className="min-h-0 overflow-hidden px-2">
        {/* Narrow: title and menu, then when and button beneath. Wide: one line of five. */}
        <div className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 py-2.5 @xl/today:grid-cols-[1.5rem_minmax(0,1fr)_auto_minmax(5.25rem,auto)_2.25rem] @xl/today:gap-x-3.5">
          {first}
          {person ? (
            <IntentLink
              href={`/contacts/${person.id}`}
              className={cn(aboutLook, "group/about rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50")}
            >
              {about}
            </IntentLink>
          ) : (
            <span className={aboutLook}>{about}</span>
          )}
          <div className="col-span-2 col-start-2 row-start-2 flex items-center justify-between gap-3 @xl/today:contents">
            {when}
            <span className="flex justify-end">{action}</span>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`More for ${title}`}
              className={cn(
                buttonVariants({ variant: "ghost", size: "icon-lg" }),
                "tap-target relative col-start-3 row-start-1 -mr-2 text-muted-foreground @xl/today:col-start-5 @xl/today:mr-0"
              )}
            >
              <Ellipsis aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60" finalFocus={() => focusOnClose(li)}>
              {menu}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {children}
      </div>
    </li>
  );
}

/** Where focus goes when a row leaves: the next one still there, the one before, or the heading. */
function focusAfter(row: HTMLElement): HTMLElement | null {
  const staying = [...(row.parentElement?.children ?? [])].filter((el) => el === row || !(el as HTMLElement).inert);
  const at = staying.indexOf(row);
  const next = staying[at + 1] ?? staying[at - 1];
  return next?.querySelector<HTMLElement>("button:not(:disabled), a") ?? row.closest("section")?.querySelector<HTMLElement>("h2") ?? null;
}

/** A row's menu or draft hands focus back to its button, unless what was done there sent the row away. */
const focusOnClose = (li: RefObject<HTMLLIElement | null>) => (li.current?.inert ? focusAfter(li.current) : true);

function GenerateMenu() {
  const { pending, generate } = useGenerateFollowUps();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="More for today"
        className={cn(buttonVariants({ variant: "ghost", size: "icon-lg" }), "tap-target relative -mr-2 text-muted-foreground sm:mr-0")}
      >
        <Ellipsis aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem disabled={pending} onClick={generate}>
          Generate follow-ups
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CaughtUp({ next }: { next: string | null }) {
  return (
    <div className="panel flex flex-wrap items-center gap-x-5 gap-y-3 px-4 py-4 sm:px-6">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
        <Check className="size-5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="type-row">Nothing due today</p>
        <p className="type-support">{next ?? "Whatever comes due next will show up here."}</p>
      </div>
      <span className="flex items-center gap-4 max-sm:w-full max-sm:justify-between">
        <MoreLink href="/reminders">All reminders</MoreLink>
        <GenerateFollowUpsButton limit={8} label="Generate follow-ups" />
      </span>
    </div>
  );
}
