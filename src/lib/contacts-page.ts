/**
 * Shared types and constants for the paginated contacts list.
 *
 * Kept out of `src/actions/contacts.ts` because that file is `"use server"`, and a server
 * actions file may only export async functions — a plain `const` there is a build error.
 * Both the server action and the client list component import from here.
 *
 * Deliberately types and constants ONLY — no drizzle, no `@/db`. `ContactsList` (a client
 * component) imports `CONTACTS_PAGE_SIZE` from this file, so anything with a real runtime
 * import of `@/db` living here gets pulled into the browser bundle too: Next.js fails the
 * build with an unhelpful `node:fs` chunk error (`@electric-sql/pglite` reaches for
 * `node:fs`). The actual query — `listContactsPage`, which takes `userId` explicitly so it
 * is unit-testable outside a request — lives in `contacts-page-query.ts`, a server-only
 * sibling nothing client-side imports.
 */

import type { NameGuess } from "@/lib/contact-name-guess";

/**
 * How a contacts page is ordered. The cursor's shape follows from this, so a page fetched
 * under one sort cannot be continued under another.
 *
 * `"relevance"` is the odd one out: it only means something alongside a search query, has
 * no stable keyset (a hybrid-search rank isn't a column), and so never paginates past its
 * first page. See `orderFor` in `src/actions/contacts.ts`.
 */
export type ContactSort =
  | "name"
  | "closeness"
  | "recent"
  | "last_touch"
  | "relevance";

/**
 * The sorts offered in the UI, in the order they appear.
 *
 * `recent` and `last_touch` are not the same question and the labels have to say so.
 * `recent` orders by `updated_at`, which moves whenever ANY write touches the row — an
 * import, an enrichment pass, an avatar backfill. It answers "what changed lately".
 * `last_touch` orders by `last_interaction_at`, which only a logged interaction moves, and
 * answers "who have I actually spoken to". The second is what people mean when they ask
 * the first, so it is the one named plainly.
 */
export const CONTACT_SORTS: { value: ContactSort; label: string }[] = [
  { value: "name", label: "Name" },
  { value: "closeness", label: "Closeness" },
  { value: "last_touch", label: "Last in touch" },
  { value: "recent", label: "Recently updated" },
];

/**
 * `relevance` is deliberately absent from the picker above and still valid here.
 *
 * It is what a SEARCH sorts by — the page selects it implicitly when `q` is set — and it
 * means nothing without one. Offering it as a fifth chip would let someone pick "relevance"
 * on an empty query and get an ordering with no ranking behind it.
 */
export function isContactSort(value: unknown): value is ContactSort {
  return (
    value === "relevance" || CONTACT_SORTS.some((s) => s.value === value)
  );
}

/**
 * "Gone quiet" thresholds, in days since the last logged interaction.
 *
 * Deliberately offered as a few named intervals rather than a free number field: the
 * question a user is asking here is "who am I losing touch with", and they do not have a
 * 47-day opinion about it.
 */
export const QUIET_OPTIONS = [
  { value: 30, label: "30+ days" },
  { value: 90, label: "90+ days" },
  { value: 180, label: "180+ days" },
] as const;

/**
 * Parse the `quiet` query parameter into a threshold, or null for "not filtering".
 *
 * Anything unusable collapses to null rather than throwing — this arrives from a URL a user
 * can type. Clamped to the offered range because an unbounded value from a hand-edited URL
 * would either match everyone (0) or nobody (99999) while the chip still claimed to be
 * filtering.
 */
export function parseQuietDays(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  const days = Math.round(n);
  const allowed = QUIET_OPTIONS.map((o) => o.value as number);
  return allowed.includes(days) ? days : null;
}

export const CONTACTS_PAGE_SIZE = 50;

/** The `?school=` value meaning "any of my schools". Not a name a school could have. */
export const SAME_SCHOOL_AS_ME = "@mine";

