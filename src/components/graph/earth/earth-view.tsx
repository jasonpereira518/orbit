"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { MapPin } from "lucide-react";
import { getEarth } from "@/actions/earth";
import { crewFrom, type Crew, type Layers } from "@/components/graph/earth/earth-flight";
import { EARTH_PILL } from "@/components/graph/earth/earth-look";
import { EarthPeopleList, people } from "@/components/graph/earth/earth-people";
import { EarthPlaces } from "@/components/graph/earth/earth-places";
import { createScene, type Scene } from "@/components/graph/earth/earth-scene";
import { EarthSearch } from "@/components/graph/earth/earth-search";
import { EarthShare } from "@/components/graph/earth/earth-share";
import { EarthZoom, zoomEnds } from "@/components/graph/earth/earth-zoom";
import { FindingCities } from "@/components/graph/finding-cities";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PANEL_GAP, PANEL_W, stageFor } from "@/lib/earth/camera";
import { lightWith, placeWith, type EarthData, type EarthPlace, type EarthSpotlight } from "@/lib/earth/earth-types";
import { earthStart, isTourRunning, leaveForPerson, type EarthPanel } from "@/lib/earth/earth-visit";
import { askSkyStars, onSkyStars } from "@/lib/graph/sky-stars";
import { prefersReducedMotion } from "@/lib/motion-preference";
import { cn } from "@/lib/utils";

/** Longest to hold the stars still for people it has not asked about before. */
const ASK_MS = 700;

/**
 * The people you know, on the Earth as it is right now: a gold light on every city where you know
 * someone, day where it is day and night where it is night.
 * `earth-scene.ts` draws and turns it; this is everything around it, and what is open.
 *
 * It stays mounted once opened, so going back to it is instant. `shown` is whether it is the view
 * on screen: while it isn't, nothing is drawn.
 */
