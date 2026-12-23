"use client";

import { PriorityChip } from "@/components/reminders/priority-chip";
import { tourAnchor } from "@/lib/tour/tour-anchors";
import Link from "next/link";
import { memo, useCallback, type KeyboardEvent, type MouseEvent } from "react";
import { CalendarDays, FolderInput, MoreHorizontal, NotebookPen, PanelRightOpen, Trash2 } from "lucide-react";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { Checkbox } from "@/components/ui/checkbox";
import { DoneCircle } from "@/components/ui/done-circle";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ReminderSnoozeMenu } from "@/components/reminders/reminder-snooze-menu";
import { ListGlyph } from "@/components/reminders/list-glyph";
import { dueLabelFor, shortDayLabel } from "@/lib/reminder-due-bucket";
import type { ReminderRow as ReminderRowData } from "@/lib/reminders-page";
import { rowStory, unnamed } from "@/lib/reminders-view";
import { cn } from "@/lib/utils";

/** A list as the Move menus draw it; the style fields are optional for older callers. */
export type ListOption = {
  id: string;
  name: string;
  icon?: string | null;
  color?: string | null;
  isInbox?: boolean;
};

export type ReminderRowHandlers = {
  onFocusRow: (id: string) => void;
  onOpen: (id: string) => void;
  onToggleSelect: (id: string, range: boolean) => void;
  onDone: (id: string) => void;
  /** Done view: the filled circle takes it back to pending. */
  onReopen: (id: string) => void;
  onSnooze: (id: string, ymd: string, label: string) => void;
  onDelete: (id: string) => void;
  onMove: (id: string, listId: string) => void;
  onSnoozeOpenChange: (id: string, open: boolean) => void;
  onMoreOpenChange: (id: string, open: boolean) => void;
};

/**
 * One reminder in the list: who it is about, what to do, why, and when. Done is always in reach;
 * snooze and the menu show on hover or focus, and the rest is in its details.
 *
 * The whole row opens the details and carries the roving focus; the checkbox, the done circle
 * and the menus stop their clicks so they never also open them. It lays itself out by the room
 * the list has, not the screen's: beside the sidebar and the views, a small laptop's is narrow.
 * Memoized: a long list re-renders on every selection change, and only the rows whose flags
 * changed need to.
 */
