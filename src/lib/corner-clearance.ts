"use client";

import { useEffect, useId, type RefObject } from "react";

/**
 * Raising the shared bottom-right corner.
 *
 * Toasts are interactive again (hover pauses, click dismisses, drag flings), so
 * they hit-test — which is exactly what `globals.css` used to disable, because a
 * toast covering the Capture review card's Accept button meant the click did
 * nothing, twice in a row, on the demo's worst possible step. These hooks are
 * what replaces that blanket fix: a page that owns this corner raises it while
 * it needs it, and the toast stack moves out of the way.
 *
 * The lift is set on `<html>` rather than on a wrapper because the toaster is
 * portalled to `<body>`, so it is not a descendant of anything a page could
 * scope a variable to.
 *
 * Claims are ref-counted and the corner takes the MAX of the live ones. Capture's
 * review step and the constellation's full screen never co-occur, but the guided
 * tour's coach rail can sit on the same screen as either, which is the third
 * claimant this store was always going to need.
 */

const LIFT_VAR = "--orbit-corner-lift";
const SHIFT_VAR = "--orbit-corner-shift";
const DOCK_VAR = "--orbit-dock-w";
const RAIL_VAR = "--orbit-rail-clear";

/**
 * One ref-counted claim store per CSS variable: the variable holds the MAX of the live
 * claims, and is removed (falling back to theme.css's 0px) when none are left.
 */
function claimStore(cssVar: string) {
  const claims = new Map<string, number>();
  return (id: string, px: number | null) => {
    if (px == null || px <= 0) claims.delete(id);
    else claims.set(id, px);
    let max = 0;
    for (const v of claims.values()) if (v > max) max = v;
    const root = document.documentElement;
    if (max > 0) root.style.setProperty(cssVar, `${max}px`);
    else root.style.removeProperty(cssVar);
  };
}

/**
 * Set (or clear, with null) one claimant's lift. Safe to call every measurement.
 *
 * For rows that are part of the page (Capture's Accept row, the chat composer): they move
 * when the page scrolls, so pages never reserve room for this lift (theme.css).
 */
export const claimCornerLift = claimStore(LIFT_VAR);

/**
 * The same for a bar fixed along the bottom of the screen (`useCornerClearanceBesideBar`).
 * Its own store, and its own variable, because a fixed bar holds still while the page
 * scrolls, so pages DO reserve room for it (`--orbit-corner-reserve`).
 */
export const claimBarLift = claimStore("--orbit-bar-lift");

/**
 * Set (or clear, with null) one claimant's leftward shift of the corner.
 *
 * For floating windows anchored to the right edge (notifications, feedback): the toast
 * column and the job stack slide to the window's left instead of landing on it. Only
 * honoured at `md`+ in theme.css — below that the window is (nearly) full width and there
 * is no room beside it, so toasts overlay it there.
 */
export const claimCornerShift = claimStore(SHIFT_VAR);

/**
 * Set (or clear, with null) the width the feedback dock takes from the page. Same store
 * shape as the shift, but a different variable: the shift also belongs to the notifications
 * window, which overlays the page and must not narrow it. Read by theme.css (`[data-dock-squeeze]`)
 * and by the fixed controls that sit on the right edge (bell, feedback button, ask bar, A-Z rail).
 */
export const claimDockWidth = claimStore(DOCK_VAR);

/** Narrow the page by `px` for as long as `enabled` holds. */
export function useDockWidth(px: number, enabled: boolean) {
  const id = useId();
  useEffect(() => {
    if (!enabled) return;
    claimDockWidth(id, px);
    return () => claimDockWidth(id, null);
  }, [id, px, enabled]);
}

/** Shift the corner left by `px` for as long as `enabled` holds. Release keys off the flag, not unmount. */
export function useCornerShift(px: number, enabled: boolean) {
  const id = useId();
  useEffect(() => {
    if (!enabled) return;
    claimCornerShift(id, px);
    return () => claimCornerShift(id, null);
  }, [id, px, enabled]);
}

/**
 * Raise the corner just far enough to clear the top edge of `ref`.
 *
 * For actions that are in-flow rather than corner-anchored — the Capture review
 * card's Accept row is a plain grid whose viewport position depends on the
 * card's height and the scroll offset — where no fixed number is right at every
 * viewport size. Measuring is what makes this hold in both the compact and full
 * layouts without either of them knowing about it.
 */
export function useCornerClearanceAbove(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
  gap = 8
) {
  const id = useId();
  useEffect(() => {
    if (!enabled) {
      claimCornerLift(id, null);
      return;
    }

    const measure = () => {
      const el = ref.current;
      if (!el) return;
      // Distance from the viewport bottom up to the element's top edge. Clamped
      // at 0 so an element scrolled off the bottom never pulls the corner down
      // past its own baseline.
      const lift = Math.max(
        0,
        window.innerHeight - el.getBoundingClientRect().top + gap
      );
      claimCornerLift(id, lift);
    };

    measure();

    const observer = new ResizeObserver(measure);
    if (ref.current) observer.observe(ref.current);
    window.addEventListener("resize", measure);
    // Capture phase: the review card scrolls inside its own container in the
    // compact layout, and a scroll event there does not bubble to window.
    window.addEventListener("scroll", measure, true);

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
      claimCornerLift(id, null);
    };
  }, [id, ref, enabled, gap]);
}

