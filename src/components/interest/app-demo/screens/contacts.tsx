"use client";

import { useState } from "react";
import { ChevronDown, Ellipsis, Plus, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { daysLabel, DEMO_PEOPLE, tierOf } from "../demo-cast";
import { useDemo } from "../demo-context";
import { closenessOf, followUpOf, lastTouchOf, visibleContacts, type ContactsFilter } from "../demo-state";
import { Avatar, BTN, BTN_GHOST, BTN_PRIMARY, CARD, DISPLAY, ORBIT, OrbitMark } from "../demo-ui";

/**
 * The real contacts list (`app/…/contacts/page.tsx`, `people-list-shell.tsx`,
 * `contacts-filters.tsx`, `contacts-list.tsx`): the title with its count, the People | Recruiters
 * switch, one line of search and filters, and rows that end in the orbit someone is in. Left out:
 * the A–Z scrubber and the row buttons that show on hover.
 */
const FILTER_LABEL: Record<Exclude<ContactsFilter, "all">, string> = {
  due: "Due follow-ups",
  inner: "Strong ties",
  reminders: "Has a follow-up",
};

const STRENGTHS = [
  { n: 0, label: "Any" },
  { n: 2, label: "2+" },
  { n: 3, label: "3+" },
  { n: 4, label: "4+" },
  { n: 5, label: "5" },
];

export function ContactsScreen() {
  const { state, dispatch } = useDemo();
  const [menu, setMenu] = useState(false);
  const people = visibleContacts(state);
  const groups = new Map<string, typeof people>();
  for (const p of people) {
    const letter = p.name[0].toUpperCase();
    groups.set(letter, [...(groups.get(letter) ?? []), p]);
  }
  const strengthLabel = STRENGTHS.find((s) => s.n === state.strength)?.label ?? "Any";
  const filter = cn(BTN, "h-10 gap-2 bg-card px-3.5 font-normal dark:border-border dark:bg-card");

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center gap-2.5">
        <div className="mr-auto flex items-baseline gap-3.5">
          <h2 className={cn(DISPLAY, "text-4xl")}>Contacts</h2>
          <p className="text-muted-foreground tabular-nums">{DEMO_PEOPLE.length} people</p>
        </div>
        <div className="flex rounded-lg bg-muted p-[3px] text-sm" role="group" aria-label="List">
          <span className="rounded-md bg-card px-3.5 py-1 font-medium text-ink shadow-sm">People</span>
          <span className="px-3.5 py-1 text-muted-foreground">Recruiters</span>
        </div>
        <button type="button" className={cn(BTN_GHOST, "size-10 px-0")} aria-label="Import, export and more">
          <Ellipsis aria-hidden="true" />
        </button>
        <button type="button" className={cn(BTN_PRIMARY, "h-9.5 gap-2 px-4")}>
          <Plus aria-hidden="true" />
          Add contact
        </button>
      </header>

      <div className="flex flex-wrap items-center gap-2.5">
        <div className="flex h-10 min-w-56 flex-1 items-center rounded-lg border border-border bg-card px-3.5">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <label className="sr-only" htmlFor="demo-contacts-search">
            Search contacts
          </label>
          <input
            id="demo-contacts-search"
            data-demo-target="contacts-search"
            value={state.search}
            onChange={(e) => dispatch({ type: "search", q: e.target.value })}
            placeholder="Search contacts…"
            className="min-w-0 flex-1 bg-transparent px-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
            autoComplete="off"
          />
        </div>
        <span className={filter}>
          Company
          <ChevronDown className="size-3.5 opacity-60" aria-hidden="true" />
        </span>
        <div className="relative">
          <button
            type="button"
            aria-haspopup="listbox"
            aria-expanded={menu}
            onClick={() => setMenu((m) => !m)}
            className={cn(filter, state.strength > 0 && "border-primary/40 bg-primary/10 font-medium text-ink")}
          >
            Closeness{state.strength > 0 ? ` ${strengthLabel}` : ""}
            <ChevronDown className="size-3.5 opacity-60" aria-hidden="true" />
          </button>
          {menu && (
            <ul role="listbox" aria-label="Closeness" className="absolute top-full right-0 z-30 mt-2 w-28 rounded-xl border border-border bg-popover p-1 shadow-xl">
              {STRENGTHS.map((s) => (
                <li key={s.n}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={state.strength === s.n}
                    onClick={() => {
                      dispatch({ type: "strength", n: s.n });
                      setMenu(false);
                    }}
                    className={cn(
                      "flex w-full items-center rounded-lg px-2.5 py-1.5 text-sm",
                      state.strength === s.n ? "bg-white/10 text-ink" : "text-muted-foreground hover:text-ink"
                    )}
                  >
                    {s.label}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <span className={filter}>
          Gone quiet
          <ChevronDown className="size-3.5 opacity-60" aria-hidden="true" />
        </span>
        {state.contactsFilter !== "all" && (
          <button
            type="button"
            onClick={() => dispatch({ type: "contactsFilter", filter: "all" })}
            className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-3 py-1.5 text-xs font-medium text-primary"
          >
            {FILTER_LABEL[state.contactsFilter]}
            <X className="size-3" aria-label="Clear filter" />
          </button>
        )}
      </div>

      <div className={cn(CARD, "overflow-hidden")}>
        {people.length === 0 && (
          <p className="p-8 text-center text-sm text-muted-foreground">No one matches that. Try another name, company or tag.</p>
        )}
        {[...groups.entries()].map(([letter, list]) => (
          <div key={letter} className="first:-mt-px">
            <p className={cn(DISPLAY, "border-y border-border/70 px-6 pt-3.5 pb-2.5 text-lg/6 font-medium")}>
              {letter}
            </p>
            <ul className="divide-y divide-border/70">
              {list.map((p) => {
                const c = closenessOf(state, p);
                const fu = followUpOf(state, p);
                const orbit = ORBIT[tierOf(c)];
                return (
                  <li key={p.id} className="transition-colors hover:bg-white/[0.03]">
                    <button
                      type="button"
                      data-demo-target={`contact-${p.id}`}
                      onClick={() => dispatch({ type: "openProfile", id: p.id })}
                      className="flex w-full items-center gap-4.5 px-6 py-3.25 text-left"
                    >
                      <Avatar person={p} size={48} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate leading-snug font-medium text-ink">{p.name}</span>
                        <span className="block truncate text-[0.9375rem]/5.25">
                          {p.title} at <span className="font-medium">{p.company}</span>
                        </span>
                        <span className="block truncate text-sm text-muted-foreground">
                          {p.city} · Last in touch {daysLabel(lastTouchOf(state, p))}
                          {fu !== null && fu < 0 && <span className="font-medium text-warning"> · Overdue</span>}
                        </span>
                      </span>
                      <span className={cn("flex w-32 shrink-0 items-center gap-3 text-sm font-medium", orbit.tone)}>
                        <OrbitMark ring={orbit.ring} className="size-8.5 shrink-0" />
                        <span>
                          <span className="block text-base/5.25 text-foreground tabular-nums">{c}%</span>
                          <span className="block">{orbit.label}</span>
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}
