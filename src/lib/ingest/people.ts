/**
 * Contacts from a delta-token source, in bulk.
 *
 * `ingestEvents` is the same shape for interactions; this is its counterpart for address
 * books — Google People, Outlook People, iCloud CardDAV, a CRM's contact list. Uploaded
 * files keep going through the staged import engine, which owns resumability and per-row
 * poison isolation that a streamed sync does not need.
 *
 * It takes the same `IngestContext` rather than one of its own so a connector that syncs
 * both people and meetings builds the duplicate index once.
 *
 * A provider's stale title must never overwrite what the user typed: merges go through
 * `bulkMergeContactsForUser` as "address_book", which fills blanks and replaces nothing
 * the user or a dated record wrote (`@/lib/contact-fields`).
 */
import {
  addToDuplicateIndex,
  bothNotes,
  findDuplicateCandidatesIndexed,
  identityKeysFor,
  clearlyDifferentPeople,
  isRoleEmail,
  linkedinSlug,
  phoneTail,
} from "@/lib/duplicates";
import { companyKey } from "@/lib/company-family";
import {
  bulkMergeContactsForUser,
  createContactsBulkForUser,
  type ContactInput,
} from "@/lib/contact-writes";
import type { IngestContext } from "@/lib/ingest/events";
import { claimIdentitiesBulk } from "@/lib/contact-identity";
import { isAdmissibleRecord } from "@/lib/names/classify";

/** One person as a provider describes them. Every field but the name is optional. */
export type PersonRecord = {
  fullName: string;
  email?: string | null;
  phone?: string | null;
  linkedinUrl?: string | null;
  xHandle?: string | null;
  company?: string | null;
  title?: string | null;
  location?: string | null;
  notes?: string | null;
  /** Addresses and numbers besides the primary: never written to the row, kept as identifiers. */
  otherEmails?: string[];
  otherPhones?: string[];
};

export type PeopleIngestStats = {
  seen: number;
  created: number;
  matched: number;
  /** Would have been created but for the plan's contact cap. */
  blockedByPlan: number;
};

function emptyStats(): PeopleIngestStats {
  return { seen: 0, created: 0, matched: 0, blockedByPlan: 0 };
}

/**
 * What an entry can be told by *within a single batch*, the surest first: a profile, an address,
 * a handle, or a number or second address under the same name, which a couple may share.
 * Cross-batch matching is the duplicate index's job. A name alone is not among them: see
 * `sameNamesake`.
 */
function personKeys(p: PersonRecord): string[] {
  const of = (kind: string, values: Array<string | null | undefined>) =>
    values.flatMap((value) => (value?.trim() ? [`${kind}:${value.trim().toLowerCase()}`] : []));
  const name = sameName(p.fullName);
  const numbers = [p.phone, ...(p.otherPhones ?? [])].map(phoneTail).filter((digits) => digits.length >= 7);
  return [
    ...of("li", [profileOf(p.linkedinUrl)]),
    ...of("em", isRoleEmail(p.email) ? [] : [p.email]),
    ...of("hd", [p.xHandle]),
    ...of(`${name}|em`, [p.email, ...(p.otherEmails ?? [])]),
    ...of(`${name}|ph`, numbers),
  ];
}

/** One profile, however its link is written. */
const profileOf = (url: string | null | undefined) => linkedinSlug(url) || url?.trim().toLowerCase();

const sameName = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Whether two entries with one name, and nothing stronger to go by, are one person. An address
 * book holds several Mikes with only a number each, and folding them lost all but the first. The
 * same number or employer says yes, as it does across batches; a different one says no.
 */
function sameNamesake(a: Partial<ContactInput>, b: Partial<ContactInput>): boolean {
  const [phoneA, phoneB] = [phoneTail(a.phone), phoneTail(b.phone)];
  if (phoneA && phoneA === phoneB) return true;
  const [companyA, companyB] = [companyKey(a.company), companyKey(b.company)];
  if (companyA && companyB) return companyA === companyB;
  return !(phoneA && phoneB);
}

/**
 * How much a provider told us about someone — what "best" means when the plan's contact cap
 * forces a choice.
 *
 * The people worth spending a free plan's 500 slots on are the ones Orbit can actually do
 * something with: an email or a LinkedIn URL is a way to reach and to match them, a company or
 * title is what places them on the sky. An address-book entry that is a bare name is the
 * weakest thing in the book. Deliberately simple and additive, because it only has to sort a
 * batch, and a tie keeps provider order (the sort is stable).
 */
export function completenessScore(p: PersonRecord): number {
  const has = (v: string | null | undefined) => (v?.trim() ? 1 : 0);
  return (
    3 * has(p.email) +
    2 * has(p.phone) +
    2 * has(p.linkedinUrl) +
    has(p.xHandle) +
    has(p.company) +
    has(p.title) +
    has(p.notes)
  );
}

