/**
 * The paginated contacts list query — server-only.
 *
 * Split out of `contacts-page.ts` (which holds this feature's types and constants) because
 * that file is imported by a client component (`ContactsList`, for `CONTACTS_PAGE_SIZE`):
 * a real `@/db` import living in the same module would ride along into the browser bundle
 * and fail the build with an unhelpful `node:fs` chunk error. Nothing client-side may import
 * this file.
 *
 * `listContactsPage` takes `userId` explicitly rather than calling `requireUserId()` itself,
 * so it is unit-testable outside a request — see `scripts/smoke-import-undo.ts`'s import
 * filter case. `src/actions/contacts.ts`'s own `listContactsPage` action is a thin
 * `requireUserId()` wrapper around it.
 */

import { and, eq, inArray, not, or, sql } from "drizzle-orm";
import { nonPersonContactSql, nonPersonNameSql } from "@/lib/non-person-participant";
import { getDb, rowsOf } from "@/db";
import { contactTags, contacts, tags } from "@/db/schema";
import { rankContacts } from "@/lib/contact-ranking";
import { contactSearchCondition, nameMatchTierSql } from "@/lib/contact-search-rank";
import { importIdsFrom } from "@/lib/imports/import-ids";
import { alertableContactSql } from "@/lib/met-contact";
import {
  contactsCursorCondition,
  contactsCursorFor,
  contactsOrderBy,
  decodeContactsCursor,
  encodeContactsCursor,
} from "@/lib/contacts-page-cursor";
import { contactsListSelection } from "@/lib/contact-avatar-sql";
import { openNameGuess } from "@/lib/contact-name-guess";
import { trackSearchPerformed } from "@/lib/search-events";
import { schoolCondition, type RankedContact } from "@/lib/hybrid-search";
import { listSchools } from "@/lib/events/target-companies";
import {
  CONTACTS_PAGE_SIZE,
  isContactSort,
  parseQuietDays,
  SAME_SCHOOL_AS_ME,
  type ContactSort,
  type ContactsPage,
  type ContactsPageFilters,
} from "@/lib/contacts-page";
import { z } from "zod";

/**
 * The action boundary for `listContactsPage` (`parseInput` in `@/lib/action`): the filters the
 * list's URL and its "load more" can carry. Values are still narrowed below — the limit is
 * clamped, `quiet` snapped to an offered threshold, the cursor decoded defensively — so this
 * is the shape gate: known keys, the right types, and a ceiling on every string.
 */
/** Every filter can come straight from the URL, so the ceiling is about a URL's, not a field's. */
const filterText = z.string().max(4_096);
export const contactsPageFiltersSchema = z
  .object({
    q: filterText.optional(),
    company: filterText.optional(),
    minScore: z.number().optional(),
    followUp: z.literal("due").optional(),
    quiet: z.number().optional(),
    sort: z.string().refine(isContactSort, { message: "Unknown sort" }).optional(),
    letter: filterText.optional(),
    tag: filterText.optional(),
    school: filterText.optional(),
    cursor: filterText.optional(),
    limit: z.number().int().optional(),
    importId: filterText.optional(),
  })
  .strict()
  .optional();

/**
 * One page of a user's contacts, ordered, filtered and searched in Postgres.
 *
 * Every part of this used to happen in JavaScript over the whole network: the query loaded
 * every contact and every tag, `Array.filter` applied the filters, and `localeCompare`
 * sorted the result — so the cost of viewing 50 people was set by how many people you knew.
 *
 * Paging is keyset, not `OFFSET`. `OFFSET 5000` still walks the 5,000 rows it discards, so
 * scrolling would get slower the further you went; comparing against the last row's
 * ordering tuple starts exactly where the previous page stopped. That requires the ordering
 * to be a total order, which is why every sort ends in `id`.
 */
