"use client";

import { useEffect, useSyncExternalStore } from "react";
import { Globe } from "lucide-react";
import { IntentLink } from "@/components/ui/intent-link";
import type { EarthPerson } from "@/lib/earth/earth-types";
import { forgetEarthAt, isTourRunning, openEarthAt, subscribeView } from "@/lib/earth/earth-visit";

/**
 * Someone's city on their page: a way to the Earth, turned to them. It is offered for any text at
 * all, because only the Earth knows which are cities. Where it isn't one, the Earth asks for one.
 */
export function ContactCityLink({ who, person }: { /** The account signed in. */ who: string; person: EarthPerson }) {
  // The guided tour shows the sky, and this page is one of its stops.
  const touring = useSyncExternalStore(subscribeView, isTourRunning, () => false);
  useEffect(
    () => () => {
      if (window.location.pathname !== "/graph") forgetEarthAt();
    },
    []
  );
  if (touring) return <bdi>{person.typed}</bdi>;
  return (
    <IntentLink
      href="/graph"
      onNavigate={() => openEarthAt(who, person)}
      className="group/city tap-target relative inline-flex max-w-full items-baseline gap-1 rounded-sm text-foreground/85 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Globe className="size-3.5 shrink-0 self-center" aria-hidden />
      <bdi className="min-w-0 underline decoration-current/50 underline-offset-3 group-hover/city:decoration-current">{person.typed}</bdi>
      <span className="sr-only">(see on the Earth)</span>
    </IntentLink>
  );
}