/** First-non-empty wins, but for the notes — enrichment fills blanks, matching `bulkMergeContactsForUser`'s COALESCE. */
function foldPersonInput(
  into: Partial<ContactInput>,
  extra: Partial<ContactInput>
): Partial<ContactInput> {
  return {
    ...into,
    email: into.email ?? extra.email,
    phone: into.phone ?? extra.phone,
    linkedinUrl: into.linkedinUrl ?? extra.linkedinUrl,
    xHandle: into.xHandle ?? extra.xHandle,
    company: into.company ?? extra.company,
    title: into.title ?? extra.title,
    location: into.location ?? extra.location,
    notes: bothNotes(into.notes, extra.notes),
  };
}

function toContactInput(person: PersonRecord, source: string): ContactInput {
  return {
    fullName: person.fullName.trim(),
    email: person.email?.trim() || undefined,
    phone: person.phone?.trim() || undefined,
    linkedinUrl: person.linkedinUrl?.trim() || undefined,
    xHandle: person.xHandle?.trim() || undefined,
    company: person.company?.trim() || undefined,
    title: person.title?.trim() || undefined,
    location: person.location?.trim() || undefined,
    notes: person.notes?.trim() || undefined,
    source,
  };
}

/**
 * Match every record against the workspace, then write in two bulk statements.
 *
 * Costs two statements in the steady state regardless of batch size — the same budget
 * discipline `ingestEvents` keeps, and the reason a 5,000-contact address book does not melt
 * `neon-http`, where every round trip is a separate HTTP request.
 */
