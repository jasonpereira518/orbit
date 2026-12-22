/**
 * An unsent Compose draft, kept in this browser so closing the dialog doesn't lose it. Never
 * on the server (direct-email spec §5: no server-side drafts in v1). Storage is injected so
 * smoke scripts can pass an in-memory one; every access is guarded, because storage can be
 * full, disabled, or throw in a private window. Same shape as `capture-draft.ts`.
 */
import { COMPOSE_CHANNELS, isBlankText, type ComposeChannel, type ComposePeople, type ComposeText, type KeptText } from "@/lib/compose-text";

export type ComposeDraft = ComposePeople & {
  channel: ComposeChannel;
  tabs: Partial<Record<ComposeChannel, KeptText>>;
  /** Unsent emails set aside when another email opened over them, oldest first. */
  earlier?: (KeptText & ComposePeople)[];
};

const KEY_PREFIX = "orbit:compose-draft:v2";
export const COMPOSE_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function composeDraftKey(userId: string, contactId: string | null): string {
  return `${KEY_PREFIX}:${userId}:${contactId ?? "general"}`;
}

/** v1 held one email, flat. Read until it expires, so an unsent one survives the upgrade. */
const v1Key = (key: string) => key.replace(":v2:", ":v1:");

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isPeople = (p: Partial<ComposePeople>) => isStrings(p.to) && isStrings(p.cc) && isStrings(p.bcc);
const isText = (t: Partial<ComposeText> | null | undefined): t is ComposeText =>
  typeof t?.subject === "string" && typeof t.body === "string" && (t.aiBody === null || typeof t.aiBody === "string");
/** A `typed` that can't be read costs only itself. */
const readable = <T extends KeptText>({ typed, ...text }: T) => (isText(typed) ? { ...text, typed } : text) as T;

function safeRemove(storage: Pick<Storage, "removeItem">, key: string) {
  try {
    storage.removeItem(key);
  } catch {
    // Nothing more to do.
  }
}

function readEntry(
  storage: Pick<Storage, "getItem" | "removeItem">,
  key: string,
  now: number
): ComposeDraft | null {
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    safeRemove(storage, key);
    return null;
  }
  let d = (parsed ?? {}) as Partial<ComposeDraft> & { savedAt?: unknown; subject?: unknown; body?: unknown };
  if (key.includes(":v1:")) {
    const email = { subject: d.subject, body: d.body, aiBody: null } as ComposeText;
    d = { ...d, channel: "email", tabs: { email } };
  }
  const valid =
    isPeople(d) &&
    COMPOSE_CHANNELS.includes(d.channel!) &&
    typeof d.tabs === "object" &&
    d.tabs !== null &&
    Object.values(d.tabs).every(isText) &&
    typeof d.savedAt === "number";
  if (!valid || now - (d.savedAt as number) > COMPOSE_DRAFT_TTL_MS) {
    safeRemove(storage, key);
    return null;
  }
  const { to, cc, bcc, channel } = d as ComposeDraft;
  const tabs: ComposeDraft["tabs"] = Object.fromEntries(Object.entries(d.tabs!).map(([c, t]) => [c, readable(t)]));
  const earlier = Array.isArray(d.earlier) ? d.earlier.filter((e) => isText(e) && isPeople(e)).map(readable) : [];
  return { to, cc, bcc, channel, tabs, ...(earlier.length ? { earlier } : {}) };
}

export function readComposeDraft(
  storage: Pick<Storage, "getItem" | "removeItem">,
  key: string,
  now = Date.now()
): ComposeDraft | null {
  return readEntry(storage, key, now) ?? readEntry(storage, v1Key(key), now);
}

export function writeComposeDraft(
  storage: Pick<Storage, "setItem" | "removeItem">,
  key: string,
  draft: ComposeDraft,
  now = Date.now()
): void {
  if ([...Object.values(draft.tabs), ...(draft.earlier ?? [])].every((t) => isBlankText(t) && !t.typed)) {
    clearComposeDraft(storage, key);
    return;
  }
  try {
    storage.setItem(key, JSON.stringify({ ...draft, savedAt: now }));
    // Only once v2 holds it, or a full storage would cost the v1 copy too.
    safeRemove(storage, v1Key(key));
  } catch {
    // Full or disabled storage: the draft simply isn't kept.
  }
}

export function clearComposeDraft(storage: Pick<Storage, "removeItem">, key: string): void {
  safeRemove(storage, key);
  safeRemove(storage, v1Key(key));
}
