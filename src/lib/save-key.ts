/**
 * The keys something new is saved under (`saveKey` on the server), so that a save whose answer was
 * lost can be sent again without making a second one.
 *
 * The server gives back what a key already made, whatever else is sent with it. So other contents
 * must never go out under a key that was used: they would be lost, and said to be saved.
 */
export function createSaveKey() {
  const keys = new Map<string, string>();
  return {
    /**
     * The key for exactly these contents: plain data, and only what the person wrote or chose. A
     * time taken at the press would make every press something new.
     */
    for(content: unknown): string {
      const written = JSON.stringify(content, sortFields);
      const key = keys.get(written) ?? crypto.randomUUID();
      keys.set(written, key);
      return key;
    },
    /** It is saved, so the same contents are something new from here on. */
    done(): void {
      keys.clear();
    },
  };
}

/** Two objects that hold the same are the same, whichever field went in first. */
function sortFields(_name: string, value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
}
