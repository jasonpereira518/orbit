"use client";

import { formatDay } from "@/lib/dates";
import { useEffect, useMemo, useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { motion } from "motion/react";
import { formatDistanceToNow } from "date-fns";
import {
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleCheck,
  Clock,
  Compass,
  Focus,
  LayoutList,
  MessageCircle,
  Radar,
  TrendingUp,
  Users,
  Wand2,
} from "lucide-react";
import { AiKeyNotice } from "@/components/ai-key-notice";
import { OrbitArt } from "@/components/brand/orbit-art";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { SuccessCheck } from "@/components/motion/success-check";
import { CompanyMonogramBadge } from "@/components/radar/company-chip";
import { InboxPeople, type InboxPersonView } from "@/components/radar/inbox-people";
import { OpportunityCard } from "@/components/radar/opportunity-card";
import { RadarRail, type RadarRailFace } from "@/components/radar/radar-rail";
import { RadarSettingsSheet } from "@/components/radar/radar-settings-sheet";
import { RadarSteeringBar } from "@/components/radar/radar-steering-bar";
import { RecommendationCard, type RecommendationCardData } from "@/components/radar/recommendation-card";
import { RefreshRadarButton } from "@/components/radar/refresh-radar-button";
import { useRadarKeys } from "@/components/radar/use-radar-keys";
import { useRadarRunProgress } from "@/components/radar/use-radar-run-progress";
import { Button, buttonVariants } from "@/components/ui/button";
import { useViewerPlan } from "@/components/viewer-plan";
import { addInboxPerson, dismissInboxPerson, refreshRadarNow, undoAutopilot } from "@/actions/radar";
import { clearRadarNew } from "@/lib/app-pulse-store";
import { friendlyError } from "@/lib/errors";
import { SPRING_PILL } from "@/lib/motion";
import { prefersReducedMotion } from "@/lib/motion-preference";
import type { NetworkStats } from "@/lib/network-stats";
import { briefingHeadline, draftsReady, type ChangeLine } from "@/lib/radar/briefing";
import { RADAR_SHORTCUTS } from "@/lib/radar/focus-keys";
import type { OpportunityView } from "@/lib/radar/opportunity-actions";
import type { RadarColdStart, RadarMomentumStats, RadarPageData, RadarSettingsView } from "@/lib/radar/page-data";
import { LANE_OF_KIND, LANE_TITLES, RADAR_LANES, type RadarLane } from "@/lib/radar/types";
import { toast } from "@/lib/toast";
import { syncTimeZoneCookie } from "@/lib/tz-cookie";
import { cn } from "@/lib/utils";

export type RadarAutopilotItem = {
  id: string;
  contactId: string;
  contactName: string;
  dueDate: string | null;
};

export type RadarViewProps = {
  recommendations: RecommendationCardData[];
  lastRunAt: string | null;
  nextRunAt: string | null;
  aiAvailable: boolean;
  hasContacts: boolean;
  settings: RadarSettingsView;
  autopilot: RadarAutopilotItem[];
  changes: ChangeLine[];
  signalsThisWeek: number;
  /** People the account's email names who are not in the network yet. Empty unless Email insights is on. */
  inboxPeople: InboxPersonView[];
  /** A card to open on, from the Monday email or the dashboard (`/radar?focus=<id>`). */
  focusId: string | null;
  /** The weekly web pass's open finds, shown in the Opportunities lane. */
  opportunities: OpportunityView[];
  /** When this week's plan was built; null before the first weekly run. */
  weekBuiltAt: string | null;
  /** What Radar still needs, shown only when the week is thin. */
  coldStart: RadarColdStart | null;
  /** 30-day Radar momentum outcomes. */
  momentum: RadarMomentumStats;
  /** Context chips shown in the steering bar. */
  steeringContext: RadarPageData["steeringContext"];
  /** True when an async batch (`radar.analyst` / `radar.draft`) is enriching cards. */
  enrichingBatch?: boolean;
  /** How the latest run was triggered. */
  lastTrigger?: string | null;
  /** Orbit numbers displayed cleanly in the sticky right rail. */
  networkStats?: NetworkStats | null;
};

type DeckItem =
  | { id: string; kind: "rec"; bucket: RecommendationCardData["bucket"]; rec: RecommendationCardData }
  | { id: string; kind: "opp"; bucket: OpportunityView["bucket"]; find: OpportunityView };

type Mode = "focus" | "list";
const MODE_KEY = "orbit.radar.mode";

const LANE_ICON_META: Record<RadarLane, { icon: typeof MessageCircle; className: string }> = {
  follow_up: { icon: MessageCircle, className: "bg-chart-1/14 text-chart-1" },
  connect: { icon: Users, className: "bg-chart-3/14 text-chart-3" },
  opportunities: { icon: Compass, className: "bg-chart-2/14 text-chart-2" },
};

function storedMode(): Mode | null {
  try {
    const v = window.localStorage.getItem(MODE_KEY);
    return v === "focus" || v === "list" ? v : null;
  } catch {
    return null;
  }
}

const noSubscription = () => () => {};

/** The layout to open in: focus for a linked card, else a remembered choice, else focus on a phone. */
function arrivalMode(linked: boolean): Mode {
  if (linked) return "focus";
  const phone = window.matchMedia?.("(max-width: 639px)").matches === true;
  return storedMode() ?? (phone ? "focus" : "list");
}

export function RadarView(props: RadarViewProps) {
  const {
    lastRunAt,
    nextRunAt,
    aiAvailable,
    hasContacts,
    settings,
    autopilot,
    changes,
    signalsThisWeek,
    inboxPeople,
    focusId,
    opportunities,
    weekBuiltAt,
    coldStart,
    momentum,
    steeringContext,
    enrichingBatch,
    lastTrigger,
    networkStats = null,
  } = props;
  // Today first, then the three lanes: the order both layouts and the focus deck walk.
  const recommendations = useMemo(() => planOrder(props.recommendations), [props.recommendations]);
  const deckItems = useMemo<DeckItem[]>(() => {
    const todayRecs = recommendations.filter((r) => r.bucket === "today").map((rec) => ({ id: rec.id, kind: "rec" as const, bucket: rec.bucket, rec }));
    const todayOpps = opportunities.filter((o) => o.bucket === "today").map((find) => ({ id: find.id, kind: "opp" as const, bucket: find.bucket, find }));
    const laterRecs = recommendations.filter((r) => r.bucket !== "today").map((rec) => ({ id: rec.id, kind: "rec" as const, bucket: rec.bucket, rec }));
    const laterOpps = opportunities.filter((o) => o.bucket !== "today").map((find) => ({ id: find.id, kind: "opp" as const, bucket: find.bucket, find }));
    return [...todayRecs, ...todayOpps, ...laterRecs, ...laterOpps];
  }, [recommendations, opportunities]);
  const { aiReason } = useViewerPlan();
  const router = useRouter();
  const [pending, start] = useTransition();
  // A run something else started (the nightly pass, another tab) finishing while this page is open.
  const run = useRadarRunProgress((status) => {
    if (status === "failed") toast.error("Couldn’t update Radar just now — try again in a minute");
    else toast.success("Radar is up to date");
    router.refresh();
  });
  // The bar holds at 100% for a beat when our own refresh lands, before the page swaps in.
  const [landing, setLanding] = useState(false);
  const refreshing = pending || run.watching;
  const percent = landing ? 100 : (run.snap?.progress ?? 0);
  const linked = focusId ? deckItems.findIndex((item) => item.id === focusId) : -1;
  const [arrivedLinked] = useState(linked >= 0);
  const arrival = useSyncExternalStore<Mode>(noSubscription, () => arrivalMode(arrivedLinked), () => "list");
  const [chosen, setChosen] = useState<Mode | null>(null);
  const mode = chosen ?? arrival;
  const [index, setIndex] = useState(Math.max(0, linked));
  // "All clear" earns its sweep only when this visit cleared the week, not when it arrived empty.
  const [hadCards, setHadCards] = useState(recommendations.length > 0);
  if (recommendations.length > 0 && !hadCards) setHadCards(true);

  const peopleById = useMemo(() => {
    const map = new Map<string, { avatarUrl: string | null; company: string | null }>();
    for (const r of recommendations) {
      if (!map.has(r.contactId)) map.set(r.contactId, { avatarUrl: r.avatarUrl, company: r.company });
    }
    return map;
  }, [recommendations]);

  const counts = useMemo(() => {
    let today = 0;
    let followUp = 0;
    let connect = 0;
    let recOpps = 0;
    for (const r of recommendations) {
      if (r.bucket === "today") today += 1;
      else if (LANE_OF_KIND[r.kind] === "follow_up") followUp += 1;
      else if (LANE_OF_KIND[r.kind] === "connect") connect += 1;
      else recOpps += 1;
    }
    const todayOpps = opportunities.filter((o) => o.bucket === "today").length;
    const restOpps = opportunities.length - todayOpps;
    return {
      today: today + todayOpps,
      followUp,
      connect,
      opportunities: recOpps + restOpps,
      drafts: draftsReady(recommendations),
      total: recommendations.length + opportunities.length,
    };
  }, [recommendations, opportunities]);

  const railFaces: RadarRailFace[] = useMemo(() => {
    const seen = new Set<string>();
    const out: RadarRailFace[] = [];
    for (const r of recommendations) {
      if (seen.has(r.contactId)) continue;
      seen.add(r.contactId);
      out.push({ contactId: r.contactId, contactName: r.contactName, avatarUrl: r.avatarUrl });
      if (out.length >= 4) break;
    }
    return out;
  }, [recommendations]);

  useEffect(() => syncTimeZoneCookie(), []);
  useEffect(() => clearRadarNew(), []);

  const chooseMode = (next: Mode) => {
    setChosen(next);
    try {
      window.localStorage.setItem(MODE_KEY, next);
    } catch {
      // Private mode: the choice lasts until the page closes.
    }
  };

  const scrollBehavior = () => (prefersReducedMotion() ? "auto" : "smooth");

  const jumpTo = (id: string) => {
    const i = deckItems.findIndex((item) => item.id === id);
    if (i < 0) return;
    if (mode === "focus") {
      setIndex(i);
      return;
    }
    const target = document.getElementById(`radar-card-${id}`) ?? document.getElementById(`radar-opp-${id}`);
    target?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  };

  const jumpToSection = (sectionId: string) => {
    document.getElementById(sectionId)?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  };

  const jumpToLane = (target: "today" | RadarLane) => {
    if (mode === "focus") {
      const idx =
        target === "today"
          ? deckItems.findIndex((item) => item.bucket === "today")
          : deckItems.findIndex((item) =>
              item.bucket !== "today" && (item.kind === "rec" ? LANE_OF_KIND[item.rec.kind] === target : target === "opportunities")
            );
      if (idx >= 0) {
        setIndex(idx);
        return;
      }
      chooseMode("list");
    }
    const sectionId = target === "today" ? "radar-today-section" : `radar-lane-section-${target}`;
    window.requestAnimationFrame(() => jumpToSection(sectionId));
  };

  const refresh = () =>
    start(async () => {
      run.watch("own");
      let attached = false;
      try {
        const result = await refreshRadarNow();
        if (result.ok) {
          toast.success(result.message ?? "Radar is up to date");
          setLanding(true);
          await new Promise((resolve) => setTimeout(resolve, prefersReducedMotion() ? 0 : 500));
        } else if (result.busy) {
          attached = true;
          run.watch("attach");
          return;
        } else toast.error(result.message);
        router.refresh();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t update Radar just now — try again in a minute"));
      } finally {
        setLanding(false);
        if (!attached) run.stop();
      }
    });

  const updatedRef = lastRunAt ?? weekBuiltAt;
  const headline = refreshing
    ? [run.snap?.label ?? "Starting", run.snap?.detail].filter(Boolean).join(" · ") + "…"
    : updatedRef
      ? briefingHeadline(counts.today, counts.total)
      : "Building your first plan…";

  const hasBothSignals = changes.length > 0 && autopilot.length > 0;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_19.5rem] lg:items-start xl:grid-cols-[minmax(0,1fr)_20.5rem]">
      <div className="min-w-0 space-y-5">
        {/* Sticky Translucent Briefing Bar */}
        <div className="radar-briefing-bar sticky top-2 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/60 bg-background/80 px-3.5 py-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)] backdrop-blur-md backdrop-saturate-150">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span
                aria-hidden
                className={cn(
                  "size-2 shrink-0 rounded-full",
                  refreshing || enrichingBatch
                    ? "animate-pulse bg-primary motion-reduce:animate-none"
                    : settings.paused
                      ? "bg-warning"
                      : "bg-success"
                )}
              />
              <p className="truncate text-sm font-semibold text-ink">{headline}</p>
            </div>
            <p className="mt-0.5 truncate pl-4 text-xs text-muted-foreground tabular-nums" suppressHydrationWarning>
              {updatedRef
                ? `Updated ${formatDistanceToNow(new Date(updatedRef), { addSuffix: true })}${lastTrigger === "event_dirty" ? " (auto-refreshed)" : ""}`
                : "Reading your network…"}
              {!refreshing && enrichingBatch && (
                <span className="text-primary"> · Enriching in background…</span>
              )}
              {!refreshing && !enrichingBatch && signalsThisWeek > 0 && (
                <span>
                  {" · "}
                  {signalsThisWeek} new {signalsThisWeek === 1 ? "signal" : "signals"} this week
                </span>
              )}
              {!refreshing && counts.total > 0 && (
                <span>
                  {" · "}
                  {counts.total} open
                </span>
              )}
              {settings.paused && !refreshing && <span className="text-warning"> · Paused</span>}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {deckItems.length > 0 && (
              <div role="group" aria-label="Layout" className="relative mr-0.5 inline-flex rounded-lg border border-border/70 bg-card p-0.5">
                <ModeButton active={mode === "focus"} onClick={() => chooseMode("focus")} icon={Focus} label="Focus" />
                <ModeButton active={mode === "list"} onClick={() => chooseMode("list")} icon={LayoutList} label="List" />
              </div>
            )}
            <RefreshRadarButton busy={refreshing} percent={percent} onClick={refresh} />
            <RadarSettingsSheet settings={settings} />
          </div>
        </div>

        <RadarSteeringBar steering={settings.steering} context={steeringContext} paused={settings.paused} />
        <MomentumStrip momentum={momentum} />

        {(changes.length > 0 || autopilot.length > 0) && (
          <div className={cn("grid gap-3", hasBothSignals && "md:grid-cols-2")}>
            {changes.length > 0 && <WhatChanged changes={changes} onJump={jumpTo} peopleById={peopleById} />}
            {autopilot.length > 0 && <AutopilotDid items={autopilot} peopleById={peopleById} />}
          </div>
        )}
        <InboxPeople people={inboxPeople} onAdd={addInboxPerson} onDismiss={dismissInboxPerson} onChanged={() => router.refresh()} />

        {!aiAvailable && recommendations.length > 0 && <AiKeyNotice feature="draft" reason={aiReason ?? "key_required"} compact />}

        {recommendations.length === 0 && opportunities.length === 0 && lastRunAt === null && hasContacts ? (
          <BuildingFirstPlan />
        ) : recommendations.length === 0 && opportunities.length === 0 ? (
          <EmptyState hasContacts={hasContacts} ranOnce={lastRunAt !== null} nextRunAt={nextRunAt} justCleared={hadCards} />
        ) : mode === "focus" && deckItems.length > 0 ? (
          <FocusDeck items={deckItems} index={index} setIndex={setIndex} aiAvailable={aiAvailable} />
        ) : (
          <ListView recommendations={recommendations} opportunities={opportunities} aiAvailable={aiAvailable} />
        )}
        {coldStart && <HelpRadar coldStart={coldStart} />}
      </div>

      <RadarRail
        mode={mode}
        todayCount={counts.today}
        draftsCount={counts.drafts}
        followUpCount={counts.followUp}
        connectCount={counts.connect}
        opportunitiesCount={counts.opportunities}
        changesCount={changes.length}
        autopilotCount={autopilot.length}
        inboxCount={inboxPeople.length}
        faces={railFaces}
        onJumpLane={jumpToLane}
        onJumpSection={jumpToSection}
        networkStats={networkStats}
      />
    </div>
  );
}

