import { ORBIT_COLOR, type ClosenessBreakdown } from "@/lib/closeness";
import { cn } from "@/lib/utils";

const RINGS = [
  ["inner", 4.2],
  ["mid", 7.2],
  ["outer", 10.2],
] as const;

// Where the planet sits on its ring: up and to the right.
const TURN = { x: 0.7518, y: -0.6594 };

/** Which orbit someone is in, drawn: their ring coloured, with them on it. Say its name beside it. */
export function ClosenessMark({ tier, className }: { tier: ClosenessBreakdown["tier"]; className?: string }) {
  const own = RINGS.find(([name]) => name === tier)![1];
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden className={cn("shrink-0", ORBIT_COLOR[tier].mark, className)}>
      {RINGS.map(([name, r]) =>
        name === tier ? (
          <circle key={name} cx="12" cy="12" r={r} fill="currentColor" fillOpacity={0.16} stroke="currentColor" strokeWidth={1.9} />
        ) : (
          <circle key={name} cx="12" cy="12" r={r} className="stroke-muted-foreground/30" />
        )
      )}
      <circle cx="12" cy="12" r="1.5" fill="currentColor" />
      <circle
        cx={(12 + own * TURN.x).toFixed(2)}
        cy={(12 + own * TURN.y).toFixed(2)}
        r="2.7"
        fill="currentColor"
        className="stroke-background"
      />
    </svg>
  );
}
