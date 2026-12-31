/**
 * Where an interaction came from, where it changes how it counts. DB-free (schema only).
 *
 * `ai_derived` marks rows a model inferred rather than a person logged or a provider
 * recorded — today the LinkedIn timeline events. They summarise messages that are already
 * rows of their own, so counting them double-counts the thread, and a meeting a model read
 * into a message is not evidence a meeting happened. They stay on the timeline; they are
 * excluded from recency, closeness and "last touch".
 */
import { isNull, ne, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { interactions } from "@/db/schema";

import { AI_DERIVED_SOURCE } from "@/lib/touch-kinds";

export { AI_DERIVED_SOURCE };

/** WHERE fragment: the row is a real touch (anything but an AI-derived event). */
export function countsAsTouch(): SQL {
  return or(isNull(interactions.source), ne(interactions.source, AI_DERIVED_SOURCE))!;
}

/**
 * WHERE fragment: the row's date has come. Calendar sync logs meetings up to 60 days ahead, and
 * a call next month says nothing yet about how close two people are. The day of slack is for a
 * date typed ahead of UTC; a calendar's meeting has a real time, so tomorrow's has not happened.
 * Pass an `alias(interactions, …)` when the query reads the table under another name. Told apart by `source` (`calendar_sync`, `google_calendar`…), which
 * `interactions_user_contact_date_idx` holds: any other column costs the scorers its index-only scan.
 */
export function hasHappened(i: { interactionDate: SQLWrapper; source: SQLWrapper } = interactions): SQL {
  return sql`${i.interactionDate} <= now() + case when ${i.source} like '%calendar%' then interval '0' else interval '1 day' end`;
}

/** Row-level `hasHappened`, for interactions already loaded. */
function rowHasHappened(row: { source: string | null; interactionDate?: Date | null }): boolean {
  const slack = row.source?.includes("calendar") ? 0 : 86_400_000;
  return !row.interactionDate || row.interactionDate.getTime() <= Date.now() + slack;
}

/** The latest touch that has happened, read in the scan the scorers already make. */
export const lastTouchAggregate = () =>
  sql<Date | null>`max(${interactions.interactionDate}) filter (where ${hasHappened()})`.mapWith(
    interactions.interactionDate
  );

/**
 * The date recency is scored on. `contacts.last_interaction_at` runs ahead of today when a
 * synced meeting is still to come, which read as "you spoke today" for up to two months: then
 * the last touch that did happen is used instead.
 */
export function scoredLastTouch(
  lastInteractionAt: Date | string | null,
  lastTouchAt: Date | null | undefined
): Date | string | null {
  return lastInteractionAt && new Date(lastInteractionAt).getTime() > Date.now() ? (lastTouchAt ?? null) : lastInteractionAt;
}

/** Row-level `countsAsTouch`, for interactions already loaded. */
export function isLoggedTouch(row: { source: string | null }): boolean {
  return row.source !== AI_DERIVED_SOURCE;
}

/** The newest real touch that has happened, from rows ordered newest first, or null. */
export function latestLoggedTouch<T extends { source: string | null; interactionDate?: Date | null }>(
  newestFirst: readonly T[]
): T | null {
  return newestFirst.find((row) => isLoggedTouch(row) && rowHasHappened(row)) ?? null;
}
