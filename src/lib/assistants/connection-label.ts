/**
 * The words for one row of Settings' list of assistants. No server imports: the reader is a
 * client component, and the days are the browser's own.
 */
import type { AssistantConnection } from "@/lib/assistants/connections";
import { calendarDaysBetween, formatDay } from "@/lib/dates";

/**
 * Orbit isn't told when a key is deleted or an assistant removes Orbit on its own side, so one
 * that has gone this long unused is no longer called connected.
 */
const STALE_DAYS = 30;

export function connectionName(client: AssistantConnection["client"]): string {
  return client === "claude" ? "Claude" : client === "chatgpt" ? "ChatGPT" : "Another assistant";
}

export function connectionStatus(
  connection: Pick<AssistantConnection, "lastSeenAt" | "lastToolAt">,
  now: Date = new Date()
): string {
  const used = connection.lastToolAt ?? connection.lastSeenAt;
  const days = calendarDaysBetween(used, now);
  if (days >= STALE_DAYS) return `Last used ${formatDay(used, { now })}`;
  return `Connected · last used ${days <= 0 ? "today" : formatDay(used, { now })}`;
}

/** What tells two rows with the same name apart. */
export function connectionOrigin(
  connection: Pick<AssistantConnection, "via" | "firstSeenAt">,
  now: Date = new Date()
): string {
  const how = connection.via === "api_key" ? "API key" : "Signed in";
  return `${how} · first seen ${formatDay(connection.firstSeenAt, { now })}`;
}
