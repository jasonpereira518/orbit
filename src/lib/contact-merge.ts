/**
 * Merging two contacts into one, reversibly.
 *
 * ## Why the loser's row is deleted rather than flagged
 *
 * The obvious design is `contacts.merged_into_id` plus `IS NULL` at every read. That does
 * not survive this codebase: there are around a hundred places that read contacts and no
 * shared predicate helper — every one hand-rolls `eq(contacts.userId, ...)`. A single
 * missed filter puts a merged contact back in the graph, in chat retrieval, or in an
 * export, and nothing would catch it. Deleting the row makes the contact invisible
 * everywhere by construction, with no ongoing obligation on any future query.
 *
 * What makes that safe rather than destructive is `contact_merges`: the loser is archived
 * whole (`to_jsonb(c)`), every child row that moved is recorded by id, and every row that
 * had to be deleted instead of moved is archived in full. `unmergeContacts` replays that
 * record. The contact comes back with its original uuid, so ids held elsewhere — note-batch
 * results, chat recommendations — become valid again for free.
 *
 * ## Ordering
 *
 * Everything runs inside one `runAtomicWrite`, which is a real transaction on both drivers
 * (`db.batch` on neon-http, a genuine transaction on PGlite). Statements are pre-built, so
 * nothing may read a result mid-flight — this is why the `repointed` bookkeeping is done
 * with CTEs that fold ids into the archive row inside the same statement, rather than
 * returning them to TypeScript.
 *
 * The loser's DELETE is always the last statement. That is what makes a partial failure
 * lossless: most child FKs are ON DELETE CASCADE, so a delete that ran before its repoints
 * would take the children with it. Every statement is also idempotent (`WHERE contact_id =
 * loser` matches nothing on a rerun), so a merge that somehow lands half-applied can simply
 * be run again.
 */

