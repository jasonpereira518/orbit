"use server";

import { requireUserId } from "@/lib/auth";
import "@/lib/email/origin-registrations";
import { cancelEmailSend, getEmailSendStatus, type CancelResult } from "@/lib/email/outbox";
import { getSendCapability, type SendCapability } from "@/lib/email/sender";

/** Undo a queued email. Only works until the dispatcher claims it. */
export async function cancelEmailSendAction(
  id: string,
  forEdit?: boolean
): Promise<{ result: CancelResult }> {
  const userId = await requireUserId();
  return { result: await cancelEmailSend(userId, id, { forEdit: forEdit === true }) };
}

/** Where a queued email stands, so the undo toast says "Sent" only once it has gone. */
export async function getEmailSendStatusAction(id: string) {
  const userId = await requireUserId();
  return getEmailSendStatus(userId, id);
}

export async function getSendCapabilityAction(): Promise<SendCapability> {
  const userId = await requireUserId();
  return getSendCapability(userId);
}
