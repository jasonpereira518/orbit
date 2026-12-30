/**
 * The one way to turn an incoming record into a contact.
 *
 * Every path that can create a contact goes through here — imports, calendar and event
 * ingest, the browser extension, note capture, the public API, MCP, and the manual "New
 * contact" form, which until now performed no duplicate check whatsoever and was therefore
 * the easiest way in the product to create a duplicate.
 *
 * ## Why this is not just "search, then insert"
 *
 * It is, plus one thing that matters: the insert is followed by a claim on
 * `contact_identities`, whose `UNIQUE (user_id, kind, value)` decides the race. A read
 * cannot do that. Two concurrent imports of the same LinkedIn profile both pass any
 * lookup — the second one's row simply does not exist yet when the first one checks — and
 * both write a contact. With the claim, exactly one of them keeps the identifier and the
 * other is told who has it, and merges into them.
 *
 * ## What merges automatically and what does not
 *
 * Everything the matcher is confident about, which is `DUPLICATE_MERGE_CONFIDENCE` and up:
 * every identifier tier (unless the two contacts plainly have different names), plus name+company (0.90) and name+title (0.85). Those fold without
 * asking. A bare full-name match (0.60) does not — two people genuinely can share a name and
 * nothing else — so both contacts are kept and the pair becomes a `duplicate_suggestions`
 * row for `/contacts/duplicates`.
 *
 * Automatic merging is safe here in a way it was not before: every merge archives the losing
 * contact whole in `contact_merges`, shows up in the recent-merges list, and can be undone.
 * The failure this replaced was calendar sync folding at 0.60 — a bare name — with no record
 * and no way back.
 */

import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { contacts } from "@/db/schema";
import {
  DUPLICATE_MERGE_CONFIDENCE,
  buildDuplicateIndex,
  clearlyDifferentPeople,
  findDuplicateCandidatesIndexed,
  identityKeysFor,
  type DuplicateSubject,
  type IdentityKey,
} from "@/lib/duplicates";
import { claimIdentities, findIdentityOwners, withoutOthersPhone } from "@/lib/contact-identity";
import { HELD_FOR_REVIEW, mergeContacts, recordDuplicateSuggestion, recordDuplicateSuggestions } from "@/lib/contact-merge";
import { DUPLICATE_TUNING } from "@/lib/decisions/catalog";
import { openEngines, type Engines } from "@/lib/decisions/engine";
import { nameMergeVetoes, personCard } from "@/lib/decisions/duplicates";
import {
  addTagsForUser,
  createContactForUser,
  updateContactForUser,
  type ContactInput,
  type ContactWriteOptions,
} from "@/lib/contact-writes";
import { compareNames, shouldReplaceName } from "@/lib/names/compare";
import { formatPersonName } from "@/lib/names/parse";

export type ResolveOutcome =
  /** No existing contact held any of this record's identifiers. */
  | "created"
  /** An identifier matched; the incoming data was folded into the contact that held it. */
  | "matched"
  /** Created, then lost an identifier race, and was merged into the winner. */
  | "merged";

export type ResolveResult = {
  contactId: string;
  outcome: ResolveOutcome;
  /** Why it matched, when it did. */
  reason?: string;
  /**
   * Name-tier lookalikes recorded for review. Never merged — surfaced so a caller with a
   * human in front of it (the extension, capture) can offer the choice immediately.
   */
  suggestions: { contactId: string; reason: string; confidence: number }[];
};

export type ResolveOptions = ContactWriteOptions & {
  /** Tag written onto the identity rows, for debugging a surprising merge later. */
  source?: string;
  /**
   * Skip recording name-tier lookalikes. For bulk importers that compute suggestions once
   * over the whole batch rather than per row.
   */
  skipSuggestions?: boolean;
  /**
   * The account's decision engines, when the caller already opened them. A fold on NAME
   * evidence (not an identifier) is checked with the decision model first; a confident
   * "different people" creates a new contact and queues the pair instead. Opened here when
   * absent; pass `NO_ENGINES` to resolve exactly as before.
   */
  engines?: Engines;
};

/**
 * Which of two contacts survives a merge.
 *
 * Always the older row, tie-broken on the lower uuid. Deliberately NOT "the one that
 * already existed" or "the one I did not just create": the rule has to be a total order on
 * the rows themselves, so that two concurrent writers racing in opposite directions reach
 * the same answer instead of each merging into the other.
 */
