"use server";

/**
 * Which outside assistants this person has connected to Orbit, for Settings and the
 * "Continue in Claude / ChatGPT" button.
 *
 * Every export in this file must be an async function: a single non-async export in a
 * `"use server"` module breaks every export in it, and `tsc` will not tell you.
 */
import { requireUserId } from "@/lib/auth";
import { listAssistantConnections } from "@/lib/assistant-connections";

export type AssistantConnectionSummary = {
  client: "claude" | "chatgpt" | "other";
  /** ISO time of the last request of any kind. */
  lastSeenAt: string;
  /** ISO time of the last tool call, or null if it has only ever listed tools. */
  lastToolAt: string | null;
};

export async function getAssistantConnections(): Promise<AssistantConnectionSummary[]> {
  const userId = await requireUserId();
  const rows = await listAssistantConnections(userId);
  return rows.map((r) => ({
    client: r.client,
    lastSeenAt: r.lastSeenAt.toISOString(),
    lastToolAt: r.lastToolAt ? r.lastToolAt.toISOString() : null,
  }));
}
