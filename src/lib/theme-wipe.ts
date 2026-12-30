import { flushSync } from "react-dom";
import { prefersReducedMotion } from "@/lib/motion-preference";

type ViewTransitionDoc = Document & {
  startViewTransition?: (update: () => void) => { ready: Promise<void>; finished: Promise<void> };
};

/** The centre of whatever was pressed, as the wipe's origin. */
export function wipeOrigin(el: Element) {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/**
 * Switch the theme with the new one spreading out in a circle from `origin` (moment 9).
 *
 * `setTheme` from next-themes only applies the class in an effect, so the class is set here
 * inside the transition's update, and the React state follows under flushSync. Without View
 * Transitions, under reduced motion, without an origin, or when the page already looks like
 * `next`, it is a plain switch.
 */
export function switchTheme(next: string, setTheme: (theme: string) => void, origin?: { x: number; y: number }) {
  const root = document.documentElement;
  const resolved =
    next === "system" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : next;
  const doc = document as ViewTransitionDoc;
  if (
    !origin ||
    !doc.startViewTransition ||
    root.classList.contains("dark") === (resolved === "dark") ||
    prefersReducedMotion()
  ) {
    setTheme(next);
    return;
  }

  root.classList.add("theme-wiping");
  const transition = doc.startViewTransition(() => {
    root.classList.toggle("dark", resolved === "dark");
    root.classList.toggle("light", resolved === "light");
    root.style.colorScheme = resolved;
    flushSync(() => setTheme(next));
  });
  transition.ready
    .then(() => {
      const { x, y } = origin;
      const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
      root.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
        { duration: 450, easing: "cubic-bezier(0.22, 1, 0.36, 1)", pseudoElement: "::view-transition-new(root)" }
      );
    })
    .catch(() => {});
  const done = () => root.classList.remove("theme-wiping");
  void transition.finished.then(done, done);
}
