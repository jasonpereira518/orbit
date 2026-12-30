import { sql, type SQL } from "drizzle-orm";
import { contacts, tags } from "@/db/schema";
import { IMPORT_SOURCE_TAGS, type ConstellationThresholds } from "@/lib/constellation-eligibility";

/**
 * The constellation's per-contact questions — is this contact drawable, how many tags did
 * the user add, what does the stored breakdown say — written in SQL, shared by the readers
 * that ask them of Postgres instead of loading the network: the dashboard preview
 * (dashboard-network.ts) and the constellation itself (graph-data.ts). Each is held to its
 * JS counterpart by a parity smoke (`smoke-dashboard-parity`, `smoke-graph-parity`).
 */

/** A stored breakdown number, or null when absent (or not a number). */
export function scalar(key: "raw" | "closeness" | "orbitScore"): SQL {
  return sql.raw(
    `(case when jsonb_typeof(contacts.closeness_breakdown->'${key}') = 'number' then (contacts.closeness_breakdown->>'${key}')::float8 end)`
  );
}

/**
 * One user's contacts that have notes, as `contacts_with_notes_idx` covers them: the same
 * predicate as `contactHasNotesSql`, spelled exactly as the index's so the planner uses it,
 * which answers "has notes" without reading the notes themselves.
 */
export function contactsWithNotes(userId: string): SQL {
  return sql`(select id from ${contacts} where user_id = ${userId} and notes is not null and btrim(notes) <> '')`;
}

/** The import source tags, which never count as a user's own (`userTagCount`). */
export function importSourceTagList(): SQL {
  return sql.join(IMPORT_SOURCE_TAGS.map((t) => sql`${t}`), sql`, `);
}

/**
 * The tag rows `userTagCount` counts, as a predicate over `tags`: not an import source tag,
 * and not an empty name (`userTagCount` skips falsy names, which `''` is but `'  '` is not).
 */
export function userTagPredicate(): SQL {
  return sql`${tags.name} <> '' and lower(trim(${tags.name})) not in (${importSourceTagList()})`;
}

/**
 * `constellationEligibility`, in SQL, over a row of `contacts` joined to its tallies as
 * `touch` (a `contact_touch_counts` row, null when it has none) and its user-tag count as
 * `tagn.n`. `hasNotes` is how the caller knows the contact has notes.
 */
export function eligibleSql({ minInbound, minOutbound }: ConstellationThresholds, hasNotes: SQL): SQL {
  const n = (column: string) => sql.raw(`coalesce(touch.${column}, 0)`);
  return sql`(case
      when contacts.constellation_pin = 'out' then false
      when contacts.constellation_pin = 'in' then true
      else (
        ${hasNotes}
        or ${n("note_interactions")} > 0
        or ${n("meeting_interactions")} > 0
        or (case when ${n("message_inbound")} > 0 or ${n("message_outbound")} > 0
                 then ${n("message_inbound")} >= ${minInbound}::int and ${n("message_outbound")} >= ${minOutbound}::int
                 else ${n("message_undirected")} > 0 and ${n("message_undirected")} >= ${minInbound + minOutbound}::int end)
        or contacts.stated_closeness is not null
        or contacts.priority_level >= 1
        or contacts.next_follow_up_at is not null
        or coalesce(tagn.n, 0) > 0
      ) end)`;
}
