"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Globe, Sparkles, type LucideIcon } from "lucide-react";
import { ConstellationScopeToggle } from "@/components/graph/constellation-scope-toggle";
import { FindingCities } from "@/components/graph/finding-cities";
import { SegmentedTabs } from "@/components/ui/segmented-control";
import { arrive, getServerView, getView, isTourRunning, showView, subscribeView, type ConstellationView } from "@/lib/earth/earth-visit";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

/**
 * The Constellation's two views of the same people: the sky, and the Earth.
 *
 * Everything here ships with the sky, so it is only the switch and the place the Earth goes.
 * The Earth's own code arrives when someone first reaches for it.
 */
type EarthModule = typeof import("@/components/graph/earth/earth-view");
let fetching: Promise<EarthModule> | null = null;
function loadEarth(): Promise<EarthModule> {
  fetching ??= import("@/components/graph/earth/earth-view").catch((err: unknown) => {
    fetching = null; // a dropped connection, so the next press tries again
    throw err;
  });
  return fetching;
}

const useView = () => useSyncExternalStore(subscribeView, getView, getServerView);

const SKY = "constellation-sky";
const EARTH = "constellation-earth";

/** On a phone, just the icon: the page's title and the other switch need the room. */
function TabLabel({ icon: Icon, text }: { icon: LucideIcon; text: string }) {
  return (
    <span className="flex items-center gap-1.5 max-sm:h-5">
      <Icon className="size-3.5" aria-hidden />
      <span className="max-sm:sr-only">{text}</span>
    </span>
  );
}

export function ConstellationControls({ className }: { className?: string }) {
  const view = useView();
  /** Someone is reaching for the switch. */
  const near = () => void loadEarth().catch(() => {});
  const touring = useSyncExternalStore(subscribeView, isTourRunning, () => false);
  return (
    <div className={cn("flex items-center gap-2", className)}>
      {/* How much of the sky is drawn. The Earth always has everyone with a city. */}
      {view === "sky" && <ConstellationScopeToggle />}
      {!touring && (
        <div onPointerEnter={near} onFocus={near}>
          <SegmentedTabs<ConstellationView>
            label="View"
            size="sm"
            value={view}
            onChange={showView}
            tabs={[
              { key: "sky", id: `${SKY}-tab`, controls: SKY, label: <TabLabel icon={Sparkles} text="Sky" /> },
              { key: "earth", id: `${EARTH}-tab`, controls: EARTH, label: <TabLabel icon={Globe} text="Earth" /> },
            ]}
          />
        </div>
      )}
    </div>
  );
}

const SKY_CAPTION = "You are the sun. Companies and schools form constellations around you — each figure traced by its own people.";

export function ConstellationCaption() {
  if (useView() === "sky") return SKY_CAPTION;
  // The sky's longer line keeps its room, or the page would jump on every switch.
  return (
    <span className="grid *:[grid-area:1/1]">
      <span>Every light is a city where you know someone.</span>
      <span aria-hidden className="invisible">
        {SKY_CAPTION}
      </span>
    </span>
  );
}

/**
 * The Earth lies over the sky, which stays exactly as it was underneath, out of reach of the
 * mouse, the keyboard and screen readers until you go back to it.
 *
 * Going from one to the other, everyone's star flies to their city or back (`earth-flight.ts`),
 * which fades these two layers itself. The fade here is for when nobody flies.
 */
export function SkyOrEarth({ who, children }: { /** The account signed in, so nothing left open outlives it. */ who: string; children: ReactNode }) {
  const earth = useView() === "earth";
  const [mod, setMod] = useState<EarthModule | null>(null);
  const skyRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  /** The sky stays on screen until there is an Earth to go to. */
  const over = earth && mod !== null;
  useEffect(() => arrive(who), [who]);
  useEffect(() => {
    if (!earth || mod) return;
    let live = true;
    loadEarth().then(
      (m) => live && setMod(m),
      () => {
        if (!live) return;
        toast.error("Couldn’t load the Earth — try again");
        showView("sky");
      }
    );
    return () => {
      live = false;
    };
  }, [earth, mod]);

  return (
    <>
      {/* Hidden once the Earth has faded in over it, so nothing under there is painted. */}
      <div ref={skyRef} id={SKY} role="tabpanel" aria-labelledby={`${SKY}-tab`} inert={earth} className={cn(over && "invisible transition-[visibility] delay-300 duration-0")}>
        {children}
      </div>
      {earth && !mod && <FindingCities />}
      <div
        ref={panelRef}
        id={EARTH}
        role="tabpanel"
        aria-labelledby={`${EARTH}-tab`}
        inert={!earth}
        className={cn("absolute inset-0 z-30 rounded-2xl transition-[opacity,visibility] duration-slow ease-house", !over && "invisible opacity-0")}
      >
        {mod && <mod.EarthView key={who} shown={earth} skyRef={skyRef} panelRef={panelRef} />}
      </div>
    </>
  );
}