/**
 * Set (or clear, with null) one edge rail's clearance. The values are CSS lengths, usually a
 * theme.css variable whose size follows the breakpoint, so the store composes them with
 * `max()` rather than comparing numbers: the corner column stands clear of the widest rail
 * that is mounted.
 */
export const claimEdgeRail = (() => {
  const claims = new Map<string, string>();
  return (id: string, css: string | null) => {
    if (css == null) claims.delete(id);
    else claims.set(id, css);
    const root = document.documentElement;
    if (claims.size) root.style.setProperty(RAIL_VAR, `max(${[...claims.values()].join(", ")})`);
    else root.style.removeProperty(RAIL_VAR);
  };
})();

/**
 * Keep the corner column (toasts, the job stack, Cosmo, the survey) beside a page's own rail
 * on the right edge, for as long as the rail is mounted and `enabled` holds. `css` is the
 * rail's clearance, e.g. `var(--orbit-letter-rail-clear)`.
 */
export function useEdgeRailClearance(css: string, enabled = true) {
  const id = useId();
  useEffect(() => {
    if (!enabled) return;
    claimEdgeRail(id, css);
    return () => claimEdgeRail(id, null);
  }, [id, css, enabled]);
}

type Span = { left: number; right: number };

/**
 * How far the corner has to rise to clear a bar along the bottom of the screen, or null when
 * the two do not meet: the bar's span and the corner column's are side by side, or apart.
 * `barTop` is the bar's top edge measured up from the bottom of the screen.
 */
export function liftBesideBar(bar: Span, column: Span, barTop: number, gap: number): number | null {
  const overlap = Math.min(bar.right, column.right) - Math.max(bar.left, column.left);
  return overlap > 0 ? Math.ceil(barTop + gap) : null;
}

let columnProbe: HTMLDivElement | null = null;

/**
 * Where the corner column stands across the screen right now, whether or not anything is
 * showing in it. Measured off an invisible box positioned with the column's own variables,
 * so every shift (an open window, the dock, an edge rail) is already in the answer.
 */
export function cornerColumnSpan(): Span {
  if (!columnProbe || !columnProbe.isConnected) {
    columnProbe = document.createElement("div");
    columnProbe.setAttribute("aria-hidden", "true");
    columnProbe.style.cssText =
      "position:fixed;bottom:0;height:0;visibility:hidden;pointer-events:none;" +
      "right:var(--orbit-toast-right);width:var(--orbit-corner-width)";
    document.body.appendChild(columnProbe);
  }
  const r = columnProbe.getBoundingClientRect();
  return { left: r.left, right: r.right };
}

/**
 * Raise the corner above a bar that floats along the bottom of the screen (the ask bar),
 * but only where the two would meet: a narrow screen, an open window pushing the column
 * left. Wide screens leave the corner where it is.
 *
 * Measured from layout, not from where the bar is painted: `anchorRef` is the bar's fixed,
 * full-width box (its padding is the bar's own inset), `rowRef` the part that must stay
 * clear, and `maxWidthPx` the widest the bar gets. So a bar sliding out of view on scroll,
 * or springing wider as it opens, does not move the corner while it goes.
 */
export function useCornerClearanceBesideBar(
  anchorRef: RefObject<HTMLElement | null>,
  rowRef: RefObject<HTMLElement | null>,
  maxWidthPx: number,
  enabled: boolean,
  gap = 8
) {
  const id = useId();
  useEffect(() => {
    if (!enabled) {
      claimBarLift(id, null);
      return;
    }
    let claimed: number | null = null;
    const measure = () => {
      const anchor = anchorRef.current;
      const row = rowRef.current;
      if (!anchor || !row) return;
      const cs = getComputedStyle(anchor);
      if (cs.display === "none") {
        if (claimed !== null) claimBarLift(id, (claimed = null));
        return;
      }
      const box = anchor.getBoundingClientRect();
      const left = box.left + parseFloat(cs.paddingLeft);
      const right = box.right - parseFloat(cs.paddingRight);
      const half = Math.min(maxWidthPx, right - left) / 2;
      const centre = (left + right) / 2;
      const lift = liftBesideBar(
        { left: centre - half, right: centre + half },
        cornerColumnSpan(),
        parseFloat(cs.bottom) + row.offsetHeight,
        gap
      );
      // Only on a change: a claim writes <html>'s style, which the observer below watches.
      if (lift !== claimed) claimBarLift(id, (claimed = lift));
    };

    // At most one measurement a frame, whatever asked for it.
    let frame = 0;
    const schedule = () => {
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          measure();
        });
      }
    };

    measure();
    const resize = new ResizeObserver(schedule);
    if (rowRef.current) resize.observe(rowRef.current);
    // The column's variables (an open window's shift, the dock, an edge rail) live on
    // <html>, whose style is also written every scroll and every frame of a card's
    // animation. Only a change to one of those three is worth a look.
    const root = document.documentElement;
    const columnVars = () =>
      [SHIFT_VAR, DOCK_VAR, RAIL_VAR].map((v) => root.style.getPropertyValue(v)).join("|");
    let seen = columnVars();
    const vars = new MutationObserver(() => {
      const now = columnVars();
      if (now === seen) return;
      seen = now;
      schedule();
    });
    vars.observe(root, { attributes: true, attributeFilter: ["style"] });
    window.addEventListener("resize", schedule);
    return () => {
      resize.disconnect();
      vars.disconnect();
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
      claimBarLift(id, null);
    };
  }, [id, anchorRef, rowRef, maxWidthPx, enabled, gap]);
}
