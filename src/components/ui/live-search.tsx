"use client";

import { useEffect, useRef, useState, type ComponentProps } from "react";
import { usePathname, useRouter } from "next/navigation";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** The pause before a search runs. Contacts' own pill uses the same number. */
const SEARCH_DEBOUNCE_MS = 150;

/**
 * A search box that filters its list as you type: after a short pause it writes `?q=` to the
 * URL and keeps every other param. The page reads `q` and passes it back as `initialQ`.
 * Looks like the Contacts and Reminders search pills.
 */
export function LiveSearch({
  initialQ,
  label,
  className,
  ...input
}: {
  initialQ: string;
  /** The accessible name, e.g. "Search meetings". */
  label: string;
  className?: string;
} & Omit<ComponentProps<"input">, "value" | "onChange" | "type" | "className">) {
  const router = useRouter();
  const pathname = usePathname();
  const [value, setValue] = useState(initialQ);
  // While the person is in the box their text wins. A `q` that changes from outside (a Clear
  // link, Back) is taken once they have left it. State adjusted during render.
  const [typing, setTyping] = useState(false);
  const [seen, setSeen] = useState(initialQ);
  if (seen !== initialQ) {
    setSeen(initialQ);
    if (!typing) setValue(initialQ);
  }
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  function go(q: string) {
    const params = new URLSearchParams(window.location.search);
    if (q.trim()) params.set("q", q.trim());
    else params.delete("q");
    const qs = params.toString();
    // `scroll: false`: the box can sit mid-page (Meetings), and a search must not jump to the top.
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }

  function change(next: string) {
    setValue(next);
    if (timer.current) window.clearTimeout(timer.current);
    if (!next.trim()) return go("");
    timer.current = window.setTimeout(() => go(next), SEARCH_DEBOUNCE_MS);
  }

  return (
    <div
      role="search"
      className={cn(
        "flex h-11 items-center gap-1 rounded-full border border-border/70 bg-card pl-3.5 pr-1.5 shadow-sm",
        "focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
        className,
      )}
    >
      <input
        autoComplete="off"
        {...input}
        type="text"
        value={value}
        aria-label={label}
        className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        onChange={(e) => change(e.target.value)}
        onFocus={() => setTyping(true)}
        onBlur={() => setTyping(false)}
      />
      {value ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Clear search"
          className="shrink-0 rounded-full text-muted-foreground"
          onClick={() => change("")}
        >
          <X className="size-3.5" />
        </Button>
      ) : null}
    </div>
  );
}
