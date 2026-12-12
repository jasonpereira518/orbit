/**
 * The names a Cosmo call should hear and say right, read once at call start.
 *
 * Reaches the database, so every voice module loads it with `await import()`: a static import
 * into sessions.ts, tools.ts or a provider joins every page's server-action graph and sends
 * next dev's /onboarding into a full-reload loop. Never throws: a call with misheard names is
 * better than no call.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { contacts, userSettings } from "@/db/schema";
import { loadNetworkVocabulary } from "@/lib/transcription-vocabulary";
import { reportError } from "@/lib/report-error";
import { nameSounds, sayAs, type NameSound } from "./say-as";
import { elevenDictionaryRequest } from "./providers/elevenlabs-dictionary";
import { voiceConfigured } from "./settings";

/**
 * What a call starts with: the transcriber's terms, and the words Orbit knows how to say (the
 * user's own name and their 200 most recently seen contacts with a current guess).
 */
export type VoiceSpeech = { userId: string; terms: string[]; sounds: NameSound[] };

/** Contacts whose guess the dictionary and Orbit's own lines carry, most recently seen first. */
const SOUND_CONTACTS = 200;

/** The user's own name as they set it, and Orbit's guess at saying it if it is current. */
export async function loadUserName(userId: string): Promise<{ name: string; ipa: string | null } | null> {
  const db = await getDb();
  const [row] = await db
    .select({ first: userSettings.firstName, last: userSettings.lastName, career: userSettings.careerProfile })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  const name = [row?.first, row?.last].map((s) => s?.trim()).filter(Boolean).join(" ");
  if (!name) return null;
  const guess = row?.career?.namePronunciation;
  return { name, ipa: guess?.name === name ? guess.ipa : null };
}

/** The transcriber's terms (the user's own name first, then their network) and the known sounds. */
export async function loadVoiceSpeech(userId: string): Promise<VoiceSpeech> {
  const [user, network, guessed] = await Promise.all([
    loadUserName(userId).catch(() => null),
    loadNetworkVocabulary(userId),
    currentGuesses(userId).catch(() => []),
  ]);
  const seen = new Set<string>();
  const terms = [user?.name, ...(user ? user.name.split(/\s+/) : []), ...network].filter((t): t is string => {
    if (!t || t.length < 2 || seen.has(t.toLowerCase())) return false;
    seen.add(t.toLowerCase());
    return true;
  });
  const sounds = [...(user ? nameSounds(user.name, user.ipa) : []), ...guessed.flatMap((g) => nameSounds(g.name, g.ipa))];
  return { userId, terms, sounds };
}

async function currentGuesses(userId: string) {
  const db = await getDb();
  return db
    .select({ name: contacts.fullName, ipa: sql<string>`${contacts.namePronunciation}->>'ipa'` })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), sql`${contacts.namePronunciation}->>'ipa' IS NOT NULL`,
      sql`${contacts.namePronunciation}->>'name' = ${contacts.fullName}`))
    .orderBy(sql`${contacts.lastInteractionAt} DESC NULLS LAST`)
    .limit(SOUND_CONTACTS);
}

/** Ids anywhere in a tool result that may be a contact's: `id` and `contactId` fields. */
function idsIn(value: unknown, out: Set<string>, depth = 0) {
  if (depth > 6 || out.size >= 200 || !value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const v of value) idsIn(v, out, depth + 1);
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    if ((k === "id" || k === "contactId") && typeof v === "string" && UUID.test(v)) out.add(v);
    else idsIn(v, out, depth + 1);
  }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A tool result where every person Orbit knows how to say carries `sayAs` (Deepgram's markup)
 * beside their name, which keeps its plain value so tool arguments still use real names. Only
 * this user's contacts, and only a guess made for the name the contact has now. Never throws.
 */
export async function withSayAsFields<T>(userId: string, result: T): Promise<T> {
  try {
    const ids = new Set<string>();
    idsIn(result, ids);
    if (!ids.size) return result;
    const db = await getDb();
    const rows = await db
      .select({ id: contacts.id, name: contacts.fullName, guess: contacts.namePronunciation })
      .from(contacts)
      .where(and(eq(contacts.userId, userId), inArray(contacts.id, [...ids])));
    const said = new Map<string, string>();
    for (const r of rows) {
      const markup = r.guess?.name === r.name ? sayAs(r.name, r.guess.ipa) : null;
      if (markup) said.set(r.id, markup);
    }
    if (!said.size) return result;
    const mark = (value: unknown, depth: number): unknown => {
      if (depth > 6 || !value || typeof value !== "object") return value;
      if (Array.isArray(value)) return value.map((v) => mark(v, depth + 1));
      const obj = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mark(v, depth + 1)]));
      const id = [obj.id, obj.contactId].find((v): v is string => typeof v === "string" && said.has(v));
      return id ? { ...obj, sayAs: said.get(id) } : obj;
    };
    return mark(result, 0) as T;
  } catch {
    return result;
  }
}

