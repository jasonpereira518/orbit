"use client";

import { useId, useRef, type ReactNode } from "react";
import { motion } from "motion/react";
import { SPRING_PILL } from "@/lib/motion";
import { cn } from "@/lib/utils";

export type SegmentedTab<K extends string> = {
  key: K;
  label: ReactNode;
  /** Drawn after the label, quieter. */
  count?: number;
  icon?: ReactNode;
  disabled?: boolean;
  /** For a tabpanel's `aria-labelledby`, when the panel lives outside this component. */
  id?: string;
  /** The tabpanel this tab shows. */
  controls?: string;
  /** Extra attributes for the button, such as a tour anchor. */
  attrs?: Record<string, string>;
};

/**
 * Orbit's one tab control: a bordered card with the chosen tab on a primary pill that slides
 * between tabs (docs/brand.md, "Tabs"). The People/Recruiters switch is two pages, so it is
 * links, with its own look. Arrow keys move between tabs. A choice someone would want back
 * after a reload goes in the address with `replaceSearchParam`.
 *
 * Settings' `SegmentedControl` is a different thing: a radio group that sets a value.
 */
export function SegmentedTabs<K extends string>({
  label,
  tabs,
  value,
  onChange,
  size = "md",
  stretch = false,
  disabled = false,
  className,
}: {
  /** Names the tab list for screen readers. */
  label: string;
  tabs: readonly SegmentedTab<K>[];
  value: K;
  onChange: (key: K) => void;
  /** `sm` for a panel or a card; `md` for a page. */
  size?: "sm" | "md";
  /** Fill the width on a phone, each tab an equal share. */
  stretch?: boolean;
  /** Lock every tab but the chosen one, as while a job is running. */
  disabled?: boolean;
  className?: string;
}) {
  const pill = `${useId()}-pill`;
  const refs = useRef(new Map<K, HTMLButtonElement | null>());
  const enabled = tabs.filter((t) => !t.disabled && (!disabled || t.key === value));

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const at = enabled.findIndex((t) => t.key === value);
    const step = event.key === "ArrowRight" ? 1 : -1;
    const next = enabled[(at + step + enabled.length) % enabled.length];
    if (!next || next.key === value) return;
    onChange(next.key);
    refs.current.get(next.key)?.focus();
  }

  return (
    <div
      role="tablist"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={cn(
        "relative inline-flex max-w-full overflow-x-auto rounded-lg border border-border/70 bg-card p-0.5",
        size === "sm" ? "text-xs" : "text-sm",
        stretch && "w-full sm:w-auto",
        className
      )}
    >
      {tabs.map((t) => {
        const selected = t.key === value;
        return (
          <button
            key={t.key}
            ref={(node) => {
              refs.current.set(t.key, node);
            }}
            {...t.attrs}
            type="button"
            role="tab"
            id={t.id}
            aria-controls={t.controls}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            disabled={t.disabled || (disabled && !selected)}
            onClick={() => !selected && onChange(t.key)}
            className={cn(
              "relative z-10 inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors duration-fast ease-house focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50",
              size === "sm" ? "px-2.5 py-1" : "px-3.5 py-1.5",
              // Stretched bars keep whole labels and scroll sideways when they cannot fit;
              // others let a long label (a thread's subject) shrink to an ellipsis.
              stretch ? "flex-1 sm:flex-none" : "min-w-0",
              selected ? "text-primary-foreground" : "text-muted-foreground hover:text-foreground disabled:hover:text-muted-foreground"
            )}
          >
            {selected && (
              <motion.span
                layoutId={pill}
                className="absolute inset-0 -z-10 rounded-md bg-primary shadow-sm"
                transition={SPRING_PILL}
              />
            )}
            {t.icon}
            <span className="relative truncate">{t.label}</span>
            {t.count !== undefined && (
              <span className={cn("relative tabular-nums", size === "md" && "text-xs", selected ? "text-primary-foreground/80" : "text-muted-foreground")}>
                {t.count.toLocaleString()}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Puts a tab's choice in the address without a navigation, so a reload or Back from a page
 * opened here returns to it. Next folds native history calls into its router
 * (node_modules/next/dist/docs, "Native History API").
 */
export function replaceSearchParam(key: string, value: string) {
  const params = new URLSearchParams(window.location.search);
  params.set(key, value);
  window.history.replaceState(null, "", `${window.location.pathname}?${params}${window.location.hash}`);
}
