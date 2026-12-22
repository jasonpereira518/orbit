"use client";

import { useLayoutEffect, useRef } from "react";
import { motion, type MotionValue } from "motion/react";
import { cn } from "@/lib/utils";
import { prefersReducedMotion } from "@/lib/motion-preference";
import { GLIDE_EASE, GLIDE_MS, glideStart, onScreen, solarHandoff, type SolarPose } from "@/lib/sky-handoff";
import { usePrefersReducedMotion } from "@/lib/use-prefers-reduced-motion";

/**
 * Scroll-scrubbed camera values from the hero pin. The scrub writes only to
 * the stage tilt and the cadence-ring group — the rAF loop stays the sole
 * writer of per-planet transforms (two writers on one node is a hazard).
 * REST_TILT_X/Y in hero-pin.tsx mirror BASE_TILT_X/Y — keep in sync.
 */
export type HeroSolarCamera = {
  rotateX: MotionValue<number>;
  rotateY: MotionValue<number>;
  cadenceOpacity: MotionValue<number>;
};

type PlanetDef = {
  id: string;
  orbit: number;
  /** Visual sphere radius in view units (before ringed-art scale). */
  size: number;
  startAngle: number;
  duration: string;
  glow: string;
  /** PNG includes rings/moons — use a larger layout box. */
  hasArtRings?: boolean;
};

/**
 * Real solar system order, one planet per ring.
 * Circular orbits match the SVG guides so each body sits on its line.
 * startAngle: zig-zag around the clock so neighbors aren't a spiral arm.
 */
const PLANETS: PlanetDef[] = [
  {
    id: "mercury",
    orbit: 54,
    size: 8,
    startAngle: 18,
    duration: "16s",
    glow: "rgba(170, 160, 150, 0.45)",
  },
  {
    id: "venus",
    orbit: 78,
    size: 11,
    startAngle: 205,
    duration: "24s",
    glow: "rgba(220, 190, 120, 0.5)",
  },
  {
    id: "earth",
    orbit: 104,
    size: 12,
    startAngle: 112,
    duration: "34s",
    glow: "rgba(80, 160, 220, 0.55)",
  },
  {
    id: "mars",
    orbit: 128,
    size: 9,
    startAngle: 292,
    duration: "42s",
    glow: "rgba(200, 100, 70, 0.5)",
  },
  {
    id: "jupiter",
    orbit: 156,
    size: 16,
    startAngle: 168,
    duration: "78s",
    glow: "rgba(200, 160, 100, 0.45)",
  },
  {
    id: "saturn",
    orbit: 184,
    size: 12,
    startAngle: 48,
    duration: "105s",
    glow: "rgba(210, 190, 140, 0.45)",
    hasArtRings: true,
  },
  {
    id: "uranus",
    orbit: 210,
    size: 10,
    startAngle: 248,
    duration: "175s",
    glow: "rgba(140, 210, 210, 0.5)",
    hasArtRings: true,
  },
  {
    id: "neptune",
    orbit: 234,
    size: 11,
    startAngle: 128,
    duration: "220s",
    glow: "rgba(70, 120, 220, 0.55)",
  },
];

const ORBIT_RADII = PLANETS.map((p) => p.orbit);
const CX = 220;
const CY = 220;
const VIEW = 440;

/**
 * Hold start spacing through the enter animation so the opening
 * composition reads balanced before orbits begin.
 */
const START_HOLD_MS = 900;

/** Resting camera angle — slight top-down view of the ecliptic. */
const BASE_TILT_X = 28;
const BASE_TILT_Y = -12;

/** Ringed PNGs need a larger box so rings/moons aren't clipped. */
const ART_RING_SCALE = 1.4;

/** Sun art radius in view units (PNG includes rays/glow). */
const SUN_SIZE = 38;

function effectiveRadius(p: PlanetDef) {
  return p.size * (p.hasArtRings ? ART_RING_SCALE : 1);
}

function parseSeconds(duration: string) {
  return Number.parseFloat(duration) || 1;
}

function planetPosition(p: PlanetDef, elapsedMs: number, motionOk: boolean) {
  const periodMs = parseSeconds(p.duration) * 1000;
  const orbitElapsed = Math.max(0, elapsedMs - START_HOLD_MS);
  const angleDeg = motionOk
    ? p.startAngle + (orbitElapsed / periodMs) * 360
    : p.startAngle;
  const rad = (angleDeg * Math.PI) / 180;
  const x = CX + p.orbit * Math.cos(rad);
  const y = CY + p.orbit * Math.sin(rad);
  return { x, y };
}

