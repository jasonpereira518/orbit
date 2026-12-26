"use client";

import { emitTourEvent } from "@/lib/tour/tour-events";
import { tourAnchor } from "@/lib/tour/tour-anchors";
import { useRouter } from "next/navigation";
import { createContext, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Check, ChevronDown, Search, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  CONTACT_SORTS,
  QUIET_OPTIONS,
  SAME_SCHOOL_AS_ME,
} from "@/lib/contacts-page";
import { cn } from "@/lib/utils";

// The wait after the last keystroke before the list re-renders on the server. It was 250 ms, the
// largest single piece of every search (a settled search took 363–601 ms, of which 250 was this
// wait). 150 sits between the command palette (140) and the composer menu (180): a typist
// pausing between words still gets one render, and a fast one still gets one.
const SEARCH_DEBOUNCE_MS = 150;

const CLOSENESS_OPTIONS = [
  { value: "any", label: "Any" },
  { value: "2", label: "2+" },
  { value: "3", label: "3+" },
  { value: "4", label: "4+" },
  { value: "5", label: "5" },
] as const;

type FilterState = {
  q: string;
  company: string;
  minScore: string;
  followUp: string;
  sort: string;
  quiet: string;
  school: string;
};

/**
 * Clears every filter and the search box. The list is this component's child and owns the
 * "No contacts match" state, but the filter values live here: a plain link to /contacts
 * would empty the URL and leave the old words in the box.
 */
export const ClearContactFiltersContext = createContext<(() => void) | null>(null);

