import { and, eq, gte, inArray, isNotNull, isNull, lte, ne, notInArray, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import {
  aiSuggestions,
  chatMessages,
  chatThreads,
  companies,
  contactIdentities,
  contactMerges,
  contacts,
  eventCompanies,
  importJobRows,
  imports,
  noteBatches,
  reminders,
  suggestedReminders,
  targetCompanies,
  userSettings,
} from "@/db/schema";
import { markCohortDirty } from "@/lib/closeness-materialize";
import { normalizeCompanyKey } from "@/lib/company-name";
import { contactCountChanged } from "@/lib/contact-count-memo";
import { deleteNoteBatchForUser } from "@/lib/note-batch-save";
import { EXAMPLE_COMPANY_NAMES, EXAMPLE_FULL_NAMES, TOUR_EXAMPLE_NOTE } from "@/lib/onboarding-examples/cast";
import { TOUR_EXAMPLE_SOURCE } from "@/lib/onboarding-examples/marker";
import { hashSourceNote } from "@/lib/suggested-reminder-utils";

/**
 * Tells the tour's own capture from any other: a capture is saved under the hash of its text,
 * and typed notes are stored as typed. The whole note, not a note that contains it: the box is
 * the person's to edit, and "also met Jordan Kim" added to it names somebody real.
 */
const TOUR_NOTE_HASH = hashSourceNote(TOUR_EXAMPLE_NOTE);

const textArray = (values: readonly string[]): SQL =>
  sql`ARRAY[${sql.join(values.map((v) => sql`${v}`), sql`, `)}]::text[]`;

/**
 * Somebody real is on this contact: a row of one of the person's imports landed on it, it holds
 * an identifier that only the person or a sync could have put there, or the person set its name,
 * company or title themselves. None of these merges into the contact, each writes on it, so no
 * merge record says so. The edit form sends the name on every save, so any save there counts.
 *
 * Not counted, because Orbit files them by itself: what the seed planted, the build's backfill
 * of a contact's own columns, and a LinkedIn link found by a web lookup (the review card's,
 * saved with the contact, or research's, which leaves only its field stamp).
 *
 * Every nullable value is coalesced. A link typed by hand has no source, and a bare `=` on it is
 * NULL, which drops the row from this test and, under the `NOT` below, a copy from that one.
 */
const holdsRealData = sql`(
  EXISTS (
    SELECT 1 FROM ${contactIdentities} i
    WHERE i.contact_id = ${contacts.id}
      AND coalesce(i.source, '') NOT IN (${TOUR_EXAMPLE_SOURCE}, 'backfill')
      AND NOT (i.kind = 'linkedin_slug' AND (coalesce(i.source, '') = 'ai_capture'
        OR (i.source IS NULL AND coalesce(${contacts.fieldSources} #>> '{linkedinUrl,s}', '') = 'web')))
  )
  OR EXISTS (
    SELECT 1 FROM ${imports} f JOIN ${importJobRows} l ON l.import_id = f.id
    WHERE f.user_id = ${contacts.userId} AND l.contact_id = ${contacts.id}
  )
  OR 'user' IN (
    coalesce(${contacts.nameGuess} ->> 'source', ''),
    coalesce(${contacts.fieldSources} #>> '{company,s}', ''),
    coalesce(${contacts.fieldSources} #>> '{title,s}', '')
  )
)`;

/**
 * When the example people were on stage: the only time an unmarked row can be the tour's own.
 * `since` alone is not that. It is when the tour first started, it outlives the tour, and a
 * restart, a replay, a resume or an old tab can call the removal weeks later, with real people
 * added in between.
 *
 *  - No example left: they were taken already (or never planted), so there is no window.
 *  - It opens when the oldest example left was planted; a resumed tour plants them again.
 *  - It closes at the tour's recorded end, for examples that outlived it: a removal that failed,
 *    or an undone merge that brought one back. A tour still running has no end.
 */
async function stageWindow(
  userId: string,
  since: Date,
  examples: { createdAt: Date }[],
): Promise<{ from: Date; to: Date | null } | null> {
  if (!examples.length) return null;
  const db = await getDb();
  const tour = await db.query.userSettings.findFirst({
    where: eq(userSettings.userId, userId),
    columns: { tourCompletedAt: true, tourExitedAt: true },
  });
  const planted = Math.min(...examples.map((e) => e.createdAt.getTime()));
  return {
    from: new Date(Math.max(since.getTime(), planted)),
    to: tour?.tourCompletedAt ?? tour?.tourExitedAt ?? null,
  };
}

/**
 * Removes the tour's example people and everything that hangs off them.
 *
 * The root is `contacts.source = 'tour-example'`; briefs, action items, interactions,
 * mentions, reminders, chunks, embeddings and tags all cascade from the contact. Two
 * things need care beyond that:
 *
 *  - A real person inside an example. Someone may have merged one into an example (or the
 *    reverse) during the tour, edited one, or had an import land on it (`holdsRealData`). Such an
 *    example is unmarked rather than deleted; `contact-merge.ts` already refuses to relabel a
 *    real winner as an example, and this is the belt to that brace.
 *  - A twin. The Capture stop pre-fills a note about an example person. If the matcher
 *    missed, that note created a fresh, unmarked contact with the same name, which is an
 *    example in every way that matters and goes too. The capture is the proof: a tour can stay
 *    open for days, so a cast name and a date alone would also match a real namesake.
 *
 * Rows that reference a deleted contact through a `set null` key (suggested reminders,
 * pending AI suggestions) are deleted first rather than left as headless tombstones.
 *
 * The tour also leaves things that no key ties to a contact (audit ONBOARD-8):
 *  - Its captures: the Capture stop's note, and the line the log stop asks for on an example's
 *    own page. They go when every participant is an example, with their "From notes" reminders
 *    that carry no person. A line stays when it set a reminder or mentioned somebody that is not
 *    on a removed example. Any other note is the person's writing and stays with its reminders,
 *    even when the matcher found nobody but an example in it.
 *  - The Chat stop's conversation. A thread started during the tour (`stageWindow`) goes when
 *    every question in it names an example person or company and none names somebody who is
 *    still here; without `since` no thread is touched.
 *
 * Nothing deleted here comes back, so whatever is in doubt stays.
 */
export async function removeTourExamples(
  userId: string,
  opts: { since?: Date | string | null } = {},
): Promise<{ removed: number }> {
  const db = await getDb();

  const marked = await db
    .select({ id: contacts.id, createdAt: contacts.createdAt })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), eq(contacts.source, TOUR_EXAMPLE_SOURCE)));
  let ids = marked.map((r) => r.id);

  if (ids.length) {
    const winners = await db
      .select({ id: contactMerges.winnerContactId })
      .from(contactMerges)
      .where(and(eq(contactMerges.userId, userId), inArray(contactMerges.winnerContactId, ids)));
    const filled = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.userId, userId), inArray(contacts.id, ids), holdsRealData));
    const keep = new Set([...winners, ...filled].map((c) => c.id));
    if (keep.size) {
      await db
        .update(contacts)
        .set({ source: null })
        .where(and(eq(contacts.userId, userId), inArray(contacts.id, [...keep])));
      ids = ids.filter((id) => !keep.has(id));
    }
  }

  const examples = ids;

  const onStage = opts.since ? await stageWindow(userId, new Date(opts.since), marked) : null;
  const whileOnStage = (createdAt: AnyColumn) =>
    onStage ? and(gte(createdAt, onStage.from), onStage.to ? lte(createdAt, onStage.to) : undefined) : undefined;
  if (onStage) {
    const twins = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(
        and(
          eq(contacts.userId, userId),
          or(isNull(contacts.source), ne(contacts.source, TOUR_EXAMPLE_SOURCE)),
          whileOnStage(contacts.createdAt),
          inArray(
            sql`lower(btrim(${contacts.fullName}))`,
            EXAMPLE_FULL_NAMES.map((n) => n.toLowerCase()),
          ),
          sql`EXISTS (
            SELECT 1 FROM ${noteBatches} b
            WHERE b.user_id = ${userId} AND b.source_hash = ${TOUR_NOTE_HASH}
              AND b.result -> 'participants' @> jsonb_build_array(jsonb_build_object('contactId', ${contacts.id}::text, 'created', true))
          )`,
          sql`NOT ${holdsRealData}`,
          // An ex-example that won a merge has been unmarked above precisely because it now
          // holds a real person's data; its cast name must not pull it back in here.
          sql`NOT EXISTS (SELECT 1 FROM ${contactMerges} m WHERE m.user_id = ${userId} AND m.winner_contact_id = ${contacts.id})`,
        ),
      );
    ids = [...ids, ...twins.map((t) => t.id)];
  }

  // Read before the contacts go: the batch result is a snapshot, but the ids are what match.
  const tourBatches = ids.length
    ? await db
        .select({ id: noteBatches.id })
        .from(noteBatches)
        .where(
          and(
            eq(noteBatches.userId, userId),
            whileOnStage(noteBatches.createdAt),
            or(
              eq(noteBatches.sourceHash, TOUR_NOTE_HASH),
              // The log stop's line. The person put it on the example themselves, no matcher did.
              // The Capture page opened from an example is filed the same way, so the line must
              // be about examples only; and a recorded meeting is not what the stop asks for.
              and(
                eq(noteBatches.entryPoint, "profile"),
                inArray(noteBatches.seedContactId, examples),
                sql`${noteBatches.result} -> 'meeting' IS NULL`,
                sql`NOT EXISTS (
                  SELECT 1 FROM jsonb_array_elements(
                    coalesce(${noteBatches.result} -> 'reminders', '[]'::jsonb)
                    || coalesce(${noteBatches.result} -> 'mentions', '[]'::jsonb)
                    || coalesce(${noteBatches.result} -> 'unresolvedMentions', '[]'::jsonb)
                  ) r
                  WHERE coalesce(r ->> 'contactId', '') <> ALL(${textArray(ids)})
                )`,
              ),
            ),
            sql`jsonb_array_length(coalesce(${noteBatches.result} -> 'participants', '[]'::jsonb)) > 0`,
            sql`NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements(${noteBatches.result} -> 'participants') p
              WHERE coalesce(p ->> 'contactId', '') <> ALL(${textArray(ids)})
            )`,
          ),
        )
    : [];
  const batchIds = tourBatches.map((b) => b.id);

  if (ids.length) {
    await db
      .delete(suggestedReminders)
      .where(and(eq(suggestedReminders.userId, userId), inArray(suggestedReminders.contactId, ids)));
    await db.delete(aiSuggestions).where(
      and(
        eq(aiSuggestions.userId, userId),
        eq(aiSuggestions.status, "pending"),
        sql`${aiSuggestions.relatedContactIds} ?| ${textArray(ids)}`,
      ),
    );
    // A reminder from a note that stays is the person's, whoever the matcher put it on. It would
    // go with the contact, so it is kept with nobody on it.
    await db
      .update(reminders)
      .set({ contactId: null })
      .where(
        and(
          eq(reminders.userId, userId),
          inArray(reminders.contactId, ids),
          isNotNull(reminders.noteBatchId),
          notInArray(reminders.noteBatchId, batchIds),
        ),
      );
    await db.delete(contacts).where(and(eq(contacts.userId, userId), inArray(contacts.id, ids)));
    contactCountChanged(userId);
  }

  if (batchIds.length) {
    // The example's own reminders cascaded with it; these are the ones saved with no person.
    await db
      .delete(reminders)
      .where(and(eq(reminders.userId, userId), inArray(reminders.noteBatchId, batchIds), isNull(reminders.contactId)));
    for (const id of batchIds) await deleteNoteBatchForUser(userId, id);
  }

  if (onStage) {
    // Somebody of that name is still here (a real namesake, or an example that was kept), so a
    // question about them is about a real person.
    const patterns = (names: readonly string[]) => textArray(names.map((n) => `%${n}%`));
    const namesakes = await db
      .select({ fullName: contacts.fullName })
      .from(contacts)
      .where(and(eq(contacts.userId, userId), sql`${contacts.fullName} ILIKE ANY(${patterns(EXAMPLE_FULL_NAMES)})`));
    const stillHere = EXAMPLE_FULL_NAMES.filter((n) => namesakes.some((c) => c.fullName.toLowerCase().includes(n.toLowerCase())));
    const questions = sql`SELECT 1 FROM ${chatMessages} m
      WHERE m.thread_id = ${chatThreads.id} AND m.user_id = ${userId} AND m.role = 'user'`;
    await db.delete(chatThreads).where(
      and(
        eq(chatThreads.userId, userId),
        whileOnStage(chatThreads.createdAt),
        sql`EXISTS (${questions})`,
        sql`NOT EXISTS (${questions} AND (
          m.content ILIKE ANY(${patterns(stillHere)})
          OR NOT m.content ILIKE ANY(${patterns([...EXAMPLE_FULL_NAMES, ...EXAMPLE_COMPANY_NAMES])})
        ))`,
      ),
    );
  }

  // The cast's companies, once nothing points at them: a person there, or the person's own list
  // of targets and an event's employers, which both go with the company.
  await db.delete(companies).where(
    and(
      eq(companies.userId, userId),
      inArray(companies.nameNormalized, EXAMPLE_COMPANY_NAMES.map(normalizeCompanyKey)),
      sql`NOT EXISTS (SELECT 1 FROM ${contacts} c WHERE c.company_id = ${companies.id})`,
      sql`NOT EXISTS (SELECT 1 FROM ${targetCompanies} t WHERE t.company_id = ${companies.id})`,
      sql`NOT EXISTS (SELECT 1 FROM ${eventCompanies} e WHERE e.company_id = ${companies.id})`,
    ),
  );

  if (ids.length) await markCohortDirty(userId).catch(() => null);
  return { removed: ids.length };
}
