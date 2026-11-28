/**
 * Every Compose entry point (a contact's page, ⌘K, the pending-sends card's Edit) opens the
 * one dialog `ComposeHost` mounts, by event. Client-safe: no imports.
 */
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
};

export function openCompose(req: ComposeRequest): void {
  window.dispatchEvent(new CustomEvent<ComposeRequest>(COMPOSE_EVENT, { detail: req }));
}
