"use client";

import { formatDayTime } from "@/lib/dates";
import { useState, useTransition } from "react";
import { Calendar as CalendarIcon } from "lucide-react";
import { toast } from "@/lib/toast";
import {
  addCalendarSubscription,
  removeCalendarSubscription,
  syncCalendarSubscriptionNow,
  updateCalendarSubscription,
} from "@/actions/calendar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { friendlyError } from "@/lib/errors";
import { OrbitArt } from "@/components/brand/orbit-art";

type Sub = {
  id: string;
  label: string | null;
  icsUrl: string;
  selfEmail: string | null;
  enabled: number;
  lastSyncedAt: Date | string | null;
  lastSyncStatus: string | null;
  lastSyncError: string | null;
  lastSyncStats: {
    scanned?: number;
    matched?: number;
    created?: number;
    updated?: number;
    contactsCreated?: number;
  } | null;
};

export function CalendarSubscribePanel({
  initialSubscriptions,
}: {
  initialSubscriptions: Sub[];
}) {
  const [subs, setSubs] = useState(initialSubscriptions);
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  const [selfEmail, setSelfEmail] = useState("");
  const [pending, start] = useTransition();

  return (
    <section className="space-y-4 rounded-2xl border border-border/70 border-t-2 border-t-import-calendar/70 bg-card p-6">
      <div className="flex items-start gap-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-import-calendar/10 text-import-calendar">
          <CalendarIcon className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <h2 className="text-lg font-medium text-ink">
            Calendar subscription
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Paste a private ICS URL. For Google Calendar: Settings → Integrate
            calendar →{" "}
            <span className="text-foreground">
              Secret address in iCal format
            </span>{" "}
            (it includes <code className="text-xs">/private-…/</code>, not{" "}
            <code className="text-xs">/public/</code>). Orbit polls it, keeps
            1:1 / networking events in sync, and can create contacts for people
            it recognizes — team standups and focus blocks are ignored.
          </p>
        </div>
      </div>

      <div className="space-y-2">
        <Input
          placeholder="https://calendar.google.com/calendar/ical/…/private-…/basic.ics"
          aria-label="Private ICS URL"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <div className="grid gap-2 sm:grid-cols-2">
          <Input
            placeholder="Label (optional)"
            aria-label="Label (optional)"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
          <Input
            placeholder="Your email on this calendar (recommended)"
            aria-label="Your email on this calendar (recommended)"
            type="email"
            autoComplete="email"
            value={selfEmail}
            onChange={(e) => setSelfEmail(e.target.value)}
          />
        </div>
        <Button
          disabled={!url.trim() || pending}
          className="bg-primary text-primary-foreground hover:bg-primary/90"
          onClick={() =>
            start(async () => {
              try {
                const result = await addCalendarSubscription({
                  icsUrl: url.trim(),
                  label: label.trim() || undefined,
                  selfEmail: selfEmail.trim() || undefined,
                });
                if (!result.ok) {
                  toast.error(result.error);
                  return;
                }
                const res = result.value;
                setSubs((prev) => [res.subscription, ...prev]);
                setUrl("");
                if (res.syncError) {
                  toast.error(
                    "Calendar saved, but its first sync didn’t finish — use Sync to try again",
                  );
                } else if (res.stats) {
                  toast.success(
                    `Synced: ${res.stats.scanned} events scanned · ${res.stats.matched} networking · ${res.stats.contactsCreated} contacts · ${res.stats.created} new meetings`,
                  );
                } else {
                  toast.success(
                    "Calendar connected — events will sync automatically",
                  );
                }
              } catch (err) {
                toast.error(
                  friendlyError(
                    err,
                    "Couldn’t subscribe to that calendar — try again?",
                  ),
                );
              }
            })
          }
        >
          {pending ? "Subscribing…" : "Subscribe & sync"}
        </Button>
      </div>

      {subs.length === 0 ? (
        <div className="flex items-center gap-3">
          <OrbitArt name="satellite" size={48} />
          <p className="text-sm text-muted-foreground">
            No calendar feeds yet. Paste a private ICS URL above to keep meetings
            in sync.
          </p>
        </div>
      ) : (
        <ul className="space-y-3 border-t border-border/50 pt-4">
          {subs.map((s) => (
            <li
              key={s.id}
              className="rounded-xl border border-border/60 px-4 py-3 text-sm"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium">{s.label || "Calendar"}</p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {s.icsUrl}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Badge variant={s.enabled ? "secondary" : "outline"}>
                      {s.enabled ? "Enabled" : "Paused"}
                    </Badge>
                    {s.lastSyncStatus && (
                      <Badge
                        variant={
                          s.lastSyncStatus === "ok" ? "outline" : "destructive"
                        }
                      >
                        {s.lastSyncStatus}
                      </Badge>
                    )}
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {s.lastSyncedAt
                      ? `Last sync ${formatDayTime(s.lastSyncedAt)}`
                      : "Not synced yet"}
                    {s.lastSyncStats
                      ? ` · ${s.lastSyncStats.scanned ?? 0} scanned · ${s.lastSyncStats.matched ?? 0} networking · ${s.lastSyncStats.contactsCreated ?? 0} contacts · ${s.lastSyncStats.created ?? 0} new meetings`
                      : ""}
                  </p>
                  {s.lastSyncError && (
                    <p className="mt-1 text-xs text-destructive">
                      {s.lastSyncError}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending || !s.enabled}
                    onClick={() =>
                      start(async () => {
                        try {
                          const stats = await syncCalendarSubscriptionNow(s.id);
                          setSubs((prev) =>
                            prev.map((x) =>
                              x.id === s.id
                                ? {
                                    ...x,
                                    lastSyncedAt: new Date(),
                                    lastSyncStatus: "ok",
                                    lastSyncError: null,
                                    lastSyncStats: stats,
                                  }
                                : x,
                            ),
                          );
                          toast.success(
                            `Synced: ${stats.scanned} events scanned · ${stats.matched} networking · ${stats.contactsCreated} contacts · ${stats.created} new meetings`,
                          );
                        } catch (err) {
                          toast.error(
                            friendlyError(
                              err,
                              "That sync didn’t finish — try again?",
                            ),
                          );
                        }
                      })
                    }
                  >
                    Sync now
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() =>
                      start(async () => {
                        const next = !s.enabled;
                        await updateCalendarSubscription(s.id, {
                          enabled: next,
                        });
                        setSubs((prev) =>
                          prev.map((x) =>
                            x.id === s.id ? { ...x, enabled: next ? 1 : 0 } : x,
                          ),
                        );
                        toast.success(next ? "Sync on" : "Sync paused");
                      })
                    }
                  >
                    {s.enabled ? "Pause" : "Resume"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    onClick={() =>
                      start(async () => {
                        await removeCalendarSubscription(s.id);
                        setSubs((prev) => prev.filter((x) => x.id !== s.id));
                        toast.success("Calendar disconnected");
                      })
                    }
                  >
                    Remove
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