import { and, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import { after } from "next/server";
import { TOUR_EXAMPLE_SOURCE } from "@/lib/onboarding-examples/marker";
import { contactCountChanged } from "@/lib/contact-count-memo";
import { forgetDuplicateCount } from "@/lib/duplicate-count-memo";
import { getDb, runAtomicWrite, type AtomicStatement, type AtomicWriter } from "@/db";
import { contactMerges, contacts, duplicateSuggestions } from "@/db/schema";
import { unstampedIsHeld } from "@/lib/assistants/share-rules";
import type { FieldKey, FieldSources, FieldStamp } from "@/lib/contact-fields";
import { MERGE_UNDONE } from "@/lib/duplicates";
import { hasHappened } from "@/lib/interaction-provenance";
import { shouldReplaceName } from "@/lib/names/compare";
import { markProjectsBeforeMailGoes } from "@/lib/projects/store";
import { deleteAvatarBlobs, isAvatarBlobUrl } from "@/lib/avatar-blob";
import { scheduleRecalibration } from "@/lib/closeness-cohort";
import { markCohortDirty, rescoreContact } from "@/lib/closeness-materialize";
import { factListMergeSql, scheduleEmbeddingRebuild } from "@/lib/contact-writes";
import { factKey, mergeFactList } from "@/lib/fact-lists";
import { IMPORT_DEFAULT_RELATIONSHIP_SCORE } from "@/lib/closeness";
import { rebuildContactEmbeddingsBatch } from "@/lib/search";

/**
 * Child tables that move to the winner with a plain UPDATE.
 *
 * Every one has been checked against its unique indexes: none of them includes
 * `contact_id`, so repointing can never raise a unique violation.
 *
 *  - interactions, reminders, suggested_reminders, action_items — unique on
 *    `(user_id, external_id)` or `(user_id, item_hash)`.
 *  - contact_experiences — no unique index at all.
 *  - outreach_prospects — unique on `(campaign_id, external_*)`.
 *  - user_recruiter_links — unique on `(user_id, recruiter_id)`.
 *  - event_attendees — `event_attendees_identity_uidx` is on `(event_id, identity_key)`;
 *    `contact_id` is not in the key.
 *  - contact_identities — collision is impossible by construction. If the winner already
 *    held one of these `(user_id, kind, value)` rows, the loser could never have obtained
 *    it, so the two sets are disjoint.
 *  - note_batches.seed_contact_id and import_job_rows.contact_id have NO foreign key, so
 *    nothing cascades to protect them; they are listed here precisely because they would
 *    otherwise be left pointing at a uuid that no longer exists.
 *
 * `scoped` says whether the table has a `user_id` column to constrain the UPDATE with.
 * outreach_prospects does not (it is scoped through its campaign); every other table here
 * does, and omitting the predicate would let a merge touch another tenant's rows.
 */
const REPOINTED_TABLES: { table: string; column: string; scoped: boolean }[] = [
  { table: "interactions", column: "contact_id", scoped: true },
  { table: "reminders", column: "contact_id", scoped: true },
  { table: "suggested_reminders", column: "contact_id", scoped: true },
  { table: "action_items", column: "contact_id", scoped: true },
  { table: "contact_experiences", column: "contact_id", scoped: true },
  // No user_id column of its own — scoped through its campaign.
  { table: "outreach_prospects", column: "contact_id", scoped: false },
  { table: "user_recruiter_links", column: "contact_id", scoped: true },
  { table: "event_attendees", column: "contact_id", scoped: true },
  { table: "contact_identities", column: "contact_id", scoped: true },
  { table: "note_batches", column: "seed_contact_id", scoped: true },
  { table: "import_job_rows", column: "contact_id", scoped: true },
  // memory_chunks is unique on (user_id, source_kind, source_id, chunk_index) — no contact
  // column in the key, so this cannot collide either. Only `contact_id` moves here; the
  // `contact_ids` array it also carries is rewritten separately (step 4c-2), because an
  // array rewrite is not reversible from a list of ids alone.
  { table: "memory_chunks", column: "contact_id", scoped: true },
  // What the person did with Radar about this contact: a "not for this person" must still
  // hold for the merged contact. No unique index at all, so nothing can collide.
  { table: "recommendation_feedback", column: "contact_id", scoped: true },
  // Radar's outside-world facts (job changes, headlines, posts) are about the person, so they
  // follow the winner. Unique on (user_id, dedupe_hash), which a repoint does not change.
  { table: "contact_signals", column: "contact_id", scoped: true },
  // Opportunities the user (or extraction) recorded about the person — "intro to Globex's
  // recruiting lead". ON DELETE CASCADE, so leaving them off this list deleted them with the
  // loser. Unique on (user_id, item_hash), which a repoint does not change. (The hash was
  // built with the loser's id, so a re-extraction from the same source onto the winner can
  // add a second copy rather than dedupe; a duplicate is recoverable, a deletion was not.)
  { table: "contact_opportunities", column: "contact_id", scoped: true },
  // Pending assistant send drafts. ON DELETE SET NULL, so leaving them off unlinked the draft
  // from the person it was written to. No unique index.
  { table: "agent_send_requests", column: "contact_id", scoped: true },
  // Radar v2 Connect / double-opt-in secondary contact. ON DELETE SET NULL; no unique index.
  { table: "recommendations", column: "secondary_contact_id", scoped: true },
];

/** Fold a statement's moved ids into the archive row, additively. */
function recordMoved(writer: AtomicWriter, mergeId: string, label: string, update: ReturnType<typeof sql>) {
  return writer.execute(sql`
    WITH moved AS (${update})
    UPDATE contact_merges
       SET repointed = coalesce(repointed, '{}'::jsonb) || jsonb_build_object(
             ${label}::text,
             coalesce(
               (coalesce(repointed, '{}'::jsonb) -> ${label}::text),
               '[]'::jsonb
             ) || coalesce((SELECT jsonb_agg(id) FROM moved), '[]'::jsonb)
           )
     WHERE id = ${mergeId}::uuid
  `);
}

/** Archive rows that had to be deleted rather than moved, so unmerge can restore them. */
function recordDeleted(writer: AtomicWriter, mergeId: string, label: string, del: ReturnType<typeof sql>) {
  return writer.execute(sql`
    WITH removed AS (${del})
    UPDATE contact_merges
       SET deleted = coalesce(deleted, '{}'::jsonb) || jsonb_build_object(
             ${label}::text,
             coalesce(
               (coalesce(deleted, '{}'::jsonb) -> ${label}::text),
               '[]'::jsonb
             ) || coalesce((SELECT jsonb_agg(row) FROM removed), '[]'::jsonb)
           )
     WHERE id = ${mergeId}::uuid
  `);
}

export type MergeOptions = {
  reason?: string;
  confidence?: number;
  /** Skip the post-merge recompute. Only for bulk callers that batch it themselves. */
  deferInvalidation?: boolean;
};

export type MergeResult = { mergeId: string; winnerId: string; loserId: string };

/**
 * Merge `loserId` into `winnerId`. Both must belong to `userId`.
 *
 * Field-level policy is `COALESCE(winner, loser)` — the winner's values win and the loser
 * only fills blanks, mirroring `bulkMergeContactsForUser`. Lists of facts are joined.
 * `first_interaction_at` and `last_interaction_at` WIDEN with LEAST/GREATEST instead, because merging two records of
 * the same person can only ever grow the known interaction window.
 */
/** `repointed` key holding the winner's name a merge replaced: [full, first, last, name_guess JSON]. */
const WINNER_NAME_KEY = "contacts.winner_name";
/** `repointed` key naming the winner's blank columns the loser filled, so that undo can empty them. */
const FILLED_KEY = "contacts.filled";
/** `repointed` key holding whom those were filled on, and that contact's first and last touch and score before. */
const FILLED_ON_KEY = "contacts.filled_on";
/**
 * `repointed` key holding the winner's stamps before anyone filled its blanks, as JSON text in a
 * list of one. A null says there was none. A field that is missing was not recorded: merges made
 * before stamps were carried have no key, and gain one for what an undo hands on to them.
 */
const FILLED_STAMPS_KEY = "contacts.filled_stamps";
type StampRecord = Partial<Record<FieldKey, FieldStamp | null>>;
const recordedStamps = (repointed: Record<string, string[]>) => JSON.parse(repointed[FILLED_STAMPS_KEY]?.[0] ?? "{}") as StampRecord;

/** The filled columns that say in `field_sources` where they came from, by their key there. */
const STAMPED_COLUMNS: Record<string, FieldKey> = {
  company: "company",
  title: "title",
  email: "email",
  phone: "phone",
  linkedin_url: "linkedinUrl",
  x_handle: "xHandle",
  website: "website",
  location: "location",
  school: "school",
  industry: "industry",
};

/**
 * What stands in for a missing stamp when a value moves to another contact. Unstamped details
 * of someone from the mailbox are known to be from mail only by that contact's `source`, which
 * the value leaves behind.
 */
const stampInTransit = (source: string | null, key: FieldKey): FieldStamp | null =>
  unstampedIsHeld(source, key) ? { s: "signature", at: new Date().toISOString() } : null;

/** `w.field_sources` with these fields' stamps swapped, each where `when` holds; a null stamp leaves none. */
function restamped(swaps: { key: FieldKey; when: SQL; stamp: SQL }[]): SQL {
  const gone = swaps.map(({ key, when }) => sql`CASE WHEN ${when} THEN ${key}::text END`);
  const come = swaps.map(({ key, when, stamp }) => sql`${key}::text, CASE WHEN ${when} THEN ${stamp} END`);
  return sql`NULLIF(
    (COALESCE(w.field_sources, '{}'::jsonb) - array_remove(ARRAY[${sql.join(gone, sql`, `)}]::text[], NULL))
      || jsonb_strip_nulls(jsonb_build_object(${sql.join(come, sql`, `)})), '{}'::jsonb)`;
}

/** What a merge only fills where the winner has nothing. The photo's source goes with the photo. */
const FILLED_COLUMNS = [
  "company", "company_id", "title", "email", "phone", "linkedin_url", "x_handle", "website", "location", "school",
  "preferred_name", "profile_image_url", "how_met", "met_context", "date_met", "source",
  "industry", "ai_summary", "bluesky_handle", "mastodon_acct", "constellation_pin",
  "cadence_days", "next_follow_up_at", "stated_closeness",
];
/** Columns that say more about another one: they come from the same contact as it does, or not at all. */
const GOES_WITH: Record<string, string[]> = {
  company: ["company_id"],
  cadence_days: ["cadence_phrase", "cadence_source", "cadence_set_at"],
  next_follow_up_at: ["follow_up_status"],
  stated_closeness: ["relationship_score"],
};
/** The lists a merge joins, and the `repointed` key naming what each one gained. */
const JOINED_LISTS = { key_facts: "keyFacts", shared_interests: "sharedInterests", opportunities: "opportunities" } as const;
const addedKey = (column: string) => `contacts.added.${column}`;

export async function mergeContacts(
  userId: string,
  winnerId: string,
  loserId: string,
  options: MergeOptions = {}
): Promise<MergeResult> {
  forgetDuplicateCount(userId);
  if (winnerId === loserId) throw new Error("mergeContacts: winner and loser are the same contact");

  const db = await getDb();
  const rows = await db
    .select({
      id: contacts.id,
      profileImageUrl: contacts.profileImageUrl,
      fullName: contacts.fullName,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
      nameGuess: contacts.nameGuess,
      source: contacts.source,
      keyFacts: contacts.keyFacts,
      sharedInterests: contacts.sharedInterests,
      opportunities: contacts.opportunities,
      statedCloseness: contacts.statedCloseness,
      relationshipScore: contacts.relationshipScore,
      priorityLevel: contacts.priorityLevel,
    })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), sql`${contacts.id} IN (${winnerId}::uuid, ${loserId}::uuid)`));
  const winnerRow = rows.find((r) => r.id === winnerId);
  const loserRow = rows.find((r) => r.id === loserId);
  if (!winnerRow) throw new Error(`mergeContacts: winner ${winnerId} not found`);
  if (!loserRow) throw new Error(`mergeContacts: loser ${loserId} not found`);

  // The survivor is the OLDER row, which is often the worse-named one ("jsmith42" from a
  // calendar invite, then "John Smith" from the address book). It takes the loser's name when
  // that is the better name for the same person (`shouldReplaceName`), or when the person
  // typed or confirmed the loser's name and not the winner's. The winner's old name is kept
  // on the merge record so undo can put it back.
  const winnerConfirmed = winnerRow.nameGuess?.source === "user";
  const takeLoserName =
    shouldReplaceName(winnerRow.fullName, loserRow.fullName, { confirmed: winnerConfirmed, email: winnerRow.email }) ||
    (loserRow.nameGuess?.source === "user" && !winnerConfirmed && winnerRow.fullName !== loserRow.fullName);
  const winnerName = takeLoserName
    ? [winnerRow.fullName, winnerRow.firstName ?? "", winnerRow.lastName ?? "", JSON.stringify(winnerRow.nameGuess ?? null)]
    : null;

  // Two columns that are never null, so what an unanswered one looks like is spelled out here.
  const takeScore =
    winnerRow.statedCloseness === null &&
    (loserRow.statedCloseness !== null || winnerRow.relationshipScore === IMPORT_DEFAULT_RELATIONSHIP_SCORE);
  const takePriority = winnerRow.priorityLevel === 0 && loserRow.priorityLevel > 0;
  const filledHere = [...(takeScore ? ["relationship_score"] : []), ...(takePriority ? ["priority_level"] : [])];
  const added = Object.fromEntries(
    Object.entries(JOINED_LISTS).map(([column, field]) => {
      const own = mergeFactList(null, winnerRow[field], Infinity).length;
      return [addedKey(column), mergeFactList(winnerRow[field], loserRow[field]).slice(own)];
    })
  );

  // Only a list that gains something is written: joining cuts at a limit, and an edit may hold more.
  const joinedLists = sql.join(
    Object.entries(JOINED_LISTS)
      .filter(([column]) => added[addedKey(column)]?.length)
      .map(([column, field]) => {
        const list = sql.identifier(column);
        return sql`${list} = ${factListMergeSql(sql`w.${list}`, loserRow[field])},`;
      }),
    sql` `
  );

  // Generated in JS so every pre-built statement in the batch can reference the archive row
  // it is writing into — nothing can read an id back mid-batch.
  const mergeId = crypto.randomUUID();
  const reason = options.reason ?? null;
  const confidence = options.confidence ?? null;

  // Which archive rows the path compression below is about to rewrite. Read here rather
  // than captured in the batch so unmerge can put them back: without this list, undoing a
  // merge in the middle of a chain would leave an older archive row pointing at the wrong
  // survivor. (A data-modifying CTE could capture it in-statement, but it would be updating
  // contact_merges twice in one statement, which is far harder to read than one SELECT.)
  const compressed = await db
    .select({ id: contactMerges.id })
    .from(contactMerges)
    .where(and(eq(contactMerges.userId, userId), eq(contactMerges.winnerContactId, loserId)));
  const compressedIds = compressed.map((r) => r.id);

  // Someone found in the mailbox can be the last sign of it, and only the survivor's origin is kept.
  await markProjectsBeforeMailGoes(userId);
  await runAtomicWrite(db, (tx) => {
    const statements: AtomicStatement[] = [];

    // 1. Archive the loser whole, BEFORE anything mutates it.
    //
    // `to_jsonb(c)` over the row, never a drizzle select: `closeness_breakdown` exists in
    // the database but is deliberately undeclared in schema.ts, so a typed projection
    // would drop it from the snapshot silently and unmerge would restore a contact that
    // had quietly lost a column.
    statements.push(
      tx.execute(sql`
        INSERT INTO contact_merges (
          id, user_id, winner_contact_id, loser_contact_id, loser_snapshot,
          repointed, deleted, status, reason, confidence
        )
        SELECT ${mergeId}::uuid, c.user_id, ${winnerId}::uuid, c.id, to_jsonb(c),
               ${JSON.stringify({ contact_merges: compressedIds, ...added, ...(winnerName ? { [WINNER_NAME_KEY]: winnerName } : {}) })}::jsonb
               || jsonb_build_object(
                 ${FILLED_KEY}::text, (
                   SELECT coalesce(jsonb_agg(col), '[]'::jsonb)
                     FROM jsonb_array_elements_text(${JSON.stringify([...FILLED_COLUMNS, ...(takeLoserName ? [] : ["first_name", "last_name"])])}::jsonb) col
                    WHERE to_jsonb(w) ->> col IS NULL AND to_jsonb(c) ->> col IS NOT NULL
                      AND NOT (col = 'constellation_pin' AND c.constellation_pin = 'out')
                 ) || ${JSON.stringify(filledHere)}::jsonb,
                 ${FILLED_ON_KEY}::text, jsonb_build_array(w.id, w.first_interaction_at, w.last_interaction_at, w.relationship_score::text),
                 ${FILLED_STAMPS_KEY}::text, jsonb_build_array(jsonb_build_object(${sql.join(Object.values(STAMPED_COLUMNS).map((key) => sql`${key}::text, w.field_sources -> ${key}::text`), sql`, `)})::text)
               ),
               '{}'::jsonb, 'in_progress', ${reason}::text, ${confidence}::real
          FROM contacts c JOIN contacts w ON w.id = ${winnerId}::uuid AND w.user_id = c.user_id
         WHERE c.id = ${loserId}::uuid AND c.user_id = ${userId}
      `)
    );

    // 2. Fold the loser's fields into the winner. COALESCE = fill blanks only, never
    //    clobber; LEAST/GREATEST widen the interaction window.
    statements.push(
      tx.execute(sql`
        UPDATE contacts w
           SET company              = COALESCE(w.company, l.company),
               company_id           = COALESCE(w.company_id, l.company_id),
               title                = COALESCE(w.title, l.title),
               email                = COALESCE(w.email, l.email),
               phone                = COALESCE(w.phone, l.phone),
               linkedin_url         = COALESCE(w.linkedin_url, l.linkedin_url),
               x_handle             = COALESCE(w.x_handle, l.x_handle),
               website              = COALESCE(w.website, l.website),
               location             = COALESCE(w.location, l.location),
               school               = COALESCE(w.school, l.school),
               -- Where a value came from travels with it, or a detail read out of mail would
               -- pass for one the winner's own source vouches for.
               field_sources        = ${restamped(
                 Object.entries(STAMPED_COLUMNS).map(([name, key]) => ({
                   key,
                   when: sql`w.${sql.identifier(name)} IS NULL AND l.${sql.identifier(name)} IS NOT NULL`,
                   // One that names no source says no more than none.
                   stamp: sql`CASE WHEN l.field_sources -> ${key}::text ->> 's' <> '' THEN l.field_sources -> ${key}::text ELSE ${JSON.stringify(stampInTransit(loserRow.source, key))}::jsonb END`,
                 }))
               )},
               ${takeLoserName
                 ? sql`full_name = l.full_name, name_guess = l.name_guess, name_pronunciation = l.name_pronunciation,
               first_name           = COALESCE(l.first_name, w.first_name),
               last_name            = COALESCE(l.last_name, w.last_name),`
                 : sql`first_name           = COALESCE(w.first_name, l.first_name),
               last_name            = COALESCE(w.last_name, l.last_name),`}
               preferred_name       = COALESCE(w.preferred_name, l.preferred_name),
               profile_image_url    = COALESCE(w.profile_image_url, l.profile_image_url),
               -- The source travels with whichever photo survives.
               profile_image_source = CASE WHEN w.profile_image_url IS NULL THEN l.profile_image_source
                                           ELSE w.profile_image_source END,
               -- A merge must never turn a real person into a tour example (removal would
               -- then delete them) nor keep an example label on a winner that now holds
               -- real data. Only when neither side is an example does the usual fill apply.
               source               = CASE
                                        WHEN l.source = ${TOUR_EXAMPLE_SOURCE} THEN w.source
                                        WHEN w.source = ${TOUR_EXAMPLE_SOURCE} THEN l.source
                                        ELSE COALESCE(w.source, l.source)
                                      END,
               how_met              = COALESCE(w.how_met, l.how_met),
               met_context          = COALESCE(w.met_context, l.met_context),
               date_met             = COALESCE(w.date_met, l.date_met),
               industry             = COALESCE(w.industry, l.industry),
               ai_summary           = COALESCE(w.ai_summary, l.ai_summary),
               bluesky_handle       = COALESCE(w.bluesky_handle, l.bluesky_handle),
               mastodon_acct        = COALESCE(w.mastodon_acct, l.mastodon_acct),
               -- "Keep off the map" was said of the duplicate: taking it over would hide the contact kept.
               constellation_pin    = COALESCE(w.constellation_pin, nullif(l.constellation_pin, 'out')),
               stated_closeness     = COALESCE(w.stated_closeness, l.stated_closeness),
               ${takeScore ? sql`relationship_score = l.relationship_score,` : sql``}
               ${takePriority ? sql`priority_level = l.priority_level,` : sql``}
               -- Two follow-ups booked: the winner's stands. The other keeps its own reminder.
               next_follow_up_at    = COALESCE(w.next_follow_up_at, l.next_follow_up_at),
               follow_up_status     = CASE WHEN w.next_follow_up_at IS NULL AND l.next_follow_up_at IS NOT NULL
                                           THEN l.follow_up_status ELSE w.follow_up_status END,
               -- A rhythm is one answer in four columns, never half of each.
               cadence_days         = COALESCE(w.cadence_days, l.cadence_days),
               cadence_phrase       = CASE WHEN w.cadence_days IS NULL THEN l.cadence_phrase ELSE w.cadence_phrase END,
               cadence_source       = CASE WHEN w.cadence_days IS NULL THEN l.cadence_source ELSE w.cadence_source END,
               cadence_set_at       = CASE WHEN w.cadence_days IS NULL THEN l.cadence_set_at ELSE w.cadence_set_at END,
               ${joinedLists}
               notes                = CASE
                                        WHEN l.notes IS NULL OR btrim(l.notes) = '' THEN w.notes
                                        WHEN w.notes IS NULL OR btrim(w.notes) = '' THEN l.notes
                                        ELSE w.notes || E'\n\n' || l.notes
                                      END,
               first_interaction_at = LEAST(w.first_interaction_at, l.first_interaction_at),
               last_interaction_at  = GREATEST(w.last_interaction_at, l.last_interaction_at),
               embedding_stale_at   = now(),
               updated_at           = now()
          FROM contacts l
         WHERE w.id = ${winnerId}::uuid
           AND l.id = ${loserId}::uuid
           AND w.user_id = ${userId} AND l.user_id = ${userId}
      `)
    );

    // 3. Path-compress earlier merges. Without this, A -> B followed by B -> C leaves A's
    //    archive row naming B, a contact that no longer exists, and alias resolution needs
    //    a recursive CTE with no termination guarantee.
    statements.push(
      tx.execute(sql`
        UPDATE contact_merges
           SET winner_contact_id = ${winnerId}::uuid
         WHERE winner_contact_id = ${loserId}::uuid AND user_id = ${userId}
      `)
    );

    // 4a. Straightforward repoints.
    for (const { table, column, scoped } of REPOINTED_TABLES) {
      const tableRef = sql.raw(table);
      const columnRef = sql.raw(column);
      const scope = scoped ? sql` AND user_id = ${userId}` : sql``;
      statements.push(
        recordMoved(
          tx,
          mergeId,
          table === "note_batches" ? "note_batches.seed_contact_id" : table,
          sql`UPDATE ${tableRef} SET ${columnRef} = ${winnerId}::uuid
               WHERE ${columnRef} = ${loserId}::uuid${scope}
           RETURNING id`
        )
      );
    }

    // 4b. contact_tags: unique on (contact_id, tag_id), so a tag both contacts carry
    //     collides. Move what does not collide, archive-and-drop the rest. Postgres has no
    //     ON CONFLICT for UPDATE, hence the NOT EXISTS guard.
    statements.push(
      recordMoved(
        tx,
        mergeId,
        "contact_tags",
        sql`UPDATE contact_tags t SET contact_id = ${winnerId}::uuid
             WHERE t.contact_id = ${loserId}::uuid
               AND NOT EXISTS (
                 SELECT 1 FROM contact_tags w
                  WHERE w.contact_id = ${winnerId}::uuid AND w.tag_id = t.tag_id)
         RETURNING id`
      )
    );
    statements.push(
      recordDeleted(
        tx,
        mergeId,
        "contact_tags",
        sql`DELETE FROM contact_tags WHERE contact_id = ${loserId}::uuid
         RETURNING to_jsonb(contact_tags) AS row`
      )
    );

    // 4b'. contact_career_moves: unique on (user_id, contact_id, dedupe_key), so a move both
    //      contacts logged (the same person, researched twice) collides. Same shape as
    //      contact_tags: move what does not collide, archive-and-drop the duplicate.
    statements.push(
      recordMoved(
        tx,
        mergeId,
        "contact_career_moves",
        sql`UPDATE contact_career_moves j SET contact_id = ${winnerId}::uuid
             WHERE j.contact_id = ${loserId}::uuid AND j.user_id = ${userId}
               AND NOT EXISTS (
                 SELECT 1 FROM contact_career_moves w
                  WHERE w.user_id = ${userId}
                    AND w.contact_id = ${winnerId}::uuid
                    AND w.dedupe_key = j.dedupe_key)
         RETURNING id`
      )
    );
    statements.push(
      recordDeleted(
        tx,
        mergeId,
        "contact_career_moves",
        sql`DELETE FROM contact_career_moves
             WHERE contact_id = ${loserId}::uuid AND user_id = ${userId}
         RETURNING to_jsonb(contact_career_moves) AS row`
      )
    );

    // 4b''. job_posting_matches: unique on (user_id, posting_id, contact_id), so a posting
    //       matched to both contacts collides. Same shape as contact_tags: move what does not
    //       collide, archive-and-drop the duplicate (the winner's own match already says it).
    //       ON DELETE CASCADE, so without this every match was deleted with the loser.
    statements.push(
      recordMoved(
        tx,
        mergeId,
        "job_posting_matches",
        sql`UPDATE job_posting_matches j SET contact_id = ${winnerId}::uuid
             WHERE j.contact_id = ${loserId}::uuid AND j.user_id = ${userId}
               AND NOT EXISTS (
                 SELECT 1 FROM job_posting_matches w
                  WHERE w.user_id = ${userId}
                    AND w.contact_id = ${winnerId}::uuid
                    AND w.posting_id = j.posting_id)
         RETURNING id`
      )
    );
    statements.push(
      recordDeleted(
        tx,
        mergeId,
        "job_posting_matches",
        sql`DELETE FROM job_posting_matches
             WHERE contact_id = ${loserId}::uuid AND user_id = ${userId}
         RETURNING to_jsonb(job_posting_matches) AS row`
      )
    );

    // 4c. interaction_mentions: unique on (interaction_id, contact_id). The interactions
    //     repoint above may have just produced pairs that now collide.
    statements.push(
      recordMoved(
        tx,
        mergeId,
        "interaction_mentions",
        sql`UPDATE interaction_mentions m SET contact_id = ${winnerId}::uuid
             WHERE m.contact_id = ${loserId}::uuid AND m.user_id = ${userId}
               AND NOT EXISTS (
                 SELECT 1 FROM interaction_mentions w
                  WHERE w.interaction_id = m.interaction_id
                    AND w.contact_id = ${winnerId}::uuid)
         RETURNING id`
      )
    );
    statements.push(
      recordDeleted(
        tx,
        mergeId,
        "interaction_mentions",
        sql`DELETE FROM interaction_mentions
             WHERE contact_id = ${loserId}::uuid AND user_id = ${userId}
         RETURNING to_jsonb(interaction_mentions) AS row`
      )
    );

    // 4c-2. memory_chunks.contact_ids: everyone a passage names, as a uuid[] with no foreign
    //     key — so nothing in the database moves or cascades it, and a merged-away id would
    //     sit in the index forever while the note stopped being findable from the person who
    //     survived. Without this the loser's passages were cascade-deleted with its contact
    //     row (`contact_id` is ON DELETE CASCADE) and only came back when the sweep next ran.
    //
    //     Two cases, recorded under separate labels because the archive stores ids and the
    //     rewrite is only reversible if unmerge knows which one it is undoing:
    //      - collapsed: the passage named BOTH people, so the pair dedupes to one element and
    //        undoing means putting the loser back, not swapping.
    //      - replaced: it named only the loser, so undoing is a straight swap.
    //     ORDER MATTERS. Collapse first: run the replace first and a passage naming both ends
    //     up holding the winner twice, with nothing left for the collapse to match.
    statements.push(
      recordMoved(
        tx,
        mergeId,
        "memory_chunks.contact_ids.collapsed",
        sql`UPDATE memory_chunks SET contact_ids = array_remove(contact_ids, ${loserId}::uuid)
             WHERE user_id = ${userId}
               AND ${loserId}::uuid = ANY(contact_ids)
               AND ${winnerId}::uuid = ANY(contact_ids)
         RETURNING id`
      )
    );
    statements.push(
      recordMoved(
        tx,
        mergeId,
        "memory_chunks.contact_ids.replaced",
        sql`UPDATE memory_chunks
               SET contact_ids = array_replace(contact_ids, ${loserId}::uuid, ${winnerId}::uuid)
             WHERE user_id = ${userId}
               AND ${loserId}::uuid = ANY(contact_ids)
         RETURNING id`
      )
    );

    // 4c-2b. radar_opportunities.related_contact_ids: the people an opportunity connects to
    //     (who is going, who can introduce, who works there), a uuid[] with no foreign key.
    //     Same two cases as memory_chunks above, in the same order, for the same reason.
    statements.push(
      recordMoved(
        tx,
        mergeId,
        "radar_opportunities.related_contact_ids.collapsed",
        sql`UPDATE radar_opportunities SET related_contact_ids = array_remove(related_contact_ids, ${loserId}::uuid)
             WHERE user_id = ${userId}
               AND ${loserId}::uuid = ANY(related_contact_ids)
               AND ${winnerId}::uuid = ANY(related_contact_ids)
         RETURNING id`
      )
    );
    statements.push(
      recordMoved(
        tx,
        mergeId,
        "radar_opportunities.related_contact_ids.replaced",
        sql`UPDATE radar_opportunities
               SET related_contact_ids = array_replace(related_contact_ids, ${loserId}::uuid, ${winnerId}::uuid)
             WHERE user_id = ${userId}
               AND ${loserId}::uuid = ANY(related_contact_ids)
         RETURNING id`
      )
    );


    // 4c-3. email_sends.contact_ids: everyone a send is addressed to, as a jsonb array of id
    //     strings with no foreign key. Every reader is keyed by the contact (the contact
    //     page's pending/failed sends, reply targets, the outbox's "Emailed: …" log), so a
    //     merged-away id made a send in flight vanish from the survivor's page and lose its
    //     timeline entry. Same two cases as memory_chunks above, in the same order, for the
    //     same reason; element order is kept (WITH ORDINALITY) so the first recipient stays
    //     first.
    statements.push(
      recordMoved(
        tx,
        mergeId,
        "email_sends.contact_ids.collapsed",
        sql`UPDATE email_sends
               SET contact_ids = (
                     SELECT coalesce(jsonb_agg(x.e ORDER BY x.i), '[]'::jsonb)
                       FROM jsonb_array_elements_text(contact_ids) WITH ORDINALITY AS x(e, i)
                      WHERE x.e <> ${loserId}::text)
             WHERE user_id = ${userId}
               AND jsonb_typeof(contact_ids) = 'array'
               AND contact_ids @> to_jsonb(ARRAY[${loserId}]::text[])
               AND contact_ids @> to_jsonb(ARRAY[${winnerId}]::text[])
         RETURNING id`
      )
    );
    statements.push(
      recordMoved(
        tx,
        mergeId,
        "email_sends.contact_ids.replaced",
        sql`UPDATE email_sends
               SET contact_ids = (
                     SELECT jsonb_agg(CASE WHEN x.e = ${loserId}::text THEN ${winnerId}::text ELSE x.e END ORDER BY x.i)
                       FROM jsonb_array_elements_text(contact_ids) WITH ORDINALITY AS x(e, i))
             WHERE user_id = ${userId}
               AND jsonb_typeof(contact_ids) = 'array'
               AND contact_ids @> to_jsonb(ARRAY[${loserId}]::text[])
         RETURNING id`
      )
    );

    // 4d. ai_suggestions carries contact ids inside a jsonb array with no FK. Rewrite in
    //     place — cheap, and guarded so it only touches rows that mention the loser.
    statements.push(
      tx.execute(sql`
        UPDATE ai_suggestions
           SET related_contact_ids = (
                 SELECT jsonb_agg(DISTINCT CASE WHEN e = ${loserId} THEN ${winnerId} ELSE e END)
                   FROM jsonb_array_elements_text(related_contact_ids) e)
         WHERE user_id = ${userId}
           AND jsonb_typeof(related_contact_ids) = 'array'
           AND related_contact_ids @> to_jsonb(ARRAY[${loserId}]::text[])
      `)
    );

    // 4e. Derived rows that must NOT be moved.
    //
    // contact_briefs is keyed by contact_id (it IS the primary key) and its stored
    // `recentDiscussions` names interactions that just changed owner, so the winner's brief
    // is stale too — drop both and let it regenerate.
    statements.push(
      recordDeleted(
        tx,
        mergeId,
        "contact_briefs",
        sql`DELETE FROM contact_briefs
             WHERE user_id = ${userId}
               AND contact_id IN (${loserId}::uuid, ${winnerId}::uuid)
         RETURNING to_jsonb(contact_briefs) AS row`
      )
    );

    // relationship_digests: the loser's row cascades with the loser. The winner's watermark
    // describes only the winner's old thread, so it is cleared: the next pass re-reads the
    // merged history from the start. Not archived: unmerge leaves both contacts pending,
    // which re-derives exactly this.
    statements.push(
      tx.execute(sql`
        UPDATE relationship_digests
           SET watermark_at = NULL, watermark_interaction_id = NULL, attempts = 0
         WHERE user_id = ${userId} AND contact_id = ${winnerId}::uuid
      `)
    );
    // A relationship kind the person removed ("Not right?") on the loser stays removed on the
    // winner, or the next pass would set a kind again. Not archived, like the reset above.
    statements.push(
      tx.execute(sql`
        INSERT INTO relationship_digests (contact_id, user_id, relationship)
        SELECT ${winnerId}::uuid, user_id, relationship
          FROM relationship_digests
         WHERE contact_id = ${loserId}::uuid AND user_id = ${userId} AND relationship->>'removed' = 'true'
        ON CONFLICT (contact_id) DO UPDATE SET relationship = excluded.relationship
         WHERE coalesce(relationship_digests.relationship->>'removed', '') <> 'true'
      `)
    );

    // contact_profiles is unique on (user_id, contact_id) and only one may survive. Move
    // the loser's only if the winner has none; otherwise the winner's stands.
    statements.push(
      recordMoved(
        tx,
        mergeId,
        "contact_profiles",
        sql`UPDATE contact_profiles p SET contact_id = ${winnerId}::uuid
             WHERE p.contact_id = ${loserId}::uuid AND p.user_id = ${userId}
               AND NOT EXISTS (
                 SELECT 1 FROM contact_profiles w
                  WHERE w.user_id = ${userId} AND w.contact_id = ${winnerId}::uuid)
         RETURNING id`
      )
    );
    statements.push(
      recordDeleted(
        tx,
        mergeId,
        "contact_profiles",
        sql`DELETE FROM contact_profiles
             WHERE contact_id = ${loserId}::uuid AND user_id = ${userId}
         RETURNING to_jsonb(contact_profiles) AS row`
      )
    );

    // recommendations: at most one LIVE row per (user, contact, kind), so the loser's live
    // cards could collide with the winner's. They are archived rather than moved, and the
    // next run raises whatever is still true about the merged person. Unmerge restores them
    // from the archive like any other deleted row.
    statements.push(
      recordDeleted(
        tx,
        mergeId,
        "recommendations",
        sql`DELETE FROM recommendations
             WHERE contact_id = ${loserId}::uuid AND user_id = ${userId}
         RETURNING to_jsonb(recommendations) AS row`
      )
    );

    // contact_embeddings: the loser's whole-contact vector encodes the loser's text, which
    // the fold in step 2 has just changed anyway — delete it and let the rebuild run.
    // Source-bearing rows (a meeting, a note) still describe real material, so those move,
    // guarded against the (user_id, contact_id, source_type, source_id) unique index.
    //
    // Raw SQL, never a drizzle round-trip: `embedding_vector` is runtime-managed and
    // undeclared, and reading these rows through the ORM would drop it.
    statements.push(
      recordDeleted(
        tx,
        mergeId,
        "contact_embeddings",
        sql`DELETE FROM contact_embeddings
             WHERE user_id = ${userId} AND contact_id = ${loserId}::uuid
               AND source_id IS NULL
         RETURNING to_jsonb(contact_embeddings) - 'embedding_vector' AS row`
      )
    );
    statements.push(
      recordMoved(
        tx,
        mergeId,
        "contact_embeddings",
        sql`UPDATE contact_embeddings e SET contact_id = ${winnerId}::uuid
             WHERE e.contact_id = ${loserId}::uuid AND e.user_id = ${userId}
               AND NOT EXISTS (
                 SELECT 1 FROM contact_embeddings w
                  WHERE w.user_id = ${userId} AND w.contact_id = ${winnerId}::uuid
                    AND w.source_type = e.source_type
                    AND w.source_id IS NOT DISTINCT FROM e.source_id)
         RETURNING id`
      )
    );
    statements.push(
      recordDeleted(
        tx,
        mergeId,
        "contact_embeddings",
        sql`DELETE FROM contact_embeddings
             WHERE user_id = ${userId} AND contact_id = ${loserId}::uuid
         RETURNING to_jsonb(contact_embeddings) - 'embedding_vector' AS row`
      )
    );

    // 4f. Suggestions are left to the cascade. Every pair naming the loser — including the
    //     (winner, loser) pair this merge resolves — is deleted when the loser row goes, and
    //     repointing them onto the winner instead would collide with the (user, a, b) unique
    //     index wherever the winner already had a pair with the same third contact. Pairs
    //     naming only the winner must survive untouched: a merge with one contact says
    //     nothing about whether the winner also duplicates somebody else, and marking those
    //     resolved would silently discard a dismissal the user had not made.

    // 5. The loser row. ALWAYS LAST — most child FKs cascade, so this running any earlier
    //    would take rows with it that the statements above still needed to move.
    statements.push(
      tx.execute(sql`
        DELETE FROM contacts WHERE id = ${loserId}::uuid AND user_id = ${userId}
      `)
    );
    statements.push(
      tx.execute(sql`
        UPDATE contact_merges SET status = 'done' WHERE id = ${mergeId}::uuid
      `)
    );

    return statements;
  });
  contactCountChanged(userId);

  await releaseOrphanedLoserPhoto(userId, mergeId, {
    winner: rows.find((r) => r.id === winnerId)?.profileImageUrl ?? null,
    loser: rows.find((r) => r.id === loserId)?.profileImageUrl ?? null,
  });

  if (!options.deferInvalidation) await invalidateAfterMerge(userId, winnerId);

  return { mergeId, winnerId, loserId };
}

