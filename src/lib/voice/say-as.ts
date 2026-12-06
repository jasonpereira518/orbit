/**
 * How Cosmo is told to say a name. Client-safe and pure (scripts/smoke-say-as.ts).
 *
 * Orbit guesses each contact's pronunciation (`contacts.name_pronunciation`, filled by the
 * name sweep): broad American IPA, one IPA word per word of the name. The two voices take it
 * differently:
 *   - Deepgram Aura-2 reads an inline override the agent writes into its own line,
 *     `\{"word": "Nguyen", "pronounce": "ˈwɪn"\}` (braces escaped, at most 128 characters of IPA).
 *   - ElevenLabs reads a per-user pronunciation dictionary (one phoneme rule per word).
 * Both start from `nameSounds`. `stripSayAs` (caption-pace.ts) turns the markup back into the
 * word before anything shows or saves it.
 */

/** What the sweep stores: the name the guess was made for, and its IPA (null = said fine as is). */
export type NamePronunciation = { name: string; ipa: string | null; at: string };

/** One word and how to say it. */
export type NameSound = { word: string; ipa: string };

/**
 * Whether Orbit's own spoken lines (the greeting, nudges, read-backs) carry the markup. Flip off
 * if a real Deepgram call reads the braces of an injected line aloud.
 */
export const INJECT_SAY_AS = true;

/** The one prompt rule (Deepgram only). */
export const SAY_AS_RULE =
  "When a person in a tool result has sayAs, say their name by writing sayAs exactly where the name goes. Never write that markup any other way.";

/** Deepgram's cap on one override's IPA. */
export const SAY_AS_MAX_IPA = 128;
const UNSAFE = /["\\{}\n]/;

function sound(word: string, ipa: string): NameSound | null {
  const w = word.trim();
  const p = ipa.trim();
  if (!w || !p || UNSAFE.test(w) || UNSAFE.test(p)) return null;
  // A guess far longer than the word is a model rambling, not a pronunciation.
  if (p.length > SAY_AS_MAX_IPA || p.length > w.length * 10) return null;
  return { word: w, ipa: p };
}

/**
 * A name's words with their IPA: word by word when the guess has one IPA word per name word,
 * else the whole name as one. Empty when the guess fails a cap.
 */
export function nameSounds(name: string, ipa: string | null | undefined): NameSound[] {
  if (!ipa) return [];
  const words = name.trim().split(/\s+/);
  const sounds = ipa.trim().split(/\s+/);
  if (words.length > 1 && words.length === sounds.length) {
    const out = words.map((w, i) => sound(w, sounds[i]));
    return out.every(Boolean) ? (out as NameSound[]) : [];
  }
  const whole = sound(name, ipa);
  return whole ? [whole] : [];
}

/** Deepgram's inline override for one word. */
export function sayAsMarkup({ word, ipa }: NameSound): string {
  return `\\{"word": "${word}", "pronounce": "${ipa}"\\}`;
}

/** The name as the agent should write it, or null when there is no usable guess. */
export function sayAs(name: string, ipa: string | null | undefined): string | null {
  const sounds = nameSounds(name, ipa);
  return sounds.length ? withSayAs(name, sounds) : null;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `text` with every whole-word occurrence of a known word replaced by its markup, in one pass. */
export function withSayAs(text: string, sounds: readonly NameSound[]): string {
  const byWord = new Map<string, NameSound>();
  for (const s of sounds) if (!byWord.has(s.word)) byWord.set(s.word, s);
  if (!byWord.size || !text) return text;
  const words = [...byWord.keys()].sort((a, b) => b.length - a.length).map(escapeRe);
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.join("|")})(?![\\p{L}\\p{N}])`, "gu");
  return text.replace(re, (w) => sayAsMarkup(byWord.get(w)!));
}