export async function listContactsPage(
  userId: string,
  filters?: ContactsPageFilters
): Promise<ContactsPage> {
  const db = await getDb();

  const sort: ContactSort = filters?.sort ?? "name";
  const limit = Math.min(Math.max(filters?.limit ?? CONTACTS_PAGE_SIZE, 1), 200);
  // "relevance" has no stable keyset — see `contactsOrderBy` — so it never accepts a cursor and
  // always returns its first (only) page.
  const cursor = sort === "relevance" ? null : decodeContactsCursor(filters?.cursor, sort, Boolean(filters?.q?.trim()));

  // Group calendars and rooms an older calendar sync saved as contacts stay out of the list.
  const conditions = [eq(contacts.userId, userId), not(nonPersonContactSql()), not(nonPersonNameSql())];

  const q = filters?.q?.trim();
  // Reused below by `contactsOrderBy` (relevance ranking) and by the match-reason map — one
  // hybrid-search call serves widening, ranking, and explaining, instead of asking thrice.
  let semanticIds: string[] = [];
  let matchReasons = new Map<string, string>();
  if (q) {
    // Short queries are prefix lookups ("mar" -> Marcus) that `contactSearchCondition` alone
    // already serves well; below this length a semantic round trip only adds latency.
    // At 3+ chars, OR in contacts whose title/company/experience is a semantic match
    // even when no literal keyword overlaps ("Full-time SWE at Google" finding someone
    // whose stored role is "Software Engineer" at Google, full time). Request the max
    // hybridSearchContacts will give (80) rather than its default 12, since this list
    // also drives relevance ordering, not just widening the match.
    const ranked = q.length >= 3 ? await rankContacts(userId, q, 80) : [];
    semanticIds = ranked.map((r) => r.id);
    matchReasons = matchReasonsFor(ranked);
    conditions.push(
      semanticIds.length
        ? or(contactSearchCondition(q, userId), inArray(contacts.id, semanticIds))!
        : contactSearchCondition(q, userId)
    );
  }
  // Name matches first in every sort while searching; see `contacts-page-cursor.ts`.
  const tier = q ? nameMatchTierSql(q) : null;

  const company = filters?.company?.trim();
  if (company) {
    // Matches `contacts_company_idx`, which existed all along and was never used because
    // this filter ran in JavaScript.
    conditions.push(sql`lower(trim(${contacts.company})) = ${company.toLowerCase()}`);
  }

  if (filters?.minScore) {
    conditions.push(sql`${contacts.relationshipScore} >= ${filters.minScore}`);
  }

  // Tags had a write path, a search index and no read surface at all: you could set them,
  // find them via free-text search, and never see them again. This is the read surface —
  // `?tag=` narrows the list. Rows do not draw their tags; `ContactListRow.tags` is carried
  // for callers that do.
  const tag = filters?.tag?.trim();
  if (tag) {
    conditions.push(sql`exists (
      select 1 from contact_tags ct
      join tags t on t.id = ct.tag_id
      where ct.contact_id = ${contacts.id}
        and t.user_id = ${userId}
        and lower(trim(t.name)) = ${tag.toLowerCase()}
    )`);
  }

  const school = filters?.school?.trim();
  if (school) {
    const schools = school === SAME_SCHOOL_AS_ME ? await listSchools(userId) : [school];
    // No schools of your own means nobody shares one — not "the filter is off".
    conditions.push(schools.length ? schoolCondition(userId, schools) : sql`false`);
  }

  // "Gone quiet": nothing logged for at least this many days. A contact with no interaction
  // at all qualifies — `last_interaction_at` is stamped at create, so NULL here means the
  // column predates that or an import left it empty, and either way "never" is quieter than
  // any threshold. Inlined rather than bound because an interval built from a parameter is
  // awkward in Postgres; `parseQuietDays` has already reduced it to one of three integers,
  // so there is no user string anywhere near this.
  const quiet = parseQuietDays(filters?.quiet);
  if (quiet !== null) {
    conditions.push(
      sql`(${contacts.lastInteractionAt} is null or ${contacts.lastInteractionAt} <= now() - ${sql.raw(
        `interval '${quiet} days'`
      )})`
    );
  }

  if (filters?.followUp === "due") {
    // The same people the Due follow-ups tile and the bell count (`getDueCounts`): a clock on
    // someone never met raises no alert, so it is not "due" here either.
    conditions.push(
      sql`${contacts.nextFollowUpAt} is not null and ${contacts.nextFollowUpAt} <= now() and ${alertableContactSql(sql`${contacts.id}`, userId)}`
    );
  }

  // One id, or the comma-separated list the done card sends. It no longer narrows the list —
  // "Meet your 19 new people" opens everyone, with those 19 marked (`fromImport`) — so it is
  // only read after the page is fetched. Non-uuids are dropped rather than sent:
  // `import_job_rows.import_id` is a uuid column, so a hand-typed id would fail the cast and
  // turn the whole page into a 500. With no usable id, nobody is marked.
  const importIds = importIdsFrom((filters?.importId ?? "").split(","));

  // The A–Z rail is a seek, not a scroll. Asking for "S" starts the page at the first
  // contact sorting there rather than loading everyone up to it — which is the whole reason
  // the rail survives pagination at all.
  const letter = filters?.letter?.trim();
  if (letter && sort === "name") {
    conditions.push(
      letter === "#"
        ? sql`(${contacts.sortKey} is null or ${contacts.sortKey} < 'a')`
        : sql`${contacts.sortKey} >= ${letter.toLowerCase()}`
    );
  }

  if (cursor) conditions.push(contactsCursorCondition(cursor, tier));

  // The total needs only the conditions, so it runs beside the page rather than after it:
  // one round trip less on every first page and every search (LATENCY_PLAN DB-15).
  const totalP = cursor ? Promise.resolve(null) : countContacts(and(...conditions));
  // Still awaited below; this only keeps a failed count from going unhandled when the page
  // query throws first.
  totalP.catch(() => {});
  const rows = await db
    .select({ ...contactsListSelection, nameTier: tier ?? sql<number>`2` })
    .from(contacts)
    .where(and(...conditions))
    .orderBy(...contactsOrderBy(sort, tier, semanticIds))
    // One extra row answers "is there more" without a second count.
    .limit(limit + 1);

  const fetchedExtra = rows.length > limit;
  const page = fetchedExtra ? rows.slice(0, limit) : rows;
  // Relevance has no keyset to resume from, so it never claims there's more — the caller
  // gets one ranked page and the "Showing X of Y" footer if that page is short of `total`.
  const hasMore = sort !== "relevance" && fetchedExtra;

  const [tagsByContact, total, addedHere] = await Promise.all([
    tagsForContacts(page.map((r) => r.id)),
    totalP,
    addedByImports(userId, importIds, page.map((r) => r.id)),
  ]);

  // The first page of a search is the search; "load more" (a cursor) is not another one.
  if (q && !cursor) {
    trackSearchPerformed({ userId, surface: "contacts_page", query: q, resultCount: total ?? page.length });
  }

  return {
    items: page.map((row) => ({
      id: row.id,
      fullName: row.fullName,
      firstName: row.firstName,
      lastName: row.lastName,
      preferredName: row.preferredName,
      nameGuess: openNameGuess(row),
      title: row.title,
      company: row.company,
      school: row.school,
      location: row.location,
      linkedinUrl: row.linkedinUrl,
      // Already browser-safe: `clientAvatarUrlSql` resolved this in Postgres.
      profileImageUrl: row.profileImageUrl,
      canResolveAvatar: Boolean(row.canResolveAvatar),
      relationshipScore: row.relationshipScore,
      closeness: (row.closeness ?? 0) / 100,
      closenessTier: row.closenessTier ?? "outer",
      priorityLevel: row.priorityLevel,
      nextFollowUpAt: row.nextFollowUpAt,
      lastInteractionAt: row.lastInteractionAt,
      source: row.source ?? null,
      tags: tagsByContact.get(row.id) ?? [],
      matchReason: matchReasons.get(row.id) ?? null,
      fromImport: addedHere.has(row.id),
    })),
    nextCursor: hasMore ? encodeContactsCursor(contactsCursorFor(sort, page[page.length - 1], Boolean(tier))) : null,
    total,
  };
}