/**
 * Recompute what the merge invalidated.
 *
 * Deliberately outside the transaction: these are best-effort recomputes, and a provider
 * outage must not roll back a merge that has already landed correctly.
 */
export async function invalidateAfterMerge(userId: string, winnerId: string) {
  await scheduleEmbeddingRebuild(userId, winnerId);
  await markCohortDirty(userId);
  // Without the rescore the winner reads as never-scored, which triggers a full-network
  // recalibration on the user's next page view rather than a one-contact update.
  await rescoreContact(userId, winnerId);
}

/**
 * Up to this many survivors are rescored one by one against the stored distribution; past it,
 * the whole network is recalibrated once instead. A rescore is two dependent round trips per
 * contact, a recalibration a fixed handful plus one write per 500 contacts — so for a bulk
 * sweep the recalibration is cheaper, and for the usual one or two merges on a page render it
 * is not.
 */
const RESCORE_ONE_BY_ONE_MAX = 5;

/**
 * `invalidateAfterMerge` for many survivors at once, for bulk callers that deferred it
 * (`mergeConfidentDuplicates`). The same three effects in a bounded number of statements
 * rather than a handful per survivor: one UPDATE marks every embedding stale and ONE batched
 * rebuild is deferred past the response, the cohort is marked dirty once, and closeness is
 * either rescored per survivor (few) or recalibrated for the network (many).
 *
 * The deferred rebuild does not clear `embedding_stale_at`: it cannot tell a provider failure
 * from success. The backfill clears the marker without an API call once the stored vector's
 * hash matches, and re-embeds the row if the rebuild never landed.
 *
 * Best-effort per step like the loop it replaces: a failed rescore of one survivor does not
 * skip the others. A large merge only schedules the recalibration; the dirty mark is down
 * first, so the cron still drains a cohort a failed recalibration left behind.
 */
