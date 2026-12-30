/**
 * What a name has to have before it is worth asking Postgres how alike it is to a typed text.
 *
 * pg_trgm compares two texts by their groups of three letters, and takes the typed text apart
 * again for every row. For a sentence that is most of what a people search costs, and almost
 * no name is like a sentence. Whether a name has one of a few letters is much quicker to ask.
 *
 * A leaf: nothing here may import anything that reaches `@/db`.
 */

/** `a % b` holds from this share on: `pg_trgm.similarity_threshold`, which nothing here changes. */
const TENTHS_ALIKE = 3;

/** The groups of three letters of a text, as pg_trgm makes them: of each word with two spaces before it and one after. */
function letterGroups(text: string): string[] {
  const words = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return [...new Set(words.flatMap((word) => {
    const padded = `  ${word} `;
    return Array.from({ length: padded.length - 2 }, (_, i) => padded.slice(i, i + 3));
  }))];
}

export type TrigramCheck = {
  /** Any shorter name, in bytes, has too few groups. */
  minBytes: number;
  /**
   * The name has at least one of these, when it has a space at each end and only letters, digits
   * and spaces between them. What separates its words otherwise ("Mary-Jane") is not looked at.
   */
  oneOf: string[];
};

/**
 * What every name that is `%` the typed text has, and nearly no other. Null where that cannot be
 * told: what counts as a letter outside ASCII depends on the database.
 *
 * Two texts are alike when they share three tenths of all the groups that either has, and so at
 * least three tenths of the typed one's. Whoever shares `shared` of them lacks at most the rest,
 * so has one of any `rest + 1`. The first letters of words are left out of those before anything
 * else, and then the starts and ends of words, since most names have some.
 */
export function trigramCheck(typed: string): TrigramCheck | null {
  if (/[^\x00-\x7f]/.test(typed)) return null;
  const groups = letterGroups(typed);
  if (!groups.length) return null;
  const shared = Math.ceil((TENTHS_ALIKE * groups.length) / 10);
  const spaces = (group: string) => group.split(" ").length;
  const rarestLast = groups.sort((a, b) => spaces(b) - spaces(a));
  return {
    // A word of n letters has n + 1 groups, and a space beside it.
    minBytes: shared - 1,
    oneOf: rarestLast.slice(shared - 1).map((group) => group.replace(/^ +/, " ")),
  };
}
