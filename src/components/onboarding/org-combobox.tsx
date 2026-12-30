"use client";

import { useEffect, useRef, useState } from "react";
import { Autocomplete } from "@base-ui/react/autocomplete";
import { Building2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { companyBrandColor } from "@/lib/company-brand";
import type { OrgKind, OrgSuggestion } from "@/lib/org-suggest";
import { cn } from "@/lib/utils";

/** `kind` is null for typed free text: the caller decides what that reads as. */
export type PickedOrg = { name: string; domain: string | null; kind: OrgKind | null };

const KIND_LABELS: Record<OrgKind, string> = { company: "Company", school: "School", org: "Organization" };
const DEBOUNCE_MS = 200;

/**
 * An organization's logo: its favicon through Orbit's logo route, else a monogram tinted in
 * its brand color when Orbit knows one. Decorative — the name is always shown beside it.
 */
export function OrgLogo({ name, domain, className }: { name: string; domain: string | null; className?: string }) {
  const [failed, setFailed] = useState(false);
  const tile = cn("grid shrink-0 place-items-center overflow-hidden rounded-md", className);
  if (domain && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a same-origin 64px proxy, as elsewhere
      <img
        src={`/api/logos/${encodeURIComponent(domain)}`}
        alt=""
        aria-hidden
        loading="lazy"
        decoding="async"
        className={cn(tile, "bg-white object-contain p-px")}
        onError={() => setFailed(true)}
        // The logo route answers a miss with a 1×1 transparent pixel rather than a 404.
        onLoad={(e) => e.currentTarget.naturalWidth <= 1 && setFailed(true)}
      />
    );
  }
  const color = companyBrandColor(name);
  return (
    <span
      aria-hidden
      className={cn(tile, "bg-muted text-[0.625rem] font-semibold text-muted-foreground")}
      style={color ? { backgroundColor: `color-mix(in oklab, ${color} 18%, transparent)`, color } : undefined}
    >
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

type Row = (OrgSuggestion & { add?: false }) | { add: true; name: string };

/**
 * The text field for picking an organization: suggestions with logos as the person types,
 * plus an "Add …" row so free text is never blocked. The list is a portaled popover, so it
 * never pushes the page's layout. Keyboard and ARIA come from Base UI's Autocomplete.
 *
 * Enter picks the highlighted row, and the first row is highlighted as you type, so "Goog" +
 * Enter is Google, not a "Goog" chip (audit ONBOARD-6). Free text is added by Enter only when
 * it is the only row, or with the Add button. Enter pressed before the suggestions for what
 * was typed have landed waits for them (`enterPending`) rather than adding the half-word.
 */
export function OrgCombobox({
  id,
  disabled,
  placeholder,
  onPick,
  className,
}: {
  id: string;
  disabled?: boolean;
  placeholder: string;
  onPick: (org: PickedOrg) => void;
  className?: string;
}) {
  const [text, setText] = useState("");
  const [suggestions, setSuggestions] = useState<OrgSuggestion[]>([]);
  const highlighted = useRef<Row | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inflight = useRef<AbortController | null>(null);
  const enterPending = useRef(false);
  const typedRef = useRef("");

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      inflight.current?.abort();
    },
    [],
  );

  function searching() {
    return timer.current !== null || inflight.current !== null;
  }

  /** Suggestions for the typed text have landed (or failed): settle an Enter that waited. */
  function landed(found: OrgSuggestion[]) {
    if (!enterPending.current) return;
    enterPending.current = false;
    const first = found[0];
    pick(first ? { name: first.name, domain: first.domain, kind: first.kind } : { name: typedRef.current, domain: null, kind: null });
  }

  function search(q: string) {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    inflight.current?.abort();
    inflight.current = null;
    if (q.trim().length < 2) {
      setSuggestions([]);
      return;
    }
    timer.current = setTimeout(() => {
      timer.current = null;
      const controller = new AbortController();
      inflight.current = controller;
      const settle = (found: OrgSuggestion[]) => {
        if (controller.signal.aborted) return;
        inflight.current = null;
        setSuggestions(found);
        landed(found);
      };
      fetch(`/api/orgs/suggest?q=${encodeURIComponent(q.trim())}`, { signal: controller.signal })
        .then((r) => (r.ok ? (r.json() as Promise<{ suggestions?: OrgSuggestion[] }>) : null))
        .then((res) => settle(res?.suggestions ?? []))
        // Offline or failed: the "Add" row still works, and a waiting Enter adds the text.
        .catch(() => settle([]));
    }, DEBOUNCE_MS);
  }

  function pick(org: PickedOrg) {
    const name = org.name.trim();
    enterPending.current = false;
    if (!name) return;
    onPick({ name, domain: org.domain, kind: org.kind });
    setText("");
    typedRef.current = "";
    setSuggestions([]);
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    inflight.current?.abort();
    inflight.current = null;
  }

  const typed = text.trim();
  const exact = suggestions.some((s) => s.name.toLowerCase() === typed.toLowerCase());
  const rows: Row[] = [...suggestions, ...(typed && !exact ? [{ add: true as const, name: typed }] : [])];

  return (
    <Autocomplete.Root
      items={rows}
      value={text}
      autoHighlight
      mode="list"
      filter={null}
      disabled={disabled}
      itemToStringValue={(row: Row) => row.name}
      onItemHighlighted={(row) => {
        highlighted.current = row;
      }}
      onOpenChange={(open) => {
        if (!open) highlighted.current = undefined;
      }}
      onValueChange={(next, details) => {
        // Picking an item would put its name in the box; the pick already became a chip.
        if (details.reason === "item-press") {
          setText("");
          return;
        }
        setText(next);
        typedRef.current = next;
        enterPending.current = false;
        search(next);
      }}
    >
      <Autocomplete.InputGroup
        className={cn(
          "flex h-10 items-center gap-2 rounded-full border border-input bg-card pr-1 pl-3 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
          className,
        )}
      >
        <Building2 className="size-4 shrink-0 text-primary" aria-hidden />
        <Autocomplete.Input
          id={id}
          placeholder={placeholder}
          enterKeyHint="done"
          className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            // The rows on screen are for an older query: wait for this one's suggestions.
            if (text.trim().length >= 2 && searching()) {
              e.preventDefault();
              e.preventBaseUIHandler();
              enterPending.current = true;
              return;
            }
            // Nothing highlighted (the list is closed): add the typed text. A highlighted row
            // picks itself.
            if (!highlighted.current) {
              e.preventDefault();
              pick({ name: text, domain: null, kind: null });
            }
          }}
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 rounded-full px-3"
          disabled={disabled || !text.trim()}
          onClick={() => pick({ name: text, domain: null, kind: null })}
        >
          Add
        </Button>
      </Autocomplete.InputGroup>

      <Autocomplete.Portal hidden={rows.length === 0}>
        <Autocomplete.Positioner className="isolate z-50 outline-none" sideOffset={6} align="start">
          <Autocomplete.Popup className="max-h-(--available-height) w-(--anchor-width) max-w-(--available-width) min-w-64 overflow-y-auto overscroll-contain rounded-xl bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10">
            <Autocomplete.List>
              {(row: Row) => (
                <Autocomplete.Item
                  key={row.add ? `add:${row.name}` : `${row.source}:${row.name}`}
                  value={row}
                  onClick={() => pick({ name: row.name, domain: row.add ? null : row.domain, kind: row.add ? null : row.kind })}
                  className="flex cursor-default items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                >
                  {row.add ? (
                    <>
                      <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                        <Plus className="size-3.5" />
                      </span>
                      <span className="min-w-0 truncate">
                        Add “{row.name}”
                      </span>
                    </>
                  ) : (
                    <>
                      <OrgLogo name={row.name} domain={row.domain} className="size-6" />
                      <span className="min-w-0 flex-1 truncate">{row.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {KIND_LABELS[row.kind]}
                        {row.domain ? ` · ${row.domain}` : ""}
                      </span>
                    </>
                  )}
                </Autocomplete.Item>
              )}
            </Autocomplete.List>
          </Autocomplete.Popup>
        </Autocomplete.Positioner>
      </Autocomplete.Portal>
    </Autocomplete.Root>
  );
}
