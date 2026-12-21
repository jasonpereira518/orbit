"use client";

import { formatDayTime } from "@/lib/dates";
import { tourAnchor } from "@/lib/tour/tour-anchors";
import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { format } from "date-fns";
import {
  BookmarkPlus,
  CalendarPlus,
  Check,
  CheckCircle2,
  Copy,
  MapPin,
  MessageSquare,
  MoreHorizontal,
  PenLine,
  Sparkles,
  Users,
} from "lucide-react";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { ClosenessTierBadge } from "@/components/dashboard/closeness-tier-badge";
import {
  FollowUpDraftSheetLazy,
  preloadFollowUpDraftSheet,
} from "@/components/follow-up/follow-up-draft-sheet-lazy";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IntentLink } from "@/components/ui/intent-link";
import { AiKeyNotice } from "@/components/ai-key-notice";
import { advanceDoubleOptInIntro, explainRecommendationAction, trackRadarOpportunity } from "@/actions/radar";
import { friendlyError } from "@/lib/errors";
import { aiDenialFromMessage } from "@/lib/ai-access-copy";
import type { AiAccessDenial } from "@/lib/managed-ai-policy";
import {
  JOB_MOVE_CODE,
  KIND_LABELS,
  draftIntent,
  leadReason,
  type RadarAiNote,
  type RadarCalendarInvite,
  type RadarDraft,
  type RadarEvidence,
  type RadarPlayState,
  type RadarPlayType,
  type RadarReason,
  type RecommendationBucket,
  type RecommendationKind,
} from "@/lib/radar/types";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { bentoWellStyle, CompanyMonogramBadge, CompanyPill } from "@/components/radar/company-chip";
import { companyBrandColor } from "@/lib/company-brand";
import { KIND_ICONS, KIND_STYLES } from "@/components/radar/kind-styles";
import { DismissMenu } from "@/components/radar/dismiss-menu";
import { ProofChips } from "@/components/radar/proof-chips";
import { useRecommendationActions } from "@/components/radar/use-recommendation-actions";

/** Reasons that describe the person rather than a fact about now. Shown as quiet chips. */
const CONTEXT_CODES = new Set(["tier", "priority", "stated_close", "target_company", "goal_match", "focus_match"]);
/** Reasons that argue against the card. Kept for the score, never shown. */
const HIDDEN_CODES = new Set(["touched_recently", "dismissed_recently", "already_scheduled"]);

const TIER_SHORT = {
  inner: "Inner",
  mid: "Mid",
  outer: "Outer",
} as const;

const TIER_RING = {
  inner: "ring-2 ring-emerald-500/35",
  mid: "ring-2 ring-sky-500/30",
  outer: "ring-1 ring-border",
} as const;

export type RecommendationCardData = {
  id: string;
  contactId: string;
  kind: RecommendationKind;
  /** "today": a moment that won't keep (`week.ts`), shown in the Today strip. */
  bucket?: RecommendationBucket | null;
  score?: number;
  reasons: RadarReason[];
  evidence: RadarEvidence[];
  aiNote: RadarAiNote | null;
  /** The AI rerank's one-line "why now". Shown only when there is no fuller note. */
  aiAngle?: string | null;
  /** A message Radar wrote overnight. The sheet opens with it, no model call. */
  draft?: RadarDraft | null;
  /** Suggested calendar invite for 1-click execution */
  suggestedCalendarInvite?: RadarCalendarInvite | null;
  secondaryContactId?: string | null;
  secondaryContactName?: string | null;
  playType?: RadarPlayType | null;
  playState?: RadarPlayState | null;
  contactName: string;
  title: string | null;
  company: string | null;
  tier: "inner" | "mid" | "outer" | null;
  avatarUrl: string | null;
};

