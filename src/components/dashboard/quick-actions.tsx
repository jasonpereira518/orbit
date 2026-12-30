"use client";

import Link from "next/link";
import { AudioLines, Mail, MessageSquare, Sparkles, type LucideIcon } from "lucide-react";
import { useHiddenSurfaces } from "@/components/layout/hidden-surfaces";
import { openCompose } from "@/lib/compose-events";
import { CARD_HOVER, PRESS } from "@/lib/interaction";
import { COMPOSE_SURFACE_KEY } from "@/lib/surfaces";
import { cn } from "@/lib/utils";

const ACTIONS: { label: string; icon: LucideIcon; needs: string; href?: string }[] = [
  { label: "Add someone I met", icon: Sparkles, needs: "page.capture", href: "/capture" },
  // The empty `q` is what puts the cursor in the box: chat clears it and focuses.
  { label: "Ask my network", icon: MessageSquare, needs: "page.chat", href: "/chat?q=" },
  { label: "Write to someone", icon: Mail, needs: COMPOSE_SURFACE_KEY },
  { label: "Record a meeting", icon: AudioLines, needs: "page.meetings", href: "/meetings" },
];

/** The four things people open Orbit to do. One is left out when its page is hidden for the account. */
export function QuickActions() {
  const hidden = useHiddenSurfaces();
  const shown = ACTIONS.filter((a) => !hidden.has(a.needs));
  if (!shown.length) return null;
  const look = cn(
    "panel flex h-13 min-w-0 items-center gap-1.5 px-2.5 text-left text-sm font-medium text-ink outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-14 sm:gap-3 sm:px-4 sm:text-[0.9375rem]",
    CARD_HOVER,
    PRESS
  );
  return (
    <nav aria-label="Start something" className="grid grid-cols-2 gap-2.5 sm:gap-4 xl:auto-cols-fr xl:grid-flow-col xl:grid-cols-none">
      {shown.map(({ label, icon: Icon, href }) => {
        const inside = (
          <>
            <Icon aria-hidden className="size-4.5 shrink-0 text-primary sm:size-[1.1875rem]" />
            <span className="min-w-0 leading-tight text-balance">{label}</span>
          </>
        );
        return href ? (
          <Link key={label} href={href} className={look}>
            {inside}
          </Link>
        ) : (
          <button key={label} type="button" className={look} onClick={() => openCompose({ contactId: null })}>
            {inside}
          </button>
        );
      })}
    </nav>
  );
}