function ModeButton({
  active,
  onClick,
  icon: Icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: typeof Focus;
  label: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "tap-target relative inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-[color,transform] duration-fast ease-house active:scale-[0.97]",
        active ? "text-ink" : "text-muted-foreground [@media(hover:hover)]:hover:text-ink"
      )}
    >
      {active && (
        <motion.span
          layoutId="radar-mode-pill"
          transition={SPRING_PILL}
          className="absolute inset-0 rounded-md bg-muted shadow-xs"
          aria-hidden
        />
      )}
      <Icon className="relative z-10 size-3.5" aria-hidden />
      <span className="relative z-10">{label}</span>
    </button>
  );
}

/** New job moves, headlines and posts, with portraits + company badges; clicking jumps to its card. */
function WhatChanged({
  changes,
  onJump,
  peopleById,
}: {
  changes: ChangeLine[];
  onJump: (id: string) => void;
  peopleById: Map<string, { avatarUrl: string | null; company: string | null }>;
}) {
  return (
    <section
      id="radar-changed"
      aria-labelledby="radar-changed-heading"
      className="scroll-mt-28 rounded-xl border border-border/60 bg-card px-3.5 py-3"
    >
      <h2
        id="radar-changed-heading"
        className="flex items-center justify-between text-xs font-semibold tracking-wide text-muted-foreground uppercase"
      >
        <span className="flex items-center gap-1.5">
          <TrendingUp className="size-3.5 text-primary" aria-hidden />
          What changed
        </span>
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground tabular-nums">
          {changes.length}
        </span>
      </h2>
      <ul className="mt-2 space-y-1">
        {changes.map((c) => {
          const person = peopleById.get(c.contactId);
          return (
            <li key={c.id} className="min-w-0">
              <button
                type="button"
                onClick={() => onJump(c.id)}
                className="tap-target flex w-full items-center gap-2.5 rounded-lg p-1 text-left transition-[background-color,transform] duration-fast ease-house active:scale-[0.99] [@media(hover:hover)]:hover:bg-muted/60"
              >
                <div className="relative shrink-0">
                  <ContactAvatar
                    contactId={c.contactId}
                    fullName={c.contactName}
                    profileImageUrl={person?.avatarUrl}
                    size="default"
                  />
                  {person?.company && (
                    <CompanyMonogramBadge company={person.company} className="absolute -right-0.5 -bottom-0.5 size-3.5 text-[0.5rem]" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ink">{c.contactName}</p>
                  <p className="truncate text-xs text-muted-foreground">{c.label}</p>
                </div>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** What autopilot scheduled this week, each with an Undo that removes the follow-up it set. */
function AutopilotDid({
  items,
  peopleById,
}: {
  items: RadarAutopilotItem[];
  peopleById: Map<string, { avatarUrl: string | null; company: string | null }>;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const undo = (id: string) =>
    start(async () => {
      try {
        const result = await undoAutopilot(id);
        if (result.ok) toast.success(result.message ?? "Follow-up removed");
        else toast.error(result.message);
        router.refresh();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t undo that — try again?"));
      }
    });
  return (
    <section
      id="radar-autopilot"
      aria-labelledby="radar-autopilot-heading"
      className="scroll-mt-28 rounded-xl border border-border/60 bg-card px-3.5 py-3"
    >
      <h2
        id="radar-autopilot-heading"
        className="flex items-center justify-between text-xs font-semibold tracking-wide text-muted-foreground uppercase"
      >
        <span className="flex items-center gap-1.5">
          <Wand2 className="size-3.5 text-primary" aria-hidden />
          Autopilot did this
        </span>
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground tabular-nums">
          {items.length}
        </span>
      </h2>
      <ul className="mt-2 space-y-1.5">
        {items.map((a) => {
          const person = peopleById.get(a.contactId);
          return (
            <li key={a.id} className="flex items-center gap-2.5 text-sm">
              <ContactAvatar
                contactId={a.contactId}
                fullName={a.contactName}
                profileImageUrl={person?.avatarUrl}
                size="default"
                className="shrink-0"
              />
              <div className="min-w-0 flex-1" suppressHydrationWarning>
                <Link href={`/contacts/${a.contactId}`} className="block truncate font-medium text-ink hover:text-primary hover:underline">
                  {a.contactName}
                </Link>
                <p className="truncate text-xs text-muted-foreground">
                  Follow-up set{a.dueDate ? ` · ${formatDay(a.dueDate)}` : ""}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 shrink-0 px-2 text-xs active:scale-[0.97]"
                disabled={pending}
                aria-label={`Undo the follow-up with ${a.contactName}`}
                onClick={() => undo(a.id)}
              >
                Undo
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** One card at a time across both people and opportunity finds. `j`/`k` move instantly; the card answers `s`, `d`, `z`, `x`. */
function FocusDeck({
  items,
  index,
  setIndex,
  aiAvailable,
}: {
  items: DeckItem[];
  index: number;
  setIndex: (i: number) => void;
  aiAvailable: boolean;
}) {
  const count = items.length;
  const at = Math.min(index, count - 1);
  const current = items[at];
  const inToday = current.bucket === "today";
  const heading = inToday
    ? "Today"
    : current.kind === "rec"
      ? LANE_TITLES[LANE_OF_KIND[current.rec.kind]]
      : LANE_TITLES.opportunities;
  const move = (delta: number) => setIndex(Math.max(0, Math.min(count - 1, at + delta)));

  useRadarKeys(true, (command) => {
    if (command === "next") move(1);
    else if (command === "prev") move(-1);
  });

  return (
    <section aria-labelledby="radar-focus" className="space-y-3">
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 id="radar-focus" className="text-lg font-medium tracking-[-0.015em] text-ink">
              {heading}
            </h2>
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
              {at + 1} of {count}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="size-8 active:scale-[0.95]"
              disabled={at === 0}
              aria-label="Previous card"
              onClick={() => move(-1)}
            >
              <ChevronLeft className="size-4" aria-hidden />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="size-8 active:scale-[0.95]"
              disabled={at >= count - 1}
              aria-label="Next card"
              onClick={() => move(1)}
            >
              <ChevronRight className="size-4" aria-hidden />
            </Button>
          </div>
        </div>
        <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
          <div
            className="h-full w-full origin-left rounded-full bg-primary transition-transform duration-base ease-house motion-reduce:transition-none"
            style={{ transform: `scaleX(${(at + 1) / Math.max(1, count)})` }}
          />
        </div>
      </div>

      <div>
        {current.kind === "rec" ? (
          <RecommendationCard key={current.id} rec={current.rec} aiAvailable={aiAvailable} showAiPrompt={inToday} shortcuts priority={inToday} />
        ) : (
          <OpportunityCard key={current.id} find={current.find} />
        )}
        {count > 1 && <div aria-hidden className="pointer-events-none mx-3 -mt-1 h-2 rounded-b-xl border-x border-b border-border/50 bg-card/65" />}
        {count > 2 && <div aria-hidden className="pointer-events-none mx-6 h-1.5 rounded-b-xl border-x border-b border-border/40 bg-card/40" />}
      </div>

      {current.kind === "rec" && (
        <p className="hidden text-xs text-muted-foreground lg:hidden pointer-fine:block">
          {RADAR_SHORTCUTS.map((s, i) => (
            <span key={s.label}>
              {i > 0 ? " · " : ""}
              {s.keys.map((k, j) => (
                <span key={k}>
                  {j > 0 ? "/" : ""}
                  <kbd className="rounded border border-border/70 bg-muted px-1 font-mono text-2xs text-ink">{k}</kbd>
                </span>
              ))}{" "}
              {s.label}
            </span>
          ))}
        </p>
      )}
    </section>
  );
}

/** 30-day momentum strip showing outcomes produced by acting on Radar. */
function MomentumStrip({ momentum }: { momentum: RadarMomentumStats }) {
  const total =
    momentum.conversationsSparked +
    momentum.introsMade +
    momentum.opportunitiesSaved +
    momentum.loopsClosed;
  if (total === 0) return null;
  const cells = [
    { label: "Conversations sparked", value: momentum.conversationsSparked },
    { label: "Intros & asks", value: momentum.introsMade },
    { label: "Opportunities saved", value: momentum.opportunitiesSaved },
    { label: "Loops closed", value: momentum.loopsClosed },
  ];
  return (
    <div className="grid grid-cols-2 gap-2 rounded-xl border border-border/55 bg-card px-3.5 py-2.5 sm:grid-cols-4">
      {cells.map((cell) => (
        <div key={cell.label} className="min-w-0">
          <p className="truncate text-2xs font-medium text-muted-foreground uppercase">{cell.label}</p>
          <p className="font-[family-name:var(--font-display)] text-lg font-semibold text-ink tabular-nums">{cell.value}</p>
        </div>
      ))}
    </div>
  );
}

/** Today's moments first, then each lane in order; within a group, the store's order (best first). */
function planOrder(recs: readonly RecommendationCardData[]): RecommendationCardData[] {
  const today = recs.filter((r) => r.bucket === "today");
  return [...today, ...RADAR_LANES.flatMap((lane) => recs.filter((r) => r.bucket !== "today" && LANE_OF_KIND[r.kind] === lane))];
}

type ListFilter = "all" | "today" | RadarLane;

function ListView({
  recommendations,
  opportunities,
  aiAvailable,
}: {
  recommendations: RecommendationCardData[];
  opportunities: OpportunityView[];
  aiAvailable: boolean;
}) {
  const [filter, setFilter] = useState<ListFilter>("all");
  const todayRecs = recommendations.filter((r) => r.bucket === "today");
  const todayOpps = opportunities.filter((o) => o.bucket === "today");
  const restRecs = recommendations.filter((r) => r.bucket !== "today");
  const restOpps = opportunities.filter((o) => o.bucket !== "today");

  const todayCount = todayRecs.length + todayOpps.length;
  const counts: Record<ListFilter, number> = {
    all: recommendations.length + opportunities.length,
    today: todayCount,
    opportunities: restRecs.filter((r) => LANE_OF_KIND[r.kind] === "opportunities").length + restOpps.length,
    connect: restRecs.filter((r) => LANE_OF_KIND[r.kind] === "connect").length,
    follow_up: restRecs.filter((r) => LANE_OF_KIND[r.kind] === "follow_up").length,
  };

  const tabs: Array<{ id: ListFilter; label: string }> = [
    { id: "all", label: "All" },
    ...(todayCount > 0 ? [{ id: "today" as const, label: "Act now" }] : []),
    ...RADAR_LANES.map((lane): { id: ListFilter; label: string } => ({ id: lane, label: LANE_TITLES[lane] })).filter((t) => counts[t.id] > 0),
  ];

  const showToday = (filter === "all" || filter === "today") && todayCount > 0;
  const visibleLanes =
    filter === "today" ? [] : filter === "all" ? RADAR_LANES : RADAR_LANES.filter((l) => l === filter);

  return (
    <div className="space-y-6">
      {tabs.length > 2 && (
        <div role="tablist" aria-label="Filter Radar list" className="flex flex-wrap items-center gap-1.5">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={filter === tab.id}
              onClick={() => setFilter(tab.id)}
              className={cn(
                "tap-target inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium tabular-nums transition-[color,background-color,border-color,transform] duration-fast ease-house active:scale-[0.97]",
                filter === tab.id
                  ? "bg-ink text-background"
                  : "border border-border/60 bg-card text-muted-foreground [@media(hover:hover)]:hover:bg-muted [@media(hover:hover)]:hover:text-ink"
              )}
            >
              <span>{tab.label}</span>
              <span className="opacity-70">{counts[tab.id]}</span>
            </button>
          ))}
        </div>
      )}
      {showToday && (
        <section
          id="radar-today-section"
          aria-labelledby="radar-today"
          className="scroll-mt-28 rounded-2xl border border-warning/25 bg-warning-surface/35 p-3.5 sm:p-4 dark:border-gold/25 dark:bg-card/50"
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 id="radar-today" className="flex items-center gap-2 text-sm font-semibold text-ink">
              <Clock className="size-4 text-warning dark:text-gold" aria-hidden />
              Today
              <span className="text-xs font-normal text-muted-foreground tabular-nums">
                {todayCount} {todayCount === 1 ? "thing that won’t keep" : "things that won’t keep"}
              </span>
            </h2>
            <span className="text-xs text-muted-foreground">Highest urgency</span>
          </div>
          {/* No parent space-y: each card folds its own inner pb-3 cleanly. */}
          <div>
            {todayRecs.map((rec) => (
              <RecommendationCard key={rec.id} rec={rec} aiAvailable={aiAvailable} showAiPrompt priority collapseGap />
            ))}
            {todayOpps.map((find) => (
              <OpportunityCard key={find.id} find={find} collapseGap />
            ))}
          </div>
        </section>
      )}
      {visibleLanes.map((lane) => {
        const items = restRecs.filter((r) => LANE_OF_KIND[r.kind] === lane);
        const finds = lane === "opportunities" ? restOpps : [];
        if (items.length === 0 && finds.length === 0) return null;
        const meta = LANE_ICON_META[lane];
        const LaneIcon = meta.icon;
        return (
          <section key={lane} id={`radar-lane-section-${lane}`} aria-labelledby={`radar-lane-${lane}`} className="scroll-mt-28">
            <div className="mb-3 flex items-center gap-2.5">
              <span className={cn("flex size-6 items-center justify-center rounded-md", meta.className)} aria-hidden>
                <LaneIcon className="size-3.5" />
              </span>
              <h2 id={`radar-lane-${lane}`} className="text-lg font-medium tracking-[-0.015em] text-ink">
                {LANE_TITLES[lane]}
              </h2>
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
                {items.length + finds.length}
              </span>
              <span className="h-px flex-1 bg-border/70" aria-hidden />
            </div>
            <div>
              {items.map((rec) => (
                <RecommendationCard key={rec.id} rec={rec} aiAvailable={aiAvailable} showAiPrompt={false} collapseGap />
              ))}
              <Finds opportunities={finds} collapseGap />
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** Open web & graph opportunity finds. */
function Finds({ opportunities, collapseGap = false }: { opportunities: OpportunityView[]; collapseGap?: boolean }) {
  if (opportunities.length === 0) return null;
  return (
    <>
      {opportunities.map((find) => (
        <OpportunityCard key={find.id} find={find} collapseGap={collapseGap} />
      ))}
    </>
  );
}

/**
 * Shown when the week is thin. Radar only suggests what it can prove, so a quiet week usually
 * means it is missing something only the person can give it.
 */
function HelpRadar({ coldStart }: { coldStart: RadarColdStart }) {
  const steps = [
    { done: coldStart.closePeople >= 3, label: "Rate who’s close to you", href: "/contacts", cta: "Contacts" },
    { done: coldStart.hasCity, label: "Set your city, for events near you", href: "/settings#settings-profile", cta: "Settings" },
    { done: coldStart.goals > 0, label: "Add a goal, for people and programs to look for", href: "/settings#settings-goals", cta: "Goals" },
    { done: coldStart.recentNotes, label: "Log notes after you meet someone", href: "/capture", cta: "Capture" },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  if (doneCount === steps.length) return null;
  return (
    <section aria-labelledby="radar-help" className="rounded-2xl border border-dashed border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="radar-help" className="text-sm font-semibold text-ink">
            Help Radar find more
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">Radar only suggests what it can prove, so it needs a few things from you.</p>
        </div>
        <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary tabular-nums">
          {doneCount} of {steps.length} ready
        </span>
      </div>
      <ul className="mt-3.5 grid gap-2 sm:grid-cols-2">
        {steps.map((step) => (
          <li
            key={step.label}
            className={cn(
              "flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-xs",
              step.done ? "border-border/60 bg-muted/35" : "border-border/70 bg-background"
            )}
          >
            {step.done ? (
              <CircleCheck className="size-4 shrink-0 text-success" aria-label="Done" />
            ) : (
              <Circle className="size-4 shrink-0 text-muted-foreground" aria-label="To do" />
            )}
            <span className={cn("min-w-0 flex-1", step.done && "text-muted-foreground line-through")}>{step.label}</span>
            {!step.done && (
              <Link href={step.href} className="shrink-0 font-medium text-primary hover:underline">
                {step.cta}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function EmptyState({
  hasContacts,
  ranOnce,
  nextRunAt,
  justCleared,
}: {
  hasContacts: boolean;
  ranOnce: boolean;
  nextRunAt: string | null;
  /** The last card of the week was settled on this visit: one radar sweep lands on a check. */
  justCleared: boolean;
}) {
  if (!hasContacts) {
    return (
      <div className="rounded-2xl border border-dashed border-border bg-card px-6 py-10 text-center">
        <OrbitArt name="dish" size={64} className="mx-auto mb-3 block" />
        <p className="font-[family-name:var(--font-display)] text-xl text-ink">Radar needs people to look at</p>
        <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
          Add a few contacts or import your LinkedIn connections, and Radar will start suggesting who to reach out to.
        </p>
        <Link href="/imports" className={cn(buttonVariants({ variant: "default", size: "sm" }), "mt-4 active:scale-[0.97]")}>
          Import your network
        </Link>
      </div>
    );
  }
  const next = nextRunAt ? new Date(nextRunAt) : null;
  return (
    <div className={cn("rounded-2xl border border-border/60 bg-card px-6 py-10 text-center", justCleared && "reveal-mount")}>
      <span className="relative mx-auto mb-3 block size-16">
        <OrbitArt name="dish" size={64} />
        {justCleared && <SuccessCheck className="absolute -right-1 -bottom-1 size-5" delayMs={1250} />}
      </span>
      <p className="font-[family-name:var(--font-display)] text-xl text-ink">{ranOnce ? "All clear" : "Nothing yet"}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground" suppressHydrationWarning>
        {ranOnce
          ? `Nobody needs you right now. Radar checks again ${next ? formatDistanceToNow(next, { addSuffix: true }) : "tonight"}, and anything new will show up here.`
          : "Radar hasn’t found anyone to suggest yet. It checks your network every night."}
      </p>
    </div>
  );
}

const BUILD_STEPS = ["Reading your notes", "Checking who’s moved", "Finding openings", "Picking who matters this week"];
/** Rechecks this often while the first plan builds, and stops after BUILD_POLL_MAX tries (~60s). */
const BUILD_POLL_MS = 5_000;
const BUILD_POLL_MAX = 12;

/**
 * Right after "Turn on Radar": the first plan is building in the background
 * (`turnOnRadar`'s `after()`). Rotates honest step copy and re-reads the page until the run lands.
 */
function BuildingFirstPlan() {
  const router = useRouter();
  const [step, setStep] = useState(0);
  useEffect(() => {
    let n = 0;
    const id = window.setInterval(() => {
      n += 1;
      setStep((s) => (s + 1) % BUILD_STEPS.length);
      router.refresh();
      if (n >= BUILD_POLL_MAX) window.clearInterval(id);
    }, BUILD_POLL_MS);
    return () => window.clearInterval(id);
  }, [router]);
  return (
    <div className="rounded-2xl border border-dashed border-border bg-card px-6 py-10 text-center" role="status">
      <div className="relative mx-auto mb-5 flex size-20 items-center justify-center" aria-hidden>
        <span className="radar-ring-pulse absolute inset-0 rounded-full border-2 border-primary/50" />
        <span className="radar-ring-pulse radar-ring-pulse-delayed absolute inset-0 rounded-full border-2 border-primary/50" />
        <span className="relative flex size-11 items-center justify-center rounded-full bg-primary/12 text-primary">
          <Radar className="size-5" />
        </span>
      </div>
      <p className="font-[family-name:var(--font-display)] text-2xl tracking-[-0.02em] text-ink">Building your first plan</p>
      <p key={step} className="reveal-mount mt-1.5 text-sm text-muted-foreground">
        {BUILD_STEPS[step]}…
      </p>
    </div>
  );
}
