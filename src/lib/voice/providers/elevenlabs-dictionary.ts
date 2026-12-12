/**
 * ElevenLabs' pronunciation-dictionary endpoint, kept apart from ./elevenlabs.ts so
 * ../pronunciation.ts can reach it without importing the module that lazily imports it back.
 */
const elevenKey = () => process.env.ELEVENLABS_API_KEY!;

/**
 * One request to ElevenLabs' pronunciation dictionaries, for the per-user dictionary sync in
 * ../pronunciation.ts. Throws with the HTTP status on a refusal.
 */
export async function elevenDictionaryRequest(path: string, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`https://api.elevenlabs.io/v1/pronunciation-dictionaries${path}`, {
    method: init.method ?? "POST",
    headers: { "xi-api-key": elevenKey(), "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok)
    throw Object.assign(new Error(`ElevenLabs pronunciation dictionary ${path.split("/").pop()} failed (HTTP ${res.status})`), { status: res.status });
  return (await res.json().catch(() => ({}))) as { id?: unknown; version_id?: unknown };
}