export async function pickWinner(userId: string, a: string, b: string): Promise<[string, string]> {
  const db = await getDb();
  const rows = await db
    .select({ id: contacts.id, createdAt: contacts.createdAt })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), sql`${contacts.id} IN (${a}::uuid, ${b}::uuid)`));
  const byId = new Map(rows.map((r) => [r.id, r.createdAt?.getTime() ?? 0]));
  const at = byId.get(a);
  const bt = byId.get(b);
  if (at === undefined) return [b, a];
  if (bt === undefined) return [a, b];
  if (at !== bt) return at < bt ? [a, b] : [b, a];
  return a < b ? [a, b] : [b, a];
}

/**
 * The spellings a stored row for this person may carry, lower-cased: as given, formatted
 * ("Jane Doe"), and "Last, First" ("doe, jane") — how address books and older imports
 * stored names before they were formatted. The index on `lower(trim(full_name))` serves
 * each one.
 */
function nameSpellings(fullName: string): string[] {
  const name = formatPersonName(fullName);
  const all = [fullName, name?.fullName, name?.firstName && name.lastName ? `${name.lastName}, ${name.firstName}` : null];
  return [...new Set(all.filter((n): n is string => Boolean(n?.trim())).map((n) => n.trim().toLowerCase()))];
}

/** Never filled from an incoming record: the person's own words, and where the row came from. */
const NEVER_FOLDED = new Set(["fullName", "firstName", "lastName", "nameGuess", "notes", "source", "tagNames"]);

const isBlank = (v: unknown) => v == null || v === "" || (Array.isArray(v) && v.length === 0);

/**
 * Write an incoming record into the contact it matched.
 *
 * The person at the form (`nameBy: "user"`) states the contact, so the fields they filled in
 * are written as given, the ones they left empty are left alone, and notes, tags and fact
 * lists are added to rather than replaced. Anything automated only FILLS: a field the contact already has is left alone (a re-import, a lookup or an outreach list never overwrites a company, a role or a
 * where-met someone kept), fact lists are unioned, tags added, and the name changes only
 * by `shouldReplaceName` — a handle becomes a name, "Sarah" becomes "Sarah Chen", and a
 * name the user typed or confirmed never moves. Notes and `source` are never touched.
 */
async function foldIntoExisting(userId: string, contactId: string, input: ContactInput, options: ResolveOptions) {
  if (options.nameBy === "user") {
    // What they typed is written as given; what they left empty is not. The Add contact form
    // sends "" for every untouched field and 0 for an unset priority, and writing those over
    // the person it matched blanked their company and role. Clearing a field is the edit
    // form's job (`updateContact`), where an empty box means "remove this".
    const { tagNames, ...fields } = input;
    const stated = Object.fromEntries(
      Object.entries(fields).filter(([key, value]) => !isBlank(value) && !(key === "priorityLevel" && value === 0))
    ) as ContactInput;
    // And what they typed never replaces their own earlier words: a new note goes after the
    // notes already there, tags are added, and the fact lists are unioned (`mergeFactLists`).
    // ponytail: read-then-write on notes; two re-adds of one person in the same instant keep
    // only the later note. A single SQL append if that ever matters.
    const note = stated.notes?.trim();
    if (note) {
      const db = await getDb();
      const [was] = await db
        .select({ notes: contacts.notes })
        .from(contacts)
        .where(and(eq(contacts.id, contactId), eq(contacts.userId, userId)))
        .limit(1);
      const kept = was?.notes?.trimEnd();
      if (kept?.includes(note)) delete stated.notes;
      else if (kept) stated.notes = `${kept}\n\n${note}`;
    }
    await updateContactForUser(userId, contactId, stated, { ...options, mergeFactLists: true });
    if (tagNames?.length) await addTagsForUser(userId, contactId, tagNames);
    return;
  }
  const db = await getDb();
  const [current] = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.userId, userId)))
    .limit(1);
  if (!current) return;
  const row = current as unknown as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (NEVER_FOLDED.has(key) || isBlank(value)) continue;
    // Lists are unioned by `mergeFactLists` below; scalars fill only a blank.
    if (Array.isArray(value) || isBlank(row[key])) patch[key] = value;
  }
  if (shouldReplaceName(current.fullName, input.fullName, { confirmed: current.nameGuess?.source === "user", email: current.email })) {
    const name = formatPersonName(input.fullName);
    patch.fullName = name?.fullName ?? input.fullName;
    patch.firstName = input.firstName ?? name?.firstName ?? undefined;
    patch.lastName = input.lastName ?? name?.lastName ?? undefined;
  }
  if (Object.keys(patch).length) {
    await updateContactForUser(userId, contactId, patch, { ...options, mergeFactLists: true });
  }
  if (input.tagNames?.length) await addTagsForUser(userId, contactId, input.tagNames);
}

