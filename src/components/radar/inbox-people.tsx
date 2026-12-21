"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { formatDistanceToNow } from "date-fns";
import { Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { RadarActionResult } from "@/actions/radar";
import { friendlyError } from "@/lib/errors";
import { hashHue } from "@/lib/hash";
import { prefersReducedMotion } from "@/lib/motion-preference";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

/** What the strip draws. `key` is opaque: the handlers take it back, nothing else is sent. */
export type InboxPersonView = {
  key: string;
  name: string;
  title: string | null;
  kind: "job_posting" | "process_update" | "news" | "event";
  summary: string;
  /** ISO time of the email. */
  at: string;
};

export type InboxPeopleProps = {
  people: InboxPersonView[];
  onAdd: (key: string) => Promise<RadarActionResult & { contactId?: string }>;
  onDismiss: (key: string) => Promise<RadarActionResult>;
  /** Called after a change that the rest of the page should show (new cards). */
  onChanged?: () => void;
};

export const INBOX_KIND_LABELS: Record<InboxPersonView["kind"], string> = {
  process_update: "Hiring update",
  job_posting: "Job",
  event: "Event",
  news: "News",
};

const COLLAPSE_MS = 260;

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ""}${parts[parts.length - 1][0] ?? ""}`.toUpperCase();
}

/**
 * People your recent email names who are not in your orbit. Two buttons each, nothing automatic:
 * Orbit adds someone only when you press Add. The email's address is never drawn here; the
 * contact is built on the server from what the email said.
 */
export function InboxPeople({ people, onAdd, onDismiss, onChanged }: InboxPeopleProps) {
  const [exiting, setExiting] = useState<ReadonlySet<string>>(new Set());
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [, start] = useTransition();
  const timers = useRef<number[]>([]);

  useEffect(() => {
    const active = timers.current;
    return () => {
      active.forEach((id) => window.clearTimeout(id));
    };
  }, []);

  const remaining = people.filter((p) => !gone.has(p.key));
  const activeCount = remaining.filter((p) => !exiting.has(p.key)).length;
  if (remaining.length === 0) return null;

  const run = (key: string, act: () => Promise<RadarActionResult>) => {
    setBusy(key);
    start(async () => {
      try {
        const result = await act();
        if (result.ok) {
          toast.success(result.message ?? "Done");
          setExiting((prev) => new Set(prev).add(key));
          const delay = prefersReducedMotion() ? 0 : COLLAPSE_MS;
          const id = window.setTimeout(() => {
            setGone((prev) => new Set(prev).add(key));
          }, delay);
          timers.current.push(id);
        } else {
          // Not added (the plan's limit, or the suggestion changed). The row stays until the
          // refresh below says the server still offers it.
          toast.error(result.message);
        }
        onChanged?.();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t do that — try again?"));
      } finally {
        setBusy(null);
      }
    });
  };

  return (
    <section
      id="radar-inbox"
      aria-labelledby="radar-inbox-heading"
      className="scroll-mt-28 rounded-xl border border-border/60 bg-card px-3.5 py-3 sm:px-4"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2
            id="radar-inbox-heading"
            className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase"
          >
            <Mail className="size-3.5 text-primary" aria-hidden />
            From your inbox
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">People your recent email names who aren’t in your orbit yet.</p>
        </div>
        <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground tabular-nums">
          {activeCount}
        </span>
      </div>
      <ul className="mt-2.5">
        {remaining.map((p, idx) => {
          const isExiting = exiting.has(p.key);
          const hue = hashHue(p.name.toLowerCase());
          return (
            <li
              key={p.key}
              className={cn(
                "grid transition-[grid-template-rows,opacity] duration-slow ease-house motion-reduce:transition-none",
                isExiting ? "pointer-events-none grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100"
              )}
            >
              <div className="min-h-0 overflow-hidden">
                <div
                  className={cn(
                    "flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2",
                    idx > 0 && "border-t border-border/50"
                  )}
                >
                  <div className="flex min-w-0 flex-1 basis-56 items-center gap-2.5">
                    <span
                      aria-hidden
                      className="flex size-8 shrink-0 items-center justify-center rounded-full text-2xs font-semibold"
                      style={{
                        backgroundColor: `hsl(${hue} 45% 88%)`,
                        color: `hsl(${hue} 45% 26%)`,
                      }}
                    >
                      {initialsOf(p.name)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm">
                        <span className="font-medium text-ink">{p.name}</span>
                        {p.title && <span className="text-muted-foreground"> · {p.title}</span>}
                      </p>
                      <p className="truncate text-xs text-muted-foreground tabular-nums" suppressHydrationWarning>
                        {INBOX_KIND_LABELS[p.kind]} · {p.summary} · {formatDistanceToNow(new Date(p.at), { addSuffix: true })}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2.5 text-xs active:scale-[0.97]"
                      disabled={busy !== null}
                      aria-label={`Add ${p.name} as a contact`}
                      onClick={() => run(p.key, () => onAdd(p.key))}
                    >
                      Add contact
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs active:scale-[0.97]"
                      disabled={busy !== null}
                      aria-label={`Dismiss ${p.name}`}
                      onClick={() => run(p.key, () => onDismiss(p.key))}
                    >
                      Dismiss
                    </Button>
                  </div>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
