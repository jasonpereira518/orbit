"use client";

import { ArrowLeft, Bell, ChevronDown, Ellipsis, Mail, MessageSquare, Pencil, Plus, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { daysLabel, firstName, personById, tierOf } from "../demo-cast";
import { useDemo } from "../demo-context";
import { closenessOf, followUpOf, lastTouchOf, timelineOf } from "../demo-state";
import { Avatar, BTN, BTN_GHOST, BTN_PRIMARY, DISPLAY, SourceBadge, interactionOf } from "../demo-ui";

/**
 * The real contact profile (`contact-profile-hero.tsx`, `contact-brief-card.tsx`,
 * `contact-next-steps.tsx`, `contact-timeline.tsx`, `contact-orbit.tsx`), on the cast: no
 * boxes, a main column and a narrow one beside it. The floating ask bar carries the "Asking
 * about {name}" chip, as in the app — it is the tour's "Ask about her" button.
 */

/** "Today" in the made-up workspace, so the timeline's dates never depend on the visitor's clock. */
const DEMO_TODAY = Date.UTC(2026, 8, 29);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function dateOf(daysAgo: number) {
  const d = new Date(DEMO_TODAY - daysAgo * 86_400_000);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

const ORBIT = {
  inner: { label: "Inner orbit", ring: 4.2, tone: "text-emerald-300" },
  mid: { label: "Mid orbit", ring: 7.2, tone: "text-sky-300" },
  outer: { label: "Outer orbit", ring: 10.2, tone: "text-amber-300" },
} as const;

/** The app's `ClosenessMark`: their ring coloured, with them on it. */
function OrbitMark({ ring, className }: { ring: number; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      {[4.2, 7.2, 10.2].map((r) =>
        r === ring ? (
          <circle key={r} cx="12" cy="12" r={r} fill="currentColor" fillOpacity={0.16} stroke="currentColor" strokeWidth={1.9} />
        ) : (
          <circle key={r} cx="12" cy="12" r={r} className="stroke-muted-foreground/30" />
        )
      )}
      <circle cx="12" cy="12" r="1.5" fill="currentColor" />
      <circle cx={12 + ring * 0.75} cy={12 - ring * 0.66} r="2.7" fill="currentColor" className="stroke-background" />
    </svg>
  );
}

const ACTION = "inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline [&_svg]:size-4";
/** Rows shown before "Show earlier" in the app. */
const FIRST_ROWS = 5;

function Section({ title, action, children, ...rest }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section {...rest}>
      <div className="mb-2 flex min-h-8 items-center justify-between gap-4">
        <h3 className={cn(DISPLAY, "text-xl")}>{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function Aside({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-border pb-5 pt-4">
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

export function ContactProfileScreen() {
  const { state, dispatch } = useDemo();
  const p = personById(state.profileId);
  if (!p) return null;
  const c = closenessOf(state, p);
  const orbit = ORBIT[tierOf(c)];
  const fu = followUpOf(state, p);
  const first = firstName(p);
  const backTo = { dashboard: "Dashboard", contacts: "Contacts", chat: "Chat", constellation: "Constellation" }[state.prevScreen];
  const timeline = timelineOf(state, p);
  const catchUp = () => dispatch({ type: "ask", q: p.promise ? `What did I promise ${first}?` : `Where did I leave things with ${first}?` });

  return (
    <div>
      <button type="button" onClick={() => dispatch({ type: "back" })} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-ink">
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        {backTo}
      </button>

      <header className="mt-5 flex items-center gap-6">
        <Avatar person={p} size={108} />
        <div className="min-w-0 flex-1">
          <h2 className={cn(DISPLAY, "text-4xl")}>{p.name}</h2>
          <p className="mt-1 text-lg">
            {p.title} at {p.company}
          </p>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {p.city}. Last in touch {daysLabel(lastTouchOf(state, p))}.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className={BTN_PRIMARY} onClick={catchUp}>
            <Mail aria-hidden="true" />
            Write to {first}
          </button>
          <button type="button" className={BTN} onClick={catchUp}>
            <MessageSquare aria-hidden="true" />
            Ask
          </button>
          <button type="button" className={cn(BTN_GHOST, "text-muted-foreground")} aria-label={`Edit ${p.name}`}>
            <Pencil aria-hidden="true" />
          </button>
          <button type="button" className={cn(BTN_GHOST, "-ml-2 text-muted-foreground")} aria-label={`More actions for ${p.name}`}>
            <Ellipsis aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="mt-9 grid grid-cols-[minmax(0,1fr)_16rem] items-start gap-x-14">
        <div className="space-y-10">
          <section>
            <div className="mb-2 flex min-h-8 items-center justify-between gap-4">
              <h3 className="text-sm font-semibold">Where things stand</h3>
              <button type="button" className={cn(BTN_GHOST, "text-muted-foreground")} aria-label="Refresh where things stand">
                <RefreshCw aria-hidden="true" />
              </button>
            </div>
            <p className={cn(DISPLAY, "text-2xl leading-snug")}>{p.standing}</p>
            <p className="mt-3 text-base">
              <span className="font-medium">Next:</span> {p.nextStep}
            </p>
          </section>

          <Section
            title="Next steps"
            action={
              <button type="button" className={ACTION} onClick={() => dispatch({ type: "setFollowUp", id: p.id, days: 7 })}>
                Add a step <Plus aria-hidden="true" />
              </button>
            }
          >
            {p.promise ? (
              <div className="flex items-start gap-3.5 border-y border-border py-3">
                <span className="mt-px size-6 shrink-0 rounded-full border border-muted-foreground/60" aria-hidden="true" />
                <p className="flex-1 text-base font-medium">To {p.promise.text}</p>
                <p className="text-sm text-muted-foreground">You promised {p.promise.when}</p>
              </div>
            ) : (
              <p className="text-base text-muted-foreground">Nothing open. Steps from your notes and reminders show up here.</p>
            )}
          </Section>

          <Section
            title="Timeline"
            data-demo-target="profile-timeline"
            action={
              <button type="button" className={ACTION} onClick={() => dispatch({ type: "overlay", overlay: "log", logFor: p.id })}>
                Log interaction <Plus aria-hidden="true" />
              </button>
            }
          >
            <ol>
              {timeline.slice(0, FIRST_ROWS).map((t, i, shown) => {
                const { spec } = interactionOf(t.type);
                const Icon = spec.icon;
                return (
                  <li key={t.id} className="relative grid grid-cols-[3.75rem_2.125rem_minmax(0,1fr)] gap-x-3 pb-6 last:pb-0">
                    {i < shown.length - 1 && <span aria-hidden="true" className="absolute bottom-0 left-[5.5625rem] top-8.5 w-px bg-border" />}
                    <span className="text-sm leading-8.5 text-muted-foreground">{t.daysAgo <= 0 ? "Today" : dateOf(t.daysAgo)}</span>
                    <span title={spec.label} className="flex size-8.5 items-center justify-center rounded-full bg-muted text-ink">
                      <Icon className="size-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 py-1">
                      <p className="line-clamp-3 text-base">{t.note}</p>
                      <div className="mt-1">
                        <SourceBadge source={t.source} />
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
            {timeline.length > FIRST_ROWS && (
              <p className={cn(ACTION, "mt-3 hover:no-underline")}>
                Show earlier <ChevronDown aria-hidden="true" />
              </p>
            )}
          </Section>

          <Section title="Follow up">
            <p className="-mt-1 mb-4 text-sm text-muted-foreground">Schedule a reminder, or pick a channel to draft a message from your history.</p>
            <div className="space-y-4">
              <div>
                <p className="mb-2 flex gap-2 text-sm font-medium">
                  Remind
                  {fu !== null && (
                    <span className="font-normal text-muted-foreground">
                      {fu < 0 ? `Overdue ${-fu} ${fu === -1 ? "day" : "days"}` : fu === 0 ? "Due today" : `Due in ${fu} ${fu === 1 ? "day" : "days"}`}
                    </span>
                  )}
                </p>
                <button type="button" className={BTN} onClick={() => dispatch({ type: "setFollowUp", id: p.id, days: 7 })}>
                  <Bell aria-hidden="true" />
                  {fu !== null ? "Move to next week" : "Set follow-up"}
                </button>
              </div>
              <div>
                <p className="mb-2 text-sm font-medium">Draft for</p>
                <div className="flex flex-wrap gap-2">
                  {[
                    { label: "Email", icon: Mail },
                    { label: "LinkedIn", icon: MessageSquare },
                  ].map(({ label, icon: Icon }) => (
                    <button key={label} type="button" className={BTN} onClick={catchUp}>
                      <Icon aria-hidden="true" />
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </Section>
        </div>

        <div>
          <div className="mb-5 flex items-center gap-3.5">
            <OrbitMark ring={orbit.ring} className={cn("size-12 shrink-0", orbit.tone)} />
            <div>
              <p className={cn("text-lg font-medium", orbit.tone)}>{orbit.label}</p>
              <p className="text-sm tabular-nums text-muted-foreground">Closeness {c}%</p>
            </div>
          </div>
          <Aside title="How you met">
            <p className="text-sm">{p.howMet}</p>
          </Aside>
          {p.tags.length > 0 && (
            <Aside title="Interests">
              <p className="text-sm">{p.tags.join(", ")}</p>
            </Aside>
          )}
        </div>
      </div>
    </div>
  );
}
