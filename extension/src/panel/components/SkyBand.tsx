/**
 * The night-sky band: who the page is about, or just Orbit when it is about no one.
 *
 * Painted from the local page read, so it is on screen before any request
 * finishes and survives every failure below it, which is why an offline or
 * signed-out panel still proves the extension works.
 *
 * It is night here in light mode too: these colours never follow the theme. The
 * one exception is the gold ring, which is the app's own `--gold`. The drawing
 * is still, and the photo sits at the centre of its rings.
 */
import type { Ref } from "react";
import { ExternalLink, Settings } from "lucide-react";
import { browser } from "@/lib/browser";
import { cn } from "@/lib/cn";
import { companyBrandColor } from "@/lib/company-brand";
import { APP_URL } from "@/lib/env";
import { SealRing } from "./orbit";
import { Avatar } from "./ui";

const PHOTO = 76;

/** Across the whole band however wide it is dragged, so the stars' places are shares of it. */
const STARS = [
  { cx: "42%", cy: 16, r: 0.9 },
  { cx: "73%", cy: 20, r: 1 },
  { cx: "88%", cy: 46, r: 0.8 },
  { cx: "93%", cy: 116, r: 1 },
];

const ICON_BUTTON =
  "rounded p-1.5 text-night-muted hover:bg-white/10 hover:text-night-ink focus-visible:outline-2 focus-visible:outline-night-ink";

/** Black or white, whichever reads on the brand's colour. */
const inkOn = (color: string) => `oklch(from ${color} calc((0.62 - l) * 999) 0 0)`;

export function SkyBand({
  person,
  title = "Orbit",
  sealed,
  stale,
  onSettings,
  settingsRef,
}: {
  person: {
    name: string | null;
    subtitle: string | null;
    photoUrl: string | null;
    company: string | null;
    /** In their orbit, or new to it. Null until Orbit has said which. */
    known: boolean | null;
  } | null;
  /** Shown when there is no person. */
  title?: string;
  sealed?: boolean;
  stale?: boolean;
  onSettings?: () => void;
  /** The gear, for giving focus back to it. */
  settingsRef?: Ref<HTMLButtonElement>;
}) {
  const company = person?.company?.trim();
  const brand = companyBrandColor(company) ?? undefined;

  return (
    <header
      className={cn(
        "relative shrink-0 overflow-hidden bg-night-surface text-night-ink",
        person ? "h-[138px]" : "h-16"
      )}
    >
      <svg className="sky absolute inset-0 h-full w-full" aria-hidden="true">
        <g fill="none" className="stroke-[#3b5560]">
          {/* The closest one is the photo's; with no photo it would run through the title. */}
          {person ? <circle cx="54" cy="69" r="46" /> : null}
          <circle cx="54" cy="69" r="78" opacity=".6" />
          <circle cx="54" cy="69" r="108" opacity=".35" />
        </g>
        <g className="fill-[#cfe0ea]">
          {/* The short band has its buttons where the lower two would be. */}
          {(person ? STARS : STARS.slice(0, 2)).map((star) => (
            <circle key={star.cx} {...star} />
          ))}
        </g>
      </svg>

      {person ? (
        <div className="absolute inset-x-4 inset-y-0 flex items-center gap-3.5">
          <span className="relative shrink-0">
            {/* Clipped to inside the ring, so the gaps between its dashes are sky on any photo.
                Only the photo dims: the words over the sky must stay readable. */}
            <span className={cn("block [clip-path:circle(36.5px)]", stale && "opacity-60")}>
              <Avatar src={person.photoUrl} name={person.name} size={PHOTO} />
            </span>
            <span
              className={cn(
                "absolute inset-0 rounded-full border-2",
                person.known === null && "border-solid border-[#3b5560]", // as faint as the drawing's own
                person.known === true && "border-solid border-[var(--gold)]",
                person.known === false && "border-dashed border-night-muted"
              )}
            />
            <SealRing size={PHOTO} drawn={Boolean(sealed)} />
            {company ? (
              // The line beside the photo names the company, so this isn't read out.
              <span
                aria-hidden="true"
                className="absolute -right-1.5 -bottom-1 flex h-7 w-7 items-center justify-center rounded-lg border-2 border-night-surface text-[13px] font-medium"
                style={{ background: brand, color: brand && inkOn(brand) }}
              >
                {[...company][0].toUpperCase()}
              </span>
            ) : null}
          </span>
          <div className="min-w-0 flex-1">
            <p
              title={person.name ?? undefined}
              className="line-clamp-2 font-heading text-[22px] leading-[1.15] font-medium break-words"
            >
              {person.name ?? "This page"}
            </p>
            {person.subtitle ? (
              <p title={person.subtitle} className="mt-[3px] truncate text-[13px] text-night-muted">
                {person.subtitle}
              </p>
            ) : null}
          </div>
        </div>
      ) : (
        <p className="absolute inset-y-0 left-4 right-20 flex items-center">
          <span className="truncate font-heading text-[18px] font-medium">{title}</span>
        </p>
      )}

      <span className={cn("absolute right-2 flex", person ? "top-1.5" : "top-[19px]")}>
        {onSettings ? (
          <button
            ref={settingsRef}
            onClick={onSettings}
            title="Panel settings"
            aria-label="Panel settings"
            className={ICON_BUTTON}
          >
            <Settings size={14} />
          </button>
        ) : null}
        <button
          onClick={() => browser().openTab(`${APP_URL}/dashboard`)}
          title="Open Orbit"
          aria-label="Open Orbit"
          className={ICON_BUTTON}
        >
          <ExternalLink size={14} />
        </button>
      </span>
    </header>
  );
}
