import type { Contact } from "@/db/schema";
import { companyMatchKeys } from "@/lib/events/company-list-parse";
import { ROLE_EMAIL_LOCALS, classifyName } from "@/lib/names/classify";
import { compareNames } from "@/lib/names/compare";
import { nameKey, nameSimilarity } from "@/lib/names/key";
import { sameGivenName } from "@/lib/names/nicknames";
import { formatPersonName } from "@/lib/names/parse";

/**
 * The columns duplicate detection actually reads.
 *
 * Deliberately not `Contact`: the index was typed on the full row, so every caller was
 * pulling each contact's `notes`, `aiSummary`, `keyFacts`, `sharedInterests`, and
 * `opportunities` across the wire — on every import invocation, including each
 * self-continuation — in order to compare six short strings.
 */
export type DuplicateSubject = Pick<
  Contact,
  "id" | "fullName" | "email" | "linkedinUrl" | "xHandle" | "company" | "title"
> & { phone?: string | null };

/**
 * The line between "confident enough to merge on its own" and "ask a human".
 *
 * At or above it a match is folded automatically; below it the two contacts are both kept
 * and the pair becomes a `duplicate_suggestions` row for the review page. The tiers that
 * clear it are every identifier match plus exact name+company (0.90) and exact name+title
 * (0.85). The tiers that do not are a bare full-name match at 0.60 — two people genuinely
 * can share a name and nothing else — and the fuzzy-name variants (0.80/0.75): edit distance
 * over a whole name cannot tell a typo from a different person ("Rob Martinez" / "Bob
 * Martinez" score 0.92, "Anna Lopez" / "Ana Lopez" 0.89), so those are questions, not answers.
 *
 * Merging on this threshold is safe in a way it was not before: `contact_merges` archives
 * the losing contact whole, so a wrong automatic merge is visible in the recent-merges list
 * and undoable. What this threshold must never do again is drop to 0.60 for a source that
 * creates contacts — calendar sync used to, which silently collapsed every pair of people
 * in a network who happened to share a full name.
 */
export const DUPLICATE_MERGE_CONFIDENCE = 0.85;

/** The `reason` on a pair whose merge was undone. `descriptionsHeldBack` finds the ones from before `contacts.mergeUndone` by it. */
export const MERGE_UNDONE = "Merge undone";

/** Where a match is worth putting in front of a person, though never acting on unattended. */
export const DUPLICATE_REVIEW_CONFIDENCE = 0.7;

/**
 * The most a name match can score against someone with a different LinkedIn profile, unless
 * it looks like one person who changed their profile URL (see `findDuplicateCandidatesIndexed`).
 * The bare-name tier: a question for the review page, never an automatic merge.
 */
export const DIFFERENT_PROFILE_CONFIDENCE = 0.6;

/** Fuzzy-name tiers: below DUPLICATE_MERGE_CONFIDENCE on purpose (see its note), above REVIEW. */
const FUZZY_NAME_COMPANY_CONFIDENCE = 0.8;
const FUZZY_NAME_TITLE_CONFIDENCE = 0.75;

/** The same name and title at two different companies: a common pairing, so asked, not merged. */
const NAME_TITLE_OTHER_COMPANY_CONFIDENCE = 0.8;

/** One phone number under two unrelated full names: an office line, a couple, or a new surname. */
const SHARED_PHONE_CONFIDENCE = 0.75;

function normalize(s: string | null | undefined) {
  return (s || "").trim().toLowerCase();
}

/**
 * The exact-name key: the name as it would be stored (`formatPersonName`), lower-cased. A row
 * saved before names were formatted ("DOE, JANE") and the same person arriving formatted
 * ("Jane Doe") meet on one key; otherwise a re-sync with no identifier makes a duplicate.
 */
function exactNameKey(s: string | null | undefined) {
  return normalize(formatPersonName(s)?.fullName ?? s);
}

