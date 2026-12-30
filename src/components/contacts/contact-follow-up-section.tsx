"use client";

import { formatDay } from "@/lib/dates";
import { useRef, useState, useTransition } from "react";
import { useGuardedTransition, useSingleFlight } from "@/lib/single-flight";
import { useRouter } from "next/navigation";
import { Mail, MessageSquare } from "lucide-react";
import type { ReactNode } from "react";

function LinkedInGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden
      className={className}
    >
      <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 01-2.063-2.065 2.064 2.064 0 112.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" />
    </svg>
  );
}
import { endReminderSaves, runEdit, toast } from "@/lib/toast";
import {
  clearContactFollowUp,
  scheduleContactFollowUp,
  scheduleContactFollowUpAt,
  setKeepInTouchCadence,
} from "@/actions/reminders";
import { preloadComposer } from "@/components/email/compose-host";
import { useComposeLive } from "@/components/email/use-compose-live";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { DatePickerButton, toLocalYmd } from "@/components/ui/date-picker";
import type { ChannelDetails } from "@/lib/compose-channels";
import { openCompose } from "@/lib/compose-events";
import type { ComposeChannel } from "@/lib/compose-text";
import { KEEP_IN_TOUCH_PRESETS, cadenceLabel } from "@/lib/keep-in-touch";
import { promptNotificationsAfterFollowUpAction } from "@/lib/browser-notifications";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";
import { TOAST_COPY } from "@/lib/toast-copy";

const REMIND_PRESETS = [
  { days: 1, label: "1d" },
  { days: 3, label: "3d" },
  { days: 7, label: "7d" },
] as const;

function dueYmd(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  try {
    return toLocalYmd(new Date(value));
  } catch {
    return null;
  }
}

