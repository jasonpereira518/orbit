"use client";

import dynamic from "next/dynamic";
import { IntentLink } from "@/components/ui/intent-link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMotionValue } from "motion/react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { Lock, MessageCircleQuestionMark, MessageSquarePlus } from "lucide-react";
import { UserButton } from "@clerk/nextjs";
import {
  type APP_NAV,
  MOBILE_BOTTOM_NAV,
  MOBILE_MORE_NAV,
  fullPrefetch,
  isNavActive,
} from "@/components/layout/app-nav";
import { ThemeToggle } from "@/components/theme-toggle";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { clerkAppearance } from "@/lib/clerk-appearance";
import { usePrefersReducedMotion } from "@/lib/use-prefers-reduced-motion";
import { usePrefersReducedTransparency } from "@/lib/use-prefers-reduced-transparency";
import {
  FEEDBACK_SURFACE_KEY,
  isHrefComingSoon,
  isHrefHidden,
  orderNavItems,
  surfaceKeyForHref,
  tierTagPlan,
} from "@/lib/surfaces";
import { PLAN_SHORT_LABELS, type Plan } from "@/lib/plans/plan-config";
import { NavPendingDot } from "@/components/layout/nav-pending-dot";
import { RadarNewText, RadarShimmerIcon } from "@/components/layout/radar-shimmer-icon";
import { MobileCaptureButton } from "@/components/layout/mobile-capture-button";
import {
  TAB_CONTENT_CLASS,
  TAB_OVAL_CLASS,
  TAB_ROW_CLASS,
  tabContentStyle,
  tabItemClass,
  type TabFaceItem,
} from "@/components/layout/tab-row-face";
import { OPEN_ASK_BAR_EVENT } from "@/lib/ask-bar-events";
import { FEEDBACK_ANCHOR_FALLBACK, requestFeedbackOpen } from "@/lib/feedback-events";

// A finger-drag across the row must move at least this far before it counts
// as a slide rather than a tap — filters out ordinary tap jitter.
const DRAG_THRESHOLD_PX = 8;

type DraggableEntry = { type: "more" } | { type: "link"; href: string };

// Decorative, and the glass package is ~100KB: keep it out of the chunk every app page
// loads. The plain CSS pill shows until the lens reports it is drawn.
const NavLens = dynamic(() => import("@/components/layout/nav-lens"), { ssr: false });

/** The More panel's tag for a page an operator limited to some tiers. Same as the sidebar's. */
function TierTag({ plans }: { plans: readonly Plan[] | undefined }) {
  if (!plans) return null;
  const plan = tierTagPlan(plans);
  return (
    <span
      data-plan={plan}
      className="inline-flex items-center gap-1 rounded-full border border-tier-border px-1.5 py-px text-3xs uppercase tracking-wide text-tier-accent"
    >
      <Lock aria-hidden className="size-2.5" />
      {PLAN_SHORT_LABELS[plan]}
    </span>
  );
}

