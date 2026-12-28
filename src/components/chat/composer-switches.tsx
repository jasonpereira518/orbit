"use client";

import type { ReactNode } from "react";
import { Check, Globe, Telescope } from "lucide-react";

import { ComposerTip } from "@/components/chat/composer-tip";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { DeepChoice } from "@/lib/chat-deep-decision";
import type { WebChoice } from "@/lib/chat-web-decision";
import { cn } from "@/lib/utils";

type Choice = WebChoice | DeepChoice;
/** What each choice does, in the words the menu and the tooltip show. */
type Hints = Record<Choice, string>;
const CHOICES: ReadonlyArray<{ value: Choice; label: string }> = [
  { value: "auto", label: "Auto" },
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
];

const WEB_HINTS: Hints = {
  auto: "Searches the web only when a question needs it",
  on: "May search the web for every question in this chat",
  off: "Answers only from your own records",
};
const DEEP_HINTS: Hints = {
  auto: "Turns on only when a question needs your contacts and several web pages. It then takes a few minutes and uses more AI credits.",
  on: "A thorough answer to every question. Each takes a few minutes and uses more AI credits.",
  off: "Always a quick answer",
};

type SwitchProps = {
  choice: Choice;
  onChange: (next: Choice) => void;
  /** The last answer was one auto turned this on for. */
  autoOn: boolean;
  /** The step trail's line about what auto did on the last answer. */
  note: string | null;
  disabled?: boolean;
};

/**
 * A composer switch with three states: auto (the default) / on / off.
 *
 * Auto is the question's call, made on the server; an explicit off beats it. `note` is the last
 * answer's own words about what auto did, so the button can show that it turned itself on and
 * say why without the person opening anything. `autoOn` and `blocked` only count while the
 * choice is still auto.
 */
function AutoSwitch({
  name,
  icon,
  hints,
  choice,
  onChange,
  autoOn,
  blocked = false,
  note,
  disabled,
}: SwitchProps & { name: string; icon: ReactNode; hints: Hints; blocked?: boolean }) {
  const auto = choice === "auto";
  const lit = choice === "on" || (auto && autoOn);
  const state = auto && autoOn ? "auto, on for the last answer" : auto && blocked ? "auto, unavailable" : choice;
  return (
    <Popover>
      {/* The tooltip wraps the popover's trigger, so hovering says what the button is and its
          state, and pressing it still opens the Auto / On / Off menu. */}
      <ComposerTip
        label={`${name}: ${state}`}
        hint={hints[choice]}
        trigger={
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`${name}: ${state}`}
                disabled={disabled}
                className={cn(
                  "relative size-10 shrink-0 rounded-full",
                  lit ? "bg-primary/15 text-primary ring-1 ring-inset ring-primary/30 hover:bg-primary/20 hover:text-primary" : "text-muted-foreground"
                )}
              />
            }
          />
        }
      >
        {icon}
        {auto && (
          <span
            aria-hidden
            className="absolute right-0 bottom-0 grid size-4 place-items-center rounded-full bg-card text-xs/none font-semibold text-muted-foreground ring-1 ring-border"
          >
            A
          </span>
        )}
        {choice === "off" && (
          <span aria-hidden className="absolute left-1/2 top-1/2 h-px w-5 -translate-x-1/2 -translate-y-1/2 -rotate-45 bg-current" />
        )}
      </ComposerTip>
      <PopoverContent align="start" side="top" className="w-72 p-1.5">
        <div role="radiogroup" aria-label={name} className="flex flex-col gap-0.5">
          {CHOICES.map((o) => {
            const selected = o.value === choice;
            return (
              <button
                key={o.value}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => onChange(o.value)}
                className={cn(
                  "flex items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                  selected && "bg-muted/60"
                )}
              >
                <Check className={cn("mt-0.5 size-3.5 shrink-0", selected ? "text-primary" : "opacity-0")} aria-hidden />
                <span className="min-w-0">
                  <span className="block font-medium">{o.label}</span>
                  <span className="block text-xs text-muted-foreground">{hints[o.value]}</span>
                </span>
              </button>
            );
          })}
        </div>
        {auto && note && (autoOn || blocked) && (
          <p className="mt-1.5 border-t border-border/60 px-2 pt-1.5 text-xs text-muted-foreground">{note}</p>
        )}
      </PopoverContent>
      {/* Announced, not shown: the button's look changing says nothing to a screen reader. */}
      <span className="sr-only" role="status" aria-live="polite">
        {auto && (autoOn || blocked) ? note : ""}
      </span>
    </Popover>
  );
}

/** Web search, remembered per chat. `blocked`: the last answer wanted the web and could not have it. */
export function WebSearchControl(props: SwitchProps & { blocked: boolean }) {
  return <AutoSwitch {...props} name="Web search" icon={<Globe className="size-4.5" />} hints={WEB_HINTS} />;
}

/** Deep research, remembered per browser: what it may spend is not a per-chat question. */
export function DeepResearchControl(props: SwitchProps) {
  return <AutoSwitch {...props} name="Deep research" icon={<Telescope className="size-4.5" />} hints={DEEP_HINTS} />;
}