export async function ingestPeople(
  ctx: IngestContext,
  people: PersonRecord[]
): Promise<PeopleIngestStats> {
  const stats = emptyStats();
  if (people.length === 0) return stats;

  /**
   * Both accumulators are keyed, not appended to blindly — the same reason `ingestEvents`
   * keys its own. A batch routinely repeats one person (a CRM export listing someone twice,
   * or a person brand new to the network who appears under two rows). Without folding here:
   *
   *   - `bulkMergeContactsForUser` would receive two VALUES rows for the same contact id.
   *     Unlike the interactions upsert this module's sibling uses, that UPDATE...FROM has no
   *     ON CONFLICT to raise on it — Postgres just applies one of the two rows, arbitrarily.
   *   - A brand-new person appearing twice would be queued for creation twice, because the
   *     duplicate index cannot see this batch's own pending creates until after they are
   *     written — the in-batch case `findDuplicateCandidatesIndexed` alone cannot catch.
   */
  const toCreate: ContactInput[] = [];
  const createScores: number[] = [];
  const createIndexByKey = new Map<string, number>();
  const createIndexesByName = new Map<string, number[]>();
  const mergeByContactId = new Map<string, Partial<ContactInput>>();
  // Second emails and phones, claimed as identifiers once the contact exists (PR 6).
  const extraClaims: Array<{ contactId: string; keys: ReturnType<typeof identityKeysFor> }> = [];
  const createExtras: Array<ReturnType<typeof identityKeysFor>> = [];

  for (const person of people) {
    const name = person.fullName?.trim();
    if (!name) continue;
    stats.seen++;

    let [best] = findDuplicateCandidatesIndexed(ctx.index, {
      fullName: name,
      email: person.email ?? null,
      linkedinUrl: person.linkedinUrl ?? null,
      xHandle: person.xHandle ?? null,
      phone: person.phone ?? null,
      company: person.company ?? null,
      title: person.title ?? null,
    });
    // Not found by the primary address or number: their others may be what Orbit knows.
    for (const other of [...(person.otherEmails ?? []).map((email) => ({ email })), ...(person.otherPhones ?? []).map((phone) => ({ phone }))]) {
      if (best && best.confidence >= ctx.options.matchConfidence) break;
      [best] = findDuplicateCandidatesIndexed(ctx.index, { fullName: name, ...other });
    }
    const extraKeys = [
      ...(person.otherEmails ?? []).flatMap((email) => identityKeysFor({ email })),
      ...(person.otherPhones ?? []).flatMap((phone) => identityKeysFor({ phone })),
    ];

    if (best && best.confidence >= ctx.options.matchConfidence) {
      ctx.touchedContactIds.add(best.contact.id);
      if (extraKeys.length) extraClaims.push({ contactId: best.contact.id, keys: extraKeys });
      const input = toContactInput(person, ctx.options.source);
      const existing = mergeByContactId.get(best.contact.id);
      if (existing) {
        mergeByContactId.set(best.contact.id, foldPersonInput(existing, input));
      } else {
        stats.matched++;
        mergeByContactId.set(best.contact.id, input);
      }
      continue;
    }

    if (!ctx.options.createsContacts) continue;

    // Already queued to be created earlier in this same batch — fold in, do not re-create.
    const keys = personKeys(person);
    const nameOnly = !(person.linkedinUrl?.trim() || person.email?.trim() || person.xHandle?.trim());
    const incoming = toContactInput(person, ctx.options.source);
    const nameKey = sameName(name);
    // Two profiles are two people, whatever else they share, and so are two names on one address.
    const mayBe = (i: number | undefined) => {
      if (i === undefined) return false;
      const [theirs, ours] = [profileOf(toCreate[i].linkedinUrl), profileOf(incoming.linkedinUrl)];
      return theirs && ours ? theirs === ours : !clearlyDifferentPeople(toCreate[i].fullName, name);
    };
    const pending =
      keys.map((key) => createIndexByKey.get(key)).find(mayBe) ??
      (nameOnly ? createIndexesByName.get(nameKey)?.find((i) => sameNamesake(toCreate[i], incoming)) : undefined);
    const remember = (at: number) => keys.forEach((key) => createIndexByKey.has(key) || createIndexByKey.set(key, at));
    if (pending !== undefined) {
      toCreate[pending] = foldPersonInput(toCreate[pending], incoming) as ContactInput;
      // An address or number the first entry did not have is a second one of theirs.
      createExtras[pending].push(...identityKeysFor({ email: person.email, phone: person.phone }), ...extraKeys);
      remember(pending);
      // The folded record knows more than either row did on its own.
      createScores[pending] = Math.max(createScores[pending], completenessScore(person));
      continue;
    }

    // A company, a machine mailbox or a shared inbox in an address book is not a person to
    // keep in touch with. Before the cap, so it never takes a person's place there.
    if (!isAdmissibleRecord(name, person.email)) continue;

    // Tags belong on the create path only: a matched contact's tags are the user's to manage.
    const input: ContactInput = {
      ...incoming,
      tagNames: ctx.options.tagNames,
    };
    remember(toCreate.length);
    if (nameOnly) createIndexesByName.set(nameKey, [...(createIndexesByName.get(nameKey) ?? []), toCreate.length]);
    toCreate.push(input);
    createExtras.push(extraKeys);
    createScores.push(completenessScore(person));
  }

  const extrasByEmail = new Map(toCreate.flatMap(({ email }, i) => (email && createExtras[i].length ? [[email.toLowerCase(), createExtras[i]]] : [])));

  // The plan's contact cap is applied here, AFTER the whole batch has been seen, so that when it
  // bites the people who are kept are the best-described ones rather than whoever the provider
  // happened to list first. In-batch repeats were already folded above, so each blocked person
  // is counted once. `ctx.headroom` is decremented per created contact below, so across the
  // pages of one book the cap is spent as it goes.
  if (ctx.headroom !== null && toCreate.length > Math.max(0, ctx.headroom)) {
    const keep = Math.max(0, ctx.headroom);
    const ranked = toCreate
      .map((input, i) => ({ input, score: createScores[i], i }))
      .sort((a, b) => b.score - a.score || a.i - b.i);
    stats.blockedByPlan += toCreate.length - keep;
    toCreate.splice(0, toCreate.length, ...ranked.slice(0, keep).map((r) => r.input));
  }

  // 1 statement (plus the resolver's primed lookups, which are per-batch, not per-row).
  if (toCreate.length > 0) {
    const created = await createContactsBulkForUser(ctx.userId, toCreate, ctx.companyResolve, {
      by: "address_book",
      skipRevalidate: true,
      skipEmbedding: true,
      skipSummary: true,
      skipCloseness: true,
      headroom: ctx.headroom,
    });
    stats.created = created.length;
    // Fewer created than asked for means the cap bit part-way through the batch.
    stats.blockedByPlan += toCreate.length - created.length;
    if (ctx.headroom !== null) ctx.headroom -= created.length;
    for (const contact of created) {
      ctx.touchedContactIds.add(contact.id);
      const extra = contact.email ? extrasByEmail.get(contact.email.toLowerCase()) : undefined;
      if (extra) extraClaims.push({ contactId: contact.id, keys: extra });
      // Fold new contacts into the index so a LATER batch matches them rather than creating
      // the person again. Within this batch, `createIndexByKey` already did that job.
      addToDuplicateIndex(ctx.index, {
        id: contact.id,
        fullName: contact.fullName,
        email: contact.email,
        linkedinUrl: contact.linkedinUrl,
        xHandle: contact.xHandle,
        phone: contact.phone,
        company: contact.company,
        title: contact.title,
      });
    }
  }

  // 1 statement.
  if (mergeByContactId.size > 0) {
    await bulkMergeContactsForUser(
      ctx.userId,
      [...mergeByContactId.entries()].map(([contactId, input]) => ({ contactId, input })),
      ctx.companyResolve,
      { source: "address_book" }
    );
  }

  // 0-1 statements: every second email and phone, on whoever they turned out to be.
  await claimIdentitiesBulk(ctx.userId, extraClaims, "address_book");

  return stats;
}
