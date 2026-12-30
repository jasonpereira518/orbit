/**
 * Every Compose entry point (a contact's page, ⌘K, the pending-sends card's Edit) opens the
 * one dialog `ComposeHost` mounts, by event. Client-safe: types only.
 */
import type { ComposeChannel, StoredDraft } from "@/lib/compose-text";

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
  /** The email is queued, or the message was marked as sent; `onUndone` follows if Undo takes it back. */
  onSent?: () => void;
  onUndone?: () => void;
};

export function openCompose(req: ComposeRequest): void {
  window.dispatchEvent(new CustomEvent<ComposeRequest>(COMPOSE_EVENT, { detail: req }));
}
