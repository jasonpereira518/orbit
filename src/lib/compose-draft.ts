/**
 * An unsent Compose draft, kept in this browser so closing the dialog doesn't lose it. Never
 * on the server (direct-email spec §5: no server-side drafts in v1). Storage is injected so
 * smoke scripts can pass an in-memory one; every access is guarded, because storage can be
 * full, disabled, or throw in a private window. Same shape as `capture-draft.ts`.
 */
import {
  COMPOSE_CHANNELS,
  isBlankText,
  lenderOf,
  openTabs,
  toStored,
  type ComposeChannel,
  type ComposePeople,
  type ComposeText,
  type Held,
  type KeptText,
  type Picked,
  type VoiceUsed,
} from "@/lib/compose-text";

export type ComposeDraft = ComposePeople & {
  channel: ComposeChannel;
  tabs: Partial<Record<ComposeChannel, KeptText>>;
  /** Unsent emails set aside when another email opened over them, oldest first. */
  earlier?: (KeptText & ComposePeople)[];
  /** A new message's record: the saved person whose own record holds the LinkedIn and Text words it was showing. */
  lender?: Picked;
};

const KEY_PREFIX = "orbit:compose-draft:v2";
export const COMPOSE_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function composeDraftKey(userId: string, contactId: string | null): string {
  return `${KEY_PREFIX}:${userId}:${contactId ?? "general"}`;
}

/**
 * The record of a draft from a chat answer, used in place of the contact's id: what is being
 * written to the same person elsewhere is another message. `draft` tells drafts in one answer apart.
 * ponytail: past its week a record goes only when that draft is opened again. Sweep them if
 * storage ever fills up.
 */
export function chatRecord(contactId: string, chat: { messageId: string; draft: string }): string {
  return `chat:${chat.messageId}:${contactId}:${chat.draft}`;
}

/** The record a window's text is kept in. A chat draft has its own only when its answer can open it again. */
export const recordOf = ({ contactId, chat }: { contactId: string | null; chat?: { messageId: string; draft?: string } }) =>
  contactId && chat?.draft !== undefined ? chatRecord(contactId, { messageId: chat.messageId, draft: chat.draft }) : contactId;

/** v1 held one email, flat. Read until it expires, so an unsent one survives the upgrade. */
const v1Key = (key: string) => key.replace(":v2:", ":v1:");

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isPeople = (p: Partial<ComposePeople>) => isStrings(p.to) && isStrings(p.cc) && isStrings(p.bcc);
const isText = (t: Partial<ComposeText> | null | undefined): t is ComposeText =>
  typeof t?.subject === "string" && typeof t.body === "string" && (t.aiBody === null || typeof t.aiBody === "string");
/** Three ids at most: what "See them" may ask for. */
const isVoice = (v: VoiceUsed | undefined) =>
  v?.kind === "style" || (v?.kind === "examples" && isStrings(v.ids) && v.ids.length <= 3 && typeof v.close === "boolean");
/**
 * An `aiSubject`, a `voice` or a `typed` that can't be read costs only itself. Text without its `handed`
 * mark, all of v1's included, was kept before anyone asked whose words it is: handed in, unless
 * Orbit's draft is there to compare it with.
 */
const readable = <T extends KeptText>({ typed, aiSubject, handed, voice, ...text }: T): T =>
  ({
    ...text,
    ...(typeof aiSubject === "string" ? { aiSubject } : {}),
    handed: typeof handed === "boolean" ? handed : text.aiBody === null,
    ...(isVoice(voice) ? { voice } : {}),
    ...(isText(typed) ? { typed: readable(typed) } : {}),
  }) as T;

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
  const { email, contactId } = (d.lender ?? {}) as Partial<Picked>;
  const lender = typeof email === "string" && typeof contactId === "string" ? { email, contactId } : null;
  return { to, cc, bcc, channel, tabs, ...(earlier.length ? { earlier } : {}), ...(lender ? { lender } : {}) };
}

const holdsText = ({ tabs, earlier = [] }: ComposeDraft) =>
  [...Object.values(tabs), ...earlier].some((t) => t && (!isBlankText(t) || t.typed));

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
  if (!holdsText(draft) && !draft.lender) {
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

/** What a window opens over: a contact's own record, or a new message with the words of the person it was to. */
export function readUnsent(
  storage: Pick<Storage, "getItem" | "removeItem">,
  userId: string,
  contactId: string | null
): ComposeDraft | null {
  const draft = readComposeDraft(storage, composeDraftKey(userId, contactId));
  if (contactId || !draft) return draft;
  const words = draft.lender && readComposeDraft(storage, composeDraftKey(userId, draft.lender.contactId))?.tabs;
  const whole = { ...draft, tabs: { email: draft.tabs.email, linkedin: words?.linkedin, sms: words?.sms } };
  // Sent from that person's own window since, so there is nothing to come back to.
  return holdsText(whole) ? whole : null;
}

/**
 * Every change to what a window holds goes through here: `next` is put on the device, and what
 * the window now shows comes back. LinkedIn and Text words live in the record of the person
 * they are for. A new message only borrows them, so a change of person swaps them.
 * ponytail: the device is the only copy, so with storage full or off a swap drops them. Hold
 * them in the window as well if that ever happens to someone.
 */
export function keepHeld(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  userId: string,
  contactId: string | null,
  prev: Held,
  next: Held
): Held {
  const key = composeDraftKey(userId, contactId);
  if (contactId) {
    writeComposeDraft(storage, key, toStored(next.tabs, next.people, next.channel));
    return next;
  }
  const lender = lenderOf(next);
  const theirKey = composeDraftKey(userId, lender?.contactId ?? null);
  let { tabs } = next;
  if (lender?.contactId !== lenderOf(prev)?.contactId) {
    const unsent = lender ? readComposeDraft(storage, theirKey) : null;
    tabs = { ...openTabs({ channel: "email", unsent, draft: false }).tabs, email: tabs.email };
  } else if (lender && (tabs.linkedin !== prev.tabs.linkedin || tabs.sms !== prev.tabs.sms)) {
    const theirs = readComposeDraft(storage, theirKey) ?? { to: [], cc: [], bcc: [], channel: next.channel, tabs: {} };
    const { linkedin, sms } = toStored(tabs, next.people, next.channel).tabs;
    writeComposeDraft(storage, theirKey, { ...theirs, tabs: { email: theirs.tabs.email, linkedin, sms } });
  }
  writeComposeDraft(storage, key, toStored(tabs, next.people, next.channel, lender));
  return { ...next, tabs };
}

export function clearComposeDraft(storage: Pick<Storage, "removeItem">, key: string): void {
  safeRemove(storage, key);
  safeRemove(storage, v1Key(key));
}
