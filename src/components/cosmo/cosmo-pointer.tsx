"use client";
import { useEffect } from "react";
import { CosmoBuddy } from "./cosmo-buddy";
import { useSelectorRect } from "@/lib/tour/use-anchor-rect";
import { usePrefersReducedMotion } from "@/lib/use-prefers-reduced-motion";
import { advancePointing, markArrived, stopPointing, usePointing } from "@/lib/cosmo/pointer-store";
import "./cosmo.css";

/** How long a step waits for its control to show up (a page loading, a list arriving). */
const FIND_MS = 12_000;
/** How long the buddy stays on a control nobody clicks before it goes back to the mouse. */
const LINGER_MS = 30_000;

/**
 * Cosmo's hand, on screen for the whole call: its buddy cursor (CosmoBuddy) trails the mouse,
 * and when `point_at` names a control it flies there, with a soft ring around it. The person
 * clicks; the walk moves on (a nav link first when the control is on another page). Escape
 * sends it back. Pointing only shows; Cosmo's own `click` and `type_into` use the same cursor.
 */
export function CosmoPointer() {
  const pointing = usePointing();
  const step = pointing ? pointing.steps[pointing.index] : null;
  const phase = pointing?.phase ?? "point";
  const key = pointing ? `${pointing.id}:${pointing.index}` : "none";
  const reduced = usePrefersReducedMotion();
  const { rect, el, status } = useSelectorRect(step?.selector ?? null, key);

  // Bring it into view once it's there.
  useEffect(() => {
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight) el.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
  }, [el, reduced]);

  // The person's click on it (capture phase, so a control that stops propagation still counts).
  useEffect(() => {
    if (!step) return;
    const onClick = (event: MouseEvent) => {
      if (event.isTrusted && (event.target as Element | null)?.closest?.(step.selector)) advancePointing();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") stopPointing("The user put the pointer away.");
    };
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [step]);

  // Never point at nothing for long, and never sit on a control forever.
  const found = status === "found";
  useEffect(() => {
    if (!step || found) return;
    const timer = window.setTimeout(() => stopPointing(`The ${step.label} isn't on screen, so the pointer stopped.`), FIND_MS);
    return () => window.clearTimeout(timer);
  }, [step, found]);
  useEffect(() => {
    if (!step || !found || phase !== "point") return;
    const timer = window.setTimeout(
      () => stopPointing(`The user hasn't clicked the ${step.label}, so the pointer went back to them.`),
      LINGER_MS,
    );
    return () => window.clearTimeout(timer);
  }, [step, found, phase]);

  // The tip lands a little way into the control, below its middle so the arrow hangs off the
  // label instead of covering it; in a text field, where the writing starts.
  const target = rect
    ? {
        x: rect.left + (phase === "type" ? Math.min(rect.width / 2, 18) : Math.min(rect.width / 2, 40)),
        y: rect.top + (phase === "type" ? Math.min(rect.height / 2, 22) : Math.min(rect.height / 2 + 8, rect.height - 6)),
      }
    : null;
  return (
    <>
      {step && rect && (
        <div
          aria-hidden
          className="cosmo-ring pointer-events-none fixed z-[55]"
          style={{ left: rect.left - 6, top: rect.top - 6, width: rect.width + 12, height: rect.height + 12 }}
        />
      )}
      <CosmoBuddy target={target} flightKey={key} label={step?.label ?? null} phase={phase} reduced={reduced} onArrive={markArrived} />
      {/* One quiet line per step, never a running commentary. */}
      {step && (
        <p className="sr-only" aria-live="polite">
          Cosmo is pointing at the {step.label}.
        </p>
      )}
    </>
  );
}