export const ReminderRow = memo(function ReminderRow({
  item,
  today,
  lists,
  listName,
  selected,
  selecting,
  focused,
  active,
  exiting,
  arrived = false,
  snoozeOpen,
  moreOpen,
  handlers,
  registerRow,
}: {
  item: ReminderRowData;
  today: string;
  lists: Array<ListOption>;
  /** Said under a reminder about nobody. Null inside a list, which already says it. */
  listName: string | null;
  selected: boolean;
  /** Picking several: on a touch screen the done circle gives its place to the checkbox. */
  selecting: boolean;
  focused: boolean;
  /** Its details are open. */
  active: boolean;
  exiting: boolean;
  /** It just appeared in this view: it opens in place, the mirror of the exit fold. */
  arrived?: boolean;
  snoozeOpen: boolean;
  moreOpen: boolean;
  handlers: ReminderRowHandlers;
  /** Records this row's `<li>` under its id (null on detach). Stable, so the memo holds. */
  registerRow?: (id: string, el: HTMLLIElement | null) => void;
}) {
  // No cleanup returned, so React calls it with null on detach — as the old inline ref did.
  const rowRef = useCallback(
    (el: HTMLLIElement | null) => {
      registerRow?.(item.id, el);
    },
    [registerRow, item.id]
  );
  const isDone = item.status === "done";
  const due = dueLabelFor(item.dueDay, today);
  // Something finished is not late any more, whatever its day.
  const when = isDone ? item.dueDay && `Due ${shortDayLabel(item.dueDay)}` : due && `${due.text}${item.dueTime ? `, ${item.dueTime}` : ""}`;
  const story = rowStory(item, listName);
  // The story waits in the details where the day is the line under the title, but not the name.
  const who = due && unnamed(item);
  const stop = (e: MouseEvent) => e.stopPropagation();

  function onKeyDown(e: KeyboardEvent<HTMLLIElement>) {
    // Space toggles selection, as in a mail client; Enter is the queue's (open).
    if (e.key === " " && e.target === e.currentTarget) {
      e.preventDefault();
      handlers.onToggleSelect(item.id, e.shiftKey);
    }
  }

  return (
    <li
      ref={rowRef}
      data-reminder-id={item.id}
      // A row of the list's grid (reminders-stage.tsx): focus lands on the row, and whether
      // it is in the bulk selection is announced with it.
      role="row"
      aria-selected={selected}
      tabIndex={focused ? 0 : -1}
      aria-current={active ? "true" : undefined}
      onFocus={(e) => {
        if (e.target === e.currentTarget) handlers.onFocusRow(item.id);
      }}
      onClick={(e) => {
        if (exiting) return;
        // A finger has no gutter to aim at: once picking, a tap anywhere on the row picks it.
        // Not every browser says on a click what made it.
        const tapped =
          selecting && ((e.nativeEvent as PointerEvent).pointerType === "touch" || window.matchMedia("(pointer: coarse)").matches);
        if (tapped || e.shiftKey || e.metaKey || e.ctrlKey) {
          handlers.onToggleSelect(item.id, e.shiftKey);
          return;
        }
        handlers.onOpen(item.id);
      }}
      onKeyDown={onKeyDown}
      className={cn(
        // Collapses on exit via grid rows, like the contacts list: a motion FLIP over a
        // long list reconciles every row on every commit.
        "group/row grid cursor-pointer [contain-intrinsic-size:auto_70px] [content-visibility:auto]",
        "transition-[grid-template-rows,opacity] duration-slow ease-house",
        "outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset",
        exiting ? "pointer-events-none grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100",
        arrived && !exiting && "reminder-arrive"
      )}
    >
      <div role="gridcell" className="overflow-hidden">
        <div
          className={cn(
            // Narrow: circle, title over its day, face. Wide: circle, face, title over its story,
            // the row's own buttons, day.
            "relative grid grid-cols-[1.5rem_minmax(0,1fr)_2.25rem] items-center gap-x-3.5 px-4 py-3 sm:px-5 lg:px-6.5",
            "@lg/queue:min-h-[4.375rem] @lg/queue:grid-cols-[1.5rem_2.5rem_minmax(0,1fr)_auto_minmax(5.5rem,auto)]",
            "transition-[background-color,translate] duration-slow ease-house hover:bg-muted/40",
            // The line between rows stops where the text does, as the group's own line does.
            "before:absolute before:inset-x-4 before:top-0 before:h-px before:bg-border/70 group-first/row:before:hidden sm:before:inset-x-5 lg:before:inset-x-6.5",
            selected && "bg-primary/[0.06] hover:bg-primary/[0.06]",
            active && "bg-muted/60",
            exiting && "-translate-x-6"
          )}
        >
          {/* The open row's marker: a bar, so it reads without relying on tint alone. */}
          <span
            aria-hidden
            className={cn(
              "absolute inset-y-2 left-0 w-0.5 rounded-full bg-primary transition-opacity duration-fast",
              active ? "opacity-100" : "opacity-0"
            )}
          />
          <div
            onClick={stop}
            className={cn(
              "absolute inset-y-0 left-0 flex items-center sm:left-0.5 lg:left-[0.3125rem]",
              selecting
                ? "pointer-coarse:static pointer-coarse:col-start-1 pointer-coarse:row-span-2 pointer-coarse:row-start-1 pointer-coarse:justify-center @lg/queue:pointer-coarse:row-span-1"
                : "pointer-coarse:hidden"
            )}
          >
            <Checkbox
              checked={selected}
              onCheckedChange={() => handlers.onToggleSelect(item.id, false)}
              aria-label={`Select “${item.title}”`}
              tabIndex={-1}
              className={cn(
                "transition-opacity duration-fast",
                !selecting &&
                  "pointer-fine:opacity-0 pointer-fine:group-hover/row:opacity-100 pointer-fine:group-focus-visible/row:opacity-100 focus-visible:opacity-100"
              )}
            />
          </div>

          <DoneCircle
            done={isDone}
            still
            tabIndex={-1}
            {...tourAnchor("reminders.row-done")}
            onClick={(e) => {
              stop(e);
              if (isDone) handlers.onReopen(item.id);
              else handlers.onDone(item.id);
            }}
            aria-label={isDone ? `Mark “${item.title}” not done` : `Mark “${item.title}” done`}
            title={isDone ? "Reopen" : "Mark done (e)"}
            className={cn("col-start-1 row-span-2 row-start-1 @lg/queue:row-span-1", selecting && "pointer-coarse:hidden")}
          />

          <span
            aria-hidden
            className={cn(
              "col-start-3 row-span-2 row-start-1 @lg/queue:col-start-2 @lg/queue:row-span-1 @lg/queue:block",
              !item.contactId && "hidden"
            )}
          >
            {item.contactId ? (
              <ContactAvatar
                contactId={item.contactId}
                fullName={item.contactName ?? ""}
                profileImageUrl={item.contactPhoto}
                className="size-9 @lg/queue:size-10"
              />
            ) : (
              <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                <CalendarDays className="size-4.5" />
              </span>
            )}
          </span>

          <div className={cn("col-start-2 row-start-1 min-w-0 @lg/queue:col-span-1 @lg/queue:col-start-3", !item.contactId && "col-span-2")}>
            <p
              title={item.title}
              className={cn(
                "type-row line-clamp-2",
                isDone && "text-muted-foreground line-through decoration-muted-foreground/50"
              )}
            >
              {item.title}
            </p>
            {story && <p className={cn("type-support truncate @lg/queue:block", due && "hidden")}>{story}</p>}
          </div>

          <p
            className={cn(
              "col-start-2 row-start-2 flex items-center gap-2 text-sm text-muted-foreground tabular-nums empty:hidden",
              "@lg/queue:col-start-5 @lg/queue:row-start-1 @lg/queue:justify-end @lg/queue:whitespace-nowrap",
              due?.bucket === "overdue" && !isDone && "font-medium text-warning",
              due?.bucket === "today" && !isDone && "font-medium text-ink"
            )}
          >
            {who && <span className="truncate font-normal text-muted-foreground @lg/queue:hidden">{who}</span>}
            <PriorityChip priority={item.priority} />
            {when && <span className="shrink-0">{when}</span>}
          </p>

          {/* Kept mounted while a menu is open so the popup doesn't lose its anchor. Where the title
              needs the room, they lie over the day instead of beside it. A phone has the same
              actions in the details, one tap away. */}
          <div
            className={cn(
              "col-start-4 row-start-1 flex items-center gap-0.5 transition-opacity duration-fast pointer-coarse:gap-4",
              "@max-lg/queue:pointer-coarse:hidden",
              "@max-3xl/queue:pointer-fine:absolute @max-3xl/queue:pointer-fine:inset-y-0 @max-3xl/queue:pointer-fine:right-3 @max-3xl/queue:pointer-fine:my-auto @max-3xl/queue:pointer-fine:h-9 @max-3xl/queue:pointer-fine:rounded-lg @max-3xl/queue:pointer-fine:border @max-3xl/queue:pointer-fine:border-border/70 @max-3xl/queue:pointer-fine:bg-card @max-3xl/queue:pointer-fine:px-1 @max-3xl/queue:pointer-fine:shadow-sm",
              !snoozeOpen &&
                !moreOpen &&
                "pointer-fine:opacity-0 pointer-fine:group-hover/row:opacity-100 pointer-fine:has-[:focus-visible]:opacity-100"
            )}
            onClick={stop}
          >
            {!isDone && (
              <ReminderSnoozeMenu
                today={today}
                open={snoozeOpen}
                onOpenChange={(open) => handlers.onSnoozeOpenChange(item.id, open)}
                onPick={(ymd, label) => handlers.onSnooze(item.id, ymd, label)}
                triggerClassName="size-8 [&_svg]:size-4"
              />
            )}
            <DropdownMenu
              open={moreOpen}
              onOpenChange={(open) => handlers.onMoreOpenChange(item.id, open)}
            >
              <DropdownMenuTrigger
                aria-label="More actions"
                title="More actions"
                className="tap-target relative inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <MoreHorizontal className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem onClick={() => handlers.onOpen(item.id)}>
                  <PanelRightOpen /> Open details
                </DropdownMenuItem>
                {item.contactId && (
                  <DropdownMenuItem
                    render={<Link href={`/capture?contactId=${item.contactId}`} />}
                  >
                    <NotebookPen /> {item.actionKind === "meet" ? "Log meeting" : "Log a note"}
                  </DropdownMenuItem>
                )}
                {lists.length > 1 && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel>Move to</DropdownMenuLabel>
                    {lists
                      .filter((l) => l.id !== item.listId)
                      .map((l) => (
                        <DropdownMenuItem key={l.id} onClick={() => handlers.onMove(item.id, l.id)}>
                          {l.isInbox !== undefined ? (
                            <ListGlyph list={{ icon: l.icon ?? null, color: l.color ?? null, isInbox: l.isInbox }} />
                          ) : (
                            <FolderInput />
                          )}{" "}
                          <span className="truncate">{l.name}</span>
                        </DropdownMenuItem>
                      ))}
                  </>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={() => handlers.onDelete(item.id)}>
                  <Trash2 /> Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>
    </li>
  );
});
