"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MapPin } from "lucide-react";
import { getEarth } from "@/actions/earth";
import { EARTH_PILL } from "@/components/graph/earth/earth-look";
import { EarthPeopleList, people } from "@/components/graph/earth/earth-people";
import { EarthPlaces } from "@/components/graph/earth/earth-places";
import { createScene, type Scene } from "@/components/graph/earth/earth-scene";
import { EarthSearch } from "@/components/graph/earth/earth-search";
import { EarthZoom, zoomEnds } from "@/components/graph/earth/earth-zoom";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PANEL_GAP, PANEL_W, stageFor } from "@/lib/earth/camera";
import { lightWith, type EarthData, type EarthPlace } from "@/lib/earth/earth-types";
import { earthStart, leaveForPerson, type EarthPanel } from "@/lib/earth/earth-visit";
import { cn } from "@/lib/utils";

/**
 * The people you know, on the Earth as it is right now: a gold light on every city where you know
 * someone, day where it is day and night where it is night.
 * `earth-scene.ts` draws and turns it; this is everything around it, and what is open.
 *
 * It stays mounted once opened, so going back to it is instant. `shown` is whether it is the view
 * on screen: while it isn't, nothing is drawn.
 */
export function EarthView({ shown }: { shown: boolean }) {
  const [start] = useState(earthStart);
  const [data, setData] = useState<EarthData | null>(null);
  const [failed, setFailed] = useState(false);
  const [panel, setPanel] = useState<EarthPanel | null>(start?.panel ?? null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [ends] = useState(zoomEnds);
  /** The browser can't draw it, so the list of places stands in. */
  const [flat, setFlat] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [searching, setSearching] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const sceneAt = useRef<HTMLDivElement>(null);
  const scene = useRef<Scene | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const placesRef = useRef<HTMLButtonElement>(null);

  const narrow = stageFor(size.w || 1000, size.h, true).side === 0;
  const place = panel?.place ?? null;
  const open = data ? lightWith(data.places, place) : undefined;

  const load = useCallback(() => {
    getEarth().then(setData, () => setFailed(true));
  }, []);
  useEffect(load, [load]);
  function retry() {
    setFailed(false);
    load();
  }

  useEffect(() => {
    const root = rootRef.current!;
    const made = createScene(sceneAt.current!, {
      onPick: (id) => setPanel(id === null ? null : { place: id }),
      onZoom: (next) => ends.set(next),
    });
    scene.current = made;
    if (!made) setFlat(true);
    const watch = new ResizeObserver(([e]) => setSize({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) }));
    watch.observe(root);
    return () => {
      watch.disconnect();
      made?.destroy();
      scene.current = null;
    };
  }, [ends]);

  useEffect(() => scene.current?.show(shown), [shown]);
  useEffect(() => scene.current?.setStage(stageFor(size.w, size.h, panel !== null), place), [size, panel, place]);
  useEffect(() => {
    if (data) scene.current?.setData(data, start?.camera ?? null);
  }, [data, start]);
  // After the stage knows about the panel, so the city lands beside it and not under it.
  const lat = open?.lat;
  const lon = open?.lon;
  useEffect(() => {
    if (lat !== undefined && lon !== undefined) scene.current?.lookAt({ lat, lon });
  }, [lat, lon, panel]);

  // Ctrl+F (⌘F) goes to the search on screen. The sky, still there underneath, listens for the
  // same keys, so this has to hear them first.
  useEffect(() => {
    if (!shown) return;
    function onKey(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "f") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setSearching(true);
      searchRef.current?.focus();
      searchRef.current?.select();
    }
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [shown]);

  function close() {
    setPanel(null);
    // Focus was in the panel that is going; Places is where a keyboard picks up again.
    if (rootRef.current?.contains(document.activeElement)) placesRef.current?.focus({ preventScroll: true });
  }
  const pick = (p: EarthPlace) => {
    setListOpen(false);
    setPanel({ place: p.id });
  };
  const remember = () => leaveForPerson({ camera: scene.current?.view() ?? null, panel });

  const empty = data !== null && data.places.length === 0;
  const showPanel = panel !== null && data !== null && (place === null || open !== undefined);
  const underSheet = narrow && showPanel;
  const side = showPanel && !narrow ? PANEL_W + PANEL_GAP * 2 : 0;

  return (
    <div ref={rootRef} className="absolute inset-0 overflow-hidden rounded-2xl bg-night-sky text-white">
      <div
        ref={sceneAt}
        data-earth-scene
        // Fades in only once it knows where to look, or the Earth would jump under your eyes.
        className={cn("absolute inset-0 cursor-grab touch-none select-none opacity-0 transition-opacity duration-slow data-[ready]:opacity-100", flat && "hidden")}
      />

      {flat && data && (
        <div className="absolute inset-y-0 left-0 overflow-y-auto px-3 pb-16 pt-16" style={{ right: side }}>
          <p className="px-2.5 pb-1 text-sm text-white/70">This browser can’t draw the Earth, so here are your cities.</p>
          <EarthPlaces places={data.places} open={place} onPick={pick} />
        </div>
      )}

      {data && !(narrow && searching) && (
        <Popover open={listOpen} onOpenChange={setListOpen}>
          <PopoverTrigger ref={placesRef} type="button" className={cn(EARTH_PILL, "absolute left-3 top-3 z-20")}>
            <MapPin className="size-3.5" aria-hidden />
            Places
            <span className="rounded-full bg-white/10 px-1.5 text-3xs tabular-nums">{data.places.length.toLocaleString()}</span>
          </PopoverTrigger>
          <PopoverContent align="start" aria-label="Places" className="dark flex max-h-[min(25rem,var(--available-height))] w-72 flex-col overflow-hidden border-white/12 bg-night-surface p-1.5 text-white">
            <EarthPlaces places={data.places} open={place} onPick={pick} />
          </PopoverContent>
        </Popover>
      )}
      {data && (
        <EarthSearch
          places={data.places}
          narrow={narrow}
          side={side}
          inputRef={searchRef}
          open={searching}
          onOpenChange={setSearching}
          onPlace={pick}
          onPerson={({ place: at, ...found }) => setPanel({ place: at, found })}
        />
      )}

      {!data && !failed && (
        <p role="status" className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-white/65">
          Finding your cities…
        </p>
      )}
      {failed && !data && (
        <div role="alert" className="absolute inset-0 grid place-content-center justify-items-center gap-3 text-sm text-white/80">
          Couldn’t load your cities.
          <button type="button" onClick={retry} className={EARTH_PILL}>
            Try again
          </button>
        </div>
      )}
      {empty && !panel && (
        <p className="pointer-events-none absolute inset-x-6 top-[58%] mx-auto max-w-sm text-balance text-center text-sm text-white/85 [text-shadow:0_0_8px_var(--color-night-sky)]">
          Add a city on someone’s profile and it lights up here.
        </p>
      )}

      {data && !underSheet && (
        <>
          {data.unplaced > 0 && (
            <button type="button" onClick={() => setPanel({ place: null })} className={cn(EARTH_PILL, "absolute bottom-3 left-3 z-20 text-white/85")}>
              {people(data.unplaced)} {data.unplaced === 1 ? "has" : "have"} no city yet
            </button>
          )}
          {!flat && <EarthZoom ends={ends} scene={scene} city={open?.name} right={side || PANEL_GAP} />}
        </>
      )}

      {showPanel && (
        <EarthPeopleList
          key={place ?? "none"}
          panel={panel}
          title={open?.name ?? "No city yet"}
          count={open?.count ?? data.unplaced}
          cities={data.places.find((p) => p.id === place)?.cities ?? []}
          at={open}
          onClose={close}
          onOpenPerson={remember}
          className={cn(
            "absolute z-20 animate-in fade-in-0 duration-base ease-house",
            narrow ? "inset-x-0 bottom-0 h-[min(264px,44%)] rounded-t-2xl border-t slide-in-from-bottom-6" : "bottom-3 right-3 top-3 w-72 rounded-xl border slide-in-from-right-4"
          )}
        />
      )}
    </div>
  );
}
