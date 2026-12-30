"use client";
import { useEffect, useId, useRef, useState } from "react";
import { useVoiceCall } from "@/lib/voice/call-store";
import { prefersReducedMotion, subscribeReducedMotion } from "@/lib/motion-preference";
import {
  FOLLOW_OFFSET,
  REST_ANGLE,
  flightFrame,
  flightSeconds,
  lean,
  pressScale,
  springStep,
  turnToward,
  type Point,
} from "@/lib/cosmo/buddy-motion";
import type { PointPhase } from "@/lib/cosmo/pointer-store";
import "./cosmo.css";

const ARROW = "M9 1.6 16.2 15.4c.4.8-.4 1.6-1.2 1.2L9 13.9l-6 2.7c-.8.4-1.6-.4-1.2-1.2Z";

/** follow: trailing the mouse. out: flying to a control. hold: on it. back: flying home. */
type Flight = "follow" | "out" | "hold" | "back";

/**
 * Cosmo's buddy: a small cursor of its own that lives on screen for the whole call. It pops out
 * of the orb, trails the mouse, flies an arc to whatever Cosmo points at (tip first), names it
 * in a little typed bubble, and flies back. Desktop only (`md:`), never interactive, and one
 * animation frame loop writes its position straight to the element: no render per mouse move.
 *
 * With reduced motion it does not trail the mouse: it waits beside the orb and jumps to the
 * control, so there is still something showing where to look.
 */