export async function invalidateAfterMerges(userId: string, winnerIds: Iterable<string>) {
  const ids = [...new Set(winnerIds)];
  if (ids.length === 0) return;
  if (ids.length === 1) return invalidateAfterMerge(userId, ids[0]);

  const db = await getDb();
  await db
    .update(contacts)
    .set({ embeddingStaleAt: new Date() })
    .where(and(eq(contacts.userId, userId), inArray(contacts.id, ids)));
  deferEmbeddingRebuilds(userId, ids);
  await markCohortDirty(userId);

  if (ids.length <= RESCORE_ONE_BY_ONE_MAX) {
    for (const id of ids) await rescoreContact(userId, id).catch(() => false);
  } else {
    // In the background, never inline: this runs inside the /contacts/duplicates render
    // (mergeConfidentDuplicates), which does not need the redrawn ranking, and a full rebuild
    // there cost the page seconds on a large network. Survivors keep their previous scores
    // meanwhile, so nobody reads as unscored; the cohort is already marked dirty above.
    scheduleRecalibration(userId);
  }
}

/**
 * One batched embedding rebuild after the response. Same `after()`-or-macrotask shape as
 * `deferEmbeddingRebuild` in `contact-writes.ts`, and for the same reasons: `after()` throws
 * outside a request scope, and a bare call would race the caller's own writes.
 */