/**
 * Why a contact showed up, for the ones where that isn't obvious from the row itself.
 *
 * A contact only gets a reason when it matched via the `experience` or `semantic` arm and
 * *neither* `fts` nor `trigram` — i.e. only when nothing already visible on the row (name,
 * company, title) would explain the match. A contact whose company field literally says
 * "Google" doesn't need a label telling the user it matched "Google"; one who matches only
 * because a past role or an unrelated-looking bio was semantically similar does.
 */
function matchReasonsFor(ranked: RankedContact[]): Map<string, string> {
  const reasons = new Map<string, string>();
  for (const r of ranked) {
    if (r.matchedArms.includes("fts") || r.matchedArms.includes("trigram")) continue;
    if (r.matchedArms.includes("experience")) reasons.set(r.id, "Matched via work history");
    else if (r.matchedArms.includes("semantic")) reasons.set(r.id, "Matched by meaning");
  }
  return reasons;
}

/**
 * Which of one page's contacts those imports ADDED — the people the done card's button
 * counted ("Meet your 19 new people"), so they are the ones the list marks.
 *
 * Every done row carries a contact id, merged ones included, so reading `contact_id` alone
 * would mark everyone the import touched: a LinkedIn re-import that added 100 people and
 * matched 2,900 promised 100 and would have lit up 3,000. The engine's own stamp decides where
 * it exists (`importedBy.created`, written per row by `markRowsDone`); rows staged before the
 * stamp fall back to "created at or after the import", the rule the People list and
 * `import-undo.ts`'s `candidateRows` use. A stamped merge never falls through to the date.
 *
 * Asked only about this page's ids, so it costs the same for a 19-person import as for a
 * 3,000-person one. Scoped by both the imports and the user, so a foreign or forged id marks
 * nobody rather than leaking another account's contacts. Literal table names and aliases
 * throughout: the inner `contacts` gets its own alias because it and `imports` both have a
 * `created_at` that an interpolated drizzle column would leave unqualified.
 */
