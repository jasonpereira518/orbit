"use client";

import { refreshPulse } from "@/lib/app-pulse-store";

import { emitTourEvent } from "@/lib/tour/tour-events";
import { usePathname, useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { ChevronDown } from "lucide-react";
import {
  bulkReminderAction,
  deleteReminderAction,
  loadRemindersPage,
  markReminderDone,
  reopenDoneReminderAction,
  reopenReminderAction,
  rescheduleReminderAction,
  restoreReminderAction,
  snoozeOverdueFromNotes,
  undoBulkReminderAction,
  undoSnoozeOverdueFromNotes,
  unsnoozeReminderAction,
  type BulkReminderOp,
} from "@/actions/reminders";
import type { SuggestedReminderRow } from "@/actions/suggested-reminders";
import { WriteSheet } from "@/components/dashboard/today-actions";
import { Button, buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { ReminderBulkBar } from "@/components/reminders/reminder-bulk-bar";
import { ReminderCreateForm } from "@/components/reminders/reminder-create-form";
import { ReminderDetailPane } from "@/components/reminders/reminder-detail-pane";
import { ReminderFilters, type QueueFilters } from "@/components/reminders/reminder-filters";
import { ReminderLeadCard } from "@/components/reminders/reminder-lead-card";
import { ReminderRail, ReminderViewPills, type RailTarget } from "@/components/reminders/reminder-rail";
import type { CalendarSyncSummary } from "@/components/reminders/reminder-calendar-sync";
import { ReminderRow, type ReminderRowHandlers } from "@/components/reminders/reminder-row";
import { RemindersShortcutsHelp } from "@/components/reminders/reminders-shortcuts-help";
import { SuggestedRemindersPanel } from "@/components/reminders/suggested-reminders-panel";
import { useTriageKeys } from "@/components/reminders/use-triage-keys";
import { dayPerson } from "@/lib/dashboard-day";
import { DUR_MS } from "@/lib/motion";
import { remindersHeadline } from "@/lib/page-headline";
import { bucketForDay, resolveTimeZone, shortDayLabel, snoozePresets, TZ_COOKIE } from "@/lib/reminder-due-bucket";
import {
  DEFAULT_REMINDER_VIEW,
  listsDue,
  type ReminderListSummary,
  type ReminderRailCounts,
  type ReminderRow as ReminderRowData,
  type RemindersPage,
} from "@/lib/reminders-page";
import { belowCard, groupLabel, groupReminders, isLate, lateGone, nextUp, type Dealt } from "@/lib/reminders-view";
import { firstNameOf } from "@/lib/names/parse";
import { UserFacingError } from "@/lib/errors";
import { isQueuedOffline } from "@/lib/offline-queue-store";
import { runToastAction } from "@/lib/toast";
import { LoadMoreButton } from "@/components/ui/load-more-button";
import { PageHeader } from "@/components/layout/page-header";
import type { TriageCommand } from "@/lib/triage-keys";
import { cn } from "@/lib/utils";

const SEARCH_DEBOUNCE_MS = 250;
/** Fewer overdue note reminders than this is a to-do list, not a backlog worth a banner. */
const BACKLOG_BANNER_MIN = 20;

const VIEW_TITLES: Record<string, string> = {
  all: "All",
  today: "Today",
  upcoming: "Upcoming",
  anytime: "Anytime",
  done: "Done",
  suggested: "Suggested from your notes",
};

const EMPTY_COPY: Record<string, { title: string; body: string }> = {
  all: { title: "No open reminders", body: "Everything you still need to do shows up here." },
  today: { title: "Nothing due today", body: "You’re clear. Upcoming has what’s next." },
  upcoming: { title: "Nothing scheduled ahead", body: "Reminders with a future date land here." },
  anytime: { title: "No undated reminders", body: "Reminders without a due date collect here." },
  done: { title: "Nothing done yet", body: "Reminders you mark done show up here." },
  list: { title: "This list is empty", body: "Add a reminder, or move some here from another view." },
};

/** When the one on the card above is all a view has: `EMPTY_COPY` would say the view is empty. */
const NOTHING_ELSE: Record<string, string> = {
  all: "Nothing else to do",
  today: "Nothing else due today",
  list: "Nothing else in this list",
};

function writeTimeZoneCookie(tz: string) {
  document.cookie = `${TZ_COOKIE}=${encodeURIComponent(tz)}; path=/; max-age=31536000; samesite=lax`;
}

function readTimeZoneCookie() {
  const match = document.cookie.match(new RegExp(`(?:^|; )${TZ_COOKIE}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

/**
 * The reminders page: the sentence, the most overdue one on its own card, then the views beside
 * the list. The page scrolls as one document.
 *
 * Owns the list's client state — the loaded pages, selection, roving focus, which row's
 * menus are open, and the optimistic exits — and drives the URL for everything that
 * describes WHAT is shown (view, list, search, filters), so a view is linkable and Back works.
 * What is selected or focused stays local: pushing it into the URL would re-run the page's
 * server work on every keystroke.
 */
export function RemindersStage({
  target,
  counts,
  lists,
  inboxId,
  leads,
  page,
  filters: urlFilters,
  suggested,
  openCreate = false,
  createDefaults = null,
  calendar,
}: {
  target: RailTarget;
  counts: ReminderRailCounts;
  lists: ReminderListSummary[];
  inboxId: string | null;
  /** The most overdue few, whatever the view shows. */
  leads: ReminderRowData[];
  page: RemindersPage;
  filters: QueueFilters;
  suggested: SuggestedReminderRow[] | null;
  /** Arrived from the palette's "New reminder". */
  openCreate?: boolean;
  /** What the palette read out of a typed sentence, to pre-fill the form with. */
  createDefaults?: { title: string | null; due: string | null } | null;
  calendar?: CalendarSyncSummary;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [navigating, startNav] = useTransition();

  // ── Timezone: the server decides "today" from a cookie only the browser can write. ──
  useEffect(() => {
    const tz = resolveTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    if (readTimeZoneCookie() !== tz) {
      writeTimeZoneCookie(tz);
      router.refresh();
    }
  }, [router]);

  // ── Loaded rows. Re-synced from the server's page during render, not in an effect, so a
  // refresh never paints the stale list first (the contacts list's pattern). ──
  const [items, setItems] = useState(page.items);
  const [cursor, setCursor] = useState(page.nextCursor);
  const [syncedFrom, setSyncedFrom] = useState(page);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(false);
  // Rows that appeared in a refresh of the same view (you just added them, or undid their
  // exit) open in place with a brief highlight (moment 13). More than a handful is a reload.
  const [arrived, setArrived] = useState<Set<string>>(() => new Set());
  // Ones dealt with that the server's counts, rows and `leads` may not know about yet.
  const [dealt, setDealt] = useState<ReadonlyMap<string, Dealt>>(() => new Map());
  if (syncedFrom !== page) {
    const before = new Set(items.map((i) => i.id));
    const fresh = page.items.filter((i) => !before.has(i.id)).map((i) => i.id);
    setArrived(new Set(fresh.length <= 5 ? fresh : []));
    setSyncedFrom(page);
    setItems(page.items);
    setCursor(page.nextCursor);
    setLoadError(false);
    setDealt((prev) => new Map([...prev].filter(([, { state }]) => state !== "settled")));
  }
  const today = page.today;

  // ── Selection, focus, open panels. ──
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  /** Picking several was asked for by name, as a touch screen has to. */
  const [picking, setPicking] = useState(false);
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [exiting, setExiting] = useState<Set<string>>(() => new Set());
  const [snoozeFor, setSnoozeFor] = useState<string | null>(null);
  const [moreFor, setMoreFor] = useState<string | null>(null);
  const [leadSnoozeOpen, setLeadSnoozeOpen] = useState(false);
  const [bulkSnoozeOpen, setBulkSnoozeOpen] = useState(false);
  const [bulkMoveOpen, setBulkMoveOpen] = useState(false);
  const [paneSnoozeOpen, setPaneSnoozeOpen] = useState(false);
  /** The card's message. Kept once opened, so the sheet slides away instead of vanishing. */
  const [writing, setWriting] = useState<{ row: ReminderRowData; open: boolean } | null>(null);
  const [createOpen, setCreateOpen] = useState(openCreate);
  // The palette can send ?new=1 while this page is already mounted, when an initial state
  // alone would never see it. Opens on the prop's rising edge.
  const [openCreateSeen, setOpenCreateSeen] = useState(openCreate);
  if (openCreateSeen !== openCreate) {
    setOpenCreateSeen(openCreate);
    if (openCreate) setCreateOpen(true);
  }
  const [helpOpen, setHelpOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  // Stable, so `ReminderRow`'s memo holds; each row wraps it in its own stable ref callback.
  // Same effect on `rowRefs` as the old inline callback: set on attach, deleted on detach
  // (including unmount).
  const registerRow = useCallback((id: string, el: HTMLLIElement | null) => {
    if (el) rowRefs.current.set(id, el);
    else rowRefs.current.delete(id);
  }, []);
  const searchRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  // A new view or filter set starts clean. Keyed on what is SHOWN, so a refresh of the
  // same view (after a mutation) keeps selection and focus.
  const viewKey = [
    target.kind === "list" ? `list:${target.id}` : target.view,
    urlFilters.q,
    urlFilters.kinds.join(","),
    urlFilters.sources.join(","),
    urlFilters.contact?.id ?? "",
  ].join("|");
  const [viewKeySeen, setViewKeySeen] = useState(viewKey);
  // Today keeps what is late folded away so it does not bury what is due. With nothing due, there
  // is nothing to bury.
  const dueToday = counts.today - counts.overdue;
  const [overdueExpanded, setOverdueExpanded] = useState(dueToday === 0);
  if (viewKeySeen !== viewKey) {
    setViewKeySeen(viewKey);
    setOverdueExpanded(dueToday === 0);
    setSelected(new Set());
    setPicking(false);
    setAnchorId(null);
    setFocusedId(null);
    setDetailId(null);
    setExiting(new Set());
    // A different view's rows are not arrivals; queued after the re-sync above, so it wins.
    setArrived(new Set());
  }

  const isTodayView = target.kind === "view" && target.view === "today";
  const filtered = Boolean(urlFilters.q || urlFilters.kinds.length || urlFilters.sources.length || urlFilters.contact);
  const collapseOverdue = isTodayView && !filtered;
  const overdueClosed = collapseOverdue && !overdueExpanded;
  const next = useMemo(() => nextUp(leads, items, dealt, today), [leads, items, dealt, today]);
  const nextId = next?.id ?? null;
  // Said once: on the card. A search still finds it.
  const rows = useMemo(() => belowCard(items, filtered ? null : nextId, dealt), [items, filtered, nextId, dealt]);
  const visible = useMemo(() => rows.filter((i) => !exiting.has(i.id) &&
    (!overdueClosed || bucketForDay(i.dueDay, today) !== "overdue")), [rows, exiting, overdueClosed, today]);
  const detailItem = detailId ? items.find((i) => i.id === detailId) ?? (nextId === detailId ? next : null) : null;
  // What the sheet still shows while it slides away.
  const [lastDetail, setLastDetail] = useState(detailItem);
  if (detailItem && detailItem !== lastDetail) setLastDetail(detailItem);
  const paneItem = detailItem ?? lastDetail;
  // It left this view while its details were open. Forgotten, or an Undo would open them again.
  if (detailId && !detailItem) setDetailId(null);
  const listOptions = useMemo(
    () => lists.map((l) => ({ id: l.id, name: l.name, icon: l.icon, color: l.color, isInbox: l.isInbox })),
    [lists]
  );
  const isDoneView = target.kind === "view" && target.view === "done";
  const isSuggested = target.kind === "view" && target.view === "suggested";
  const currentListId = target.kind === "list" ? target.id : null;
  const listNames = useMemo(() => new Map(lists.map((l) => [l.id, l.name])), [lists]);

  // ── Search box: local while typing, written to the URL after a pause. ──
  const [qDraft, setQDraft] = useState(urlFilters.q);
  const [qSyncedFrom, setQSyncedFrom] = useState(urlFilters.q);
  if (qSyncedFrom !== urlFilters.q) {
    setQSyncedFrom(urlFilters.q);
    setQDraft(urlFilters.q);
  }
  const qTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (qTimer.current) window.clearTimeout(qTimer.current);
  }, []);

  const buildHref = useCallback(
    (next: { target?: RailTarget; filters?: Partial<QueueFilters> }) => {
      const t = next.target ?? target;
      const f = { ...urlFilters, ...next.filters };
      const params = new URLSearchParams();
      if (t.kind === "list") params.set("list", t.id);
      else if (t.view !== DEFAULT_REMINDER_VIEW) params.set("view", t.view);
      if (f.q.trim()) params.set("q", f.q.trim());
      if (f.kinds.length) params.set("kind", f.kinds.join(","));
      if (f.sources.length) params.set("source", f.sources.join(","));
      if (f.contact) params.set("contact", f.contact.id);
      const qs = params.toString();
      return qs ? `${pathname}?${qs}` : pathname;
    },
    [pathname, target, urlFilters]
  );

  // The router would scroll the page to its top for any change of address, moving the pills or the
  // search box from under the finger. Only a list scrolled past its own top starts over.
  const panelRef = useRef<HTMLDivElement>(null);
  function selectTarget(next: RailTarget) {
    setRailOpen(false);
    const panel = panelRef.current;
    const top = panel?.closest("#app-main-scroll")?.getBoundingClientRect().top ?? 0;
    if (panel && panel.getBoundingClientRect().top < top) panel.scrollIntoView({ block: "start" });
    // Moving between views is navigation (Back returns); a view's own filters carry over.
    startNav(() => router.push(buildHref({ target: next }), { scroll: false }));
  }

  function changeFilters(patch: Partial<QueueFilters>) {
    startNav(() => router.replace(buildHref({ filters: patch }), { scroll: false }));
  }

  function changeQuery(q: string) {
    setQDraft(q);
    if (qTimer.current) window.clearTimeout(qTimer.current);
    if (!q.trim()) {
      changeFilters({ q: "" });
      return;
    }
    qTimer.current = window.setTimeout(() => changeFilters({ q }), SEARCH_DEBOUNCE_MS);
  }

  // ── Paging. ──
  const loadMore = useCallback(async () => {
    if (!cursor || loadingMore || loadError || isSuggested) return;
    setLoadingMore(true);
    try {
      const next = await loadRemindersPage({
        view: target.kind === "view" && target.view !== "suggested" ? target.view : null,
        listId: currentListId,
        q: urlFilters.q,
        kinds: urlFilters.kinds,
        sources: urlFilters.sources,
        contactId: urlFilters.contact?.id ?? null,
        cursor,
      });
      setItems((prev) => {
        const seen = new Set(prev.map((i) => i.id));
        return [...prev, ...next.items.filter((i) => !seen.has(i.id))];
      });
      setCursor(next.nextCursor);
    } catch {
      setLoadError(true);
    } finally {
      setLoadingMore(false);
    }
  }, [cursor, loadingMore, loadError, isSuggested, target, currentListId, urlFilters]);

  const showLoadMore = Boolean(cursor && (!overdueClosed || bucketForDay(items.at(-1)?.dueDay ?? null, today) !== "overdue"));
  const sentinelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !showLoadMore) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMore();
      },
      // The margin counts only from the element that scrolls, which is the app's column.
      { root: el.closest("#app-main-scroll"), rootMargin: "600px 0px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [showLoadMore, loadMore]);

  // ── Focus. ──
  const focusRow = useCallback((id: string | null) => {
    setFocusedId(id);
    if (!id) return;
    // After the render that makes it tabbable.
    requestAnimationFrame(() => {
      const el = rowRefs.current.get(id);
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: "nearest" });
    });
  }, []);

  // The card is a stop above the first row for j and k, and every row's key works on it.
  const cardRef = useRef<HTMLElement>(null);
  const cardTitle = useRef<HTMLButtonElement>(null);
  const focusCard = () => {
    cardTitle.current?.focus({ preventScroll: true });
    cardTitle.current?.scrollIntoView({ block: "nearest" });
  };
  const onCard = () => Boolean(next && cardRef.current?.contains(document.activeElement));

  /** The row Tab stops at. One that moved up to the card, or folded away, is no row to stop at. */
  const focusedRow = focusedId && visible.some((i) => i.id === focusedId) ? focusedId : null;

  /** Where focus goes when `ids` leave the list: the next survivor, else the previous. */
  function successorOf(ids: Set<string>) {
    const anchor = focusedRow && ids.has(focusedRow) ? focusedRow : null;
    if (!anchor) return focusedId;
    const idx = visible.findIndex((i) => i.id === anchor);
    for (let i = idx + 1; i < visible.length; i++) if (!ids.has(visible[i].id)) return visible[i].id;
    for (let i = idx - 1; i >= 0; i--) if (!ids.has(visible[i].id)) return visible[i].id;
    return null;
  }

  // ── Mutations. Rows that will leave this view collapse first, then the action runs; a
  // failure puts them back exactly as they were on screen. ──
  function exitThen(
    ids: string[],
    { leaves, settles = false }: { leaves: boolean; /** It is no longer overdue, wherever it is listed. */ settles?: boolean },
    action: () => Promise<boolean>
  ) {
    const idSet = new Set(ids);
    // The card's own has no row to fold away: it goes at once, and shows next wherever the server
    // puts it.
    const hidden = settles && nextId !== null && idSet.has(nextId) && !rows.some((i) => i.id === nextId);
    const late = settles ? [...leads, ...items].filter((i) => idSet.has(i.id) && isLate(i, today)).map((i) => i.id) : [];
    const mark = (state: "running" | "settled" | null) => {
      if (late.length) setDealt((prev) => withMarks(prev, late, state && { state, hidden }));
    };
    const run = async () => {
      const ok = await action();
      mark(ok ? "settled" : null);
      return ok;
    };
    mark("running");
    if (detailId && idSet.has(detailId)) setDetailId(null);
    if (!leaves || hidden) {
      void run();
      return;
    }
    const nextFocus = successorOf(idSet);
    setExiting((prev) => new Set([...prev, ...ids]));
    setSelected((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => next.delete(id));
      return next;
    });
    if (nextFocus !== focusedId) focusRow(nextFocus);

    window.setTimeout(() => {
      let restore: ReminderRowData[] = [];
      setItems((prev) => {
        restore = prev;
        return prev.filter((i) => !idSet.has(i.id));
      });
      setExiting((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.delete(id));
        return next;
      });
      void run().then((ok) => {
        if (!ok) setItems(restore);
      });
    }, DUR_MS.slow);
  }

  // A card that goes takes the focus inside it along: hand it to the next one, or to the list.
  const listHeading = useRef<HTMLHeadingElement>(null);
  const cardFocused = useRef(false);
  useEffect(() => {
    if (!cardFocused.current || document.activeElement !== document.body) return;
    cardFocused.current = false;
    (cardTitle.current ?? listHeading.current)?.focus({ preventScroll: true });
  }, [nextId]);

  // What opened a sheet may be gone when it closes.
  const openedFrom = useRef<"card" | "row">("row");
  const writeOpener = useRef<HTMLElement | null>(null);
  const besideGone = () => cardTitle.current ?? listHeading.current;
  function openLead() {
    if (!next) return;
    openedFrom.current = "card";
    setDetailId(next.id);
  }
  const afterDetails = () =>
    (openedFrom.current === "row" && live.current.focusedRow && rowRefs.current.get(live.current.focusedRow)) || besideGone();

  /** A message to someone closes every reminder about them, not only the one it was written from. */
  const about = (row: ReminderRowData) => [
    ...new Set([row, ...leads, ...items].filter((i) => i.id === row.id || (row.contactId && i.contactId === row.contactId && i.status === "pending")).map((i) => i.id)),
  ];

  const refresh = () => {
    router.refresh();
    void refreshPulse(true);
  };

  function leavesOnSnooze(ymd: string) {
    if (target.kind === "list") return false;
    if (target.view === "today") return ymd > today;
    return target.view === "anytime";
  }

  function doneOne(id: string) {
    return (
      exitThen([id], { leaves: !isDoneView, settles: true }, async () => {
        const res = await runToastAction({
          run: () => markReminderDone(id),
          success: "Marked done",
          failure: "Couldn’t mark that done — try again?",
          refresh,
          undo: (snap) => (snap ? () => reopenReminderAction(snap) : null),
          offline: { kind: "reminder.done", args: [id], subject: id },
        });
        refresh();
        if (res !== undefined) emitTourEvent("reminder.done");
        // Queued offline counts as done here: the row stays gone, and the sync on
        // reconnect makes it true.
        return res !== undefined || isQueuedOffline(id);
      })
    );
  }

  function reopenOne(id: string) {
    return exitThen([id], { leaves: isDoneView }, async () => {
      const res = await runToastAction({
        run: () => reopenDoneReminderAction(id),
        success: "Reopened",
        failure: "Couldn’t reopen that — try again?",
        refresh,
        undo: (snap) => (snap ? () => markReminderDone(id) : null),
      });
      // A message sent from here had closed it, and that mark outlives a refresh.
      if (res !== undefined) setDealt((prev) => withMarks(prev, [id], null));
      refresh();
      return res !== undefined;
    });
  }

  function snoozeOne(id: string, ymd: string, label: string) {
    return (
      exitThen([id], { leaves: leavesOnSnooze(ymd), settles: ymd >= today }, async () => {
        const res = await runToastAction({
          run: () => rescheduleReminderAction(id, ymd),
          success: `Snoozed until ${label}`,
          failure: "Couldn’t snooze that — try again?",
          refresh,
          undo: (snap) => (snap ? () => unsnoozeReminderAction(snap) : null),
          offline: { kind: "reminder.reschedule", args: [id, ymd], subject: id },
        });
        refresh();
        return res !== undefined || isQueuedOffline(id);
      })
    );
  }

  function deleteOne(id: string) {
    return (
      exitThen([id], { leaves: true, settles: true }, async () => {
        const res = await runToastAction({
          run: () => deleteReminderAction(id),
          success: "Reminder deleted",
          failure: "Couldn’t delete that — try again?",
          refresh,
          undo: (snap) => (snap ? () => restoreReminderAction(snap) : null),
          undone: "Reminder restored",
        });
        refresh();
        return res !== undefined;
      })
    );
  }

  function runBulk(ids: string[], op: BulkReminderOp, leaves: boolean, success: (n: number) => string) {
    setBusy(true);
    exitThen(ids, { leaves, settles: op.op === "done" || op.op === "delete" || (op.op === "snooze" && op.ymd >= today) }, async () => {
      const res = await runToastAction({
        run: async () => {
          const result = await bulkReminderAction(ids, op);
          if (!result.ok) throw new UserFacingError(result.error);
          return result.value;
        },
        success: (v) => success(v.count),
        failure: "Couldn’t update those — try again?",
        refresh,
        undo: (v) => (v.count > 0 ? () => undoBulkReminderAction(v.snapshot) : null),
      });
      setBusy(false);
      refresh();
      return res !== undefined;
    });
  }

  /** The backlog banner's one click: everything overdue from notes goes to next Monday. */
  function snoozeBacklog() {
    const toYmd = snoozePresets(today).nextWeek;
    setBusy(true);
    void runToastAction({
      run: async () => {
        const result = await snoozeOverdueFromNotes(toYmd);
        if (!result.ok) throw new UserFacingError(result.error);
        if (result.value.partial && result.value.count === 0) {
          throw new UserFacingError("Couldn’t snooze those — try again?");
        }
        return result.value;
      },
      success: (v) =>
        v.partial
          ? `Snoozed ${plural(v.count)}, but some couldn’t be snoozed. You can undo these`
          : v.left > 0
            ? `Snoozed ${plural(v.count)} until ${shortDayLabel(toYmd)}, ${v.left} left`
            : `Snoozed ${plural(v.count)} until ${shortDayLabel(toYmd)}`,
      failure: "Couldn’t snooze those — try again?",
      refresh,
      undo: (v) => (v.count > 0 ? () => undoSnoozeOverdueFromNotes(v.undoToken) : null),
    }).finally(() => {
      setBusy(false);
      refresh();
    });
  }

  function moveOne(id: string, listId: string) {
    const name = lists.find((l) => l.id === listId)?.name ?? "that list";
    runBulk([id], { op: "move", listId }, currentListId !== null && currentListId !== listId, () => `Moved to ${name}`);
  }

  const selectedIds = useMemo(() => visible.filter((i) => selected.has(i.id)).map((i) => i.id), [visible, selected]);
  const plural = (n: number) => `${n} reminder${n === 1 ? "" : "s"}`;

  function bulkDone() {
    runBulk(selectedIds, { op: "done" }, !isDoneView, (n) => `Marked ${plural(n)} done`);
  }
  function bulkSnooze(ymd: string, label: string) {
    runBulk(selectedIds, { op: "snooze", ymd }, leavesOnSnooze(ymd), (n) => `Snoozed ${plural(n)} until ${label}`);
  }
  function bulkMove(listId: string, name: string) {
    runBulk(selectedIds, { op: "move", listId }, currentListId !== null && currentListId !== listId, (n) => `Moved ${plural(n)} to ${name}`);
  }
  function bulkDelete() {
    runBulk(selectedIds, { op: "delete" }, true, (n) => `Deleted ${plural(n)}`);
  }

  // ── Selection. Shift extends from the last toggled row, as in a mail client. ──
  function toggleSelect(id: string, range: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (range && anchorId) {
        const a = visible.findIndex((i) => i.id === anchorId);
        const b = visible.findIndex((i) => i.id === id);
        if (a !== -1 && b !== -1) {
          const [lo, hi] = a < b ? [a, b] : [b, a];
          for (let i = lo; i <= hi; i++) next.add(visible[i].id);
          return next;
        }
      }
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setAnchorId(id);
  }

  const allVisibleSelected = visible.length > 0 && visible.every((i) => selected.has(i.id));
  function toggleAll() {
    setSelected(allVisibleSelected ? new Set() : new Set(visible.map((i) => i.id)));
  }

  function stopPicking() {
    setSelected(new Set());
    setPicking(false);
  }

  // Row handlers that never change identity, so `ReminderRow`'s memo holds while the
  // queue re-renders: each forwards to the latest render's function through a ref.
  const live = useRef({ doneOne, reopenOne, snoozeOne, deleteOne, moveOne, toggleSelect, focusedRow });
  useLayoutEffect(() => {
    live.current = { doneOne, reopenOne, snoozeOne, deleteOne, moveOne, toggleSelect, focusedRow };
  });
  const handlers: ReminderRowHandlers = useMemo(
    () => ({
      onFocusRow: setFocusedId,
      onOpen: (id) => {
        openedFrom.current = "row";
        setFocusedId(id);
        setDetailId(id);
      },
      onToggleSelect: (id, range) => live.current.toggleSelect(id, range),
      onDone: (id) => live.current.doneOne(id),
      onReopen: (id) => live.current.reopenOne(id),
      onSnooze: (id, ymd, label) => live.current.snoozeOne(id, ymd, label),
      onDelete: (id) => live.current.deleteOne(id),
      onMove: (id, listId) => live.current.moveOne(id, listId),
      onSnoozeOpenChange: (id, open) => setSnoozeFor(open ? id : null),
      onMoreOpenChange: (id, open) => setMoreFor(open ? id : null),
    }),
    []
  );

  // ── Keyboard. ──
  useTriageKeys((command: TriageCommand) => {
    if (isSuggested) {
      if (command === "search") searchRef.current?.focus();
      if (command === "help") setHelpOpen(true);
      return;
    }
    const lead = onCard() ? next : null;
    const idx = lead ? -1 : visible.findIndex((i) => i.id === focusedRow);
    const current = lead ?? visible[idx] ?? null;
    const hasSelection = selectedIds.length > 0;
    switch (command) {
      case "next":
        if (next && !lead && idx < 0) {
          focusCard();
          break;
        }
        if (visible.length) focusRow(visible[Math.min(visible.length - 1, idx + 1)].id);
        if (idx + 1 >= visible.length - 5) void loadMore();
        break;
      case "prev":
        if (next && idx <= 0) focusCard();
        else focusRow(visible[Math.max(0, idx - 1)]?.id ?? null);
        break;
      case "toggleSelect":
        if (current && !lead) toggleSelect(current.id, false);
        break;
      case "open":
        if (lead) openLead();
        else if (current) handlers.onOpen(current.id);
        break;
      case "close":
        if (hasSelection || picking) stopPicking();
        break;
      case "done":
        if (isDoneView && !lead) break;
        if (hasSelection) bulkDone();
        else if (current) doneOne(current.id);
        break;
      case "snooze":
        if (isDoneView && !lead) break;
        if (hasSelection) setBulkSnoozeOpen(true);
        // On a phone the card's own clock is in the details.
        else if (lead) {
          if (window.matchMedia("(min-width: 40rem)").matches) setLeadSnoozeOpen(true);
          else openLead();
        } else if (current) setSnoozeFor(current.id);
        break;
      case "move":
        if (hasSelection) setBulkMoveOpen(true);
        else if (lead) openLead();
        else if (current) setMoreFor(current.id);
        break;
      case "delete":
        if (hasSelection) bulkDelete();
        else if (current) deleteOne(current.id);
        break;
      case "search":
        searchRef.current?.focus();
        break;
      case "create":
        setCreateOpen(true);
        break;
      case "help":
        setHelpOpen(true);
        break;
    }
  }, stageRef);

  // ── Render. ──
  const listName = currentListId ? listNames.get(currentListId) ?? "List" : null;
  const title = target.kind === "list" ? listName ?? "List" : VIEW_TITLES[target.view];
  const groups = groupReminders(rows, today, { flat: isDoneView });
  const kind = target.kind === "list" ? "list" : target.view;
  const empty = EMPTY_COPY[kind] ?? EMPTY_COPY.today;
  const showsDue = target.kind === "view" && listsDue(target.view);
  // A date the palette read out of what was typed beats the view's own.
  const defaultDue = createDefaults?.due ?? (showsDue ? today : null);
  const total = page.total ?? items.length;
  const selecting = picking || selectedIds.length > 0;
  // What a reminder about nobody says under its title. Inside a list, every row would say the same.
  const listNameOf = (item: ReminderRowData) => (currentListId ? null : listNames.get(item.listId ?? inboxId ?? "") ?? null);

  const waitingFor = lateGone(dealt, [...leads, ...items], today);
  // All this view has left is the one on the card.
  const onlyOnCard = !filtered && items.some((i) => i.id === nextId);
  const headline = remindersHeadline({
    overdue: Math.max(next ? 1 : 0, counts.overdue - waitingFor),
    dueToday,
    open: counts.all,
    done: counts.done,
    first: next && {
      person: next.contactName && firstNameOf(next.contactName),
      actionKind: next.actionKind,
      waitingOnThem: next.category === "waiting_on",
    },
  });

  return (
    <div ref={stageRef} className="flex flex-col gap-4 lg:gap-5">
      <PageHeader
        className="mb-1 sm:mb-2"
        title="Reminders"
        lead={headline}
        actions={
          <>
            <RemindersShortcutsHelp open={helpOpen} onOpenChange={setHelpOpen} />
            <ReminderCreateForm
              listId={currentListId ?? inboxId}
              lists={listOptions}
              open={createOpen}
              onOpenChange={(open) => {
                setCreateOpen(open);
                // Drop the palette's ?new=1 once it has done its job, so a reload or Back
                // doesn't reopen the form. A router navigation, not history.replaceState,
                // which would drop the create action queued behind it.
                if (!open && openCreate) startNav(() => router.replace(buildHref({}), { scroll: false }));
              }}
              defaultDue={defaultDue}
              defaultTitle={createDefaults?.title ?? null}
            />
          </>
        }
      />

      {next && (
        <ReminderLeadCard
          ref={cardRef}
          titleRef={cardTitle}
          onFocusChange={(inside) => {
            cardFocused.current = inside;
          }}
          item={next}
          today={today}
          listName={listNames.get(next.listId ?? inboxId ?? "") ?? null}
          snoozeOpen={leadSnoozeOpen}
          onSnoozeOpenChange={setLeadSnoozeOpen}
          onOpen={openLead}
          onWrite={(button) => {
            writeOpener.current = button;
            setWriting({ row: next, open: true });
          }}
          onDone={() => doneOne(next.id)}
          onSnooze={(ymd, label) => snoozeOne(next.id, ymd, label)}
        />
      )}

      <ReminderViewPills counts={counts} target={target} listName={listName} onSelect={selectTarget} onOpenLists={() => setRailOpen(true)} />

      {/* One panel holds the views and the list. With no room beside the list, the views are
          pills and each group has a card of its own. */}
      <div ref={panelRef} className="scroll-mt-4 lg:panel lg:grid lg:grid-cols-[14.75rem_minmax(0,1fr)]">
        <aside className="hidden border-r border-border/70 lg:block">
          <div className="sticky top-0 max-h-[calc(100dvh-5.5rem)] overflow-y-auto overscroll-contain px-3.5 pt-4.5 pb-6">
            <ReminderRail counts={counts} lists={lists} target={target} onSelect={selectTarget} calendar={calendar} />
          </div>
        </aside>

        <section aria-labelledby="reminders-queue-title" className="@container/queue relative min-w-0 lg:pb-3.5">
          {/* The views say which one this is; a screen reader hears it here too. */}
          <h2 id="reminders-queue-title" ref={listHeading} tabIndex={-1} className="sr-only">
            {title}
          </h2>

          {isSuggested ? (
            <div className="px-4 py-4 max-lg:panel sm:px-5 lg:px-6.5 lg:pt-5">
              <SuggestedRemindersPanel items={suggested ?? []} />
            </div>
          ) : (
            <>
              {selecting && (
                <div className="sticky top-2 z-20 h-0">
                  <div className="absolute inset-x-0 -top-0.5 lg:inset-x-4 lg:top-4.5">
                    <ReminderBulkBar
                      count={selectedIds.length}
                      visibleCount={visible.length}
                      allVisibleSelected={allVisibleSelected}
                      onToggleAll={toggleAll}
                      onClear={stopPicking}
                      canAct={!isDoneView}
                      today={today}
                      lists={listOptions}
                      busy={busy}
                      snoozeOpen={bulkSnoozeOpen}
                      onSnoozeOpenChange={setBulkSnoozeOpen}
                      moveOpen={bulkMoveOpen}
                      onMoveOpenChange={setBulkMoveOpen}
                      onDone={bulkDone}
                      onSnooze={bulkSnooze}
                      onMove={bulkMove}
                      onDelete={bulkDelete}
                    />
                  </div>
                </div>
              )}
              <div className="space-y-3 lg:px-6.5 lg:pt-5">
                <ReminderFilters
                  ref={searchRef}
                  filters={{ ...urlFilters, q: qDraft }}
                  onQChange={changeQuery}
                  onChange={changeFilters}
                  busy={navigating}
                >
                  {/* A mouse picks a row by its own checkbox; a finger has no hover to find it with. */}
                  <Button
                    variant="ghost"
                    className="hidden h-10 px-3 text-[0.9375rem] pointer-coarse:inline-flex"
                    disabled={visible.length === 0}
                    onClick={() => setPicking(true)}
                  >
                    Select
                  </Button>
                </ReminderFilters>
                <p role="status" className={filtered && total > 0 ? "type-support tabular-nums" : "sr-only"}>
                  {total} {total === 1 ? "reminder" : "reminders"}
                  {filtered ? " match" : ""}
                </p>
                {showsDue && counts.overdueFromNotes >= BACKLOG_BANNER_MIN && (
                  <div
                    role="region"
                    aria-label="Overdue reminders from your notes"
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 rounded-xl border border-warning-border bg-warning-surface px-4 py-3"
                  >
                    <p className="text-[0.9375rem]">
                      <span className="font-medium tabular-nums">{counts.overdueFromNotes}</span> overdue reminders from your notes
                    </p>
                    <div className="flex items-center gap-2">
                      <Button className="h-9" disabled={busy} onClick={snoozeBacklog}>
                        Snooze them
                      </Button>
                      <Button variant="outline" className="h-9" onClick={() => changeFilters({ sources: ["notes"] })}>
                        Review
                      </Button>
                    </div>
                  </div>
                )}
              </div>

              <div className={cn("transition-opacity duration-fast", navigating && "opacity-60")}>
                {rows.length === 0 && !showLoadMore ? (
                  <EmptyState
                    art={filtered ? "telescope" : "moon"}
                    className="mt-4 min-h-60 justify-center max-lg:panel lg:mt-0"
                    headingLevel={3}
                    title={filtered ? "No reminders match" : (onlyOnCard && NOTHING_ELSE[kind]) || empty.title}
                    description={
                      filtered
                        ? "Try a different search, or clear the filters."
                        : onlyOnCard
                          ? "The one on the card above is all there is."
                          : empty.body
                    }
                    action={
                      filtered ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setQDraft("");
                            changeFilters({ q: "", kinds: [], sources: [], contact: null });
                          }}
                        >
                          Clear filters
                        </Button>
                      ) : undefined
                    }
                  />
                ) : (
                  groups.map((group, groupIndex) => {
                    const { bucket } = group;
                    const folds = bucket === "overdue" && collapseOverdue;
                    const label = bucket && groupLabel(bucket, { leadShown: nextId !== null && !filtered });
                    const count = folds ? (
                      counts.overdue - waitingFor - (nextId ? 1 : 0)
                    ) : (
                      // Only what's loaded so far; the last group may continue on the
                      // next page, so it doesn't claim to be the whole count.
                      <>
                        {group.items.length}
                        {cursor && groupIndex === groups.length - 1 ? "+" : ""}
                      </>
                    );
                    return (
                      <div key={bucket ?? "all"} className="mt-4 overflow-hidden max-lg:panel lg:mt-7 lg:first:mt-5.5">
                        {bucket && (
                          <h3 id={`bucket-${bucket}`} className={cn("mx-4 sm:mx-5 lg:mx-6.5", (!folds || overdueExpanded) && "border-b border-border/70")}>
                            {folds ? (
                              <button
                                type="button"
                                aria-expanded={overdueExpanded}
                                onClick={() => {
                                  setOverdueExpanded(!overdueExpanded);
                                  setFocusedId(null);
                                  setAnchorId(null);
                                  setSelected(new Set());
                                }}
                                className="flex min-h-11 w-full items-baseline gap-2.5 rounded-md py-2.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
                              >
                                <span className="type-section">{label}</span>
                                <span className="type-support tabular-nums">{count}</span>
                                <span aria-hidden className={cn(buttonVariants({ variant: "ghost" }), "ml-auto h-7 self-center")}>
                                  {overdueExpanded ? "Hide" : "Show"}
                                  <ChevronDown className={cn("transition-transform duration-base ease-house", overdueExpanded && "rotate-180")} />
                                </span>
                              </button>
                            ) : (
                              <span className="flex items-baseline gap-2.5 py-2.5">
                                <span className="type-section">{label}</span>
                                <span className="type-support tabular-nums">{count}</span>
                              </span>
                            )}
                          </h3>
                        )}
                        {/* A one-column grid, not a plain list: each row is focusable and
                            selectable, and a screen reader needs to hear both ("row, selected").
                            Not a listbox, whose options may not hold the row's own menu buttons. */}
                        {(!overdueClosed || bucket !== "overdue") && (
                          <ul
                            role="grid"
                            aria-multiselectable="true"
                            aria-labelledby={bucket ? `bucket-${bucket}` : undefined}
                            aria-label={bucket ? undefined : "Reminders"}
                            aria-keyshortcuts="j k ArrowDown ArrowUp x e s m # Delete Enter Escape"
                          >
                            {group.items.map((item) => (
                              <ReminderRow
                                key={item.id}
                                item={item}
                                today={today}
                                lists={listOptions}
                                listName={listNameOf(item)}
                                selected={selected.has(item.id)}
                                selecting={selecting}
                                focused={focusedRow ? focusedRow === item.id : item.id === visible[0]?.id}
                                active={detailId === item.id}
                                exiting={exiting.has(item.id)}
                                arrived={arrived.has(item.id)}
                                snoozeOpen={snoozeFor === item.id}
                                moreOpen={moreFor === item.id}
                                handlers={handlers}
                                registerRow={registerRow}
                              />
                            ))}
                          </ul>
                        )}
                      </div>
                    );
                  })
                )}
                {showLoadMore && (
                  <div ref={sentinelRef} className="flex justify-center py-4">
                    <LoadMoreButton
                      pending={loadingMore}
                      failed={loadError}
                      onClick={() => { setLoadError(false); void loadMore(); }}
                    />
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      {writing && (
        <WriteSheet
          key={writing.row.id}
          person={dayPerson({ id: writing.row.contactId ?? "", fullName: writing.row.contactName ?? "", avatarUrl: writing.row.contactPhoto })}
          intent={writing.row.title}
          open={writing.open}
          onOpenChange={(open) => setWriting((w) => w && { ...w, open })}
          onSent={() => setDealt((prev) => withMarks(prev, about(writing.row), { state: "sent", hidden: true }))}
          onUndone={() => setDealt((prev) => withMarks(prev, about(writing.row), null))}
          finalFocus={() => (writeOpener.current?.isConnected ? writeOpener.current : besideGone())}
        />
      )}

      <Sheet open={railOpen} onOpenChange={setRailOpen}>
        <SheetContent side="bottom" className="max-h-[80dvh] overflow-y-auto p-4">
          {/* Visible, so the sheet's close button has a row of its own rather than sitting
              on the first list's count. */}
          <SheetTitle className="mb-1 pr-8 text-base font-medium">Lists</SheetTitle>
          <ReminderRail views={false} counts={counts} lists={lists} target={target} onSelect={selectTarget} calendar={calendar} />
        </SheetContent>
      </Sheet>

      <Sheet
        open={detailItem !== null}
        onOpenChange={(open) => {
          if (!open) setDetailId(null);
        }}
      >
        <SheetContent side="right" showCloseButton={false} finalFocus={afterDetails} className="w-full p-0 sm:max-w-md">
          <SheetTitle className="sr-only">Reminder details</SheetTitle>
          {paneItem && (
            <ReminderDetailPane
              key={paneItem.id}
              item={paneItem}
              today={today}
              lists={listOptions}
              onClose={() => setDetailId(null)}
              onDone={doneOne}
              onReopen={reopenOne}
              onSnooze={snoozeOne}
              onDelete={deleteOne}
              snoozeOpen={paneSnoozeOpen}
              onSnoozeOpenChange={setPaneSnoozeOpen}
            />
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function withMarks<S>(marks: ReadonlyMap<string, S>, ids: string[], mark: S | null): ReadonlyMap<string, S> {
  const next = new Map(marks);
  for (const id of ids) {
    if (mark === null) next.delete(id);
    else next.set(id, mark);
  }
  return next;
}
