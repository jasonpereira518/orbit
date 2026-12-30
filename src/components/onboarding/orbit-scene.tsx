"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PlanetArt } from "@/components/interest/planet-art";
import { sleep } from "@/lib/async";
import { prefersReducedMotion } from "@/lib/motion-preference";
import { WELCOME_PLANETS, type WelcomePlanet } from "@/lib/welcome-planets";

/**
 * "Enter orbit": the end of onboarding. The person's own planet (their waitlist ticket's,
 * Earth for a direct invite) settles onto a ring, laps once, and the camera pushes through
 * into the dashboard.
 *
 * It spans a full page load (onboarding leaves with `location.replace`, see `leave` in
 * onboarding-flow.tsx), so it is two halves of one shot. The onboarding page plays the
 * scene to its last frame and drops a short-lived cookie; the (app) layout reads it and
 * server-renders that same last frame over the dashboard, where a CSS animation pushes
 * through it. CSS rather than JS on the far side, so it starts on first paint, before
 * hydration, and there is never a frame of dashboard without it.
 *
 * Reduced motion: the global clamp lands every keyframe on its end state, so the scene shows
 * as a still frame for a moment and the arrival half is gone on first paint.
 */

/**
 * Holds the planet's name, so the far side needs no lookup. The (app) layout reads it by this
 * literal name (importing this module there would grow its budgeted server graph).
 */
const ARRIVAL_COOKIE = "orbit_arrival";

/** The scene's length on the onboarding side: planet in, ring, one lap, words. */
const ENTER_MS = 2400;
/** Reduced motion shows the finished frame; long enough to read, no longer. */
const ENTER_STILL_MS = 900;

/** The cookie value back into a planet, or null for anything that isn't one. */
function arrivalPlanet(value: string | undefined): WelcomePlanet | null {
  return (WELCOME_PLANETS as readonly string[]).includes(value ?? "") ? (value as WelcomePlanet) : null;
}

function OrbitScene({ planet, phase }: { planet: WelcomePlanet; phase: "enter" | "arrive" }) {
  return (
    <div className="orbit-scene" data-phase={phase}>
      <div className="orbit-scene-orb" aria-hidden>
        <svg viewBox="0 0 100 100" className="orbit-scene-ring">
          <circle cx="50" cy="50" r="49.5" pathLength={1} />
        </svg>
        <div className="orbit-scene-arm">
          <div className="orbit-scene-slot">
            <div className="orbit-scene-planet">
              <PlanetArt planet={planet} size={96} className="size-full!" />
            </div>
          </div>
        </div>
      </div>
      <div className="orbit-scene-words">
        <p className="font-heading text-3xl text-white sm:text-4xl">You’re in orbit</p>
        <p className="mt-1.5 text-sm text-white/65">Opening your dashboard</p>
      </div>
    </div>
  );
}

/**
 * The onboarding half. `begin()` puts the scene up; `land(to)` waits out the rest of the
 * scene, leaves the cookie for the far side and navigates. `cancel()` takes it down again
 * when the work it was covering fails.
 */
export function useEnterOrbit(planet: WelcomePlanet) {
  const [on, setOn] = useState(false);
  const startedAt = useRef(0);

  const begin = () => {
    startedAt.current = performance.now();
    setOn(true);
  };
  const land = async (to: string) => {
    // The scene is the wait, so the destination starts loading under it: one request now,
    // its response unused, so the server (a cold function, or a route `next dev` has yet to
    // compile) is warm when the scene ends. Otherwise that load only began after the scene.
    void fetch(to).catch(() => {});
    const length = prefersReducedMotion() ? ENTER_STILL_MS : ENTER_MS;
    const left = length - (performance.now() - startedAt.current);
    if (left > 0) await sleep(left);
    document.cookie = `${ARRIVAL_COOKIE}=${planet}; path=/; max-age=30; samesite=lax`;
    window.location.replace(to);
  };
  const cancel = () => setOn(false);

  const scene = on
    ? createPortal(
        <div role="status">
          <OrbitScene planet={planet} phase="enter" />
        </div>,
        document.body,
      )
    : null;

  return { begin, land, cancel, scene };
}

/**
 * The dashboard half: the last frame, pushed through on first paint. Handed the raw cookie by
 * the (app) layout through AppShell, which keeps this module out of the layout's budgeted
 * server graph. Clears the cookie so a reload doesn't replay it, and leaves the DOM once the
 * push has finished.
 */
export function OrbitArrival({ cookie }: { cookie: string | null }) {
  const planet = arrivalPlanet(cookie ?? undefined);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (planet) document.cookie = `${ARRIVAL_COOKIE}=; path=/; max-age=0; samesite=lax`;
  }, [planet]);
  if (!planet || gone) return null;
  return (
    <div aria-hidden onAnimationEnd={(e) => e.target === e.currentTarget.firstChild && setGone(true)}>
      <OrbitScene planet={planet} phase="arrive" />
    </div>
  );
}
