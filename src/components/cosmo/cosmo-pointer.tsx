"use client";
import { useEffect } from "react";
import { CosmoBuddy } from "./cosmo-buddy";
import { useSelectorRect } from "@/lib/tour/use-anchor-rect";
import { usePrefersReducedMotion } from "@/lib/use-prefers-reduced-motion";
import { advancePointing, markArrived, stopPointing, usePointing } from "@/lib/cosmo/pointer-store";
import type { PointStep } from "@/lib/cosmo/pointing";
import "./cosmo.css";

/** How long a step waits for its control to show up (a page loading, a list arriving). */
const FIND_MS = 12_000;
/** How long the buddy stays on a control nobody clicks before it goes back to the mouse. */
const LINGER_MS = 30_000;

/**
 * What the bubble says on a step. Showing you the way, it says what to do there and how far
 * along you are ("Click · New reminder button · 2 of 4"); when Cosmo is the one clicking, just
 * the control's name.
 */
export function bubbleText(step: PointStep, index: number, total: number, showing: boolean): string {
  if (!showing) return step.label;
  const verb = step.action === "type" ? "Type here" : step.action === "view" ? "Look here" : "Click";
  return total > 1 ? `${verb} · ${step.label} · ${index + 1} of ${total}` : `${verb} · ${step.label}`;
}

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

  // What the person does moves the walk on (capture phase, so a control that stops propagation
  // still counts). A click on this step's control, or on a later one (they went ahead on their
  // own), counts as doing it, except a field: a field is done once they've typed in it and left
  // it (Tab, Enter, or clicking elsewhere), not on the click that puts the cursor in it.
  const index = pointing?.index ?? 0;
  const steps = pointing?.steps;
  const showing = pointing?.by === "you";
  useEffect(() => {
    if (!steps || !showing) return;
    const stepAt = (node: EventTarget | null) => {
      const el = node as Element | null;
      for (let i = steps.length - 1; i >= index; i--) if (el?.closest?.(steps[i].selector)) return i;
      return -1;
    };
    const filled = (node: EventTarget | null) => {
      const field = node as HTMLInputElement | HTMLTextAreaElement | null;
      return typeof field?.value === "string" && field.value.trim() !== "";
    };
    const onClick = (event: MouseEvent) => {
      if (!event.isTrusted) return;
      const at = stepAt(event.target);
      if (at < 0) return;
      // Clicking into the field it's waiting on isn't doing it; a later control is.
      if (at === index && steps[at].action === "type") return;
      advancePointing(at > index && steps[at].action === "type" ? at - 1 : at);
    };
    const onLeave = (event: FocusEvent) => {
      if (steps[index].action === "type" && stepAt(event.target) === index && filled(event.target)) advancePointing(index);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") stopPointing("The user put the pointer away.");
      // Enter in a one-line field is "done here"; in a text area it's a new line.
      if (event.key === "Enter" && event.isTrusted && event.target instanceof HTMLInputElement && steps[index].action === "type"
        && stepAt(event.target) === index && filled(event.target)) advancePointing(index);
    };
    document.addEventListener("click", onClick, true);
    document.addEventListener("focusout", onLeave, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("focusout", onLeave, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [steps, index, showing]);

  // Never point at nothing for long, and never sit on a control forever.
  const found = status === "found";
  useEffect(() => {
    if (!step || found) return;
    const timer = window.setTimeout(() => stopPointing(`The ${step.label} isn't on screen, so the pointer stopped.`), FIND_MS);
    return () => window.clearTimeout(timer);
  }, [step, found]);
  useEffect(() => {
    if (!step || !found || !showing) return;
    const timer = window.setTimeout(
      () => stopPointing(`The user hasn't ${step.action === "type" ? "filled in" : "clicked"} the ${step.label}, so the pointer went back to them.`),
      LINGER_MS,
    );
    return () => window.clearTimeout(timer);
  }, [step, found, showing]);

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
      <CosmoBuddy target={target} flightKey={key} label={step ? bubbleText(step, index, steps?.length ?? 1, pointing?.by === "you") : null} phase={phase} reduced={reduced} onArrive={markArrived} />
      {/* One quiet line per step, never a running commentary. */}
      {step && (
        <p className="sr-only" aria-live="polite">
          Cosmo is pointing at the {step.label}.
        </p>
      )}
    </>
  );
}
