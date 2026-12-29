/**
 * Every Compose entry point (a contact's page, ⌘K, the pending-sends card's Edit) opens the
 * one dialog `ComposeHost` mounts, by event. Client-safe: types only.
 */
import type { ComposeChannel, ComposeText, StoredDraft } from "@/lib/compose-text";
import type { PendingSend } from "@/lib/email/compose";

export const COMPOSE_EVENT = "orbit:compose";

export type ComposeRequest = {
  contactId: string | null;
  to?: string[];
  subject?: string;
  body?: string;
  /** Files already uploaded (a scheduled send reopened with Edit). */
  attachments?: { filename: string; size: number; pathname: string }[];
  /** Reply into this conversation (a reply key, direct-email P5). */
  replyTo?: string;
  /**
   * Start empty, as a handed-in subject or body does: whoever opened it is about to write the
   * email in (Cosmo's write_email), so a saved draft must not land on top of that mid-sentence.
   */
  fresh?: boolean;
  /** The tab to open on. */
  channel?: ComposeChannel;
  /** The line under the heading. */
  reason?: string;
  /** Fills "What's this about?". */
  about?: string;
  /** Write a draft on open, which spends AI credits: only where the person asked for one. */
  draft?: boolean;
  /** A draft Orbit already has, shown at no cost. */
  stored?: StoredDraft;
  /** The reminder this answers, for the drafter. */
  reminderId?: string;
  /** Kept on a send. `follow_up` clears the person's due follow-up once it has really gone. */
  origin?: "compose" | "follow_up";
  /**
   * A draft from a chat answer. It goes to `contactId` only, and the server checks that the answer
   * named them. `draft` tells drafts in one answer apart. Left out, unsent text is kept in the
   * person's own record, where their page finds it.
   */
  chat?: { messageId: string; draft?: string };
  /**
   * The text of the tab `stored` opened, 700 ms after a change, and at once when it is sent or the
   * window closes. Never blank. `aiBody` is Orbit's own text behind it, a new one after "Draft again",
   * and all of it once words came from somewhere else, such as Cosmo.
   */
  onKeep?: (text: Pick<ComposeText, "subject" | "body" | "aiBody">) => void;
  /** The LinkedIn text is a connection note: 200 characters. */
  note?: boolean;
  /** Where connecting a mailbox comes back to. Left out, the page it was opened on. */
  returnTo?: string;
  /**
   * The email is queued, or the message was marked as sent; `onUndone` follows if Undo takes it
   * back. `at` is when it goes or went, as an ISO time, and `channel`, in both, the tab it left from.
   */
  onSent?: (at: string, channel: ComposeChannel) => void;
  onUndone?: (channel: ComposeChannel) => void;
};

/** A waiting or failed email, opened again to be changed. Sent from that window, one from chat still counts as its answer's draft. */
export function editRequest(contactId: string, s: PendingSend): ComposeRequest {
  return {
    contactId,
    to: s.to,
    subject: s.subject,
    body: s.bodyText,
    attachments: s.attachments,
    replyTo: s.replyKey ?? undefined,
    // Still a follow-up, so sending it closes what it was written to close.
    origin: s.origin === "follow_up" ? "follow_up" : undefined,
    chat: s.chatMessageId ? { messageId: s.chatMessageId } : undefined,
  };
}

export function openCompose(req: ComposeRequest): void {
  window.dispatchEvent(new CustomEvent<ComposeRequest>(COMPOSE_EVENT, { detail: req }));
}
