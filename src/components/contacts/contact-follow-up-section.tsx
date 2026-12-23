"use client";

import { formatDay } from "@/lib/dates";
import { useEffect, useState, useTransition } from "react";
import { useGuardedTransition } from "@/lib/single-flight";
import { useRouter } from "next/navigation";
import { Mail, MessageSquare, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "@/lib/toast";
import {
  draftContactFollowUp,
  sendContactFollowUpEmail,
  type ContactFollowUpSendOptions,
} from "@/actions/contacts";
import {
  clearContactFollowUp,
  completeFollowUpWithTouch,
  scheduleContactFollowUp,
  scheduleContactFollowUpAt,
  setKeepInTouchCadence,
} from "@/actions/reminders";
import { showUndoSendToast } from "@/components/email/undo-send-toast";
import { ProfileSection } from "@/components/contacts/profile-section";
import { Button } from "@/components/ui/button";
import { DatePickerButton, toLocalYmd } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { LinkedInGlyph } from "@/components/ui/linkedin-glyph";
import { Textarea } from "@/components/ui/textarea";
import { DraftPurposeRow, editedPurpose } from "@/components/follow-up/draft-purpose-row";
import { KEEP_IN_TOUCH_PRESETS } from "@/lib/keep-in-touch";
import { buildLinkedInUrl } from "@/lib/outreach-channels";
import { promptNotificationsAfterFollowUpAction } from "@/lib/browser-notifications";
import { cn } from "@/lib/utils";
import { AiKeyNotice } from "@/components/ai-key-notice";
import { aiDenialFromMessage } from "@/lib/ai-access-copy";
import { friendlyError } from "@/lib/errors";
import { TOAST_COPY } from "@/lib/toast-copy";
import { recordDraftOutcome } from "@/actions/settings";

type Platform = "email" | "linkedin" | "sms";

const REMIND_PRESETS = [
  { days: 1, label: "1d" },
  { days: 3, label: "3d" },
  { days: 7, label: "7d" },
] as const;

function smsHref(phone: string, body: string) {
  const digits = phone.replace(/[^\d+]/g, "");
  const encoded = encodeURIComponent(body);
  return `sms:${digits}${encoded ? `?&body=${encoded}` : ""}`;
}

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
  contactName,
  nextFollowUpAt,
  keepInTouchDays,
  sendOptions,
  phone,
  initialIntent,
  bare = false,
}: {
  contactId: string;
  contactName: string;
  nextFollowUpAt?: string | Date | null;
  /** The interval the user set for this contact, or null if they never did. */
  keepInTouchDays?: number | null;
  sendOptions: ContactFollowUpSendOptions;
  phone?: string | null;
  /** Prefill intent for intro/reach-out drafts (e.g. related person). */
  initialIntent?: string | null;
  /** Leave out the "Follow up" heading, for use inside a container (e.g. a Sheet) that
   * already provides its own title. */
  bare?: boolean;
}) {
  const router = useRouter();
  // The dashboard's goals link straight here. This part of the page arrives after the browser
  // has already looked for `#follow-up`, so it brings itself into view.
  useEffect(() => {
    if (!bare && window.location.hash === "#follow-up") {
      document.getElementById("follow-up")?.scrollIntoView({ block: "center" });
    }
  }, [bare]);
  const [platform, setPlatform] = useState<Platform | null>(null);
  const [draft, setDraft] = useState("");
  /** The draft as Orbit wrote it, compared with what is used (`recordDraftOutcome`). */
  const [aiDraft, setAiDraft] = useState("");
  /** Email only: the draft's own subject, editable before it goes. */
  const [subject, setSubject] = useState("");
  const [aiError, setAiError] = useState<string | null>(null);
  const [purpose, setPurpose] = useState("");
  const [pickedPurpose, setPickedPurpose] = useState("");
  // The contact the person edited the purpose for: a different contact starts un-overridden.
  const [purposeEditedFor, setPurposeEditedFor] = useState<string | null>(null);
  const [pending, start] = useGuardedTransition();
  const [sending, startSend] = useTransition();
  const [marking, startMark] = useGuardedTransition();
  const [scheduling, startSchedule] = useGuardedTransition();
  const [cadencePending, startCadence] = useGuardedTransition();
  // Optimistic, because the whole control is four buttons and a round-trip through
  // `router.refresh()` is long enough to make a click feel dropped. Reset from the prop on
  // failure so a rejected write cannot leave the UI claiming a cadence that was not saved.
  const [cadence, setCadence] = useState<number | null>(keepInTouchDays ?? null);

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
    const previous = cadence;
    setCadence(days);
    startCadence(async () => {
      try {
        const result = await setKeepInTouchCadence(contactId, days);
        setCadence(result.keepInTouchDays);
        toast.success(
          result.keepInTouchDays
            ? `Keeping in touch — every ${result.keepInTouchDays} days`
            : "Cadence cleared"
        );
        router.refresh();
      } catch (err) {
        setCadence(previous);
        toast.error(friendlyError(err, "Couldn’t save that cadence — try again?"));
      }
    });
  }

  function draftFor(p: Platform) {
    setPlatform(p);
    start(async () => {
      try {
        const result = await draftContactFollowUp(contactId, {
          channel: p,
          // A prefill (the related-person reach-out) stays a hint; the purpose is Orbit's
          // pick unless the person edited the line.
          intent: initialIntent?.trim() || undefined,
          purpose: editedPurpose(purpose, purposeEditedFor === contactId),
        });
        if (!result.ok) {
          setAiError(result.error);
          return;
        }
        setAiError(null);
        setDraft(result.body);
        setAiDraft(result.body);
        setSubject(result.subject);
        setPurpose(result.purpose);
        setPickedPurpose(result.purpose);
        toast.success("Draft ready");
      } catch (err) {
        toast.error(
          friendlyError(err, TOAST_COPY.draftFollowUpFailed)
        );
      }
    });
  }

  /** Orbit's draft next to the text used, to learn edits made again and again. */
  function recordUse() {
    if (!aiDraft || !draft.trim()) return;
    const kind = platform === "email" ? "email" : platform === "linkedin" ? "linkedin" : "other";
    void recordDraftOutcome({ surface: "follow_up", kind, aiText: aiDraft, finalText: draft }).catch(() => {});
  }

  function openNative() {
    if (!draft.trim() || !platform) return;
    recordUse();
    if (platform === "email" && sendOptions.email) {
      const subjectParam = encodeURIComponent(subject.trim() || `Hi ${contactName}`);
      const body = encodeURIComponent(draft);
      window.open(
        `mailto:${sendOptions.email}?subject=${subjectParam}&body=${body}`,
        "_blank"
      );
      return;
    }
    if (platform === "linkedin" && sendOptions.linkedinUrl) {
      void navigator.clipboard.writeText(draft);
      toast.success("Copied — paste it into LinkedIn");
      window.open(
        buildLinkedInUrl(sendOptions.linkedinUrl),
        "_blank",
        "noopener,noreferrer"
      );
      return;
    }
    if (platform === "sms" && phone) {
      window.location.href = smsHref(phone, draft);
      return;
    }
    toast.error("This contact has no details for that channel yet");
  }

  function sendEmail() {
    if (!draft.trim()) return;
    startSend(async () => {
      try {
        const res = await sendContactFollowUpEmail(contactId, draft, subject.trim() || undefined);
        if (!res.ok) {
          toast.error(res.message);
          return;
        }
        recordUse();
        showUndoSendToast({ sendId: res.sendId, recipientLabel: contactName, onUndone: () => router.refresh() });
        router.refresh();
      } catch (err) {
        toast.error(friendlyError(err, "That email didn’t send — try again?"));
      }
    });
  }

  function markSent() {
    const channel =
      platform === "email"
        ? "email"
        : platform === "linkedin"
          ? "linkedin_message"
          : "note";
    recordUse();
    startMark(async () => {
      try {
        await completeFollowUpWithTouch(contactId, {
          channel,
          notes: draft.trim() || undefined,
        });
        toast.success("Follow-up marked sent");
        router.refresh();
      } catch (err) {
        toast.error(
          friendlyError(err, "Couldn’t mark that follow-up sent — try again?")
        );
      }
    });
  }

  const platforms: Array<{
    id: Platform;
    label: string;
    icon: ReactNode;
    available: boolean;
  }> = [
    {
      id: "email",
      label: "Email",
      icon: <Mail className="size-3.5" />,
      available: sendOptions.hasEmail,
    },
    {
      id: "linkedin",
      label: "LinkedIn",
      icon: <LinkedInGlyph className="size-3.5" />,
      available: sendOptions.hasLinkedIn,
    },
    {
      id: "sms",
      label: "Text",
      icon: <MessageSquare className="size-3.5" />,
      available: Boolean(phone?.trim()),
    },
  ];

  const content = (
      <div className="space-y-4">
        <div>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium">Remind</p>
            {dueLabel ? (
              <p className="type-support">Due {dueLabel}</p>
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
            <p className="text-sm font-medium">
              Keep in touch
            </p>
            {cadence ? null : (
              <p className="type-support">Not set</p>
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
          <p className="type-support mt-2">
            {cadence
              ? "Orbit will remind you when it has been this long — and will stop guessing on its own."
              : "Set an interval and Orbit will surface this contact when it lapses."}
          </p>
        </div>

        <div>
          <p className="mb-2 text-sm font-medium">
            Draft for
          </p>
          <div className="flex flex-wrap gap-1.5">
            {platforms.map((p) => (
              <Button
                key={p.id}
                type="button"
                size="sm"
                variant={platform === p.id ? "default" : "outline"}
                disabled={pending || !p.available}
                className={cn("h-8 gap-1.5", !p.available && "opacity-40")}
                title={
                  p.available
                    ? `Draft ${p.label} follow-up`
                    : `Add ${p.label} on this contact first`
                }
                onClick={() => draftFor(p.id)}
              >
                {p.icon}
                {p.label}
              </Button>
            ))}
            {draft ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={pending || !platform}
                className="h-8 gap-1.5"
                onClick={() => platform && draftFor(platform)}
              >
                <RefreshCw
                  className={`size-3.5 ${pending ? "animate-spin" : ""}`}
                />
                Regenerate
              </Button>
            ) : null}
          </div>
        </div>

        {aiError && <AiKeyNotice feature="draft" reason={aiDenialFromMessage(aiError)} compact />}

        {pending && !draft ? (
          <p className="text-sm text-muted-foreground">Drafting…</p>
        ) : null}

        {draft ? (
          <div className="space-y-3">
            {pickedPurpose ? (
              <DraftPurposeRow
                value={purpose}
                onChange={(v) => {
                  setPurpose(v);
                  setPurposeEditedFor(v.trim() ? contactId : null);
                }}
              />
            ) : null}
            {platform === "email" ? (
              <Input
                aria-label="Subject"
                placeholder="Subject"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="text-sm"
              />
            ) : null}
            <Textarea
              rows={7}
              aria-label="Follow-up draft"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              className="resize-y text-sm"
            />
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={openNative}>
                Open {platform === "sms" ? "Messages" : platform === "linkedin" ? "LinkedIn" : "Mail"}
              </Button>
              {platform === "email" && sendOptions.canSendEmail ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={sending || marking}
                  onClick={sendEmail}
                >
                  {sending ? "Sending…" : "Send email"}
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={marking}
                onClick={markSent}
              >
                {marking ? "Saving…" : "Mark sent"}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
  );

  if (bare) return content;

  return (
    <ProfileSection id="follow-up" title="Follow up">
      <p className="type-support -mt-2 mb-5">
        Schedule a reminder, or pick a channel to draft a message from your
        history.
      </p>
      {content}
    </ProfileSection>
  );
}