function deferEmbeddingRebuilds(userId: string, contactIds: string[]) {
  const task = async () => {
    try {
      await rebuildContactEmbeddingsBatch(userId, contactIds);
    } catch {
      // Left stale on purpose; the backfill picks it up.
    }
  };
  try {
    after(task);
  } catch {
    setTimeout(() => void task(), 0);
  }
}

/**
 * Follow a merged contact id to the contact that survives.
 *
 * Cheap and safe to call with any id: an id that was never merged returns itself.
 * `winner_contact_id` is path-compressed on every merge, so this is one lookup rather than
 * a walk.
 */
export async function resolveContactId(userId: string, contactId: string): Promise<string> {
  const db = await getDb();
  const [row] = await db
    .select({ winnerContactId: contactMerges.winnerContactId })
    .from(contactMerges)
    .where(
      and(eq(contactMerges.userId, userId), eq(contactMerges.loserContactId, contactId))
    )
    .limit(1);
  return row?.winnerContactId ?? contactId;
}

/**
 * Undo a merge.
 *
 * Best-effort by design. The winner has been live since the merge, so a repointed row may
 * have been edited or deleted in the meantime; every restore is guarded on the row still
 * being where the archive said it was, and a row that moved on is simply left alone rather
 * than resurrected in the wrong place.
 *
 * Merges in a chain may be undone in any order — see the note on `stillMerged` below.
 */
