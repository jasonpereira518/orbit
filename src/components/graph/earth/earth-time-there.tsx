"use client";

import { Moon, Sun, Sunrise, Sunset } from "lucide-react";
import type { EarthSpotlight } from "@/lib/earth/earth-types";
import { dayPart, sunAt, timeIn, type DayPart } from "@/lib/earth/sun";
import { useNow } from "@/lib/use-now";

const PARTS: Record<DayPart, { Icon: typeof Sun; says: string }> = {
  day: { Icon: Sun, says: "daytime" },
  sunrise: { Icon: Sunrise, says: "around sunrise" },
  sunset: { Icon: Sunset, says: "around sunset" },
  night: { Icon: Moon, says: "night" },
};
/** "4:42 PM there, around sunset": worth knowing before you call someone. */
export function EarthTimeThere({ at }: { at: EarthSpotlight }) {
  const now = useNow(10_000);
  const time = now === null ? "" : timeIn(at.zone, now);
  if (now === null || !time) return null;
  const { Icon, says } = PARTS[dayPart(sunAt(now), at)];
  return (
    <p className="mt-0.5 flex items-center gap-1.5 text-xs tabular-nums text-white/75">
      <Icon className="size-3.5 shrink-0 text-white/60" aria-hidden />
      {time} there, {says}
    </p>
  );
}
