"use client";

/**
 * The word that appears as a card is dragged: "Save" on the way right, "Skip" on the way
 * left. Bound straight to the drag's MotionValue so it tracks the thumb; forced fully on for
 * the fly-out. Decorative — the live region says it out loud.
 */
import { motion, type MotionValue } from "motion/react";
import { Check, X } from "lucide-react";
import { cn } from "@/lib/utils";

export type StampKind = "accept" | "skip";

const STAMPS: Record<StampKind, { text: string; className: string; Icon: typeof Check }> = {
  accept: { text: "Save", className: "border-primary bg-card text-primary", Icon: Check },
  skip: { text: "Skip", className: "border-muted-foreground bg-card text-muted-foreground", Icon: X },
};

export function DecisionStamp({
  kind,
  opacity,
  side,
}: {
  kind: StampKind;
  opacity: MotionValue<number> | number;
  side: "left" | "right";
}) {
  const stamp = STAMPS[kind];
  return (
    <motion.span
      aria-hidden
      style={{ opacity }}
      className={cn(
        "pointer-events-none absolute top-5 z-20 inline-flex items-center gap-1.5 rounded-full border-2 px-4 py-1.5 font-heading text-lg",
        side === "left" ? "left-5 -rotate-6" : "right-5 rotate-6",
        stamp.className
      )}
    >
      <stamp.Icon className="size-5" />
      {stamp.text}
    </motion.span>
  );
}