/**
 * The fold is COALESCE(winner, loser), so the loser's photo survives only when the winner
 * had none. Otherwise its Blob object is orphaned: delete it, and null it in the archive so
 * an unmerge restores the contact photo-less (the backfill re-resolves it) rather than
 * pointing at nothing. Best-effort and after the commit: never worth failing a merge over.
 */
async function releaseOrphanedLoserPhoto(
  userId: string,
  mergeId: string,
  photos: { winner: string | null; loser: string | null }
) {
  if (photos.winner === null || !isAvatarBlobUrl(photos.loser) || photos.loser === photos.winner) {
    return;
  }
  try {
    await deleteAvatarBlobs([photos.loser]);
    const db = await getDb();
    await db.execute(sql`
      UPDATE contact_merges
         SET loser_snapshot = jsonb_set(loser_snapshot, '{profile_image_url}', 'null'::jsonb)
       WHERE id = ${mergeId}::uuid AND user_id = ${userId}
    `);
  } catch {
    // See above.
  }
}

export async function unmergeContacts(userId: string, mergeId: string): Promise<MergeResult> {
  forgetDuplicateCount(userId);
  const db = await getDb();
  const [merge] = await db
    .select()
    .from(contactMerges)
    .where(and(eq(contactMerges.userId, userId), eq(contactMerges.id, mergeId)))
    .limit(1);
  if (!merge) throw new Error(`unmergeContacts: merge ${mergeId} not found`);

  const [winner] = await db
    .select({ id: contacts.id, fieldSources: contacts.fieldSources })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), eq(contacts.id, merge.winnerContactId)))
    .limit(1);
  if (!winner) {
    throw new Error("unmergeContacts: the surviving contact no longer exists");
  }

  // Undoing merges out of order is allowed, and works, because of path compression: this
  // row's `winner_contact_id` is rewritten forward on every subsequent merge, so it always
  // names the contact that is alive right now and holds this merge's rows. Undoing A -> B
  // after B -> C pulls A's own recorded children back out of C, which is exactly right.
  //
  // The check below is therefore not about ordering. It catches the one genuinely broken
  // case: the surviving contact has been hard-deleted (`deleteContact`), so the rows this
  // merge recorded went with it and there is nothing left to give back.
  const [stillMerged] = await db
    .select({ id: contactMerges.id })
    .from(contactMerges)
    .where(
      and(eq(contactMerges.userId, userId), eq(contactMerges.loserContactId, merge.winnerContactId))
    )
    .limit(1);
  if (stillMerged) {
    throw new Error(
      "unmergeContacts: the surviving contact is itself merged away; undo that merge first"
    );
  }

  const repointed = (merge.repointed ?? {});
  const deleted = (merge.deleted ?? {});
  const loserId = merge.loserContactId;
  const winnerId = merge.winnerContactId;

  const filled = repointed[FILLED_KEY] ?? [];
  const [filledOn, firstTouch, lastTouch, scoreBefore] = (repointed[FILLED_ON_KEY] ?? []) as (string | null)[];
  // Everybody else merged into the same contact, and what they knew of what this one filled.
  const others = (
    await db
      .select()
      .from(contactMerges)
      .where(and(eq(contactMerges.userId, userId), eq(contactMerges.winnerContactId, winnerId), ne(contactMerges.id, mergeId)))
      .orderBy(contactMerges.mergedAt)
  ).filter((other) => other.repointed[FILLED_ON_KEY]?.[0] === winnerId);
  const rest: Record<string, unknown> = {};
  // The stamp each blank goes back to: that of whoever's value takes its place, or else the
  // winner's own from before. A merge that didn't record that one didn't change it either.
  const recorded = recordedStamps(repointed);
  const ownStamps: StampRecord = {};
  const nextStamps: StampRecord = {};
  for (const name of filled) {
    // Those come with the column they go with. A photo may have been deleted with the contact.
    if (name === "company_id" || name === "relationship_score" || name === "profile_image_url") continue;
    const from = others.find((other) => other.loserSnapshot[name])?.loserSnapshot;
    if (from) for (const column of [name, ...(GOES_WITH[name] ?? [])]) rest[column] = from[column];
    const key = STAMPED_COLUMNS[name];
    if (!key) continue;
    ownStamps[key] = key in recorded ? recorded[key] : (winner.fieldSources?.[key] ?? null);
    const theirs = (from?.field_sources as FieldSources | null | undefined)?.[key];
    nextStamps[key] = from ? (theirs?.s ? theirs : stampInTransit(from.source as string | null, key)) : ownStamps[key];
  }
  const touches = (name: string) => others.flatMap((other) => (other.loserSnapshot[name] ? [new Date(other.loserSnapshot[name] as string).toISOString()] : [])).sort();
  rest.first_interaction_at = touches("first_interaction_at")[0] ?? null;
  rest.last_interaction_at = touches("last_interaction_at").at(-1) ?? null;

  // The columns the snapshot may actually be inserted into.
  //
  // `sort_key`, `linkedin_slug` and `search_tsv` are GENERATED ALWAYS ... STORED. They are
  // present in the snapshot, because it was taken with `to_jsonb(c)` over the whole row, but
  // Postgres rejects any INSERT that names them — so the restore needs an explicit column
  // list, and `INSERT INTO contacts SELECT *` cannot work. Asking the catalogue rather than
  // hardcoding the three means a generated column added later does not break unmerge.
  //
  // Read outside the batch: pre-built statements cannot consume a result mid-flight.
  const catalogue = await db.execute(sql`
    SELECT column_name FROM information_schema.columns
     WHERE table_name = 'contacts' AND table_schema = current_schema()
       AND is_generated = 'NEVER'
     ORDER BY ordinal_position
  `);
  const catalogueRows = (Array.isArray(catalogue) ? catalogue : catalogue.rows) as {
    column_name: string;
  }[];
  const snapshot = merge.loserSnapshot;
  const restoreColumns = catalogueRows
    .map((r) => r.column_name)
    .filter((name) => Object.hasOwn(snapshot, name));
  if (!restoreColumns.includes("id")) {
    throw new Error("unmergeContacts: snapshot is missing the contact id");
  }
  // Only the insertable keys reach jsonb_populate_record. Passing the generated ones
  // through would make it cast `search_tsv`'s rendered text back to tsvector.
  const restorePayload = Object.fromEntries(
    restoreColumns.map((name) => [name, snapshot[name] ?? null])
  );

  await runAtomicWrite(db, (tx) => {
    const statements: AtomicStatement[] = [];

    // 1. Bring the contact row back, with its original id so every id held elsewhere
    //    (note-batch results, chat recommendations) becomes valid again.
    //
    //    `restoreColumns` (above) is why this names its columns explicitly.
    const columnList = sql.join(
      restoreColumns.map((name) => sql.raw(`"${name}"`)),
      sql`, `
    );
    statements.push(
      tx.execute(sql`
        INSERT INTO contacts (${columnList})
        SELECT ${columnList}
          FROM jsonb_populate_record(NULL::contacts, ${JSON.stringify(restorePayload)}::jsonb)
        ON CONFLICT (id) DO NOTHING
      `)
    );

    // 1a. Both sides say so on their own row. A description may have been copied from the other, or
    //     written from their mail, and the record of this merge goes when either of them is deleted.
    statements.push(
      tx.execute(sql`
        UPDATE contacts SET merge_undone = 1
         WHERE user_id = ${userId} AND id IN (${winnerId}::uuid, ${loserId}::uuid)
      `)
    );

    // 1b. The winner's own name, when the merge gave it the loser's — and only if nobody has
    //     renamed it since (it still carries exactly the name the loser had).
    const winnerName = repointed[WINNER_NAME_KEY];
    if (winnerName?.length === 4 && typeof snapshot.full_name === "string") {
      const [fullName, firstName, lastName, guess] = winnerName;
      statements.push(
        tx.execute(sql`
          UPDATE contacts
             SET full_name = ${fullName}, first_name = NULLIF(${firstName}, ''),
                 last_name = NULLIF(${lastName}, ''), name_guess = NULLIF(${guess}::jsonb, 'null'::jsonb),
                 name_pronunciation = NULL,
                 embedding_stale_at = now(), updated_at = now()
           WHERE id = ${winnerId}::uuid AND user_id = ${userId} AND full_name = ${snapshot.full_name}
        `)
      );
    }

    // 2. Move the recorded rows back, each guarded on still belonging to the winner.
    for (const { table, column } of REPOINTED_TABLES) {
      const label = table === "note_batches" ? "note_batches.seed_contact_id" : table;
      const ids = repointed[label];
      if (!ids?.length) continue;
      statements.push(
        tx.execute(sql`
          UPDATE ${sql.raw(table)} SET ${sql.raw(column)} = ${loserId}::uuid
           WHERE id = ANY(${sql`ARRAY[${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}]`})
             AND ${sql.raw(column)} = ${winnerId}::uuid
        `)
      );
    }
    for (const table of [
      "contact_tags",
      "contact_career_moves",
      "job_posting_matches",
      "interaction_mentions",
      "contact_profiles",
      "contact_embeddings",
    ]) {
      const ids = repointed[table];
      if (!ids?.length) continue;
      statements.push(
        tx.execute(sql`
          UPDATE ${sql.raw(table)} SET contact_id = ${loserId}::uuid
           WHERE id = ANY(${sql`ARRAY[${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}]`})
             AND contact_id = ${winnerId}::uuid
        `)
      );
    }

    // 2a. The winner's blanks that the loser filled are blank again, or hold what somebody else
    //     merged into the winner knew, and the loser's notes come off. Only what still reads as
    //     it did on the loser: whatever was written since stays.
    //
    //     ponytail: not where the winner has itself been merged since. What the survivor holds
    //     may be its own, and nothing says which, so there it keeps the loser's details.
    if (filledOn === winnerId) {
      const column = (name: string) => sql.raw(`"${name}"`);
      const blank: Record<string, SQL> = {
        follow_up_status: sql`'none'`, priority_level: sql`0`,
        relationship_score: sql`coalesce(${scoreBefore ?? null}::int, ${IMPORT_DEFAULT_RELATIONSHIP_SCORE}::int)`,
      };
      const emptied = filled.filter((name) => restoreColumns.includes(name)).flatMap((name) => {
        // The score speaks for the closeness beside it, which may be the only one of the two the merge filled.
        const same = name === "relationship_score"
          ? sql`w.relationship_score = l.relationship_score AND w.stated_closeness IS NOT DISTINCT FROM l.stated_closeness`
          : sql`w.${column(name)} = l.${column(name)}`;
        const along = (GOES_WITH[name] ?? []).filter((other) => !filled.includes(other));
        return [name, ...along].map((each) =>
          sql`${column(each)} = CASE WHEN ${same} THEN ${blank[each] ? sql`coalesce(r.${column(each)}, ${blank[each]})` : sql`r.${column(each)}`} ELSE w.${column(each)} END,`);
      });
      for (const list of Object.keys(JOINED_LISTS)) {
        const keys = (...lists: unknown[]) => new Set(lists.flatMap((known) => mergeFactList(null, known, Infinity).map(factKey)));
        const knownToOthers = keys(...others.map((other) => other.loserSnapshot[list]));
        const theirs = keys(snapshot[list]);
        const gone = (repointed[addedKey(list)] ?? []).filter((fact) => theirs.has(factKey(fact)) && !knownToOthers.has(factKey(fact)));
        if (!gone.length) continue;
        emptied.push(sql`${column(list)} = (SELECT coalesce(jsonb_agg(f.v ORDER BY f.i), '[]'::jsonb)
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(w.${column(list)}) = 'array' THEN w.${column(list)} ELSE '[]'::jsonb END) WITH ORDINALITY f(v, i) WHERE NOT ${JSON.stringify(gone)}::jsonb @> f.v),`);
      }
      const sourced = filled.filter((name) => STAMPED_COLUMNS[name]);
      if (sourced.length) {
        const swaps = sourced.map((name) => ({
          key: STAMPED_COLUMNS[name],
          when: sql`w.${column(name)} = l.${column(name)}`,
          stamp: sql`${JSON.stringify(nextStamps[STAMPED_COLUMNS[name]] ?? null)}::jsonb`,
        }));
        emptied.push(sql`field_sources = ${restamped(swaps)},`);
      }
      if (filled.includes("profile_image_url")) {
        emptied.push(sql`profile_image_source = CASE WHEN w.profile_image_url = l.profile_image_url THEN NULL ELSE w.profile_image_source END,`);
      }
      // As whole paragraphs: "Investor" is also how the winner's own "Investor at Sequoia" begins.
      const gap = sql`E'\n\n'`;
      const [notes, theirs] = [sql`(${gap} || w.notes || ${gap})`, sql`(${gap} || l.notes || ${gap})`];
      emptied.push(sql`notes = CASE WHEN btrim(l.notes) <> '' AND strpos(${notes}, ${theirs}) > 0
        THEN nullif(btrim(left(${notes}, strpos(${notes}, ${theirs}) + 1) || substr(${notes}, strpos(${notes}, ${theirs}) + length(${theirs})), E'\n'), '')
        ELSE w.notes END,`);
      // After the interactions have gone back, so that what is left are the winner's own.
      const own = (which: SQL) =>
        sql`(SELECT ${which} FROM interactions WHERE contact_id = w.id AND user_id = w.user_id AND ${hasHappened()})`;
      statements.push(
        tx.execute(sql`
          UPDATE contacts w
             SET ${sql.join(emptied, sql` `)}
                 first_interaction_at = CASE WHEN w.first_interaction_at = l.first_interaction_at
                   THEN LEAST(${firstTouch}::timestamptz, r.first_interaction_at, ${own(sql`min(interaction_date)`)}) ELSE w.first_interaction_at END,
                 last_interaction_at = CASE WHEN w.last_interaction_at = l.last_interaction_at
                   THEN GREATEST(${lastTouch}::timestamptz, r.last_interaction_at, ${own(sql`max(interaction_date)`)}) ELSE w.last_interaction_at END,
                 embedding_stale_at = now(), updated_at = now()
            FROM jsonb_populate_record(NULL::contacts, ${JSON.stringify(restorePayload)}::jsonb) l,
                 jsonb_populate_record(NULL::contacts, ${JSON.stringify(rest)}::jsonb) r
           WHERE w.id = ${winnerId}::uuid AND w.user_id = ${userId}
        `)
      );
      // Those blanks were the winner's before the others came too, so undoing them empties these.
      for (const other of others) {
        const theirFilled = [...new Set([...(other.repointed[FILLED_KEY] ?? []), ...filled])];
        const since = other.mergedAt < merge.mergedAt ? other.repointed[FILLED_ON_KEY] : repointed[FILLED_ON_KEY];
        // Their record was taken with this merge's stamps on the blanks it now takes over, so it
        // gives way to this one's. Where this one has none, theirs is the winner's own.
        const known = Object.fromEntries(Object.entries(ownStamps).filter(([key]) => key in recorded));
        const stamps = [JSON.stringify({ ...ownStamps, ...recordedStamps(other.repointed), ...known })];
        const theirAdded = Object.fromEntries(Object.keys(JOINED_LISTS).map((list) =>
          [addedKey(list), [...new Set([...(other.repointed[addedKey(list)] ?? []), ...(repointed[addedKey(list)] ?? [])])]]));
        statements.push(
          tx.execute(sql`
            UPDATE contact_merges SET repointed = repointed || ${JSON.stringify({ [FILLED_KEY]: theirFilled, [FILLED_ON_KEY]: since, [FILLED_STAMPS_KEY]: stamps, ...theirAdded })}::jsonb
             WHERE id = ${other.id}::uuid AND user_id = ${userId}
          `)
        );
      }
    }

    // 2b. memory_chunks.contact_ids, the mirror of the merge's two cases. These id sets are
    //     disjoint, so unlike the merge side the order here is free.
    const collapsedChunks = repointed["memory_chunks.contact_ids.collapsed"] ?? [];
    if (collapsedChunks.length) {
      statements.push(
        tx.execute(sql`
          UPDATE memory_chunks SET contact_ids = contact_ids || ${loserId}::uuid
           WHERE user_id = ${userId}
             AND id = ANY(${sql`ARRAY[${sql.join(
               collapsedChunks.map((id) => sql`${id}::uuid`),
               sql`, `
             )}]`})
             AND NOT (${loserId}::uuid = ANY(contact_ids))
        `)
      );
    }
    const replacedChunks = repointed["memory_chunks.contact_ids.replaced"] ?? [];
    if (replacedChunks.length) {
      statements.push(
        tx.execute(sql`
          UPDATE memory_chunks
             SET contact_ids = array_replace(contact_ids, ${winnerId}::uuid, ${loserId}::uuid)
           WHERE user_id = ${userId}
             AND id = ANY(${sql`ARRAY[${sql.join(
               replacedChunks.map((id) => sql`${id}::uuid`),
               sql`, `
             )}]`})
        `)
      );
    }

    // 2b-2. radar_opportunities.related_contact_ids, the same mirror as memory_chunks.
    const collapsedOpportunities = repointed["radar_opportunities.related_contact_ids.collapsed"] ?? [];
    if (collapsedOpportunities.length) {
      statements.push(
        tx.execute(sql`
          UPDATE radar_opportunities SET related_contact_ids = related_contact_ids || ${loserId}::uuid
           WHERE user_id = ${userId}
             AND id = ANY(${sql`ARRAY[${sql.join(
               collapsedOpportunities.map((id) => sql`${id}::uuid`),
               sql`, `
             )}]`})
             AND NOT (${loserId}::uuid = ANY(related_contact_ids))
        `)
      );
    }
    const replacedOpportunities = repointed["radar_opportunities.related_contact_ids.replaced"] ?? [];
    if (replacedOpportunities.length) {
      statements.push(
        tx.execute(sql`
          UPDATE radar_opportunities
             SET related_contact_ids = array_replace(related_contact_ids, ${winnerId}::uuid, ${loserId}::uuid)
           WHERE user_id = ${userId}
             AND id = ANY(${sql`ARRAY[${sql.join(
               replacedOpportunities.map((id) => sql`${id}::uuid`),
               sql`, `
             )}]`})
        `)
      );
    }


    // 2c. email_sends.contact_ids, the same mirror. The collapsed sends get the loser back at
    //     the end; the replaced ones swap the winner back for the loser.
    const collapsedSends = repointed["email_sends.contact_ids.collapsed"] ?? [];
    if (collapsedSends.length) {
      statements.push(
        tx.execute(sql`
          UPDATE email_sends SET contact_ids = contact_ids || to_jsonb(ARRAY[${loserId}]::text[])
           WHERE user_id = ${userId}
             AND id = ANY(${sql`ARRAY[${sql.join(
               collapsedSends.map((id) => sql`${id}::uuid`),
               sql`, `
             )}]`})
             AND jsonb_typeof(contact_ids) = 'array'
             AND NOT contact_ids @> to_jsonb(ARRAY[${loserId}]::text[])
        `)
      );
    }
    const replacedSends = repointed["email_sends.contact_ids.replaced"] ?? [];
    if (replacedSends.length) {
      statements.push(
        tx.execute(sql`
          UPDATE email_sends
             SET contact_ids = (
                   SELECT jsonb_agg(CASE WHEN x.e = ${winnerId}::text THEN ${loserId}::text ELSE x.e END ORDER BY x.i)
                     FROM jsonb_array_elements_text(contact_ids) WITH ORDINALITY AS x(e, i))
           WHERE user_id = ${userId}
             AND id = ANY(${sql`ARRAY[${sql.join(
               replacedSends.map((id) => sql`${id}::uuid`),
               sql`, `
             )}]`})
             AND jsonb_typeof(contact_ids) = 'array'
             AND contact_ids @> to_jsonb(ARRAY[${winnerId}]::text[])
        `)
      );
    }

    // 3. Restore rows that were deleted rather than moved. ON CONFLICT DO NOTHING because
    //    the winner may legitimately have recreated an equivalent row since.
    for (const [table, rows] of Object.entries(deleted)) {
      if (!rows?.length) continue;
      statements.push(
        tx.execute(sql`
          INSERT INTO ${sql.raw(table)}
          SELECT * FROM jsonb_populate_recordset(
            NULL::${sql.raw(table)},
            ${JSON.stringify(rows)}::jsonb)
          ON CONFLICT DO NOTHING
        `)
      );
    }

    // 3b. The winner's description just came back with the mark it had. Where somebody else's
    //     summary, filled in by a merge, now stands beside it, that mark isn't true of both, and a
    //     hash that still matched would give it back.
    const winnerBrief = (deleted.contact_briefs as { contact_id: string; generated_at: string }[] | undefined)?.find((row) => row.contact_id === winnerId);
    if (winnerBrief && [filled, ...others.map((other) => other.repointed[FILLED_KEY] ?? [])].some((names) => names.includes("ai_summary"))) {
      statements.push(
        tx.execute(sql`
          UPDATE contact_briefs b SET mail_free = NULL, input_hash = NULL
            FROM contacts w
           WHERE b.contact_id = ${winnerId}::uuid AND b.user_id = ${userId}
             AND b.generated_at = ${winnerBrief.generated_at}::timestamptz
             AND w.id = b.contact_id AND w.user_id = b.user_id AND w.ai_summary IS NOT NULL
        `)
      );
    }

    // 4. Undo the path compression this merge applied, so an older archive row in the chain
    //    points back at the contact that has just come back.
    const compressedIds = repointed.contact_merges ?? [];
    if (compressedIds.length) {
      statements.push(
        tx.execute(sql`
          UPDATE contact_merges
             SET winner_contact_id = ${loserId}::uuid
           WHERE user_id = ${userId}
             AND id = ANY(${sql`ARRAY[${sql.join(
               compressedIds.map((id) => sql`${id}::uuid`),
               sql`, `
             )}]`})
             AND winner_contact_id = ${winnerId}::uuid
        `)
      );
    }

    // 5. The archive row goes last: while it exists, `resolveContactId` still redirects the
    //    restored id at the winner.
    statements.push(
      tx.execute(sql`DELETE FROM contact_merges WHERE id = ${mergeId}::uuid AND user_id = ${userId}`)
    );

    return statements;
  });
  contactCountChanged(userId);

  // An undo is the strongest "these are two people" there is. Recorded as a dismissal, so
  // neither the sweep (which re-runs on every duplicates-page render and skips only
  // dismissed pairs) nor a decision-model merge puts them back together — before this, an
  // undone automatic merge came straight back on the page refresh that followed the Undo.
  await dismissDuplicatePair(userId, winnerId, loserId, MERGE_UNDONE);

  // Both contacts changed; both need rescoring.
  await invalidateAfterMerge(userId, winnerId);
  await scheduleEmbeddingRebuild(userId, loserId);
  await rescoreContact(userId, loserId);

  return { mergeId, winnerId, loserId };
}