export function EarthView({ shown, skyRef, panelRef }: { shown: boolean; skyRef: RefObject<HTMLElement | null>; panelRef: RefObject<HTMLElement | null> }) {
  const [start] = useState(earthStart);
  const [data, setData] = useState<EarthData | null>(null);
  const [failed, setFailed] = useState(false);
  const [panel, setPanel] = useState<EarthPanel | null>(start?.panel ?? null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [ends] = useState(zoomEnds);
  /** The browser can't draw it, so the list of places stands in. */
  const [flat, setFlat] = useState(false);
  const [ready, setReady] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  /** Where someone was just given a city. */
  const [lit, setLit] = useState<EarthSpotlight | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const sceneAt = useRef<HTMLDivElement>(null);
  const nightAt = useRef<HTMLDivElement>(null);
  const starsAt = useRef<HTMLDivElement>(null);
  const overAt = useRef<HTMLDivElement>(null);
  const scene = useRef<Scene | null>(null);
  /** The view this last went to; null before the first. */
  const went = useRef<boolean | null>(null);
  /** Which light each person in the sky flies to, once asked. */
  const homes = useRef(new Map<string, number | null>());
  /** Who flies first, asked about along with the cities. */
  const firstCrew = useRef<string[]>([]);
  const searchRef = useRef<HTMLInputElement>(null);
  const placesRef = useRef<HTMLButtonElement>(null);

  const narrow = stageFor(size.w || 1000, size.h, true).side === 0;
  const place = panel?.place ?? null;
  const open = data ? lightWith(data.places, place) : undefined;

  const ask = useCallback(async (ids: string[]) => {
    const found = await getEarth(ids);
    ids.forEach((id, i) => homes.current.set(id, found.homes[i]));
    return found;
  }, []);
  const load = useCallback(() => {
    // Someone it opens on may have been given a city since, or lost theirs: they are found where they are now.
    const who = start?.panel?.found?.id;
    ask(who ? [...firstCrew.current.filter((id) => id !== who), who] : firstCrew.current).then(
      (found) => {
        setData(found);
        if (who) setPanel((p) => (p?.found?.id === who ? { ...p, place: placeWith(found.places, homes.current.get(who) ?? null)?.id ?? null } : p));
      },
      () => setFailed(true)
    );
  }, [ask, start]);
  useEffect(load, [load]);
  function retry() {
    setFailed(false);
    load();
  }

  /** Everyone who would fly from the sky as it is now. null when nobody does: the page fades instead. */
  const muster = useCallback((): Pick<Crew, "stars" | "stage"> | null => {
    if (prefersReducedMotion() || document.hidden || isTourRunning()) return null;
    const box = rootRef.current!.getBoundingClientRect();
    const all = askSkyStars(box);
    if (!all?.length) return null;
    const stage = stageFor(Math.round(box.width), Math.round(box.height), false);
    return { stars: crewFrom(all, stage), stage };
  }, []);
  const strangers = (stars: { id: string }[]) => stars.map((s) => s.id).filter((id) => !homes.current.has(id));

  // These two before the page is painted, or it would show a frame of the wrong view.
  useLayoutEffect(() => {
    const root = rootRef.current!;
    const made = createScene(sceneAt.current!, {
      onPick: (id) => setPanel(id === null ? null : { place: id }),
      onZoom: (next) => ends.set(next),
      onReady: () => setReady(true),
      onBroken: () => {
        scene.current?.destroy();
        scene.current = null;
        setFlat(true);
      },
    });
    scene.current = made;
    if (!made) setFlat(true);
    const watch = new ResizeObserver(([e]) => setSize({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) }));
    watch.observe(root);
    return () => {
      watch.disconnect();
      scene.current?.destroy();
      scene.current = null;
      went.current = null;
    };
  }, [ends]);
  useLayoutEffect(() => {
    const flights = scene.current;
    if (!flights) return;
    const layers: Layers = { sky: skyRef.current!, panel: panelRef.current!, night: nightAt.current!, stars: starsAt.current!, over: overAt.current! };
    if (went.current === shown) {
      // Nowhere to fly to, and the way to try again is behind the waiting stars.
      if (failed && shown) flights.go("earth", null, layers);
      return;
    }
    const first = went.current === null;
    went.current = shown;
    const to = shown ? "earth" : "sky";
    const everyone = muster();
    // Turned round to an Earth that isn't coming, they would wait for ever.
    if (!failed && everyone && flights.turn(to)) return;
    // Back from someone's profile is straight back to their city.
    const crew = (first && start) || failed || !(data || shown) ? null : everyone;
    let known: Promise<unknown> | null = null;
    if (crew && first) firstCrew.current = strangers(crew.stars);
    else if (crew && data && strangers(crew.stars).length > 0) {
      known = Promise.race([ask(strangers(crew.stars)).catch(() => {}), new Promise((done) => setTimeout(done, ASK_MS))]);
    }
    flights.go(to, crew && { ...crew, known, homeOf: (id) => homes.current.get(id) ?? null }, layers);
  }, [shown, start, data, failed, muster, ask, skyRef, panelRef]);
  // Opened without a flight, it hasn't asked who lives where yet, and going back everyone flies.
  useEffect(() => {
    if (!data || flat) return;
    return onSkyStars(() => {
      const missing = strangers(muster()?.stars ?? []);
      if (missing.length > 0) void ask(missing).catch(() => {});
    });
  }, [data, flat, muster, ask]);

  const ringed = place ?? lit?.id ?? null;
  useEffect(() => scene.current?.setStage(stageFor(size.w, size.h, panel !== null), ringed), [size, panel, ringed]);
  useEffect(() => {
    if (data) scene.current?.setData(data, start?.camera ?? null);
  }, [data, start]);
  // After the stage knows about the panel, so the city lands beside it and not under it.
  const lat = open?.lat;
  const lon = open?.lon;
  useEffect(() => {
    if (lat !== undefined && lon !== undefined) scene.current?.lookAt({ lat, lon });
  }, [lat, lon, panel]);
  useEffect(() => {
    if (lit) scene.current?.lookAt(lit);
  }, [lit]);
  // A ring around the last city added belongs to the list it was added in, and that may have closed first.
  if (lit && panel?.place !== null) setLit(null);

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

  function moved(who: string, earth: EarthData, added: boolean) {
    homes.current.set(who, earth.homes[0]);
    setData(earth);
    setLit((added && lightWith(earth.places, earth.homes[0])) || null);
  }
  function close() {
    setPanel(null);
    // Focus was in the panel that is going; Places is where a keyboard picks up again.
    if (rootRef.current?.contains(document.activeElement)) placesRef.current?.focus({ preventScroll: true });
  }
  const pick = (p: EarthPlace) => {
    setListOpen(false);
    setPanel({ place: p.id });
  };
  /** Back is to the list they were opened from. It is about whoever search found only if they are the one opened. */
  const remember = (who: string) => leaveForPerson({ camera: scene.current?.view() ?? null, panel: panel?.found && panel.found.id !== who ? { place } : panel });

  const empty = data !== null && data.places.length === 0;
  const showPanel = panel !== null && data !== null && (place === null || open !== undefined);
  const underSheet = narrow && showPanel;
  const side = showPanel && !narrow ? PANEL_W + PANEL_GAP * 2 : 0;

  return (
    <div ref={rootRef} className="absolute inset-0 overflow-hidden rounded-2xl text-white">
      <div ref={nightAt} className="absolute inset-0 bg-night-sky" />
      <div
        ref={sceneAt}
        data-earth-scene
        // Fades in only once it knows where to look, or the Earth would jump under your eyes.
        className={cn("absolute inset-0 cursor-grab touch-none select-none opacity-0 transition-opacity duration-slow data-[ready]:opacity-100", flat && "hidden")}
      />
      {!failed && (!data || (!ready && !flat)) && <FindingCities />}
      <div ref={starsAt} aria-hidden className="pointer-events-none absolute inset-0" />

      <div ref={overAt} className="pointer-events-none absolute inset-0 *:pointer-events-auto">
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

        {failed && !data && (
          <div role="alert" className="absolute inset-0 grid place-content-center justify-items-center gap-3 text-sm text-white/80">
            Couldn’t load your cities.
            <button type="button" onClick={retry} className={EARTH_PILL}>
              Try again
            </button>
          </div>
        )}
        {empty && !panel && (
          <p className="pointer-events-none! absolute inset-x-6 top-[58%] mx-auto max-w-sm text-balance text-center text-sm text-white/85 [text-shadow:0_0_8px_var(--color-night-sky)]">
            Add someone’s city and it lights up here.
          </p>
        )}

        {data && !underSheet && (
          <>
            {(data.unplaced > 0 || (panel && place === null)) && (
              <button type="button" onClick={() => setPanel({ place: null })} className={cn(EARTH_PILL, "absolute bottom-3 left-3 z-20 text-white/85")}>
                {data.unplaced === 0 ? "Everyone has a city" : `${narrow ? data.unplaced.toLocaleString() : people(data.unplaced)} ${data.unplaced === 1 ? "has" : "have"} no city yet`}
              </button>
            )}
            {!flat && (
              <EarthZoom ends={ends} scene={scene} city={open?.name} right={side || PANEL_GAP}>
                {!empty && <EarthShare data={data} scene={scene} />}
              </EarthZoom>
            )}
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
            narrow={narrow}
            onClose={close}
            onOpenPerson={remember}
            onMoved={moved}
            className={cn(
              "absolute z-20 animate-in fade-in-0 duration-base ease-house",
              narrow ? "inset-x-0 bottom-0 h-[min(264px,44%)] rounded-t-2xl border-t slide-in-from-bottom-6" : "bottom-3 right-3 top-3 w-72 rounded-xl border slide-in-from-right-4"
            )}
          />
        )}
      </div>
    </div>
  );
}
