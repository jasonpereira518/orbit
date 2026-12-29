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

/**
 * Two letters. `contentTokens` keeps those, for AI, VC, EY and 3M; these are the ones that
 * say nothing, with the tails an apostrophe leaves behind ("they're", "I've", "I'll").
 *
 * Apart from `FTS_STOPWORDS`, because the people search reads that list and decides on short
 * words by what stands around them: "Go developers", and "HI" after a town, do say something.
 */
const SHORT_STOPWORDS = new Set([
  "am", "as", "by", "go", "he", "hi", "if", "im", "no", "oh", "ok", "so", "up", "us", "vs",
  "ll", "re", "ve",
]);

/**
 * Content-bearing tokens from a natural-language query, for OR-expansion. Two letters is the
 * floor, but not two digits: "20 people" is not about 20.
 */
export function contentTokens(query: string): string[] {
  return [...new Set(
    query.toLowerCase().split(/[^a-z0-9]+/)
      .filter((t) => (t.length >= 3 || /^(?=.*[a-z])..$/.test(t)) && !FTS_STOPWORDS.has(t) && !SHORT_STOPWORDS.has(t))
  )].slice(0, 8);
}

const LATIN_WORD_CHAR = /[a-z0-9\u00c0-\u024f]/;

/**
 * Whether `lowerText` contains `lowerWord` as a whole word (or run of words): what a NAME
 * needs, where `mentionsTerm`'s running on would find Tom King in "Kingston" and Ana Adams in
 * "Adam". The same Latin letters count as word characters, for the same reason. `counts` may
 * turn a place down, and the next one is looked at.
 */
export function mentionsWord(lowerText: string, lowerWord: string, counts?: (at: number) => boolean): boolean {
  if (!lowerWord) return false;
  for (let at = lowerText.indexOf(lowerWord); at !== -1; at = lowerText.indexOf(lowerWord, at + 1)) {
    if (!LATIN_WORD_CHAR.test(lowerText.charAt(at - 1)) && !LATIN_WORD_CHAR.test(lowerText.charAt(at + lowerWord.length)) && (!counts || counts(at))) return true;
  }
  return false;
}

/**
 * Whether `lowerText` (already lower-cased) mentions `term`, by word and not by letters: "ai"
 * is not in "retail", "land" is not in "Brandless". A term has to START a word; one of five
 * letters or more may also run on ("invest" finds "investor"), a shorter one must be the whole
 * word, give or take a plural. Only Latin letters count as word characters, so a language
 * written without spaces still matches anywhere.
 */
export function mentionsTerm(lowerText: string, term: string): boolean {
  const word = term.trim().toLowerCase().replace(/(\p{L}{3}[^s\W])s$/u, "$1");
  if (!word) return false;
  const inWord = (i: number) => LATIN_WORD_CHAR.test(lowerText.charAt(i));
  for (let at = lowerText.indexOf(word); at !== -1; at = lowerText.indexOf(word, at + 1)) {
    if (inWord(at - 1)) continue;
    const end = at + word.length;
    if (word.length >= 5 || !inWord(end) || (lowerText.charAt(end) === "s" && !inWord(end + 1))) return true;
  }
  return false;
}
