/**
 * Logging a person by pasting their LinkedIn URL.
 *
 * Everything here is pure and free of runtime imports so the capture panel — a client
 * component — can run the same detection the server does. Nothing in this file may reach
 * `@/db`, directly or transitively, or the client bundle fails to chunk with a `node:fs`
 * error that names neither file. The one import is type-only, and therefore erased.
 *
 * The canonical URL built here (`https://www.linkedin.com/in/<slug>`) reduces to exactly
 * the value `linkedinSlug` in lib/duplicates.ts produces, so dedupe, contact_identities and
 * this path all agree on one spelling of a profile rather than three.
 */
import type { ParsedNote } from "@/lib/ai";
import { personNameFromSlug } from "@/lib/names/from-identifier";

export { personNameFromSlug };

/** One profile URL found in pasted text. */
export type LinkedInProfileRef = {
  /** Canonical `https://www.linkedin.com/in/<slug>`. */
  url: string;
  slug: string;
};

/**
 * A pasted profile after lookup. `source` says how much to trust the fields: `apollo`
 * means a real profile match, `url` means everything but the URL was guessed from the
 * slug — which the review card flags rather than presenting as fact.
 */
export type PastedLinkedInPerson = {
  url: string;
  slug: string;
  name: string | null;
  title: string | null;
  company: string | null;
  location: string | null;
  school: string | null;
  email: string | null;
  source: "apollo" | "url";
};

/**
 * Why a paste came back with slug guesses instead of profile data. Null means the lookup
 * ran; every value here is a reason the *user* can act on, which is why it is carried out
 * to the panel rather than logged and forgotten.
 */
export type LinkedInLookupDegradation = "no_key" | "plan" | "error" | null;

/** What a paste's profile URLs produced, for the notice the review step shows. */
export type LinkedInLookupSummary = {
  /** Profile URLs found in the paste and looked up. */
  found: number;
  /** How many came back as real profile matches. */
  resolved: number;
  /** How many contributed a name read off the slug instead. Always 0 on the prose path. */
  guessed: number;
  degraded: LinkedInLookupDegradation;
  /** Profiles past {@link MAX_PASTED_LINKEDIN_PROFILES}, dropped before any lookup. */
  dropped: number;
};

/**
 * How many pasted profiles one capture will look up. Past this the paste is almost
 * certainly an exported list, which belongs in Imports where it can be resumed — and each
 * profile past the cap is a paid Apollo credit spent on a guess.
 */
export const MAX_PASTED_LINKEDIN_PROFILES = 10;

/**
 * `linkedin.com/in/<slug>` on any host LinkedIn serves profiles from — `www.`, a country
 * subdomain (`ca.`, `uk.`), or the bare domain a user typed by hand. The slug stops at
 * whitespace or any character that cannot appear in one, which is what lets a URL sitting
 * mid-sentence ("met sarah (linkedin.com/in/sarah-chen), sharp") come out clean.
 */
const PROFILE_URL_RE =
  /(?:https?:\/\/)?(?:[a-z0-9-]+\.)?linkedin\.com\/in\/([^\s/?#"'<>,;)\]}]+)/gi;

/** The same URL with its tail (`/`, `/details/…`, `?utm_source=share`, `#about`), up to the next separator. */
const PROFILE_URL_WITH_TAIL_RE = new RegExp(`${PROFILE_URL_RE.source}(?:[/?#][^\\s"'<>,;)\\]}]*)?`, "gi");

export function canonicalLinkedInUrl(slug: string) {
  return `https://www.linkedin.com/in/${slug}`;
}

/**
 * Normalize one raw slug: percent-decode it (LinkedIn encodes non-ASCII names), drop
 * trailing punctuation a sentence left attached, and lowercase it so the same profile
 * pasted twice in different casing is one person.
 */
function normalizeSlug(raw: string): string | null {
  let slug = raw.trim();
  try {
    slug = decodeURIComponent(slug);
  } catch {
    // A stray `%` that isn't an escape — keep the raw form rather than losing the profile.
  }
  slug = slug.replace(/[.,;:!?]+$/, "").trim();
  if (!slug) return null;
  return slug.toLowerCase();
}

/** Every distinct LinkedIn profile URL in a block of text, in the order pasted. */
export function extractLinkedInProfileRefs(text: string): LinkedInProfileRef[] {
  if (!text.trim()) return [];
  const out: LinkedInProfileRef[] = [];
  const seen = new Set<string>();

  PROFILE_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PROFILE_URL_RE.exec(text))) {
    const slug = normalizeSlug(match[1] ?? "");
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push({ slug, url: canonicalLinkedInUrl(slug) });
  }
  return out;
}

