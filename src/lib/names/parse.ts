/**
 * A person's name as sources hand it over, made fit to store: "DOE, JANE (Acme)" → Jane Doe.
 * Only reshapes; whether it is a person at all is `classifyName`'s question.
 */

export type PersonName = { fullName: string; firstName: string | null; lastName: string | null };

const HONORIFICS = new Set(["mr", "mrs", "ms", "miss", "mx", "dr", "prof", "sir", "dame"]);
/** Kept: they are part of what the person is called. */
const GENERATIONAL = new Set(["jr", "sr", "ii", "iii", "iv"]);
/** Dropped: letters after a name, not the name. */
const CREDENTIALS = new Set([
  "phd", "md", "mba", "cpa", "esq", "jd", "pe", "rn", "dds", "cfa", "pmp",
  "lcsw", "lmsw", "lmft", "msw", "psyd", "pharmd", "dvm", "np", "fnp", "bsn", "msn", "dnp",
  "csm", "cspo", "cissp", "cisa", "cism", "shrm-cp", "shrm-scp", "phr", "sphr",
]);
/** "she/her", "they/them/theirs": said beside a name, never part of it. */
const PRONOUNS = /^(?:she|he|they|ze|xe|any)\/\p{L}+(?:\/\p{L}+)?$/u;
/** Lower-case inside a name when recasing ("Ludwig van Beethoven"), never as the first word. */
const PARTICLES = new Set(["van", "von", "de", "der", "den", "da", "das", "do", "dos", "del", "della", "di", "du", "la", "le", "bin", "binti", "al"]);

const bare = (w: string) => w.toLowerCase().replace(/\./g, "");
/** Letters or pronouns after a name: dropped. */
const isSuffix = (w: string) => CREDENTIALS.has(bare(w)) || PRONOUNS.test(bare(w));

/** "o'brien" → "O'Brien", "anne-marie" → "Anne-Marie". */
function capWord(w: string): string {
  return w.toLowerCase().replace(/(^|['’-])(\p{L})/gu, (_, sep: string, c: string) => sep + c.toUpperCase());
}

/** First word, then the rest: what five of the old six splitters did. */
export function splitName(fullName: string | null | undefined): { firstName: string | null; lastName: string | null } {
  const parts = (fullName ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { firstName: null, lastName: null };
  return { firstName: parts[0], lastName: parts.length > 1 ? parts.slice(1).join(" ") : null };
}

export function formatPersonName(raw: string | null | undefined): PersonName | null {
  let n = (raw ?? "")
    .replace(/[\u0000-\u001f]/g, " ")
    .replace(/^["'“”‘’\s]+|["'“”‘’\s]+$/g, "")
    // "Jane Doe (Acme)", "Jane Doe [External]", "Jane Doe via Google Docs", "Jane Doe | Acme"
    .replace(/\s*[([{][^)\]}]*[)\]}]\s*$/g, "")
    .replace(/\s+(?:via|from|@)\s+.+$/i, "")
    .replace(/\s+[|•·]\s+.+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!n) return null;

  // "Doe, Jane" → "Jane Doe"; "Jane Doe, PhD" / "Jane Doe, Jr." keep their order. So does
  // "Jane Doe, XYZ" or "Jane Doe, EdD": after a whole name typed in mixed case, a word that
  // begins and ends in capitals is letters we don't list, not a first name.
  const commas = n.split(",").map((s) => s.trim()).filter(Boolean);
  if (commas.length >= 2) {
    const wholeName = commas[0].includes(" ") && /\p{Ll}/u.test(commas[0]) && !PARTICLES.has(bare(commas[0].split(" ")[0]));
    const trailing = commas
      .slice(1)
      .every((t) => t.split(/\s+/).every((w) => GENERATIONAL.has(bare(w)) || isSuffix(w) || (wholeName && /^\p{Lu}[\p{L}-]*\p{Lu}$/u.test(w))));
    if (trailing) n = [commas[0], ...commas.slice(1).filter((t) => GENERATIONAL.has(bare(t)))].join(" ");
    else if (commas.length === 2 && commas[0].split(" ").length <= 2 && commas[1].split(" ").length <= 2) {
      n = `${commas[1]} ${commas[0]}`;
    }
  }

  let words = n.split(" ");
  while (words.length > 1 && HONORIFICS.has(bare(words[0]))) words.shift();
  while (words.length > 1 && isSuffix(words[words.length - 1])) words.pop();

  // Recase only a name typed all one case; "McKinsey" and "DeShawn" are kept as written.
  const letters = words.join("").replace(/[^\p{L}]/gu, "");
  const oneCase = letters.length > 1 && (letters === letters.toUpperCase() || letters === letters.toLowerCase());
  if (oneCase && /\p{Lu}|\p{Ll}/u.test(letters)) {
    // A particle leads into a surname; one that ends the name IS the surname ("Kevin Le").
    const surnameAt = words.findLastIndex((w) => !GENERATIONAL.has(bare(w)));
    words = words.map((w, i) => {
      const b = bare(w);
      if (i > 0 && i !== surnameAt && PARTICLES.has(b)) return b;
      if (GENERATIONAL.has(b)) return b === "jr" || b === "sr" ? `${b[0].toUpperCase()}${b[1]}.` : b.toUpperCase();
      return capWord(w);
    });
  }

  const fullName = words.join(" ");
  return { fullName, ...splitName(fullName) };
}

/** What to call someone in a sentence: "Elena" for "Dr. Elena Vasquez". */
export const firstNameOf = (fullName: string): string => formatPersonName(fullName)?.firstName ?? fullName;

/** Whether a line already says who it is about: "Read Sarah’s essay" does, "Send the deck" does not. */
export const saysWho = (line: string, firstName: string): boolean =>
  line.toLowerCase().split(/[^\p{L}\p{N}]+/u).includes(firstName.toLowerCase());
