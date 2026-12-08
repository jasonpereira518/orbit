"use client";

import { AnimatePresence, motion } from "motion/react";
import { cn } from "@/lib/utils";
import { EASE_HOUSE } from "@/lib/motion";
import { rankToday, type TodayCandidate } from "@/lib/dashboard-today";
import { DEMO_PEOPLE, personById, type DemoPerson } from "../demo-cast";
import { useDemo } from "../demo-context";
import { activeSuggestions, followUpOf, stats, type ContactsFilter } from "../demo-state";
import { Avatar, BTN, BTN_GHOST, CARD, DISPLAY } from "../demo-ui";
import { SkyChart } from "../sky-chart";

/**
 * The real dashboard (`dashboard-header.tsx`, `dashboard-sections.tsx`, `today-list.tsx`,
 * `dashboard-side-cards.tsx`), on the cast. The headings and labels are the app's words —
 * `scripts/smoke-waitlist-demo-fidelity.ts` fails if they drift — and the Today list is
 * ranked by the app's own `rankToday`, so the two cannot disagree about who comes first.
 */
const CARD_TITLE = cn(DISPLAY, "text-base");
const DAY = 86_400_000;
// A fixed "now" in UTC: the cast's follow-ups are day offsets from it.
const NOW = new Date("2026-01-15T15:00:00Z");

const GOALS = ["Raise a seed round by spring", "Hire a founding designer"];

type Row = TodayCandidate & { person: DemoPerson; title: string; sub: string; badge: string | null };

