/**
 * The content-bearing words of a natural-language question.
 *
 * A leaf on purpose, for the same reason `chat-attention-match.ts` and `chat-roster-match.ts`
 * are: several sides need the same answer and a second copy of this list would drift.
 * `memory-search.ts` uses `contentTokens` to OR-expand a `tsquery` over the user's own writing,
 * `note-window.ts` to decide which part of a long note the model actually gets to read, and
 * Radar (`radar/connect.ts`, `radar/semantic-match.ts`) to see which words two texts share.
 *
 * The people search in `hybrid-search.ts` has no use for it: it reads what was typed with
 * `search-request.ts`, which looks for other ways to say a word as well, and takes only
 * `FTS_STOPWORDS` from here. So the word that finds a contact need not be one that
 * `note-window.ts` looks for in their note.
 *
 * Nothing here may import anything that reaches the database: `hybrid-search.ts` imports
 * `@/db`, and a client component pulling this in through a pure sibling would fail the build
 * with a `node:fs` chunking error that names neither file.
 */

/**
 * Words too common to narrow anything, plus the ones people spend a networking question on
 * ("who do I know…") that say nothing about the subject.
 */
export const FTS_STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "but", "of", "to", "in", "on", "at", "for", "with", "from",
  "who", "whom", "whose", "what", "which", "where", "when", "why", "how",
  "do", "does", "did", "is", "are", "was", "were", "be", "been", "being",
  "i", "me", "my", "we", "our", "you", "your", "they", "them", "their", "it", "its",
  "know", "knows", "anyone", "someone", "somebody", "people", "person", "contact", "contacts",
  "can", "could", "would", "should", "have", "has", "had", "that", "this", "these", "those",
]);

/** Content-bearing tokens from a natural-language query, for OR-expansion. */
export function contentTokens(query: string): string[] {
  return [...new Set(
    query.toLowerCase().split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3 && !FTS_STOPWORDS.has(t))
  )].slice(0, 8);
}
