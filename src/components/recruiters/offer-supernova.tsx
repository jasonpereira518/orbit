"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

/**
 * The one moment on the recruiter board that earns a takeover: a company reaching Offer.
 * The board dims to deep space, a gold burst leaves the card, and the offer gets its own
 * headline for about three seconds. Pure CSS keyframes (`.supernova` in theme.css); a click
 * or Escape ends it early. It sits under the toaster, so the move's Undo stays in reach.
 *
 * Reduced motion: the global clamp ends every keyframe at once, so the overlay is gone on its
 * first frame and only the toast remains.
 */

const EVENT = "orbit:offer-supernova";

type Shot = { name: string; x: number; y: number };

/** Fired by `useMoveCompany` once a move to Offer has saved. */
export function playOfferSupernova(shot: Shot) {
  window.dispatchEvent(new CustomEvent<Shot>(EVENT, { detail: shot }));
}

/** Fixed sparks: angle in degrees, distance in px. Hand-spread so no two line up. */
const SPARKS = Array.from({ length: 22 }, (_, i) => ({ a: i * 16.4 + (i % 3) * 7, r: 140 + ((i * 47) % 190) }));

export function OfferSupernovaHost() {
  const [shot, setShot] = useState<(Shot & { id: number }) | null>(null);

  useEffect(() => {
    const onShot = (e: Event) => setShot({ ...(e as CustomEvent<Shot>).detail, id: Date.now() });
    window.addEventListener(EVENT, onShot);
    return () => window.removeEventListener(EVENT, onShot);
  }, []);

  useEffect(() => {
    if (!shot) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShot(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shot]);

  if (!shot) return null;
  return createPortal(
    <div
      key={shot.id}
      className="supernova"
      style={{ "--ox": `${shot.x}px`, "--oy": `${shot.y}px` } as CSSProperties}
      onClick={() => setShot(null)}
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget) setShot(null);
      }}
      aria-hidden
    >
      {/* Full-size rings scaled up from small (see `.supernova-ring`), so the stroke stays thin. */}
      {["", " supernova-ring--late"].map((late) => (
        <svg key={late} viewBox="0 0 100 100" className={`supernova-ring${late}`}>
          <circle cx="50" cy="50" r="49" />
        </svg>
      ))}
      {SPARKS.map((s, i) => (
        <span key={i} className="supernova-spark" style={{ "--a": `${s.a}deg`, "--r": `${s.r}px` } as CSSProperties} />
      ))}
      <div className="supernova-words">
        <p className="text-sm font-medium tracking-wide text-gold">Offer</p>
        <p className="mt-1 font-heading text-4xl text-white sm:text-5xl">{shot.name}</p>
        <p className="mt-2 text-sm text-white/65">Congratulations. It’s on your board.</p>
      </div>
    </div>,
    document.body,
  );
}
