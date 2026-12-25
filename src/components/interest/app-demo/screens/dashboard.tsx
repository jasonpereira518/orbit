"use client";

import { AnimatePresence, motion } from "motion/react";
import { AlarmClock, ArrowRight, AudioLines, Check, Mail, MessageSquare, Sparkles, X, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { EASE_HOUSE } from "@/lib/motion";
import { DEMO_PEOPLE, dueLabel, firstName, personById, tierOf } from "../demo-cast";
import { useDemo } from "../demo-context";
import { activeSuggestions, closenessOf, dueList, stats, type ContactsFilter } from "../demo-state";
import { Avatar, BTN, CARD } from "../demo-ui";
import { SkyChart } from "../sky-chart";

/**
 * The real dashboard (`components/dashboard`), on the cast: the night band, the four buttons,
 * Today, who to reach out to, and the network. The headings and labels are the app's words
 * (`scripts/smoke-waitlist-demo-fidelity.ts` fails if they drift) and every number is computed
 * from the cast, so they always add up.
 */
const PEOPLE = ["", "One person is", "Two people are", "Three people are", "Four people are", "Five people are", "Six people are"];
const LINK = "rounded-md text-sm font-medium text-primary underline-offset-4 hover:underline";

/** Where the faces sit around the sun, in px from it: the people who are due come first. */
const SKY: [x: number, y: number, size: number][] = [
  [44, -34, 38],
  [-46, 28, 38],
  [92, 36, 32],
  [-88, -34, 32],
  [-14, -94, 32],
  [100, -66, 28],
  [-130, 66, 28],
];

function Action({ label, icon: Icon, onClick }: { label: string; icon: LucideIcon; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(CARD, "flex h-13 items-center gap-2.5 px-4 text-left whitespace-nowrap text-sm font-medium text-ink transition-colors hover:border-primary/40")}
    >
      <Icon className="size-4.5 shrink-0 text-primary" aria-hidden="true" />
      {label}
    </button>
  );
}

function Stat({ label, value, onClick }: { label: string; value: number; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={cn(CARD, "relative px-5 pt-4 pb-4.5 text-left transition-colors hover:border-primary/40")}>
      <span className="block font-heading text-4xl text-ink tabular-nums">{value}</span>
      <span className="type-support">{label}</span>
      <ArrowRight className="absolute top-4 right-4 size-4 text-muted-foreground" aria-hidden="true" />
    </button>
  );
}

