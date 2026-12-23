"use client";

import { tourAnchor } from "@/lib/tour/tour-anchors";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { createPortal, flushSync } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { useReducedMotionPreference } from "@/lib/use-prefers-reduced-motion";
import { useRouter, useSearchParams } from "next/navigation";
import { format } from "date-fns";
import { ChevronDown, Plus } from "lucide-react";
import { toast } from "@/lib/toast";
import {
  listContactTimelineInteractions,
  reorderSameDayInteractions,
} from "@/actions/contacts";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PROFILE_ACTION, ProfileSection } from "@/components/contacts/profile-section";
import {
  TimelineJumpMenu,
  monthKeyFromDate,
  monthLabel,
  type TimelineMonth,
} from "@/components/contacts/timeline-jump-menu";
import {
  InteractionDetailSheetLazy,
  preloadInteractionDetailSheet,
} from "@/components/contacts/interaction-detail-sheet-lazy";
import {
  LogInteractionSheetLazy,
  preloadLogInteractionSheet,
} from "@/components/contacts/log-interaction-sheet-lazy";
import {
  INTERACTION_FLIGHT_EVENT,
  type InteractionFlightDetail,
} from "@/components/contacts/interaction-flight";
import {
  REVEAL_INTERACTION_EVENT,
  type RevealInteractionDetail,
} from "@/components/contacts/reveal-interaction";
import { flashSection } from "@/components/layout/section-flash";
import { timelineDay } from "@/lib/contact-profile-view";
import { ROW_HOVER_INSET } from "@/lib/interaction";
import {
  INTERACTION_FAMILIES,
  interactionTypeFamily,
  interactionTypeIcon,
  interactionTypeLabel,
  type InteractionFamilyValue,
} from "@/lib/interaction-types";
import { EASE_HOUSE } from "@/lib/motion";
import { timelineGapLabel } from "@/lib/timeline-date";
import { useRefreshOnVisible } from "@/lib/use-refresh-on-visible";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";
import type { AiAccessDenial } from "@/lib/managed-ai-policy";

export type TimelineInteraction = {
  id: string;
  interactionType: string;
  interactionDate: Date | string;
  sameDayOrder?: number | null;
  /** `raw_notes` truncated in SQL — enough for the clamped preview and for "has notes". */
  notesPreview: string | null;
  aiSummary: string | null;
};

/** How many rows get a staggered entrance before the cascade is capped. */
const STAGGER_LIMIT = 8;
const STAGGER_STEP_MS = 30;

/**
 * Rows shown at first, and how many more "Show earlier" brings.
 *
 * This bounds the RENDER. The page loads its newest 60 rows, so the first screen never waits
 * on anything; a contact with a longer history also gets `totalCount`/`typeCounts` for the
 * whole of it, and the rest of the rows are read through `listContactTimelineInteractions`
 * the moment anything reaches past what is loaded: "Show earlier", a deep link or "recent
 * discussion" naming an older row, the month menu, a filter whose rows are older, or
 * reordering the oldest loaded day (whose siblings may not all be here). The page derives
 * `formatInteractionFrequency` and the last touch from whole-history aggregates, not from
 * this array.
 */
const FIRST_ROWS = 5;
const MORE_ROWS = 20;

type FilterValue = InteractionFamilyValue | "all";

function dayKey(d: Date | string) {
  return format(new Date(d), "yyyy-MM-dd");
}

/**
 * The line shown on the row. Three rendered lines' worth is the budget — the row clamps it —
 * so this only guards against handing the browser a whole pasted note to lay out.
 */
function preview(i: TimelineInteraction) {
  const text = (i.aiSummary || i.notesPreview || "").replace(/\s+/g, " ").trim();
  return text.length > 240 ? `${text.slice(0, 237)}…` : text || null;
}

/**
 * The line that joins one icon to the next. 17px is half an icon; with room for the date
 * column beside it, that column and its gap come first. A row's own 6px of padding is in where
 * each piece of it starts and ends: they move together.
 */
const THREAD = "absolute left-[1.0625rem] w-px bg-border sm:left-[5.5625rem]";

