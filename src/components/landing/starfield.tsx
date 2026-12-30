"use client";

import { useLayoutEffect, useRef } from "react";
import { usePrefersReducedMotion } from "@/lib/use-prefers-reduced-motion";
import { STAR_GOLD, STAR_WHITE, paintSpace } from "@/lib/sky-palette";
import {
  announceStarfieldFigure,
  STARFIELD_LIGHT_EVENT,
  STARFIELD_PULSE_EVENT,
  STARFIELD_THREAD_EVENT,
  type StarfieldLightDetail,
  type StarfieldPulseDetail,
  type StarfieldThreadDetail,
} from "@/lib/starfield-events";
import {
  createConstellationSearch,
  type ConstellationMatch,
  type ConstellationSearch,
} from "@/lib/constellation-match";
import {
  STREAK_LAG_MS,
  WARP_EXTRA_SPAN,
  WARP_FIELD_REACH,
  WARP_LAP,
  WARP_SHARE,
  WARP_MS,
  introOrigin,
  landingWarpStart,
  skyAlpha,
  warpLogK,
  warpPoint,
  warpProgress,
  warpShareAlpha,
  warpStarAlpha,
} from "@/lib/landing-intro";
import { starHandoff } from "@/lib/sky-handoff";

// Opaque fills with the alpha on `globalAlpha`: an `rgba(…, alpha)` string per star per
// frame was ~1,400 strings a frame for the canvas to allocate and parse, all session long.
const WHITE_FILL = `rgb(${STAR_WHITE})`;
const GOLD_FILL = `rgb(${STAR_GOLD})`;
const BLOOM_SHADOW = `rgba(${STAR_GOLD}, 0.8)`;

type Star = {
  x: number;
  /** Position within the virtual field, NOT the viewport. See FIELD_MULT. */
  y: number;
  r: number;
  a: number;
  twinkle: number;
  phase: number;
  gold: boolean;
  bloom: boolean;
  /**
   * Interactive-only state: the star's current displacement from rest, in viewport px,
   * and how lit it is (0..1). Applied AFTER the field wrap, so a star crossing the seam
   * carries its offset with it. Always zero when the sky is not interactive.
   */
  ox: number;
  oy: number;
  glow: number;
  /**
   * Displacement onto the star's place in a named constellation, on top of
   * ox/oy. Non-zero only for the handful of stars a figure is currently drawn
   * through, and eased back to nothing when it fades. See `applyWarp`.
   */
  wx: number;
  wy: number;
  /**
   * First-visit landing intro only: the star's lap offset (d0) and extra flight distance (d1),
   * both random in [0, WARP_LAP) (`lib/landing-intro.ts`). Zero, and never read, on every other
   * sky.
   */
  d0: number;
  d1: number;
};

type ShootingStar = {
  x: number;
  y: number;
  len: number;
  speed: number;
  life: number;
  maxLife: number;
  angle: number;
};

/** One signup burst: a ring expanding from where the form's button was. */
type Pulse = { x: number; y: number; start: number };

/** What the constellation matcher is handed: drawn positions, nothing else. */
type FieldPoint = { x: number; y: number };

/** The star field is this many viewports tall and wraps vertically. The
 * canvas itself stays viewport-sized: sizing it to the page's scrollHeight
 * (~10,000px here) would allocate a ~300MB backing store at DPR 2 and blow
 * past iOS Safari's canvas-area cap, where the canvas silently blanks. */
const FIELD_MULT = 2;
/** Stars drift at a fraction of scroll speed, so the sky reads as far away.
 * The field repeats every FIELD_MULT / PARALLAX ≈ 5.7 viewports — once on a
 * page this long, and invisible in a landmark-free random field. */
const PARALLAX = 0.35;
/** One star per this many virtual px² — raise it to thin the sky out. Cap
 * keeps the per-frame arc count bounded on ultrawide displays. */
const STAR_AREA = 2650;
const STAR_CAP = 1400;
/** The flight's temporary edge stars (landing intro only, ~2.4s). */
const EDGE_STAR_CAP = 1800;

/* ── The gravity well (interactive skies only) ──
 *
 * Stars within WELL_RADIUS of the pointer lean toward it and brighten, then ease
 * back once it moves on. The target displacement is a FRACTION of the star's
 * distance to the pointer, scaled by a smoothstep falloff, so it goes to zero at
 * the cursor itself: stars gather around the pointer, they never pile onto it.
 * The release rate is deliberately slower than the attack — a sky that snaps
 * back reads as magnetism; one that lingers reads as gravity. */
const WELL_RADIUS = 220;
const WELL_RADIUS_SQ = WELL_RADIUS * WELL_RADIUS;
const WELL_PULL = 0.4;
/** Rates in s⁻¹, applied as `1 - e^(-rate·dt)` so a dropped frame lands in the
 * same place as two normal ones. */
const WELL_ATTACK = 6;
const WELL_RELEASE = 3.2;
const WELL_GLOW = 0.6;
const WELL_RADIUS_BOOST = 0.9;
/** Above this much glow a star also gets a soft halo arc. */
const HALO_MIN = 0.55;
/** Offsets under this are snapped to zero, which is what lets the loop notice
 * the sky has fully settled and go back to the plain (non-interactive) path. */
const SETTLE_EPS = 0.05;
/** A tab that was hidden for a minute must not integrate a minute of motion. */
const DT_MAX = 0.05;

/* ── The signup pulse ── */
const PULSE_MS = 1100;
const PULSE_RADIUS = 360;
/** Half-width of the band of stars the ring is currently pushing. */
const PULSE_BAND = 70;
const PULSE_PUSH = 34;
/** Crisper than the well, so the ring reads as a wavefront passing through. */
const PULSE_RATE = 14;
const PULSE_SHOOTERS = 4;
const PULSE_CAP = 3;

