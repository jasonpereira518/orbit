"use client";

import { emitTourEvent } from "@/lib/tour/tour-events";
import { tourAnchor } from "@/lib/tour/tour-anchors";
import { useRouter } from "next/navigation";
import { createContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Building2, Check, ChevronDown, GraduationCap, X } from "lucide-react";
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
  type ContactSort,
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

  const closenessLabel =
    CLOSENESS_OPTIONS.find((o) => o.value === minScore)?.label ?? "Any";
  const sortLabel =
    CONTACT_SORTS.find((o) => o.value === (sort as ContactSort))?.label ?? "Name";
  const quietActive = Boolean(quiet);
  const quietLabel =
    QUIET_OPTIONS.find((o) => String(o.value) === quiet)?.label ?? "";
  const companyActive = Boolean(company.trim());
  const schoolActive = Boolean(school.trim());
  const schoolLabel = school === SAME_SCHOOL_AS_ME ? "Same school as me" : school;
  const pickSchool = (next: string) => {
    setSchool(next);
    apply({ school: next });
  };
  const closenessActive = minScore !== "any";

  return (
    <div className="space-y-6">
      {followUp === "due" && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2">
          <p className="text-sm text-amber-900 dark:text-amber-200">
            Showing contacts with due follow-ups
          </p>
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

      <div className="mx-auto w-full max-w-xl">
        <SearchPill
          q={q}
          company={company}
          companyDraft={companyDraft}
          companyOpen={companyOpen}
          minScore={minScore}
          closenessLabel={closenessLabel}
          companyActive={companyActive}
          closenessActive={closenessActive}
          onQChange={(value) => {
            setQ(value);
            scheduleSearch(value);
            if (value.trim()) emitTourEvent("contacts.searched");
          }}
          onClearQ={() => {
            setQ("");
            scheduleSearch("");
          }}
          onCompanyOpenChange={(open) => {
            setCompanyOpen(open);
            if (open) setCompanyDraft(company);
          }}
          onCompanyDraftChange={setCompanyDraft}
          onCompanyApply={(next) => {
            setCompany(next);
            setCompanyOpen(false);
            apply({ company: next });
          }}
          onCompanyClear={() => {
            setCompany("");
            setCompanyDraft("");
            setCompanyOpen(false);
            apply({ company: "" });
          }}
          onMinScoreChange={(val) => {
            setMinScore(val);
            apply({ minScore: val });
          }}
        />
      </div>

      {/* Ordering and "gone quiet" sit outside the search pill on purpose: the pill answers
          "which people", these answer "in what order" and "how stale". The sorts existed for
          a while with no control at all — they could only be reached by typing ?sort= into
          the address bar. */}
      <div className="mx-auto flex w-full max-w-xl flex-wrap items-center justify-center gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger
            {...tourAnchor("contacts.sort")}
            render={
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1.5"
              />
            }
          >
            Sort:{" "}
            <span className="font-medium text-foreground">{sortLabel}</span>
            <ChevronDown className="size-3.5 opacity-60" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {CONTACT_SORTS.map((option) => (
              <DropdownMenuItem
                key={option.value}
                onClick={() => {
                  setSort(option.value);
                  apply({ sort: option.value });
                }}
              >
                {option.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant={quietActive ? "default" : "outline"}
                size="sm"
                className="h-8 gap-1.5"
              />
            }
          >
            {quietActive ? `Quiet ${quietLabel}` : "Gone quiet"}
            <ChevronDown className="size-3.5 opacity-60" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem
              onClick={() => {
                setQuiet("");
                apply({ quiet: "" });
              }}
            >
              Any
            </DropdownMenuItem>
            {QUIET_OPTIONS.map((option) => (
              <DropdownMenuItem
                key={option.value}
                onClick={() => {
                  const next = String(option.value);
                  setQuiet(next);
                  apply({ quiet: next });
                }}
              >
                {option.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {(schoolActive || schoolOptions.mine.length > 0 || schoolOptions.network.length > 0) && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant={schoolActive ? "default" : "outline"}
                  size="sm"
                  className="h-8 max-w-56 gap-1.5"
                />
              }
            >
              <GraduationCap className="size-3.5" aria-hidden />
              <span className="truncate">{schoolActive ? schoolLabel : "School"}</span>
              <ChevronDown className="size-3.5 opacity-60" aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-80 overflow-y-auto">
              <DropdownMenuItem onClick={() => pickSchool("")}>Any school</DropdownMenuItem>
              {schoolOptions.mine.length > 0 && (
                <DropdownMenuItem onClick={() => pickSchool(SAME_SCHOOL_AS_ME)}>
                  Same school as me
                </DropdownMenuItem>
              )}
              {schoolOptions.network.map((name) => (
                <DropdownMenuItem key={name} onClick={() => pickSchool(name)}>
                  {name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <div className="overflow-hidden rounded-2xl border border-border/70 bg-card">
        <ClearContactFiltersContext.Provider value={clearAll}>{children}</ClearContactFiltersContext.Provider>
      </div>
    </div>
  );
}

function SearchPill({
  q,
  company,
  companyDraft,
  companyOpen,
  minScore,
  closenessLabel,
  companyActive,
  closenessActive,
  onQChange,
  onClearQ,
  onCompanyOpenChange,
  onCompanyDraftChange,
  onCompanyApply,
  onCompanyClear,
  onMinScoreChange,
}: {
  q: string;
  company: string;
  companyDraft: string;
  companyOpen: boolean;
  minScore: string;
  closenessLabel: string;
  companyActive: boolean;
  closenessActive: boolean;
  onQChange: (value: string) => void;
  onClearQ: () => void;
  onCompanyOpenChange: (open: boolean) => void;
  onCompanyDraftChange: (value: string) => void;
  onCompanyApply: (value: string) => void;
  onCompanyClear: () => void;
  onMinScoreChange: (value: string) => void;
}) {
  return (
    <div
      className={cn(
        "flex h-11 w-full items-center gap-1 rounded-full border border-border/70 bg-card pl-3.5 pr-1.5 shadow-sm",
        "focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50"
      )}
    >
      <input
        type="text"
        placeholder="Search contacts…"
        value={q}
        aria-label="Search contacts"
        autoComplete="off"
        {...tourAnchor("contacts.search")}
        className={cn(
          "h-full min-w-0 flex-1 bg-transparent text-sm outline-none",
          "placeholder:text-muted-foreground"
        )}
        onChange={(e) => onQChange(e.target.value)}
      />
      {q ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Clear search"
          className="shrink-0 rounded-full text-muted-foreground"
          onClick={onClearQ}
        >
          <X className="size-3.5" />
        </Button>
      ) : null}

      <div className="mx-0.5 h-5 w-px shrink-0 bg-border/80" />

      <Popover open={companyOpen} onOpenChange={onCompanyOpenChange}>
        <PopoverTrigger
          {...tourAnchor("contacts.company")}
          type="button"
          className={cn(
            "inline-flex h-8 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-medium transition-colors sm:px-2.5",
            "outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
            companyActive
              ? "bg-primary/10 text-primary"
              : "text-muted-foreground hover:bg-muted hover:text-foreground"
          )}
        >
          <Building2 className="size-3.5" />
          <span className="max-w-[5rem] truncate max-sm:sr-only">
            {companyActive ? company : "Company"}
          </span>
          <ChevronDown className="size-3 opacity-60" />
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
            onChange={(e) => onCompanyDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onCompanyApply(companyDraft.trim());
              }
            }}
          />
          <div className="flex justify-end gap-1.5">
            {companyActive ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onCompanyClear}
              >
                Clear
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              onClick={() => onCompanyApply(companyDraft.trim())}
            >
              Apply
            </Button>
          </div>
        </PopoverContent>
      </Popover>

      <DropdownMenu>
        <DropdownMenuTrigger
          type="button"
          className={cn(
            "inline-flex h-8 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-medium transition-colors sm:px-2.5",
            "outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
            closenessActive
              ? "bg-primary/10 text-primary"
              : "text-muted-foreground hover:bg-muted hover:text-foreground"
          )}
        >
          <span className="truncate">
            {/* The control filters on `minScore`, which is CLOSENESS — the blended
                score — not the 1-5 rating the profile calls "Your rating". Labelling it
                "Strength" made three different numbers share two names. */}
            {closenessActive ? closenessLabel : "Closeness"}
          </span>
          <ChevronDown className="size-3 opacity-60" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[8rem]">
          {CLOSENESS_OPTIONS.map((opt) => (
            <DropdownMenuItem
              key={opt.value}
              onClick={() => onMinScoreChange(opt.value)}
            >
              {opt.label}
              {minScore === opt.value ? (
                <Check aria-hidden className="ml-auto size-3.5 text-muted-foreground" />
              ) : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
