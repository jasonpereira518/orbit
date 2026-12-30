/**
 * The onboarding "About you" step's unsaved answers, kept in localStorage as they are tapped,
 * so a reload or a return to /onboarding resumes on the screen the person left with their
 * choices still selected (audit ONBOARD-2).
 *
 * Local on purpose, like `capture-draft.ts`: nothing is the person's profile until they press
 * Save on the last screen ("Orbit only fills what's empty" is decided there, once). Scoped by
 * account, thrown away on save, on skip, or after `ABOUT_DRAFT_TTL_MS`.
 *
 * Pure apart from the `Storage` it is handed, so `scripts/smoke-about-you-draft.ts` can drive
 * it with an in-memory one. Everything read back is re-checked: storage is the user's machine.
 */
import { AIM_KINDS, FIELDS, TIMELINES, type AimKind, type Field, type Timeline } from "@/lib/about-you";
import type { OrgKind } from "@/lib/org-suggest";

export const ABOUT_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const KEY_PREFIX = "orbit:about-draft:v1";
const SCREENS = ["link", "taps", "confirm"] as const;
const ROWS = ["headline", "majors", "schools", "goal", "intro"] as const;
const ORG_KINDS: readonly OrgKind[] = ["company", "school", "org"];
const MAX_ORGS = 5;
const MAX_TEXT = 400;

export type AboutScreen = (typeof SCREENS)[number];
export type AboutRow = (typeof ROWS)[number];
export type DraftOrg = { name: string; domain: string | null; kind: OrgKind | null };

export type AboutDraft = {
  screen: AboutScreen;
  url: string;
  /** A LinkedIn URL was sent for lookup, so a resumed step looks it up again. */
  lookedUp: boolean;
  aim: AimKind | null;
  field: Field | null;
  timeline: Timeline | null;
  orgs: DraftOrg[];
  edits: Partial<Record<AboutRow, string>>;
  /** Epoch ms of the last write. */
  savedAt: number;
};

export function aboutDraftKey(userId: string) {
  return `${KEY_PREFIX}:${userId}`;
}

const pick = <T extends string>(options: readonly T[], value: unknown): T | null =>
  options.includes(value as T) ? (value as T) : null;
const text = (value: unknown) => (typeof value === "string" ? value.slice(0, MAX_TEXT) : "");

function cleanOrgs(raw: unknown): DraftOrg[] {
  if (!Array.isArray(raw)) return [];
  const out: DraftOrg[] = [];
  for (const o of raw) {
    if (!o || typeof o !== "object") continue;
    const { name, domain, kind } = o as Record<string, unknown>;
    if (typeof name !== "string" || !name.trim() || name.length > 200) continue;
    out.push({
      name: name.trim(),
      domain: typeof domain === "string" && domain.length <= 200 ? domain : null,
      kind: pick(ORG_KINDS, kind),
    });
  }
  return out.slice(0, MAX_ORGS);
}

function cleanEdits(raw: unknown): Partial<Record<AboutRow, string>> {
  const out: Partial<Record<AboutRow, string>> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const row of ROWS) {
    const v = (raw as Record<string, unknown>)[row];
    if (typeof v === "string") out[row] = v.slice(0, MAX_TEXT);
  }
  return out;
}

function isEmpty(d: Omit<AboutDraft, "savedAt">) {
  return (
    d.screen === "link" && !d.url.trim() && !d.aim && !d.field && !d.timeline && !d.orgs.length &&
    Object.keys(d.edits).length === 0
  );
}

/** The draft under `key`, or null when there is none worth restoring. Never throws. */
export function readAboutDraft(
  storage: Pick<Storage, "getItem" | "removeItem">,
  key: string,
  now = Date.now(),
): AboutDraft | null {
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  let d: Record<string, unknown> | null;
  try {
    d = JSON.parse(raw) as Record<string, unknown> | null;
  } catch {
    d = null;
  }
  if (!d || typeof d !== "object" || typeof d.savedAt !== "number" || now - d.savedAt > ABOUT_DRAFT_TTL_MS) {
    clearAboutDraft(storage, key);
    return null;
  }
  const aim = pick(AIM_KINDS, d.aim);
  return {
    screen: pick(SCREENS, d.screen) ?? "link",
    url: text(d.url),
    lookedUp: d.lookedUp === true,
    aim,
    // A field is only kept with an aim, as the step itself enforces.
    field: aim ? pick(FIELDS, d.field) : null,
    timeline: pick(TIMELINES, d.timeline),
    orgs: cleanOrgs(d.orgs),
    edits: cleanEdits(d.edits),
    savedAt: d.savedAt,
  };
}

/** Write the draft, or remove it when there is nothing in it yet. Never throws. */
export function writeAboutDraft(
  storage: Pick<Storage, "setItem" | "removeItem">,
  key: string,
  draft: Omit<AboutDraft, "savedAt">,
  now = Date.now(),
) {
  if (isEmpty(draft)) {
    clearAboutDraft(storage, key);
    return;
  }
  try {
    storage.setItem(key, JSON.stringify({ ...draft, savedAt: now } satisfies AboutDraft));
  } catch {
    // Full or disabled storage: the step still works, it just cannot promise to remember.
  }
}

export function clearAboutDraft(storage: Pick<Storage, "removeItem">, key: string) {
  try {
    storage.removeItem(key);
  } catch {
    // Nothing to do; see `writeAboutDraft`.
  }
}