export function MobileNav({
  clerkOn,
  demoMode,
  hidden,
  comingSoon,
  navOrder,
  tierTags,
}: {
  clerkOn: boolean;
  demoMode: boolean;
  /** Surfaces hidden from this viewer. Empty for an exempt operator. */
  hidden: ReadonlySet<string>;
  /** Pages marked coming soon, whether or not this viewer is previewing them. */
  comingSoon: ReadonlySet<string>;
  /** Operator-chosen order, as surface keys. */
  navOrder: readonly string[];
  /** Tier-limited pages → the plans that may open them. */
  tierTags: Readonly<Record<string, Plan[]>>;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [moreOpen, setMoreOpen] = useState(false);
  /**
   * Where focus lands when the More panel opens.
   *
   * Base UI focuses the popup itself on a touch open and the first row on a keyboard
   * open — but only when it opens the dialog through its own trigger. This one opens
   * from controlled state, so it never learns the interaction and always took the first
   * row, lighting "Ask your network" with a focus ring on every tap. The panel is asked
   * to be quiet; that ring was the loudest thing in it. Keyboard opens keep the
   * first-row default, because that is where a keyboard user wants to be.
   */
  const morePanelRef = useRef<HTMLDivElement | null>(null);
  const moreOpenedByKeyboard = useRef(false);
  /**
   * Not motion's own `useReducedMotion`, which reads the preference during render: it is
   * `null` on the server and already `true` in the first client render. Capture's
   * `whileTap` is what motion turns into a `tabindex` on the rendered span, so the server
   * sent the attribute, a reduced-motion client rendered without it, and React called the
   * tree mismatched on every load. This hook answers `false` on both sides and only learns
   * the preference in an effect, so hydration matches and the tap feedback drops away a
   * tick later. It also follows the setting if it changes, which motion's hook does not.
   */
  const reducedMotion = usePrefersReducedMotion();
  // The glass lens is pure translucency; with reduced transparency the flat pill stays.
  const reducedTransparency = usePrefersReducedTransparency();

  /**
   * Both lists, filtered, BEFORE anything derives an index from them.
   *
   * The sliding pill is pure index math over `draggableEntries`, and the map index in the
   * render below walks the bottom bar in lockstep with it. Filtering at the point of
   * render instead would leave the two walking different lists, and the pill would land
   * on the wrong tab. Everything downstream reads these, never the module constants.
   */
  const moreNav = useMemo(
    () => {
      const ordered = orderNavItems(MOBILE_MORE_NAV, navOrder).filter(
        (item) => !isHrefHidden(item.href, hidden)
      );
      const remindersIndex = ordered.findIndex((item) => item.href === "/reminders");
      if (remindersIndex > 0 && !isHrefComingSoon("/reminders", comingSoon)) {
        const [reminders] = ordered.splice(remindersIndex, 1);
        ordered.unshift(reminders);
      }
      // Coming-soon pages sink to the bottom, matching the desktop sidebar.
      return [
        ...ordered.filter((item) => !isHrefComingSoon(item.href, comingSoon)),
        ...ordered.filter((item) => isHrefComingSoon(item.href, comingSoon)),
      ];
    },
    [hidden, comingSoon, navOrder]
  );
  const bottomNav = useMemo(
    () =>
      MOBILE_BOTTOM_NAV.filter((item) =>
        // "More" is a door to the overflow sheet: with nothing left behind it, it opens
        // onto an empty sheet.
        "id" in item ? moreNav.length > 0 : !isHrefHidden(item.href, hidden)
      ),
    [hidden, moreNav]
  );

  const moreActive = moreNav.some((item) => isNavActive(pathname, item.href));

  // Capture keeps its own permanent circle rather than joining the shared
  // sliding highlight, so it's excluded from the draggable set — the drag
  // still glides smoothly through its zone by resolving to whichever
  // neighboring item is closer.
  const draggableEntries = useMemo<DraggableEntry[]>(() => {
    const entries: DraggableEntry[] = [];
    for (const item of bottomNav) {
      if ("id" in item) {
        entries.push({ type: "more" });
      } else if (item.href !== "/capture") {
        entries.push({ type: "link", href: item.href });
      }
    }
    return entries;
  }, [bottomNav]);

  /**
   * For each item in `bottomNav`, its index in `draggableEntries` — or -1 for Capture.
   *
   * The two lists are different lengths: Capture renders in the bar but is not a
   * draggable entry. Rendering used to compare the raw `bottomNav` index against
   * `highlightIndex`, which is an index into `draggableEntries`, so everything after
   * Capture was off by one. Every More route (Events, Reminders, Constellation, Outreach)
   * lit up Chat, and Chat's own page put the highlight on Capture. Drags inherited it
   * too, since item refs were stored by the same raw index: dropping on Chat opened the
   * More sheet, and dropping on More read past the end of the array and threw. Anything
   * that indexes the bar goes through this map.
   */
  const navEntryIndex = useMemo(() => {
    let next = 0;
    return bottomNav.map((item) =>
      !("id" in item) && item.href === "/capture" ? -1 : next++
    );
  }, [bottomNav]);

  // The same bar, walked in the same order, as the glass lens's visual copy.
  const faceItems = useMemo<TabFaceItem[]>(
    () =>
      bottomNav.map((item) =>
        "id" in item
          ? { kind: "tab", key: "more", label: item.label, icon: item.icon }
          : item.href === "/capture"
            ? { kind: "capture", key: item.href, label: item.label, icon: item.icon }
            : { kind: "tab", key: item.href, label: item.label, icon: item.icon }
      ),
    [bottomNav]
  );

  /**
   * The tab the user just tapped, until the route actually changes.
   *
   * The pill used to follow `pathname`, so it only set off once the next page had
   * committed, and then travelled in the same frames that page was rendering in. Measured
   * in dev: 0.66s from tap to first movement, which then landed inside a 267ms frame, so
   * the pill lurched most of the way at once. Moving it on the tap puts the travel in the
   * quiet moment while the router fetches, where it reads as the answer to the touch.
   *
   * Keyed to the path it was tapped from, so the real active item takes over the moment
   * the route changes; a navigation that never lands lets go after a few seconds.
   */
  const [pendingNav, setPendingNav] = useState<{ href: string; from: string } | null>(
    null
  );
  function markPending(href: string) {
    const next = { href, from: pathname };
    setPendingNav(next);
    window.setTimeout(() => setPendingNav((p) => (p === next ? null : p)), 4000);
  }
  const pendingEntryIndex =
    pendingNav && pendingNav.from === pathname
      ? draggableEntries.findIndex(
          (entry) => entry.type === "link" && entry.href === pendingNav.href
        )
      : -1;

  const activeEntryIndex =
    pendingEntryIndex >= 0
      ? pendingEntryIndex
      : draggableEntries.findIndex((entry) =>
          entry.type === "more" ? moreActive : isNavActive(pathname, entry.href)
        );

  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  // Whichever item currently has a finger/pointer down on it — set the
  // instant the press starts (unlike dragIndex, not gated by the drag
  // threshold) and follows the drag if one develops. Independent of which
  // item is the *active* route, so pressing an inactive item still grows
  // its icon/label even though it has no capsule behind it.
  const [pressedItemIndex, setPressedItemIndex] = useState<number | null>(
    null
  );
  const itemRefs = useRef<Array<HTMLElement | null>>([]);
  const itemCentersRef = useRef<number[]>([]);
  const dragStartXRef = useRef<number | null>(null);
  // The finger's x during a drag, in px from the row's left edge. A motion value, not
  // state: the glass lens follows it every frame without re-rendering the bar.
  const dragX = useMotionValue(0);
  const listLeftRef = useRef(0);
  const draggedPastThresholdRef = useRef(false);
  const suppressNextClickRef = useRef(false);
  // Mirrors `dragIndex` state but updates synchronously and is read on
  // pointerup — the state value can't be trusted there since there's no
  // guarantee React has re-rendered (and rebound this handler via the
  // latest closure) between the final pointermove and the pointerup that
  // follows it, especially for a fast flick.
  const dragIndexRef = useRef<number | null>(null);

  const highlightIndex =
    isDragging && dragIndex !== null ? dragIndex : activeEntryIndex;

  /**
   * One pill for the whole bar, moved with a CSS transform transition.
   *
   * It used to be a Motion `layoutId` span re-mounted inside whichever item was active: a
   * JavaScript-driven layout animation, so every long frame on the main thread was a
   * visible stall in its travel, and a route change is exactly when those frames happen.
   * A transform transition, once started, is run by the compositor and keeps gliding
   * while the page renders. The pill's box is measured from each item's oval, so it
   * lands exactly where the old per-item pill sat.
   */
  const listRef = useRef<HTMLUListElement | null>(null);
  const ovalRefs = useRef<Array<HTMLElement | null>>([]);
  const [ovals, setOvals] = useState<
    Array<{ x: number; y: number; w: number; h: number }>
  >([]);
  const [listSize, setListSize] = useState<{ w: number; h: number } | null>(null);
  // True once the glass lens has drawn; until then (and whenever it can't) the CSS pill
  // below is the highlight.
  const [lensReady, setLensReady] = useState(false);
  const handleLensReady = useCallback((ready: boolean) => setLensReady(ready), []);
  // Transitions switch on only after the first placement, so the pill appears in place
  // rather than sliding in from the corner of the bar.
  const [pillReady, setPillReady] = useState(false);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    let raf = 0;
    // A ResizeObserver reports once on observe, so this also takes the first measurement.
    const observer = new ResizeObserver(() => {
      const base = list.getBoundingClientRect();
      setListSize({ w: base.width, h: base.height });
      setOvals(
        ovalRefs.current.slice(0, draggableEntries.length).map((el) => {
          const r = el?.getBoundingClientRect();
          return r
            ? { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height }
            : { x: 0, y: 0, w: 0, h: 0 };
        })
      );
      raf = requestAnimationFrame(() => setPillReady(true));
    });
    observer.observe(list);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [draggableEntries.length]);

  // With no active item (a page that isn't in the bar) the pill fades where it last sat
  // instead of snapping to the first slot.
  const [lastPillIndex, setLastPillIndex] = useState(-1);
  if (highlightIndex >= 0 && highlightIndex !== lastPillIndex) {
    setLastPillIndex(highlightIndex);
  }
  const pillBox = ovals[highlightIndex >= 0 ? highlightIndex : lastPillIndex];
  // How far a dragged lens may travel: from the first tab's centre to the last's.
  const dragBounds = useMemo(() => {
    const first = ovals[0];
    const last = ovals[ovals.length - 1];
    return first && last
      ? { min: first.x + first.w / 2, max: last.x + last.w / 2 }
      : { min: 0, max: 0 };
  }, [ovals]);

  function closestEntryIndexForX(clientX: number) {
    let bestIndex = 0;
    let bestDist = Infinity;
    itemCentersRef.current.forEach((center, i) => {
      const dist = Math.abs(clientX - center);
      if (dist < bestDist) {
        bestDist = dist;
        bestIndex = i;
      }
    });
    return bestIndex;
  }

  function handlePointerDown(e: ReactPointerEvent<HTMLUListElement>) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    dragStartXRef.current = e.clientX;
    listLeftRef.current = e.currentTarget.getBoundingClientRect().left;
    draggedPastThresholdRef.current = false;
    dragIndexRef.current = null;
    itemCentersRef.current = itemRefs.current.map((el) => {
      const r = el?.getBoundingClientRect();
      return r ? r.left + r.width / 2 : 0;
    });
    setPressedItemIndex(closestEntryIndexForX(e.clientX));
  }

  function handlePointerMove(e: ReactPointerEvent<HTMLUListElement>) {
    if (dragStartXRef.current === null) return;
    const dx = Math.abs(e.clientX - dragStartXRef.current);
    if (!draggedPastThresholdRef.current && dx > DRAG_THRESHOLD_PX) {
      draggedPastThresholdRef.current = true;
      setIsDragging(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Invalid/inactive pointer id (e.g. synthetic events) — the drag
        // still works via clientX tracking, capture is just an enhancement.
      }
    }
    if (draggedPastThresholdRef.current) {
      e.preventDefault();
      dragX.set(e.clientX - listLeftRef.current);
      const idx = closestEntryIndexForX(e.clientX);
      dragIndexRef.current = idx;
      setDragIndex(idx);
      setPressedItemIndex(idx);
    }
  }

  function endDrag(navigate: boolean) {
    const idx = dragIndexRef.current;
    if (navigate && draggedPastThresholdRef.current && idx !== null) {
      // Real touch drags past the browser's own drag threshold never fire a
      // trailing click at all, so this flag would otherwise stay armed
      // forever and silently eat the user's next unrelated tap — clear it
      // on a short timer so it can only ever suppress a click that follows
      // *this* gesture within a beat, not some later one.
      suppressNextClickRef.current = true;
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 500);
      const entry = draggableEntries[idx];
      if (entry?.type === "more") {
        moreOpenedByKeyboard.current = false;
        setMoreOpen(true);
      } else if (entry) {
        markPending(entry.href);
        router.push(entry.href);
      }
    }
    dragStartXRef.current = null;
    draggedPastThresholdRef.current = false;
    dragIndexRef.current = null;
    setIsDragging(false);
    setDragIndex(null);
    setPressedItemIndex(null);
  }

  function handlePointerUp() {
    endDrag(true);
  }

  function handlePointerCancel() {
    endDrag(false);
  }

  function handleClickCapture(e: React.MouseEvent) {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      e.preventDefault();
      e.stopPropagation();
    }
  }

  return (
    <>
      <nav
        className="fixed inset-x-0 bottom-0 z-40 flex justify-center px-3 pb-[calc(0.875rem+env(safe-area-inset-bottom))] md:hidden"
        aria-label="Main navigation"
      >
        {/* Scrim behind the now-transparent pill — grounds it against
         * whatever's scrolling underneath so it stays readable without
         * giving the pill itself an opaque fill.
         *
         * It fades to the page background, not to black. The pill is glass: it is
         * painted over whatever sits behind it, and this scrim IS what sits behind it.
         * A black wash therefore did not ground the pill against the page — it became
         * the pill's backdrop, and a translucent white pill over 25% black renders as a
         * grey slab rather than as frosted glass. Fading to `--background` gives the
         * glass the page colour to frost, which is what it was designed to sit on.
         *
         * Dark mode keeps its black wash: there the pill is meant to read dark, and the
         * scrim is also what keeps the portalled starfield from showing through the nav. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-36 bg-gradient-to-t from-background/80 via-background/30 to-transparent dark:from-black/45 dark:via-black/15"
        />

        <div className="relative w-full max-w-lg">
          <div className="liquid-glass liquid-glass-pill" aria-hidden="true" />

          {/*
            The view-transition name sits on the list, not on the <nav>.
            An element with `view-transition-name` becomes a backdrop root, so while it
            was on the <nav> the glass pill inside had nothing behind it to sample and
            `backdrop-filter` silently did nothing — which is why the nav depended on a
            black scrim to stay readable in the first place. On the list it still names
            the one part that must persist across a route change, and the pill beneath it
            can actually frost the page. Moving it back up re-breaks the blur.
          */}
          <ul
            ref={listRef}
            style={{ viewTransitionName: "app-mobile-nav" }}
            className={cn("relative z-10 touch-none", TAB_ROW_CLASS)}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            onClickCapture={handleClickCapture}
            onDragStart={(e) => e.preventDefault()}
          >
            <span
              data-nav-pill
              aria-hidden
              className={cn(
                "pointer-events-none absolute top-0 left-0 rounded-full bg-white/70 shadow-sm ring-1 ring-black/[0.04] dark:bg-white/10 dark:ring-white/10",
                pillReady &&
                  "transition-[transform,opacity] duration-[280ms] ease-[var(--ease-glide)]"
              )}
              style={
                pillBox
                  ? {
                      width: pillBox.w,
                      height: pillBox.h,
                      transform: `translate3d(${pillBox.x}px, ${pillBox.y}px, 0)`,
                      opacity: highlightIndex >= 0 && !lensReady ? 1 : 0,
                    }
                  : { opacity: 0 }
              }
            />
            {/*
              `myIndex` is the entry index (see `navEntryIndex`), not the map index — the
              two differ by one after Capture.
            */}
            {bottomNav.map((item, navIndex) => {
              const myIndex = navEntryIndex[navIndex];
              if ("id" in item && item.id === "more") {
                const displayActive = myIndex === highlightIndex;
                const Icon = item.icon;
                return (
                  <li key="more" className="flex min-w-0 justify-center">
                    <button
                      type="button"
                      ref={(el) => {
                        itemRefs.current[myIndex] = el;
                      }}
                      onClick={(e) => {
                        // A keyboard activation synthesises a click with no pointer
                        // behind it, and reports `detail` 0.
                        moreOpenedByKeyboard.current = e.detail === 0;
                        setMoreOpen(true);
                      }}
                      className={tabItemClass(displayActive)}
                    >
                      <span
                        ref={(el) => {
                          ovalRefs.current[myIndex] = el;
                        }}
                        className={TAB_OVAL_CLASS}
                      >
                        <span
                          className={TAB_CONTENT_CLASS}
                          style={tabContentStyle(myIndex === pressedItemIndex)}
                        >
                          {/* Radar behind More: the door carries its "new suggestions" shimmer. */}
                          <RadarShimmerIcon icon={Icon} radar={moreNav.some((m) => m.href === "/radar")} className="size-[18px]" />
                          <span>{item.label}</span>
                          {moreNav.some((m) => m.href === "/radar") && <RadarNewText />}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              }

              const navItem = item as (typeof APP_NAV)[number];
              const Icon = navItem.icon;
              const isCapture = navItem.href === "/capture";

              if (isCapture) {
                return (
                  <li key={navItem.href} className="flex min-w-0 justify-center">
                    {/* Tap opens the Voice tab; hold records a note straight from here. */}
                    <MobileCaptureButton
                      label={navItem.label}
                      icon={Icon}
                      reducedMotion={reducedMotion}
                    />
                  </li>
                );
              }

              const displayActive = myIndex === highlightIndex;

              return (
                <li key={navItem.href} className="flex min-w-0 justify-center">
                  <IntentLink
                    href={navItem.href}
                    // Touch-start upgrades it to a full prefetch ~100 ms before the tap's click.
                    prefetch={fullPrefetch(navItem, isNavActive(pathname, navItem.href))}
                    aria-current={isNavActive(pathname, navItem.href) ? "page" : undefined}
                    ref={(el) => {
                      itemRefs.current[myIndex] = el;
                    }}
                    onClick={(e) => {
                      if (
                        e.defaultPrevented ||
                        e.button !== 0 ||
                        e.metaKey ||
                        e.ctrlKey ||
                        e.shiftKey ||
                        e.altKey
                      ) {
                        return;
                      }
                      markPending(navItem.href);
                    }}
                    draggable={false}
                    className={tabItemClass(displayActive)}
                  >
                    <span
                      ref={(el) => {
                        ovalRefs.current[myIndex] = el;
                      }}
                      className={TAB_OVAL_CLASS}
                    >
                      <NavPendingDot className="top-0.5 right-1.5" />
                      <span
                        className={TAB_CONTENT_CLASS}
                        style={tabContentStyle(myIndex === pressedItemIndex)}
                      >
                        <RadarShimmerIcon icon={Icon} radar={navItem.href === "/radar"} className="size-[18px]" />
                        <span>{navItem.label}</span>
                        {navItem.href === "/radar" && <RadarNewText />}
                      </span>
                    </span>
                  </IntentLink>
                </li>
              );
            })}
          </ul>

          {/* Beside the list, never inside it: the lens can't take the list's
            view-transition name or wrap the Capture circle (see tab-row-face.tsx). */}
          {!reducedTransparency && pillBox && listSize && listSize.w > 0 && (
            <NavLens
              pillBox={pillBox}
              listSize={listSize}
              visible={highlightIndex >= 0}
              reducedMotion={reducedMotion}
              items={faceItems}
              entryIndex={navEntryIndex}
              highlightIndex={highlightIndex}
              pressedIndex={pressedItemIndex}
              pendingIndex={pendingEntryIndex}
              lifted={pressedItemIndex !== null && pressedItemIndex === highlightIndex}
              dragging={isDragging}
              dragX={dragX}
              dragBounds={dragBounds}
              onReady={handleLensReady}
            />
          )}
        </div>
      </nav>

      <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
        <SheetContent
          ref={morePanelRef}
          side="bottom"
          initialFocus={() =>
            moreOpenedByKeyboard.current ? true : morePanelRef.current
          }
          // The container takes focus on touch opens (see `initialFocus`); an outline
          // around a non-interactive dialog frame conveys nothing, so it has none. The
          // rows inside keep their own focus styles.
          className="gap-0 pb-[max(0.5rem,env(safe-area-inset-bottom))] outline-none"
        >
          {/* A grabber, not a title bar.
           *
           * The sheet is opened by tapping a control labelled "More", so a heading
           * repeating the word is weight without information. The handle says the same
           * thing the heading was there to say — this is a panel that came up — in a
           * quarter of the height and none of the voice. The accessible name stays; a
           * dialog still has to announce itself. */}
          {/* The band is as tall as the sheet's close button (pinned `top-3`, 32px): with
           * only the grabber's own height here, the first row rose into that corner and
           * the close button sat on top of "Ask your network". */}
          <div className="flex h-11 shrink-0 justify-center pt-3" aria-hidden="true">
            <div className="h-1 w-9 rounded-full bg-foreground/15" />
          </div>
          <SheetHeader className="sr-only">
            <SheetTitle>More</SheetTitle>
          </SheetHeader>

          <nav aria-label="More" className="flex flex-col gap-1 px-1 py-2">
            <button
              type="button"
              onClick={() => {
                setMoreOpen(false);
                window.dispatchEvent(new Event(OPEN_ASK_BAR_EVENT));
              }}
              className="flex items-center gap-3 rounded-xl px-3 py-3 text-sm text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
            >
              <MessageCircleQuestionMark className="h-5 w-5 shrink-0" />
              Ask your network
            </button>
            {/* A labelled row in the list of destinations, alongside the fast path in the
                header. Still gated with the widget, or it becomes a button that asks a
                component that is not mounted to open. */}
            {!hidden.has(FEEDBACK_SURFACE_KEY) && (
            <button
              type="button"
              onClick={() => {
                setMoreOpen(false);
                // No origin worth growing from: this sheet is itself closing.
                requestFeedbackOpen(FEEDBACK_ANCHOR_FALLBACK);
              }}
              className="flex items-center gap-3 rounded-xl px-3 py-3 text-sm text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
            >
              <MessageSquarePlus className="h-5 w-5 shrink-0" />
              Send feedback
            </button>
            )}
            {moreNav.map((item) => {
              const active = isNavActive(pathname, item.href);
              const Icon = item.icon;
              return (
                // IntentLink, like the bottom bar: a touch on a row prefetches the page whole,
                // so Meetings, Events, Radar or Imports opened from here skip the skeleton.
                <IntentLink
                  key={item.href}
                  href={item.href}
                  prefetch={fullPrefetch(item, active)}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setMoreOpen(false)}
                  className={cn(
                    "relative flex items-center gap-3 rounded-xl px-3 py-3 text-sm transition-colors",
                    active
                      ? "bg-muted text-foreground"
                      : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                  )}
                >
                  <RadarShimmerIcon icon={Icon} radar={item.href === "/radar"} className="h-5 w-5 shrink-0" />
                  {item.label}
                  {item.href === "/radar" && <RadarNewText />}
                  {isHrefComingSoon(item.href, comingSoon) ? (
                    <span className="rounded-full border border-warning/40 px-1.5 py-px text-3xs uppercase tracking-wide text-warning">
                      Soon
                    </span>
                  ) : (
                    <TierTag plans={tierTags[surfaceKeyForHref(item.href) ?? ""]} />
                  )}
                  <NavPendingDot className="top-1/2 right-3 -translate-y-1/2" />
                </IntentLink>
              );
            })}
          </nav>

          <div className="mt-4 flex items-center justify-between border-t border-border/70 px-3 py-4">
            <div className="flex items-center gap-3">
              {clerkOn ? (
                <>
                  <UserButton appearance={clerkAppearance} />
                  <span className="text-sm text-muted-foreground">Account</span>
                </>
              ) : demoMode ? (
                <p className="text-xs text-muted-foreground">
                  Demo mode — add Clerk keys to enable auth
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">Sign in required</p>
              )}
            </div>
            <ThemeToggle />
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
