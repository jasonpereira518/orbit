import Link from "next/link";
import { CircleCheck } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { RADAR_UNLOCK_BAR, type RadarUnlockCounts } from "@/lib/radar/unlock";
import { cn } from "@/lib/utils";

/**
 * The Radar page until the account has enough in it (`src/lib/radar/unlock.ts`): what is still
 * missing, as plain counts that stop at what is needed, and where to add it.
 */
export function RadarLocked({ counts }: { counts: RadarUnlockCounts }) {
  const bar = RADAR_UNLOCK_BAR;
  const rows = [
    { label: "People you’ve talked with", have: counts.people, need: bar.people },
    {
      label: "Notes and messages",
      hint: "A full sentence or more.",
      have: counts.notes,
      need: bar.notes,
      href: "/capture",
      cta: "Add a note",
    },
    {
      label: "A goal or project",
      have: counts.goals,
      need: bar.goals,
      href: "/settings#settings-goals",
      cta: "Add a goal",
    },
  ];
  const needsNotes = counts.people < bar.people || counts.notes < bar.notes;
  return (
    <section
      aria-labelledby="radar-locked-title"
      className="mx-auto max-w-2xl rounded-2xl border border-border/70 p-5 sm:p-6"
    >
      <h2 id="radar-locked-title" className="font-heading text-xl text-ink">
        Radar needs more to go on
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Radar opens when it knows your network well enough. You’ll get a notification when it’s ready.
      </p>
      <ul className="mt-4 divide-y divide-border/60 border-y border-border/60">
        {rows.map((row) => {
          const done = row.have >= row.need;
          return (
            <li key={row.label} className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-base text-ink">{row.label}</p>
                {row.hint && !done && <p className="text-sm text-muted-foreground">{row.hint}</p>}
              </div>
              {done ? (
                <span className="flex items-center gap-1.5 text-base text-ink">
                  <CircleCheck className="size-4 text-success" aria-hidden />
                  Done
                </span>
              ) : (
                <span className="text-base tabular-nums text-ink">
                  {row.have} of {row.need}
                </span>
              )}
              {row.href && !done && (
                <Link href={row.href} className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
                  {row.cta}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
      {needsNotes && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-base text-ink">Fastest way: import your LinkedIn messages</p>
          {/* Not /imports: its redirect loses the hash, and the row would stay closed. */}
          <Link href="/capture?mode=imports#import-panel-messages" className={buttonVariants({ size: "sm" })}>
            Import
          </Link>
        </div>
      )}
    </section>
  );
}
