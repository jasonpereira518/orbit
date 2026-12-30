import type { CSSProperties, ReactNode } from "react";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { DeepSpace } from "@/components/dashboard/deep-space";
import { LeadButton } from "@/components/dashboard/today-actions";
import { IntentLink } from "@/components/ui/intent-link";
import type { DashboardDay } from "@/lib/dashboard-day";
import { cn } from "@/lib/utils";

/**
 * The dashboard's opening: one sentence on what matters today, one button, and your people in
 * orbit around it. Drawn by page.tsx and loading.tsx alike, so the sky is there from the first
 * paint and only the words and faces arrive. It answers to its own width, not the window's:
 * the sidebar takes a different share of each.
 */
export function NightBand({ children }: { children: ReactNode }) {
  return (
    <section
      aria-labelledby="dashboard-title"
      className="@container/band relative isolate overflow-hidden rounded-[1.375rem] bg-night-sky text-night-ink"
    >
      <DeepSpace />
      {/* The right side is the sky's, unless nobody is in it yet. */}
      <div className="relative flex min-h-56 flex-col justify-center gap-2 py-6 pr-28 pl-5 has-data-[sky=empty]:pr-5 @xl/band:min-h-59 @xl/band:pr-60 @xl/band:pl-10 @xl/band:has-data-[sky=empty]:pr-10 @4xl/band:pr-95">
        <h1 id="dashboard-title" className="text-[0.9375rem] leading-5 font-medium text-night-muted">
          Dashboard
        </h1>
        {children}
      </div>
    </section>
  );
}

export function NightBandWaiting() {
  return (
    <>
      {/* Two lines and a button: the usual day's shape, so the words land where these were. */}
      <span aria-hidden className="mt-1 h-7 w-4/5 max-w-md rounded-md bg-night-ink/10 @xl/band:h-9" />
      <span aria-hidden className="h-7 w-3/5 max-w-xs rounded-md bg-night-ink/10 @xl/band:h-9" />
      <span aria-hidden className="mt-3 h-10 w-36 rounded-xl bg-night-ink/10" />
      <span role="status" className="sr-only">
        Loading your day
      </span>
    </>
  );
}

export function NightBandDay({ day }: { day: DashboardDay }) {
  const empty = day.faces.length === 0;
  return (
    <>
      <p data-sky={empty ? "empty" : undefined} className="type-lead z-10">
        {day.headline.title}
      </p>
      {/* On a phone the row below says the same thing, unless there are no rows yet. */}
      {day.headline.sub && (
        <p className={cn("z-10 text-[0.9375rem] leading-[1.375rem] text-pretty text-night-muted", !day.fresh && "hidden @xl/band:block")}>
          {day.headline.sub}
        </p>
      )}
      <div className="z-10 pt-2">
        <LeadButton lead={day.lead} fresh={day.fresh} />
      </div>
      {!empty && <Sky faces={day.faces} />}
    </>
  );
}

const RADII = [54, 98, 150];
const SIZES = ["size-[2.375rem]", "size-8", "size-7"];
const DRIFT = ["26s", "34s", "42s"];

/**
 * Where a face goes, best place first, as [ring, angle, angle on a phone]. Due people come
 * first, so they take the places near the sun with room for a name. No phone angle means there
 * is no room for it there.
 */
const PLACES: [ring: number, angle: number, phone?: number][] = [
  [0, -38, -42],
  [1, 24, 72],
  [1, 196, 132],
  [0, 150, 202],
  [1, 262, 262],
  [1, 78],
  [2, -20],
  [2, 152],
  [2, 214],
];

/**
 * The people. Each ring drifts a few degrees each way and back, so nobody leaves the band or
 * passes over a neighbour's name; `night-drift` (theme.css) holds still for a pointer, keyboard
 * focus and reduced motion.
 */
function Sky({ faces }: { faces: DashboardDay["faces"] }) {
  return (
    <div className="night-orbit absolute top-1/2 right-14 size-0 scale-[0.76] @xl/band:right-30 @xl/band:scale-[0.85] @4xl/band:right-52 @4xl/band:scale-100">
      <span aria-hidden className="absolute -top-12 -left-12 size-24 rounded-full bg-[radial-gradient(circle,color-mix(in_oklab,var(--color-night-gold)_55%,transparent),transparent_68%)]" />
      <span aria-hidden className="absolute -top-2.5 -left-2.5 size-5 rounded-full bg-[radial-gradient(circle,color-mix(in_oklab,white_75%,var(--color-night-gold))_35%,var(--color-night-gold))]" />
      {RADII.map((radius, ring) => (
        <div
          key={radius}
          className="night-drift pointer-events-none absolute size-0"
          style={{ "--drift": DRIFT[ring], "--r": `${radius}px` } as CSSProperties}
        >
          <span
            aria-hidden
            className="absolute size-[calc(var(--r)*2)] -translate-x-1/2 -translate-y-1/2 rounded-full border border-night-ink/15"
          />
          {faces.slice(0, PLACES.length).map(({ person, waiting }, i) => {
            const [at, angle, phone] = PLACES[i];
            if (at !== ring) return null;
            return (
              <div
                key={person.id}
                className={cn(
                  "absolute size-0 [--a:var(--phone)] [transform:rotate(var(--a))_translateX(var(--r))_rotate(calc(var(--a)*-1))] @4xl/band:[--a:var(--wide)]",
                  phone === undefined && "hidden @4xl/band:block"
                )}
                style={{ "--wide": `${angle}deg`, "--phone": `${phone ?? angle}deg` } as CSSProperties}
              >
                <div className="night-drift-rider absolute size-0">
                  <IntentLink
                    href={`/contacts/${person.id}`}
                    title={person.name}
                    aria-label={waiting ? `${person.name}, waiting to hear from you` : person.name}
                    className={cn(
                      "tap-target pointer-events-auto absolute flex -translate-x-1/2 -translate-y-1/2 rounded-full outline-none focus-visible:ring-3 focus-visible:ring-night-ink",
                      waiting
                        ? "ring-2 ring-night-gold ring-offset-2 ring-offset-night-surface"
                        : "opacity-75 transition-opacity hover:opacity-100 focus-visible:opacity-100"
                    )}
                  >
                    <ContactAvatar
                      contactId={person.id}
                      fullName={person.name}
                      profileImageUrl={person.photo}
                      className={SIZES[ring]}
                    />
                    {waiting && (
                      <span
                        aria-hidden
                        className="absolute top-1/2 left-full ml-2.5 hidden max-w-20 -translate-y-1/2 truncate text-sm font-medium text-night-ink @4xl/band:block"
                      >
                        {person.first}
                      </span>
                    )}
                  </IntentLink>
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