/**
 * Contacts sharing this record's full name, scored.
 *
 * Deliberately a narrow candidate set — contacts with the identical normalised name — rather
 * than the whole list, because this runs on every single write. That is enough for the tiers
 * that matter here (name+company, name+title, bare name), which all require an exact name
 * match anyway. The fuzzy near-miss tiers need a wider net and are left to the bulk paths,
 * which already hold a full `DuplicateIndex`, and to the review page's own scan.
 *
 * Exported so single-write callers outside this module (the public API, MCP) can run the
 * same bounded name check `resolveOrCreateContact` does, instead of each re-implementing
 * duplicate detection against a full unbounded `findMany` of the account.
 */
export async function nameMatchesFor(
  userId: string,
  contactId: string | null,
  input: ContactInput
) {
  if (!input.fullName) return [];
  const db = await getDb();
  const candidates = (await db
    .select({
      id: contacts.id,
      fullName: contacts.fullName,
      email: contacts.email,
      linkedinUrl: contacts.linkedinUrl,
      xHandle: contacts.xHandle,
      company: contacts.company,
      title: contacts.title,
    })
    .from(contacts)
    .where(
      and(
        eq(contacts.userId, userId),
        contactId ? sql`${contacts.id} <> ${contactId}::uuid` : undefined,
        // The raw spelling or the formatted one: a row stored before names were formatted
        // ("DOE, JANE") still meets the same person arriving as "Jane Doe", and vice versa.
        sql`lower(btrim(${contacts.fullName})) IN (${sql.join(nameSpellings(input.fullName).map((n) => sql`${n}`), sql`, `)})`
      )
    )
    .limit(25)) as DuplicateSubject[];
  if (!candidates.length) return [];

  return findDuplicateCandidatesIndexed(buildDuplicateIndex(candidates), {
    fullName: input.fullName,
    email: input.email,
    linkedinUrl: input.linkedinUrl,
    company: input.company,
    title: input.title,
  }).filter((m) => !m.strong);
}

/**
 * Record the pairs this write was NOT confident enough to merge.
 *
 * Only the sub-threshold ones. A match at or above `DUPLICATE_MERGE_CONFIDENCE` has already
 * been folded by the caller, and recording it as a question too would put a pair on the
 * review page that no longer has two sides.
 */
async function recordNameSuggestions(
  userId: string,
  contactId: string,
  matches: { contact: { id: string }; reason: string; confidence: number }[]
): Promise<ResolveResult["suggestions"]> {
  const unresolved = matches.filter((m) => m.confidence < DUPLICATE_MERGE_CONFIDENCE);
  // One insert for all of them, not one per match.
  await recordDuplicateSuggestions(
    userId,
    unresolved.map((match) => ({
      contactIdA: contactId,
      contactIdB: match.contact.id,
      reason: match.reason,
      confidence: match.confidence,
    }))
  );
  return unresolved.map((m) => ({
    contactId: m.contact.id,
    reason: m.reason,
    confidence: m.confidence,
  }));
}

export type DuplicateCheckResult = {
  contact: DuplicateSubject;
  confidence: number;
  reason: string;
};

/**
 * A read-only duplicate check for callers that decide for themselves what to do with a
 * confident match rather than going through the create-or-merge flow below — the public API
 * and MCP `create_contact`, where `force: false` must report a match without silently
 * updating an existing contact with unreviewed data from an external caller.
 *
 * Bounded the same way `resolveOrCreateContact` is: identifier tiers are an indexed
 * `contact_identities` lookup (`findIdentityOwners`), and the name tiers are
 * `nameMatchesFor`'s narrow by-name scan — never a `findMany` of the whole account, which is
 * what both of these callers did before this existed.
 */
