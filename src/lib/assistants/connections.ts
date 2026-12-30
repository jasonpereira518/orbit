/**
 * Which assistants have signed in to Orbit's MCP server, and when each last called it.
 *
 * One row is one sign-in: an OAuth client or an API key. Later tasks grant things per row, so
 * the row is never keyed by `client`, which is only what the caller looks like and is shown,
 * not trusted.
 *
 * Writing it is telemetry about a request already being served: `recordAssistantSeen` is
 * called from `deferTelemetry`, reports its own failures, and writes at most once in five
 * minutes per sign-in and kind on each instance.
 */
import { desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { assistantConnections } from "@/db/schema";
import type { McpClient } from "@/lib/mcp/client";
import { reportError } from "@/lib/report-error";

const SEEN_THROTTLE_MS = 5 * 60_000;
const THROTTLE_MAX = 5000;

/** (user|credential|kind) → last write on this instance. `kind` separates a plain request from a tool call. */
const lastWrite = new Map<string, number>();

export type AssistantConnection = {
  credential: string;
  client: McpClient;
  via: "oauth" | "api_key";
  firstSeenAt: Date;
  lastSeenAt: Date;
  lastToolAt: Date | null;
  canSave: boolean;
};

/**
 * The sign-in a request came through. An OAuth token can arrive without a client id, and every
 * such token shares `oauth:unknown`: that row can stand for more than one assistant, so nothing
 * may ever be granted on it.
 */
export function credentialOf(caller: {
  via: "oauth" | "api_key";
  clientId: string | null;
  keyId: string | null;
}): string {
  return caller.via === "api_key" ? `key:${caller.keyId}` : `oauth:${caller.clientId || "unknown"}`;
}

export async function recordAssistantSeen(input: {
  userId: string;
  credential: string;
  client: McpClient;
  via: "oauth" | "api_key";
  toolCalls: number;
  now?: number;
}): Promise<void> {
  const now = input.now ?? Date.now();
  const usedTool = input.toolCalls > 0;
  const key = `${input.userId}|${input.credential}|${usedTool ? "tool" : "seen"}`;
  const previous = lastWrite.get(key);
  if (previous !== undefined && now - previous < SEEN_THROTTLE_MS) return;
  if (lastWrite.size >= THROTTLE_MAX) lastWrite.clear();
  lastWrite.set(key, now);

  try {
    const db = await getDb();
    const at = new Date(now);
    await db
      .insert(assistantConnections)
      .values({
        userId: input.userId,
        credential: input.credential,
        via: input.via,
        client: input.client,
        firstSeenAt: at,
        lastSeenAt: at,
        lastToolAt: usedTool ? at : null,
      })
      .onConflictDoUpdate({
        target: [assistantConnections.userId, assistantConnections.credential],
        set: {
          lastSeenAt: at,
          // Mostly only `initialize` names the assistant, so a later "other" keeps the name.
          ...(input.client === "other" ? {} : { client: input.client }),
          ...(usedTool ? { lastToolAt: at } : {}),
        },
      });
  } catch (err) {
    // Forget the throttle entry so the next request tries again.
    lastWrite.delete(key);
    reportError(err, { where: "mcp.record_assistant_seen", level: "warning" });
  }
}

/** Newest used first: the last tool call, or the last request from one that has called none. */
export async function listAssistantConnections(userId: string): Promise<AssistantConnection[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(assistantConnections)
    .where(eq(assistantConnections.userId, userId))
    .orderBy(
      desc(sql`coalesce(${assistantConnections.lastToolAt}, ${assistantConnections.lastSeenAt})`),
      desc(assistantConnections.firstSeenAt)
    );
  return rows.map((r) => ({
    credential: r.credential,
    client: r.client,
    via: r.via,
    firstSeenAt: r.firstSeenAt,
    lastSeenAt: r.lastSeenAt,
    lastToolAt: r.lastToolAt,
    canSave: r.canSave === 1,
  }));
}

/** Test seam. */
export function resetAssistantSeenThrottle() {
  lastWrite.clear();
}
