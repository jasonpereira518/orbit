/**
 * Which outside assistant (Claude, ChatGPT, anything else) has called Orbit's MCP server, and
 * when. The product events say the same thing for analytics; this is the per-user copy the
 * product itself reads — Settings' "Connected · last used 2h ago", and whether "Continue in
 * Claude" can expect the connector to be there.
 *
 * Telemetry about a request already being served, so it must never change that request:
 * `recordAssistantSeen` is called from `deferTelemetry`, swallows its own failures, and is
 * throttled per instance so a chatty assistant costs at most one upsert per five minutes.
 */
import { desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { assistantConnections } from "@/db/schema";
import { reportError } from "@/lib/report-error";
import type { McpClient } from "@/lib/mcp/client";

export const SEEN_THROTTLE_MS = 5 * 60_000;
const THROTTLE_MAX = 5000;

/** (user|client|kind) → last write on this instance. `kind` separates a plain request from a tool call. */
const lastWrite = new Map<string, number>();

export type AssistantConnection = {
  client: McpClient;
  via: "oauth" | "api_key";
  firstSeenAt: Date;
  lastSeenAt: Date;
  lastToolAt: Date | null;
};

export async function recordAssistantSeen(input: {
  userId: string;
  client: McpClient;
  via: "oauth" | "api_key";
  toolCalls: number;
  now?: number;
}): Promise<void> {
  const now = input.now ?? Date.now();
  const usedTool = input.toolCalls > 0;
  const key = `${input.userId}|${input.client}|${usedTool ? "tool" : "seen"}`;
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
        client: input.client,
        via: input.via,
        firstSeenAt: at,
        lastSeenAt: at,
        lastToolAt: usedTool ? at : null,
      })
      .onConflictDoUpdate({
        target: [assistantConnections.userId, assistantConnections.client],
        set: {
          via: input.via,
          lastSeenAt: at,
          ...(usedTool ? { lastToolAt: at } : {}),
        },
      });
  } catch (err) {
    // Forget the throttle entry so the next request tries again.
    lastWrite.delete(key);
    reportError(err, { where: "mcp.record_assistant_seen", level: "warning" });
  }
}

export async function listAssistantConnections(userId: string): Promise<AssistantConnection[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(assistantConnections)
    .where(eq(assistantConnections.userId, userId))
    .orderBy(desc(sql`coalesce(${assistantConnections.lastToolAt}, ${assistantConnections.lastSeenAt})`));
  return rows.map((r) => ({
    client: r.client,
    via: r.via,
    firstSeenAt: r.firstSeenAt,
    lastSeenAt: r.lastSeenAt,
    lastToolAt: r.lastToolAt,
  }));
}

/** Test seam. */
export function resetAssistantSeenThrottle() {
  lastWrite.clear();
}
