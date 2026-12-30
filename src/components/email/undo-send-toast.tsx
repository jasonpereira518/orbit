"use client";

import type { CSSProperties } from "react";
import { cancelEmailSendAction, getEmailSendStatusAction } from "@/actions/email-sends";
import { SuccessCheck } from "@/components/motion/success-check";
import { sleep } from "@/lib/async";
import { UNDO_DELAY_MS } from "@/lib/email/config";
import { friendlyError } from "@/lib/errors";
import { toast } from "@/lib/toast";
import { TOAST_COPY } from "@/lib/toast-copy";

/** Once the window has passed: how often, and how many times, to ask whether it has gone. */
const CONFIRM_EVERY_MS = 1200;
const CONFIRM_TRIES = 10;

/**
 * "Sending to Maya… Undo". The email is already queued with send_at = now + 10s; Undo cancels
 * it if the dispatcher hasn't claimed it yet. A gold line drains along the toast over that
 * window (`.undo-window` in theme.css). When it runs out the Undo goes, because it could no
 * longer work, and the toast stays until the send is confirmed: "Sent to Maya" with a drawn
 * check, or the failure. It is not kept in the notification panel: an Undo offered after the
 * mail left would lie.
 *
 * A scheduled send says when instead, and simply ends with its window, as before.
 */
export function showUndoSendToast(opts: {
  sendId: string;
  recipientLabel: string;
  onUndone?: () => void;
  /** It went out, with whatever it closes closed, or it could not. For a page that shows either. */
  onSettled?: (status: "sent" | "failed") => void;
  /** A scheduled send says when instead; its Undo stays offered a little longer. */
  message?: string;
  durationMs?: number;
}) {
  const scheduled = opts.message !== undefined;
  const windowMs = opts.durationMs ?? UNDO_DELAY_MS;
  // Set by Undo: from then on the toast is Undo's to finish, not the confirmation's.
  let undoing = false;

  const id = toast.message(opts.message ?? `Sending to ${opts.recipientLabel}…`, {
    duration: scheduled ? windowMs : Number.POSITIVE_INFINITY,
    keep: false,
    className: "undo-window",
    style: { "--undo-ms": `${windowMs}ms` } as CSSProperties,
    action: {
      label: "Undo",
      // eslint-disable-next-line @typescript-eslint/no-misused-promises -- the async body catches its own errors; nothing can reject out of it
      onClick: async () => {
        undoing = true;
        try {
          const { result } = await cancelEmailSendAction(opts.sendId);
          if (result === "canceled") {
            toast.success("Send canceled — nothing went out", { id });
            opts.onUndone?.();
          } else {
            toast.message(result === "maybe_sent" ? TOAST_COPY.mayHaveSent : "Already sent", { id });
          }
        } catch (err) {
          toast.error(friendlyError(err, "Couldn’t undo that — it may already be on its way"), { id, keep: false });
        }
      },
    },
  });

  const confirm = async () => {
    await sleep(windowMs);
    if (undoing) return;
    toast.message(`Sending to ${opts.recipientLabel}…`, {
      id,
      duration: Number.POSITIVE_INFINITY,
      keep: false,
      className: "",
      action: undefined,
    });
    for (let i = 0; i < CONFIRM_TRIES; i++) {
      const status = await getEmailSendStatusAction(opts.sendId).catch(() => null);
      if (status === "sent") {
        toast.message(`Sent to ${opts.recipientLabel}`, { id, icon: <SuccessCheck />, duration: 2500, keep: false });
        // The mail is marked sent just before its follow-up is cleared (`settleSent`).
        await sleep(CONFIRM_EVERY_MS);
        opts.onSettled?.("sent");
        return;
      }
      if (status === "failed") {
        toast.error(`Couldn’t send to ${opts.recipientLabel}`, { id });
        opts.onSettled?.("failed");
        return;
      }
      if (status === "canceled") {
        toast.dismiss(id);
        return;
      }
      await sleep(CONFIRM_EVERY_MS);
    }
    // Still queued or mid-send: the ten-minute drain will finish it. Say so, then go.
    toast.message(`On its way to ${opts.recipientLabel}`, { id, duration: 3000, keep: false });
  };
  if (!scheduled) void confirm();
}
