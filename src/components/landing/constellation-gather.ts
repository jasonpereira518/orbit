import { LANDING_HEADER_SCROLL_OFFSET } from "@/components/landing/landing-sections";
import { scrub01 } from "@/lib/motion";

/**
 * Moves the landing page's constellation (constellation-figure.tsx) with the scroll, and only with
 * the scroll: loose stars gather into their groups, then the lines draw and the names come up.
 * Scrolling up undoes it. When the page stops, it glides to rest and draws no frames.
 * Everything it needs is in the markup's data attributes, written there by constellation-figure.tsx.
 */

/** How far down the window the drawing's middle is (0 top, 1 bottom) when it starts and is done.
 * In a short window it is done sooner: once its top is below the header, where the menu link lands. */
const START = 1;
const DONE = 0.53;
const GLIDE = 0.1; // seconds; how softly it follows the scroll

/** 0 before `a`, 1 after `b`, easing at both ends. */
function ease(v: number, a: number, b: number) {
  const t = scrub01(v, a, b);
  return t * t * (3 - 2 * t);
}

/** Starts it in `root` (one drawing per screen size inside) and returns the function that ends it. */
export function gatherStars(root: HTMLElement) {
  const ends = Array.from(root.children, (sky) => gather(sky as HTMLElement));
  return () => ends.forEach((end) => end());
}

function gather(sky: HTMLElement) {
  const parts = (name: string) =>
    Array.from(sky.querySelectorAll<HTMLElement | SVGElement>(`[data-${name}]`), (el) => ({
      style: el.style,
      n: el.dataset[name]!.split(" ").map(Number),
    }));
  const stars = parts("star");
  const lines = parts("line");
  const comings = parts("in");
  const goings = parts("out");

  /** Draws it `p` of the way through: 0 all loose, 1 finished. */
  const draw = (p: number) => {
    for (const { style, n: [x, y, fromX, fromY, leaves, lands, rest] } of stars) {
      const go = ease(p, leaves, lands);
      const bend = Math.sin(go * Math.PI) * 0.14; // on a curve, not straight home
      const dx = x - fromX;
      const dy = y - fromY;
      const lit = ease(p, lands - 0.09, lands + 0.01);
      style.transform = `translate(${fromX + dx * go - dy * bend}px, ${fromY + dy * go + dx * bend}px) scale(${0.8 + 0.2 * lit})`;
      style.opacity = String(0.62 + (rest - 0.62) * lit);
    }
    for (const { style, n: [from, to] } of lines) {
      const t = ease(p, from, to);
      style.strokeDashoffset = String(1 - t);
      style.opacity = t ? "1" : "0"; // a round end would show as a dot
    }
    for (const { style, n: [from] } of comings) style.opacity = String(ease(p, from, from + 0.1));
    for (const { style, n: [from] } of goings) style.opacity = String(1 - ease(p, from, from + 0.1));
  };

  let p = NaN; // NaN until it comes into view
  let raf = 0;
  let last = 0; // 0 when starting from rest
  let inView = false;

  const frame = (now: number) => {
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 0.016;
    last = now;
    const { top, height } = sky.getBoundingClientRect();
    const vh = window.innerHeight;
    const done = Math.max(DONE, (height / 2 + LANDING_HEADER_SCROLL_OFFSET) / vh);
    const goal = scrub01((top + height / 2) / vh, START, done);
    if (Number.isNaN(p)) p = goal;
    p += (goal - p) * (1 - Math.exp(-dt / GLIDE));
    if (Math.abs(goal - p) < 0.001) p = goal;
    draw(p);
    raf = p === goal ? 0 : requestAnimationFrame(frame);
    if (!raf) last = 0;
  };
  const wake = () => {
    if (inView && !raf) raf = requestAnimationFrame(frame);
  };

  // Out of view it does nothing at all. The margin lets it scatter before it is seen. The drawing
  // for the other screen size has no box, so it never comes into view.
  const seen = new IntersectionObserver(
    ([e]) => {
      cancelAnimationFrame(raf);
      raf = last = 0;
      p = NaN;
      inView = e.isIntersecting;
      wake();
    },
    { rootMargin: "25% 0px" }
  );
  seen.observe(sky);
  window.addEventListener("scroll", wake, { passive: true });
  window.addEventListener("resize", wake);

  return () => {
    inView = false;
    cancelAnimationFrame(raf);
    seen.disconnect();
    window.removeEventListener("scroll", wake);
    window.removeEventListener("resize", wake);
    for (const { style } of [...stars, ...lines, ...comings, ...goings]) {
      style.transform = style.opacity = style.strokeDashoffset = "";
    }
  };
}
