"use client";

import { formatDay, formatDayTime } from "@/lib/dates";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { differenceInCalendarDays, format } from "date-fns";
import { ArrowRight, BookmarkPlus, Briefcase, CalendarDays, ChevronDown, MessageSquare, Trophy, UserPlus } from "lucide-react";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { FollowUpDraftSheetLazy, preloadFollowUpDraftSheet } from "@/components/follow-up/follow-up-draft-sheet-lazy";
import { bentoWellStyle, CompanyMonogramBadge, CompanyPill } from "@/components/radar/company-chip";
import { DismissMenu } from "@/components/radar/dismiss-menu";
import { ProofChips } from "@/components/radar/proof-chips";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { dismissRadarOpportunity, saveRadarOpportunity, trackRadarOpportunity } from "@/actions/radar";
import { companyBrandColor } from "@/lib/company-brand";
import { friendlyError } from "@/lib/errors";
import { parsePersonTitle } from "@/lib/radar/person-title";
import type { IntroducerCandidate, OpportunityView } from "@/lib/radar/opportunity-actions";
import type { RadarDismissReason, RadarOpportunityKind } from "@/lib/radar/types";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

const SAVE_LABEL = { event: "Save to Events", person: "Save person", program: "Remind me", opening: "Save" } as const;

const KIND_BADGE: Record<RadarOpportunityKind, { label: string; className: string }> = {
  event: { label: "Event", className: "bg-destructive/10 text-destructive" },
  person: { label: "Not in your network", className: "bg-muted text-muted-foreground" },
  program: { label: "Program", className: "bg-amber-500/15 text-amber-800 dark:text-amber-200" },
  opening: { label: "Opening", className: "bg-primary/10 text-primary" },
};

const PROGRAM_WINDOW_DAYS = 30;

