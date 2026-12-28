"use client";

import { tourAnchor } from "@/lib/tour/tour-anchors";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, ViewTransition } from "react";
import { motion } from "motion/react";
import { IntentLink } from "@/components/ui/intent-link";
import { DUR, EASE_HOUSE, SPRING_PILL } from "@/lib/motion";
import { cn } from "@/lib/utils";
import {
  clearPeopleNavInBrowser,
  directionForPeopleNav,
  isPeopleNavInBrowser,
  markPeopleNavInBrowser,
} from "@/lib/people-nav";

const OPTIONS = [
  { key: "contacts" as const, href: "/contacts", label: "People" },
  { key: "recruiters" as const, href: "/recruiters", label: "Recruiters" },
];

function PeopleViewToggle({
  visual,
  onNavigate,
}: {
  visual: "contacts" | "recruiters";
  onNavigate: (key: "contacts" | "recruiters", href: string) => void;
}) {
  return (
    <div
      className="relative flex shrink-0 rounded-lg bg-muted p-[3px] text-[0.9375rem]"
      role="tablist"
      aria-label="People view"
    >
      {OPTIONS.map((opt) => {
        const selected = visual === opt.key;
        return (
          <IntentLink
            key={opt.key}
            {...(opt.key === "recruiters" ? tourAnchor("contacts.recruiters") : {})}
            href={opt.href}
            role="tab"
            aria-selected={selected}
            onClick={(e) => {
              e.preventDefault();
              if (opt.key === visual) return;
              onNavigate(opt.key, opt.href);
            }}
            className={cn(
              "relative z-10 flex h-9.5 items-center rounded-md px-3.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 sm:h-7",
              selected ? "font-medium text-ink" : "text-muted-foreground hover:text-foreground"
            )}
          >
            {selected && (
              <motion.span
                layoutId="people-view-pill"
                className="absolute inset-0 -z-10 rounded-md bg-card shadow-sm"
                transition={SPRING_PILL}
              />
            )}
            <span className="relative">{opt.label}</span>
          </IntentLink>
        );
      })}
    </div>
  );
}

export function PeopleListShell({
  active,
  title,
  count,
  subtitle,
  actions,
  pending = false,
  children,
}: {
  active: "contacts" | "recruiters";
  title: string;
  /** How many the list holds, beside the title. */
  count?: React.ReactNode;
  subtitle?: React.ReactNode;
  /** At most an icon button and the page's main button: they share the title's line. */
  actions?: React.ReactNode;
  /**
   * Set by the route's loading fallback. It draws this same header while the other view's
   * data loads, so it must leave the in-flight marker for the real page to read.
   */
  pending?: boolean;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [visual, setVisual] = useState(active);
  // Switching views swaps this shell for an identical one (fallback, then page). Fading the
  // title in each time reads as a blink, so a switch in flight draws it already in place.
  const [settled] = useState(() => isPeopleNavInBrowser());

  useEffect(() => {
    router.prefetch("/contacts");
    router.prefetch("/recruiters");
  }, [router]);

  useEffect(() => {
    setVisual(active);
    if (!pending) clearPeopleNavInBrowser();
  }, [active, pending]);

  function navigateTo(key: "contacts" | "recruiters", href: string) {
    if (key === active) return;
    const dir = directionForPeopleNav(active, key);
    // Cookie lets the route's loading.tsx skip its skeleton mid-toggle.
    markPeopleNavInBrowser();
    setVisual(key);
    // Navigate immediately — the View Transition snapshots the outgoing
    // list, so no artificial exit delay is needed.
    startTransition(() => {
      router.push(href, {
        transitionTypes: [dir > 0 ? "people-fwd" : "people-back"],
      });
    });
  }

  return (
    <div className="space-y-5">
      {/* Laid out by the room the column has, not the screen's: the sidebar takes a share. */}
      <div className="@container/people space-y-2">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-3.5">
          <motion.div
            key={title}
            initial={settled ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: DUR.base, ease: EASE_HOUSE }}
            className="flex min-w-0 flex-1 basis-36 flex-wrap items-baseline gap-x-3.5"
          >
            <h1 className="font-heading text-3xl/10 tracking-[-0.013em] text-ink @2xl/people:text-4xl/11">{title}</h1>
            {count && <p className="text-muted-foreground tabular-nums">{count}</p>}
          </motion.div>
          {/*
            One shared element across the page swap. Each view is its own route, so the toggle
            is unmounted with one page and mounted with the next; naming it lets the browser
            treat the two as the same thing and hold it still, instead of the old copy
            leaving and the new one arriving.
          */}
          <ViewTransition name="people-view-toggle" enter="none" exit="none" update="none" share="auto">
            <div className="order-last flex w-full @2xl/people:order-none @2xl/people:w-auto">
              <PeopleViewToggle visual={visual} onNavigate={navigateTo} />
            </div>
          </ViewTransition>
          {/* One width on both pages, and while either loads, so the toggle to its left never
              moves under the pointer that just pressed it. */}
          {actions || pending ? (
            <div className="flex min-h-10 items-center justify-end gap-2.5 @2xl/people:min-w-49">{actions}</div>
          ) : null}
        </div>
        {subtitle && (
          <motion.p
            key={String(subtitle)}
            initial={settled ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: DUR.base, delay: 0.04, ease: EASE_HOUSE }}
            className="text-muted-foreground"
          >
            {subtitle}
          </motion.p>
        )}
      </div>

      <ViewTransition
        enter={{
          "people-fwd": "people-fwd",
          "people-back": "people-back",
          default: "none",
        }}
        exit={{
          "people-fwd": "people-fwd",
          "people-back": "people-back",
          default: "none",
        }}
        default="none"
      >
        <div className="w-full">{children}</div>
      </ViewTransition>
    </div>
  );
}