function applyPlanetTransform(
  el: HTMLElement,
  p: PlanetDef,
  elapsedMs: number,
  motionOk: boolean,
  stagePx: number
) {
  const { x, y } = planetPosition(p, elapsedMs, motionOk);
  const px = (x / VIEW) * stagePx;
  const py = (y / VIEW) * stagePx;
  el.style.transform = `translate3d(${px}px, ${py}px, 0.5px) translate(-50%, -50%)`;
  const depth = Math.round(y);
  if (el.dataset.depth !== String(depth)) {
    el.dataset.depth = String(depth);
    el.style.zIndex = String(depth);
  }
}

function PlanetSphere({ p }: { p: PlanetDef }) {
  const diameter = (effectiveRadius(p) * 2) / VIEW;
  const initial = planetPosition(p, 0, false);

  return (
    <div
      className={cn(
        "hero-planet-3d",
        `hero-planet-3d--${p.id}`,
        p.hasArtRings && "hero-planet-3d--art-rings"
      )}
      data-planet={p.id}
      style={{
        width: `${diameter * 100}%`,
        height: `${diameter * 100}%`,
        transform: `translate3d(${(initial.x / VIEW) * VIEW}px, ${(initial.y / VIEW) * VIEW}px, 0.5px) translate(-50%, -50%)`,
        ["--planet-glow" as string]: p.glow,
      }}
    >
      <div className="hero-planet-sphere">
        <picture>
          <source type="image/avif" srcSet={`/landing/planets/${p.id}.avif`} />
          <source type="image/webp" srcSet={`/landing/planets/${p.id}.webp`} />
          <img
            className="hero-planet-art"
            src={`/landing/planets/${p.id}.png`}
            alt=""
            draggable={false}
          />
        </picture>
      </div>
      <div className="hero-planet-atmosphere" />
    </div>
  );
}

/** Where a solar system stands on screen, by its centre. */
function spotOf(box: HTMLElement) {
  const r = box.getBoundingClientRect();
  return { rect: r, x: r.x + r.width / 2, y: r.y + r.height / 2, width: r.width };
}

/** The three labeled cadence rings (venus/jupiter/neptune orbits). */
const CADENCE_RADII = [78, 156, 234];

