"use client";

import { useEffect, useRef, type RefObject } from "react";
import { overlayOpen } from "@/lib/overlay-open";
import { triageCommandFor, type TriageCommand } from "@/lib/triage-keys";

/**
 * The reminders queue's shortcuts. The decision (which key, and when to stay out of the
 * way) is `triageCommandFor`; this only wires it to the window. The handler is read from a
 * ref so the listener is attached once, not on every render of a busy queue.
 *
 * Scoped to `scopeRef` (SC 2.1.4): a single letter only counts while focus is inside the
 * reminders stage, or while nothing has focus (the page as loaded, or after the focused row
 * was removed). Focus in the sidebar, the ask bar or a toast leaves every key alone.
 */
export function useTriageKeys(
  onCommand: (command: TriageCommand, event: KeyboardEvent) => void,
  scopeRef?: RefObject<HTMLElement | null>
) {
  const handler = useRef(onCommand);
  useEffect(() => {
    handler.current = onCommand;
  });

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (scopeRef && !withinScope(scopeRef.current, target)) return;
      const command = triageCommandFor({
        key: e.key,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        targetTag: target ? target.tagName.toLowerCase() : null,
        targetEditable: Boolean(target?.isContentEditable),
        overlayOpen: overlayOpen(),
      });
      if (!command) return;
      e.preventDefault();
      // Held down, these would go through the whole list.
      if (e.repeat && (command === "done" || command === "delete")) return;
      handler.current(command, e);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [scopeRef]);
}

function withinScope(scope: HTMLElement | null, target: HTMLElement | null) {
  if (!scope) return false;
  if (!target || target === document.body || target === document.documentElement) return true;
  return scope.contains(target);
}