export function CosmoBuddy({
  target,
  flightKey,
  label,
  phase,
  reduced,
  onArrive,
}: {
  /** Where the tip should be; null sends it home to the mouse. */
  target: Point | null;
  /** Changes for every new thing to fly to, so a second control restarts the flight. */
  flightKey: string;
  /** The control's name, typed into the bubble once it has landed. */
  label: string | null;
  phase: PointPhase;
  /** For the bubble's text only; the loop reads the preference itself, before it first moves. */
  reduced: boolean;
  onArrive: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const { mode } = useVoiceCall();
  // Gradient ids of its own: two buddies on one page (the bench) must not share or clash.
  const ids = `cosmo-buddy${useId().replace(/:/g, "")}`;
  const [landed, setLanded] = useState<string | null>(null);
  // What the loop reads each frame, kept current without restarting it.
  const liveRef = useRef({ target, flightKey, phase, onArrive });
  useEffect(() => {
    liveRef.current = { target, flightKey, phase, onArrive };
  });

  useEffect(() => {
    const el = rootRef.current;
    const body = bodyRef.current;
    if (!el || !body) return;
    let still = prefersReducedMotion();
    const offMotion = subscribeReducedMotion(() => {
      still = prefersReducedMotion();
    });

    let mouse: Point | null = null;
    const orb = (): Point => {
      const slot = document.querySelector("[data-cosmo-orb-slot]")?.getBoundingClientRect();
      return slot ? { x: slot.left + slot.width / 2, y: slot.top + slot.height / 2 } : { x: window.innerWidth - 48, y: window.innerHeight - 48 };
    };
    /** Home is beside the mouse; before the mouse has moved (or with reduced motion), beside the orb. */
    const home = (): Point => {
      if (mouse && !still) return { x: mouse.x + FOLLOW_OFFSET.x, y: mouse.y + FOLLOW_OFFSET.y };
      const o = orb();
      return { x: o.x - 30, y: o.y - 26 };
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      mouse = { x: event.clientX, y: event.clientY };
      el.removeAttribute("data-away");
    };
    const onLeave = () => el.setAttribute("data-away", "");
    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("mouseleave", onLeave);

    let pos = orb();
    let vx = 0;
    let vy = 0;
    let angle = REST_ANGLE;
    let scale = 1;
    // It comes out of the orb: the first flight is the trip home.
    let flight: Flight = "back";
    let from = pos;
    let started = performance.now();
    let seconds = flightSeconds(Math.hypot(home().x - pos.x, home().y - pos.y));
    let flown: string | null = null;
    let arrived: string | null = null;
    let wasPressing = false;
    let pressedAt = -Infinity;
    let last = started;
    let frame = 0;

    const depart = (next: "out" | "back", to: Point, now: number) => {
      flight = next;
      from = { ...pos };
      started = now;
      seconds = flightSeconds(Math.hypot(to.x - pos.x, to.y - pos.y));
    };
    const arrive = (key: string) => {
      if (arrived === key) return;
      arrived = key;
      setLanded(key);
      liveRef.current.onArrive();
    };

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const dt = (now - last) / 1000;
      last = now;
      const live = liveRef.current;
      const goal = live.target;
      const pressing = live.phase === "press";
      if (pressing && !wasPressing) pressedAt = now;
      wasPressing = pressing;

      if (still) {
        pos = goal ? { ...goal } : home();
        angle = REST_ANGLE;
        scale = 1;
        flight = goal ? "hold" : "follow";
        if (goal) arrive(live.flightKey);
      } else {
        if (goal && flown !== live.flightKey) {
          flown = live.flightKey;
          depart("out", goal, now);
        } else if (!goal && (flight === "out" || flight === "hold")) {
          flown = null;
          depart("back", home(), now);
        }
        if (flight === "out" || flight === "back") {
          const to = flight === "out" && goal ? goal : home();
          const p = (now - started) / (seconds * 1000);
          const f = flightFrame(from, to, p);
          pos = { x: f.x, y: f.y };
          angle = f.angle;
          scale = f.scale;
          if (p >= 1) {
            vx = 0;
            vy = 0;
            if (flight === "out") {
              flight = "hold";
              arrive(live.flightKey);
            } else flight = "follow";
          }
        } else if (flight === "hold" && goal) {
          // On the control, wherever a scroll or a layout shift takes it.
          pos = { ...goal };
          angle = turnToward(angle, live.phase === "type" ? 0 : REST_ANGLE, dt);
          scale = pressScale(now - pressedAt);
        } else {
          const h = home();
          [pos.x, vx] = springStep(pos.x, vx, h.x, dt);
          [pos.y, vy] = springStep(pos.y, vy, h.y, dt);
          angle = turnToward(angle, REST_ANGLE + lean(vx), dt);
          scale = 1;
        }
      }

      el.style.transform = `translate3d(${pos.x.toFixed(1)}px, ${pos.y.toFixed(1)}px, 0)`;
      body.style.transform = `rotate(${angle.toFixed(1)}deg) scale(${scale.toFixed(3)})`;
      body.style.setProperty("--buddy-glow", `${(8 + Math.max(0, scale - 1) * 20).toFixed(1)}px`);
      const state = flight === "out" || flight === "back" ? "fly" : flight;
      if (el.dataset.state !== state) el.dataset.state = state;
    };
    frame = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(frame);
      offMotion();
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("mouseleave", onLeave);
    };
  }, []);

  const named = target && label && phase !== "type" && landed === flightKey ? label : null;
  // Near the right edge the bubble opens to the left, so the name is never cut off.
  const flip = Boolean(named && target && target.x > window.innerWidth - 240);
  return (
    <div
      ref={rootRef}
      aria-hidden
      data-cosmo-buddy
      data-mode={mode}
      data-phase={target ? phase : undefined}
      className="cosmo-buddy pointer-events-none fixed top-0 left-0 z-[56] hidden md:block"
    >
      <div ref={bodyRef} className="cosmo-buddy-body">
        {/* The orb in miniature (Jason, Nov 28): its indigo body and violet core, a pink light
            near the tip and a cyan one at the tail, in the orb's own colours (.cosmo-idle,
            voice-orbit.tsx). No outline: the violet glow in cosmo.css keeps it visible on a
            dark page. */}
        <svg viewBox="0 0 18 18" width={18} height={18} className="cosmo-buddy-shape cosmo-buddy-tri">
          <defs>
            <radialGradient id={`${ids}-body`} cx="0.5" cy="0.6" r="0.65">
              <stop offset="0" stopColor="#a78bfa" />
              <stop offset="0.7" stopColor="#2a1764" />
              <stop offset="1" stopColor="#160c3a" />
            </radialGradient>
            <radialGradient id={`${ids}-pink`} cx="0.42" cy="0.28" r="0.42">
              <stop offset="0" stopColor="#f472b6" stopOpacity={0.95} />
              <stop offset="1" stopColor="#f472b6" stopOpacity={0} />
            </radialGradient>
            <radialGradient id={`${ids}-cyan`} cx="0.72" cy="0.85" r="0.48">
              <stop offset="0" stopColor="#22d3ee" stopOpacity={0.95} />
              <stop offset="1" stopColor="#22d3ee" stopOpacity={0} />
            </radialGradient>
          </defs>
          {/* A rounded arrowhead, tip at (9, 1.6): the point everything else is measured from. */}
          {(["body", "pink", "cyan"] as const).map((layer) => (
            <path key={layer} d={ARROW} fill={`url(#${ids}-${layer})`} />
          ))}
        </svg>
        {/* Typing: an I-beam centred on the same point, white halo first so it reads on any field. */}
        <svg viewBox="0 0 18 18" width={18} height={18} className="cosmo-buddy-shape cosmo-buddy-ibeam">
          <path d="M6 2h6M6 16h6M9 2v14" stroke="white" strokeWidth={4.2} strokeLinecap="round" fill="none" />
          <path d="M6 2h6M6 16h6M9 2v14" stroke="#7c3aed" strokeWidth={1.9} strokeLinecap="round" fill="none" />
        </svg>
        <span className="cosmo-buddy-shape cosmo-buddy-spin" />
        {target && phase === "press" && <span className="cosmo-buddy-ripple" />}
      </div>
      {named && <BuddyBubble key={flightKey} text={named} reduced={reduced} flip={flip} />}
    </div>
  );
}

/** The control's name, typed out a character at a time once the buddy has landed on it. */
function BuddyBubble({ text, reduced, flip }: { text: string; reduced: boolean; flip: boolean }) {
  const [count, setCount] = useState(reduced ? text.length : 0);
  useEffect(() => {
    if (count >= text.length) return;
    const timer = window.setTimeout(() => setCount((n) => n + 1), 30 + Math.random() * 30);
    return () => window.clearTimeout(timer);
  }, [count, text.length]);
  if (!count) return null;
  return (
    <span className="cosmo-buddy-bubble" data-flip={flip || undefined}>
      {text.slice(0, count)}
    </span>
  );
}
