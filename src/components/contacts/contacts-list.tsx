"use client";

import { formatDay } from "@/lib/dates";
import { tourAnchor } from "@/lib/tour/tour-anchors";
import { emitTourEvent } from "@/lib/tour/tour-events";
import { examplePerson } from "@/lib/onboarding-examples/cast";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { CalendarClock, Trash2, Users } from "lucide-react";
import { DUR_MS } from "@/lib/motion";
import { toast } from "@/lib/toast";
import { deleteContact, listContactsPage } from "@/actions/contacts";
import { CONTACTS_PAGE_SIZE, type ContactSort, type ContactsSearchEnrichment, type ContactsPage } from "@/lib/contacts-page";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { CompanyRoleLine } from "@/components/contacts/company-role-line";
import { ContactAvatarPreview } from "@/components/contacts/contact-preview-card";
import { ClosenessTierBadge } from "@/components/dashboard/closeness-tier-badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { LoadMoreButton } from "@/components/ui/load-more-button";
import { mergeSearchEnrichment } from "@/lib/contacts-search-merge";
import { EmptyState } from "@/components/ui/empty-state";
import { ClearContactFiltersContext } from "@/components/contacts/contacts-filters";
import { EasyFollowUp } from "@/components/follow-up/easy-follow-up";
import { FollowUpDraftSheetLazy } from "@/components/follow-up/follow-up-draft-sheet-lazy";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Popover,
  PopoverContent,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
} from "@/components/ui/tooltip";
import {
  closenessPercentChipClass,
  closenessTierChipClass,
} from "@/lib/closeness";
import { buildLinkedInUrl } from "@/lib/outreach-channels";
import { ExampleTag } from "@/components/onboarding/example-tag";
import { ContactName } from "@/components/contacts/contact-name";
import { openNameGuess } from "@/lib/contact-name-guess";
import { isTourExampleSource } from "@/lib/onboarding-examples/marker";
import { cn } from "@/lib/utils";
import { lastInTouchLabel } from "@/lib/relative-date";
import { LIST_INTENT_DELAY_MS, useIntentPrefetchHandlers } from "@/lib/intent-prefetch";
import {
  markImportPersonSeen,
  useImportPeopleSeen,
} from "@/lib/import-highlight-seen";
import { CONTACT_DELETE_EXPLAINER } from "@/lib/contact-delete-copy";
import { TOAST_COPY } from "@/lib/toast-copy";
import {
  AVATARS_UPDATED_EVENT,
  type AvatarsUpdatedDetail,
} from "@/components/contacts/avatar-backfill";

export type ContactListItem = {
  id: string;
  fullName: string;
  firstName: string | null;
  lastName?: string | null;
  preferredName: string | null;
  title: string | null;
  company: string | null;
  school: string | null;
  location: string | null;
  linkedinUrl: string | null;
  profileImageUrl?: string | null;
  /** True when the avatar route has a LinkedIn URL or email it could still resolve from. */
  canResolveAvatar?: boolean;
  relationshipScore: number;
  closeness?: number;
  closenessTier?: "inner" | "mid" | "outer";
  /** `contacts.source`; only read for the guided tour's "Example" chip. */
  source?: string | null;
  priorityLevel: number;
  nextFollowUpAt?: string | Date | null;
  lastInteractionAt?: string | Date | null;
  tags: string[];
  matchReason?: string | null;
  /** One of the people the import in `?importId=` added — marked until it has been seen. */
  fromImport?: boolean;
};

const ALPHABET = [
  "#",
  ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split(""),
] as const;

function lastNameOf(c: ContactListItem) {
  const fromField = c.lastName?.trim();
  if (fromField) return fromField;
  const parts = c.fullName.trim().split(/\s+/).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1] : parts[0] || "";
}

function letterOf(lastName: string) {
  const ch = lastName.charAt(0).toLocaleUpperCase();
  return /[A-Z]/.test(ch) ? ch : "#";
}

function detailLine(school: string | null, location: string | null) {
  return [school, location].filter(Boolean).join(" · ");
}

function isOverdue(nextFollowUpAt?: string | Date | null) {
  if (!nextFollowUpAt) return false;
  const due = new Date(nextFollowUpAt);
  if (Number.isNaN(due.getTime())) return false;
  return due <= new Date();
}

function dueLabel(nextFollowUpAt?: string | Date | null) {
  if (!nextFollowUpAt) return null;
  try {
    return formatDay(nextFollowUpAt);
  } catch {
    return null;
  }
}

function lastTouchLabel(lastInteractionAt?: string | Date | null) {
  if (!lastInteractionAt) return null;
  const d = new Date(lastInteractionAt);
  if (Number.isNaN(d.getTime())) return null;
  return lastInTouchLabel(d);
}

function overdueFollowUpLabel(nextFollowUpAt?: string | Date | null) {
  if (!nextFollowUpAt) return null;
  const d = new Date(nextFollowUpAt);
  if (Number.isNaN(d.getTime())) return null;
  const now = new Date();
  if (d > now) return null;
  const days = Math.max(
    1,
    Math.floor((now.getTime() - d.getTime()) / (1000 * 60 * 60 * 24))
  );
  return `Overdue ${days} day${days === 1 ? "" : "s"}`;
}

const TIER_TOOLTIP: Record<"inner" | "mid" | "outer", string> = {
  inner: "Inner orbit",
  mid: "Mid orbit",
  outer: "Outer orbit",
};

export type ContactsListFilters = {
  q?: string;
  company?: string;
  minScore?: number;
  followUp?: "due";
  /** Days since the last logged interaction — see `parseQuietDays`. */
  quiet?: number;
  sort?: ContactSort;
  letter?: string;
  tag?: string;
  school?: string;
  /** Narrows the list to one import's people — see `/contacts/page.tsx`'s banner. */
  importId?: string;
};

/**
 * Enrichments that have already landed, by the promise that carried them. Back (and Forward)
 * replays a page from the router cache with the very same props, so a list mounting with an
 * enrichment it has seen resolve paints the final page at once instead of showing the lexical
 * order for a frame. Weak, so a page the router drops takes its entry with it. `null` = it
 * failed (the fallback runs again).
 */
const settledEnrichments = new WeakMap<object, ContactsSearchEnrichment | null>();

/** The one-shot page (the fallback) in the shape the enrichment has. */
function enrichmentFromPage(page: ContactsPage): ContactsSearchEnrichment {
  const matchReasons: Record<string, string> = {};
  for (const item of page.items) if (item.matchReason) matchReasons[item.id] = item.matchReason;
  return {
    total: page.total ?? page.items.length,
    order: page.items.map((i) => i.id),
    rows: page.items,
    matchReasons,
    nextCursor: page.nextCursor,
  };
}