/** A find from the weekly web pass: an event near the person, someone to meet, a program, or an opening. */
export function OpportunityCard({ find, collapseGap = false }: { find: OpportunityView; collapseGap?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [gone, setGone] = useState(false);
  const introList: IntroducerCandidate[] = find.introducers?.length ? find.introducers : find.introducer ? [find.introducer] : [];
  const [chosenIntro, setChosenIntro] = useState<IntroducerCandidate | null>(introList[0] ?? null);
  const [askOpen, setAskOpen] = useState(false);

  const run = (work: () => Promise<{ ok: boolean; message?: string }>, fallback: string) =>
    start(async () => {
      try {
        const result = await work();
        if (!result.ok) {
          toast.error(result.message ?? fallback);
          return;
        }
        setGone(true);
        if (result.message) toast.success(result.message);
        router.refresh();
      } catch (err) {
        toast.error(friendlyError(err, fallback));
      }
    });

  const save = () => run(() => saveRadarOpportunity(find.id), "Couldn’t save that just now — try again?");
  const track = () =>
    run(
      async () => {
        const r = await trackRadarOpportunity({ source: "opportunity", id: find.id });
        return r.ok ? r : { ok: false, message: r.error };
      },
      "Couldn’t track that opportunity — try again?"
    );
  const dismiss = (reason: RadarDismissReason) =>
    run(async () => {
      const r = await dismissRadarOpportunity(find.id, reason);
      return r.ok ? { ok: true, message: "Hidden" } : r;
    }, "Couldn’t hide that — try again?");

  const person = find.kind === "person" ? parsePersonTitle(find.title) : null;
  const starts = find.startsAt ? new Date(find.startsAt) : null;
  const deadline = find.kind === "program" && find.expiresAt ? new Date(find.expiresAt) : null;
  const daysLeft = deadline ? differenceInCalendarDays(deadline, new Date()) : null;
  const activeIntro = chosenIntro ?? introList[0] ?? find.introducer ?? null;
  const introFirst = activeIntro?.name.split(/\s+/)[0] ?? "";
  const openingCompany = find.kind === "opening" && find.title.includes(" at ") ? find.title.split(" at ").pop()?.trim() ?? null : null;
  const openingBrand = openingCompany ? companyBrandColor(openingCompany) : null;
  const personBrand = person?.company ? companyBrandColor(person.company) : null;
  const bentoAccent =
    find.kind === "event"
      ? "#dc2626"
      : find.kind === "program"
        ? "#d97706"
        : find.kind === "person"
          ? personBrand
          : openingBrand;
  const badge = KIND_BADGE[find.kind];
  const urgencyRatio =
    daysLeft !== null ? Math.max(0.08, Math.min(1, 1 - Math.max(0, daysLeft) / PROGRAM_WINDOW_DAYS)) : 0;
  const urgentDeadline = daysLeft !== null && daysLeft <= 7;
  const askOrbitPrompt = encodeURIComponent(
    `Evaluate how to act on this ${find.kind}: "${person ? person.fullName : find.title}"${find.why ? ` — ${find.why}` : ""}`
  );

  return (
    <div
      id={`radar-opp-${find.id}`}
      className={cn(
        "grid scroll-mt-28 transition-[grid-template-rows,opacity] duration-slow ease-house motion-reduce:transition-none",
        gone ? "pointer-events-none grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100"
      )}
    >
      <div className={cn("min-h-0 overflow-hidden", collapseGap && "pb-3")}>
        <article
          className="panel relative overflow-hidden transition-[border-color,box-shadow] duration-fast ease-house [@media(hover:hover)]:hover:border-border [@media(hover:hover)]:hover:shadow-md"
          data-opportunity-id={find.id}
        >
          <div className="absolute top-2.5 right-2.5 z-10">
            <DismissMenu label={`Hide ${person ? person.fullName : find.title}`} disabled={pending} onDismiss={dismiss} />
          </div>

          <div className="grid md:grid-cols-[minmax(0,1.32fr)_minmax(272px,1fr)]">
            {/* Left column: Opportunity identity, story & proof */}
            <div className="min-w-0 p-4 pr-10 md:pr-4">
              <div className="flex items-start gap-3">
                {starts ? (
                  <div
                    className="flex size-10.5 shrink-0 items-center justify-center rounded-xl bg-destructive/10 text-destructive sm:size-11"
                    aria-hidden
                  >
                    <CalendarDays className="size-5" />
                  </div>
                ) : person ? (
                  <div className="relative shrink-0">
                    <div
                      className="flex size-10.5 items-center justify-center rounded-full border border-dashed border-border bg-muted/40 text-muted-foreground sm:size-11"
                      aria-hidden
                    >
                      <UserPlus className="size-4.5" />
                    </div>
                    {person.company && <CompanyMonogramBadge company={person.company} className="absolute -right-0.5 -bottom-0.5" />}
                  </div>
                ) : find.kind === "program" ? (
                  <div
                    className="flex size-10.5 shrink-0 items-center justify-center rounded-xl bg-amber-500/12 text-amber-800 sm:size-11 dark:text-amber-200"
                    aria-hidden
                  >
                    <Trophy className="size-5" />
                  </div>
                ) : (
                  <div
                    style={openingBrand ? { backgroundColor: openingBrand } : undefined}
                    className={cn(
                      "flex size-10.5 shrink-0 items-center justify-center rounded-xl text-white shadow-xs sm:size-11",
                      !openingBrand && "bg-primary text-primary-foreground"
                    )}
                    aria-hidden
                  >
                    <Briefcase className="size-5" />
                  </div>
                )}

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-ink">{person ? person.fullName : find.title}</h3>
                    {find.bucket === "today" && (
                      <span className="rounded-full bg-warning/15 px-2 py-0.5 text-3xs font-medium tracking-wide text-warning uppercase">
                        Timely
                      </span>
                    )}
                    <span className={cn("rounded-full px-2 py-0.5 text-3xs font-medium tracking-wide uppercase", badge.className)}>
                      {badge.label}
                    </span>
                  </div>

                  {person && (person.title || person.company) && (
                    <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
                      {person.title && <span>{person.title}</span>}
                      {person.title && person.company && <span aria-hidden>·</span>}
                      {person.company && <CompanyPill company={person.company} />}
                    </div>
                  )}

                  {openingCompany && (
                    <div className="mt-1">
                      <CompanyPill company={openingCompany} />
                    </div>
                  )}
                </div>
              </div>

              {find.why && <p className="mt-2.5 text-[0.875rem] leading-relaxed text-ink/85">{find.why}</p>}
              <ProofChips evidence={find.evidence} />
            </div>

            {/* Right column: Bento visual widget & primary actions */}
            <div
              style={bentoWellStyle(bentoAccent)}
              className={cn(
                "flex min-w-0 flex-col justify-between gap-3 border-t border-border/50 p-4 md:border-t-0 md:border-l",
                !bentoAccent && "bg-muted/35"
              )}
            >
              <div className="min-w-0 pr-7">
                {starts ? (
                  <div className="flex items-center gap-2.5" suppressHydrationWarning>
                    <div className="w-10 shrink-0 overflow-hidden rounded-lg border border-border/60 bg-card text-center shadow-xs tabular-nums">
                      <div className="bg-destructive py-0.5 text-[10px] leading-tight font-semibold text-white uppercase">
                        {format(starts, "MMM")}
                      </div>
                      <div className="py-0.5 text-sm leading-none font-semibold text-ink">{format(starts, "d")}</div>
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-ink">Upcoming event</p>
                      <p className="truncate text-xs text-muted-foreground tabular-nums">{formatDayTime(starts)}</p>
                    </div>
                  </div>
                ) : person && activeIntro ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <ContactAvatar
                      contactId={activeIntro.contactId}
                      fullName={activeIntro.name}
                      profileImageUrl={activeIntro.avatarUrl}
                      size="sm"
                      className="size-7 ring-2 ring-card"
                    />
                    <span className="text-xs text-muted-foreground">
                      <strong className="font-semibold text-ink">{introFirst}</strong> can intro you
                    </span>
                    <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="text-xs font-semibold text-ink">{person.fullName.split(/\s+/)[0]}</span>
                  </div>
                ) : deadline && daysLeft !== null ? (
                  <div className="space-y-1.5" suppressHydrationWarning>
                    <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                      <span className="font-semibold text-ink">Closes {formatDay(deadline)}</span>
                      <span
                        className={cn(
                          "rounded-full bg-card/85 px-2 py-0.5 font-semibold",
                          urgentDeadline ? "text-warning" : "text-muted-foreground"
                        )}
                      >
                        {daysLeft <= 0 ? "today" : `${daysLeft} ${daysLeft === 1 ? "day" : "days"} left`}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-card/70">
                      <div
                        className={cn("h-full origin-left rounded-full", urgentDeadline ? "bg-warning" : "bg-primary")}
                        style={{ transform: `scaleX(${urgencyRatio})` }}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2.5">
                    <div
                      style={openingBrand ? { backgroundColor: `color-mix(in oklab, ${openingBrand} 16%, transparent)`, color: openingBrand } : undefined}
                      className={cn(
                        "flex size-9 shrink-0 items-center justify-center rounded-xl",
                        !openingBrand && "bg-card/85 text-primary"
                      )}
                      aria-hidden
                    >
                      <Briefcase className="size-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-ink">
                        {openingCompany ? `${openingCompany} opening` : badge.label}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">Save to revisit or ask Orbit</p>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 border-t border-border/40 pt-2.5 pointer-coarse:gap-2">
                {person && activeIntro && (
                  introList.length > 1 ? (
                    <div className="inline-flex items-center">
                      <Button
                        type="button"
                        size="sm"
                        className="h-8 rounded-r-none pr-2"
                        disabled={pending}
                        onPointerEnter={preloadFollowUpDraftSheet}
                        onFocus={preloadFollowUpDraftSheet}
                        onClick={() => {
                          setChosenIntro(activeIntro);
                          setAskOpen(true);
                        }}
                      >
                        Ask {introFirst}
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          disabled={pending}
                          aria-label={`Choose introducer for ${person.fullName}`}
                          className="inline-flex h-8 items-center rounded-r-md border-l border-primary-foreground/20 bg-primary px-1.5 text-primary-foreground transition-[background-color,translate] hover:bg-primary/90 active:translate-y-px disabled:opacity-50"
                        >
                          <ChevronDown className="size-3.5" aria-hidden />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className="w-52">
                          <DropdownMenuLabel>Warm paths ({introList.length})</DropdownMenuLabel>
                          {introList.map((intro) => (
                            <DropdownMenuItem
                              key={intro.contactId}
                              onClick={() => {
                                setChosenIntro(intro);
                                setAskOpen(true);
                              }}
                            >
                              Ask {intro.name}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      className="h-8"
                      disabled={pending}
                      onPointerEnter={preloadFollowUpDraftSheet}
                      onFocus={preloadFollowUpDraftSheet}
                      onClick={() => setAskOpen(true)}
                    >
                      Ask {introFirst}
                    </Button>
                  )
                )}
                <Button
                  type="button"
                  size="sm"
                  variant={person ? "outline" : "default"}
                  className={cn("h-8", person && "bg-card/85")}
                  disabled={pending}
                  onClick={save}
                >
                  {SAVE_LABEL[find.kind]}
                </Button>
                <Button type="button" size="sm" variant="outline" className="h-8 gap-1 bg-card/85" disabled={pending} onClick={track}>
                  <BookmarkPlus className="size-3.5" aria-hidden />
                  Track
                </Button>
                <Link
                  href={`/chat?q=${askOrbitPrompt}`}
                  className="tap-target inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground transition-[color,background-color,translate] duration-fast ease-house active:translate-y-px [@media(hover:hover)]:hover:bg-card/70 [@media(hover:hover)]:hover:text-ink"
                >
                  <MessageSquare className="size-3.5" aria-hidden />
                  Ask Orbit
                </Link>
              </div>
            </div>
          </div>
          {askOpen && person && activeIntro && (
            <FollowUpDraftSheetLazy
              open={askOpen}
              onOpenChange={setAskOpen}
              contactId={activeIntro.contactId}
              contactName={activeIntro.name}
              intent={`Ask for an introduction to ${person.fullName}${person.company ? ` at ${person.company}` : ""}. Short and easy to say no to.`}
              title={`Ask ${introFirst} for an intro`}
              description={`A short note asking for an introduction to ${person.fullName}.`}
            />
          )}
        </article>
      </div>
    </div>
  );
}
