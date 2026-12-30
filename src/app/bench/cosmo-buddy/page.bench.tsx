"use client";
import { useState } from "react";
import { CosmoBuddy } from "@/components/cosmo/cosmo-buddy";
import { setVoiceCall } from "@/lib/voice/call-store";
import { usePrefersReducedMotion } from "@/lib/use-prefers-reduced-motion";
import type { PointPhase } from "@/lib/cosmo/pointer-store";
import type { VoiceMode } from "@/lib/voice/contracts";

const MODES: VoiceMode[] = ["listening", "thinking", "speaking"];
const PHASES: PointPhase[] = ["point", "press", "type"];
const SPOTS = [
  { id: "top-left", label: "Add contact button", className: "top-24 left-10" },
  { id: "top-right", label: "New reminder button", className: "top-24 right-10" },
  { id: "bottom-left", label: "Search box", className: "bottom-24 left-10" },
  { id: "middle", label: "Email body", className: "top-1/2 left-1/2" },
];

/**
 * Cosmo's buddy cursor with no call: click a spot and it flies there; pick a call mode or a
 * phase to see each look. For tuning src/lib/cosmo/buddy-motion.ts. Bench-only (ORBIT_BENCH=1).
 */
export default function CosmoBuddyBenchPage() {
  const reduced = usePrefersReducedMotion();
  const [goal, setGoal] = useState<{ key: string; label: string; x: number; y: number } | null>(null);
  const [phase, setPhase] = useState<PointPhase>("point");
  const [trips, setTrips] = useState(0);
  const [landed, setLanded] = useState(0);
  return (
    <main className="relative h-dvh bg-background text-foreground">
      <div className="flex flex-wrap items-center gap-2 p-4 text-sm">
        {MODES.map((mode) => (
          <button key={mode} type="button" className="rounded-md border px-3 py-1.5" onClick={() => setVoiceCall({ mode })}>
            {mode}
          </button>
        ))}
        <span className="mx-2 text-muted-foreground">phase</span>
        {PHASES.map((p) => (
          <button key={p} type="button" aria-pressed={phase === p} className="rounded-md border px-3 py-1.5 aria-pressed:bg-muted" onClick={() => setPhase(p)}>
            {p}
          </button>
        ))}
        <button type="button" className="rounded-md border px-3 py-1.5" onClick={() => setGoal(null)}>
          send home
        </button>
        <output data-landed={landed} className="text-muted-foreground">
          landed {landed}
        </output>
      </div>
      {SPOTS.map((spot) => (
        <button
          key={spot.id}
          type="button"
          data-spot={spot.id}
          className={`absolute rounded-lg border px-4 py-2 text-sm ${spot.className}`}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setTrips(trips + 1);
            setGoal({ key: `${spot.id}:${trips + 1}`, label: spot.label, x: rect.left + Math.min(rect.width / 2, 40), y: rect.top + Math.min(rect.height / 2 + 8, rect.height - 6) });
          }}
        >
          {spot.label}
        </button>
      ))}
      <div data-cosmo-orb-slot="dock" className="absolute right-6 bottom-6 size-11 rounded-full bg-violet-950" />
      <CosmoBuddy
        target={goal ? { x: goal.x, y: goal.y } : null}
        flightKey={goal?.key ?? "none"}
        label={goal?.label ?? null}
        phase={phase}
        reduced={reduced}
        onArrive={() => setLanded((n) => n + 1)}
      />
    </main>
  );
}