/** Punctuation, accents and case folded away for fuzzy name compares. */
const normalizeName = nameKey;
export { nameSimilarity };

/**
 * MUST stay equal to the `linkedin_slug` generated column in `src/db/index.ts`
 * (`lower(split_part(linkedin_url, '/in/', 2) …)`) — the column and this function are two
 * spellings of one rule, and `contact_identities` rows are written from this one.
 *
 * Returns "" when there is no `/in/<slug>`, exactly where the column is NULL. It used to fall
 * back to the whole normalised URL, which gave a company or school page a non-empty "slug":
 * two different people pasted with their employer's page then matched at 0.98 and
 * auto-merged. "" is "no signal" to every caller (no identity key, no duplicate match).
 */
export function linkedinSlug(url: string | null | undefined) {
  if (!url) return "";
  const match = url.match(/linkedin\.com\/in\/([^/?#]+)/i);
  return match ? match[1].toLowerCase() : "";
}

/**
 * Reduce anything that identifies an X/Twitter account to a bare lowercase
 * handle: a full profile URL on either domain, an "@handle", or a bare handle.
 * Returns "" when the input isn't a usable handle, so callers can treat empty
 * as "no signal" rather than matching everything together.
 *
 * Mirrored byte-for-byte in the extension's `extension/src/inject/dom/url.ts`;
 * change both together.
 */
export function normalizeXHandle(value: string | null | undefined) {
  if (!value) return "";
  const trimmed = value.trim();
  const fromUrl = trimmed.match(
    /(?:^|\/\/|\.)(?:x|twitter)\.com\/(?:#!\/)?@?([A-Za-z0-9_]{1,15})(?:[/?#]|$)/i
  );
  const raw = fromUrl ? fromUrl[1] : trimmed.replace(/^@/, "");
  return /^[A-Za-z0-9_]{1,15}$/.test(raw) ? raw.toLowerCase() : "";
}

/**
 * Reduce a phone number to E.164 (`+` followed by digits), or "" when the input carries no
 * usable signal. Phone was previously normalized nowhere and matched on nothing.
 *
 * A bare 10-digit number is assumed NANP (`+1`), which is the only guess made here. That
 * guess can in principle collide a US number with a 10-digit number elsewhere sharing every
 * digit, and such a collision auto-merges two people. Merges are reversible, and the
 * alternative — keying on raw digits — over-merges strictly more (it would also collide
 * `+441234567890` with `01234567890`).
 */
export function normalizePhone(value: string | null | undefined) {
  if (!value) return "";
  const trimmed = value.trim();
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return "";
  if (hasPlus) return digits.length >= 7 && digits.length <= 15 ? `+${digits}` : "";
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  if (digits.length === 10) return `+1${digits}`;
  // Anything else (extensions, partial numbers, unprefixed international) is ambiguous:
  // no key rather than a wrong one.
  return "";
}

/**
 * For entries of one name in one address book: a number without its country code, as "07911 123456"
 * and "+44 7911 123456" are one. Never enough to tell a person by without the name.
 */
export function phoneTail(value: string | null | undefined): string {
  const digits = (value ?? "").replace(/\D/g, "").replace(/^0+/, "");
  // Ten digits are a whole number in most places, and nine where eleven with the code are: "+33 6 12 34 56 78".
  return digits.slice(digits.length === 11 && !digits.startsWith("1") ? -9 : -10);
}

/** The notes of two entries for one person: whatever either says is kept, and said once. */
export function bothNotes<T extends string | undefined>(kept: T, other: T): T | string {
  return kept && other && !kept.includes(other) ? `${kept}\n\n${other}` : kept || other;
}

/**
 * What the in-memory index files a phone under: E.164, or the digits as written when a number has
 * no country code ("07911 123456"), so the same entry read twice is one person. Never stored as an
 * identity: across two books those digits can be two people's.
 */
function phoneMatchKey(value: string | null | undefined): string {
  const digits = (value ?? "").replace(/\D/g, "");
  return normalizePhone(value) || (digits.length >= 7 ? `as-written:${digits}` : "");
}

/**
 * Mailbox local parts that belong to an organisation rather than a person. A shared inbox
 * is not an identity — without this, importing `info@acme.com` for three different people
 * at Acme would collapse all three into one contact, and the unique index on
 * `contact_identities` would make that collapse mandatory rather than merely likely.
 */
// `ROLE_EMAIL_LOCALS` lives in `@/lib/names/classify`, FROZEN there.

/** True when an address identifies a mailbox rather than a person. */
export function isRoleEmail(value: string | null | undefined) {
  const email = normalize(value);
  const at = email.lastIndexOf("@");
  if (at <= 0) return false;
  const local = email.slice(0, at).replace(/\+.*$/, "");
  return ROLE_EMAIL_LOCALS.has(local);
}

/**
 * The identifier kinds strong enough to say "this is the same person" on their own. Each is
 * unique per user in `contact_identities`, which is what makes duplicate prevention
 * race-proof rather than best-effort.
 *
 * Conceptually the same precedence as the `li:`/`em:`/`hd:`/`nm:` prefixes in
 * `attendeeIdentityKey` (`src/lib/events/identity.ts`) and `participantIdentityKey`
 * (`src/lib/ingest/events.ts`), with two deliberate differences: there is no `nm:` kind here
 * (a name is never an identity *across* contacts, only within one event's roster), and every
 * available kind is emitted rather than only the strongest, because a contact owns all of
 * its identifiers at once.
 */
export const IDENTITY_KINDS = ["email", "linkedin_slug", "phone_e164", "x_handle"] as const;
export type IdentityKind = (typeof IDENTITY_KINDS)[number];

export type IdentityKey = { kind: IdentityKind; value: string };

export type IdentityInput = {
  email?: string | null;
  phone?: string | null;
  linkedinUrl?: string | null;
  xHandle?: string | null;
};

/**
 * Every strong identifier carried by a record, normalized. An empty array means "nothing
 * here identifies a person" — such a record can only ever be matched by name, and so can
 * only ever produce a review suggestion, never an automatic merge.
 *
 * Returned sorted by `(kind, value)`. That order is load-bearing at the call site: two
 * concurrent inserts touching the same two identities in opposite order deadlock on the
 * upsert's row locks.
 */
export function identityKeysFor(input: IdentityInput): IdentityKey[] {
  const keys: IdentityKey[] = [];
  const linkedin = linkedinSlug(input.linkedinUrl);
  if (linkedin) keys.push({ kind: "linkedin_slug", value: linkedin });
  const handle = normalizeXHandle(input.xHandle);
  if (handle) keys.push({ kind: "x_handle", value: handle });
  const email = normalize(input.email);
  if (email && email.includes("@") && !isRoleEmail(email)) {
    keys.push({ kind: "email", value: email });
  }
  const phone = normalizePhone(input.phone);
  if (phone) keys.push({ kind: "phone_e164", value: phone });
  return keys.sort((a, b) =>
    a.kind === b.kind ? (a.value < b.value ? -1 : 1) : a.kind < b.kind ? -1 : 1
  );
}

/**
 * Two full names that cannot be one person written two ways ("Alice Park", "Tom Reed"). A
 * first name alone ("Mom", "Al") says too little to overrule a phone number, so both have to
 * be full names.
 */
export function clearlyDifferentPeople(a: string | null | undefined, b: string | null | undefined): boolean {
  const full = (name: string | null | undefined) => classifyName(name).verdict === "person_full";
  return full(a) && full(b) && compareNames(a, b) === "different";
}

export type DuplicateMatch<T extends DuplicateSubject = DuplicateSubject> = {
  contact: T;
  reason: string;
  confidence: number;
  /**
   * True when the match came from a unique identifier rather than a name comparison.
   * Whether it MERGES is decided by `confidence` against `DUPLICATE_MERGE_CONFIDENCE`,
   * not by this.
   */
  strong: boolean;
};

/**
 * Precomputed lookup structure over an existing-contacts list, built once and
 * reused across many `findDuplicateCandidatesIndexed` calls. Exact-tier
 * matches (LinkedIn URL, email, name+company, name+title, name) become O(1)
 * map lookups instead of an O(existing.length) scan per row; only the fuzzy
 * fallback still scans, and only within same-first-3-letters name buckets.
 */
export type DuplicateIndex = {
  byLinkedin: Map<string, DuplicateSubject[]>;
  byX: Map<string, DuplicateSubject[]>;
  byEmail: Map<string, DuplicateSubject[]>;
  byPhone: Map<string, DuplicateSubject[]>;
  byNameCompany: Map<string, DuplicateSubject[]>;
  byNameTitle: Map<string, DuplicateSubject[]>;
  byName: Map<string, DuplicateSubject[]>;
  fuzzyBuckets: Map<string, DuplicateSubject[]>;
};

function pushTo<K>(map: Map<K, DuplicateSubject[]>, key: K, contact: DuplicateSubject) {
  const list = map.get(key);
  if (list) list.push(contact);
  else map.set(key, [contact]);
}

/**
 * Join two normalized fields into one Map key. The separator is ASCII Unit Separator,
 * written as an escape (never a literal control byte) so it stays visible in source and
 * greppable — a literal NUL here once made this whole file read as binary to grep. It's
 * a character no real name/company/title contains, so `("Ada Lovelace", "Corp")` cannot
 * collide with `("Ada", "Lovelace Corp")` the way a space separator would. Every producer
 * and consumer of these keys must go through this function.
 */
function compositeKey(a: string, b: string) {
  return `${a}\u001f${b}`;
}

/**
 * The fuzzy-scan buckets a name belongs to.
 *
 * Deliberately more than one. Bucketing on the first three letters of the *whole* name — as
 * this did originally — meant "Jon Smith" (`jon`) and "John Smith" (`joh`) never landed in
 * the same bucket, so the indexed matcher could not see a near-miss the old linear matcher
 * caught. Indexing under the first *and* last token's prefix means a typo in either half
 * still leaves the two names sharing a bucket.
 */
function fuzzyBucketKeys(fullName: string | null | undefined): string[] {
  const tokens = normalizeName(fullName).split(" ").filter(Boolean);
  if (!tokens.length) return [""];
  const keys = new Set<string>([tokens[0].slice(0, 3)]);
  if (tokens.length > 1) keys.add(tokens[tokens.length - 1].slice(0, 3));
  return [...keys];
}

function emptyIndex(): DuplicateIndex {
  return {
    byLinkedin: new Map(),
    byX: new Map(),
    byEmail: new Map(),
    byPhone: new Map(),
    byNameCompany: new Map(),
    byNameTitle: new Map(),
    byName: new Map(),
    fuzzyBuckets: new Map(),
  };
}

/**
 * Add a single contact (e.g. one just created mid-batch) into an existing index.
 *
 * `buildDuplicateIndex` is defined in terms of this rather than repeating the key
 * derivation: a past bug had the two computing composite keys with different separators,
 * which silently under-merged mid-batch contacts. One body cannot drift from itself.
 */
export function addToDuplicateIndex(index: DuplicateIndex, contact: DuplicateSubject) {
  const name = exactNameKey(contact.fullName);
  const email = normalize(contact.email);
  const linkedin = linkedinSlug(contact.linkedinUrl);
  const xHandle = normalizeXHandle(contact.xHandle);
  const company = normalize(contact.company);
  const title = normalize(contact.title);

  if (linkedin) pushTo(index.byLinkedin, linkedin, contact);
  if (xHandle) pushTo(index.byX, xHandle, contact);
  if (email) pushTo(index.byEmail, email, contact);
  const phone = phoneMatchKey(contact.phone);
  if (phone) pushTo(index.byPhone, phone, contact);
  if (name && company) pushTo(index.byNameCompany, compositeKey(name, company), contact);
  if (name && title) pushTo(index.byNameTitle, compositeKey(name, title), contact);
  if (name) pushTo(index.byName, name, contact);
  for (const key of fuzzyBucketKeys(contact.fullName)) pushTo(index.fuzzyBuckets, key, contact);
}

/**
 * File a contact under one more identifier it owns in `contact_identities` (a second email,
 * a phone, an older LinkedIn URL), so a record carrying that identifier finds them. Values
 * arrive already normalized by `identityKeysFor`.
 */
export function addIdentityToIndex(index: DuplicateIndex, key: { kind: string; value: string }, contact: DuplicateSubject) {
  const map =
    key.kind === "email" ? index.byEmail
    : key.kind === "phone_e164" ? index.byPhone
    : key.kind === "linkedin_slug" ? index.byLinkedin
    : key.kind === "x_handle" ? index.byX
    : null;
  if (!map || map.get(key.value)?.includes(contact)) return;
  pushTo(map, key.value, contact);
}

export function buildDuplicateIndex(existing: DuplicateSubject[]): DuplicateIndex {
  const index = emptyIndex();
  for (const contact of existing) addToDuplicateIndex(index, contact);
  return index;
}

export type DuplicateProbe = {
  fullName?: string | null;
  email?: string | null;
  linkedinUrl?: string | null;
  xHandle?: string | null;
  phone?: string | null;
  company?: string | null;
  title?: string | null;
};

/**
 * The one matcher.
 *
 * There used to be a second, linear implementation of these same tiers. The two were not
 * equivalent — the linear one `continue`d after its first tier hit while this one collects
 * across tiers — so a preview and the write path that followed it could disagree about the
 * same row. Callers holding a small array should use `matchAgainst`, which builds a
 * throwaway index; callers matching many probes against one population must hoist
 * `buildDuplicateIndex` out of their loop.
 */
export function findDuplicateCandidatesIndexed(
  index: DuplicateIndex,
  incoming: DuplicateProbe
): DuplicateMatch[] {
  const name = exactNameKey(incoming.fullName);
  const email = normalize(incoming.email);
  const linkedin = linkedinSlug(incoming.linkedinUrl);
  const xHandle = normalizeXHandle(incoming.xHandle);
  const company = normalize(incoming.company);
  const title = normalize(incoming.title);

  const matched = new Set<DuplicateSubject>();
  const matches: DuplicateMatch[] = [];

  /**
   * A name match against someone on a DIFFERENT LinkedIn profile. Two profiles are two
   * people unless it looks like one person who changed their profile URL: the exact same
   * name at the same company. Anything else is held below `DUPLICATE_MERGE_CONFIDENCE`, so it
   * is asked about rather than merged: similar names sharing a title ("Jon Smith"/"John
   * Smith", both "Software Engineer") were being folded into one contact. A similar name is
   * never enough on its own here, even at the same company in the same role: two colleagues
   * can be one letter apart, and a wrong merge costs more than one review prompt.
   */
  const nameMatch = (contact: DuplicateSubject, reason: string, confidence: number): DuplicateMatch => {
    const theirs = linkedin ? linkedinSlug(contact.linkedinUrl) : "";
    if (!theirs || theirs === linkedin) return { contact, reason, confidence, strong: false };
    const sameCompany = Boolean(company) && company === normalize(contact.company);
    const exactName = Boolean(name) && name === exactNameKey(contact.fullName);
    if (sameCompany && exactName) {
      return { contact, reason: `${reason} (LinkedIn profile changed)`, confidence, strong: false };
    }
    return {
      contact,
      reason: `${reason}, different LinkedIn profile`,
      confidence: Math.min(confidence, DIFFERENT_PROFILE_CONFIDENCE),
      strong: false,
    };
  };

  const addAll = (
    contacts: DuplicateSubject[] | undefined,
    reason: string,
    confidence: number,
    strong: boolean
  ) => {
    for (const contact of contacts || []) {
      if (matched.has(contact)) continue;
      matched.add(contact);
      matches.push(strong ? { contact, reason, confidence, strong } : nameMatch(contact, reason, confidence));
    }
  };

  if (linkedin) addAll(index.byLinkedin.get(linkedin), "Same LinkedIn URL", 0.98, true);
  if (xHandle) addAll(index.byX.get(xHandle), "Same X handle", 0.97, true);
  if (email) {
    // info@ and team@ are shared by everyone there, so one only counts for the same name
    // (or a record that has none). `identityKeysFor` leaves them out for the same reason.
    const holders = index.byEmail.get(email);
    const sameInbox = isRoleEmail(email)
      ? holders?.filter((c) => !name || !exactNameKey(c.fullName) || compareNames(incoming.fullName, c.fullName) !== "different")
      : holders;
    addAll(sameInbox, "Same email", 0.95, true);
  }
  const phone = phoneMatchKey(incoming.phone);
  if (phone) {
    const holders = index.byPhone.get(phone) ?? [];
    const others = new Set(holders.filter((c) => clearlyDifferentPeople(incoming.fullName, c.fullName)));
    addAll(holders.filter((c) => !others.has(c)), "Same phone", 0.95, true);
    addAll([...others], "Same phone, different name", SHARED_PHONE_CONFIDENCE, false);
  }
  if (name && company)
    addAll(
      index.byNameCompany.get(compositeKey(name, company)),
      "Same name + company",
      0.9,
      false
    );
  if (name && title) {
    const companyKeys = companyMatchKeys(incoming.company);
    for (const contact of index.byNameTitle.get(compositeKey(name, title)) ?? []) {
      const theirs = companyMatchKeys(contact.company);
      const elsewhere = companyKeys.length > 0 && theirs.length > 0 && !theirs.some((k) => companyKeys.includes(k));
      addAll(
        [contact],
        elsewhere ? "Same name + title, different company" : "Same name + title",
        elsewhere ? NAME_TITLE_OTHER_COMPANY_CONFIDENCE : 0.85,
        false
      );
    }
  }
  if (name) addAll(index.byName.get(name), "Same full name", 0.6, false);

  // Fuzzy fallback, scoped to the buckets the incoming name belongs to. A contact can sit in
  // two buckets, so `matched` (not a per-bucket set) is what keeps it to one match.
  for (const key of fuzzyBucketKeys(incoming.fullName)) {
    for (const contact of index.fuzzyBuckets.get(key) || []) {
      if (matched.has(contact)) continue;
      // A similar name only counts alongside a shared company or title, so those two string
      // comparisons go first and the edit distance runs only when one of them holds. Same
      // matches, same order; but buckets grow with the network, and computing the distance
      // for every member was 53% of an import's CPU (20k-row LinkedIn import, --cpu-prof).
      const sameCompany = company && company === normalize(contact.company);
      const sameTitle = title && title === normalize(contact.title);
      if (!sameCompany && !sameTitle) continue;
      const fuzzy = nameSimilarity(incoming.fullName, contact.fullName);
      if (fuzzy < 0.88) continue;
      if (sameCompany) {
        matched.add(contact);
        matches.push(nameMatch(contact, "Similar name + company", FUZZY_NAME_COMPANY_CONFIDENCE));
      } else if (sameTitle) {
        matched.add(contact);
        matches.push(nameMatch(contact, "Similar name + title", FUZZY_NAME_TITLE_CONFIDENCE));
      }
    }
  }

  return matches.sort((a, b) => b.confidence - a.confidence);
}

/**
 * Match one probe against a small in-memory population, building a throwaway index.
 *
 * Convenience for callers that already hold a short candidate list (the extension's
 * pre-limited page resolve, a smoke test). Never call this in a loop over many probes —
 * that rebuilds the index every iteration and is slower than the O(N) scan it replaced.
 * Generic so a caller holding full `Contact` rows gets `contact: Contact` back.
 */
export function matchAgainst<T extends DuplicateSubject>(
  existing: T[],
  incoming: DuplicateProbe
): DuplicateMatch<T>[] {
  return findDuplicateCandidatesIndexed(
    buildDuplicateIndex(existing),
    incoming
  ) as DuplicateMatch<T>[];
}

export function daysAgo(date: Date | string | null | undefined) {
  if (!date) return Infinity;
  const d = typeof date === "string" ? new Date(date) : date;
  return Math.floor((Date.now() - d.getTime()) / (1000 * 60 * 60 * 24));
}

// ── Loose name candidates (review cards) ──────────────────────────────────────────────

export type LooseNameSubject = DuplicateSubject & {
  preferredName?: string | null;
  lastInteractionAt?: Date | string | null;
};

/**
 * Candidates the exact matcher cannot see, for a review card to OFFER (never to merge on):
 * "Mike" or "Mike Torres" for Michael Torres, "Jose Ruiz" for José Ruiz, a first name the
 * user only ever wrote alone. Every score stays below `DUPLICATE_MERGE_CONFIDENCE` except
 * an accent-only difference with the same company, which is the exact tier spelled twice.
 */
export function findLooseNameCandidates<T extends LooseNameSubject>(
  existing: readonly T[],
  incoming: { fullName?: string | null; company?: string | null },
): DuplicateMatch<T>[] {
  const tokens = normalizeName(incoming.fullName).split(" ").filter(Boolean);
  if (!tokens.length) return [];
  const folded = tokens.join(" ");
  const company = normalizeName(incoming.company);
  const first = tokens[0];
  const last = tokens.length > 1 ? tokens[tokens.length - 1] : null;

  const out: DuplicateMatch<T>[] = [];
  const firstOnly: T[] = [];
  for (const c of existing) {
    const theirTokens = normalizeName(c.fullName).split(" ").filter(Boolean);
    if (!theirTokens.length) continue;
    const theirs = theirTokens.join(" ");
    const sameCompany = Boolean(company) && company === normalizeName(c.company);
    if (theirs === folded) {
      out.push({ contact: c, reason: sameCompany ? "Same name + company" : "Same name", confidence: sameCompany ? 0.9 : 0.6, strong: false });
      continue;
    }
    const theirFirst = theirTokens[0];
    const preferred = normalizeName(c.preferredName);
    const givenMatches = sameGivenName(first, theirFirst) || (preferred && sameGivenName(first, preferred));
    if (!givenMatches) continue;
    if (last) {
      if (theirTokens.length > 1 && theirTokens[theirTokens.length - 1] === last) {
        out.push({ contact: c, reason: "Same surname, nickname of their first name", confidence: sameCompany ? 0.8 : 0.7, strong: false });
      }
    } else {
      firstOnly.push(c);
    }
  }

  // A first name alone: one contact by that name is a good guess, several are a short list.
  if (firstOnly.length === 1) {
    out.push({ contact: firstOnly[0], reason: "Only contact with this first name", confidence: 0.7, strong: false });
  } else if (firstOnly.length > 1) {
    const recency = (c: T) => (c.lastInteractionAt ? new Date(c.lastInteractionAt).getTime() : 0);
    const sameCo = (c: T) => (company && company === normalizeName(c.company) ? 1 : 0);
    firstOnly
      .sort((a, b) => sameCo(b) - sameCo(a) || recency(b) - recency(a))
      .slice(0, 5)
      .forEach((c) => out.push({ contact: c, reason: "Same first name", confidence: sameCo(c) ? 0.7 : 0.6, strong: false }));
  }
  return out.sort((a, b) => b.confidence - a.confidence);
}