/* ── Constellation recognition ──
 *
 * Hold the cursor still and the sky answers: the stars around it are searched
 * for the real figure they come closest to tracing, and that figure is drawn
 * over them and named (`lib/constellation-match.ts`).
 *
 * The wait is deliberate. It has to be long enough that someone crossing the
 * page is never interrupted by a figure they did not ask for, and short enough
 * that resting the cursor and looking at the sky is rewarded before attention
 * moves on. Movement below JITTER_PX does not count as moving: a hand resting
 * on a trackpad still sends events. */
const IDLE_MS = 620;
const JITTER_PX = 4;
/** Movement past this abandons the figure — it belongs to where the cursor was. */
const RELEASE_PX = 26;
const FIGURE_IN_MS = 900;
const FIGURE_OUT_MS = 420;
/** Each line is drawn in turn rather than the figure appearing at once, which
 * is what makes it read as being traced for you. */
const FIGURE_EDGE_STAGGER_MS = 90;
/**
 * How long the search may run per frame.
 *
 * Fifty-six figures against thirty stars is roughly 10ms of work — a dropped
 * frame if it ran in one go, at the exact moment the user is watching the sky
 * and nothing else is moving. Spread at 2ms a frame it finishes in a handful of
 * frames, which nobody can see, and every one of those frames still ships.
 */
const SEARCH_BUDGET_MS = 2;

/**
 * Interactive skies only: while NOTHING moves — no scroll, no shooting star, no
 * pulse, no gravity well, no figure — the only change between frames is the
 * twinkle, a slow alpha drift that nobody can tell from 30fps. So a calm sky
 * repaints every other frame, halving what the page costs at rest (the canvas
 * redraw, its commit and raster). Any motion is caught on the very next frame,
 * so a scroll or a streak always runs at full rate.
 */
const CALM_FRAME_MS = 30;

/* ── Share threads (interactive skies only) ──
 *
 * A completed share of the waitlist link draws a gold thread from the pass up into the
 * sky and leaves a hollow star at its end: an invite, waiting. When a friend joins, the
 * oldest waiting star fills in. The stars live in FIELD coordinates, so they drift with
 * the parallax like every other star; they last as long as the page. */
const THREAD_DRAW_MS = 700;
/** The line itself is gone by this point; only the star remains. */
const THREAD_LINE_MS = 1500;
const THREAD_LIGHT_MS = 800;
const THREAD_CAP = 10;
const THREAD_RING_R = 3.5;

/* Nebulae, the base gradient and the corner vignette all live in
 * `lib/sky-palette.ts` now: the warp stage cross-fades into this exact
 * image at the end of a lift-off, and a half-shade of drift between the two
 * shows up as a visible seam at the moment the user is looking at the sky. */

/**
 * `interactive` adds the cursor gravity well and listens for the signup pulse
 * (`lib/starfield-events.ts`). Off by default, and when off this component binds
 * no pointer listeners and runs exactly the per-star work it always has — the
 * landing, pricing and docs skies are shared with the warp stages and must not
 * drift. Under reduced motion the prop is ignored entirely: the single static
 * frame stays static.
 *
 * `intro` (the landing page only) plays the first-visit warp: for WARP_MS the real stars
 * streak out of the solar system's centre and land on their rest positions, then the loop is
 * exactly the plain sky. It only plays when `lib/landing-intro.ts` says this load is a first
 * visit; it is ignored on interactive skies.
 */