export type ContactsPageFilters = {
  q?: string;
  company?: string;
  minScore?: number;
  followUp?: "due";
  /**
   * Only contacts whose last logged interaction is at least this many days old. Contacts
   * with no interaction at all are included: "never" is quieter than any threshold.
   */
  quiet?: number;
  sort?: ContactSort;
  /** Jump the A–Z rail to a letter. "#" means everything sorting before "a". */
  letter?: string;
  /** Restrict to contacts carrying this tag, matched case-insensitively. */
  tag?: string;
  /**
   * Alumni of a school (`schoolCondition`), or `SAME_SCHOOL_AS_ME` for anyone who went to one
   * of the user's own schools (`user_settings.schools`).
   */
  school?: string;
  cursor?: string;
  limit?: number;
  /** Narrow the list to one import's people — the added and the matched-existing alike. */
  importId?: string;
};

export type ContactListRow = {
  id: string;
  fullName: string;
  firstName: string | null;
  lastName: string | null;
  preferredName: string | null;
  /** Only an unsure guess (`openNameGuess`): the name gets a "?". */
  nameGuess: NameGuess | null;
  title: string | null;
  company: string | null;
  school: string | null;
  location: string | null;
  linkedinUrl: string | null;
  profileImageUrl: string | null;
  /** True when the avatar route has a LinkedIn URL or email it could still resolve from. */
  canResolveAvatar: boolean;
  relationshipScore: number;
  /** 0–1, matching what the UI renders. Stored as a 0–100 integer so it can be indexed. */
  closeness: number;
  closenessTier: "inner" | "mid" | "outer";
  priorityLevel: number;
  nextFollowUpAt: Date | null;
  lastInteractionAt: Date | null;
  /** `contacts.source`; the list only reads it for the guided tour's "Example" chip. */
  source: string | null;
  tags: string[];
  /** Why this contact matched an active search, only when that isn't obvious from the row
   *  itself (e.g. a past role, not their current company field). Null outside a search, and
   *  for the common case where the match is already visible in the row's own text. */
  matchReason: string | null;
  /**
   * One of the people the import in `?importId=` added, so the list can mark them. False
   * without an import in the URL. The done card's "Meet your N new people" opens everyone,
   * with these N marked, rather than a list of only them.
   */
  fromImport: boolean;
};

export type ContactsPage = {
  items: ContactListRow[];
  nextCursor: string | null;
  /** Total matching the filters. Only computed for the first page; null when continuing. */
  total: number | null;
  /**
   * Set on a first-page search answered in `lexical` mode: these are the literal matches, in
   * the order the full search would put them (or see `rankedFirst`), and the exact total, the
   * matches found by meaning or work history, their labels and the final order are still to come
   * from `enrichContactsSearch`, which streams in the same response.
   */
  searchPending?: boolean;
  /**
   * With `searchPending`: whether the literal search matched more than this page holds. The
   * enrichment needs it to build the final page from this page plus the ranked contacts,
   * instead of running the literal search a second time. Server-side only in practice.
   */
  lexicalOverflow?: boolean;
  /**
   * With `searchPending`: nobody matches every word literally, so `items` are the people the
   * ranking put first instead. They show while the search goes on and count for nothing in where
   * it ends: the final page may leave some of them out.
   */
  rankedFirst?: boolean;
};

/**
 * What the second step adds to a lexical first page (`enrichContactsSearch`). Applying it with
 * `mergeSearchEnrichment` gives exactly the page the one-shot hybrid search returns.
 */
export type ContactsSearchEnrichment = {
  /** The exact total, as the one-shot search counted it (literal and meaning matches). */
  total: number;
  /**
   * The final first page, best first. Null when the lexical page already is the final one
   * (nothing to widen with or rank by), so the client keeps its list.
   */
  order: string[] | null;
  /** Only the rows in `order` the first page did not already carry. */
  rows: ContactListRow[];
  /** Contact id -> why it matched, for the non-obvious matches (work history, meaning). */
  matchReasons: Record<string, string>;
  /** The final page's cursor (meaningful when `order` is set). */
  nextCursor: string | null;
};

export type ContactPickerOption = {
  id: string;
  fullName: string;
  preferredName: string | null;
  company: string | null;
  /** For the gendered fallback illustration when there is no photo. */
  firstName: string | null;
  /**
   * Already browser-safe — `clientAvatarUrlSql` decides this in Postgres so a picker never
   * selects `profile_image_url`, which holds up to 120 KB of base64 per contact.
   */
  avatarUrl: string | null;
};
