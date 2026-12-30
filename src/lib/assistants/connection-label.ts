/**
 * The words for one row of Settings' list of assistants. No server imports: the reader is a
 * client component, and the days are the browser's own.
 */
import type { AssistantConnection } from "@/lib/assistants/connections";
import { calendarDaysBetween, formatDay } from "@/lib/dates";

/**
 * Orbit isn't told when an assistant removes Orbit on its own side, so one that has gone this
 * long unused is no longer called connected. A revoked key is known at once.
 */
const STALE_DAYS = 30;

export function connectionName(client: AssistantConnection["client"]): string {
  return client === "claude" ? "Claude" : client === "chatgpt" ? "ChatGPT" : "Another assistant";
}

export function connectionStatus(
  connection: Pick<AssistantConnection, "lastSeenAt" | "lastToolAt" | "revoked">,
  now: Date = new Date()
): string {
  const used = connection.lastToolAt ?? connection.lastSeenAt;
  const days = calendarDaysBetween(used, now);
  const day = days <= 0 ? "today" : formatDay(used, { now });
  if (connection.revoked) return `Key revoked · last used ${day}`;
  return days >= STALE_DAYS ? `Last used ${day}` : `Connected · last used ${day}`;
}

/** What tells two rows with the same name apart. */
export function connectionOrigin(
  connection: Pick<AssistantConnection, "via" | "firstSeenAt" | "keyName">,
  now: Date = new Date()
): string {
  const key = connection.keyName ? `API key “${connection.keyName}”` : "API key";
  const how = connection.via === "api_key" ? key : "Signed in";
  return `${how} · first seen ${formatDay(connection.firstSeenAt, { now })}`;
}
