"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { hasSeenAnyPass, PASS_SEEN_KEY } from "@/lib/pass-seen";

/**
 * Marks <html> before first paint when this device has already joined, so the pill can be
 * hidden by CSS instead of mounted by an effect.
 * Kept tiny and dependency-free: it runs during HTML parsing, ahead of every script.
 */
const MARK_IF_JOINED = `try{if(localStorage.getItem(${JSON.stringify(PASS_SEEN_KEY)}))document.documentElement.setAttribute("data-pass-seen","")}catch(e){}`;

/**
 * Bottom-left nudge to the /interest waitlist; hidden on a device that already joined,
 * and while the closing section is on screen, where it sat on top of the closing buttons.
 *
 * Rendered in the server HTML. It used to render nothing until an effect had read
 * localStorage after hydration, and as the last large element to appear it WAS the
 * landing page's LCP: 6.4 s on Lighthouse's mobile profile, almost all of it render delay.
 */
export function EarlyAccessPill() {
  const [atCta, setAtCta] = useState(false);

  // A client-side navigation to "/" does not execute the inline script; mark here instead.
  useEffect(() => {
    if (hasSeenAnyPass()) document.documentElement.setAttribute("data-pass-seen", "");
  }, []);

  useEffect(() => {
    const closing = document.getElementById("cta")?.closest("section");
    if (!closing) return;
    const io = new IntersectionObserver((reports) => setAtCta(reports.at(-1)!.isIntersecting));
    io.observe(closing);
    return () => io.disconnect();
  }, []);

  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: MARK_IF_JOINED }} />
      <Link
        href="/interest"
        data-at-cta={atCta ? "" : undefined}
        aria-hidden={atCta || undefined}
        tabIndex={atCta ? -1 : undefined}
        className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-[max(1rem,env(safe-area-inset-left))] z-40 rounded-full border border-landing-accent bg-[#05070f] px-4 py-2 text-sm font-medium text-[#e8f3f1] transition-[color,background-color,opacity] duration-200 hover:bg-landing-accent hover:text-[#05070f] focus-visible:bg-landing-accent focus-visible:text-[#05070f] data-[at-cta]:pointer-events-none data-[at-cta]:opacity-0 [[data-pass-seen]_&]:hidden"
      >
        Join the waitlist <span aria-hidden="true">→</span>
      </Link>
    </>
  );
}