export async function findConfidentDuplicate(
  userId: string,
  input: ContactInput
): Promise<DuplicateCheckResult | null> {
  const keys = await withoutOthersPhone(userId, input.fullName, identityKeysFor(input));
  if (keys.length) {
    const owners = await findIdentityOwners(userId, keys);
    if (owners.length) {
      const db = await getDb();
      const contact = (await db.query.contacts.findFirst({
        where: and(eq(contacts.userId, userId), eq(contacts.id, owners[0].contactId)),
        columns: {
          id: true,
          fullName: true,
          email: true,
          linkedinUrl: true,
          xHandle: true,
          company: true,
          title: true,
        },
      }));
      if (contact) {
        const kind = owners[0].key.kind;
        const confidence =
          kind === "linkedin_slug" ? 0.98 : kind === "x_handle" ? 0.97 : 0.95;
        const reason =
          kind === "linkedin_slug"
            ? "Same LinkedIn URL"
            : kind === "x_handle"
              ? "Same X handle"
              : kind === "phone_e164"
                ? "Same phone number"
                : "Same email";
        return { contact, confidence, reason };
      }
    }
  }

  const nameMatches = await nameMatchesFor(userId, null, input);
  const confident = nameMatches.find((m) => m.confidence >= DUPLICATE_MERGE_CONFIDENCE);
  return confident ? { contact: confident.contact, confidence: confident.confidence, reason: confident.reason } : null;
}

/**
 * Resolve an incoming record to a contact, creating one only if nobody already owns its
 * identifiers.
 *
 * Returns the id of the contact that actually survives — never the id of a row this
 * function inserted and then merged away, which would hand the caller a uuid that no longer
 * exists.
 */