export function Starfield({
  interactive = false,
  intro = false,
}: {
  interactive?: boolean;
  intro?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reduced = usePrefersReducedMotion();

  // Before paint, so a sky carried over from the last page is there in this page's first frame.
  useLayoutEffect(() => {
    /** The last page's stars, for the first build only (`lib/sky-handoff.ts`). */
    let carried = starHandoff.take(performance.now());
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Any interactivity at all (the pulse works on every device) versus the pointer
    // well, which is for fine pointers only: a finger occludes what it bends, and a
    // well that follows a scrolling thumb just jitters.
    const well = interactive && !reduced;
    const hoverOk =
      well && window.matchMedia("(hover: hover) and (pointer: fine)").matches;

    let raf = 0;
    let stars: Star[] = [];
    let shooters: ShootingStar[] = [];
    let nextShot = 0;
    let width = 0;
    let height = 0;
    let fieldH = 0;
    let dpr = 1;
    // The base gradient plus the nebulae are several full-screen radial
    // fills. Rebuilding those every frame was the most expensive op in the
    // loop, so they are rendered once per resize and blitted thereafter.
    let bg: HTMLCanvasElement | null = null;

    // The first-visit warp. `warpEnd` is -Infinity on every sky that does not play it, so the
    // per-frame `now < warpEnd` check is the only cost there.
    const warpFrom =
      intro && !interactive && !reduced ? landingWarpStart(performance.now()) : null;
    let warpEnd = warpFrom === null ? -Infinity : warpFrom + WARP_MS;
    let warpOx = 0;
    let warpOy = 0;
    /** Temporary stars resting just off-screen; drawn only during the flight. */
    let edgeStars: Star[] = [];

    /**
     * One star of the first-visit flight. The star is drawn on the line from the sun through its
     * rest position, e^u of the way out, streaming outward and wrapping back to the sun until its
     * last lap lands it at rest. The streak joins where it was STREAK_LAG_MS ago — skipped across
     * a wrap, which would otherwise draw a line from the edge back to the sun. Culled on the
     * drawn position. Returns where to draw a plain dot, or null when it drew a streak or is
     * off-screen.
     */
    function paintFlightStar(
      s: Star,
      restX: number,
      restY: number,
      alpha: number,
      r: number,
      p: number,
      prevP: number
    ): { x: number; y: number; alpha: number } | null {
      const u = warpLogK(s.d0, s.d1, p);
      const head = warpPoint(restX, restY, warpOx, warpOy, Math.exp(u));
      if (head.y < -8 || head.y > height + 8 || head.x < -8 || head.x > width + 8) return null;
      const a = alpha * warpStarAlpha(s.d0, s.d1, p);
      const uPrev = warpLogK(s.d0, s.d1, prevP);
      if (uPrev <= u) {
        const tail = warpPoint(restX, restY, warpOx, warpOy, Math.exp(uPrev));
        if (Math.abs(head.x - tail.x) + Math.abs(head.y - tail.y) >= 0.5) {
          ctx!.strokeStyle = s.gold ? GOLD_FILL : WHITE_FILL;
          ctx!.globalAlpha = a;
          ctx!.lineWidth = r * 2;
          ctx!.lineCap = "round";
          ctx!.beginPath();
          ctx!.moveTo(tail.x, tail.y);
          ctx!.lineTo(head.x, head.y);
          ctx!.stroke();
          return null;
        }
      }
      return { x: head.x, y: head.y, alpha: a };
    }
    let drawnOnce = false;

    // Interactive state. `settled` is what keeps the idle cost equal to a plain
    // sky: once the pointer has left and every offset has decayed to nothing, the
    // whole well block is skipped until something disturbs it again.
    let px = 0;
    let py = 0;
    let pointerActive = false;
    let settled = true;
    let lastNow = 0;
    let pulses: Pulse[] = [];

    // The figure currently drawn over the sky, if any. It holds the star
    // objects rather than their positions, so the lines stay glued to the
    // stars as they settle instead of hanging in the empty space where they were found.
    let figure: {
      match: ConstellationMatch;
      stars: Star[];
      shownAt: number;
      /** Set when the pointer has left; the figure fades from here. */
      endedAt: number | null;
    } | null = null;
    let restingSince = 0;
    /** One search per rest: a failed look must not re-run every frame. */
    let searched = false;
    /** A search in progress, stepped a couple of milliseconds at a time. */
    let pending: ConstellationSearch | null = null;
    /** The stars `pending` was handed, in the order it knows them by. */
    let pendingStars: Star[] = [];
    let figureScrollY = 0;
    /** When the sky was last actually drawn, and at what scroll — see CALM_FRAME_MS. */
    let lastPaint = 0;
    let lastPaintScrollY = -1;

    /** Shared-link stars: where the thread started (viewport), where the star sits (field). */
    type Thread = { ox: number; oy: number; fx: number; fy: number; start: number; litAt: number | null };
    const threads: Thread[] = [];

    /** Whether any thread is mid-draw or mid-light — motion, so the frame is not calm. */
    function threadsBusy(now: number) {
      for (const t of threads) {
        if (now - t.start < THREAD_LINE_MS) return true;
        if (t.litAt !== null && now - t.litAt < THREAD_LIGHT_MS) return true;
      }
      return false;
    }

    function paintBackground() {
      // Resized in place: a fresh viewport-sized bitmap per resize event (~20MB at 2x) was
      // garbage the moment the next event came, and a window drag sends dozens a second.
      const off = bg ?? document.createElement("canvas");
      off.width = Math.floor(width * dpr);
      off.height = Math.floor(height * dpr);
      const bctx = off.getContext("2d");
      if (!bctx) return;
      bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paintSpace(bctx, width, height);
      bg = off;
    }

    function resize() {
      // Resizing the canvas clears it, so the next frame must draw, calm or not.
      lastPaint = 0;
      // A resize or rotation mid-warp ends it: the stars are rebuilt below, and streaks joined
      // to the old layout would cross the whole screen.
      if (drawnOnce) warpEnd = -Infinity;
      const warping = performance.now() < warpEnd;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      fieldH = height * FIELD_MULT;
      canvas!.width = Math.floor(width * dpr);
      canvas!.height = Math.floor(height * dpr);
      canvas!.style.width = `${width}px`;
      canvas!.style.height = `${height}px`;
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);

      paintBackground();

      const count = Math.min(Math.floor((width * fieldH) / STAR_AREA), STAR_CAP);
      const makeStar = (x: number, y: number): Star => {
        const gold = Math.random() < 0.04;
        return {
          x,
          y,
          r: Math.random() * 1.4 + 0.3,
          a: Math.random() * 0.55 + 0.25,
          twinkle: Math.random() * 0.008 + 0.004,
          phase: Math.random() * Math.PI * 2,
          gold,
          bloom: gold && Math.random() < 0.35,
          ox: 0,
          oy: 0,
          glow: 0,
          wx: 0,
          wy: 0,
          d0: warping ? Math.random() * WARP_LAP : 0,
          d1: warping ? Math.random() * WARP_EXTRA_SPAN : 0,
        };
      };
      // The same window shows the same sky. The first-visit warp scatters its own.
      const same = carried && !warping && carried.width === width && carried.height === height;
      stars = same
        ? (carried!.stars as Star[])
        : Array.from({ length: count }, () =>
            makeStar(Math.random() * width, Math.random() * fieldH)
          );
      carried = null;
      edgeStars = [];
      if (warping) {
        // The vanishing point is the solar system's centre, so the sky comes out of the place
        // the system then grows into. The canvas is fixed at inset 0, so viewport = canvas px.
        const origin = introOrigin(
          document.querySelector("[data-sky-warp-origin]")?.getBoundingClientRect(),
          width,
          height
        );
        if (origin) {
          warpOx = origin.x;
          warpOy = origin.y;
          // The temporary edge stars (WARP_FIELD_REACH): the same density as the sky, resting
          // in the band between the screen and REACH times its distance from the sun, in
          // viewport px (no field wrap — they only exist for the flight).
          const x0 = warpOx - WARP_FIELD_REACH * warpOx;
          const x1 = warpOx + WARP_FIELD_REACH * (width - warpOx);
          const y0 = warpOy - WARP_FIELD_REACH * warpOy;
          const y1 = warpOy + WARP_FIELD_REACH * (height - warpOy);
          const band = (x1 - x0) * (y1 - y0) - width * height;
          // Only the flying share: edge stars are all fliers, and land off-screen.
          const n = Math.min(
            Math.round((band * count * WARP_SHARE) / (width * fieldH)),
            EDGE_STAR_CAP
          );
          while (edgeStars.length < n) {
            const ex = x0 + Math.random() * (x1 - x0);
            const ey = y0 + Math.random() * (y1 - y0);
            if (ex >= 0 && ex <= width && ey >= 0 && ey <= height) continue;
            edgeStars.push(makeStar(ex, ey));
          }
        } else {
          // Scrolled past the hero before the sky loaded: plain sky (lib/landing-intro.ts).
          warpEnd = -Infinity;
        }
      }

      // `stars` has just been rebuilt, so a figure still holding the old
      // objects would draw lines to stars that are no longer in the sky.
      clearWarp();
      figure = null;
      searched = false;
      pending = null;

      if (reduced) draw(performance.now());
    }

    function spawnShooter(now: number) {
      shooters.push({
        x: Math.random() * width * 0.7 + width * 0.1,
        y: Math.random() * height * 0.35,
        len: Math.random() * 90 + 70,
        speed: Math.random() * 6 + 8,
        life: 0,
        maxLife: Math.random() * 28 + 22,
        angle: Math.PI / 4 + (Math.random() - 0.5) * 0.25,
      });
      nextShot = now + Math.random() * 2800 + 2200;
    }

    /**
     * The pulse's shooters: a fan leaving the button upward, toward the hero,
     * rather than the ambient ones' lazy top-left-to-bottom-right drift. Bypasses
     * the two-at-a-time cap on purpose — this is the sky answering a click.
     */
    function spawnBurstShooter(x: number, y: number, i: number) {
      const angle =
        -Math.PI / 2 + (i - (PULSE_SHOOTERS - 1) / 2) * 0.7 + (Math.random() - 0.5) * 0.3;
      shooters.push({
        x: x + Math.cos(angle) * 24,
        y: y + Math.sin(angle) * 24,
        len: Math.random() * 50 + 60,
        speed: Math.random() * 5 + 9,
        life: 0,
        maxLife: Math.random() * 12 + 22,
        angle,
      });
    }

    function onThread(e: Event) {
      const { x, y } = (e as CustomEvent<StarfieldThreadDetail>).detail;
      // Up, and away from the middle of the page, where the copy runs.
      const away = x < width / 2 ? -1 : 1;
      const angle = -Math.PI / 2 + away * (0.35 + Math.random() * 0.7);
      const dist = 180 + Math.random() * 140;
      const tx = Math.min(width - 24, Math.max(24, x + Math.cos(angle) * dist));
      const ty = Math.min(height - 24, Math.max(24, y + Math.sin(angle) * dist));
      const yOff = (window.scrollY * PARALLAX) % fieldH;
      if (threads.length >= THREAD_CAP) threads.shift();
      threads.push({ ox: x, oy: y, fx: tx, fy: (((ty + yOff) % fieldH) + fieldH) % fieldH, start: performance.now(), litAt: null });
    }

    function onLight(e: Event) {
      let { count } = (e as CustomEvent<StarfieldLightDetail>).detail;
      const now = performance.now();
      for (const t of threads) {
        if (count <= 0) break;
        if (t.litAt !== null) continue;
        t.litAt = now;
        count--;
      }
    }

    /** The threads and their stars, over the field. */
    function paintThreads(now: number, yOff: number) {
      for (const t of threads) {
        const sx = t.fx;
        const sy = (((t.fy - yOff) % fieldH) + fieldH) % fieldH;
        const age = now - t.start;
        const drawn = Math.min(1, age / THREAD_DRAW_MS);
        const eased = 1 - Math.pow(1 - drawn, 3);

        if (age < THREAD_LINE_MS) {
          const fade = age < THREAD_DRAW_MS ? 1 : 1 - (age - THREAD_DRAW_MS) / (THREAD_LINE_MS - THREAD_DRAW_MS);
          ctx!.strokeStyle = `rgba(${STAR_GOLD}, ${0.55 * fade})`;
          ctx!.lineWidth = 1;
          ctx!.lineCap = "round";
          ctx!.beginPath();
          ctx!.moveTo(t.ox, t.oy);
          ctx!.lineTo(t.ox + (sx - t.ox) * eased, t.oy + (sy - t.oy) * eased);
          ctx!.stroke();
        }
        if (drawn < 1 || sy < -30 || sy > height + 30) continue;

        if (t.litAt === null) {
          ctx!.strokeStyle = `rgba(${STAR_GOLD}, 0.6)`;
          ctx!.lineWidth = 1;
          ctx!.beginPath();
          ctx!.arc(sx, sy, THREAD_RING_R, 0, Math.PI * 2);
          ctx!.stroke();
          continue;
        }
        const lt = Math.min(1, (now - t.litAt) / THREAD_LIGHT_MS);
        if (lt < 1) {
          ctx!.strokeStyle = `rgba(${STAR_GOLD}, ${0.6 * (1 - lt)})`;
          ctx!.lineWidth = 1;
          ctx!.beginPath();
          ctx!.arc(sx, sy, THREAD_RING_R + 18 * (1 - Math.pow(1 - lt, 3)), 0, Math.PI * 2);
          ctx!.stroke();
        }
        ctx!.shadowBlur = 8;
        ctx!.shadowColor = BLOOM_SHADOW;
        ctx!.fillStyle = GOLD_FILL;
        ctx!.globalAlpha = 0.5 + 0.45 * lt;
        ctx!.beginPath();
        ctx!.arc(sx, sy, 2.6, 0, Math.PI * 2);
        ctx!.fill();
        ctx!.shadowBlur = 0;
        ctx!.globalAlpha = 1;
      }
    }

    function onPulse(e: Event) {
      const { x, y } = (e as CustomEvent<StarfieldPulseDetail>).detail;
      if (pulses.length >= PULSE_CAP) pulses.shift();
      const now = performance.now();
      pulses.push({ x, y, start: now });
      for (let i = 0; i < PULSE_SHOOTERS; i++) spawnBurstShooter(x, y, i);
      // Keep the ambient spawner quiet for a beat so the burst is the only streak.
      nextShot = now + 2000;
      settled = false;
    }

    /** Gold bloom and ring for each live pulse. Painted under the stars so
     * their bodies stay crisp on top of the wash. */
    function paintPulses(now: number) {
      for (const p of pulses) {
        const t = (now - p.start) / PULSE_MS;
        const fade = 1 - t;
        const ringR = PULSE_RADIUS * (1 - Math.pow(1 - t, 3));
        if (ringR < 1) continue;

        const bloom = ctx!.createRadialGradient(p.x, p.y, 0, p.x, p.y, ringR);
        bloom.addColorStop(0, `rgba(${STAR_GOLD}, ${0.22 * fade * fade})`);
        bloom.addColorStop(0.5, `rgba(${STAR_GOLD}, ${0.06 * fade})`);
        bloom.addColorStop(1, `rgba(${STAR_GOLD}, 0)`);
        ctx!.fillStyle = bloom;
        ctx!.beginPath();
        ctx!.arc(p.x, p.y, ringR, 0, Math.PI * 2);
        ctx!.fill();

        ctx!.strokeStyle = `rgba(${STAR_GOLD}, ${0.4 * fade})`;
        ctx!.lineWidth = 1.5 + 2 * fade;
        ctx!.beginPath();
        ctx!.arc(p.x, p.y, ringR, 0, Math.PI * 2);
        ctx!.stroke();
      }
    }

    /**
     * Begin looking for a figure in the stars around the resting cursor.
     *
     * The positions handed to the matcher are the DRAWN ones — the well has
     * pulled the nearby stars toward the cursor, and matching the pattern as it
     * appears is what keeps the answer anchored to the stars a viewer can see.
     * The search is not run here: it is stepped a couple of milliseconds per
     * frame (see SEARCH_BUDGET_MS) so a large pool never costs a frame.
     */
    function beginSearch(yOff: number) {
      const points: FieldPoint[] = [];
      pendingStars = [];
      for (const s of stars) {
        const sy = ((s.y - yOff) % fieldH + fieldH) % fieldH;
        const y = sy + s.oy;
        if (y < -8 || y > height + 8) continue;
        points.push({ x: s.x + s.ox, y });
        pendingStars.push(s);
      }
      pending = createConstellationSearch(points, { cursorX: px, cursorY: py });
    }

    /** Adopt a finished search's answer, if it found one. */
    function adopt(match: ConstellationMatch | null, now: number) {
      if (!match) return;
      clearWarp();
      figure = {
        match,
        stars: match.starIndices.map((i) => pendingStars[i]),
        shownAt: now,
        endedAt: null,
      };
      figureScrollY = window.scrollY;
      // For the waitlist's one-time hint, which retires itself once a figure is found.
      announceStarfieldFigure(match.name);
    }

    /**
     * Draw the constellation at its true proportions, by moving the stars.
     *
     * The stars a rested cursor happens to sit near only ever approximate a
     * figure — that is what makes the match a match rather than a coincidence —
     * so lines drawn straight through them give a Cassiopeia whose angles are
     * a few degrees out. Each named star is instead eased onto the place the
     * catalogue puts it (`match.targets`, the projected figure fitted to those
     * stars), so what finally stands on the screen has the sky's own
     * proportions rather than the field's.
     *
     * The pull is bounded by the matcher, not here: no star is offered as part
     * of a figure if it would have to move more than `maxShiftPx`. So this
     * nudges stars a few pixels into place; it never drags one across the sky
     * to fill a gap, which would be drawing a constellation rather than finding
     * one.
     */
    function applyWarp(now: number, yOff: number) {
      if (!figure) return;
      const { match } = figure;
      const into = Math.min(1, (now - figure.shownAt) / FIGURE_IN_MS);
      // Multiplied rather than switched, so releasing a figure mid-draw eases
      // back from where it actually got to instead of snapping to fully warped.
      const out = figure.endedAt
        ? 1 - Math.min(1, (now - figure.endedAt) / FIGURE_OUT_MS)
        : 1;
      const t = into * out;
      const eased = t * t * (3 - 2 * t);
      for (let i = 0; i < figure.stars.length; i++) {
        const s = figure.stars[i];
        const target = match.targets[i];
        if (!s || !target) continue;
        const sy = ((s.y - yOff) % fieldH + fieldH) % fieldH;
        // Toward the absolute target rather than by a stored offset: the well
        // keeps moving these stars, and easing toward the place means the
        // figure is exact at full warp however they drifted getting there.
        s.wx = (target.x - (s.x + s.ox)) * eased;
        s.wy = (target.y - (sy + s.oy)) * eased;
      }
    }

    /** Put the stars of the outgoing figure back where the field has them. */
    function clearWarp() {
      if (!figure) return;
      for (const s of figure.stars) {
        s.wx = 0;
        s.wy = 0;
      }
    }

    /** Where a figure star is being drawn this frame. */
    function starAt(s: Star, yOff: number) {
      const sy = ((s.y - yOff) % fieldH + fieldH) % fieldH;
      return { x: s.x + s.ox + s.wx, y: sy + s.oy + s.wy };
    }

    /**
     * The figure itself: lines traced between the stars, a ring around each one,
     * and the name underneath.
     *
     * Painted after the stars so the lines sit over them, and in gold rather
     * than white so a figure never reads as just brighter sky.
     */
    function paintFigure(now: number, yOff: number) {
      if (!figure) return;
      const { match } = figure;

      const fade = figure.endedAt
        ? 1 - Math.min(1, (now - figure.endedAt) / FIGURE_OUT_MS)
        : 1;
      if (fade <= 0) {
        clearWarp();
        figure = null;
        return;
      }

      const pts = figure.stars.map((s) => starAt(s, yOff));

      ctx!.lineCap = "round";
      ctx!.lineJoin = "round";
      for (let i = 0; i < match.edges.length; i++) {
        const [a, b] = match.edges[i];
        const p = pts[a];
        const q = pts[b];
        if (!p || !q) continue;
        // Each line has its own start, so the figure draws itself in order.
        const t = Math.min(
          1,
          Math.max(
            0,
            (now - figure.shownAt - i * FIGURE_EDGE_STAGGER_MS) / FIGURE_IN_MS
          )
        );
        if (t <= 0) continue;
        const eased = 1 - Math.pow(1 - t, 3);
        ctx!.strokeStyle = `rgba(${STAR_GOLD}, ${0.4 * fade})`;
        ctx!.lineWidth = 1;
        ctx!.beginPath();
        ctx!.moveTo(p.x, p.y);
        ctx!.lineTo(p.x + (q.x - p.x) * eased, p.y + (q.y - p.y) * eased);
        ctx!.stroke();
      }

      const settle = Math.min(1, Math.max(0, (now - figure.shownAt) / FIGURE_IN_MS));
      for (const p of pts) {
        ctx!.strokeStyle = `rgba(${STAR_GOLD}, ${0.5 * settle * fade})`;
        ctx!.lineWidth = 1;
        ctx!.beginPath();
        ctx!.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
        ctx!.stroke();
      }

      // The name, set outside the figure on the side facing away from the middle
      // of the screen.
      //
      // Placing it directly under the figure was the obvious choice and the
      // wrong one: this page's copy runs down the centre column, so "GEMINI"
      // landed on the form card in gold caps directly above the card's own gold
      // caps kicker, reading as a second label for the input. Pushing it outward
      // moves it into open sky in the common case, and it is what a star chart
      // does anyway — the name sits off the figure, not inside it.
      const label = match.name.toUpperCase();
      const nameT = Math.min(
        1,
        Math.max(0, (now - figure.shownAt - 320) / FIGURE_IN_MS)
      );
      if (nameT <= 0) return;

      let sumX = 0;
      let sumY = 0;
      for (const p of pts) {
        sumX += p.x;
        sumY += p.y;
      }
      const fx = sumX / pts.length;
      const fy = sumY / pts.length;
      let ax = fx - width / 2;
      let ay = fy - height / 2;
      const away = Math.hypot(ax, ay);
      if (away < 1) {
        // Dead centre: no outward direction to speak of, so fall back to below.
        ax = 0;
        ay = 1;
      } else {
        ax /= away;
        ay /= away;
      }
      const reach = match.radius + 38;
      const cx = Math.min(width - 64, Math.max(64, fx + ax * reach));
      const cy = Math.min(height - 16, Math.max(16, fy + ay * reach));

      ctx!.save();
      ctx!.font =
        "500 11px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
      ctx!.textAlign = "center";
      ctx!.textBaseline = "middle";
      // Not every engine supports letterSpacing; the label reads fine without it.
      try {
        ctx!.letterSpacing = "0.16em";
      } catch {
        /* older Safari */
      }
      ctx!.fillStyle = `rgba(${STAR_GOLD}, ${0.78 * nameT * fade})`;
      ctx!.fillText(label, cx, cy);
      ctx!.restore();
    }

    function draw(now: number) {
      drawnOnce = true;
      const warping = now < warpEnd;
      const warpE = warping ? now - (warpEnd - WARP_MS) : 0;
      if (
        !warping &&
        interactive &&
        !reduced &&
        now - lastPaint < CALM_FRAME_MS &&
        window.scrollY === lastPaintScrollY &&
        shooters.length === 0 &&
        now < nextShot &&
        pulses.length === 0 &&
        !pointerActive &&
        settled &&
        !figure &&
        !pending &&
        !threadsBusy(now)
      ) {
        raf = requestAnimationFrame(draw);
        return;
      }
      lastPaint = now;
      lastPaintScrollY = window.scrollY;

      ctx!.clearRect(0, 0, width, height);
      // A zero-size viewport at mount (hidden tab being restored, prerender) produces a
      // zero-size bg canvas, and drawImage throws InvalidStateError on those — which
      // would take down the whole page tree, not just the backdrop.
      // During the warp the whole sky fades up rather than popping in.
      const warpFade = warping ? skyAlpha(warpE) : 1;
      if (bg && bg.width > 0 && bg.height > 0) {
        if (warping) ctx!.globalAlpha = warpFade;
        ctx!.drawImage(bg, 0, 0, width, height);
        ctx!.globalAlpha = 1;
      }
      const warpP = warping ? warpProgress(warpE) : 1;
      const warpPrevP = warping ? warpProgress(warpE - STREAK_LAG_MS) : 1;

      // Read scroll once per frame rather than binding a scroll listener —
      // the value is only ever consumed here.
      const yOff = reduced ? 0 : (window.scrollY * PARALLAX) % fieldH;

      // Before the stars are drawn, not after: the warp moves the stars
      // themselves, so the glyphs, the rings and the lines all agree.
      applyWarp(now, yOff);

      // Interactive bookkeeping. Cheap enough to run unconditionally; the
      // per-star block below is what `active` gates.
      const dt = lastNow ? Math.min(DT_MAX, (now - lastNow) / 1000) : 0;
      lastNow = now;
      if (pulses.length > 0) pulses = pulses.filter((p) => now - p.start < PULSE_MS);
      const active = well && (pointerActive || pulses.length > 0 || !settled);
      const kAttack = 1 - Math.exp(-WELL_ATTACK * dt);
      const kRelease = 1 - Math.exp(-WELL_RELEASE * dt);
      const kPulse = 1 - Math.exp(-PULSE_RATE * dt);
      let anyMoving = false;

      if (active && pulses.length > 0) paintPulses(now);

      for (const s of stars) {
        // Rest position on screen, after the wrap.
        const sy = ((s.y - yOff) % fieldH + fieldH) % fieldH;

        let x = s.x;
        let y = sy;
        let r = s.r;
        let alpha = reduced
          ? s.a
          : s.a * (0.65 + 0.35 * Math.sin(now * s.twinkle + s.phase));

        if (warping) {
          // The first-visit flight (never on an interactive sky, so `active` is false here).
          // Only WARP_SHARE of the stars fly; the rest fade up as it lands. `phase` is the
          // star's own uniform random, reused as the pick.
          const share = warpShareAlpha(s.phase / (Math.PI * 2), warpP);
          if (share <= 0) continue;
          const dot = paintFlightStar(s, x, y, alpha * warpFade * share, r, warpP, warpPrevP);
          if (!dot) continue;
          x = dot.x;
          y = dot.y;
          alpha = dot.alpha;
        } else if (!active) {
          // The plain sky: exactly the work a non-interactive starfield does.
          if (y < -8 || y > height + 8) continue;
          // A figure fading out after the pointer left still has stars to put
          // back, and that happens with the well already settled.
          x += s.wx;
          y += s.wy;
        } else {
          // A star well outside the viewport must not keep integrating a stale
          // offset it picked up before scrolling away — reset it instead, so it
          // re-enters at rest.
          if (sy < -WELL_RADIUS || sy > height + WELL_RADIUS) {
            s.ox = 0;
            s.oy = 0;
            s.glow = 0;
            s.wx = 0;
            s.wy = 0;
            continue;
          }

          let tx = 0;
          let ty = 0;
          let tg = 0;
          let rate = kRelease;

          if (pointerActive) {
            const dx = px - s.x;
            const dy = py - sy;
            const d2 = dx * dx + dy * dy;
            if (d2 < WELL_RADIUS_SQ) {
              const t = 1 - Math.sqrt(d2) / WELL_RADIUS;
              const f = t * t * (3 - 2 * t);
              tx = dx * WELL_PULL * f;
              ty = dy * WELL_PULL * f;
              tg = f;
              rate = kAttack;
            }
          }

          for (const p of pulses) {
            const t = (now - p.start) / PULSE_MS;
            const ringR = PULSE_RADIUS * (1 - Math.pow(1 - t, 3));
            const dx = s.x - p.x;
            const dy = sy - p.y;
            const reach = ringR + PULSE_BAND;
            if (dx > reach || dx < -reach || dy > reach || dy < -reach) continue;
            const d = Math.sqrt(dx * dx + dy * dy);
            if (d < 1) continue;
            const band = 1 - Math.abs(d - ringR) / PULSE_BAND;
            if (band <= 0) continue;
            const fade = 1 - t;
            const push = band * PULSE_PUSH * fade;
            tx += (dx / d) * push;
            ty += (dy / d) * push;
            if (band * fade > tg) tg = band * fade;
            if (kPulse > rate) rate = kPulse;
          }

          s.ox += (tx - s.ox) * rate;
          s.oy += (ty - s.oy) * rate;
          s.glow += (tg - s.glow) * rate;

          if (
            s.ox < SETTLE_EPS &&
            s.ox > -SETTLE_EPS &&
            s.oy < SETTLE_EPS &&
            s.oy > -SETTLE_EPS &&
            s.glow < SETTLE_EPS
          ) {
            s.ox = 0;
            s.oy = 0;
            s.glow = 0;
          } else {
            anyMoving = true;
          }

          x = s.x + s.ox + s.wx;
          y = sy + s.oy + s.wy;
          // Cull on the DRAWN position, not the rest one.
          if (y < -8 || y > height + 8) continue;

          if (s.glow > 0) {
            alpha = Math.min(1, alpha * (1 + WELL_GLOW * s.glow));
            r = s.r + WELL_RADIUS_BOOST * s.glow;
            if (s.glow > HALO_MIN) {
              // One soft arc rather than a shadow: shadowBlur is the expensive
              // call in this loop and is reserved for the few bloom stars.
              ctx!.beginPath();
              ctx!.fillStyle = s.gold ? GOLD_FILL : WHITE_FILL;
              ctx!.globalAlpha = 0.16 * s.glow;
              ctx!.arc(x, y, r * 2.6 + 1.5, 0, Math.PI * 2);
              ctx!.fill();
            }
          }
        }

        if (s.bloom) {
          ctx!.shadowBlur = 6;
          ctx!.shadowColor = BLOOM_SHADOW;
        }
        ctx!.beginPath();
        ctx!.fillStyle = s.gold ? GOLD_FILL : WHITE_FILL;
        ctx!.globalAlpha = alpha;
        ctx!.arc(x, y, r, 0, Math.PI * 2);
        ctx!.fill();
        if (s.bloom) ctx!.shadowBlur = 0;
      }
      if (warping) {
        for (const s of edgeStars) {
          const dot = paintFlightStar(s, s.x, s.y, s.a * warpFade, s.r, warpP, warpPrevP);
          if (!dot) continue;
          ctx!.beginPath();
          ctx!.fillStyle = s.gold ? GOLD_FILL : WHITE_FILL;
          ctx!.globalAlpha = dot.alpha;
          ctx!.arc(dot.x, dot.y, s.r, 0, Math.PI * 2);
          ctx!.fill();
        }
      } else if (edgeStars.length > 0) {
        // Landed: every edge star is off-screen at rest, so they are simply let go.
        edgeStars = [];
      }
      ctx!.globalAlpha = 1;

      if (active) settled = !anyMoving;

      // A figure belongs to the spot it was found at: a scroll slides the whole
      // sky under a stationary cursor, so the pattern it named is no longer the
      // pattern there. Release it rather than let the lines drift.
      if (figure && !figure.endedAt && window.scrollY !== figureScrollY) {
        figure.endedAt = now;
      }
      if (hoverOk && pointerActive) {
        if (!searched && restingSince && now - restingSince >= IDLE_MS) {
          if (!pending) beginSearch(yOff);
          if (pending!.step(SEARCH_BUDGET_MS)) {
            adopt(pending!.result(), now);
            pending = null;
            searched = true;
          }
        }
      }
      if (figure) paintFigure(now, yOff);
      if (threads.length > 0) paintThreads(now, yOff);

      if (!reduced) {
        if (now >= nextShot && shooters.length < 2) {
          spawnShooter(now);
        }

        shooters = shooters.filter((shot) => {
          shot.life += 1;
          const t = shot.life / shot.maxLife;
          const dist = shot.speed * shot.life;
          const x = shot.x + Math.cos(shot.angle) * dist;
          const y = shot.y + Math.sin(shot.angle) * dist;
          const opacity = t < 0.15 ? t / 0.15 : 1 - (t - 0.15) / 0.85;

          // Both bounds on both axes: the ambient streaks only ever travel
          // down-right, but the pulse's fan leaves upward.
          if (
            opacity <= 0 ||
            x > width + 40 ||
            y > height + 40 ||
            x < -40 ||
            y < -40
          ) {
            return false;
          }

          const tailX = x - Math.cos(shot.angle) * shot.len;
          const tailY = y - Math.sin(shot.angle) * shot.len;
          const streak = ctx!.createLinearGradient(tailX, tailY, x, y);
          streak.addColorStop(0, `rgba(${STAR_WHITE}, 0)`);
          streak.addColorStop(0.7, `rgba(196, 220, 230, ${opacity * 0.45})`);
          streak.addColorStop(1, `rgba(255, 255, 255, ${opacity * 0.95})`);

          ctx!.strokeStyle = streak;
          ctx!.lineWidth = 1.5;
          ctx!.lineCap = "round";
          ctx!.beginPath();
          ctx!.moveTo(tailX, tailY);
          ctx!.lineTo(x, y);
          ctx!.stroke();

          ctx!.beginPath();
          ctx!.fillStyle = `rgba(255, 255, 255, ${opacity})`;
          ctx!.arc(x, y, 1.4, 0, Math.PI * 2);
          ctx!.fill();

          return true;
        });
      }

      if (!reduced) {
        raf = requestAnimationFrame(draw);
      }
    }

    // Don't burn battery repainting a starfield in a background tab.
    function onVisibility() {
      cancelAnimationFrame(raf);
      endRest(performance.now());
      if (!document.hidden && !reduced) {
        raf = requestAnimationFrame(draw);
      }
    }

    // Pointer tracking. On `window`, because the canvas itself is
    // pointer-events:none so the page beneath stays clickable. `clientX/Y` are
    // CSS px, which is the space the DPR transform leaves the context in.
    function onPointerMove(e: PointerEvent) {
      if (e.pointerType === "touch") return;
      const moved = Math.hypot(e.clientX - px, e.clientY - py);
      px = e.clientX;
      py = e.clientY;
      pointerActive = true;
      settled = false;
      // A hand resting on a trackpad still sends events, so only real movement
      // restarts the clock — otherwise the figure could never be reached.
      if (moved < JITTER_PX) return;
      const now = performance.now();
      restingSince = now;
      searched = false;
      // The rest is over, so a half-finished search is about a pattern that is
      // no longer being looked at. Dropped rather than resumed.
      pending = null;
      // Released by leaving the figure, not by moving at all: tracing the lines
      // with the cursor is the natural thing to do once one appears, and that
      // must not be what dismisses it.
      if (figure && !figure.endedAt) {
        const away = Math.hypot(e.clientX - figure.match.cx, e.clientY - figure.match.cy);
        if (away > figure.match.radius + RELEASE_PX) figure.endedAt = now;
      }
    }
    // `pointerleave` on window is unreliable; a `pointerout` with no
    // relatedTarget is the pointer leaving the document for browser chrome or
    // another window. `blur` covers cmd-tab with the cursor still parked here.
    function endRest(now: number) {
      pointerActive = false;
      restingSince = 0;
      searched = false;
      pending = null;
      if (figure && !figure.endedAt) figure.endedAt = now;
    }
    function onPointerOut(e: PointerEvent) {
      if (e.relatedTarget === null) endRest(performance.now());
    }
    function onBlur() {
      endRest(performance.now());
    }

    // Listeners attach before the first draw so that if the viewport is zero-sized at
    // mount, the resize event that gives it real dimensions can still repair the field.
    // At most one rebuild per frame, however many resize events a drag delivers.
    let resizeFrame = 0;
    function onResize() {
      if (resizeFrame) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        resize();
      });
    }

    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibility);
    if (well) {
      window.addEventListener(STARFIELD_PULSE_EVENT, onPulse);
      window.addEventListener(STARFIELD_THREAD_EVENT, onThread);
      window.addEventListener(STARFIELD_LIGHT_EVENT, onLight);
    }
    if (hoverOk) {
      window.addEventListener("pointermove", onPointerMove, { passive: true });
      document.addEventListener("pointerout", onPointerOut);
      window.addEventListener("blur", onBlur);
    }

    resize();
    // No shooting star until the warp has landed (warpEnd is -Infinity on every other sky).
    nextShot = Math.max(performance.now(), warpEnd) + 800;
    draw(performance.now());
    return () => {
      starHandoff.leave({ stars, width, height }, performance.now());
      window.removeEventListener("resize", onResize);
      cancelAnimationFrame(resizeFrame);
      document.removeEventListener("visibilitychange", onVisibility);
      if (well) {
        window.removeEventListener(STARFIELD_PULSE_EVENT, onPulse);
        window.removeEventListener(STARFIELD_THREAD_EVENT, onThread);
        window.removeEventListener(STARFIELD_LIGHT_EVENT, onLight);
      }
      if (hoverOk) {
        window.removeEventListener("pointermove", onPointerMove);
        document.removeEventListener("pointerout", onPointerOut);
        window.removeEventListener("blur", onBlur);
      }
      cancelAnimationFrame(raf);
      if (bg) {
        bg.width = 0;
        bg.height = 0;
      }
    };
  }, [reduced, interactive, intro]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className="pointer-events-none fixed inset-0 h-full w-full"
    />
  );
}
