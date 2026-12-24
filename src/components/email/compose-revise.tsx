"use client";

import { Loader2, Undo2 } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Revise } from "@/lib/follow-up-drafts";

const CHANGES = [
  ["shorter", "Shorter"],
  ["warmer", "Warmer"],
  ["direct", "More direct"],
] as const satisfies readonly (readonly [Revise["how"], string])[];

// Disabled while a change runs, without dropping the keyboard focus of whoever pressed it.
const HELD = { focusableWhenDisabled: true, className: "aria-disabled:pointer-events-none aria-disabled:opacity-50" } as const;

/** The row under the message: Orbit's changes to the text on screen, and Undo. */
export function ComposeRevise({
  canChange,
  busy,
  disabled,
  onChange,
  onUndo,
}: {
  /** There is text, and someone it was written for. */
  canChange: boolean;
  /** The change being made, or null. */
  busy: Revise["how"] | null;
  disabled: boolean;
  /** Resolves to whether the change was made. */
  onChange: (how: Revise["how"], instruction?: string) => Promise<boolean>;
  /** Undefined when there is nothing to go back to. */
  onUndo?: () => void;
}) {
  const [asking, setAsking] = useState(false);
  // Kept when the box closes or the change isn't made: these are the person's words too.
  const [words, setWords] = useState("");
  const toggle = useRef<HTMLButtonElement>(null);

  /** Focus goes back to what opened the box, before the box takes it away with it. */
  function close() {
    // A change can land after they have gone back to the message: they stay there.
    if (document.activeElement?.id !== "compose-body") toggle.current?.focus();
    setAsking(false);
  }

  async function submit() {
    const instruction = words.trim();
    if (!instruction || disabled) return;
    if (await onChange("custom", instruction)) {
      setWords("");
      close();
    }
  }

  if (!canChange && !onUndo) return null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {canChange && (
          <>
            {CHANGES.map(([how, label]) => (
              <Button key={how} type="button" variant="outline" size="sm" disabled={disabled} {...HELD} onClick={() => void onChange(how)}>
                {busy === how && <Loader2 className="animate-spin" aria-hidden />}
                {label}
              </Button>
            ))}
            <Button ref={toggle} type="button" variant="outline" size="sm" disabled={disabled} {...HELD} aria-expanded={asking} onClick={() => setAsking(!asking)}>
              Tell Orbit what to change
            </Button>
          </>
        )}
        {onUndo && (
          <Button type="button" variant="ghost" size="sm" disabled={disabled} {...HELD} onClick={onUndo}>
            <Undo2 aria-hidden />
            Undo
          </Button>
        )}
      </div>
      {canChange && asking && (
        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            // This box, not the window around it.
            e.stopPropagation();
            close();
          }}
        >
          <Input
            aria-label="What should change?"
            placeholder="Mention the conference, drop the last line…"
            value={words}
            maxLength={500}
            onChange={(e) => setWords(e.target.value)}
            autoFocus
          />
          <Button type="submit" disabled={disabled || !words.trim()}>
            {busy === "custom" && <Loader2 className="animate-spin" aria-hidden />}
            Change it
          </Button>
        </form>
      )}
    </div>
  );
}
