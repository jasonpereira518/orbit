/**
 * Which assistants have signed in to Orbit's MCP server, and when each last called it.
 *
 * One row is one OAuth client or one API key. That is not always one connection: Clerk's client
 * id names an app, so two accounts of the same assistant can share a row, and an app that
 * registers anew on each connect leaves its old row behind. Later tasks grant things per row, so
 * the row is never keyed by `client`, which is only what the caller looks like and is shown,
 * not trusted.
 *
 * Writing it is telemetry about a request already being served: `recordAssistantSeen` is
 * called from `deferTelemetry`, reports its own failures, and writes at most once in five
 * minutes per row and kind of request on each instance, plus once more when a request names the
 * assistant after one that didn't.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { apiKeys, assistantConnections } from "@/db/schema";
import type { McpClient } from "@/lib/mcp/client";
import { reportError } from "@/lib/report-error";

const SEEN_THROTTLE_MS = 5 * 60_000;
const THROTTLE_MAX = 5000;

/** (user|credential|kind) → last write on this instance. `kind` separates a plain request from a tool call. */
const lastWrite = new Map<string, { at: number; named: boolean }>();

/** What follows `key:` should be an `api_keys.id`; anything else would make Postgres throw. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AssistantConnection = {
  credential: string;
  client: McpClient;
  via: "oauth" | "api_key";
  firstSeenAt: Date;
  lastSeenAt: Date;
  lastToolAt: Date | null;
  canSave: boolean;
  /** The API key's name, when it signed in with one that has a name. */
  keyName: string | null;
  /** Its API key has been revoked or is no longer on file. Never true for an OAuth sign-in. */
  revoked: boolean;
};

/**
 * The row a request belongs to: its OAuth client or API key, which isn't always one sign-in (see
 * the top of the file). An OAuth token can arrive without a client id, and every such token
 * shares `oauth:unknown`: that row can stand for more than one assistant, so nothing may ever be
 * granted on it.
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
  const named = input.client !== "other";
  const previous = lastWrite.get(key);
  // A name gets through once even inside the window: it may not be offered again for a while.
  if (previous && now - previous.at < SEEN_THROTTLE_MS && (previous.named || !named)) return;
  if (lastWrite.size >= THROTTLE_MAX) lastWrite.clear();
  lastWrite.set(key, { at: now, named });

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
          ...(named ? { client: input.client } : {}),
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

  const keyIdOf = (credential: string) => (credential.startsWith("key:") ? credential.slice(4) : null);
  const keyIds = rows.map((r) => keyIdOf(r.credential)).filter((id) => id !== null && UUID.test(id)) as string[];
  const keys = keyIds.length
    ? await db.query.apiKeys.findMany({
        where: and(eq(apiKeys.userId, userId), inArray(apiKeys.id, keyIds)),
        columns: { id: true, name: true, revokedAt: true },
      })
    : [];

  return rows.map((r) => {
    const keyId = keyIdOf(r.credential);
    const key = keys.find((k) => k.id === keyId);
    return {
      credential: r.credential,
      client: r.client,
      via: r.via,
      firstSeenAt: r.firstSeenAt,
      lastSeenAt: r.lastSeenAt,
      lastToolAt: r.lastToolAt,
      canSave: r.canSave === 1,
      keyName: key?.name.trim() || null,
      revoked: keyId !== null && (!key || key.revokedAt !== null),
    };
  });
}

/** Test seam. */
export function resetAssistantSeenThrottle() {
  lastWrite.clear();
}