/**
 * True when the paste is nothing but profile URLs — one, or a list of them.
 *
 * This is what lets "paste a URL, get a person" skip the model entirely: there is no prose
 * for it to read, so the AI pass would be a round-trip and a charge to learn nothing. Only
 * separators may remain once the URLs are removed; a single word of context ("Sarah —
 * linkedin.com/in/…") means the note is prose and goes through the normal parse.
 */
export function isLinkedInOnlyPaste(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (!extractLinkedInProfileRefs(trimmed).length) return false;

  // The URL and whatever rides on it: LinkedIn's own "Copy link" adds a trailing slash, Share
  // adds `?utm_source=share…`, and a profile sub-page adds a path or `#fragment`. None of
  // that is prose, so it leaves with the URL instead of failing the separators test below.
  const remainder = trimmed.replace(PROFILE_URL_WITH_TAIL_RE, " ");
  // Separators people actually paste between URLs: whitespace, commas, semicolons,
  // bullets, dashes, and the numbering a copied list brings with it.
  return !/[^\s,;•\-–—*·|\d.)\]]/u.test(remainder);
}


/** The lines a resolved profile contributes, as the person would read them. */
export function linkedInPersonFactLines(person: PastedLinkedInPerson): string[] {
  const lines: string[] = [];
  if (person.name) lines.push(`Name: ${person.name}`);
  if (person.title) lines.push(`Role: ${person.title}`);
  if (person.company) lines.push(`Company: ${person.company}`);
  if (person.location) lines.push(`Location: ${person.location}`);
  if (person.school) lines.push(`School: ${person.school}`);
  if (person.email) lines.push(`Email: ${person.email}`);
  lines.push(`LinkedIn: ${person.url}`);
  return lines;
}

/**
 * The block folded into the corpus when profile URLs are pasted *alongside* prose, so the
 * model attributes a role and a company to the right person instead of inventing them or
 * leaving the URL as the only thing it knows.
 */
export function linkedInFactsBlock(people: PastedLinkedInPerson[]): string {
  if (!people.length) return "";
  const blocks = people.map((p) => linkedInPersonFactLines(p).join("\n"));
  return `LinkedIn profiles referenced in these notes:\n\n${blocks.join("\n\n")}`;
}

/** The note body stored on the interaction for a profile logged from a bare URL. */
export function linkedInOnlyNoteText(person: PastedLinkedInPerson): string {
  const facts = linkedInPersonFactLines(person).join("\n");
  return `Added from a LinkedIn profile.\n\n${facts}`;
}

/**
 * Shape a resolved profile as a `ParsedNote`, so a pasted URL reaches the review card and
 * the save path through exactly the same structure an AI-parsed person does. No second
 * write path, and no field the reviewer cannot edit before it is saved.
 */
export function parsedNoteFromLinkedInPerson(
  person: PastedLinkedInPerson
): ParsedNote {
  const guessed = person.source === "url";
  return {
    name: person.name,
    company: person.company,
    role: person.title,
    presence: "participant",
    location: person.location,
    email: person.email,
    linkedin_url: person.url,
    met_at: null,
    topics: [],
    action_items: [],
    follow_up_recommendation: null,
    follow_up_days: null,
    relationship_score_suggestion: null,
    tags: [],
    summary: null,
    key_facts: person.school ? [`Studied at ${person.school}`] : [],
    opportunities: [],
    shared_interests: [],
    suggested_next_message: null,
    // A URL says who someone is; it does not discuss anything. There is nothing to score
    // against the user's goals and nothing the conversation could imply, because there
    // was no conversation.
    relevance: null,
    implied_next_steps: [],
    // A profile match is a fact about the person; a slug is a reading of a URL. The card
    // surfaces the difference rather than letting a guessed name look confirmed.
    confidence: guessed ? 0.4 : 0.9,
    interaction_date: null,
    low_confidence_fields: guessed && person.name ? ["name"] : [],
  };
}