const triggerClass =
  "tap-target inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/70 bg-card px-2.5 text-xs font-medium text-ink transition-[color,background-color,border-color,translate] duration-fast ease-house active:translate-y-px disabled:opacity-50 [@media(hover:hover)]:hover:bg-muted";

/**
 * Bento-panel calendar invite body: brand-accented tear-off tile, meeting title/duration/location,
 * and interactive conflict-free slot chips. Action buttons sit in the panel footer below so every
 * card shares one clean right-column rhythm.
 */
function CalendarInviteBody({
  invite,
  brandColor,
  pending,
  selectedStart,
  onSelectStart,
}: {
  invite: RadarCalendarInvite;
  brandColor: string | null;
  pending: boolean;
  selectedStart: string;
  onSelectStart: (start: string) => void;
}) {
  const slots = invite.proposedSlots?.length
    ? invite.proposedSlots
    : [{ startTime: invite.proposedStartTime, endTime: invite.proposedStartTime, label: formatSlotShort(invite.proposedStartTime) }];
  const activeSlot = slots.find((s) => s.startTime === selectedStart) ?? slots[0];
  const activeDate = new Date(activeSlot.startTime);
  const validDate = !Number.isNaN(activeDate.getTime());

  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-2.5 pr-7">
        {validDate && (
          <div
            className="w-10 shrink-0 overflow-hidden rounded-lg border border-border/60 bg-card text-center shadow-xs tabular-nums"
            suppressHydrationWarning
          >
            <div
              style={brandColor ? { backgroundColor: brandColor } : undefined}
              className={cn(
                "py-0.5 text-[10px] leading-tight font-semibold tracking-wide uppercase",
                brandColor ? "text-white" : "bg-primary text-primary-foreground"
              )}
            >
              {format(activeDate, "EEE")}
            </div>
            <div className="py-0.5 text-sm leading-none font-semibold text-ink">{format(activeDate, "d")}</div>
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="truncate text-xs font-semibold text-ink">{invite.title}</p>
            <span className="rounded-md bg-card/80 px-1.5 py-0.5 text-3xs font-medium text-muted-foreground tabular-nums">
              {invite.durationMinutes} min
            </span>
          </div>
          {invite.location && (
            <p className="mt-0.5 flex items-center gap-1 truncate text-xs text-muted-foreground">
              <MapPin className="size-3 shrink-0" aria-hidden />
              <span className="truncate">{invite.location}</span>
            </p>
          )}
          {!invite.location && invite.agenda && (
            <p className="mt-0.5 truncate text-xs text-muted-foreground">{invite.agenda}</p>
          )}
        </div>
      </div>

      {slots.length > 1 ? (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Conflict-free time slots">
          {slots.map((slot) => {
            const selected = slot.startTime === activeSlot.startTime;
            return (
              <button
                key={slot.startTime}
                type="button"
                aria-pressed={selected}
                disabled={pending}
                onClick={() => onSelectStart(slot.startTime)}
                className={cn(
                  "tap-target rounded-md px-2 py-1 text-xs tabular-nums transition-[color,background-color,box-shadow,translate] duration-fast ease-house active:translate-y-px disabled:opacity-50",
                  selected
                    ? "bg-card font-semibold text-primary shadow-xs ring-1 ring-primary/45 dark:bg-primary/20 dark:ring-primary/55"
                    : "bg-card/65 text-muted-foreground [@media(hover:hover)]:hover:bg-card [@media(hover:hover)]:hover:text-ink"
                )}
              >
                {slot.label}
              </button>
            );
          })}
        </div>
      ) : (
        <p className="text-xs font-medium text-primary tabular-nums" suppressHydrationWarning>
          {activeSlot.label}
        </p>
      )}
    </div>
  );
}

/** Compact meeting prep calendar badge inside the right bento action panel. */
function MeetingPrepBody({
  evidence,
  brandColor,
}: {
  evidence: readonly RadarEvidence[];
  brandColor: string | null;
}) {
  const upcoming = evidence.find((e) => e.proof?.type === "record" && e.proof.table === "events" && e.at);
  if (!upcoming?.at) return null;
  const date = new Date(upcoming.at);
  if (Number.isNaN(date.getTime())) return null;
  return (
    <div className="flex items-center gap-2.5 pr-7" suppressHydrationWarning>
      <div className="w-10 shrink-0 overflow-hidden rounded-lg border border-border/60 bg-card text-center shadow-xs tabular-nums">
        <div
          style={brandColor ? { backgroundColor: brandColor } : undefined}
          className={cn(
            "py-0.5 text-[10px] leading-tight font-semibold uppercase",
            brandColor ? "text-white" : "bg-info text-white"
          )}
        >
          {format(date, "EEE")}
        </div>
        <div className="py-0.5 text-sm leading-none font-semibold text-ink">{format(date, "d")}</div>
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-semibold text-ink">{upcoming.label}</p>
        <p className="truncate text-xs text-muted-foreground tabular-nums">{formatDayTime(date)}</p>
      </div>
    </div>
  );
}

export function RecommendationCard({
  rec,
  aiAvailable,
  showAiPrompt,
  priority = false,
  collapseGap = false,
}: {
  rec: RecommendationCardData;
  aiAvailable: boolean;
  /** Only Today's cards invite writing a why; the rest stay quiet. */
  showAiPrompt: boolean;
  /** Highlights Today's cards with a calm left-edge priority accent. */
  priority?: boolean;
  /** Adds inner `pb-3` so ListView stacks fold both height and vertical gap cleanly. */
  collapseGap?: boolean;
}) {
  const router = useRouter();
  const actions = useRecommendationActions(rec);
  const { draftOpen, setDraftOpen } = actions;
  const [writing, start] = useTransition();
  const [playPending, startPlay] = useTransition();
  const pending = actions.pending || writing || playPending;
  const [note, setNote] = useState<{ why: string; opener: string; nextStep?: string; talkingPoints?: string[] } | null>(rec.aiNote);
  const [playStep, setPlayStep] = useState<RadarPlayState["step"] | undefined>(rec.playState?.step);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);
  // Kept with the `aiAvailable` it was seen under, so the notice resets when access changes
  // (a key added, credits refilled) without a setState in an effect.
  const [refusal, setRefusal] = useState<{ reason: AiAccessDenial; aiAvailable: boolean } | null>(null);
  const denial = refusal && refusal.aiAvailable === aiAvailable ? refusal.reason : null;

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    };
  }, []);

  const facts = rec.reasons.filter((r) => r.points > 0 && !CONTEXT_CODES.has(r.code) && !HIDDEN_CODES.has(r.code));
  const context = rec.reasons.filter((r) => CONTEXT_CODES.has(r.code));
  const also = rec.reasons.filter((r) => r.code.startsWith("also:"));
  const lead = facts[0];
  const congrats = lead?.code === JOB_MOVE_CODE;
  const draftLabel = rec.draft ? "Review draft" : congrats ? "Congratulate" : rec.kind === "introduce" ? "Draft intro" : "Draft message";
  const KindIcon = KIND_ICONS[rec.kind];
  const hasCalInvite = Boolean(rec.suggestedCalendarInvite);
  const brandColor = companyBrandColor(rec.company);
  const calSlots = rec.suggestedCalendarInvite?.proposedSlots?.length
    ? rec.suggestedCalendarInvite.proposedSlots
    : rec.suggestedCalendarInvite
      ? [{ startTime: rec.suggestedCalendarInvite.proposedStartTime, endTime: rec.suggestedCalendarInvite.proposedStartTime, label: formatSlotShort(rec.suggestedCalendarInvite.proposedStartTime) }]
      : [];
  const [selectedStart, setSelectedStart] = useState<string>(calSlots[0]?.startTime ?? "");
  const activeCalSlot = calSlots.find((s) => s.startTime === selectedStart) ?? calSlots[0];
  const hasPrepEvent =
    rec.kind === "prep" &&
    !hasCalInvite &&
    rec.evidence.some((e) => e.proof?.type === "record" && e.proof.table === "events" && e.at);

  const writeWhy = () =>
    start(async () => {
      try {
        const result = await explainRecommendationAction(rec.id);
        if (!result.ok) {
          const d = aiDenialFromMessage(result.message);
          if (d) setRefusal({ reason: d, aiAvailable });
          else toast.error(result.message);
          return;
        }
        setRefusal(null);
        if (result.why || result.opener) setNote({ why: result.why ?? "", opener: result.opener ?? "" });
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t write that just now — try again?"));
      }
    });

  const copyOpener = (text: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
        if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
        copyTimer.current = window.setTimeout(() => setCopied(false), 1500);
        toast.success("Opener copied");
      },
      () => toast.error("Couldn’t copy that — select it instead")
    );
  };

  const schedule = actions.schedule;
  const firstName = rec.contactName.split(/\s+/)[0] || rec.contactName;
  const secondaryFirst = rec.secondaryContactName?.split(/\s+/)[0] || rec.secondaryContactName;
  const isDoubleOptIn = rec.playType === "double_opt_in_intro" && Boolean(rec.secondaryContactName);

  const advancePlay = (next: RadarPlayState["step"]) =>
    startPlay(async () => {
      try {
        const res = await advanceDoubleOptInIntro(rec.id, next);
        if (!res.ok) {
          toast.error(res.error);
          return;
        }
        setPlayStep(next);
        toast.success(
          next === "awaiting_opt_in"
            ? "Marked awaiting reply — 4-day follow-up set"
            : next === "completed"
              ? "Intro completed"
              : "Intro step updated"
        );
        router.refresh();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t update intro step — try again?"));
      }
    });

  const trackOpportunity = () =>
    startPlay(async () => {
      try {
        const res = await trackRadarOpportunity({ source: "recommendation", id: rec.id });
        if (!res.ok) {
          toast.error(res.error);
          return;
        }
        if (res.message) toast.success(res.message);
        router.refresh();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t track opportunity — try again?"));
      }
    });

  const askOrbitPrompt = encodeURIComponent(
    `Help me prepare for reaching out to ${rec.contactName}${rec.company ? ` (${rec.company})` : ""} about: ${rec.aiAngle ?? lead?.label ?? KIND_LABELS[rec.kind]}`
  );

  return (
    <div
      id={`radar-card-${rec.id}`}
      className={cn(
        "grid scroll-mt-28 transition-[grid-template-rows,opacity] duration-slow ease-house motion-reduce:transition-none",
        actions.collapsed ? "pointer-events-none grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100"
      )}
    >
      <div className={cn("min-h-0 overflow-hidden", collapseGap && "pb-3")}>
        <article
          className="panel relative overflow-hidden transition-[border-color,box-shadow] duration-fast ease-house [@media(hover:hover)]:hover:border-border [@media(hover:hover)]:hover:shadow-md"
          data-recommendation-id={rec.id}
        >
          {priority && (
            <span
              aria-hidden
              className="pointer-events-none absolute top-4 bottom-4 left-0 z-10 w-[3px] rounded-r-full bg-warning dark:bg-gold"
            />
          )}
          <div className="absolute top-2.5 right-2.5 z-10">
            <DismissMenu
              label={`Dismiss the suggestion about ${rec.contactName}`}
              disabled={pending}
              onDismiss={(reason) => actions.dismiss(reason)}
            />
          </div>

          <div className="grid md:grid-cols-[minmax(0,1.32fr)_minmax(272px,1fr)]">
            {/* Left column: Story, person identity, context & proof */}
            <div className="min-w-0 p-4 pr-10 md:pr-4">
              <div className="flex items-start gap-3">
                <div className="relative shrink-0">
                  <ContactAvatar
                    contactId={rec.contactId}
                    fullName={rec.contactName}
                    profileImageUrl={rec.avatarUrl}
                    size="lg"
                    className={cn("size-10.5 sm:size-11", rec.tier ? TIER_RING[rec.tier] : undefined)}
                  />
                  {rec.company && <CompanyMonogramBadge company={rec.company} className="absolute -right-0.5 -bottom-0.5" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <IntentLink href={`/contacts/${rec.contactId}`} className="text-sm font-semibold text-primary hover:underline">
                      {rec.contactName}
                    </IntentLink>
                    {rec.tier && (
                      <span className="inline-flex items-center gap-1 text-2xs font-medium text-muted-foreground">
                        <ClosenessTierBadge tier={rec.tier} dotOnly />
                        {TIER_SHORT[rec.tier]}
                      </span>
                    )}
                    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-3xs font-medium tracking-wide uppercase", KIND_STYLES[rec.kind])}>
                      <KindIcon className="size-3 shrink-0" aria-hidden />
                      {KIND_LABELS[rec.kind]}
                    </span>
                    {rec.draft && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-3xs font-medium tracking-wide text-primary uppercase">
                        <PenLine className="size-2.5 shrink-0" aria-hidden />
                        Draft ready
                      </span>
                    )}
                    {rec.secondaryContactName && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-3xs font-medium tracking-wide text-primary uppercase">
                        <Users className="size-3" aria-hidden />
                        {rec.secondaryContactId ? (
                          <IntentLink href={`/contacts/${rec.secondaryContactId}`} className="hover:underline">
                            Pair: {rec.secondaryContactName}
                          </IntentLink>
                        ) : (
                          <span>Pair: {rec.secondaryContactName}</span>
                        )}
                      </span>
                    )}
                  </div>

                  {(rec.title || rec.company) && (
                    <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
                      {rec.title && <span>{rec.title}</span>}
                      {rec.title && rec.company && <span aria-hidden>·</span>}
                      {rec.company && <CompanyPill company={rec.company} />}
                    </div>
                  )}
                </div>
              </div>

              {lead && (
                <p className="mt-2.5 text-[0.9375rem] leading-[1.35] font-medium tracking-[-0.01em] text-ink">
                  {lead.label}
                </p>
              )}
              {facts.slice(1, 3).map((r) => (
                <p key={r.code} className="mt-1 text-[0.8125rem] leading-relaxed text-muted-foreground">
                  {r.label}
                </p>
              ))}
              {also.map((r) => (
                <p key={r.code} className="mt-0.5 text-xs text-muted-foreground">
                  Also: {r.label}
                </p>
              ))}

              {(context.length > 0 || rec.evidence.length > 0) && (
                <div className="mt-2">
                  {context.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {context.map((r) => (
                        <span key={r.code} className="rounded-md bg-muted/65 px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                          {r.label}
                        </span>
                      ))}
                    </div>
                  )}
                  <ProofChips evidence={rec.evidence} />
                </div>
              )}

              {!(note && (note.why || note.opener)) && rec.aiAngle && (
                <p className="mt-2.5 flex gap-1.5 text-xs leading-relaxed text-ink/80">
                  <Sparkles className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
                  {rec.aiAngle}
                </p>
              )}

              {note?.why && (
                <p className="mt-2.5 flex gap-1.5 text-xs leading-relaxed text-ink/85">
                  <Sparkles className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
                  <span>{note.why}</span>
                </p>
              )}
              {note?.nextStep && (
                <p className="mt-1 text-xs font-medium text-ink/85">
                  Next step: <span className="font-normal text-muted-foreground">{note.nextStep}</span>
                </p>
              )}
              {note?.talkingPoints && note.talkingPoints.length > 0 && (
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
                  {note.talkingPoints.map((tp) => (
                    <li key={tp}>{tp}</li>
                  ))}
                </ul>
              )}

              {!note?.why && !note?.opener && showAiPrompt ? (
                denial ? (
                  <div className="mt-2.5">
                    <AiKeyNotice feature="draft" reason={denial} compact />
                  </div>
                ) : aiAvailable ? (
                  <button
                    type="button"
                    onClick={writeWhy}
                    disabled={pending}
                    className="mt-2.5 inline-flex items-center gap-1 text-xs font-medium text-primary transition-opacity hover:underline disabled:opacity-50"
                  >
                    <Sparkles className="size-3" aria-hidden />
                    Write a one-line why and an opener
                  </button>
                ) : null
              ) : null}

              {isDoubleOptIn && (
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5 rounded-lg border border-primary/25 bg-primary/5 px-2.5 py-2 text-xs">
                  <span className="font-medium text-primary">Double opt-in play</span>
                  <span className="text-muted-foreground">·</span>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => advancePlay("draft_opt_in")}
                    className={cn(
                      "rounded px-2 py-0.5 transition-[color,background-color,transform] duration-fast ease-house active:scale-[0.97]",
                      !playStep || playStep === "draft_opt_in"
                        ? "bg-primary/10 font-medium text-primary"
                        : "text-muted-foreground hover:text-ink"
                    )}
                  >
                    1. Ask {firstName}
                  </button>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => advancePlay("awaiting_opt_in")}
                    className={cn(
                      "rounded px-2 py-0.5 transition-[color,background-color,transform] duration-fast ease-house active:scale-[0.97]",
                      playStep === "awaiting_opt_in"
                        ? "bg-primary/10 font-medium text-primary"
                        : "text-muted-foreground hover:text-ink"
                    )}
                  >
                    2. Awaiting reply
                  </button>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => advancePlay("draft_intro")}
                    className={cn(
                      "rounded px-2 py-0.5 transition-[color,background-color,transform] duration-fast ease-house active:scale-[0.97]",
                      playStep === "draft_intro"
                        ? "bg-primary/10 font-medium text-primary"
                        : "text-muted-foreground hover:text-ink"
                    )}
                  >
                    3. Intro {secondaryFirst}
                  </button>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => advancePlay("completed")}
                    className={cn(
                      "inline-flex items-center gap-1 rounded px-2 py-0.5 transition-[color,background-color,transform] duration-fast ease-house active:scale-[0.97]",
                      playStep === "completed"
                        ? "bg-success/15 font-medium text-success"
                        : "text-muted-foreground hover:text-ink"
                    )}
                  >
                    <CheckCircle2 className="size-3" aria-hidden />
                    4. Done
                  </button>
                </div>
              )}
            </div>

            {/* Right column: Bento company-tinted visual action panel */}
            <div
              style={bentoWellStyle(brandColor)}
              className={cn(
                "flex min-w-0 flex-col justify-between gap-3 border-t border-border/50 p-4 md:border-t-0 md:border-l",
                !brandColor && "bg-muted/35"
              )}
            >
              <div className="min-w-0">
                {rec.suggestedCalendarInvite ? (
                  <CalendarInviteBody
                    invite={rec.suggestedCalendarInvite}
                    brandColor={brandColor}
                    pending={pending}
                    selectedStart={selectedStart}
                    onSelectStart={setSelectedStart}
                  />
                ) : hasPrepEvent ? (
                  <MeetingPrepBody evidence={rec.evidence} brandColor={brandColor} />
                ) : note?.opener ? (
                  <div className="flex items-start justify-between gap-2 pr-7">
                    <p className="text-xs leading-relaxed text-ink/85 italic">“{note.opener}”</p>
                    <button
                      type="button"
                      aria-label={`Copy opener for ${rec.contactName}`}
                      title={copied ? "Copied" : "Copy opener"}
                      className="tap-target inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-card/70 text-muted-foreground transition-[color,background-color,translate] duration-fast ease-house active:translate-y-px [@media(hover:hover)]:hover:bg-card [@media(hover:hover)]:hover:text-ink"
                      onClick={() => copyOpener(note.opener)}
                    >
                      {copied ? (
                        <Check className="size-3.5 text-success" aria-hidden />
                      ) : (
                        <Copy className="size-3.5" aria-hidden />
                      )}
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2.5 pr-7">
                    <div
                      style={brandColor ? { backgroundColor: `color-mix(in oklab, ${brandColor} 16%, transparent)`, color: brandColor } : undefined}
                      className={cn(
                        "flex size-9 shrink-0 items-center justify-center rounded-xl",
                        !brandColor && "bg-card/85 text-primary"
                      )}
                      aria-hidden
                    >
                      <KindIcon className="size-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-ink">
                        {rec.draft ? "Draft ready to review" : isDoubleOptIn ? "Double opt-in intro" : KIND_LABELS[rec.kind]}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {rec.draft
                          ? "Edit and send whenever you’re ready"
                          : isDoubleOptIn && rec.secondaryContactName
                            ? `Pair ${firstName} & ${secondaryFirst}`
                            : rec.company
                              ? `${rec.company} · ${TIER_SHORT[rec.tier ?? "mid"]} orbit`
                              : "Pick a next step below"}
                      </p>
                    </div>
                  </div>
                )}

                {(rec.suggestedCalendarInvite || hasPrepEvent) && note?.opener && (
                  <div className="mt-2.5 flex items-start justify-between gap-2 border-t border-border/40 pt-2">
                    <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground italic">“{note.opener}”</p>
                    <button
                      type="button"
                      aria-label={`Copy opener for ${rec.contactName}`}
                      title={copied ? "Copied" : "Copy opener"}
                      className="tap-target inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-card/70 text-muted-foreground transition-[color,background-color,translate] duration-fast ease-house active:translate-y-px [@media(hover:hover)]:hover:bg-card [@media(hover:hover)]:hover:text-ink"
                      onClick={() => copyOpener(note.opener)}
                    >
                      {copied ? (
                        <Check className="size-3 text-success" aria-hidden />
                      ) : (
                        <Copy className="size-3" aria-hidden />
                      )}
                    </button>
                  </div>
                )}
              </div>

              <div className="space-y-1.5 border-t border-border/40 pt-2.5">
                <div className="flex flex-wrap items-center gap-1.5 pointer-coarse:gap-2">
                  {rec.suggestedCalendarInvite && activeCalSlot && (
                    <Button
                      type="button"
                      size="sm"
                      variant="default"
                      className="h-8 gap-1.5"
                      disabled={pending}
                      onClick={() => actions.confirmInvite({ startTime: activeCalSlot.startTime })}
                      title={`Send calendar invite for ${activeCalSlot.label}`}
                    >
                      <CalendarPlus className="size-3.5" aria-hidden />
                      Send invite
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant={hasCalInvite ? "outline" : "default"}
                    {...tourAnchor("radar.draft")}
                    className={cn("h-8", hasCalInvite && "bg-card/85")}
                    disabled={pending}
                    onPointerEnter={preloadFollowUpDraftSheet}
                    onFocus={preloadFollowUpDraftSheet}
                    onClick={() => setDraftOpen(true)}
                  >
                    <PenLine className="size-3.5" aria-hidden />
                    {draftLabel}
                  </Button>
                  {!hasCalInvite && (
                    <DropdownMenu>
                      <DropdownMenuTrigger className={cn(triggerClass, "bg-card/85")} disabled={pending} aria-label={`Schedule a follow-up with ${rec.contactName}`}>
                        <CalendarPlus className="size-3.5" aria-hidden />
                        Schedule
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" className="w-44">
                        <DropdownMenuLabel>Follow up in</DropdownMenuLabel>
                        <DropdownMenuItem onClick={() => schedule(3)}>3 days</DropdownMenuItem>
                        <DropdownMenuItem onClick={() => schedule(7)}>1 week</DropdownMenuItem>
                        <DropdownMenuItem onClick={() => schedule(14)}>2 weeks</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
                <div className="flex items-center justify-between gap-1">
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      aria-label={`Snooze ${rec.contactName}`}
                      title="Snooze"
                      disabled={pending}
                      className="tap-target -ml-1.5 inline-flex h-7 items-center rounded-md px-1.5 text-xs font-medium text-muted-foreground transition-[color,background-color,translate] duration-fast ease-house active:translate-y-px [@media(hover:hover)]:hover:bg-card/70 [@media(hover:hover)]:hover:text-ink"
                    >
                      Snooze
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-40">
                      <DropdownMenuItem onClick={() => actions.snooze("1w")}>For a week</DropdownMenuItem>
                      <DropdownMenuItem onClick={() => actions.snooze("1m")}>For a month</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      aria-label={`More actions for ${rec.contactName}`}
                      title="More actions"
                      disabled={pending}
                      className="tap-target relative inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-[color,background-color,translate] duration-fast ease-house active:translate-y-px [@media(hover:hover)]:hover:bg-card/70 [@media(hover:hover)]:hover:text-ink"
                    >
                      <MoreHorizontal className="size-4" aria-hidden />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-52">
                      {hasCalInvite && (
                        <>
                          <DropdownMenuLabel>Follow up in</DropdownMenuLabel>
                          <DropdownMenuItem onClick={() => schedule(3)}>3 days</DropdownMenuItem>
                          <DropdownMenuItem onClick={() => schedule(7)}>1 week</DropdownMenuItem>
                          <DropdownMenuItem onClick={() => schedule(14)}>2 weeks</DropdownMenuItem>
                          <DropdownMenuSeparator />
                        </>
                      )}
                      <DropdownMenuItem render={<Link href={`/contacts/${rec.contactId}`} />}>Open contact</DropdownMenuItem>
                      <DropdownMenuItem render={<Link href={`/chat?q=${askOrbitPrompt}`} />}>
                        <MessageSquare className="size-3.5" aria-hidden />
                        Ask Orbit about this
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={trackOpportunity}>
                        <BookmarkPlus className="size-3.5" aria-hidden />
                        Track opportunity
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onClick={actions.never}>
                        Not for this person
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            </div>
          </div>
          {draftOpen && <RecommendationDraftSheet rec={rec} actions={actions} />}
        </article>
      </div>
    </div>
  );
}

function formatSlotShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "soon";
  return formatDayTime(d);
}

/**
 * The draft sheet as a card opens it: told why the card exists, so a fallback draft or a
 * Regenerate is about that and not a generic follow-up. A new job reads as a congratulation.
 * A sent email folds the card away (the send retires it server-side once it goes out), and
 * the toast's Undo brings it back.
 */
export function RecommendationDraftSheet({
  rec,
  actions,
}: {
  rec: RecommendationCardData;
  actions: ReturnType<typeof useRecommendationActions>;
}) {
  const congrats = leadReason(rec.reasons)?.code === JOB_MOVE_CODE;
  const firstName = rec.contactName.split(/\s+/)[0] || rec.contactName;
  return (
    <FollowUpDraftSheetLazy
      open={actions.draftOpen}
      onOpenChange={actions.setDraftOpen}
      contactId={rec.contactId}
      contactName={rec.contactName}
      initialDraft={rec.draft?.body}
      intent={draftIntent(rec)}
      onSent={actions.hide}
      onUndone={actions.unhide}
      {...(congrats && {
        title: `Congratulate ${firstName}`,
        description: "A short note on the new role, then send it or mark it sent.",
        subject: rec.company ? `Congrats on ${rec.company}` : "Congrats on the new role",
      })}
    />
  );
}
