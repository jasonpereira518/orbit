"use client";

import { tourAnchor } from "@/lib/tour/tour-anchors";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ComponentProps, type ComponentType, type ReactNode } from "react";
import {
  CalendarDays,
  CheckCheck,
  ChevronDown,
  Infinity as InfinityIcon,
  ListChecks,
  MoreHorizontal,
  Plus,
  Sparkles,
  Sun,
} from "lucide-react";
import { toast } from "@/lib/toast";
import {
  createReminderList,
  deleteReminderList,
} from "@/actions/reminders";
import {
  ReminderCalendarSync,
  type CalendarSyncSummary,
} from "@/components/reminders/reminder-calendar-sync";
import { ReminderListEditor } from "@/components/reminders/reminder-list-editor";
import { ListGlyph } from "@/components/reminders/list-glyph";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { friendlyError } from "@/lib/errors";
import { TOAST_COPY } from "@/lib/toast-copy";
import type {
  ReminderListSummary,
  ReminderRailCounts,
  ReminderView,
} from "@/lib/reminders-page";
import { cn } from "@/lib/utils";

/** What the queue is showing. `suggested` is the review queue for note-extracted dates. */
export type RailTarget =
  | { kind: "view"; view: ReminderView | "suggested" }
  | { kind: "list"; id: string };

const VIEWS: Array<{
  view: ReminderView | "suggested";
  label: string;
  icon: ComponentType<{ className?: string }>;
  count: (c: ReminderRailCounts) => number;
}> = [
  { view: "all", label: "All", icon: ListChecks, count: (c) => c.all },
  { view: "today", label: "Today", icon: Sun, count: (c) => c.today },
  { view: "upcoming", label: "Upcoming", icon: CalendarDays, count: (c) => c.upcoming },
  { view: "anytime", label: "Anytime", icon: InfinityIcon, count: (c) => c.anytime },
  { view: "done", label: "Done", icon: CheckCheck, count: (c) => c.done },
  { view: "suggested", label: "Suggested", icon: Sparkles, count: (c) => c.suggested },
];

/** Suggestions are a queue to work through, so the view is there only while it has something in it. */
const viewsFor = (counts: ReminderRailCounts) => VIEWS.filter((v) => v.view !== "suggested" || counts.suggested > 0);

const viewAnchor = (view: RailTarget & { kind: "view" }) =>
  view.view === "today" ? tourAnchor("reminders.rail-today") : view.view === "upcoming" ? tourAnchor("reminders.rail-upcoming") : {};

const isView = (target: RailTarget, view: string) => target.kind === "view" && target.view === view;

/** What a count leaves unsaid: how much of Today is late, and that suggestions wait for an answer. */
function countNote(view: string, counts: ReminderRailCounts) {
  if (view === "today" && counts.overdue > 0) return <span className="sr-only">, {counts.overdue} overdue</span>;
  return view === "suggested" ? <span className="sr-only"> to review</span> : null;
}

