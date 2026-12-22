"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { CardStarfield } from "@/components/dashboard/card-starfield";
import type { NetworkStatItem, NetworkStats } from "@/lib/network-stats";
import { cn } from "@/lib/utils";
import { usePrefersReducedMotion } from "@/lib/use-prefers-reduced-motion";

// The `--transition-duration-celestial` tier (700ms) is the repo's set-piece beat, and
// this is the one deliberately-slow number on the dashboard. 800 was off the scale
// entirely; this keeps the count readable without being the slowest thing on screen.
const COUNT_MS = 700;

function easeOutCubic(t: number) {
  return 1 - Math.pow(1 - t, 3);
}

function AnimatedStatValue({
  item,
  active,
}: {
  item: NetworkStatItem;
  active: boolean;
}) {
  const reduced = usePrefersReducedMotion();
  const spanRef = useRef<HTMLSpanElement>(null);
  const frameRef = useRef<number | null>(null);

  // Count-up writes textContent directly — a React render per frame for
  // every visible stat is wasted work.
  useEffect(() => {
    const span = spanRef.current;
    if (!span || item.empty) return;

    if (frameRef.current != null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }

    const write = (v: number) => {
      span.textContent = `${v.toLocaleString()}${item.suffix ?? ""}`;
    };

    if (!active || reduced || item.value === 0) {
      write(item.value);
      return;
    }

    write(0);
    const start = performance.now();

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / COUNT_MS);
      write(Math.round(easeOutCubic(t) * item.value));
      if (t < 1) {
        frameRef.current = requestAnimationFrame(tick);
      } else {
        frameRef.current = null;
      }
    };

    frameRef.current = requestAnimationFrame(tick);
    return () => {
      if (frameRef.current != null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    };
  }, [active, reduced, item.empty, item.value, item.suffix]);

  if (item.empty) {
    return <span>—</span>;
  }

  // Server-rendered content is the final value; the effect rewinds and
  // counts up only when the card becomes active.
  return (
    <span ref={spanRef}>
      {item.value.toLocaleString()}
      {item.suffix}
    </span>
  );
}

export function NetworkStatsCard({
  stats,
  variant = "default",
  defaultOpen = false,
}: {
  stats: NetworkStats;
  /** `"rail"` uses a compact 2-column grid tuned for a 19–20rem sticky sidebar. */
  variant?: "default" | "rail";
  defaultOpen?: boolean;
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(defaultOpen);
  const rail = variant === "rail";

  useEffect(() => {
    const el = detailsRef.current;
    if (!el) return;

    const onToggle = () => setOpen(el.open);
    el.addEventListener("toggle", onToggle);
    setOpen(el.open);
    return () => el.removeEventListener("toggle", onToggle);
  }, []);

  return (
    // The sky lives on this wrapper, not inside the <details>, so both themes keep Orbit's
    // signature deep-space starfield on the numbers card (including in `variant="rail"`).
    <div className="relative overflow-hidden rounded-2xl border border-[#f2c14e]/20 bg-[#03050c] text-[#e8f3f1]">
    <CardStarfield />
    <details
      ref={detailsRef}
      open={defaultOpen || undefined}
      className="group relative"
    >
      {/* The summary is this card's only control and had no hover state at all. */}
      <summary
        className={cn(
          "relative flex cursor-pointer list-none items-center justify-between gap-3 rounded-2xl transition-colors duration-fast ease-house hover:bg-white/5 focus-visible:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset focus-ring-fallback [&::-webkit-details-marker]:hidden",
          rail ? "px-4 py-3.5" : "p-6"
        )}
      >
        <div className="min-w-0">
          <p
            className={cn(
              "text-[#e8f3f1]",
              rail ? "font-heading text-base leading-snug font-medium" : "text-sm font-medium"
            )}
          >
            Your orbit in numbers
          </p>
          <p className={cn("mt-0.5 text-[#9aada8]", rail ? "text-xs" : "text-sm")}>
            {rail ? "Your network at a glance" : stats.subheadline}
          </p>
        </div>
        <ChevronDown
          className={cn(
            "shrink-0 text-[#9aada8] transition-transform duration-slow ease-house group-open:rotate-180",
            rail ? "h-4 w-4" : "h-5 w-5"
          )}
        />
      </summary>
      <div className="relative grid grid-rows-[0fr] transition-[grid-template-rows] duration-slow ease-house group-open:grid-rows-[1fr] [content-visibility:visible]">
      <div className="overflow-hidden">
      <div className={cn("border-t border-white/10", rail ? "px-3.5 pb-3.5 pt-2.5" : "px-6 pb-6 pt-4")}>
        <dl className={cn("grid auto-rows-fr", rail ? "grid-cols-2 gap-1.5" : "gap-3 sm:grid-cols-2 lg:grid-cols-3")}>
          {stats.items.map((item) => (
            <div
              key={item.label}
              className={cn(
                "flex h-full flex-col rounded-xl border border-white/10 bg-white/[0.04] backdrop-blur-sm",
                rail ? "min-h-[3.85rem] px-2.5 py-2" : "min-h-[5.5rem] px-3 py-3"
              )}
            >
              <dt
                className={cn(
                  "text-2xs font-medium uppercase tracking-wide text-[#9aada8]",
                  rail && "leading-tight"
                )}
              >
                {item.label}
              </dt>
              <dd
                className={cn(
                  "mt-1 font-[family-name:var(--font-display)] leading-none tabular-nums text-[#e8f3f1]",
                  rail ? "text-xl" : "text-2xl"
                )}
              >
                <AnimatedStatValue item={item} active={open} />
              </dd>
              <dd
                className={cn(
                  "min-h-[1rem] text-[#9aada8]",
                  rail ? "mt-1 text-2xs" : "mt-1.5 text-xs"
                )}
              >
                {item.detail && !item.empty ? item.detail : "\u00A0"}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      </div>
      </div>
    </details>
    </div>
  );
}