export async function resolveOrCreateContact(
  userId: string,
  input: ContactInput,
  options: ResolveOptions = {}
): Promise<ResolveResult> {
  let keys = await withoutOthersPhone(userId, input.fullName, identityKeysFor(input));

  // 1. Route on what already exists. This read cannot be trusted as a guard — the claim
  //    below is the guard — but it avoids creating a row we would immediately merge away
  //    in the overwhelmingly common non-concurrent case.
  if (keys.length) {
    const owners = await findIdentityOwners(userId, keys);
    const distinct = [...new Set(owners.map((o) => o.contactId))];

    if (distinct.length === 1) {
      const contactId = distinct[0];
      await foldIntoExisting(userId, contactId, input, options);
      // The record may carry identifiers the existing contact lacks; claim those too.
      await claimIdentities(userId, contactId, keys, options.source);
      return {
        contactId,
        outcome: "matched",
        reason: owners.find((o) => o.contactId === contactId)?.key.kind,
        suggestions: [],
      };
    }

    if (distinct.length > 1) {
      // This record carries identifiers held by several different contacts, which means
      // those contacts are duplicates of each other and we have just been handed the
      // evidence. Collapse them, then write into the survivor.
      //
      // Unless their names say they are two people: then the record is the mistake (Alice's
      // email with Bob's LinkedIn link on it). It goes to the person it names, without the
      // identifiers that are the other's, and the pair becomes a question.
      const db = await getDb();
      const rows = await db
        .select({ id: contacts.id, fullName: contacts.fullName })
        .from(contacts)
        .where(and(eq(contacts.userId, userId), inArray(contacts.id, distinct)));
      const nameOf = new Map(rows.map((r) => [r.id, r.fullName]));
      const primary = distinct.find((id) => compareNames(input.fullName, nameOf.get(id)) !== "different") ?? distinct[0];
      const apart = distinct.filter((id) => clearlyDifferentPeople(nameOf.get(primary), nameOf.get(id)));
      if (apart.length) {
        const theirs = owners.filter((o) => apart.includes(o.contactId)).map((o) => o.key);
        const isTheirs = (k: IdentityKey) => theirs.some((t) => t.kind === k.kind && t.value === k.value);
        keys = keys.filter((k) => !isTheirs(k));
        input = { ...input };
        for (const field of ["email", "linkedinUrl", "xHandle", "phone"] as const) {
          if (identityKeysFor({ [field]: input[field] }).some(isTheirs)) delete input[field];
        }
      }

      let survivor = primary;
      for (const other of distinct.filter((id) => id !== primary && !apart.includes(id))) {
        const [winner, loser] = await pickWinner(userId, survivor, other);
        await mergeContacts(userId, winner, loser, {
          reason: "Shared identifier",
          confidence: 0.98,
          deferInvalidation: true,
        });
        survivor = winner;
      }
      for (const id of apart) {
        await recordDuplicateSuggestion(userId, survivor, id, `Shared identifier${HELD_FOR_REVIEW}`, DUPLICATE_MERGE_CONFIDENCE - 0.01);
      }
      await foldIntoExisting(userId, survivor, input, options);
      await claimIdentities(userId, survivor, keys, options.source);
      return { contactId: survivor, outcome: "matched", reason: "Shared identifier", suggestions: [] };
    }
  }

  // 2. No identifier match. Try the name tiers before creating anything.
  //
  // Done BEFORE the insert, not after: folding into the existing contact avoids creating a
  // duplicate at all, rather than creating one and merging it away. It also keeps a free
  // user's contact cap from being consumed by a row that was never going to survive.
  const nameMatches = await nameMatchesFor(userId, null, input);
  let confident = nameMatches.find((m) => m.confidence >= DUPLICATE_MERGE_CONFIDENCE);

  // Every match here is a NAME match (identifiers were handled above), so it is exactly the
  // evidence the decision model is asked about before anything folds. A confident "two
  // different people" keeps them apart: create below, and queue the pair for a person.
  let heldForReview: typeof confident;
  if (confident) {
    const engines = options.engines ?? (await openEngines(userId));
    const [veto] = await nameMergeVetoes(
      engines,
      [[personCard(input), personCard(confident.contact)]],
      DUPLICATE_TUNING.resolveBudgetMs
    );
    if (veto) {
      heldForReview = confident;
      confident = undefined;
    }
  }
  const holdForReview = async (createdId: string) => {
    if (!heldForReview) return;
    await recordDuplicateSuggestion(
      userId,
      createdId,
      heldForReview.contact.id,
      `${heldForReview.reason}${HELD_FOR_REVIEW}`,
      Math.min(heldForReview.confidence, DUPLICATE_MERGE_CONFIDENCE - 0.01)
    );
  };

  if (confident) {
    const contactId = confident.contact.id;
    await foldIntoExisting(userId, contactId, input, options);
    // The record may carry identifiers the matched contact lacks — an email for someone
    // previously known only by name. Claiming them now is what makes the NEXT write on this
    // person resolve by identifier instead of by name.
    if (keys.length) await claimIdentities(userId, contactId, keys, options.source);
    return {
      contactId,
      outcome: "matched",
      reason: confident.reason,
      // Weaker matches against other same-named contacts are still worth a question: this
      // record folded into one of them, and the rest may be duplicates of it too.
      suggestions: options.skipSuggestions
        ? []
        : await recordNameSuggestions(userId, contactId, nameMatches),
    };
  }

  // 3. Genuinely new, as far as anything can tell. Create, then claim.
  //
  // `createContactForUser` can throw PaywallError before inserting anything, in which case
  // there is no row to clean up and nothing has been claimed — the error propagates as-is.
  // `settleClaims: false`: step 4 below settles a lost claim itself and reports it as `merged`.
  const created = await createContactForUser(userId, input, { ...options, settleClaims: false });
  await holdForReview(created.id);

  if (!keys.length) {
    // Nothing identifies this person, so no claim can be raced for. The unresolved name
    // lookalikes are the only signal there is.
    const suggestions = options.skipSuggestions
      ? []
      : await recordNameSuggestions(userId, created.id, nameMatches);
    return { contactId: created.id, outcome: "created", suggestions };
  }

  // 4. The claim. Anything returned that belongs to a different contact means we lost.
  const owners = await claimIdentities(userId, created.id, keys, options.source);
  const incumbent = owners.find((o) => o.contactId !== created.id);

  if (incumbent) {
    // Lost a race (or raced ourselves through two paths). Merge deterministically — older
    // wins — and hand back whichever id survives, not the one we inserted.
    const [winner, loser] = await pickWinner(userId, created.id, incumbent.contactId);
    await mergeContacts(userId, winner, loser, {
      reason: "Same identifier",
      confidence: 0.98,
    });
    return { contactId: winner, outcome: "merged", reason: incumbent.key.kind, suggestions: [] };
  }

  const suggestions = options.skipSuggestions
    ? []
    : await recordNameSuggestions(userId, created.id, nameMatches);
  return { contactId: created.id, outcome: "created", suggestions };
}