/** What ElevenLabs takes per conversation (`overrides.tts.pronunciationDictionaryLocators`). */
export type ElevenDictionaryLocator = { pronunciation_dictionary_id: string; version_id: string };

const saveDictionary = async (userId: string, value: { id: string; versionId: string; hash: string } | null) => {
  const db = await getDb();
  await db.execute(sql`
    UPDATE user_settings SET career_profile = ${value
      ? sql`COALESCE(career_profile, '{}'::jsonb) || jsonb_build_object('voiceDictionary', ${JSON.stringify(value)}::jsonb)`
      : sql`NULLIF(career_profile - 'voiceDictionary', '{}'::jsonb)`}
     WHERE user_id = ${userId}`);
};

/**
 * This user's ElevenLabs pronunciation dictionary, holding exactly `sounds` (one phoneme rule per
 * word), for this conversation's override. ElevenLabs' agent is shared by every user, so the
 * dictionary is never attached to the agent, only to the user's own conversations. Unchanged
 * rules reuse the stored version; new ones replace the rules (`set-rules`) or create it once.
 * Never throws: any failure is logged and the call starts without it.
 */
export async function syncElevenDictionary(userId: string, sounds: readonly NameSound[]): Promise<ElevenDictionaryLocator | null> {
  try {
    const byWord = new Map<string, string>();
    for (const s of sounds) if (!/\s/.test(s.word) && !byWord.has(s.word)) byWord.set(s.word, s.ipa);
    if (!byWord.size) return null;
    const rules = [...byWord].map(([word, ipa]) => ({ string_to_replace: word, type: "phoneme", phoneme: ipa, alphabet: "ipa" }));
    const hash = createHash("sha256").update(JSON.stringify(rules)).digest("hex").slice(0, 32);
    const db = await getDb();
    const [row] = await db
      .select({ career: userSettings.careerProfile })
      .from(userSettings)
      .where(eq(userSettings.userId, userId))
      .limit(1);
    const stored = row?.career?.voiceDictionary;
    if (stored?.hash === hash) return { pronunciation_dictionary_id: stored.id, version_id: stored.versionId };
    let made: { id?: unknown; version_id?: unknown } | null = null;
    if (stored?.id) {
      made = await elevenDictionaryRequest(`/${encodeURIComponent(stored.id)}/set-rules`, { body: { rules } }).catch((err: { status?: number }) => {
        // Gone at ElevenLabs (deleted by hand): make a new one below.
        if (err.status === 404) return null;
        throw err;
      });
      if (made && typeof made.id !== "string") made = { ...made, id: stored.id };
    }
    // Named by a hash of the account, never by a name or an email.
    made ??= await elevenDictionaryRequest("/add-from-rules", {
      body: { name: `orbit-${createHash("sha256").update(userId).digest("hex").slice(0, 16)}`, rules },
    });
    if (typeof made.id !== "string" || typeof made.version_id !== "string") throw new Error("ElevenLabs pronunciation dictionary reply had no id or version");
    await saveDictionary(userId, { id: made.id, versionId: made.version_id, hash });
    return { pronunciation_dictionary_id: made.id, version_id: made.version_id };
  } catch (err) {
    reportError(err, { where: "voice.pronunciation-dictionary", userId, level: "warning" });
    return null;
  }
}

/**
 * Empty and archive the user's ElevenLabs dictionary (it holds contacts' names), and forget it.
 * Best effort: a purge must finish even when ElevenLabs is down.
 */
export async function deleteElevenDictionary(userId: string): Promise<void> {
  const db = await getDb();
  const [row] = await db
    .select({ career: userSettings.careerProfile })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  const id = row?.career?.voiceDictionary?.id;
  if (!id) return;
  if (voiceConfigured("elevenlabs")) {
    try {
      // ElevenLabs has no delete: the rules go, then the dictionary is archived.
      await elevenDictionaryRequest(`/${encodeURIComponent(id)}/set-rules`, { body: { rules: [] } }).catch(() => null);
      await elevenDictionaryRequest(`/${encodeURIComponent(id)}`, { method: "PATCH", body: { archived: true } });
    } catch (err) {
      reportError(err, { where: "voice.pronunciation-dictionary.delete", userId, level: "warning" });
    }
  }
  await saveDictionary(userId, null);
}