export function ContactFollowUpSection({
  contactId,
  nextFollowUpAt,
  keepInTouchDays,
  details,
  onOpenComposer,
  initialIntent,
  bare = false,
}: {
  contactId: string;
  nextFollowUpAt?: string | Date | null;
  /** The interval the user set for this contact, or null if they never did. */
  keepInTouchDays?: number | null;
  /** What is saved for reaching them: a channel with nothing has its button off. */
  details: ChannelDetails;
  /** For a container that should get out of the composer's way (the "Reach out" sheet). */
  onOpenComposer?: () => void;
  /** Prefill intent for intro/reach-out drafts (e.g. related person). */
  initialIntent?: string | null;
  /** Skip the outer Card chrome and "Follow up" header — for use inside a
   * container (e.g. a Sheet) that already provides its own framing/title. */
  bare?: boolean;
}) {
  const router = useRouter();
  const composeLive = useComposeLive();
  const [scheduling, startSchedule] = useGuardedTransition();
  const cadenceFlight = useSingleFlight();
  const [cadencePending, startCadence] = useTransition();
  // Optimistic, because the whole control is four buttons and a round-trip through
  // `router.refresh()` is long enough to make a click feel dropped. A failure puts back the last
  // one that saved, so a rejected write cannot leave the UI claiming a cadence that was not.
  const [cadence, setCadence] = useState<number | null>(keepInTouchDays ?? null);
  const savedCadence = useRef(cadence);

  const scheduledYmd = dueYmd(nextFollowUpAt);
  const dueLabel = nextFollowUpAt
    ? (() => {
        try {
          return formatDay(nextFollowUpAt);
        } catch {
          return null;
        }
      })()
    : null;

  function scheduleDays(days: number) {
    startSchedule(async () => {
      endReminderSaves("any");
      try {
        await scheduleContactFollowUp(contactId, days);
        const permission = await promptNotificationsAfterFollowUpAction();
        toast.success(
          permission === "granted"
            ? `Follow-up set for ${days} ${days === 1 ? "day" : "days"} from now — desktop alerts are on`
            : `Follow-up set for ${days} ${days === 1 ? "day" : "days"} from now`
        );
        router.refresh();
      } catch (err) {
        toast.error(
          friendlyError(err, "Couldn’t set that reminder — try again?")
        );
      }
    });
  }

  function scheduleDate(value: string) {
    if (!value) return;
    startSchedule(async () => {
      endReminderSaves("any");
      try {
        await scheduleContactFollowUpAt(contactId, value);
        await promptNotificationsAfterFollowUpAction();
        toast.success(TOAST_COPY.reminderSet);
        router.refresh();
      } catch (err) {
        toast.error(
          friendlyError(err, "Couldn’t set that reminder — try again?")
        );
      }
    });
  }

  function saveCadence(days: number | null) {
    void cadenceFlight.run(() => {
      // Outside `startCadence`, or React would hold the change back until the save is done.
      const saving = runEdit({
        key: `contact:${contactId}:cadence`,
        failure: "Couldn’t save that cadence — try again?",
        save: async () => {
          setCadence(days);
          const result = await setKeepInTouchCadence(contactId, days);
          savedCadence.current = result.keepInTouchDays;
          // Unless another was picked while Try again ran.
          setCadence((now) => (now === days ? result.keepInTouchDays : now));
          toast.success(
            result.keepInTouchDays
              ? `Keeping in touch — every ${result.keepInTouchDays} days`
              : "Cadence cleared"
          );
          router.refresh();
        },
        onFailure: () => setCadence(savedCadence.current),
      });
      startCadence(async () => void (await saving));
      return saving;
    });
  }

  function draftFor(channel: ComposeChannel) {
    onOpenComposer?.();
    openCompose({
      contactId,
      channel,
      draft: true,
      origin: "follow_up",
      about: initialIntent ?? undefined,
      reason: dueLabel ? `Follow-up due ${dueLabel}` : undefined,
    });
  }

  const platforms: Array<{
    id: ComposeChannel;
    label: string;
    icon: ReactNode;
    available: boolean;
  }> = [
    {
      id: "email",
      label: "Email",
      icon: <Mail className="size-3.5" />,
      available: details.email,
    },
    {
      id: "linkedin",
      label: "LinkedIn",
      icon: <LinkedInGlyph className="size-3.5" />,
      available: details.linkedin,
    },
    {
      id: "sms",
      label: "Text",
      icon: <MessageSquare className="size-3.5" />,
      available: details.sms,
    },
  ];

  const content = (
      <div className="space-y-4">
        <div>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <p className="text-xs font-medium text-muted-foreground">Remind</p>
            {dueLabel ? (
              <p className="text-xs text-muted-foreground">Due {dueLabel}</p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {REMIND_PRESETS.map((p) => (
              <Button
                key={p.days}
                type="button"
                size="sm"
                variant="outline"
                disabled={scheduling}
                className="h-8 px-2.5"
                onClick={() => scheduleDays(p.days)}
              >
                {p.label}
              </Button>
            ))}
            <DatePickerButton
              label="Calendar"
              value={scheduledYmd}
              disabled={scheduling}
              minDate={new Date()}
              onSelect={scheduleDate}
              onClear={
                nextFollowUpAt
                  ? () =>
                      startSchedule(async () => {
                        endReminderSaves("any");
                        await clearContactFollowUp(contactId);
                        toast.success("Reminder cleared");
                        router.refresh();
                      })
                  : undefined
              }
            />
            {nextFollowUpAt ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={scheduling}
                className="h-8 px-2.5 text-muted-foreground"
                onClick={() =>
                  startSchedule(async () => {
                    endReminderSaves("any");
                    await clearContactFollowUp(contactId);
                    toast.success("Reminder cleared");
                    router.refresh();
                  })
                }
              >
                Clear
              </Button>
            ) : null}
          </div>
        </div>

        <div>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <p className="text-xs font-medium text-muted-foreground">
              Keep in touch
            </p>
            {/* One of the four is lit below. A note can set any other, which is said here. */}
            {KEEP_IN_TOUCH_PRESETS.some((preset) => preset.days === cadence) ? null : (
              <p className="text-xs text-muted-foreground">{cadence ? cadenceLabel(cadence) : "Not set"}</p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {KEEP_IN_TOUCH_PRESETS.map((preset) => {
              const active = cadence === preset.days;
              return (
                <Button
                  key={preset.days}
                  type="button"
                  size="sm"
                  variant={active ? "default" : "outline"}
                  disabled={cadencePending}
                  className="h-8 px-2.5"
                  // Clicking the active interval turns it off, so the control needs no
                  // separate "off" button competing with the four that mean something.
                  aria-pressed={active}
                  onClick={() => saveCadence(active ? null : preset.days)}
                >
                  {preset.label}
                </Button>
              );
            })}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            {cadence
              ? "Orbit will remind you when it has been this long — and will stop guessing on its own."
              : "Set an interval and Orbit will surface this contact when it lapses."}
          </p>
        </div>

        {composeLive ? (
          <div>
            <p className="mb-2 text-xs font-medium text-muted-foreground">
              Draft for
            </p>
            <div className="flex flex-wrap gap-1.5">
              {platforms.map((p) => (
                <Button
                  key={p.id}
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!p.available}
                  className={cn("h-8 gap-1.5", !p.available && "opacity-40")}
                  title={
                    p.available
                      ? `Draft ${p.label} follow-up`
                      : `Add ${p.label} on this contact first`
                  }
                  onPointerEnter={preloadComposer}
                  onClick={() => draftFor(p.id)}
                >
                  {p.icon}
                  {p.label}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
  );

  if (bare) return content;

  return (
    <Card id="follow-up" className="scroll-mt-24 border-border/70 shadow-none">
      <CardHeader>
        <CardTitle as="h2">Follow up</CardTitle>
        <p className="text-sm text-muted-foreground">
          {composeLive
            ? "Schedule a reminder, or pick a channel to draft a message from your history."
            : "Schedule a reminder."}
        </p>
      </CardHeader>
      <CardContent>{content}</CardContent>
    </Card>
  );
}