export function DashboardScreen() {
  const { state, dispatch, reduced } = useDemo();
  const s = stats(state);
  const go = (filter: ContactsFilter) => () => dispatch({ type: "go", screen: "contacts", filter });
  const open = (id: string) => () => dispatch({ type: "openProfile", id });

  const rows: Row[] = [
    ...DEMO_PEOPLE.flatMap((p): Row[] => {
      const days = followUpOf(state, p);
      if (days === null) return [];
      return [
        {
          kind: "follow-up",
          key: `fu:${p.id}`,
          contactId: p.id,
          at: new Date(NOW.getTime() + days * DAY),
          person: p,
          title: p.name,
          sub: ["Follow-up", p.followUpLabel ?? [p.title, p.company].filter(Boolean).join(" · ")].join(" · "),
          badge: days < 0 ? `${-days}d late` : null,
        },
      ];
    }),
    ...activeSuggestions(state).map(
      (sg): Row => ({
        kind: "suggestion",
        key: `sug:${sg.personId}`,
        contactId: sg.personId,
        at: null,
        person: personById(sg.personId)!,
        title: personById(sg.personId)!.name,
        sub: sg.why,
        badge: null,
      })
    ),
  ];
  const { items, moreThisWeek } = rankToday(rows, NOW, "UTC");
  const helpers = DEMO_PEOPLE.filter((p) => p.cluster).slice(0, 3);

  return (
    <div className="space-y-6">
      <header>
        <p className="text-sm font-medium text-ink">Your network</p>
        <h2 className={cn(DISPLAY, "mt-1 text-4xl")}>Stay in orbit</h2>
        <p className="mt-2 max-w-xl text-muted-foreground">
          Follow-ups, dormant connections, and people worth reaching out to — in one place. Press{" "}
          <kbd className="rounded-md border border-border bg-muted/50 px-1.5 text-2xs">⌘K</kbd> to jump anywhere, or{" "}
          <kbd className="rounded-md border border-border bg-muted/50 px-1.5 text-2xs">⌘J</kbd> to ask your network.
        </p>
      </header>

      <div className="grid grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] items-start gap-4">
        <section className={cn(CARD, "p-5")} aria-labelledby="demo-today">
          <div className="flex items-center justify-between">
            <h3 id="demo-today" className={CARD_TITLE}>
              Today{items.length > 0 && <span className="ml-1.5 font-normal text-muted-foreground">· {items.length}</span>}
            </h3>
            <button type="button" className={BTN_GHOST} onClick={go("reminders")}>
              All reminders
            </button>
          </div>
          <ul className="mt-2 divide-y divide-border/60">
            <AnimatePresence initial={false}>
              {items.map((row) => (
                <motion.li
                  key={row.key}
                  layout={!reduced}
                  initial={false}
                  exit={reduced ? undefined : { opacity: 0, height: 0 }}
                  transition={{ duration: 0.28, ease: EASE_HOUSE }}
                  data-demo-target={row.kind === "suggestion" ? `suggestion-${row.person.id}` : undefined}
                  className="flex items-center gap-3 overflow-hidden py-2.5 text-sm"
                >
                  <Avatar person={row.person} size={28} />
                  <button
                    type="button"
                    onClick={open(row.person.id)}
                    data-demo-target={row.kind === "suggestion" ? `suggest-open-${row.person.id}` : undefined}
                    className="min-w-0 flex-1 text-left"
                  >
                    <span className="block truncate font-medium text-ink hover:underline">{row.title}</span>
                    <span className="block truncate text-xs text-muted-foreground">{row.sub}</span>
                  </button>
                  {row.badge && (
                    <span className="shrink-0 rounded-full bg-amber-500/10 px-2 py-0.5 text-2xs font-medium text-warning">
                      {row.badge}
                    </span>
                  )}
                  <button type="button" className={cn(BTN, "h-8 shrink-0 px-3 text-sm")} onClick={open(row.person.id)}>
                    Draft
                  </button>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
          {items.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">You’re clear today</p>
          )}
          {moreThisWeek > 0 && (
            <p className="mt-2 border-t border-border/60 pt-3 text-xs text-muted-foreground">{moreThisWeek} more this week</p>
          )}
        </section>

        <div className="space-y-4">
          <section className={cn(CARD, "p-5")} aria-labelledby="demo-network">
            <div className="flex items-center justify-between">
              <h3 id="demo-network" className={CARD_TITLE}>
                Your network
              </h3>
              <button type="button" className={BTN_GHOST} onClick={() => dispatch({ type: "go", screen: "constellation" })}>
                Open
              </button>
            </div>
            <div className="mt-3 h-32 overflow-hidden rounded-xl border border-white/10 bg-[#03050a] p-1">
              <SkyChart mini />
            </div>
            <div className="mt-4 grid grid-cols-3 gap-2">
              {[
                { label: "Contacts", value: s.contacts, f: "all" as const },
                { label: "Strong ties", value: s.strong, f: "inner" as const },
                { label: "Due follow-ups", value: s.due, f: "due" as const },
              ].map((x) => (
                <button key={x.label} type="button" onClick={go(x.f)} className="rounded-lg px-1 py-0.5 text-left hover:bg-muted/50">
                  <span className="block text-xs text-muted-foreground">{x.label}</span>
                  <span className={cn(DISPLAY, "block text-xl tabular-nums")}>{x.value}</span>
                </button>
              ))}
            </div>
          </section>

          <section className={cn(CARD, "p-5 text-sm")} aria-labelledby="demo-goals">
            <div className="flex items-center justify-between">
              <h3 id="demo-goals" className={CARD_TITLE}>
                Goals
              </h3>
              <button type="button" className={BTN_GHOST}>
                Manage
              </button>
            </div>
            <ul className="mt-3 space-y-1.5">
              {GOALS.map((g) => (
                <li key={g} className="text-ink">
                  {g}
                </li>
              ))}
            </ul>
            <p className="mt-3 border-t border-border/60 pt-3 text-xs text-muted-foreground">
              Could help:{" "}
              {helpers.map((p, i) => (
                <span key={p.id}>
                  {i > 0 && ", "}
                  <button type="button" onClick={open(p.id)} className="font-medium text-ink underline underline-offset-2">
                    {p.name}
                  </button>
                </span>
              ))}
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