/** Whether anything narrows the list. `letter` and `sort` don't: they only move or reorder it. */
/**
 * Its own component so that only this button reads the filters' context: read in the list
 * itself, every keystroke in the search box would re-render all the rows.
 */
function ClearFiltersAction() {
  const clearFilters = useContext(ClearContactFiltersContext);
  return clearFilters ? (
    <Button variant="outline" size="sm" onClick={clearFilters}>
      Clear filters
    </Button>
  ) : (
    <Link href="/contacts" className={buttonVariants({ variant: "outline", size: "sm" })}>
      Clear filters
    </Link>
  );
}

function hasActiveFilters(f: ContactsListFilters) {
  return Boolean(
    f.q?.trim() ||
      f.company?.trim() ||
      f.minScore ||
      f.followUp ||
      f.quiet ||
      f.tag?.trim() ||
      f.school?.trim() ||
      f.importId?.trim()
  );
}

export function ContactsList({
  initialItems,
  initialCursor,
  total,
  filters,
  availableLetters: serverLetters,
  activeLetter: seekLetter,
  enrichment = null,
}: {
  initialItems: ContactListItem[];
  initialCursor: string | null;
  total: number | null;
  filters: ContactsListFilters;
  availableLetters: string[];
  activeLetter: string | null;
  /**
   * Set when `initialItems` are a search's literal matches only, or where there are none the
   * people ranked first (`listContactsPage`'s `search: "lexical"`). Resolves, in the same
   * response stream, to the rest of the search: the exact total, the matches found by meaning or
   * work history, their labels and the final order. Null if it failed, and then this list asks
   * the one-shot search itself.
   */
  enrichment?: Promise<ContactsSearchEnrichment | null> | null;
}) {
  // An enrichment already seen to resolve (a Back to this search): start from the final page.
  const landed = enrichment ? settledEnrichments.get(enrichment) : undefined;
  const [contacts, setContacts] = useState(() =>
    landed ? mergeSearchEnrichment(initialItems, landed, 0) : initialItems
  );
  const [cursor, setCursor] = useState(() => (landed?.order ? landed.nextCursor : initialCursor));
  // The exact total, from the enrichment; the server's `total` is null until it lands.
  const [searchTotal, setSearchTotal] = useState<number | null>(() => landed?.total ?? null);
  // The enrichment is still out. "Load more" waits for it (the cursor on screen belongs to the
  // literal page, and the final page may replace it) instead of being switched off.
  const [enriching, setEnriching] = useState(() => enrichment !== null && !landed);
  // What is on screen is the final page of this search (or there is nothing to enrich).
  const [showingFinal, setShowingFinal] = useState(() => enrichment === null || Boolean(landed));
  const queuedLoad = useRef(false);
  const listRef = useRef<HTMLUListElement>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [exitingId, setExitingId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [draftContact, setDraftContact] = useState<{ id: string; name: string } | null>(null);
  const [activeTip, setActiveTip] = useState<ActiveClosenessTooltip | null>(null);
  const [activeFollowUp, setActiveFollowUp] = useState<ActiveFollowUpPopover | null>(null);
  const tipTimerRef = useRef<number | null>(null);
  const tooltipId = useId();
  const followUpPopoverId = useId();
  const [activeLetter, setActiveLetter] = useState<string | null>(seekLetter);
  const [pending, start] = useTransition();
  const router = useRouter();
  const exitTimer = useRef<number | null>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  // The import this list was opened from ("Meet your N new people"), whose new people are
  // marked until each one is hovered, focused or opened.
  const importKey = filters.importId?.trim() ?? "";
  const importSeen = useImportPeopleSeen(importKey);

  // Resync when the server sends a different first page — a filter change, or a refresh
  // after a mutation. Adjusted during render rather than in an effect: React re-runs the
  // component immediately without committing the stale list, where an effect would paint
  // the old rows first and then replace them.
  //
  // Compared by identity, not by joining every row into a signature string — that string
  // was rebuilt on every render over the entire network.
  const [syncedFrom, setSyncedFrom] = useState(initialItems);
  if (syncedFrom !== initialItems) {
    setSyncedFrom(initialItems);
    const settled = enrichment ? settledEnrichments.get(enrichment) : undefined;
    if (settled) {
      // A replayed page whose enrichment already landed: straight to the final page.
      setContacts(mergeSearchEnrichment(initialItems, settled, 0));
      setCursor(settled.order ? settled.nextCursor : initialCursor);
      setSearchTotal(settled.total);
      setEnriching(false);
      setShowingFinal(true);
    } else if (enrichment && showingFinal) {
      // The same search again (a refresh after a write): keep the final list up until the new
      // one lands, rather than dropping back to the literal order for a moment. The new
      // literal rows are folded in with it (`applyEnrichment` passes them along).
      setEnriching(true);
    } else {
      setContacts(initialItems);
      setCursor(initialCursor);
      setSearchTotal(null);
      setEnriching(enrichment !== null);
      setShowingFinal(enrichment === null);
    }
    setLoadError(false);
    setExitingId(null);
  }

  /**
   * How many rows from the top must not move: through the one under the pointer or holding
   * focus, and — once the page has been scrolled — through the last one in view. The final
   * order is applied to the rest; nothing shuffles under a hand.
   */
  const heldRowCount = () => {
    const root = listRef.current;
    if (!root) return 0;
    const rows = Array.from(root.querySelectorAll<HTMLElement>("[data-contact-id]"));
    let held = 0;
    const anchor =
      root.querySelector<HTMLElement>("[data-contact-id]:hover") ??
      (document.activeElement instanceof HTMLElement
        ? document.activeElement.closest<HTMLElement>("[data-contact-id]")
        : null);
    if (anchor && root.contains(anchor)) held = rows.indexOf(anchor) + 1;
    if (window.scrollY > 24) {
      const visible = rows.filter((r) => r.getBoundingClientRect().top < window.innerHeight).length;
      held = Math.max(held, visible);
    }
    return held;
  };

  useEffect(() => {
    return () => {
      if (exitTimer.current) window.clearTimeout(exitTimer.current);
      if (tipTimerRef.current !== null) window.clearTimeout(tipTimerRef.current);
    };
  }, []);

  const showTip = useCallback((el: HTMLElement, tierHint: string, immediate?: boolean) => {
    if (tipTimerRef.current !== null) {
      window.clearTimeout(tipTimerRef.current);
      tipTimerRef.current = null;
    }
    if (immediate) {
      setActiveTip({ el, tierHint });
      return;
    }
    tipTimerRef.current = window.setTimeout(() => {
      tipTimerRef.current = null;
      setActiveTip({ el, tierHint });
    }, 300);
  }, []);

  const hideTip = useCallback((el?: HTMLElement) => {
    if (tipTimerRef.current !== null) {
      window.clearTimeout(tipTimerRef.current);
      tipTimerRef.current = null;
    }
    setActiveTip((prev) => (!el || prev?.el === el ? null : prev));
  }, []);

  const toggleFollowUp = useCallback((next: ActiveFollowUpPopover) => {
    setActiveFollowUp((prev) => (prev?.contactId === next.contactId ? null : next));
  }, []);

  useEffect(() => {
    function onAvatarsUpdated(event: Event) {
      const detail = (event as CustomEvent<AvatarsUpdatedDetail>).detail;
      const ids = detail?.contactIds;
      if (!ids?.length) return;
      const idSet = new Set(ids);
      setContacts((prev) =>
        prev.map((c) =>
          idSet.has(c.id)
            ? {
                ...c,
                profileImageUrl: `/api/avatars/${c.id}?t=${Date.now()}`,
              }
            : c
        )
      );
    }
    window.addEventListener(AVATARS_UPDATED_EVENT, onAvatarsUpdated);
    return () => {
      window.removeEventListener(AVATARS_UPDATED_EVENT, onAvatarsUpdated);
    };
  }, []);

  const fetchNextPage = useCallback(async (from: string) => {
    setLoadingMore(true);
    try {
      const next = await listContactsPage({
        ...filters,
        cursor: from,
        limit: CONTACTS_PAGE_SIZE,
      });
      // Guard against a page arriving twice — a duplicate id would render two rows with the
      // same React key. The cursor should make this impossible; this is belt and braces
      // because the symptom is silent and ugly.
      setContacts((prev) => {
        const seen = new Set(prev.map((c) => c.id));
        return [...prev, ...next.items.filter((c) => !seen.has(c.id))];
      });
      setCursor(next.nextCursor);
      setLoadError(false);
    } catch {
      // Stop the observer from retrying in a tight loop against a failing server; the
      // button rendered in its place lets the user ask again deliberately.
      setLoadError(true);
    } finally {
      setLoadingMore(false);
    }
  }, [filters]);

  const loadMore = useCallback(async () => {
    if (loadingMore) return;
    if (enriching) {
      // Asked for while the final first page is still on its way: show it loading, and fetch
      // from the final page's cursor the moment that lands (see `applyEnrichment`).
      queuedLoad.current = true;
      setLoadingMore(true);
      return;
    }
    if (!cursor) return;
    await fetchNextPage(cursor);
  }, [cursor, enriching, fetchNextPage, loadingMore]);

  /** Fold the enrichment in (null: it never came — the literal list stands, total unknown). */
  const applyEnrichment = useEffectEvent((result: ContactsSearchEnrichment | null) => {
    let nextCursor = cursor;
    if (result) {
      const held = heldRowCount();
      setContacts((prev) => mergeSearchEnrichment(prev, result, held, initialItems));
      nextCursor = result.order ? result.nextCursor : initialCursor;
      setCursor(nextCursor);
      setSearchTotal(result.total);
      setShowingFinal(true);
    }
    setEnriching(false);
    if (queuedLoad.current) {
      queuedLoad.current = false;
      if (nextCursor) void fetchNextPage(nextCursor);
      else setLoadingMore(false);
    }
  });
  const filtersNow = useEffectEvent(() => filters);

  // The enrichment arrives as a promise in the response stream. If it failed, ask the one-shot
  // search (the "load more" action without a cursor) once. Leaving or retyping replaces this
  // list, and anything that lands after that is discarded, never applied.
  useEffect(() => {
    if (!enrichment || settledEnrichments.get(enrichment)) return;
    let current = true;
    // `Promise.resolve`: a promise prop arrives as React's own thenable, whose `.catch` is not
    // the real one (it returns nothing). Adopting it into a real Promise first is what makes the
    // chain below work.
    void Promise.resolve(enrichment)
      .catch(() => null)
      .then((result) => {
        settledEnrichments.set(enrichment, result);
        if (result || !current) return result;
        return listContactsPage({ ...filtersNow(), limit: CONTACTS_PAGE_SIZE }).then(enrichmentFromPage, () => null);
      })
      .then((result) => {
        if (current) applyEnrichment(result);
      });
    return () => {
      current = false;
    };
  }, [enrichment]);

  // Fetch the next page slightly before the sentinel is actually visible, so scrolling does
  // not stall at the bottom waiting for a round trip.
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !cursor || loadError) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMore();
      },
      { rootMargin: "600px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [cursor, loadError, loadMore]);

  // Grouping only, no sorting: the rows arrive in the order Postgres produced, and re-sorting
  // them here would both waste a pass of `localeCompare` and risk disagreeing with the
  // cursor — which would silently drop contacts at page boundaries.
  //
  // Contiguous-run grouping assumes the rows already arrive in alphabetical order, which
  // only holds for `sort === "name"`. Under any other order (closeness, recent, relevance)
  // the same letter can recur non-contiguously — grouping it anyway would scatter several
  // same-lettered sticky headers through the list and give two of them the same React key.
  // So outside "name" order every row sits in one ungrouped section instead.
  const sections = useMemo(() => {
    if (filters.sort && filters.sort !== "name") {
      return contacts.length ? [{ letter: null, contacts }] : [];
    }
    const groups: Array<{ letter: string | null; contacts: ContactListItem[] }> = [];
    for (const c of contacts) {
      const letter = letterOf(lastNameOf(c));
      const last = groups[groups.length - 1];
      if (last && last.letter === letter) last.contacts.push(c);
      else groups.push({ letter, contacts: [c] });
    }
    return groups;
  }, [contacts, filters.sort]);

  // Which letters exist across the *whole* network, not just the pages loaded so far. The
  // client can no longer answer that from the rows it holds.
  const availableLetters = useMemo(
    () => new Set(serverLetters),
    [serverLetters]
  );

  // Per-row derived labels, computed once for every currently-loaded contact rather than
  // inline inside the render `.map()` below — that recomputed all of them (four date-math
  // calls + a join per row) on every render, including ones triggered by unrelated
  // sibling state (a dialog opening, a popover, the alphabet scrubber dragging).
  //
  // Reused per contact OBJECT (see `rowMetaFor`): a fresh meta for every row whenever
  // `contacts` changed defeated `ContactRow`'s memo, so each 50-row page — and each avatar
  // backfill batch, every second or two after an import — re-rendered every loaded row.
  const rowMeta = useMemo(() => {
    const map = new Map<string, ContactRowMeta>();
    for (const c of contacts) map.set(c.id, rowMetaFor(c));
    return map;
  }, [contacts]);

  /**
   * Jump the list to a letter.
   *
   * If it is already on screen this scrolls, which keeps the drag-scrub feeling immediate.
   * Otherwise it re-queries anchored at that letter — the seek that lets the rail keep
   * working when only the first page is loaded. Scrubbing through the rail only ever
   * scrolls; the navigation happens once, when the finger lifts.
   */
  function scrollToLetter(letter: string) {
    setActiveLetter(letter);
    const target =
      document.getElementById(`contact-letter-${letter}`) ??
      nearestSectionEl(
        letter,
        new Set(sections.flatMap((s) => (s.letter !== null ? [s.letter] : [])))
      );
    target?.scrollIntoView({ behavior: "auto", block: "start" });
  }

  function seekToLetter(letter: string | null) {
    if (!letter) return;
    if (document.getElementById(`contact-letter-${letter}`)) return;
    const params = new URLSearchParams();
    if (filters.q) params.set("q", filters.q);
    if (filters.company) params.set("company", filters.company);
    if (filters.minScore) params.set("minScore", String(filters.minScore));
    if (filters.followUp) params.set("followUp", filters.followUp);
    if (filters.tag) params.set("tag", filters.tag);
    if (filters.quiet) params.set("quiet", String(filters.quiet));
    if (filters.sort && filters.sort !== "name") params.set("sort", filters.sort);
    if (filters.importId) params.set("importId", filters.importId);
    params.set("letter", letter);
    router.replace(`/contacts?${params.toString()}`);
  }

  const confirmContact = contacts.find((c) => c.id === confirmId);

  function confirmDelete() {
    if (!confirmId) return;
    const id = confirmId;
    const name = confirmContact?.fullName ?? "Contact";
    setConfirmId(null);
    // One exiting row collapses via CSS (grid-rows + opacity + slide). The
    // per-frame layout cost is bounded because rows below the viewport are
    // content-visibility skipped. (A motion/AnimatePresence FLIP here made
    // every React commit reconcile thousands of projection nodes — unusable
    // at large list sizes.)
    setExitingId(id);

    exitTimer.current = window.setTimeout(() => {
      // Snapshot what is actually on screen, not the first server page. The list now
      // accumulates pages as the user scrolls, so restoring `initialItems` on failure would
      // silently throw away everything past page one.
      let restore: ContactListItem[] = [];
      setContacts((prev) => {
        restore = prev;
        return prev.filter((c) => c.id !== id);
      });
      setExitingId((current) => (current === id ? null : current));
      exitTimer.current = null;

      start(async () => {
        try {
          await deleteContact(id);
          toast.success(`${name} deleted`);
          router.refresh();
        } catch {
          toast.error(TOAST_COPY.deleteFailed);
          setContacts(restore);
          router.refresh();
        }
      });
    }, DUR_MS.slow);
  }

  const shownTotal = searchTotal ?? total;

  if (contacts.length === 0 && !hasActiveFilters(filters) && !(shownTotal && shownTotal > 0)) {
    // A brand-new network, not a search that came up empty: telling someone with no
    // contacts to "clear search" sent them looking for a filter that wasn't there. (`total`
    // guards a letter seek past the last name, or a page whose rows were all just deleted.)
    return (
      <EmptyState
        icon={Users}
        title="No one here yet"
        description="Capture notes about someone you met, or import your LinkedIn connections, and the people in them will show up here."
        action={
          <>
            <Link href="/capture" className={buttonVariants({ variant: "default" })}>
              Capture notes
            </Link>
            <Link href="/imports" className={buttonVariants({ variant: "outline" })}>
              Import LinkedIn
            </Link>
          </>
        }
      />
    );
  }

  if (contacts.length === 0 && enriching) {
    // Nobody by their words, name or work history, and what meaning and the user's goals bring is
    // still out: say so rather than flashing "No contacts match" and then filling in.
    return (
      <EmptyState
        art="telescope"
        title="Still looking"
        description="Looking beyond the words you typed."
      />
    );
  }

  if (contacts.length === 0) {
    return (
      <EmptyState
        art="telescope"
        title="No contacts match"
        description="Try a different search, or clear the filters."
        action={<ClearFiltersAction />}
      />
    );
  }

  return (
    <>
        <ul ref={listRef} className="divide-y divide-border/60 overflow-hidden rounded-2xl">
          {sections.map((section) => (
            <li key={section.letter ?? "all"} className="list-none">
              {section.letter !== null && (
                <div
                  id={`contact-letter-${section.letter}`}
                  className="sticky top-0 z-10 border-b border-border/50 bg-card/95 px-4 py-1.5 backdrop-blur sm:px-5"
                >
                  <p className="text-xs font-semibold tracking-wide text-muted-foreground">
                    {section.letter}
                  </p>
                </div>
              )}
              <ul className="divide-y divide-border/60">
                {section.contacts.map((c) => (
                  <ContactRow
                    key={c.id}
                    c={c}
                    meta={rowMeta.get(c.id)!}
                    exiting={exitingId === c.id}
                    marked={Boolean(c.fromImport && !importSeen.has(c.id))}
                    importKey={importKey}
                    deleteDisabled={pending || exitingId === c.id}
                    followUpOpen={activeFollowUp?.contactId === c.id}
                    followUpPopoverId={followUpPopoverId}
                    onShowTip={showTip}
                    onHideTip={hideTip}
                    onToggleFollowUp={toggleFollowUp}
                    onRequestDelete={setConfirmId}
                  />
                ))}
              </ul>
            </li>
          ))}
        </ul>

        {cursor ? (
          <div
            ref={sentinelRef}
            className="flex items-center justify-center px-4 py-6 text-sm text-muted-foreground"
          >
            {/*
              A real button, not just a scroll target. The observer below is the enhancement;
              this is the thing that works without it — for keyboard users, and when the page
              is short enough that the sentinel never leaves the viewport to re-enter it.
            */}
            <LoadMoreButton pending={loadingMore} failed={loadError} onClick={() => void loadMore()} />
          </div>
        ) : (
          shownTotal !== null &&
          contacts.length < shownTotal && (
            <div className="px-4 py-6 text-center text-sm text-muted-foreground">
              Showing {contacts.length.toLocaleString()} of {shownTotal.toLocaleString()}
            </div>
          )
        )}

        {/* One tooltip and one popover for the whole list, anchored to the active row button. */}
        <Tooltip
          open={activeTip !== null}
          onOpenChange={(open) => {
            if (!open) setActiveTip(null);
          }}
        >
          <TooltipContent
            id={tooltipId}
            anchor={activeTip?.el ?? null}
            side="top"
            className="max-w-[240px] text-left leading-snug"
          >
            Closeness: how close Orbit thinks you are, from how recently and how often
            you talk, plus relationship strength and fit with your goals{activeTip?.tierHint ?? ""}.
          </TooltipContent>
        </Tooltip>

        <Popover
          open={activeFollowUp !== null}
          onOpenChange={(open, details) => {
            if (!open) {
              const triggerEl = activeFollowUp?.el;
              setActiveFollowUp(null);
              if (details.reason === "escape-key") triggerEl?.focus();
            }
          }}
        >
          {activeFollowUp && (
            <PopoverContent
              id={followUpPopoverId}
              anchor={activeFollowUp.el}
              className="space-y-2"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Easy follow-up
                </p>
                {activeFollowUp.scheduledLabel && (
                  <p
                    className={cn(
                      "text-xs",
                      activeFollowUp.overdue ? "font-medium text-warning" : "text-muted-foreground"
                    )}
                  >
                    {activeFollowUp.overdue ? "Overdue" : "Due"} {activeFollowUp.scheduledLabel}
                  </p>
                )}
              </div>
              <EasyFollowUp
                contactId={activeFollowUp.contactId}
                contactName={activeFollowUp.contactName}
                nextFollowUpAt={activeFollowUp.nextFollowUpAt}
                compact
                embedDraftSheet={false}
                onFollowUpClick={() => {
                  const { contactId, contactName } = activeFollowUp;
                  setActiveFollowUp(null);
                  setDraftContact({ id: contactId, name: contactName });
                }}
              />
            </PopoverContent>
          )}
        </Popover>

        {/* One draft sheet for the whole list — see FollowUpRowButton. */}
        <FollowUpDraftSheetLazy
          open={draftContact !== null}
          onOpenChange={(open) => {
            if (!open) setDraftContact(null);
          }}
          contactId={draftContact?.id ?? ""}
          contactName={draftContact?.name ?? ""}
        />

        {/* Hidden under a non-name sort: jumping to "M" is meaningless in a list ordered
            by closeness or recency, and the rail would scroll to a letter that is not
            where the rows actually are. */}
        {(!filters.sort || filters.sort === "name") && (
        <AlphabetScrubber
          available={availableLetters}
          activeLetter={activeLetter}
          onSelect={scrollToLetter}
          onScrubEnd={() => {
            // Commit the jump once, on release. Firing it per scrub position would issue a
            // navigation for every letter the finger passes over.
            seekToLetter(activeLetter);
            setActiveLetter(null);
          }}
          onKeyCommit={(letter) => {
            // The keyboard's release: the rail waits for the arrow keys to settle, then
            // hands over the letter it landed on (the closure's `activeLetter` would be stale).
            seekToLetter(letter);
            setActiveLetter(null);
          }}
        />
        )}

        <ConfirmDialog
          open={confirmId !== null}
          onOpenChange={(open) => {
            if (!open) setConfirmId(null);
          }}
          title={<>Delete {confirmContact?.fullName ?? "this contact"}?</>}
          description={CONTACT_DELETE_EXPLAINER}
          confirmLabel={
            <>
              <Trash2 className="size-3.5" />
              Delete contact
            </>
          }
          destructive
          onConfirm={confirmDelete}
        />
    </>
  );
}

