import { ClosenessMark } from "@/components/contacts/closeness-mark";
import { ContactHealth } from "@/components/contacts/contact-health";
import { ExplainPopover, Facts } from "@/components/contacts/explain-popover";
import { ORBIT_COLOR, type ClosenessBreakdown } from "@/lib/closeness";
import type { RelationshipHealth } from "@/lib/relationship-health";
import { cn } from "@/lib/utils";

const ORBIT_NAME = { inner: "Inner orbit", mid: "Mid orbit", outer: "Outer orbit" } as const;

/** The top of the side column: how close someone is, and how the conversation is going. */
export function ContactOrbit({
  closeness,
  isRated,
  frequencyLabel,
  hasLoggedInteraction,
  health,
  today,
}: {
  closeness: ClosenessBreakdown;
  /**
   * Whether anyone has actually rated this person 1-5. Without a rating the score's strength
   * is a neutral stand-in, and showing it as "50%" would read as a measurement.
   */
  isRated: boolean;
  frequencyLabel: string;
  hasLoggedInteraction: boolean;
  /** Null when there is no touch in the window to score: the line is left out. */
  health: RelationshipHealth | null;
  today: string;
}) {
  const pct = (part: number) => `${Math.round(part * 100)}%`;
  const parts: Array<[string, string]> = [
    ["How recently", pct(closeness.recency)],
    ["How often", pct(closeness.cadence)],
    ["Your rating", isRated ? pct(closeness.strength) : "Not rated yet"],
  ];
  if (hasLoggedInteraction) parts.push(["Lately", frequencyLabel]);
  if (Math.round(closeness.goalRelevance * 100) > 0) parts.push(["Fit with your goals", pct(closeness.goalRelevance)]);

  return (
    <section aria-labelledby="contact-orbit" className="flex flex-col gap-x-10 gap-y-3 @lg/profile:flex-row @lg/profile:justify-between @4xl/profile:flex-col @4xl/profile:pb-5.5">
      <h2 id="contact-orbit" className="sr-only">
        Closeness and health
      </h2>
      <ExplainPopover
        className="-mt-2 flex shrink-0 items-center gap-3.5 @lg/profile:self-start"
        title={`Closeness ${pct(closeness.closeness)}: how much they matter`}
        body={
          <>
            <p className="text-muted-foreground">
              Orbit uses your rating, how recently and how often you’re in touch, and how this person fits your goals.
            </p>
            <Facts rows={parts} />
            <p className="text-muted-foreground">
              Closeness fades when you’re out of touch. Logging what happens keeps it up to date.
            </p>
          </>
        }
      >
        <ClosenessMark tier={closeness.tier} className="size-10 @4xl/profile:size-12" />
        <span className="flex flex-col">
          <span className={cn("text-base/5.5 font-medium @4xl/profile:text-lg/6", ORBIT_COLOR[closeness.tier].text)}>
            {ORBIT_NAME[closeness.tier]}
          </span>
          <span className="type-support tabular-nums">Closeness {pct(closeness.closeness)}</span>
        </span>
      </ExplainPopover>
      {health && <ContactHealth health={health} today={today} />}
    </section>
  );
}
