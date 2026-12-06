/**
 * The names a Cosmo call should hear and say right, read once at call start.
 *
 * Reaches the database, so every voice module loads it with `await import()`: a static import
 * into sessions.ts, tools.ts or a provider joins every page's server-action graph and sends
 * next dev's /onboarding into a full-reload loop. Never throws: a call with misheard names is
 * better than no call.
 */
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { userSettings } from "@/db/schema";
import { loadNetworkVocabulary } from "@/lib/transcription-vocabulary";

export type VoiceSpeech = { userId: string; terms: string[] };

/** The user's own name, as they set it, or null. */
export async function loadUserName(userId: string): Promise<string | null> {
  const db = await getDb();
  const [row] = await db
    .select({ first: userSettings.firstName, last: userSettings.lastName })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  const name = [row?.first, row?.last].map((s) => s?.trim()).filter(Boolean).join(" ");
  return name || null;
}

/** The transcriber's terms: the user's own name first, then their network, most recent first. */
export async function loadVoiceSpeech(userId: string): Promise<VoiceSpeech> {
  const [user, network] = await Promise.all([
    loadUserName(userId).catch(() => null),
    loadNetworkVocabulary(userId),
  ]);
  const seen = new Set<string>();
  const terms = [user, ...(user ? user.split(/\s+/) : []), ...network].filter((t): t is string => {
    if (!t || t.length < 2 || seen.has(t.toLowerCase())) return false;
    seen.add(t.toLowerCase());
    return true;
  });
  return { userId, terms };
}