type ContactRowMeta = {
  overdue: boolean;
  scheduledLabel: string | null;
  overdueText: string | null;
  lastTouch: string | null;
  details: string;
};

/**
 * One contact row. Memoized with only per-row values and stable callbacks as props, so a
 * change that belongs to the list (the scrubber's active letter, the delete dialog, the draft
 * sheet, a page loading) no longer re-renders every row.
 */
/**
 * A row's derived labels, cached against the contact object itself. Rows that did not
 * change keep their object across page loads and avatar updates (`[...prev, ...next]`, and
 * a `map` that replaces only the updated rows), so they keep their meta too and their
 * memoized row skips the render. Weak, so a row dropped from the list takes its entry with it.
 */
const rowMetaCache = new WeakMap<ContactListItem, ContactRowMeta>();

function rowMetaFor(c: ContactListItem): ContactRowMeta {
  const cached = rowMetaCache.get(c);
  if (cached) return cached;
  const overdueText = overdueFollowUpLabel(c.nextFollowUpAt);
  const lastTouch = lastTouchLabel(c.lastInteractionAt);
  const meta: ContactRowMeta = {
    overdue: isOverdue(c.nextFollowUpAt),
    scheduledLabel: dueLabel(c.nextFollowUpAt),
    overdueText,
    lastTouch,
    details: [detailLine(c.school, c.location), overdueText, lastTouch]
      .filter(Boolean)
      .join(" · "),
  };
  rowMetaCache.set(c, meta);
  return meta;
}

