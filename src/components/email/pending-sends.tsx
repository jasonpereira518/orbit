"use client";

import { AlertTriangle, Clock } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { dismissFailedSendAction, listContactPendingSendsAction, retryFailedSendAction } from "@/actions/email-compose";
import { cancelEmailSendAction } from "@/actions/email-sends";
import { showUndoSendToast } from "@/components/email/undo-send-toast";
import { useHiddenSurfaces } from "@/components/layout/hidden-surfaces";
import { Button } from "@/components/ui/button";
import { editRequest, openCompose } from "@/lib/compose-events";
import type { PendingSend } from "@/lib/email/compose";
import { formatScheduled } from "@/lib/email/schedule-presets";
import { friendlyError } from "@/lib/errors";
import { COMPOSE_SURFACE_KEY } from "@/lib/surfaces";
import { toast } from "@/lib/toast";
import { TOAST_COPY } from "@/lib/toast-copy";

/**
 * Emails to this contact that are still on their way or didn't make it. Renders nothing when
 * there are none. Retry resends a definite failure; a send that may have gone out only offers
 * Dismiss (or Cancel, while Orbit is still trying), because the person has to check their Sent
 * folder first.
 */
export function PendingSends({
  contactId,
  contactName,
  sends,
}: {
  contactId: string;
  contactName: string;
  sends: PendingSend[];
}) {
  const router = useRouter();
  const hidden = useHiddenSurfaces();
  const [pending, start] = useTransition();
  if (!sends.length) return null;
  const canEdit = !hidden.has(COMPOSE_SURFACE_KEY);

  const act = (fn: () => Promise<void>) =>
    start(async () => {
      try {
        await fn();
        router.refresh();
      } catch (err) {
        toast.error(friendlyError(err, "That didn’t work — try again?"));
      }
    });

  return (
    <section aria-label="Emails in progress" className="flex flex-col gap-2 rounded-2xl border border-border/70 p-3">
      {sends.map((s) => {
        const failed = s.status === "failed";
        const maybeSent = failed && s.failureKind === "ambiguous";
        const retryable = failed && !maybeSent && s.origin !== "agent" && s.origin !== "recruiter";
        const status = maybeSent
          ? TOAST_COPY.mayHaveSent
          : failed
            ? "Didn’t send"
            : s.status === "sending"
              ? "Sending now"
              : s.retrying
                ? s.failureKind === "ambiguous"
                  ? "May have sent — checking before trying again"
                  : "Didn’t send yet — trying again"
                : s.scheduledFor
                  ? `Scheduled ${formatScheduled(new Date(s.scheduledFor), new Date())}`
                  : "Waiting to send";
        const files = s.attachments.length ? ` · ${s.attachments.length} ${s.attachments.length === 1 ? "file" : "files"}` : "";
        // The chat it came from can be deleted after this page read the list. Asked before the email
        // is taken off its schedule, so a call that fails leaves it there.
        const fresh = async () => (await listContactPendingSendsAction(contactId)).find((r) => r.id === s.id) ?? s;
        // A send tied to its answer needs chat. Hidden, the email opens as an ordinary message.
        const reopen = (now: PendingSend) =>
          openCompose(editRequest(contactId, hidden.has("page.chat") ? { ...now, chatMessageId: null } : now));
        return (
          <div key={s.id} className="flex flex-wrap items-center gap-2 text-sm">
            {failed ? (
              <AlertTriangle className="size-4 shrink-0 text-destructive" aria-hidden />
            ) : (
              <Clock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{s.subject || "(no subject)"}</p>
              <p className="text-xs text-muted-foreground">
                {status}
                {files}
              </p>
            </div>
            <div className="flex items-center gap-1">
              {(s.scheduledFor || (s.retrying && s.failureKind !== "ambiguous")) && canEdit && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() =>
                    act(async () => {
                      const now = await fresh();
                      // Off the schedule before it opens: two copies must never be possible.
                      const { result } = await cancelEmailSendAction(s.id, true);
                      if (result === "canceled") reopen(now);
                      else toast.message(result === "maybe_sent" ? TOAST_COPY.mayHaveSent : "Already sent");
                    })
                  }
                >
                  Edit
                </Button>
              )}
              {s.status === "queued" && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() =>
                    act(async () => {
                      const { result } = await cancelEmailSendAction(s.id);
                      toast.message(
                        result === "canceled"
                          ? "Canceled — nothing went out"
                          : result === "maybe_sent"
                            ? TOAST_COPY.mayHaveSent
                            : "Already sent"
                      );
                    })
                  }
                >
                  Cancel
                </Button>
              )}
              {retryable && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() =>
                    act(async () => {
                      const res = await retryFailedSendAction(s.id);
                      if (!res.ok) {
                        toast.error(res.message);
                        return;
                      }
                      showUndoSendToast({ sendId: res.sendId, recipientLabel: contactName, onUndone: () => router.refresh() });
                    })
                  }
                >
                  Retry
                </Button>
              )}
              {retryable && canEdit && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() =>
                    act(async () => {
                      const now = await fresh();
                      await dismissFailedSendAction(s.id);
                      reopen(now);
                    })
                  }
                >
                  Edit
                </Button>
              )}
              {failed && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() =>
                    act(async () => {
                      await dismissFailedSendAction(s.id);
                    })
                  }
                >
                  Dismiss
                </Button>
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
}