export function ContactsFilters({
  initialQ,
  initialCompany,
  initialMinScore,
  initialFollowUp,
  initialSort,
  initialQuiet,
  initialTag,
  initialLetter,
  initialSchool = "",
  schoolOptions = { mine: [], network: [] },
  importId,
  children,
}: {
  initialQ: string;
  initialCompany: string;
  initialMinScore: string;
  initialFollowUp?: string;
  initialSort?: string;
  initialQuiet?: string;
  /**
   * Not editable here, but carried through every `apply()` — see the note there. Changing
   * the company filter used to silently drop the active tag and the A-Z letter.
   */
  initialTag?: string;
  initialLetter?: string;
  /** `?school=`: a school name, or `SAME_SCHOOL_AS_ME`. */
  initialSchool?: string;
  /** The user's own schools and the network's, most common first (`listContactSchoolOptions`). */
  schoolOptions?: { mine: string[]; network: string[] };
  /**
   * The active `/contacts?importId=…` scope, if any. Not a control this component offers —
   * only the page's banner sets or clears it — but every filter change here rebuilds the URL
   * from scratch, so it has to be carried through or searching/picking a company/changing
   * closeness while viewing one import's people would silently drop back to everyone.
   */
  importId?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const [q, setQ] = useState(initialQ);
  const [company, setCompany] = useState(initialCompany);
  const [companyDraft, setCompanyDraft] = useState(initialCompany);
  const [companyOpen, setCompanyOpen] = useState(false);
  const [minScore, setMinScore] = useState(initialMinScore || "any");
  const [followUp, setFollowUp] = useState(initialFollowUp || "");
  const [sort, setSort] = useState(initialSort || "name");
  const [quiet, setQuiet] = useState(initialQuiet || "");
  const [school, setSchool] = useState(initialSchool);
  const debounceRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, []);

  function apply(next?: Partial<FilterState>) {
    const params = new URLSearchParams();
    const qq = (next?.q ?? q).trim();
    const cc = (next?.company ?? company).trim();
    const ms = next?.minScore ?? minScore;
    const fu = next?.followUp ?? followUp;
    const so = next?.sort ?? sort;
    const qt = next?.quiet ?? quiet;
    const sc = (next?.school ?? school).trim();
    if (qq) params.set("q", qq);
    if (cc) params.set("company", cc);
    if (ms && ms !== "any") params.set("minScore", ms);
    if (fu === "due") params.set("followUp", "due");
    if (so && so !== "name") params.set("sort", so);
    if (qt) params.set("quiet", qt);
    if (sc) params.set("school", sc);
    // Neither is editable from this component, but both live in the same URL. Rebuilding
    // the query string from scratch without them meant that touching any filter here threw
    // away the active tag and the A-Z letter — the list jumped back to "everyone, from A"
    // and nothing said why.
    if (initialTag) params.set("tag", initialTag);
    if (initialLetter) params.set("letter", initialLetter);
    if (importId) params.set("importId", importId);
    const qs = params.toString();
    const href = qs ? `/contacts?${qs}` : "/contacts";
    // A new query string is a fresh server render already, and a revisited one served from
    // the router cache is re-read by the page's `FreshOnArrival`. The `router.refresh()` that
    // used to follow rendered the whole page a second time per search (LATENCY_PLAN CLI-3).
    router.replace(href);
  }

  function clearAll() {
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    setQ("");
    setCompany("");
    setCompanyDraft("");
    setMinScore("any");
    setFollowUp("");
    setQuiet("");
    setSchool("");
    // Built here, not through apply(): the tag and letter it carries along are filters too.
    const params = new URLSearchParams();
    // "relevance" only means something beside a search, and the search is what just went.
    if (sort && sort !== "name" && sort !== "relevance") params.set("sort", sort);
    if (importId) params.set("importId", importId);
    const qs = params.toString();
    router.replace(qs ? `/contacts?${qs}` : "/contacts");
  }

  function scheduleSearch(value: string) {
    if (debounceRef.current) window.clearTimeout(debounceRef.current);

    if (!value.trim()) {
      apply({ q: "" });
      return;
    }

    debounceRef.current = window.setTimeout(() => {
      apply({ q: value });
    }, SEARCH_DEBOUNCE_MS);
  }

  const labelOf = (options: ReadonlyArray<{ value: string | number; label: string }>, value: string) =>
    options.find((o) => String(o.value) === value)?.label;
  const companyActive = Boolean(company.trim());
  const applyCompany = (next: string) => {
    setCompany(next);
    setCompanyDraft(next);
    setCompanyOpen(false);
    apply({ company: next });
  };
  const filtersOn = [companyActive, minScore !== "any", Boolean(school.trim()), Boolean(quiet)].filter(Boolean).length;
  // A phone keeps the filters behind one button, open from the start when any is on.
  const [filtersOpen, setFiltersOpen] = useState(filtersOn > 0);

  return (
    <div className="space-y-6">
      {followUp === "due" && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning-border bg-warning-surface px-3 py-2">
          <p className="text-sm">Showing contacts with due follow-ups</p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8"
            onClick={() => {
              setFollowUp("");
              apply({ followUp: "" });
            }}
          >
            Clear filter
          </Button>
        </div>
      )}

      {/* One line where it fits. Where it does not, the search box takes the line and the
          filters go under it. */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-0 flex-1 sm:min-w-56">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3.5 size-4.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="text"
            placeholder="Search contacts…"
            value={q}
            aria-label="Search contacts"
            autoComplete="off"
            {...tourAnchor("contacts.search")}
            className="h-11 border-border bg-card pr-11 pl-11 sm:h-10 md:text-[0.9375rem] dark:bg-card"
            onChange={(e) => {
              const value = e.target.value;
              setQ(value);
              scheduleSearch(value);
              if (value.trim()) emitTourEvent("contacts.searched");
            }}
          />
          {q && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Clear search"
              className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground"
              onClick={() => {
                setQ("");
                scheduleSearch("");
              }}
            >
              <X aria-hidden />
            </Button>
          )}
        </div>

        <FilterButton
          active={filtersOn > 0}
          aria-label={filtersOn > 0 ? `Filters, ${filtersOn} on` : "Filters"}
          aria-expanded={filtersOpen}
          aria-controls="contacts-filters"
          className="size-11 px-0 sm:hidden"
          onClick={() => setFiltersOpen((open) => !open)}
        >
          <SlidersHorizontal aria-hidden className="size-4.5" />
        </FilterButton>

        <div
          id="contacts-filters"
          className={cn("w-full flex-wrap gap-2.5 sm:flex sm:w-auto", filtersOpen ? "flex" : "hidden")}
        >
          <Popover
            open={companyOpen}
            onOpenChange={(open) => {
              setCompanyOpen(open);
              if (open) setCompanyDraft(company);
            }}
          >
            <PopoverTrigger {...tourAnchor("contacts.company")} render={<FilterButton active={companyActive} />}>
              <span className="max-w-40 truncate">{companyActive ? company : "Company"}</span>
              <FilterChevron />
            </PopoverTrigger>
            <PopoverContent align="end" className="w-64 space-y-2 p-3">
              <label
                htmlFor="contacts-company-filter"
                className="block text-xs font-medium text-muted-foreground"
              >
                Exact company
              </label>
              <Input
                id="contacts-company-filter"
                autoFocus
                placeholder="e.g. Acme"
                value={companyDraft}
                onChange={(e) => setCompanyDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    applyCompany(companyDraft.trim());
                  }
                }}
              />
              <div className="flex justify-end gap-1.5">
                {companyActive ? (
                  <Button type="button" variant="ghost" size="sm" onClick={() => applyCompany("")}>
                    Clear
                  </Button>
                ) : null}
                <Button type="button" size="sm" onClick={() => applyCompany(companyDraft.trim())}>
                  Apply
                </Button>
              </div>
            </PopoverContent>
          </Popover>

          {/* The control filters on `minScore`, which is CLOSENESS — the blended score — not
              the 1-5 rating the profile calls "Your rating". */}
          <FilterMenu
            name="Closeness"
            value={minScore}
            none="any"
            options={CLOSENESS_OPTIONS}
            onPick={(next) => {
              setMinScore(next);
              apply({ minScore: next });
            }}
          />

          {(school.trim() || schoolOptions.mine.length > 0 || schoolOptions.network.length > 0) && (
            <FilterMenu
              name="School"
              value={school}
              // The school says what it is; "School" in front of it would say it twice.
              chosen={school === SAME_SCHOOL_AS_ME ? "Same school as me" : school}
              options={[
                { value: "", label: "Any school" },
                ...(schoolOptions.mine.length > 0 ? [{ value: SAME_SCHOOL_AS_ME, label: "Same school as me" }] : []),
                ...schoolOptions.network.map((name) => ({ value: name, label: name })),
              ]}
              onPick={(next) => {
                setSchool(next);
                apply({ school: next });
              }}
            />
          )}

          <FilterMenu
            name="Gone quiet"
            value={quiet}
            chosen={quiet && `Quiet ${labelOf(QUIET_OPTIONS, quiet) ?? ""}`}
            options={[{ value: "", label: "Any" }, ...QUIET_OPTIONS]}
            onPick={(next) => {
              setQuiet(next);
              apply({ quiet: next });
            }}
          />

          {/* Not a filter: it says its order at all times, and never counts as one being on. */}
          <DropdownMenu>
            <DropdownMenuTrigger {...tourAnchor("contacts.sort")} render={<FilterButton />}>
              <span className="text-muted-foreground">Sort</span>
              {labelOf(CONTACT_SORTS, sort) ?? "Name"}
              <FilterChevron />
            </DropdownMenuTrigger>
            <FilterOptions
              options={CONTACT_SORTS}
              value={sort}
              onPick={(next) => {
                setSort(next);
                apply({ sort: next });
              }}
            />
          </DropdownMenu>
        </div>
      </div>

      <div className="overflow-hidden panel shadow-sm">
        <ClearContactFiltersContext.Provider value={clearAll}>{children}</ClearContactFiltersContext.Provider>
      </div>
    </div>
  );
}