async function addedByImports(
  userId: string,
  importIds: string[],
  contactIds: string[],
): Promise<Set<string>> {
  if (!importIds.length || !contactIds.length) return new Set();
  const db = await getDb();
  const rows = rowsOf<{ contact_id: string }>(
    await db.execute(sql`
      SELECT DISTINCT r.contact_id FROM import_job_rows r
      JOIN imports i ON i.id = r.import_id AND i.user_id = ${userId}
      JOIN contacts rc ON rc.id = r.contact_id AND rc.user_id = ${userId}
      WHERE r.import_id IN (${sql.join(importIds.map((id) => sql`${id}::uuid`), sql`, `)})
        AND r.user_id = ${userId}
        AND r.status = 'done'
        AND r.contact_id IN (${sql.join(contactIds.map((id) => sql`${id}::uuid`), sql`, `)})
        AND (
          (r.payload->'importedBy'->>'created') = 'true'
          OR (NOT jsonb_exists(r.payload, 'importedBy') AND rc.created_at >= i.created_at)
        )
    `),
  );
  return new Set(rows.map((r) => r.contact_id));
}

async function countContacts(where: ReturnType<typeof and>) {
  const db = await getDb();
  const rows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(contacts)
    .where(where);
  return Number(rows[0]?.n ?? 0);
}

/** Tag names for one page of contacts — one query for the page, not one per row. */
async function tagsForContacts(ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (ids.length === 0) return out;
  const db = await getDb();
  const rows = await db
    .select({ contactId: contactTags.contactId, name: tags.name })
    .from(contactTags)
    .innerJoin(tags, eq(tags.id, contactTags.tagId))
    .where(inArray(contactTags.contactId, ids));
  for (const row of rows) {
    const list = out.get(row.contactId) ?? [];
    list.push(row.name);
    out.set(row.contactId, list);
  }
  return out;
}