/**
 * Ends the reason of a pair the decision model kept apart. Shared, because the sweep reads it
 * back: such a pair waits for a person, even on a pass where the model cannot be asked again.
 */
export const HELD_FOR_REVIEW = " — held for review";

/**
 * On a pair already recorded: leave it as it stands (a dismissed pair must stay dismissed —
 * re-proposing it on every import is what makes a review queue useless), except that a hold
 * is written over an ordinary pending suggestion, or it would be lost.
 */
const keepUnlessHeld = {
  target: [duplicateSuggestions.userId, duplicateSuggestions.contactAId, duplicateSuggestions.contactBId],
  set: { reason: sql`excluded.reason`, confidence: sql`excluded.confidence` },
  setWhere: sql`${duplicateSuggestions.status} = 'pending' and excluded.reason like ${`%${HELD_FOR_REVIEW}`}`,
};

/**
 * Record a pair the app was not confident enough to merge on its own, for a human to decide.
 * Idempotent per pair.
 */
export async function recordDuplicateSuggestion(
  userId: string,
  contactIdA: string,
  contactIdB: string,
  reason: string,
  confidence: number
) {
  forgetDuplicateCount(userId);
  if (contactIdA === contactIdB) return;
  // Canonical ordering so "A and B" and "B and A" are the same row, not two.
  const [a, b] = contactIdA < contactIdB ? [contactIdA, contactIdB] : [contactIdB, contactIdA];
  const db = await getDb();
  await db
    .insert(duplicateSuggestions)
    .values({ userId, contactAId: a, contactBId: b, reason, confidence })
    .onConflictDoUpdate(keepUnlessHeld);
}