type ActiveClosenessTooltip = {
  el: HTMLElement;
  tierHint: string;
};

type ActiveFollowUpPopover = {
  el: HTMLElement;
  contactId: string;
  contactName: string;
  nextFollowUpAt?: string | Date | null;
  overdue: boolean;
  scheduledLabel: string | null;
};

const TOUR_LEAD_NAME = examplePerson("priya").fullName;

const ContactRow = memo(function ContactRow({
  c,
  meta,
  exiting,
  marked,
  importKey,
  deleteDisabled,
  followUpOpen,
  followUpPopoverId,
  onShowTip,
  onHideTip,
  onToggleFollowUp,
  onRequestDelete,
}: {
  c: ContactListItem;
  meta: ContactRowMeta;
  exiting: boolean;
  /** New from the import the list was opened from, and not yet seen. */
  marked: boolean;
  importKey: string;
  deleteDisabled: boolean;
  followUpOpen: boolean;
  followUpPopoverId: string;
  onShowTip: (el: HTMLElement, tierHint: string, immediate?: boolean) => void;
  onHideTip: (el?: HTMLElement) => void;
  onToggleFollowUp: (next: ActiveFollowUpPopover) => void;
  onRequestDelete: (id: string) => void;
}) {
  // The guided tour's "open a person" stop is about its example lead (Priya), and only her row is
  // highlighted and only opening her moves the tour on — a real Priya Patel is not her.
  const isTourLead = isTourExampleSource(c.source) && c.fullName === TOUR_LEAD_NAME;
  const { overdue, scheduledLabel, overdueText, lastTouch, details } = meta;

  function seeMarked() {
    if (marked) markImportPersonSeen(importKey, c.id);
  }

  function onOpenClick(e: MouseEvent<HTMLAnchorElement>) {
    // Mid-delete: the row is collapsing and its record is about to go.
    if (exiting) {
      e.preventDefault();
      return;
    }
    seeMarked();
    // A plain click opens it here; a modified one (new tab, new window) leaves the tour where it is.
    const plain = e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
    if (isTourLead && plain) emitTourEvent("contacts.opened-example");
  }

  // The links opt out of `<Link>`'s viewport prefetch (a long list would prefetch every row
  // in view). Resting on a row (or focusing it) fetches the whole profile instead, so the
  // click usually renders straight from the router cache.
  const href = `/contacts/${c.id}`;
  const intent = useIntentPrefetchHandlers(href, LIST_INTENT_DELAY_MS);
  const intentHandlers = {
    onPointerEnter: intent.onPointerEnter,
    onPointerLeave: intent.onPointerLeave,
    onTouchStart: intent.onTouchStart,
  };

  return (
    <li
      {...(isTourLead ? tourAnchor("contacts.row") : {})}
      // Hover counts as having seen them: the mark fades (as does focusing the link).
      onMouseEnter={seeMarked}
      data-contact-id={c.id}
      data-new-from-import={marked ? "" : undefined}
      className={cn(
        // content-visibility skips layout/paint for offscreen
        // rows — the browser remembers real heights after
        // first render (`auto` keyword), 74px is the estimate.
        "contact-row grid [contain-intrinsic-size:auto_74px] [content-visibility:auto]",
        "transition-[grid-template-rows,opacity] duration-slow ease-house",
        // The row is a plain list item; its name is the link. Keyboard focus on that link
        // lights the whole row, as focusing the row itself used to.
        "has-[a[data-row-link]:focus-visible]:bg-muted/40 has-[a[data-row-link]:focus-visible]:ring-2 has-[a[data-row-link]:focus-visible]:ring-ring/40 has-[a[data-row-link]:focus-visible]:ring-inset",
        exiting
          ? "grid-rows-[0fr] opacity-0"
          : "grid-rows-[1fr] opacity-100"
      )}
    >
      <div className="overflow-hidden">
        <div
          className={cn(
            // `relative`: the name link's ::after stretches over this box, so a click
            // anywhere on the row opens the person (and middle-click opens a tab).
            "relative flex items-center gap-3 px-4 py-3.5 transition-[background-color,translate] duration-slow ease-house hover:bg-muted/40 sm:px-5",
            // New from the import the list was opened from: a light yellow
            // that fades out once the row is hovered, focused or opened.
            marked && "bg-amber-100/45 dark:bg-amber-300/10",
            exiting && "-translate-x-8"
          )}
        >
          {/* Above the stretched link so its hover card still opens, and itself a link so a
              click on the face opens the person too. Out of the tab order and hidden from
              assistive tech: the name link right after it is the one stop for this row. */}
          <Link
            href={href}
            prefetch={false}
            tabIndex={-1}
            aria-hidden
            onClick={onOpenClick}
            {...intentHandlers}
            className="relative z-10 shrink-0"
          >
            <ContactAvatarPreview contact={c}>
              <ContactAvatar
                contactId={c.id}
                firstName={c.firstName}
                fullName={c.fullName}
                profileImageUrl={c.profileImageUrl}
                size="lg"
                // Rows you are actually looking at fill in first, instead of
                // waiting for the background backfill to reach them in id
                // order. `loading="lazy"` on the underlying <img> means only
                // near-viewport rows ever issue a request, and the route
                // caches its misses so scrolling back does not re-ask.
                resolveOnDemand={!c.profileImageUrl && c.canResolveAvatar}
              />
            </ContactAvatarPreview>
          </Link>

          <div className="min-w-0 flex-1">
            <p className="truncate font-medium text-ink">
              <ContactName contactId={c.id} name={c.preferredName || c.fullName} guess={openNameGuess(c)}>
              <Link
                href={href}
                prefetch={false}
                data-row-link=""
                onClick={onOpenClick}
                {...intentHandlers}
                onFocus={() => {
                  seeMarked();
                  intent.onFocus();
                }}
                // `py-0.5`: the stretched ::after takes the clicks, but axe measures the link's
                // own box, and inline text alone is 20px. Padding makes it 24px (WCAG 2.5.8)
                // without moving anything: an inline box's padding fits inside the 24px line.
                className="py-0.5 outline-none after:absolute after:inset-0"
              >
                <bdi>{c.preferredName || c.fullName}</bdi>
              </Link>
              </ContactName>
              {isTourExampleSource(c.source) && (
                <ExampleTag className="ml-1.5 align-[2px]" />
              )}
            </p>
            <div className="mt-0.5 flex min-w-0 items-center gap-2">
              <p className="min-w-0 truncate text-sm">
                <CompanyRoleLine
                  title={c.title}
                  company={c.company}
                />
              </p>
              {c.closenessTier && (
                <>
                  {/* On a phone the word badge ("INNER ORBIT") took ~90px
                      of a 375px row and cut the role to "VP Engin…". The
                      colour is the part that scans at a glance, and the
                      percentage chip on the right already carries the
                      number, so below sm the tier is just its dot. */}
                  <ClosenessTierBadge
                    tier={c.closenessTier}
                    dotOnly
                    className="sm:hidden"
                  />
                  <ClosenessTierBadge
                    tier={c.closenessTier}
                    className="hidden shrink-0 sm:inline-flex"
                  />
                </>
              )}
            </div>
            {details && (
              <p className="mt-0.5 truncate text-xs text-muted-foreground-subtle">
                {overdueText ? (
                  <>
                    {detailLine(c.school, c.location) && (
                      <>
                        {detailLine(c.school, c.location)}
                        <span className="mx-1.5">·</span>
                      </>
                    )}
                    <span className="font-medium text-warning">
                      {overdueText}
                    </span>
                    {lastTouch && (
                      <>
                        <span className="mx-1.5">·</span>
                        {lastTouch}
                      </>
                    )}
                  </>
                ) : (
                  details
                )}
              </p>
            )}
            {c.matchReason && (
              // Only set for the "non-obvious" hits — a past role, or a
              // semantic match with no literal keyword overlap — so this
              // line is rare, not a fixture of every search result.
              <p className="mt-0.5 truncate text-2xs font-medium text-primary/70">
                {c.matchReason}
              </p>
            )}
          </div>

          {/* `relative z-10`: these sit above the stretched name link, so they take their
              own clicks instead of opening the person. */}
          <div className="relative z-10 flex shrink-0 items-center gap-1 pointer-coarse:gap-4">
            <ClosenessChip
              closeness={c.closeness}
              relationshipScore={c.relationshipScore}
              closenessTier={c.closenessTier}
              onShowTip={onShowTip}
              onHideTip={onHideTip}
            />

            {/* Phones give this width to the name: LinkedIn, follow-up and delete all
                live on the contact page, one tap away. */}
            <div className="hidden items-center gap-1 pointer-coarse:gap-4 md:flex">
              {c.linkedinUrl ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Open ${c.fullName} on LinkedIn`}
                  title={`Open ${c.fullName} on LinkedIn`}
                  className="tap-target relative shrink-0 text-muted-foreground"
                  onClick={(e: MouseEvent<HTMLButtonElement>) => {
                    e.preventDefault();
                    e.stopPropagation();
                    window.open(
                      buildLinkedInUrl(c.linkedinUrl!),
                      "_blank",
                      "noopener,noreferrer"
                    );
                  }}
                >
                  <LinkedInIcon className="size-4" />
                </Button>
              ) : null}

              <FollowUpRowButton
                contactId={c.id}
                contactName={c.preferredName || c.fullName}
                nextFollowUpAt={c.nextFollowUpAt}
                overdue={overdue}
                scheduledLabel={scheduledLabel}
                open={followUpOpen}
                popoverId={followUpPopoverId}
                onToggle={onToggleFollowUp}
              />

              <DeleteRowButton
                name={c.fullName}
                disabled={deleteDisabled}
                onClick={() => onRequestDelete(c.id)}
              />
            </div>
          </div>
        </div>
      </div>
    </li>
  );
});

function nearestSectionEl(letter: string, available: Set<string>) {
  const idx = ALPHABET.indexOf(letter);
  if (idx < 0) return null;

  for (let i = idx; i < ALPHABET.length; i++) {
    const next = ALPHABET[i];
    if (available.has(next)) {
      return document.getElementById(`contact-letter-${next}`);
    }
  }
  for (let i = idx - 1; i >= 0; i--) {
    const prev = ALPHABET[i];
    if (available.has(prev)) {
      return document.getElementById(`contact-letter-${prev}`);
    }
  }
  return null;
}

function AlphabetScrubber({
  available,
  activeLetter,
  onSelect,
  onScrubEnd,
  onKeyCommit,
}: {
  available: Set<string>;
  activeLetter: string | null;
  onSelect: (letter: string) => void;
  onScrubEnd: () => void;
  onKeyCommit: (letter: string) => void;
}) {
  const railRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const [mounted, setMounted] = useState(false);
  // The letter the keyboard is on. The rail is ONE tab stop (a slider), not 27 buttons:
  // arrows move between the letters that have people, Home and End go to either end.
  const [keyLetter, setKeyLetter] = useState<string | null>(null);
  const keyCommitTimer = useRef<number | null>(null);

  useEffect(() => {
    setMounted(true);
    return () => {
      if (keyCommitTimer.current !== null) window.clearTimeout(keyCommitTimer.current);
    };
  }, []);

  const letters = ALPHABET.filter((l) => available.has(l));
  const currentLetter = activeLetter ?? keyLetter ?? letters[0] ?? null;
  const currentIdx = currentLetter
    ? ALPHABET.indexOf(currentLetter)
    : 0;

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (letters.length === 0) return;
    const at = currentLetter ? ALPHABET.indexOf(currentLetter) : -1;
    let next: string | undefined;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      next = letters.find((l) => ALPHABET.indexOf(l) > at) ?? letters[letters.length - 1];
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      next = [...letters].reverse().find((l) => ALPHABET.indexOf(l) < at) ?? letters[0];
    } else if (e.key === "Home") {
      next = letters[0];
    } else if (e.key === "End") {
      next = letters[letters.length - 1];
    } else {
      return;
    }
    e.preventDefault();
    if (!next) return;
    setKeyLetter(next);
    onSelect(next);
    // Held arrow keys run through letters like a scrub; navigate once they settle.
    if (keyCommitTimer.current !== null) window.clearTimeout(keyCommitTimer.current);
    const landed = next;
    keyCommitTimer.current = window.setTimeout(() => {
      keyCommitTimer.current = null;
      onKeyCommit(landed);
    }, 350);
  }

  /**
   * Reserve the rail's width in the page, rather than floating over it.
   *
   * The rail is portalled to `<body>` and fixed to the right edge, so nothing in the
   * page knows it is there. It is also an opaque card, so everything it covers is not
   * dimmed but gone: the "Add contact" button, the Recruiters tab, the plan notice, and
   * a row's own delete button were all being clipped by it on a phone.
   *
   * Publishing the footprint as a variable — rather than hard-coding padding on each
   * page — keeps the gutter tied to the rail's actual presence: it is only paid while
   * the rail is mounted, and it disappears with it.
   */
  useEffect(() => {
    const root = document.documentElement;
    /**
     * The gutter only makes up what the content column's own padding doesn't cover,
     * plus a little air — publishing the rail's full footprint would double-count the
     * padding and squeeze the header hard enough to change how its buttons wrap.
     *
     *  - Below `md` the rail is thinner: `right-1.5` (0.375rem) + `w-7` (1.75rem) =
     *    2.125rem. The column carries 1rem of padding, so 1.625rem stops the content
     *    0.5rem clear.
     *  - From `md` it is the desktop rail: `right-4` (1rem) + `w-9` (2.25rem) = 3.25rem,
     *    against 2.5rem of padding, so 2.25rem leaves 1.5rem of air.
     *
     * An inline style can't vary by breakpoint, so this publishes a reference and
     * globals.css (`--content-rail-gutter-size`) holds the per-breakpoint values.
     */
    root.style.setProperty("--content-rail-gutter", "var(--content-rail-gutter-size)");
    return () => {
      root.style.removeProperty("--content-rail-gutter");
    };
  }, []);

  function letterFromClientY(clientY: number) {
    const el = railRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return null;
    const t = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    const idx = Math.min(
      ALPHABET.length - 1,
      Math.max(0, Math.floor(t * ALPHABET.length))
    );
    return ALPHABET[idx];
  }

  function scrub(clientY: number) {
    const letter = letterFromClientY(clientY);
    if (letter) onSelect(letter);
  }

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    dragging.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    scrub(e.clientY);
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (!dragging.current) return;
    scrub(e.clientY);
  }

  function onPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    dragging.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    onScrubEnd();
  }

  if (!mounted) return null;

  return createPortal(
    // Portalled out of <main>, so it is its own navigation landmark.
    <nav
      aria-label="Contacts A to Z"
      className={cn(
        // A layer under the bottom-right corner, whose recorder and job cards can reach this high.
        "pointer-events-none fixed top-1/2 right-1.5 z-30 -translate-y-1/2 md:right-[calc(1rem+var(--orbit-dock-w))] md:transition-[right] md:duration-slow md:ease-house",
        // Gone on short viewports — a landscape phone. Centred at 70% of a ~330pt
        // viewport it rose into the header and covered the notification bell, and its
        // 27 letters had about 6pt each between the header and the nav. The gutter it
        // reserves is dropped at the same height in globals.css.
        "[@media(max-height:500px)]:hidden",
        "pb-[env(safe-area-inset-bottom)]"
      )}
    >
      <div
        ref={railRef}
        role="slider"
        tabIndex={0}
        aria-label="Jump to letter"
        aria-orientation="vertical"
        aria-valuemin={0}
        aria-valuemax={ALPHABET.length - 1}
        aria-valuenow={Math.max(0, currentIdx)}
        aria-valuetext={
          currentLetter === "#" ? "# (numbers and symbols)" : (currentLetter ?? undefined)
        }
        onKeyDown={onKeyDown}
        className={cn(
          "pointer-events-auto relative flex h-[min(70dvh,32rem)] w-7 cursor-ns-resize select-none flex-col items-center justify-between rounded-full border border-border/70 bg-card/95 py-3 shadow-sm backdrop-blur",
          // Thinner on phones, where every pixel of width is the list's; the desktop rail
          // keeps its original size and card shape.
          "md:w-9 md:rounded-2xl md:py-2.5 md:shadow-md",
          "touch-none ring-1 ring-foreground/5",
          "outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        )}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        {ALPHABET.map((letter) => {
          const hasContacts = available.has(letter);
          const isActive = activeLetter === letter;
          return (
            // The rail itself is the control (a slider, with its own pointer and keyboard
            // handling); its letters are only its face, so not buttons of their own.
            <span
              key={letter}
              aria-hidden
              className={cn(
                "flex h-[1.1%] min-h-0 w-full items-center justify-center text-2xs leading-none",
                hasContacts
                  ? "font-medium text-muted-foreground hover:text-primary"
                  : "text-muted-foreground/30",
                isActive && hasContacts && "scale-125 font-semibold text-primary"
              )}
              onClick={(e) => {
                e.preventDefault();
                if (hasContacts) onSelect(letter);
              }}
            >
              {letter}
            </span>
          );
        })}

        {activeLetter && (
          <div
            aria-hidden
            className="pointer-events-none absolute top-1/2 -left-14 flex size-11 -translate-y-1/2 items-center justify-center rounded-xl bg-primary text-lg font-semibold text-primary-foreground shadow-md"
          >
            {activeLetter}
          </div>
        )}
      </div>
    </nav>,
    document.body
  );
}

function ClosenessChip({
  closeness,
  relationshipScore,
  closenessTier,
  onShowTip,
  onHideTip,
}: {
  closeness?: number;
  relationshipScore: number;
  closenessTier?: "inner" | "mid" | "outer";
  onShowTip: (el: HTMLElement, tierHint: string, immediate?: boolean) => void;
  onHideTip: (el?: HTMLElement) => void;
}) {
  const label =
    typeof closeness === "number"
      ? `Closeness ${Math.round(closeness * 100)}%`
      : `Score ${relationshipScore}`;

  const chipClass =
    typeof closeness === "number"
      ? closenessPercentChipClass(closeness)
      : closenessTier
        ? closenessTierChipClass(closenessTier)
        : "bg-muted text-muted-foreground";

  const tierHint = closenessTier ? ` (${TIER_TOOLTIP[closenessTier]})` : "";
  // Spelled out, and starting with the visible text: the chip alone reads as a bare "62%",
  // and a speech-input user says what they see.
  const accessibleLabel =
    typeof closeness === "number"
      ? `${label}${tierHint}. Show what this means.`
      : `${label}, relationship strength${tierHint}. Show what this means.`;

  return (
    <button
      type="button"
      aria-label={accessibleLabel}
      className={cn(
        "rounded-md px-1.5 py-0.5 text-sm font-medium tabular-nums outline-none",
        "focus-visible:ring-2 focus-visible:ring-ring/50",
        chipClass
      )}
      onPointerEnter={(e) => {
        if (e.pointerType !== "touch") onShowTip(e.currentTarget, tierHint);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== "touch") onHideTip(e.currentTarget);
      }}
      onFocus={(e) => onShowTip(e.currentTarget, tierHint, true)}
      onBlur={(e) => onHideTip(e.currentTarget)}
      onKeyDown={(e) => {
        if (e.key === "Escape") onHideTip(e.currentTarget);
      }}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onShowTip(e.currentTarget, tierHint, true);
      }}
    >
      {label}
    </button>
  );
}

/**
 * The follow-up control on a row.
 *
 * Both the popover and the draft sheet are raised to a single instance the list owns —
 * this button is a plain `<button>` that hands the list its element as the popover anchor.
 * That keeps a page of 50 contacts from mounting 50 popover roots, 50 trigger wrappers,
 * 50 state hooks, and 50 dialog roots.
 */
function FollowUpRowButton({
  contactId,
  contactName,
  nextFollowUpAt,
  overdue,
  scheduledLabel,
  open,
  popoverId,
  onToggle,
}: {
  contactId: string;
  contactName: string;
  nextFollowUpAt?: string | Date | null;
  overdue: boolean;
  scheduledLabel: string | null;
  open: boolean;
  popoverId: string;
  onToggle: (next: ActiveFollowUpPopover) => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={open ? popoverId : undefined}
      aria-haspopup="dialog"
      data-popup-open={open ? "" : undefined}
      aria-label={
        overdue
          ? `Follow-up overdue${scheduledLabel ? ` since ${scheduledLabel}` : ""}`
          : scheduledLabel
            ? `Follow-up due ${scheduledLabel}`
            : "Set follow-up"
      }
      className={cn(
        buttonVariants({ variant: "ghost", size: "icon-sm" }),
        "tap-target relative shrink-0 text-muted-foreground",
        overdue && "text-warning hover:text-warning"
      )}
      onClick={(e) => {
        e.stopPropagation();
        onToggle({
          el: e.currentTarget,
          contactId,
          contactName,
          nextFollowUpAt,
          overdue,
          scheduledLabel,
        });
      }}
    >
      <CalendarClock className="size-4" />
      {overdue && (
        <span
          aria-hidden
          className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-warning ring-2 ring-card"
        />
      )}
    </button>
  );
}

function DeleteRowButton({
  name,
  disabled,
  onClick,
}: {
  name: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      disabled={disabled}
      aria-label={`Delete ${name}`}
      title={`Delete ${name}`}
      onClick={(e: MouseEvent<HTMLButtonElement>) => {
        e.preventDefault();
        e.stopPropagation();
        onClick();
      }}
      className={cn(
        "tap-target relative shrink-0 text-muted-foreground",
        "hover:bg-destructive/10 hover:text-destructive",
        "focus-visible:bg-destructive/10 focus-visible:text-destructive"
      )}
    >
      <Trash2 className="size-4" />
    </Button>
  );
}

function LinkedInIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden
      className={className}
    >
      <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 01-2.063-2.065 2.064 2.064 0 112.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" />
    </svg>
  );
}
