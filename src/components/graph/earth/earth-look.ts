/** The Earth's own look, shared by the drawing and the panels around it. */

/** The glass over the Earth: the same on every button, whatever the app's own theme is. */
export const EARTH_GLASS = "border border-white/15 bg-night-surface/80 text-white backdrop-blur-sm dark:bg-night-surface/80";
export const EARTH_PILL = `${EARTH_GLASS} tap-target relative inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium outline-none transition-colors hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-night-gold/70`;
export const EARTH_ROUND = `${EARTH_GLASS} tap-target relative inline-flex size-9 items-center justify-center rounded-full outline-none transition-colors hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-night-gold/70 aria-disabled:cursor-default aria-disabled:text-white/35`;
export const EARTH_ROW = "outline-none transition-colors hover:bg-white/8 focus-visible:bg-white/12 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-night-gold/70";

const NAME = "pointer-events-none absolute left-0 top-0 whitespace-nowrap text-[13px] font-medium leading-[17px] text-white opacity-0 transition-opacity duration-fast [&>b]:font-semibold [&>b]:tabular-nums [&>b]:text-night-gold";
/** A city's name beside its light, readable over land, sea and other lights. */
export const EARTH_NAME = `${NAME} [text-shadow:0_0_6px_var(--color-night-sky),0_0_3px_var(--color-night-sky),0_1px_2px_var(--color-night-sky)]`;
/** The time there, after the count, once you are close (`data-timed`, on what holds the names). */
export const EARTH_TIME = "hidden pl-1.5 text-xs font-normal not-italic leading-[17px] tabular-nums text-white/75 in-data-[timed=true]:inline";
export const EARTH_TIP = `${NAME} rounded-md border border-white/15 bg-night-surface/95 px-2 py-0.5`;
