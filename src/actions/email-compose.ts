"use server";

/**
 * Compose's server actions. The composer's are gated on `feature.compose` (hidden while Compose
 * is coming-soon); the pending-sends ones at the bottom are not. All take the user from the
 * session only and wrap a request-free function in `src/lib/email/compose.ts`.
 */
import { getCurrentUserProfile, requireUserId } from "@/lib/auth";
import {
  dismissFailedSend,
  getComposeContext,
  listContactPendingSends,
  retryFailedSend,
  searchRecipients,
  sendComposed,
  type ComposeContext,
  type PendingSend,
  type ComposeInput,
  type ComposeRecipient,
  type ComposeResult,
} from "@/lib/email/compose";
import { scheduleDispatch } from "@/lib/email/schedule";
import { reportedFailure } from "@/lib/report-error";
import { parseInput } from "@/lib/action";
import type { ComposeChannel, VoiceUsed } from "@/lib/compose-text";
import { composeDraftInputSchema, composeSendInputSchema } from "@/lib/email/action-input";
import { REVISE_FAILED, generateContactFollowUpDraft, generateFollowUpDraft, type Revise } from "@/lib/follow-up-drafts";
import { requireUserForReleasedSurface, requireUserForSurface } from "@/lib/plan-guards";
import { COMPOSE_SURFACE_KEY } from "@/lib/surfaces";
import { listActiveGoalTextsForUser } from "@/lib/user-goals";
import { loadWritingInstructions } from "@/lib/writing-instructions-store";
import { deferStyleProfileBuild } from "@/lib/style-profile-defer";

export async function getComposeContextAction(contactId: string | null): Promise<ComposeContext | null> {
  const userId = await requireUserForSurface(COMPOSE_SURFACE_KEY);
  return getComposeContext(userId, typeof contactId === "string" ? contactId : null);
}

export async function searchRecipientsAction(q: string): Promise<ComposeRecipient[]> {
  const userId = await requireUserForSurface(COMPOSE_SURFACE_KEY);
  return searchRecipients(userId, typeof q === "string" ? q.slice(0, 100) : "");
}

export async function sendComposedEmail(rawInput: Omit<ComposeInput, "fromName">): Promise<ComposeResult> {
  // The shape first, before the session, the mailbox or the outbox. The sender's name is never
  // among the keys: it is the signed-in profile's.
  const parsed = parseInput(composeSendInputSchema, rawInput, "email-compose.sendComposedEmail");
  if (!parsed.ok) {
    // ComposeResult's own failure shape (the dialog shows `message`), not ActionResult.
    const refused: ComposeResult = { ok: false, reason: "invalid_input", message: parsed.error };
    return refused;
  }
  const input = parsed.value;
  const userId = await requireUserForSurface(COMPOSE_SURFACE_KEY);
  const profile = await getCurrentUserProfile().catch(() => null);
  const result = await sendComposed(userId, {
    to: input.to,
    cc: input.cc ?? [],
    bcc: input.bcc ?? [],
    subject: input.subject ?? "",
    body: input.body ?? "",
    contactId: input.contactId ?? null,
    fromName: profile?.name?.trim() || null,
    provider: input.provider,
    // One past the cap, so more than `MAX_ATTACHMENTS` still gets its own message.
    attachments: input.attachments?.slice(0, 11),
    scheduledFor: input.scheduledFor,
    replyTo: input.replyTo,
    origin: input.origin,
    written: input.written,
  });
  // A scheduled send is the drain's to deliver; after() would sleep until then inside this action.
  if (result.ok && !result.scheduled) scheduleDispatch(result.sendId, new Date(result.sendAt));
  return result;
}

type ComposeDraftResult = { ok: true; subject: string; body: string; purpose: string; voice: VoiceUsed } | { ok: false; message: string; ref?: string | null };

/**
 * A draft for this contact on one tab, from the same drafter follow-ups use, or with `revise` a
 * change to the text on screen. `about` is the opener's reason; `purpose` is what the person typed.
 */
export async function draftComposeWithAi(rawInput: {
  contactId: string;
  channel: ComposeChannel;
  about?: string;
  purpose?: string;
  reminderId?: string;
  reuse?: boolean;
  revise?: Revise;
}): Promise<ComposeDraftResult> {
  const parsed = parseInput(composeDraftInputSchema, rawInput, "email-compose.draftComposeWithAi");
  if (!parsed.ok) {
    // This action's own failure shape (the window shows `message`), not ActionResult.
    const refused: ComposeDraftResult = { ok: false, message: parsed.error };
    return refused;
  }
  const { contactId, channel, about, purpose, reminderId, reuse, revise } = parsed.value;
  const userId = await requireUserForReleasedSurface(COMPOSE_SURFACE_KEY);
  try {
    const [goals, writingInstructions] = await Promise.all([
      listActiveGoalTextsForUser(userId),
      loadWritingInstructions(userId),
    ]);
    // Learn how they write from their sent mail, once, after the draft is on its way.
    deferStyleProfileBuild(userId);
    const options = { channel, intent: about, purpose, reuse, revise, meter: "compose", writingInstructions } as const;
    const draft = reminderId
      ? await generateFollowUpDraft(userId, reminderId, goals, { ...options, contactId })
      : await generateContactFollowUpDraft(userId, contactId, goals, options);
    return { ok: true, subject: draft.subject, body: draft.body, purpose: draft.purpose, voice: draft.voice };
  } catch (err) {
    const { error, ref } = reportedFailure(err, revise ? REVISE_FAILED : "Couldn’t draft that — write it yourself or try again?", {
      where: "action.email-compose.draft-compose-with-ai",
      userId,
    });
    return { ok: false, message: error, ref };
  }
}

// The contact page's in-progress and failed sends. Gated on the user only, NOT on Compose:
// failed Chat and follow-up sends from P1 show here too, whether or not Compose is released.

export async function listContactPendingSendsAction(contactId: string): Promise<PendingSend[]> {
  const userId = await requireUserId();
  return listContactPendingSends(userId, String(contactId));
}

export async function retryFailedSendAction(sendId: string): Promise<ComposeResult> {
  const userId = await requireUserId();
  const profile = await getCurrentUserProfile().catch(() => null);
  const result = await retryFailedSend(userId, String(sendId), profile?.name?.trim() || null);
  if (result.ok) scheduleDispatch(result.sendId, new Date(result.sendAt));
  return result;
}

export async function dismissFailedSendAction(sendId: string): Promise<{ dismissed: boolean }> {
  const userId = await requireUserId();
  return { dismissed: await dismissFailedSend(userId, String(sendId)) };
}