export function HeroSolarSystem({
  className,
  camera,
}: {
  className?: string;
  camera?: HeroSolarCamera;
}) {
  const reducedMotion = usePrefersReducedMotion();
  const boxRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const planetsRef = useRef<HTMLDivElement>(null);
  /** The last page's solar system, until this one has glided home from it. */
  const arrivedFrom = useRef<SolarPose | null | undefined>(undefined);
  const startTime = useRef(0);
  const motionOk = !reducedMotion;

  useLayoutEffect(() => {
    const box = boxRef.current;
    const stage = stageRef.current;
    // Taken on every run and used from the first: React's development double-run leaves a note
    // of its own in between, and that one must not replay a glide or cancel the entrance.
    const note = solarHandoff.take(performance.now());
    if (arrivedFrom.current === undefined) arrivedFrom.current = note;
    const from = arrivedFrom.current;
    startTime.current = from?.startedAt ?? performance.now();

    const glides: Animation[] = [];
    if (from && box && stage) {
      box.style.animation = "none"; // it is already here, so it does not enter
      if (prefersReducedMotion()) {
        arrivedFrom.current = null; // already home, even if motion is turned on later
      } else {
        const timing = { duration: GLIDE_MS, easing: GLIDE_EASE };
        const start = glideStart(from, spotOf(box));
        glides.push(
          box.animate([{ transform: start }, { transform: "none" }], timing),
          stage.animate([{ transform: from.tilt }], timing)
        );
        box.dataset.gliding = ""; // the sign-in form fades in while this is set
        glides[0].onfinish = () => {
          delete box.dataset.gliding;
          arrivedFrom.current = null;
        };
      }
    }
    /** Note where this one stands for the next page, then stop. */
    const handOver = () => {
      if (box && stage) {
        const { rect, ...spot } = spotOf(box);
        if (onScreen(rect, { width: window.innerWidth, height: window.innerHeight })) {
          const tilt = getComputedStyle(stage).transform;
          solarHandoff.leave({ ...spot, tilt, startedAt: startTime.current }, performance.now());
        }
      }
      for (const glide of glides) glide.cancel();
      if (box) delete box.dataset.gliding;
    };

    const planetEls = new Map<string, HTMLElement>();
    const root = planetsRef.current;
    if (root) {
      for (const p of PLANETS) {
        const el = root.querySelector<HTMLElement>(`[data-planet="${p.id}"]`);
        if (el) planetEls.set(p.id, el);
      }
    }

    let stagePx = root?.clientWidth ?? 0;
    const resize = () => {
      stagePx = root?.clientWidth ?? 0;
    };
    const ro = root ? new ResizeObserver(resize) : null;
    if (root && ro) ro.observe(root);

    if (!motionOk) {
      for (const p of PLANETS) {
        const el = planetEls.get(p.id);
        if (el) applyPlanetTransform(el, p, 0, false, stagePx);
      }
      return () => {
        handOver();
        ro?.disconnect();
      };
    }

    let raf = 0;
    const place = (now: number) => {
      const elapsed = now - startTime.current;
      for (const p of PLANETS) {
        const el = planetEls.get(p.id);
        if (el) applyPlanetTransform(el, p, elapsed, true, stagePx);
      }
    };
    const tick = (now: number) => {
      place(now);
      raf = requestAnimationFrame(tick);
    };
    // Mid-orbit from the first frame, not a jump on the second.
    if (from) place(performance.now());

    // Run orbits only while the stage is on screen in a foreground tab —
    // once the pinned hero scrolls away there is nothing to animate.
    let inView = true;
    const sync = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden && inView) {
        raf = requestAnimationFrame(tick);
      }
    };
    const io = root
      ? new IntersectionObserver((entries) => {
          inView = entries[0]?.isIntersecting ?? true;
          sync();
        })
      : null;
    if (root && io) io.observe(root);
    sync();

    document.addEventListener("visibilitychange", sync);

    return () => {
      handOver();
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", sync);
      io?.disconnect();
      ro?.disconnect();
    };
  }, [motionOk]);

  return (
    <div
      ref={boxRef}
      className={cn(
        "hero-solar relative mx-auto aspect-square w-full max-w-[560px] overflow-visible",
        "landing-solar-enter",
        className
      )}
      style={{ perspective: "1100px", perspectiveOrigin: "50% 45%" }}
      aria-hidden
    >
      <motion.div
        ref={stageRef}
        className="hero-solar-stage relative h-full w-full"
        style={
          camera
            ? {
                rotateX: camera.rotateX,
                rotateY: camera.rotateY,
                transformStyle: "preserve-3d",
              }
            : {
                transform: `rotateX(${BASE_TILT_X}deg) rotateY(${BASE_TILT_Y}deg)`,
                transformStyle: "preserve-3d",
              }
        }
      >
        <svg
          viewBox={`0 0 ${VIEW} ${VIEW}`}
          className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
          role="presentation"
        >
          <g className="hero-solar-rings">
            {ORBIT_RADII.map((r) => (
              <circle
                key={r}
                cx={CX}
                cy={CY}
                r={r}
                fill="none"
                stroke="rgba(122, 168, 150, 0.18)"
                strokeWidth={0.5}
              />
            ))}
          </g>
          {camera ? (
            <motion.g style={{ opacity: camera.cadenceOpacity }}>
              {CADENCE_RADII.map((r) => (
                <circle
                  key={r}
                  cx={CX}
                  cy={CY}
                  r={r}
                  fill="none"
                  stroke="rgba(242, 193, 78, 0.4)"
                  strokeWidth={0.75}
                />
              ))}
            </motion.g>
          ) : null}
        </svg>

        <div
          className="hero-solar-sun pointer-events-none absolute left-1/2 top-1/2 z-[1]"
          style={{
            width: `${(SUN_SIZE * 2 * 100) / VIEW}%`,
            height: `${(SUN_SIZE * 2 * 100) / VIEW}%`,
            transform: "translate(-50%, -50%)",
          }}
        >
          <picture>
            <source type="image/avif" srcSet="/landing/planets/sun.avif" />
            <source type="image/webp" srcSet="/landing/planets/sun.webp" />
            <img
              className="hero-solar-sun-art h-full w-full object-contain"
              src="/landing/planets/sun.png"
              alt=""
              draggable={false}
            />
          </picture>
        </div>

        <div
          ref={planetsRef}
          className="pointer-events-none absolute inset-0 z-[2]"
          style={{ transformStyle: "preserve-3d" }}
        >
          {PLANETS.map((p) => (
            <PlanetSphere key={p.id} p={p} />
          ))}
        </div>
      </motion.div>
    </div>
  );
}