export type DuplicateSuggestionPair = {
  contactIdA: string;
  contactIdB: string;
  reason: string;
  confidence: number;
};

/** Rows per insert: five parameters each, far under Postgres's 65,535-parameter ceiling. */
const SUGGESTION_INSERT_CHUNK = 500;

/**
 * `recordDuplicateSuggestion` for many pairs in one INSERT per chunk rather than one per pair.
 * Same canonical ordering, same self-pair skip, same rule for a pair already recorded. A pair named
 * twice keeps its FIRST reason and confidence — what calling the single function in order
 * would have left, since the second insert would have hit the conflict.
 */
export async function recordDuplicateSuggestions(
  userId: string,
  pairs: ReadonlyArray<DuplicateSuggestionPair>
) {
  forgetDuplicateCount(userId);
  const rows = new Map<string, typeof duplicateSuggestions.$inferInsert>();
  for (const { contactIdA, contactIdB, reason, confidence } of pairs) {
    if (contactIdA === contactIdB) continue;
    const [a, b] = contactIdA < contactIdB ? [contactIdA, contactIdB] : [contactIdB, contactIdA];
    const key = `${a}:${b}`;
    if (!rows.has(key)) rows.set(key, { userId, contactAId: a, contactBId: b, reason, confidence });
  }
  if (rows.size === 0) return;

  const values = [...rows.values()];
  const db = await getDb();
  for (let i = 0; i < values.length; i += SUGGESTION_INSERT_CHUNK) {
    await db
      .insert(duplicateSuggestions)
      .values(values.slice(i, i + SUGGESTION_INSERT_CHUNK))
      .onConflictDoUpdate(keepUnlessHeld);
  }
}

/**
 * Reject a pair, permanently.
 *
 * Keyed on the two contacts, not on a suggestion id, because a pair found by scanning for a
 * shared name (`findNameCollisions`) has no stored row until this writes one. Without that,
 * a duplicate predating this feature could be seen on the review page but never dismissed,
 * and would be proposed again on every visit.
 */
export async function dismissDuplicatePair(
  userId: string,
  contactIdA: string,
  contactIdB: string,
  reason = "Dismissed by hand"
) {
  forgetDuplicateCount(userId);
  if (contactIdA === contactIdB) return;
  // Same canonical ordering as `recordDuplicateSuggestion`, so this writes the row a write
  // path would otherwise later try to create — and the conflict target matches.
  const [a, b] = contactIdA < contactIdB ? [contactIdA, contactIdB] : [contactIdB, contactIdA];
  const db = await getDb();
  const now = new Date();
  await db
    .insert(duplicateSuggestions)
    .values({
      userId,
      contactAId: a,
      contactBId: b,
      reason,
      confidence: 0,
      status: "dismissed",
      resolvedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        duplicateSuggestions.userId,
        duplicateSuggestions.contactAId,
        duplicateSuggestions.contactBId,
      ],
      set: { status: "dismissed", resolvedAt: now },
    });
}