/** The views in a row, for screens with no room beside the list. Lists open in a sheet of their own. */
export function ReminderViewPills({
  counts,
  target,
  listName,
  onSelect,
  onOpenLists,
}: {
  counts: ReminderRailCounts;
  target: RailTarget;
  /** The list being shown, if it is one. */
  listName: string | null;
  onSelect: (target: RailTarget) => void;
  onOpenLists: () => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const chosen = target.kind === "list" ? "list" : target.view;
  // The chosen view may start past the edge, as Done does on a phone.
  useEffect(() => {
    const pill = row.current?.querySelector<HTMLElement>("[aria-current]");
    if (row.current && pill) row.current.scrollLeft = pill.offsetLeft - (row.current.clientWidth - pill.offsetWidth) / 2;
  }, [chosen]);

  const pill = (active: boolean, className?: string) =>
    cn(
      "h-10 shrink-0 rounded-full border px-3.5 text-[0.9375rem] whitespace-nowrap outline-none transition-colors duration-fast focus-visible:ring-3 focus-visible:ring-ring/50",
      active ? "border-primary bg-primary text-primary-foreground" : cn("border-border bg-card hover:bg-muted", className)
    );

  return (
    <nav aria-label="Reminder views" className="lg:hidden">
      <div
        ref={row}
        className="relative flex gap-2 overflow-x-auto py-1 [scrollbar-width:none] max-md:-mx-4 max-md:px-4 [&::-webkit-scrollbar]:hidden"
      >
        {viewsFor(counts).map(({ view, label, count }) => {
          const n = count(counts);
          return (
            <button
              key={view}
              type="button"
              aria-current={isView(target, view) ? "page" : undefined}
              {...viewAnchor({ kind: "view", view })}
              onClick={() => onSelect({ kind: "view", view })}
              className={pill(isView(target, view), view === "suggested" ? "text-warning" : undefined)}
            >
              {label}
              {n > 0 && <span className="tabular-nums"> {n}</span>}
              {countNote(view, counts)}
            </button>
          );
        })}
        <button
          type="button"
          aria-haspopup="dialog"
          aria-current={listName ? "page" : undefined}
          onClick={onOpenLists}
          className={cn(pill(listName !== null), "inline-flex items-center gap-1")}
        >
          <span className="max-w-40 truncate">{listName ?? "Lists"}</span>
          <ChevronDown aria-hidden className="size-4 opacity-70" />
        </button>
      </div>
    </nav>
  );
}

/**
 * The column beside the list: the views first (triage is what the page is for), then your own
 * lists, then calendar sync. `views` is off in the sheet a phone opens, where the views are pills.
 */
export function ReminderRail({
  counts,
  lists,
  target,
  onSelect,
  calendar,
  views = true,
}: {
  counts: ReminderRailCounts;
  lists: ReminderListSummary[];
  target: RailTarget;
  onSelect: (target: RailTarget) => void;
  /** Calendar sync's state, for the row at the rail's foot. */
  calendar?: CalendarSyncSummary;
  views?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [naming, setNaming] = useState(false);
  const [newName, setNewName] = useState("");
  const [editor, setEditor] = useState<{ list: ReminderListSummary; anchor: HTMLElement } | null>(
    null
  );
  const [deleting, setDeleting] = useState<ReminderListSummary | null>(null);

  function createList() {
    const name = newName.trim();
    if (!name) return;
    start(async () => {
      try {
        const res = await createReminderList(name);
        if (!res.ok) {
          toast.error(res.error);
          return;
        }
        setNewName("");
        setNaming(false);
        toast.success("List created");
        onSelect({ kind: "list", id: res.value.id });
        router.refresh();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t create that list — try again?"));
      }
    });
  }

  function openEditor(list: ReminderListSummary, anchor: HTMLElement) {
    setEditor({ list, anchor });
  }

  function confirmDelete() {
    const list = deleting;
    if (!list) return;
    start(async () => {
      try {
        const res = await deleteReminderList(list.id);
        if (!res.ok) {
          toast.error(res.error);
          return;
        }
        toast.success("List deleted");
        setDeleting(null);
        if (target.kind === "list" && target.id === list.id) {
          onSelect({ kind: "list", id: res.value.inboxId });
        }
        router.refresh();
      } catch (err) {
        toast.error(friendlyError(err, TOAST_COPY.deleteFailed));
      }
    });
  }

  return (
    <nav aria-label={views ? "Reminder views and lists" : "Reminder lists"} className="space-y-6">
      {views && (
        <ul className="space-y-0.5">
          {viewsFor(counts).map(({ view, label, icon: Icon, count }) => {
            const n = count(counts);
            return (
              <li key={view}>
                <RailButton
                  active={isView(target, view)}
                  onClick={() => onSelect({ kind: "view", view })}
                  icon={<Icon className="size-[1.0625rem]" />}
                  label={label}
                  tone={view === "suggested" ? "warning" : undefined}
                  trailing={
                    n > 0 ? (
                      <span
                        className="tabular-nums"
                        title={view === "today" && counts.overdue > 0 ? `${n - counts.overdue} due today, ${counts.overdue} overdue` : undefined}
                      >
                        {n}
                        {countNote(view, counts)}
                      </span>
                    ) : null
                  }
                  {...viewAnchor({ kind: "view", view })}
                />
              </li>
            );
          })}
        </ul>
      )}

      <div>
        {views && <h2 className="mb-1.5 px-3 text-sm font-semibold">Lists</h2>}
        <ul className="space-y-0.5">
          {lists.map((list) => {
            const active = target.kind === "list" && target.id === list.id;
            const editing = editor?.list.id === list.id;
            return (
              <li
                key={list.id}
                className="group/list relative"
                // Right-click opens the list's editor, anchored to the row.
                onContextMenu={(e) => {
                  e.preventDefault();
                  openEditor(list, e.currentTarget);
                }}
              >
                <RailButton
                  active={active || editing}
                  onClick={() => onSelect({ kind: "list", id: list.id })}
                  icon={<ListGlyph list={list} className="size-[1.0625rem]" />}
                  label={list.name}
                  trailing={
                    list.pendingCount > 0 ? (
                      <span
                        className={cn(
                          "tabular-nums",
                          // Makes way for ⋯: on hover with a mouse, always on touch.
                          "[@media(hover:hover)]:group-hover/list:opacity-0 [@media(hover:hover)]:group-focus-within/list:opacity-0 [@media(hover:none)]:hidden",
                          editing && "opacity-0"
                        )}
                      >
                        {list.pendingCount}
                      </span>
                    ) : null
                  }
                />
                {/* The editor's way in for touch and keyboard, which have no right-click.
                    Revealed on hover with a mouse; always shown on touch. */}
                <div
                  className={cn(
                    "absolute inset-y-0 right-1 flex items-center opacity-0 transition-opacity duration-fast group-hover/list:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100",
                    editing && "opacity-100"
                  )}
                >
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`Edit ${list.name}`}
                    title="Rename, icon and color (or right-click)"
                    className="tap-target relative"
                    onClick={(e) => {
                      const row = e.currentTarget.closest("li");
                      openEditor(list, row instanceof HTMLElement ? row : e.currentTarget);
                    }}
                  >
                    <MoreHorizontal className="size-3.5" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>

        {naming ? (
          <form
            className="mt-1 flex gap-1.5 px-0.5"
            onSubmit={(e) => {
              e.preventDefault();
              createList();
            }}
            // Leaving it empty, or Escape, puts the plain button back.
            onBlur={(e) => {
              if (!newName.trim() && !e.currentTarget.contains(e.relatedTarget)) setNaming(false);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.stopPropagation();
              setNewName("");
              setNaming(false);
            }}
          >
            <Input
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Name it"
              aria-label="New list name"
              className="h-9"
            />
            <Button
              type="submit"
              size="icon-lg"
              variant="outline"
              disabled={pending || !newName.trim()}
              aria-label="Add list"
              className="tap-target relative"
            >
              <Plus />
            </Button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setNaming(true)}
            className="flex h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm font-medium text-ink outline-none transition-colors duration-fast hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            New list <Plus aria-hidden className="size-4" />
          </button>
        )}
      </div>

      {calendar && <ReminderCalendarSync initial={calendar} />}

      {editor && (
        <ReminderListEditor
          key={editor.list.id}
          list={editor.list}
          anchor={editor.anchor}
          onClose={() => setEditor(null)}
          onRequestDelete={(list) => {
            setEditor(null);
            setDeleting(list);
          }}
        />
      )}

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={<>Delete “{deleting?.name}”?</>}
        description="Its reminders move to your Inbox. Nothing else is deleted."
        confirmLabel="Delete list"
        destructive
        onConfirm={confirmDelete}
      />
    </nav>
  );
}

function RailButton({
  active,
  icon,
  label,
  trailing,
  tone,
  ...button
}: {
  active: boolean;
  icon: ReactNode;
  label: string;
  trailing?: ReactNode;
  tone?: "warning";
} & Pick<ComponentProps<"button">, "onClick">) {
  // Amber on the chosen row's tint is too faint to read, so there only the icon keeps it.
  const amber = tone === "warning" && !active;
  const quiet = amber ? "text-warning" : "text-muted-foreground";
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex h-10 w-full items-center gap-3 rounded-lg px-3 text-left text-[0.9375rem] outline-none transition-colors duration-fast focus-visible:ring-2 focus-visible:ring-ring/40",
        active ? "bg-accent font-medium text-ink" : "hover:bg-muted/60",
        amber && "text-warning"
      )}
      {...button}
    >
      <span className={cn("shrink-0", tone === "warning" ? "text-warning" : active ? "text-ink" : quiet)}>{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing && <span className={cn("shrink-0 text-sm font-normal", quiet)}>{trailing}</span>}
    </button>
  );
}