export function DashboardScreen() {
  const { state, dispatch, reduced } = useDemo();
  const s = stats(state);
  const suggestions = activeSuggestions(state).slice(0, 3);
  const due = dueList(state);
  const shown = due.slice(0, 5);
  const first = due[0]?.p ?? (suggestions[0] ? personById(suggestions[0].personId) : undefined);
  const dueIds = new Set(due.map((d) => d.p.id));
  const faces = [...due.map((d) => d.p), ...suggestions.map((x) => personById(x.personId)!), ...DEMO_PEOPLE]
    .filter((p, i, all) => all.indexOf(p) === i)
    .slice(0, SKY.length);

  const go = (filter: ContactsFilter) => () => dispatch({ type: "go", screen: "contacts", filter });
  const open = (id: string) => () => dispatch({ type: "openProfile", id });

  // How close people are, from the cast, and how the constellations link them.
  const tiers = { inner: 0, mid: 0, outer: 0 };
  for (const p of DEMO_PEOPLE) tiers[tierOf(closenessOf(state, p))]++;
  const n = DEMO_PEOPLE.length;
  const clusterSizes = new Map<string, number>();
  for (const p of DEMO_PEOPLE) if (p.cluster) clusterSizes.set(p.cluster, (clusterSizes.get(p.cluster) ?? 0) + 1);
  const links = [...clusterSizes.values()].reduce((sum, k) => sum + (k * (k - 1)) / 2, 0);
  const degree = (p: (typeof DEMO_PEOPLE)[number]) => (p.cluster ? (clusterSizes.get(p.cluster) ?? 1) - 1 : 0);
  const buckets = [
    { label: "No links", v: DEMO_PEOPLE.filter((p) => degree(p) === 0).length },
    { label: "1 or 2 links", v: DEMO_PEOPLE.filter((p) => degree(p) >= 1 && degree(p) <= 2).length },
    { label: "3 or more", v: DEMO_PEOPLE.filter((p) => degree(p) >= 3).length },
  ];
  const strength = [
    { label: "close", v: tiers.inner, tone: "bg-tie-close" },
    { label: "warm", v: tiers.mid, tone: "bg-tie-warm" },
    { label: "cool", v: tiers.outer, tone: "bg-tie-cool" },
  ];

  return (
    <div className="space-y-7">
      <div className="space-y-3.5">
        <section className="relative isolate overflow-hidden rounded-[1.375rem] border border-white/10 bg-night-sky px-9 py-8" aria-labelledby="demo-day">
          <h2 id="demo-day" className="text-sm font-medium text-night-muted">
            Dashboard
          </h2>
          <p className="type-lead mt-2 max-w-md text-night-ink">
            {due.length ? `${PEOPLE[due.length] ?? `${due.length} people are`} waiting to hear from you` : "You’re all caught up"}
          </p>
          {first && (
            <button
              type="button"
              onClick={open(first.id)}
              className="mt-4 inline-flex h-10 items-center gap-2 rounded-xl bg-night-ink px-4 text-sm font-medium text-night-sky"
            >
              <Mail className="size-4" aria-hidden="true" />
              Write to {firstName(first)}
            </button>
          )}
          <div className="absolute top-1/2 right-32 -z-10 size-0" aria-hidden="true">
            {[54, 98, 150].map((r) => (
              <span
                key={r}
                className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-night-ink/15"
                style={{ width: r * 2, height: r * 2 }}
              />
            ))}
            <span className="absolute size-5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-night-gold shadow-[0_0_40px_12px_color-mix(in_oklab,var(--color-night-gold)_45%,transparent)]" />
            {faces.map((p, i) => {
              const [x, y, size] = SKY[i];
              return (
                <span
                  key={p.id}
                  className={cn(
                    "absolute -translate-x-1/2 -translate-y-1/2 rounded-full",
                    dueIds.has(p.id) ? "ring-2 ring-night-gold ring-offset-2 ring-offset-night-surface" : "opacity-75"
                  )}
                  style={{ left: x, top: y }}
                >
                  <Avatar person={p} size={size} className="block" />
                </span>
              );
            })}
          </div>
        </section>

        <div className="grid grid-cols-[repeat(4,auto)] gap-3.5">
          <Action label="Add someone I met" icon={Sparkles} />
          <Action label="Ask my network" icon={MessageSquare} onClick={() => dispatch({ type: "go", screen: "chat" })} />
          <Action label="Write to someone" icon={Mail} onClick={go("all")} />
          <Action label="Record a meeting" icon={AudioLines} />
        </div>
      </div>

      <section className="space-y-4" aria-labelledby="demo-today">
        <h3 id="demo-today" className="type-section">
          Today
        </h3>
        <div className={cn(CARD, "px-5 pt-1")}>
          <ul className="divide-y divide-border/70">
            {shown.map(({ p, days }) => (
              <li key={p.id} className="flex items-center gap-3.5 py-3">
                <button
                  type="button"
                  aria-label={`Mark ${p.name}'s follow-up done`}
                  onClick={() => dispatch({ type: "completeFollowUp", id: p.id })}
                  className="group inline-flex size-6 shrink-0 items-center justify-center rounded-full border-[1.5px] border-muted-foreground/70 text-primary hover:border-primary"
                >
                  <Check className="size-3.5 opacity-0 group-hover:opacity-100" aria-hidden="true" />
                </button>
                <button type="button" className="flex min-w-0 flex-1 items-center gap-3.5 text-left" onClick={open(p.id)}>
                  <Avatar person={p} size={38} />
                  <span className="min-w-0">
                    <span className="type-row block truncate">
                      {(state.followUps[p.id] === undefined && p.followUpLabel) || `Follow up with ${p.name}`}
                    </span>
                    <span className="type-support block truncate">
                      {p.name}, {p.company}
                    </span>
                  </span>
                </button>
                <span className={cn("shrink-0 text-sm font-medium", days < 0 ? "text-warning" : "text-muted-foreground")}>{dueLabel(days)}</span>
                <button type="button" className={BTN} onClick={open(p.id)}>
                  Write
                </button>
              </li>
            ))}
            {shown.length === 0 && <li className="type-support py-4">Nothing due today</li>}
          </ul>
          <div className="flex items-center gap-6 border-t border-border/70 py-3">
            {due.length > shown.length && <span className="type-support">{due.length - shown.length} more</span>}
            <button type="button" className={cn(LINK, "ml-auto")} onClick={go("reminders")}>
              All reminders
            </button>
            <button type="button" className={LINK} onClick={go("due")}>
              All follow-ups
            </button>
          </div>
        </div>

        {suggestions.length > 0 && (
          <div className={cn(CARD, "px-5 py-4")}>
            <h4 className="type-row pb-3">Worth reaching out to</h4>
            <ul className="grid grid-cols-3 border-t border-border/70 pt-4">
              <AnimatePresence initial={false} mode="popLayout">
                {suggestions.map((sg) => {
                  const p = personById(sg.personId)!;
                  return (
                    <motion.li
                      key={sg.personId}
                      layout={!reduced}
                      initial={false}
                      exit={reduced ? undefined : { opacity: 0 }}
                      transition={{ duration: 0.28, ease: EASE_HOUSE }}
                      data-demo-target={`suggestion-${p.id}`}
                      className="flex min-w-0 items-start gap-3 border-border/70 pr-3 not-first:border-l not-first:pl-5"
                    >
                      <Avatar person={p} size={40} />
                      <div className="min-w-0 flex-1">
                        <button
                          type="button"
                          data-demo-target={`suggest-open-${p.id}`}
                          className="type-row block max-w-full truncate rounded-md text-left underline-offset-4 hover:underline"
                          onClick={open(p.id)}
                        >
                          {p.name}
                        </button>
                        <p className="type-support truncate">
                          {p.title}, {p.company}
                        </p>
                        <p className="type-support">{sg.why}</p>
                        <div className="mt-2.5 flex items-center gap-1">
                          <button type="button" className={BTN} onClick={open(p.id)}>
                            Write
                          </button>
                          <button
                            type="button"
                            aria-label={`Remind me about ${p.name} in a week`}
                            className="ml-1 rounded-md p-1.5 text-muted-foreground hover:bg-muted/50 hover:text-ink"
                            onClick={() => dispatch({ type: "setFollowUp", id: p.id, days: 7 })}
                          >
                            <AlarmClock className="size-4" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Dismiss ${p.name}`}
                            className="rounded-md p-1.5 text-muted-foreground hover:bg-muted/50 hover:text-ink"
                            onClick={() => dispatch({ type: "dismiss", id: p.id })}
                          >
                            <X className="size-4" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </motion.li>
                  );
                })}
              </AnimatePresence>
            </ul>
          </div>
        )}
      </section>

      <section className="space-y-4" aria-labelledby="demo-network">
        <h3 id="demo-network" className="type-section">
          Your network
        </h3>
        <div className="grid grid-cols-3 gap-4">
          <Stat label="Contacts" value={s.contacts} onClick={go("all")} />
          <Stat label="Strong ties" value={s.strong} onClick={go("inner")} />
          <Stat label="Due follow-ups" value={s.due} onClick={go("due")} />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div className={cn(CARD, "flex flex-col justify-between gap-5 px-5 py-4")}>
            <div>
              <div className="flex items-center justify-between pb-3">
                <h4 className="type-row">How close people are</h4>
                <button type="button" className={LINK} onClick={go("all")}>
                  See who
                </button>
              </div>
              <ul className="flex gap-1.5">
                {strength.map((t) => (
                  <li key={t.label} className="flex min-w-16 basis-0 flex-col gap-2" style={{ flexGrow: t.v }}>
                    <span className={cn("h-2.5 rounded-full", t.v ? t.tone : "bg-muted")} aria-hidden="true" />
                    <span className="type-support whitespace-nowrap">
                      <span className="font-semibold text-ink tabular-nums">{t.v}</span> {t.label}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <div className="flex items-center justify-between pb-3">
                <h4 className="type-row">How people connect to each other</h4>
                <span className="type-support tabular-nums">{links} links</span>
              </div>
              <ul className="space-y-2.5">
                {buckets.map((b) => (
                  <li key={b.label} className="grid grid-cols-[5.25rem_minmax(0,1fr)_1.5rem] items-center gap-3">
                    <span className="type-support">{b.label}</span>
                    <span className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                      <span className="block h-full rounded-full bg-tie-cool" style={{ width: `${(b.v / n) * 100}%` }} />
                    </span>
                    <span className="text-right text-sm font-medium text-ink tabular-nums">{b.v}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className={cn(CARD, "flex flex-col px-5 pt-4 pb-5")}>
            <div className="flex items-center justify-between pb-3">
              <h4 className="type-row">Constellation</h4>
              <button
                type="button"
                className={cn(LINK, "inline-flex items-center gap-1.5")}
                onClick={() => dispatch({ type: "go", screen: "constellation" })}
              >
                Open
                <ArrowRight className="size-4" aria-hidden="true" />
              </button>
            </div>
            <div className="min-h-[210px] flex-1 overflow-hidden rounded-xl bg-[#03050a] p-1">
              <SkyChart mini />
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