type Option = { value: string | number; label: string };

function FilterButton({ active = false, className, ...props }: { active?: boolean } & ComponentProps<typeof Button>) {
  return (
    <Button
      type="button"
      variant="outline"
      {...props}
      className={cn(
        "h-11 gap-2 bg-card px-3.5 text-[0.9375rem] font-normal sm:h-10 dark:border-border dark:bg-card",
        active && "border-primary/40 bg-primary/10 font-medium text-ink dark:border-primary/40 dark:bg-primary/10",
        className
      )}
    />
  );
}

const FilterChevron = () => <ChevronDown aria-hidden className="size-3.5 opacity-60" />;

/** One filter: its name until something is chosen, then the choice. */
function FilterMenu({
  name,
  value,
  none = "",
  chosen,
  options,
  onPick,
}: {
  name: string;
  value: string;
  /** The value that means "not filtering". */
  none?: string;
  /** What the button says for a choice, when the name and the option's label together would not read well. */
  chosen?: string;
  options: readonly Option[];
  onPick: (value: string) => void;
}) {
  const active = value.trim() !== none;
  const label = active ? chosen || `${name} ${options.find((o) => String(o.value) === value)?.label ?? ""}` : name;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<FilterButton active={active} />}>
        <span className="max-w-40 truncate">{label}</span>
        <FilterChevron />
      </DropdownMenuTrigger>
      <FilterOptions options={options} value={value} onPick={onPick} />
    </DropdownMenu>
  );
}

function FilterOptions({
  options,
  value,
  onPick,
}: {
  options: readonly Option[];
  value: string;
  onPick: (value: string) => void;
}) {
  return (
    <DropdownMenuContent align="end" className="max-h-[min(20rem,var(--available-height))] w-auto max-w-80 min-w-44">
      {options.map((option) => (
        <DropdownMenuItem
          key={option.value}
          className="gap-3 px-2.5 py-1.5 pointer-coarse:py-3 pointer-coarse:text-base"
          onClick={() => onPick(String(option.value))}
        >
          {option.label}
          {String(option.value) === value && <Check aria-hidden className="ml-auto size-3.5 text-muted-foreground" />}
        </DropdownMenuItem>
      ))}
    </DropdownMenuContent>
  );
}
