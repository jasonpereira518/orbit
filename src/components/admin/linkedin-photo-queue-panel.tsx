"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import {
  CheckCircle2,
  Gauge,
  Hourglass,
  ImageOff,
  Images,
  Loader2,
  Play,
  RefreshCw,
  Square,
  Users,
} from "lucide-react";
import { AdminPanel, MetricTile } from "@/components/admin/primitives";
import { useLivePoll } from "@/components/admin/use-live-poll";
import {
  refreshAllAvatarsAction,
  startLinkedInPhotoQueueAction,
  stopLinkedInPhotoQueueAction,
} from "@/actions/admin";
import type { LinkedInPhotoQueueMetrics } from "@/lib/linkedin-photo-queue";
import { friendlyError } from "@/lib/errors";

function formatDuration(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ${min % 60} min`;
  return `${Math.round(h / 24)} days`;
}

function clock(ms: number, withDay = false): string {
  return new Date(ms).toLocaleString([], { ...(withDay ? { weekday: "short" as const } : {}), hour: "numeric", minute: "2-digit" });
}

/** Why LinkedIn said no, from `LinkedInDirectRateLimitError.status`. */
function refusal(status: number | null | undefined): string {
  if (status === 1) return "a sign-in wall";
  return status ? `HTTP ${status}` : "a cooldown";
}

const finishing = (m: LinkedInPhotoQueueMetrics) => {
  if (!m.etaMs) return "";
  if (m.etaSource === "fallback") {
    return ` At ~${m.dailyFallbackLimit}/day fallback quota, that takes ~${formatDuration(m.etaMs)}.`;
  }
  return m.finishAt ? ` At this rate it finishes around ${clock(m.finishAt, true)}.` : "";
};

function stateLine(m: LinkedInPhotoQueueMetrics): string {
  const modeLabel = m.run?.mode === "refresh" ? "Full refresh running" : "Running";
  switch (m.state) {
    case "idle":
      return "Always-on background worker starts automatically on the next 30-minute tick.";
    case "running":
      return `${modeLabel}: one person every few seconds.${finishing(m)}`;
    case "fallbacks":
      return `LinkedIn is refusing us (${refusal(m.run?.lastRefusal)}), so this runs on Unavatar (${m.unavatarLeftToday} left) and Microlink (${m.microlinkLeftToday} left) — ${m.fallbackLeftToday} total left today. LinkedIn is asked again around ${clock(m.run!.directOffUntil!)}.${finishing(m)}`;
    case "paused":
      return `Out of today’s lookups${m.run?.lastRefusal ? ` and LinkedIn is refusing us (${refusal(m.run.lastRefusal)})` : ""}. Resumes on its own around ${clock(m.run!.resumeAt!)}.`;
    case "waiting":
      return "Between steps — picks up automatically on the next tick, or press Resume now.";
    case "done":
      return m.run?.mode === "refresh"
        ? "Latest full refresh finished. Always-on background checks continue automatically."
        : "Caught up: all due LinkedIn people have been looked up. Auto-starts again when new contacts arrive.";
    case "stopped":
      return "Paused by admin. Auto-run stays off until you press Resume or Refresh all avatars.";
    case "failed":
      return `Stopped on an error: ${m.run?.error ?? "unknown"}.`;
  }
}

/**
 * Global avatar coverage & the LinkedIn photo queue (`src/lib/linkedin-photo-queue.ts`):
 * shows X / Y contacts with a real profile picture, X / Y checked in the current pass,
 * and lets an admin force a full refresh of all avatars to fetch the latest photos.
 */
export function LinkedInPhotoQueuePanel({ initial }: { initial: LinkedInPhotoQueueMetrics }) {
  const m = useLivePoll<LinkedInPhotoQueueMetrics>("/api/admin/linkedin-queue/live", initial, 5000);
  const [isPending, startTransition] = useTransition();

  const active = m.state === "running" || m.state === "fallbacks" || m.state === "paused" || m.state === "waiting";
  // A tick is mid-run in these two; Resume would only bounce off its lease.
  const working = m.state === "running" || m.state === "fallbacks";
  const found = m.run?.found ?? 0;
  const missed = m.run?.missed ?? 0;
  const kept = m.run?.kept ?? 0;
  const isRefresh = m.run?.mode === "refresh";
  const done = active || m.state === "done" ? found + missed + kept : 0;
  const runTotal = m.run && m.run.total > 0 ? Math.max(m.run.total, done + m.pending) : done + m.pending;
  const runPct = runTotal > 0 ? Math.round((done / runTotal) * 100) : 0;

  const { totalContacts, withPhoto, missingWithSource, missingWithoutSource } = m.coverage;
  const coveragePct = totalContacts > 0 ? Math.round((withPhoto / totalContacts) * 100) : 0;

  const act = (fn: () => Promise<unknown>, ok: string, fail: string) =>
    startTransition(async () => {
      try {
        const res = await fn();
        if (res && typeof res === "object" && "ok" in res && res.ok === false && "error" in res) {
          toast.error(String(res.error));
          return;
        }
        toast.success(ok);
      } catch (err) {
        toast.error(friendlyError(err, fail));
      }
    });

  return (
    <AdminPanel
      title="Avatar refresh & photo queue"
      className="mb-6"
      action={
        <div className="flex flex-wrap items-center gap-2">
          {active && (
            <button
              type="button"
              disabled={isPending}
              onClick={() => act(stopLinkedInPhotoQueueAction, "Queue stopped", "The queue didn’t stop — try again?")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border/70 px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
            >
              <Square className="size-3.5" aria-hidden />
              Stop
            </button>
          )}
          {!working && active && (
            <button
              type="button"
              disabled={isPending || !m.blobReady}
              onClick={() =>
                act(
                  startLinkedInPhotoQueueAction,
                  "Queue resumed",
                  "The queue didn’t resume — try again?"
                )
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-border/70 px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
            >
              <Play className="size-3.5 fill-current" aria-hidden />
              Resume now
            </button>
          )}
          <button
            type="button"
            disabled={isPending || !m.blobReady}
            onClick={() =>
              act(
                refreshAllAvatarsAction,
                "Full avatar refresh started in the background",
                "Couldn’t start the avatar refresh — try again?"
              )
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground shadow-sm hover:bg-primary/90 disabled:opacity-50"
          >
            {isPending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RefreshCw className="size-3.5" aria-hidden />}
            Refresh all avatars
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Always runs in the background to give every contact a profile picture: checks free sources
          (Google/Outlook contacts, Gravatar, Libravatar, Bluesky, Mastodon, GitHub, websites) and
          LinkedIn (direct, then Unavatar and Microlink while their daily allowance lasts).
          Pressing <strong className="font-medium text-foreground">Refresh all avatars</strong> resets
          cooldowns and re-checks existing non-uploaded photos for the latest one.
          {!m.blobReady && " Needs photo storage (BLOB_READ_WRITE_TOKEN) before it can start."}
        </p>

        {/* Headline coverage bar: X / Y total profile pictures filled */}
        <div className="rounded-lg border border-border/60 bg-muted/20 p-3 space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-medium text-foreground">
              <CheckCircle2 className="size-4 text-primary" aria-hidden />
              <span className="tabular-nums">
                {withPhoto.toLocaleString()} / {totalContacts.toLocaleString()} profile pictures filled
              </span>
            </div>
            <span className="text-xs font-medium tabular-nums text-muted-foreground">
              {coveragePct}% coverage · {m.autoRunEnabled ? "Always-on background" : "Auto-run paused"}
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-500"
              style={{ width: `${coveragePct}%` }}
            />
          </div>
          <p className="text-xs text-muted-foreground tabular-nums">
            {missingWithSource.toLocaleString()} missing with a lookup source ·{" "}
            {missingWithoutSource.toLocaleString()} missing with no email or profile link
          </p>
          {m.run?.lastRefusal === 999 && m.pending > 0 && (
            <p className="border-l-2 border-primary/50 pl-2 text-xs text-foreground">
              LinkedIn blocks datacenter servers (HTTP 999), so direct checks are parked for 24 h.
              For instant bulk fills, open <span className="font-medium">LinkedIn → My Network → Connections</span>{" "}
              and run <span className="font-medium">Sync connection photos</span> in the Orbit Chrome extension (zero HTTP 999, zero quota).
            </p>
          )}
        </div>

        {/* Active / latest queue pass progress */}
        <div role="status" aria-live="polite" className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            {/* Clock times are local: the server renders them in its own timezone first. */}
            <span className="text-foreground" suppressHydrationWarning>{stateLine(m)}</span>
            {(active || m.state === "done") && (
              <span className="tabular-nums text-muted-foreground">
                {done.toLocaleString()} / {runTotal.toLocaleString()} checked ({runPct}%)
              </span>
            )}
          </div>
          {(active || m.state === "done") && (
            <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
              <div className="h-full rounded-full bg-primary/70 transition-[width] duration-500" style={{ width: `${runPct}%` }} />
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <MetricTile
            label="Left"
            value={m.pending.toLocaleString()}
            hint={
              isRefresh
                ? "Remaining in this full refresh"
                : `${m.newPending.toLocaleString()} new · ${m.retryPending.toLocaleString()} retry · ${m.refreshDue.toLocaleString()} refresh`
            }
            icon={Users}
            tone={m.pending > 0 ? "accent" : "muted"}
          />
          <MetricTile label="Updated" value={found.toLocaleString()} hint="Photos added or refreshed" icon={Images} />
          <MetricTile
            label={isRefresh ? "Unchanged / none" : "No photo"}
            value={(isRefresh ? missed + kept : missed).toLocaleString()}
            hint={isRefresh ? `${kept.toLocaleString()} existing kept · ${missed.toLocaleString()} none` : "Rechecked automatically"}
            icon={ImageOff}
            tone="muted"
          />
          <MetricTile
            label="Rate"
            value={m.perHour ? `${Math.round(m.perHour).toLocaleString()}/h` : "—"}
            hint="People per hour, pauses included"
            icon={Gauge}
          />
          <MetricTile
            label="Time left"
            value={m.etaMs ? formatDuration(m.etaMs) : "—"}
            hint={
              m.etaSource === "fallback"
                ? `At ~${m.dailyFallbackLimit}/day fallback quota`
                : m.etaMs
                  ? "At the current rate"
                  : "Shown once it has run a minute"
            }
            icon={Hourglass}
          />
        </div>
      </div>
    </AdminPanel>
  );
}