/** The round icon a row hangs on, and its size in px for the flight that lands on it. */
const NODE_SIZE = 34;
const NODE = "flex size-8.5 items-center justify-center rounded-full bg-muted text-ink [&_svg]:size-4";

export function ContactTimeline({
  contactId,
  contactName,
  interactions,
  totalCount,
  typeCounts,
  today,
  tz,
  hasApiKey,
  aiReason = null,
}: {
  contactId: string;
  contactName: string;
  /** Newest first; the whole history unless `totalCount` says there is more. */
  interactions: TimelineInteraction[];
  /** The whole history's size, when `interactions` is only its newest page. */
  totalCount?: number;
  /** interaction_type → count over the whole history, alongside `totalCount`. */
  typeCounts?: Record<string, number>;
  /** The viewer's day, yyyy-MM-dd, and the zone it is theirs in. */
  today: string;
  tz: string;
  hasApiKey: boolean;
  /** The AI gate's reason when `hasApiKey` is false. */
  aiReason?: AiAccessDenial | null;
}) {
  const router = useRouter();
  useRefreshOnVisible();
  const listRef = useRef<HTMLUListElement>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const [, start] = useTransition();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Warm the detail sheet's code once the profile has settled, so the first open is instant
  // even for a keyboard user who never hovers a row. Bandwidth only; nothing runs.
  useEffect(() => {
    const w = window as Window & { requestIdleCallback?: (cb: () => void) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(preloadInteractionDetailSheet);
      return () => w.cancelIdleCallback?.(id);
    }
    const t = window.setTimeout(preloadInteractionDetailSheet, 2000);
    return () => window.clearTimeout(t);
  }, []);
  const [logOpen, setLogOpen] = useState(false);
  const [filter, setFilter] = useState<FilterValue>("all");
  const [shown, setShown] = useState(FIRST_ROWS);
  /** A row that has to be on the list however far down it is: one a link named, or one just
      logged with an older date. */
  const [reach, setReach] = useState<string | null>(null);
  /** Roving-tabindex position, held by id: `useRefreshOnVisible` replaces the rows on every
      tab focus, and a numeric index would silently drift onto a different interaction. */
  const [focusId, setFocusId] = useState<string | null>(null);
  const [pendingReveal, setPendingReveal] = useState<string | null>(null);
  const [flight, setFlight] = useState<
    (InteractionFlightDetail & { to: { top: number; left: number } }) | null
  >(null);
  /** Whether there has been a flight, so its layer can stay for the last frames of one. */
  const [flew, setFlew] = useState(false);
  const reducedMotion = useReducedMotionPreference();

  /**
   * The whole history once something has asked for it, with the `interactions` it was read
   * against. A refresh (`useRefreshOnVisible`, a save) replaces `interactions`; until the
   * history is re-read, the fresh page wins for everything it covers and the older rows
   * come from the last read.
   */
  const [fullHistory, setFullHistory] = useState<{
    rows: TimelineInteraction[];
    readFor: TimelineInteraction[];
  } | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const historyInFlight = useRef<TimelineInteraction[] | null>(null);
  /** A reveal (a "recent discussion", a `?interaction=` link) that named a row older than
      the loaded page, carried out once the rest of the history arrives. */
  const revealAfterLoad = useRef<string | null>(null);
  const partial = totalCount != null && totalCount > interactions.length;
  const complete = !partial || fullHistory !== null;

  const loadFullHistory = useCallback(() => {
    if (historyInFlight.current === interactions) return;
    historyInFlight.current = interactions;
    const readFor = interactions;
    setLoadingHistory(true);
    listContactTimelineInteractions(contactId)
      .then((rows) => {
        if (historyInFlight.current !== readFor) return;
        setFullHistory({ rows, readFor });
        const reveal = revealAfterLoad.current;
        revealAfterLoad.current = null;
        if (reveal && rows.some((i) => i.id === reveal)) {
          setFilter("all");
          setReach(reveal);
          setPendingReveal(reveal);
        }
      })
      .catch((err) => {
        toast.error(friendlyError(err, "Couldn’t load the older interactions — try again?"));
      })
      .finally(() => {
        if (historyInFlight.current === readFor) {
          historyInFlight.current = null;
          setLoadingHistory(false);
        }
      });
  }, [contactId, interactions]);

  // A refresh arrived after the history was read: read it again, so a row deleted or
  // re-dated elsewhere does not linger.
  useEffect(() => {
    if (partial && fullHistory && fullHistory.readFor !== interactions) loadFullHistory();
  }, [partial, fullHistory, interactions, loadFullHistory]);

  const rows = useMemo(() => {
    if (!partial || !fullHistory) return interactions;
    if (fullHistory.readFor === interactions) return fullHistory.rows;
    const fresh = new Set(interactions.map((i) => i.id));
    const oldest = Math.min(...interactions.map((i) => new Date(i.interactionDate).getTime()));
    return [
      ...interactions,
      ...fullHistory.rows.filter(
        (i) => !fresh.has(i.id) && new Date(i.interactionDate).getTime() < oldest
      ),
    ];
  }, [partial, fullHistory, interactions]);

  const sorted = useMemo(() => {
    return [...rows].sort((a, b) => {
      const da = new Date(a.interactionDate).getTime();
      const db = new Date(b.interactionDate).getTime();
      if (db !== da) return db - da;
      return (a.sameDayOrder ?? 0) - (b.sameDayOrder ?? 0);
    });
  }, [rows]);

  /** Counts come from the whole history, so the chips never offer an empty filter. */
  const familyCounts = useMemo(() => {
    const map = new Map<InteractionFamilyValue, number>();
    if (!complete && typeCounts) {
      for (const [type, n] of Object.entries(typeCounts)) {
        const f = interactionTypeFamily(type);
        map.set(f, (map.get(f) ?? 0) + n);
      }
      return map;
    }
    for (const i of sorted) {
      const f = interactionTypeFamily(i.interactionType);
      map.set(f, (map.get(f) ?? 0) + 1);
    }
    return map;
  }, [sorted, complete, typeCounts]);
  const allCount = complete ? sorted.length : (totalCount ?? sorted.length);

  const filtered = useMemo(
    () =>
      filter === "all"
        ? sorted
        : sorted.filter((i) => interactionTypeFamily(i.interactionType) === filter),
    [sorted, filter]
  );

  const limit = Math.max(shown, reach ? filtered.findIndex((i) => i.id === reach) + 1 : 0);
  const visible = useMemo(() => filtered.slice(0, limit), [filtered, limit]);
  // Against the whole history: rows not loaded yet are still "older".
  const filteredTotal = complete
    ? filtered.length
    : filter === "all"
      ? allCount
      : (familyCounts.get(filter) ?? filtered.length);
  const hiddenCount = Math.max(0, filteredTotal - visible.length);

  // More asked for than is loaded, or a row that isn't, while the server has older ones.
  const needsHistory =
    !complete &&
    (filtered.length < Math.min(limit, filteredTotal) ||
      (reach !== null && !sorted.some((i) => i.id === reach)));
  useEffect(() => {
    if (needsHistory) loadFullHistory();
  }, [needsHistory, loadFullHistory]);

  const months = useMemo(() => {
    const byKey = new Map<string, TimelineMonth>();
    for (const i of filtered) {
      const key = monthKeyFromDate(i.interactionDate);
      if (!byKey.has(key)) byKey.set(key, { key, label: monthLabel(i.interactionDate), firstId: i.id });
    }
    return [...byKey.values()];
  }, [filtered]);

  /** "Recent discussions" can name a row the filter or the window is currently hiding. */
  useEffect(() => {
    function onReveal(event: Event) {
      const id = (event as CustomEvent<RevealInteractionDetail>).detail?.interactionId;
      if (!id) return;
      if (!sorted.some((i) => i.id === id)) {
        // Possibly older than the loaded page: read the rest, then reveal it from there.
        if (!complete) {
          revealAfterLoad.current = id;
          loadFullHistory();
        }
        return;
      }
      // Already rendered: the caller's own smooth scroll has it, and starting a second one
      // here only makes the two fight. This path exists for the rows it CANNOT reach.
      if (document.getElementById(`interaction-${id}`)) return;
      setFilter("all");
      setReach(id);
      setPendingReveal(id);
    }
    window.addEventListener(REVEAL_INTERACTION_EVENT, onReveal);
    return () => window.removeEventListener(REVEAL_INTERACTION_EVENT, onReveal);
  }, [sorted, complete, loadFullHistory]);


  /**
   * A `?interaction=<id>` link — a chat citation's "Open in profile", today — reveals the same
   * way a same-page "recent discussion" click does. Read once per landing rather than kept in
   * sync with the URL: the id is only ever meant to act on arrival, and a stale one left in the
   * address bar after the person has scrolled elsewhere must not re-fire on an unrelated update.
   */
  const dest = useSearchParams().get("interaction");
  const revealedFromUrl = useRef(false);
  useEffect(() => {
    if (!dest || revealedFromUrl.current || !sorted.some((i) => i.id === dest)) return;
    revealedFromUrl.current = true;
    setFilter("all");
    setReach(dest);
    setPendingReveal(dest);
  }, [dest, sorted]);
  // Possibly older than the loaded page: read the rest, and reveal it from there.
  useEffect(() => {
    if (!dest || revealedFromUrl.current || complete) return;
    if (sorted.some((i) => i.id === dest)) return;
    revealedFromUrl.current = true;
    revealAfterLoad.current = dest;
    loadFullHistory();
  }, [dest, sorted, complete, loadFullHistory]);

  /**
   * A just-logged interaction flies from the button that saved it onto its node on the thread.
   *
   * The row is not on screen yet when the event fires — `router.refresh()` is still in flight —
   * so this waits a few frames for it, and falls back to the head of the thread if it never
   * arrives (a backdated entry outside the window, or a refresh that failed). Better a flight
   * that lands somewhere honest than none at all.
   */
  useEffect(() => {
    function onFlight(event: Event) {
      const detail = (event as CustomEvent<InteractionFlightDetail>).detail;
      if (!detail) return;

      // Clear anything that could be hiding the new row before we go looking for it.
      setFilter("all");
      if (detail.interactionId) setReach(detail.interactionId);

      let tries = 0;
      const settle = () => {
        tries += 1;
        const row = detail.interactionId
          ? rowRefs.current.get(detail.interactionId)
          : undefined;
        const node =
          row?.querySelector<HTMLElement>("[data-node]") ??
          listRef.current?.querySelector<HTMLElement>("[data-node]");

        if (!node && tries < 24) {
          window.setTimeout(settle, 40);
          return;
        }
        if (!node) return;

        const r = node.getBoundingClientRect();
        if (reducedMotion) {
          // Keep the signal, drop the motion — the same trade the rest of the app makes.
          if (detail.interactionId) flashSection(`interaction-${detail.interactionId}`);
          return;
        }
        setFlew(true);
        setFlight({ ...detail, to: { top: r.top, left: r.left } });
      };
      window.setTimeout(settle, 40);
    }

    window.addEventListener(INTERACTION_FLIGHT_EVENT, onFlight);
    return () => window.removeEventListener(INTERACTION_FLIGHT_EVENT, onFlight);
  }, [reducedMotion]);

  /**
   * The flight always ends, whether or not its animation does.
   *
   * `onAnimationComplete` never fires if the document stops painting mid-flight — switch tabs
   * during the 660ms and rAF stops — and the disc would then hang over the page until the next
   * navigation. This is the floor: land it, flash the row, and clear.
   */
  useEffect(() => {
    if (!flight) return;
    const timer = window.setTimeout(() => {
      if (flight.interactionId) flashSection(`interaction-${flight.interactionId}`);
      setFlight(null);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [flight]);

  useEffect(() => {
    if (!pendingReveal) return;
    const el = rowRefs.current.get(pendingReveal);
    if (!el) return;
    // Instant, not smooth. This runs in the same commit that cleared the filter and expanded
    // the window, so the list is re-flowing underneath a smooth scroll — which loses the race
    // and leaves the row off screen. The row was hidden a moment ago, so there is no continuity
    // to preserve here anyway; the flash glow is what says "this one".
    el.scrollIntoView({ block: "center" });
    setFocusId(pendingReveal);
    setPendingReveal(null);
  }, [pendingReveal, visible]);

  /** Puts a loaded row on the list, however far down, and never takes any off it. */
  function keepOnList(id: string) {
    setShown((n) => Math.max(n, limit));
    setReach(id);
  }

  /** The next rows, with a keyboard's place moved to the first of them. */
  function showEarlier() {
    const next = filtered[limit]?.id;
    flushSync(() => setShown(limit + MORE_ROWS));
    // Also a retry after a failed read; a no-op when complete.
    if (needsHistory) loadFullHistory();
    if (next) {
      setFocusId(next);
      rowRefs.current.get(next)?.focus({ preventScroll: true });
    }
  }

  /**
   * Same-day siblings of `id`, in display order — the basis for the reorder controls.
   *
   * Reads the FULL history, never the filtered view: `reorderSameDayInteractions` rejects any
   * payload that is not exactly the day's complete set, so a filtered subset would throw.
   */
  function sameDaySiblings(id: string) {
    const target = sorted.find((x) => x.id === id);
    if (!target) return { list: [] as TimelineInteraction[], index: -1 };
    const key = dayKey(target.interactionDate);
    const list = sorted.filter((x) => dayKey(x.interactionDate) === key);
    return { list, index: list.findIndex((x) => x.id === id) };
  }

  function move(id: string, direction: -1 | 1) {
    const { list, index } = sameDaySiblings(id);
    const j = index + direction;
    if (index < 0 || !list[j]) return;

    // Moving down can take it past the last row shown, which would close the sheet it is open in.
    keepOnList(id);
    const ordered = list.map((x) => x.id);
    [ordered[index], ordered[j]] = [ordered[j], ordered[index]];

    start(async () => {
      try {
        await reorderSameDayInteractions(
          contactId,
          dayKey(list[index].interactionDate),
          ordered
        );
        router.refresh();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t reorder that — try again?"));
      }
    });
  }

  /**
   * A row the filter or a refresh has taken off the list must not stay open behind the sheet.
   *
   * Derived here rather than reconciled in an effect, so it holds for every cause at once — a
   * filter change, a deletion arriving through `useRefreshOnVisible`, anything. `canStep` reads
   * from its place in the list, so a selection that is off it makes both directions false and the detail
   * sheet drops its entire stepper block, stranding the reader inside an interaction with no way
   * forward, no way back, and no explanation.
   */
  const openId =
    selectedId && visible.some((i) => i.id === selectedId) ? selectedId : null;

  const selectedSiblings = openId
    ? sameDaySiblings(openId)
    : { list: [], index: -1 };
  // The oldest loaded day may continue in rows not read yet, and a reorder has to send the
  // day's complete set — so on that day, reordering waits for the rest of the history.
  const oldestLoadedDay =
    !complete && sorted.length ? dayKey(sorted[sorted.length - 1].interactionDate) : null;
  const siblingsIncomplete =
    oldestLoadedDay !== null &&
    selectedSiblings.list.length > 0 &&
    dayKey(selectedSiblings.list[0].interactionDate) === oldestLoadedDay;
  useEffect(() => {
    if (siblingsIncomplete) loadFullHistory();
  }, [siblingsIncomplete, loadFullHistory]);

  // Position within everything the filter lets through: stepping past the last row shown brings
  // the next one onto the thread behind the sheet. -1 is newer, 1 is older — the direction the
  // eye moves on the thread.
  const selectedIndex = openId ? filtered.findIndex((x) => x.id === openId) : -1;

  const focusRow = useCallback((id: string) => {
    setFocusId(id);
    rowRefs.current.get(id)?.focus();
  }, []);

  /** The single tab stop: wherever the reader last was, else the open row, else the top. */
  const rovingId =
    (focusId && visible.some((i) => i.id === focusId) && focusId) ||
    openId ||
    visible[0]?.id ||
    null;

  function onListKeyDown(event: React.KeyboardEvent<HTMLUListElement>) {
    const handled = ["ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp"];
    if (!handled.includes(event.key) || visible.length === 0) return;

    // Resolved from the DOM first so two quick presses advance twice, even before the first
    // smooth scroll has settled and state has caught up.
    const activeRow = (document.activeElement as HTMLElement | null)?.closest?.(
      "[data-interaction-id]"
    );
    const activeRowId = activeRow?.getAttribute("data-interaction-id") ?? focusId;
    const index = Math.max(
      0,
      visible.findIndex((i) => i.id === activeRowId)
    );

    const months = visible.map((i) => monthKeyFromDate(i.interactionDate));
    let next = index;

    if (event.key === "ArrowDown") next = Math.min(visible.length - 1, index + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, index - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = visible.length - 1;
    else if (event.key === "PageDown") {
      const found = months.findIndex((m, k) => k > index && m !== months[index]);
      next = found === -1 ? visible.length - 1 : found;
    } else {
      // Up to the top of this month; if already there, to the top of the one above.
      let startOfMonth = index;
      while (startOfMonth > 0 && months[startOfMonth - 1] === months[index]) startOfMonth -= 1;
      if (startOfMonth === index && index > 0) {
        const previousMonth = months[index - 1];
        let k = index - 1;
        while (k > 0 && months[k - 1] === previousMonth) k -= 1;
        next = k;
      } else {
        next = startOfMonth;
      }
    }

    // Without this the page scrolls natively AND `.focus()` scrolls, which reads as the list
    // jumping twice.
    event.preventDefault();
    focusRow(visible[next].id);
  }

  const filterChips: Array<{ value: FilterValue; label: string; count: number; hint?: string }> = [
    { value: "all", label: "All", count: allCount },
    ...INTERACTION_FAMILIES.filter((f) => (familyCounts.get(f.value) ?? 0) > 0).map((f) => ({
      value: f.value,
      label: f.label,
      count: familyCounts.get(f.value) ?? 0,
      hint: f.hint,
    })),
  ];
  // Tools for a long history: out of the way until someone goes past its first few rows.
  const showTools = allCount > FIRST_ROWS && (limit > FIRST_ROWS || filter !== "all");

  const logButton = (label: string, className: string, anchored: boolean) => (
    <button
      type="button"
      className={className}
      onPointerEnter={preloadLogInteractionSheet}
      onFocus={preloadLogInteractionSheet}
      onClick={() => setLogOpen(true)}
      {...(anchored ? tourAnchor("contact.log-interaction") : {})}
    >
      {label} <Plus aria-hidden />
    </button>
  );

  return (
    <ProfileSection id="interaction-timeline" title="Timeline" action={logButton("Log interaction", PROFILE_ACTION, true)}>
      {sorted.length === 0 ? (
        <EmptyState
          art="moon"
          artSize={48}
          headingLevel={3}
          className="py-8"
          title="Nothing logged yet"
          description="Every meeting, intro and run-in you record shows up here."
          action={logButton("Log your first interaction", PROFILE_ACTION, false)}
        />
      ) : (
        <>
          {showTools ? (
            <div className="mb-4 flex items-start justify-between gap-3">
              <div role="group" aria-label="Filter the timeline by kind" className="flex flex-wrap items-center gap-1.5">
                {filterChips.length > 2 &&
                  filterChips.map((chip) => {
                    const on = filter === chip.value;
                    return (
                      <button
                        key={chip.value}
                        type="button"
                        aria-pressed={on}
                        title={chip.hint}
                        onClick={() => setFilter(on ? "all" : chip.value)}
                        className={cn(
                          "tap-target relative inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-sm outline-none",
                          "transition-colors duration-fast ease-house focus-visible:ring-3 focus-visible:ring-ring/50",
                          on ? "border-ink/25 bg-muted text-ink" : "border-border text-muted-foreground hover:text-ink"
                        )}
                      >
                        {chip.label}
                        <span className="text-muted-foreground tabular-nums">{chip.count}</span>
                      </button>
                    );
                  })}
              </div>
              <TimelineJumpMenu
                months={months}
                onOpen={() => {
                  if (!complete) loadFullHistory();
                }}
                onSelect={(month) => {
                  flushSync(() => {
                    keepOnList(month.firstId);
                    setPendingReveal(month.firstId);
                  });
                  rowRefs.current.get(month.firstId)?.focus({ preventScroll: true });
                }}
              />
            </div>
          ) : null}

          {visible.length === 0 && loadingHistory ? (
            <p className="py-6 text-base text-muted-foreground">Loading older interactions…</p>
          ) : visible.length === 0 ? (
            <div className="flex flex-col items-start gap-3 py-6">
              <p className="text-base text-muted-foreground">Nothing of that kind yet</p>
              <Button type="button" size="sm" variant="outline" onClick={() => setFilter("all")}>
                Show everything
              </Button>
            </div>
          ) : (
            <ul ref={listRef} onKeyDown={onListKeyDown} aria-keyshortcuts="ArrowUp ArrowDown Home End PageUp PageDown">
              {visible.map((i, index) => {
                const Icon = interactionTypeIcon(i.interactionType);
                const type = interactionTypeLabel(i.interactionType);
                const text = preview(i);
                const selected = openId === i.id;
                const when = new Date(i.interactionDate);
                const day = timelineDay(when, { today, tz });
                const above = visible[index - 1];
                const yearAbove = above ? timelineDay(above.interactionDate, { today, tz }).year : today.slice(0, 4);
                const between = [
                  above ? timelineGapLabel(i.interactionDate, above.interactionDate) : null,
                  day.year !== yearAbove ? day.year : null,
                ].filter(Boolean);
                const last = index === visible.length - 1;

                return (
                  <li
                    key={i.id}
                    id={`interaction-${i.id}`}
                    className="reveal-mount scroll-mt-24"
                    style={{ "--reveal-delay": `${index < STAGGER_LIMIT ? index * STAGGER_STEP_MS : 0}ms` } as React.CSSProperties}
                  >
                    {between.length > 0 && (
                      <p className="type-support relative pt-1 pb-3 pl-[2.875rem] sm:pl-[7.375rem]">
                        <span aria-hidden className={cn(THREAD, "top-1.5 -bottom-1.5", !above && "hidden")} />
                        {between.join(", ")}
                      </p>
                    )}
                    <div className={cn("relative", !last && "pb-3.5")}>
                      {!last && <span aria-hidden className={cn(THREAD, "top-10 -bottom-1.5")} />}
                      <button
                        type="button"
                        data-interaction-id={i.id}
                        ref={(el) => {
                          if (el) rowRefs.current.set(i.id, el);
                          else rowRefs.current.delete(i.id);
                        }}
                        tabIndex={rovingId === i.id ? 0 : -1}
                        onFocus={() => {
                          setFocusId(i.id);
                          preloadInteractionDetailSheet();
                        }}
                        onPointerEnter={preloadInteractionDetailSheet}
                        onClick={() => setSelectedId(i.id)}
                        aria-expanded={selected}
                        className={cn(
                          "relative -mx-2 grid w-[calc(100%+1rem)] cursor-pointer grid-cols-[2.125rem_minmax(0,1fr)] gap-x-3 px-2 py-1.5 text-left sm:grid-cols-[3.75rem_2.125rem_minmax(0,1fr)]",
                          ROW_HOVER_INSET,
                          selected && "bg-muted/60"
                        )}
                      >
                        <time
                          dateTime={when.toISOString()}
                          title={day.full}
                          className="type-support col-start-2 row-start-1 pt-1.5 tabular-nums sm:col-start-1 sm:pt-0 sm:leading-8.5"
                        >
                          {day.label}
                        </time>
                        <span data-node title={type} className={cn(NODE, "col-start-1 row-start-1 sm:col-start-2")}>
                          <Icon aria-hidden />
                        </span>
                        <span className="col-start-2 row-start-2 line-clamp-3 text-base sm:col-start-3 sm:row-start-1 sm:py-1.25">
                          {text ? (
                            <>
                              <span className="sr-only">{type}: </span>
                              {text}
                            </>
                          ) : (
                            type
                          )}
                        </span>
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {hiddenCount > 0 && visible.length > 0 ? (
            <button type="button" className={cn(PROFILE_ACTION, "mt-1")} disabled={loadingHistory && needsHistory} onClick={showEarlier}>
              {loadingHistory && needsHistory ? (
                "Loading older interactions…"
              ) : (
                <>
                  Show earlier <ChevronDown aria-hidden />
                </>
              )}
            </button>
          ) : null}
        </>
      )}

      <InteractionDetailSheetLazy
        interactionId={openId}
        preview={openId ? (visible.find((x) => x.id === openId) ?? null) : null}
        canReorder={{
          // Reordering writes the whole day at once, so it is only offered on the unfiltered
          // list — under a filter the sibling being swapped with is often not on screen, and
          // the arrows would appear to do nothing.
          up: filter === "all" && !siblingsIncomplete && selectedSiblings.index > 0,
          down:
            filter === "all" &&
            !siblingsIncomplete &&
            selectedSiblings.index >= 0 &&
            selectedSiblings.index < selectedSiblings.list.length - 1,
        }}
        onReorder={(direction) => openId && move(openId, direction)}
        canStep={{
          newer: selectedIndex > 0,
          older: selectedIndex >= 0 && selectedIndex < filtered.length - 1,
        }}
        onStep={(direction) => {
          const next = filtered[selectedIndex + direction];
          // Read ahead, so the last loaded row is not where a longer history seems to end.
          if (!complete && selectedIndex + direction >= filtered.length - 3) loadFullHistory();
          if (next) {
            keepOnList(next.id);
            setSelectedId(next.id);
            // Keeps the roving tab stop with the reader: on close, focus returns to the row
            // they ended on rather than the one they originally clicked.
            setFocusId(next.id);
          }
        }}
        onOpenChange={(open) => {
          if (open) return;
          const closing = openId;
          setSelectedId(null);
          if (closing) {
            setTimeout(() => rowRefs.current.get(closing)?.focus(), 0);
          }
        }}
      />

      {/*
        The flight itself: the type you picked, drawn as the node it is about to become,
        arcing from the button to its place on the thread.

        `x`/`y` transforms rather than `top`/`left` so the browser can composite it, and a
        three-stop keyframe rather than a straight line — a lift before the fall is what makes
        it read as something being placed rather than something sliding.

        On the body: its place is measured from the window, and in some browsers `fixed` inside
        a container-query box is measured from the box.
      */}
      {flew &&
        createPortal(
          <AnimatePresence>
            {flight ? (
              <motion.span
                key="interaction-flight"
                aria-hidden
                className={cn(
                  NODE,
                  "pointer-events-none fixed z-[60] shadow-lg"
                )}
                style={{
                  top: flight.from.top,
                  left: flight.from.left,
                  width: flight.from.height,
                  height: flight.from.height,
                }}
                initial={{ x: 0, y: 0, scale: 1, opacity: 0 }}
                animate={{
                  x: [0, (flight.to.left - flight.from.left) * 0.6, flight.to.left - flight.from.left],
                  y: [
                    0,
                    (flight.to.top - flight.from.top) * 0.25 - 56,
                    flight.to.top - flight.from.top,
                  ],
                  scale: [0.9, 0.72, NODE_SIZE / flight.from.height],
                  opacity: [0, 1, 1],
                }}
                exit={{ opacity: 0, scale: NODE_SIZE / flight.from.height }}
                transition={{ duration: 0.66, ease: EASE_HOUSE, times: [0, 0.55, 1] }}
                onAnimationComplete={() => {
                  if (flight.interactionId) {
                    flashSection(`interaction-${flight.interactionId}`);
                  }
                  setFlight(null);
                }}
              >
                {(() => {
                  const Icon = interactionTypeIcon(flight.interactionType);
                  return <Icon />;
                })()}
              </motion.span>
            ) : null}
          </AnimatePresence>,
          document.body
        )}

      <LogInteractionSheetLazy
        contactId={contactId}
        contactName={contactName}
        hasApiKey={hasApiKey}
        aiReason={aiReason}
        open={logOpen}
        onOpenChange={setLogOpen}
      />
    </ProfileSection>
  );
}
