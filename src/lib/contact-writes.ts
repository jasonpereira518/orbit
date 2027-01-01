/**
 * Contact write paths, parameterized by `userId`.
 *
 * These hold the actual insert/update logic for contacts and interactions.
 * `src/actions/contacts.ts` wraps each one with `requireUserId()` for the app's
 * own components; route handlers (which have no Clerk cookie context of the
 * kind server actions assume) call these directly with an explicitly resolved
 * userId.
 *
 * This mirrors `src/lib/reminders.ts`, `src/lib/follow-up-drafts.ts`, and
 * `src/lib/search.ts`, which already take `userId` as their first argument.
 */

import { and, count, eq, inArray, sql, lte, type AnyColumn, type SQL } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { getDb, rowsOf } from "@/db";
import { contactCountChanged } from "@/lib/contact-count-memo";
import { notTourExample } from "@/lib/onboarding-examples/sql";
import {
  buildMemoryChunks,
  deleteMemoryChunks,
  memorySourceHash,
  syncMemoryChunks,
} from "@/lib/memory-chunks";
import { interactionTypeLabel } from "@/lib/interaction-types";
import { FACT_LIST_CAP, mergeFactList } from "@/lib/fact-lists";
import type { NameGuess } from "@/lib/contact-name-guess";
import { isPersonName } from "@/lib/names/classify";
import { formatPersonName } from "@/lib/names/parse";
import {
  contactChanges,
  contactIdentities,
  contactTags,
  contacts,
  interactions,
  tags,
  type Interaction,
} from "@/db/schema";
import {
  FIELD_KEYS,
  decideFieldWrites,
  stampsFor,
  userStamps,
  type FieldChange,
  type FieldKey,
  type FieldSource,
  type FieldSources,
} from "@/lib/contact-fields";
import { PaywallError, getEntitlements, type Entitlements } from "@/lib/entitlements";
import { PLAN_LABELS, availableOn, salePlansWith } from "@/lib/plans/plan-config";
import { getEffectivePlanConfig } from "@/lib/plans/plan-rules";
import { recordGateHit, recordGateHitThrottled } from "@/lib/gate-events";
import { requirePlanForSurface, surfaceTierLock } from "@/lib/surface-visibility";
import {
  companyFieldsForWrite,
  companyFieldsForWriteCached,
  type CompanyResolver,
} from "@/lib/companies";
import { isMetContext } from "@/lib/met-context";
import { countsAsTouch, hasHappened } from "@/lib/interaction-provenance";
import { generateAndStoreContactBrief } from "@/lib/contact-brief";
import { markCohortDirty, rescoreContact } from "@/lib/closeness-materialize";
import { claimIdentities, claimIdentitiesBulk, syncIdentitiesForContact, withoutOthersPhone } from "@/lib/contact-identity";
import { identityKeysFor } from "@/lib/duplicates";
import { normalizeBlueskyHandle, normalizeMastodonAcct } from "@/lib/social-handles";
import {
  rebuildContactEmbedding,
  rebuildContactEmbeddingsBatch,
} from "@/lib/search";
import { reportAndContinue } from "@/lib/report-error";
import { giveBackOffers, takeBackOffers } from "@/lib/stale-offers";
import {
  cleanContactFreeText,
  normalizeContactInput,
  parseContactInput,
  parseContactPatch,
} from "@/lib/contact-input";
import { TEXT_LIMITS, cleanOptionalText, cleanTextList } from "@/lib/input/text";

/**
 * Knobs for trusted server paths (imports, outreach, extraction). @internal — never a parameter
 * of an exported Server Action: an action id is callable by anyone, and these skip checks.
 */
export type ContactWriteOptions = {
  /** Skip path revalidation during bulk imports. */
  skipRevalidate?: boolean;
  /** Skip the synchronous embedding API call; caller will rebuild embeddings in a batch. */
  skipEmbedding?: boolean;
  /** Skip the fire-and-forget contact-brief refresh; caller will defer it (e.g. via `after()`). */
  skipSummary?: boolean;
  /**
   * Skip per-contact closeness scoring. For bulk paths only: they recalibrate the whole
   * network once at the end, which supersedes scoring each row against a distribution that
   * is about to be redrawn anyway.
   */
  skipCloseness?: boolean;
  /**
   * Union `keyFacts` / `sharedInterests` / `opportunities` with what the contact already has
   * instead of replacing them.
   *
   * For EXTRACTION paths only — a pasted note, a capture, the extension. Those have seen one
   * conversation and cannot know that an older fact stopped being true, and they routinely
   * return `[]` because the note was about something else; writing that through deleted
   * everything the contact had accumulated. See `@/lib/fact-lists`.
   *
   * A person editing the contact must NOT set this: they are stating the whole list, and
   * with this on they could never delete a single entry.
   */
  mergeFactLists?: boolean;
  /**
   * Pre-computed remaining contact allowance, or `null` for unlimited.
   *
   * Bulk import loops know this already — they counted once at job start and track it in
   * memory. Without it every chunk pays a fresh `count(*)` over the whole contacts table
   * to re-derive a number that has not changed since the previous chunk.
   */
  headroom?: number | null;
  /**
   * When this contact's identifiers turn out to belong to a contact that already exists (a
   * concurrent create of the same person won the claim), fold this row into that one and
   * return the survivor. On by default; `resolveOrCreateContact` turns it off because it
   * settles the claim itself and reports the merge in its own outcome.
   */
  settleClaims?: boolean;
  /**
   * The account's entitlements, for a caller that already resolved them (from the settings
   * row it holds, via `entitlementsFromSettings`). In a Server Action or route handler
   * `getEntitlements` is not deduplicated by `cache()`, so omitting this costs a read of the
   * settings row the caller may already have. Omitted, they are read as before.
   */
  entitlements?: Entitlements;
  /**
   * "user": the person typed this name (the contact form, the "?" review). It is written as
   * given and stamped `name_guess.source = "user"`, which every automated writer, the name
   * sweep and `shouldReplaceName` treat as final. Set only from those two places.
   */
  nameBy?: "user";
  /**
   * Who is writing the sourced fields (`@/lib/contact-fields`). "user": written as given, and
   * each field that changed is stamped as the person's. Any other source: only the values
   * `decideFieldWrites` lets it write land; replacements and suggestions are logged to
   * `contact_changes`. Absent: no gate and no stamp, for writers that touch no sourced field
   * (names, photos, tags, ratings).
   */
  by?: FieldSource;
  /** When the incoming facts were true (a job's start month). Defaults to now. */
  at?: Date;
};

/** The sourced columns, read before a gated write. */
const FIELD_SELECT = {
  id: contacts.id,
  fieldSources: contacts.fieldSources,
  company: contacts.company,
  title: contacts.title,
  location: contacts.location,
  school: contacts.school,
  email: contacts.email,
  phone: contacts.phone,
  linkedinUrl: contacts.linkedinUrl,
  xHandle: contacts.xHandle,
  website: contacts.website,
  industry: contacts.industry,
};

async function readSourcedFields(userId: string, ids: string[]) {
  if (ids.length === 0) return new Map<string, { fieldSources: FieldSources | null } & Partial<Record<FieldKey, string | null>>>();
  const db = await getDb();
  const rows = await db
    .select(FIELD_SELECT)
    .from(contacts)
    .where(and(eq(contacts.userId, userId), inArray(contacts.id, [...new Set(ids)])));
  return new Map(rows.map((r) => [r.id, r]));
}

function sourcedPart(input: Partial<ContactInput>): Partial<Record<FieldKey, string | null | undefined>> {
  const out: Partial<Record<FieldKey, string | null | undefined>> = {};
  for (const k of FIELD_KEYS) if (k in input) out[k] = input[k];
  return out;
}

/** `input` with its sourced fields replaced by the ones the gate let through. */
function withGatedFields<T extends Partial<ContactInput>>(input: T, write: Partial<Record<FieldKey, string>>): T {
  const out = { ...input };
  for (const k of FIELD_KEYS) delete out[k];
  return { ...out, ...write };
}

/**
 * Log replacements and suggestions. One open suggestion per contact and field: a newer one
 * replaces the older offer.
 */
async function recordFieldChanges(
  userId: string,
  rows: Array<{ contactId: string; source: FieldSource; change: FieldChange }>
) {
  if (rows.length === 0) return;
  const db = await getDb();
  await db
    .insert(contactChanges)
    .values(
      rows.map(({ contactId, source, change }) => ({
        userId,
        contactId,
        kind: "field",
        field: change.field,
        before: change.before,
        after: change.after,
        source,
        status: change.status,
      }))
    )
    .onConflictDoUpdate({
      target: [contactChanges.contactId, contactChanges.field],
      targetWhere: sql`status = 'suggested'`,
      set: { after: sql`excluded.after`, source: sql`excluded.source`, createdAt: sql`now()` },
    });
}

/**
 * Offer a value for an empty field without writing it ("Updates to check"). For a finding
 * that is probably right but not proven: the profile finder's uncorroborated match.
 */
export async function suggestFieldChange(userId: string, contactId: string, field: FieldKey, after: string, source: FieldSource) {
  await recordFieldChanges(userId, [{ contactId, source, change: { field, before: null, after, status: "suggested" } }]);
}

const stampsSql = (stamps: FieldSources) =>
  sql`COALESCE(${contacts.fieldSources}, '{}'::jsonb) || ${JSON.stringify(stamps)}::jsonb`;

export type ContactInput = {
  fullName: string;
  firstName?: string;
  lastName?: string;
  preferredName?: string;
  /**
   * Only from the name sweep and the "?" review (`@/lib/contact-name-guess`). A `fullName`
   * change written without it settles any guess already there: a person or a better source
   * has named them.
   */
  nameGuess?: NameGuess | null;
  company?: string;
  title?: string;
  location?: string;
  school?: string;
  email?: string;
  phone?: string;
  linkedinUrl?: string;
  xHandle?: string;
  website?: string;
  /** Public Bluesky handle / Mastodon account, for Radar's post signals. Normalized here. */
  blueskyHandle?: string | null;
  mastodonAcct?: string | null;
  profileImageUrl?: string | null;
  /**
   * Where `profileImageUrl` came from (`ProfileImageSource`). Only written together with a
   * photo: a photo written without one is recorded as unknown.
   */
  profileImageSource?: string | null;
  relationshipScore?: number;
  /**
   * Set this ONLY from a flow where the user themselves supplied the rating
   * (the contact-form slider, the AI-capture review step) — never from an
   * importer default. Unlike `relationshipScore`, `contactInsertValues` does
   * NOT fall back to a default here: an omitted value stays `null` on create,
   * which is what keeps imported contacts unrated. See `strengthComponent` in
   * `@/lib/closeness` for why the distinction matters.
   */
  statedCloseness?: number | null;
  priorityLevel?: number;
  source?: string;
  industry?: string;
  metContext?: string;
  dateMet?: string | null;
  /**
   * Overrides the computed first-interaction timestamp (normally derived from
   * `dateMet`). Used by importers that know the real relationship age — e.g.
   * a LinkedIn "Connected On" date — so that age-based scoring isn't blind to
   * imported history.
   *
   * On create this is a direct override (see `contactInsertValues`). On merge
   * (`bulkMergeContactsForUser`) it WIDENS rather than overwrites: the merge SQL takes
   * `LEAST(existing, incoming)`, so a re-import can only push this earlier, never later —
   * an import re-discovering an older message than it saw last time should not make the
   * relationship look younger than the last import already established.
   */
  firstInteractionAt?: string | Date | null;
  /**
   * The newest touch an importer knows of. On create it is `last_interaction_at` as given
   * (without it, `dateMet` stands in). `bulkMergeContactsForUser` takes `GREATEST(existing,
   * incoming)`, so a re-import can only push this later, never earlier: a CSV re-exported
   * six months later, with six months of new conversation, should advance recency scoring
   * to the newest message it found, not leave it frozen at the first import.
   */
  lastInteractionAt?: string | Date | null;
  howMet?: string;
  notes?: string;
  aiSummary?: string;
  keyFacts?: string[];
  sharedInterests?: string[];
  /**
   * LEGACY. `contacts.opportunities` is now a mirror derived from `contact_opportunities`
   * by `syncContactOpportunityMirror`, which is its only writer. This field has no caller
   * left; it is kept so the removal is its own change rather than noise in this one, and
   * so an out-of-tree caller fails loudly at review rather than silently overwriting.
   */
  opportunities?: string[];
  /** A rhythm the notes stated ("check in monthly"), resolved to days. */
  cadenceDays?: number | null;
  cadencePhrase?: string | null;
  cadenceSource?: "note" | "user" | null;
  cadenceSetAt?: Date | null;
  nextFollowUpAt?: string | null;
  tagNames?: string[];
};

export type LogInteractionInput = {
  contactId: string;
  rawNotes?: string;
  aiSummary?: string;
  topics?: string[];
  actionItems?: string[];
  interactionType?: string;
  source?: string;
  interactionDate?: string | Date;
  /** When true, parse a date from rawNotes if interactionDate is omitted. */
  parseDateFromNotes?: boolean;
  externalId?: string;
  noteBatchId?: string;
  /**
   * Who sent it, for `linkedin_message` rows. Orbit only ever logs a message the user just
   * sent, so this is `"out"` in practice — but it has to be set explicitly, because a NULL
   * here reads as "imported before direction existed" and drags the contact onto the legacy
   * volume fallback in `src/lib/constellation-eligibility.ts`.
   */
  direction?: "in" | "out" | null;
  /** `rawNotes` is a message in the person's own words (`@/lib/own-words-store`). Only the server decides it. */
  ownWords?: boolean;
  /** The same words are logged on other people too, so they do not say whose offer they take back. */
  forSeveralPeople?: boolean;
  /**
   * One press of Save, sent again when its answer was lost. A key this account already used gets
   * the note it made, as it is now, whatever else came with it: a repeat never writes over one.
   */
  saveKey?: string;
};

/** Thrown when a write targets a contact the user does not own (or that no longer exists). */
export class ContactNotFoundError extends Error {
  constructor(message = "Contact not found") {
    super(message);
    this.name = "ContactNotFoundError";
  }
}

function normalizeMetContext(value?: string | null) {
  if (!value?.trim()) return null;
  return isMetContext(value) ? value : null;
}

/** Coerce date inputs into a Postgres-safe timestamptz, or null. */
export function safeTimestamp(value?: string | Date | null): Date | null {
  if (value == null || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const year = date.getUTCFullYear();
  // Reject JS misparses (e.g. Excel serial "46198" → year 46198) that
  // Postgres refuses with "time zone displacement out of range".
  if (year < 1970 || year > 2100) return null;
  return date;
}

/** Trimmed, blank-free, and de-duplicated case-insensitively (the first spelling wins). */
function cleanTagNames(tagNames: readonly string[] = []): string[] {
  const seen = new Map<string, string>();
  for (const raw of tagNames) {
    const name = raw.trim();
    if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  }
  return [...seen.values()];
}

/**
 * The account's tags for these names, creating the missing ones — matched CASE-
 * INSENSITIVELY. An exact match made "Fintech", "fintech" and "FinTech" three tags, because
 * every capture writes whatever casing the model happened to produce. Keyed by lowercase.
 */
async function tagsFor(userId: string, names: readonly string[]) {
  const db = await getDb();
  const byLower = new Map<string, typeof tags.$inferSelect>();
  if (names.length === 0) return byLower;
  const existing = await db.query.tags.findMany({
    where: and(eq(tags.userId, userId), inArray(sql`lower(${tags.name})`, names.map((n) => n.toLowerCase()))),
  });
  for (const tag of existing) if (!byLower.has(tag.name.toLowerCase())) byLower.set(tag.name.toLowerCase(), tag);

  const missing = names.filter((name) => !byLower.has(name.toLowerCase()));
  if (missing.length > 0) {
    const created = await db
      .insert(tags)
      .values(missing.map((name) => ({ userId, name })))
      .returning();
    for (const tag of created) byLower.set(tag.name.toLowerCase(), tag);
  }
  return byLower;
}

async function syncTags(
  userId: string,
  contactId: string,
  tagNames: string[] = []
) {
  const db = await getDb();
  await db.delete(contactTags).where(eq(contactTags.contactId, contactId));
  await attachTags(userId, contactId, tagNames);
}

/**
 * The insert half of `syncTags`, for a contact that provably has no tags: one this call
 * just inserted. Its id is a fresh database-generated uuid, `contact_tags.contact_id` is a
 * cascading foreign key (so no orphan row can carry a recycled id), and nothing else knows
 * the id yet — so `syncTags`' DELETE could only ever match zero rows there.
 */
async function attachTags(
  userId: string,
  contactId: string,
  tagNames: string[] = []
) {
  const names = cleanTagNames(tagNames);
  if (names.length === 0) return;

  const db = await getDb();
  const byLower = await tagsFor(userId, names);
  await db.insert(contactTags).values(
    names.map((name) => ({
      contactId,
      tagId: byLower.get(name.toLowerCase())!.id,
    }))
  );
}

/**
 * Add tags to a contact without touching the ones it has — one statement per batch, no read
 * of the current list (audit M-13). `withExistingTagNames` + a replacing write lost a tag
 * whenever two saves onto the same contact interleaved; this cannot lose one. A link that
 * already exists is skipped by the NOT EXISTS, scoped to the caller's own contact.
 */
export async function addTagsForUser(userId: string, contactId: string, adding: readonly string[]): Promise<void> {
  const names = cleanTagNames([...adding]);
  if (names.length === 0) return;
  const db = await getDb();
  const byLower = await tagsFor(userId, names);
  for (const name of names) {
    const tagId = byLower.get(name.toLowerCase())?.id;
    if (!tagId) continue;
    await db.execute(sql`
      INSERT INTO contact_tags (contact_id, tag_id)
      SELECT ${contactId}::uuid, ${tagId}::uuid
       WHERE EXISTS (SELECT 1 FROM contacts WHERE id = ${contactId}::uuid AND user_id = ${userId})
         AND NOT EXISTS (SELECT 1 FROM contact_tags WHERE contact_id = ${contactId}::uuid AND tag_id = ${tagId}::uuid)
    `);
  }
}

/**
 * A contact's current tag names plus `adding` — for writes that ADD tags rather than set
 * the full list. Saving a capture onto an existing contact used to pass only the note's tags
 * into a write that replaces the list, so the contact's other tags were deleted, and a note
 * with no tags wiped them all.
 */
export async function withExistingTagNames(
  userId: string,
  contactId: string,
  adding: readonly string[]
): Promise<string[]> {
  const db = await getDb();
  const current = await db
    .select({ name: tags.name })
    .from(contactTags)
    .innerJoin(tags, eq(tags.id, contactTags.tagId))
    .where(and(eq(contactTags.contactId, contactId), eq(tags.userId, userId)));
  return cleanTagNames([...current.map((t) => t.name), ...adding]);
}

/** Bulk variant of `syncTags` for freshly-created contacts (no existing tags to delete). */
async function syncTagsBulk(
  userId: string,
  items: { contactId: string; tagNames?: string[] }[]
) {
  const perContactNames = items.map((item) => cleanTagNames(item.tagNames));
  const allNames = cleanTagNames(perContactNames.flat());
  if (allNames.length === 0) return;

  const db = await getDb();
  const byLower = await tagsFor(userId, allNames);
  const rows = items.flatMap((item, i) =>
    perContactNames[i].map((name) => ({
      contactId: item.contactId,
      tagId: byLower.get(name.toLowerCase())!.id,
    }))
  );
  if (rows.length > 0) {
    await db.insert(contactTags).values(rows);
  }
}

/** Shared column mapping for both the single and bulk create paths. */
function contactInsertValues(
  userId: string,
  input: ContactInput,
  companyFields: { company: string | null; companyId: string | null },
  now: Date,
  nameBy?: "user",
  by?: FieldSource,
  at?: Date
) {
  const metAt = safeTimestamp(input.dateMet);
  // A person's name as sources hand it over ("DOE, JANE (Acme)") is stored formatted; a
  // handle, address or anything else is stored as given, for the name sweep to read later.
  // A name the user typed is theirs, as typed.
  const formatted = nameBy === "user" ? null : formatPersonName(input.fullName);
  const name = formatted && isPersonName(formatted.fullName, { email: input.email }) ? formatted : null;
  const firstInteractionAt =
    input.firstInteractionAt !== undefined
      ? safeTimestamp(input.firstInteractionAt)
      : metAt;
  return {
    userId,
    fullName: name?.fullName ?? input.fullName,
    firstName: input.firstName ?? name?.firstName ?? undefined,
    lastName: input.lastName ?? name?.lastName ?? undefined,
    preferredName: input.preferredName,
    ...(nameBy === "user"
      ? { nameGuess: { from: input.fullName, source: "user" as const, weak: false, at: now.toISOString() } }
      : input.nameGuess !== undefined
        ? { nameGuess: input.nameGuess }
        : {}),
    ...(by
      ? { fieldSources: stampsFor({ ...sourcedPart(input), company: companyFields.company }, by, at ?? now) }
      : {}),
    company: companyFields.company,
    companyId: companyFields.companyId,
    title: input.title,
    location: input.location,
    school: input.school,
    email: input.email,
    phone: input.phone,
    linkedinUrl: input.linkedinUrl,
    xHandle: input.xHandle,
    website: input.website,
    blueskyHandle: normalizeBlueskyHandle(input.blueskyHandle),
    mastodonAcct: normalizeMastodonAcct(input.mastodonAcct),
    profileImageUrl: input.profileImageUrl ?? null,
    profileImageSource: input.profileImageUrl ? (input.profileImageSource ?? null) : null,
    relationshipScore: input.relationshipScore ?? 2,
    // Deliberately NOT `input.statedCloseness ?? input.relationshipScore` —
    // that would resurrect the exact leak this field exists to prevent, since
    // several importers pass relationshipScore explicitly. Only a caller that
    // set statedCloseness itself (a real user rating) reaches this column;
    // everyone else gets null, same as before this field existed.
    statedCloseness: input.statedCloseness ?? null,
    priorityLevel: input.priorityLevel ?? 0,
    source: input.source ?? "manual",
    industry: input.industry,
    metContext: normalizeMetContext(input.metContext),
    dateMet: metAt,
    howMet: input.howMet,
    notes: input.notes,
    aiSummary: input.aiSummary,
    keyFacts: input.keyFacts ?? [],
    sharedInterests: input.sharedInterests ?? [],
    opportunities: input.opportunities ?? [],
    cadenceDays: input.cadenceDays ?? null,
    cadencePhrase: input.cadencePhrase ?? null,
    cadenceSource: input.cadenceSource ?? null,
    cadenceSetAt: input.cadenceSetAt ?? null,
    firstInteractionAt: firstInteractionAt ?? now,
    lastInteractionAt: safeTimestamp(input.lastInteractionAt) ?? metAt ?? now,
    nextFollowUpAt: safeTimestamp(input.nextFollowUpAt),
  };
}

/**
 * How many more contacts this user may create, or `null` for unlimited.
 *
 * The plan cap gates *creation only*. Reads, edits, and interaction logging are never
 * gated, so a lapsed subscriber sitting above the cap keeps full access to everything
 * already in their orbit — nothing is ever hidden behind the paywall.
 */
export async function contactHeadroomForUser(
  userId: string,
  // Optional: a caller already holding the account's entitlements skips re-reading them.
  entitlements?: Entitlements
) {
  // A Contacts page an operator limited to other plans adds no contacts from anywhere —
  // imports, sync, capture, the API — the same "lock new use, keep the data" the cap is.
  if (await surfaceTierLock(userId, "page.contacts")) return 0;
  const { contactLimit } = entitlements ?? (await getEntitlements(userId));
  if (contactLimit === null) return null;

  const db = await getDb();
  const [row] = await db
    .select({ value: count() })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), notTourExample(contacts.source)));

  return Math.max(0, contactLimit - (row?.value ?? 0));
}

/** Current usage for the contacts-page counter. `limit: null` means unlimited. */
export async function contactUsageForUser(userId: string) {
  const { contactLimit, plan } = await getEntitlements(userId);
  const db = await getDb();
  const [row] = await db
    .select({ value: count() })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), notTourExample(contacts.source)));

  const used = row?.value ?? 0;
  return {
    used,
    limit: contactLimit,
    plan,
    remaining: contactLimit === null ? null : Math.max(0, contactLimit - used),
  };
}

export async function createContactForUser(
  userId: string,
  rawInput: ContactInput,
  options?: ContactWriteOptions
) {
  // Before the headroom check: an invalid contact should not consume the plan
  // allowance or record a paywall gate-hit on its way to being rejected.
  const input = parseContactInput(rawInput);
  // THE shared create path (actions, MCP, REST, extension, chat, capture), so a Contacts tier
  // lock is enforced once here rather than in every caller. Throws the page's upgrade refusal.
  await requirePlanForSurface(userId, "page.contacts");

  // Resolved once for both the headroom check and the paywall below; each used to read it.
  const entitlements = options?.entitlements ?? (await getEntitlements(userId));
  const headroom = await contactHeadroomForUser(userId, entitlements);
  if (headroom !== null && headroom < 1) {
    const { plan, contactLimit } = entitlements;
    // The cap is the most direct pricing lever Orbit has, and until now hitting it left no
    // trace — so "does the 100-contact limit convert, or just annoy?" had no evidence
    // behind it either way.
    await recordGateHit({
      userId,
      feature: "contacts",
      plan,
      context: { contactLimit },
    });
    // Names the plans with no cap under the effective table, so an admin's limit change reads true.
    const uncapped = salePlansWith("contacts", await getEffectivePlanConfig()).length
      ? ` to ${availableOn("contacts", await getEffectivePlanConfig())}`
      : "";
    throw new PaywallError(
      "contacts",
      plan,
      `You've reached the ${contactLimit}-contact limit on ${plan === "free" ? "the free plan" : PLAN_LABELS[plan]}. Upgrade${uncapped} to add more people to your orbit.`
    );
  }

  const db = await getDb();
  const now = new Date();
  const companyFields = await companyFieldsForWrite(userId, input.company);

  const [contact] = await db
    .insert(contacts)
    .values({
      ...contactInsertValues(userId, input, companyFields, now, options?.nameBy, options?.by, options?.at),
      // Stale from birth: the embedding is built after the response (see deferEmbeddingRebuild).
      embeddingStaleAt: now,
    })
    .returning();
  contactCountChanged(userId);

  // The headroom check above is read-then-write: thirty concurrent creates at 499 of 500
  // all saw room for one and all inserted (audit M-13). Settled here, after the insert, by
  // rank: this row survives only if it is among the first `contactLimit` of the account's
  // contacts by (created_at, id). Every racer computes the same order, so exactly the rows
  // that fit survive and the rest are taken back before anything else points at them.
  if (entitlements.contactLimit !== null) {
    const [{ rank }] = rowsOf<{ rank: number }>(
      await db.execute(sql`
        SELECT count(*)::int AS rank FROM contacts
         WHERE user_id = ${userId}
           AND ${notTourExample(contacts.source)}
           AND (created_at, id) <= (${contact.createdAt.toISOString()}::timestamptz, ${contact.id}::uuid)
      `)
    );
    if (Number(rank) > entitlements.contactLimit) {
      await db.delete(contacts).where(and(eq(contacts.id, contact.id), eq(contacts.userId, userId)));
      contactCountChanged(userId);
      const { plan, contactLimit } = entitlements;
      await recordGateHit({ userId, feature: "contacts", plan, context: { contactLimit, raced: true } });
      throw new PaywallError(
        "contacts",
        plan,
        `You've reached the ${contactLimit}-contact limit on the free plan. Upgrade to add more people to your orbit.`
      );
    }
  }

  // Claim this contact's identifiers.
  //
  // Here rather than only in `resolveOrCreateContact` so that no path can produce a contact
  // without identity rows — a contact missing them is invisible to duplicate prevention and
  // would be silently duplicable forever after.
  //
  // The result is ignored on purpose: this function cannot merge (importing
  // `contact-merge` from here would be a cycle — it imports `scheduleEmbeddingRebuild` back
  // out of this file). Callers that need to act on a lost claim go through
  // `resolveOrCreateContact`, which re-claims and reads the answer. Claiming is idempotent,
  // so doing it twice costs a statement and changes nothing.
  const keys = await withoutOthersPhone(userId, contact.fullName, identityKeysFor(input));
  const owners = await claimIdentities(userId, contact.id, keys, input.source);
  const incumbent = owners.find((o) => o.contactId !== contact.id);

  // Just inserted, so there are no tags to clear first — see `attachTags`.
  await attachTags(userId, contact.id, input.tagNames);
  if (!options?.skipEmbedding) {
    deferEmbeddingRebuild(userId, contact.id, now);
  }

  await scoreAfterWrite(userId, contact.id, options);

  if (!options?.skipRevalidate) {
    revalidatePath("/");
    revalidatePath("/contacts");
    revalidatePath("/graph");
  }

  // Lost an identifier to a contact that already holds it: two creates of the same person
  // raced (two captures, a capture and the extension), or a caller skipped the duplicate
  // check. Before, the result was ignored and the account kept two contacts, one of them
  // invisible to duplicate prevention forever (audit M-13). Now the two are merged — older
  // wins, exactly as `resolveOrCreateContact` does — and the survivor is returned, so the
  // caller's interaction, reminder or note lands on the one contact that remains. Imported
  // lazily: `contact-merge` and `contact-resolve` both import this module.
  if (incumbent && options?.settleClaims !== false) {
    const [{ mergeContacts }, { pickWinner }] = await Promise.all([
      import("@/lib/contact-merge"),
      import("@/lib/contact-resolve"),
    ]);
    const [winner, loser] = await pickWinner(userId, contact.id, incumbent.contactId);
    await mergeContacts(userId, winner, loser, { reason: "Same identifier", confidence: 0.98 });
    const [survivor] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, winner), eq(contacts.userId, userId)))
      .limit(1);
    if (survivor) return survivor;
  }

  if (options?.by !== "linkedin_export") deferExportFill(userId, contact.id);
  return contact;
}

/**
 * After the response: a person added now may already be in the user's kept LinkedIn export
 * (`@/lib/linkedin-export-facts`). Best-effort, like the avatar lookup; one indexed read and
 * nothing more when there is no export. Imported lazily (it imports this module).
 */
function deferExportFill(userId: string, contactId: string) {
  const task = async () => {
    try {
      const { fillFromStoredExport } = await import("@/lib/linkedin-export-facts");
      await fillFromStoredExport(userId, [contactId]);
    } catch {
      // Swallowed: the next import or export upload fills them too.
    }
  };
  try {
    after(task);
  } catch {
    setTimeout(() => void task(), 0);
  }
}

/**
 * Give a just-written contact a closeness score, and note that the ranking has moved.
 *
 * The score matters immediately: a contact with none reads as "never scored", and the next
 * page view would respond by recalibrating the entire network — so skipping this would make
 * every individual write cost a full rescore. The dirty flag is the cheap half; a background
 * pass redraws the distribution once things settle.
 *
 * Failure here is not worth failing a write over. An unscored contact is picked up by the
 * next recalibration either way, which is exactly what the dirty flag is asking for.
 */
/**
 * Refresh a contact's stored brief after the response.
 *
 * `after()` rather than a bare floating promise: on Vercel the function can be suspended the
 * moment the response is sent, which would cut an unawaited summary request off partway
 * through. And wrapped, because `after()` THROWS outside a request scope — so an unguarded
 * call turns an already-committed write into a failed one for every caller that has no
 * request: a tsx script, a background job, an MCP tool call. Same shape as
 * `deferEmbeddingRebuild`.
 */
function deferBriefRefresh(userId: string, contactId: string) {
  const task = () => generateAndStoreContactBrief(userId, contactId).catch(() => null);
  try {
    after(task);
  } catch {
    setTimeout(() => void task(), 0);
  }
}

/** Look the contact's photo up after the response. For callers whose page does not do it itself. */
export function deferAvatarResolution(userId: string, contactId: string) {
  const task = async () => {
    try {
      const { resolveAvatarNow } = await import("@/lib/avatar-backfill");
      const { downloadAndPersistAvatar } = await import("@/lib/contact-avatar");
      const { resolveGravatarCached, resolveLinkedInPhotoCached } = await import("@/lib/shared-avatars");
      const db = await getDb();
      await resolveAvatarNow(db, userId, contactId, {
        persistRemote: downloadAndPersistAvatar,
        resolveLinkedIn: (id, url) => resolveLinkedInPhotoCached(id, url, userId),
        resolveGravatar: resolveGravatarCached,
      });
    } catch {
      // Swallowed: background backfill picks up if needed
    }
  };
  try {
    after(task);
  } catch {
    setTimeout(() => void task(), 0);
  }
}

/**
 * Rebuild a contact's semantic embedding AFTER the response, not before it.
 *
 * The rebuild is an external embedding-API round trip (300–800 ms, unbounded on a slow
 * provider), and it used to sit inside every create, update and logged note — the most-felt
 * latency in the product. The row is marked `embedding_stale_at` in the write itself, so
 * the hourly backfill is the backstop if this deferred task never runs (a killed function,
 * a script with no request scope). Keyword search reads the row, not the embedding, so a
 * just-saved contact is findable by name immediately and semantically within seconds.
 *
 * `after()` needs a request scope; outside one (tsx scripts) the task runs on a macrotask
 * boundary instead of a bare `void` call — a plain `void task()` starts executing
 * synchronously up to its first `await`, and every `await` further up this same call (e.g.
 * `scoreAfterWrite`) gives it more turns to advance, so it can reach its own database call
 * before the write that scheduled it has even returned. `setTimeout` pushes it past the
 * entire synchronous-plus-microtask chain of the caller, matching what "after the
 * response" means inside a real request.
 */
function deferEmbeddingRebuild(userId: string, contactId: string, staleAt: Date) {
  const task = async () => {
    try {
      // A swallowed provider failure (no key, an outage) reports false and leaves the
      // marker for the backfill.
      if (!(await rebuildContactEmbedding(userId, contactId))) return;
      const db = await getDb();
      // Clear the marker only if nothing newer re-marked it (same guard as the backfill).
      await db
        .update(contacts)
        .set({ embeddingStaleAt: null })
        .where(and(eq(contacts.id, contactId), lte(contacts.embeddingStaleAt, staleAt)));
    } catch {
      // Left stale on purpose; the backfill picks it up.
    }
  };
  try {
    after(task);
  } catch {
    setTimeout(() => void task(), 0);
  }
}

/** Mark a contact stale and rebuild its embedding after the response. For callers outside this file. */
export async function scheduleEmbeddingRebuild(userId: string, contactId: string) {
  const staleAt = new Date();
  const db = await getDb();
  await db
    .update(contacts)
    .set({ embeddingStaleAt: staleAt })
    .where(and(eq(contacts.id, contactId), eq(contacts.userId, userId)));
  deferEmbeddingRebuild(userId, contactId, staleAt);
}

async function scoreAfterWrite(
  userId: string,
  contactId: string,
  options?: ContactWriteOptions
) {
  if (options?.skipCloseness) return;
  try {
    await rescoreContact(userId, contactId);
    await markCohortDirty(userId);
  } catch {
    // Left unscored on purpose; recalibration will claim it.
  }
}

/**
 * Bulk-create contacts in a single insert, using a preloaded `CompanyResolver`
 * (see `createCompanyResolver`) instead of a per-row company lookup, and a
 * single batched embedding pass instead of one embedding call per contact.
 * For bulk imports only — general callers should use `createContactForUser`.
 */
export async function createContactsBulkForUser(
  userId: string,
  inputs: ContactInput[],
  companyResolve: CompanyResolver,
  options?: ContactWriteOptions
) {
  if (inputs.length === 0) return [];

  // Take what fits rather than failing the whole batch: a free user importing 847
  // LinkedIn connections should still get their first 500, and the caller reports the
  // shortfall by comparing `created.length` against what it passed in.
  //
  // A row with no usable name THROWS rather than being quietly dropped, and that is the
  // load-bearing part.
  //
  // This used to `filter` such rows out before the insert, which silently broke the one
  // thing both bulk callers rely on: they map `created[i]` back to `inputs[i]` by position
  // (`import-engine.ts` and `ingest/events.ts` both do). Drop one row from the middle and
  // every later row's interactions, reminders and revert metadata attach to the WRONG
  // contact — someone else's meeting notes on someone else's profile, with nothing
  // reporting it. A LinkedIn export with an email but no first or last name reaches here,
  // so this was not hypothetical.
  //
  // Throwing keeps the invariant `valid.length === inputs.length`, which is what makes the
  // positional mapping sound and what makes the plan-cap shortfall below unambiguous —
  // any deficit is now the cap, never a dropped row. The import engine's
  // `writeWithNarrowing` catches this, halves the batch, and isolates the offending row as
  // `failed` with this message, which is the visible failure the user can act on. Phase 0
  // made lenient validation name-only for exactly this reason: a row the write layer
  // refuses belongs in `failedRows` where someone can see it, not silently discarded.
  const valid = inputs.map((input) => {
    const result = normalizeContactInput(input, "lenient");
    if (!result.ok) {
      const why = result.issues.map((i) => `${i.field}: ${i.message}`).join("; ");
      throw new Error(`Contact row has no usable name (${why || "name is required"})`);
    }
    return result.value;
  });

  const headroom =
    options?.headroom !== undefined
      ? options.headroom
      : await contactHeadroomForUser(userId);
  // Sliced from `valid`, not `inputs`: everything below inserts these rows, and the raw
  // inputs have not been through `normalizeContactInput`. The invariant above makes the
  // two the same length, so the shortfall reported below is still exactly the cap.
  const admitted =
    headroom === null ? valid : valid.slice(0, Math.max(0, headroom));
  if (admitted.length < valid.length) {
    // The cap truncated an import. Throttled: a large import runs as many batches, and
    // each one would otherwise record the same wall.
    const { plan } = await getEntitlements(userId);
    await recordGateHitThrottled({
      userId,
      feature: "contacts",
      plan,
      context: { bulk: true, refused: valid.length - admitted.length },
    });
  }
  if (admitted.length === 0) return [];

  const db = await getDb();
  const now = new Date();

  // Two statements for the whole batch's distinct company names, instead of up to three
  // per row. See `CompanyResolver.prime` — without this, the `Promise.all` below makes
  // every row sharing a not-yet-existing company miss the resolver's cache simultaneously.
  await companyResolve.prime(admitted.map((input) => input.company));
  const companyFieldsList = await Promise.all(
    admitted.map((input) =>
      companyFieldsForWriteCached(companyResolve, input.company)
    )
  );

  const values = admitted.map((input, i) => ({
    ...contactInsertValues(userId, input, companyFieldsList[i], now, options?.nameBy, options?.by, options?.at),
    // Flagged, not embedded. `skipEmbedding` used to mean "the caller will embed these in
    // a batch"; it now means "the backfill will" — the same promise with the provider call
    // moved out of the write loop.
    ...(options?.skipEmbedding ? { embeddingStaleAt: now } : {}),
  }));

  const created = await db.insert(contacts).values(values).returning();
  contactCountChanged(userId);

  // Claim identifiers for the whole batch in ONE statement.
  //
  // This is the highest-volume contact-creating path in the product — every import and
  // every calendar sync lands here — so a contact created without identity rows here is a
  // contact that duplicate prevention cannot see. Per-row `claimIdentities` calls would add
  // one statement per contact and blow `smoke-import-perf`'s budget; the multi-VALUES upsert
  // adds exactly one per chunk.
  //
  // Rows are sorted by `(kind, value)` across the whole batch for the same reason
  // `identityKeysFor` sorts within one record: two concurrent statements touching the same
  // identifiers in opposite order deadlock on the upsert's row locks.
  //
  // Losers are not merged here. A batch row whose identifier is already held is a
  // pre-existing duplicate, and bulk paths have no user to ask — it surfaces on
  // /contacts/duplicates instead. `resolveOrCreateContact` is the path that merges.
  const identityRows = created
    .flatMap((contact, i) =>
      identityKeysFor(admitted[i]).map((key) => ({
        userId,
        contactId: contact.id,
        kind: key.kind,
        value: key.value,
        source: admitted[i].source ?? null,
      }))
    )
    .sort((a, b) => (a.kind === b.kind ? (a.value < b.value ? -1 : 1) : a.kind < b.kind ? -1 : 1));
  if (identityRows.length) {
    await db
      .insert(contactIdentities)
      .values(identityRows)
      .onConflictDoNothing({
        target: [contactIdentities.userId, contactIdentities.kind, contactIdentities.value],
      });
  }

  // Deliberately no per-row scoring here. The caller recalibrates once when the import
  // finishes, and scoring each row against a distribution that is about to be redrawn would
  // be work thrown away — a 3,000-contact import would pay for 3,000 rescores to reach the
  // same place one recalibration reaches.
  await markCohortDirty(userId).catch(() => null);

  await syncTagsBulk(
    userId,
    created.map((contact, i) => ({
      contactId: contact.id,
      tagNames: admitted[i].tagNames,
    }))
  );

  if (!options?.skipEmbedding) {
    await rebuildContactEmbeddingsBatch(
      userId,
      created.map((contact) => contact.id)
    );
  }

  if (!options?.skipRevalidate) {
    revalidatePath("/");
    revalidatePath("/contacts");
    revalidatePath("/graph");
  }

  return created;
}

/**
 * One merge per contact. `UPDATE ... FROM (VALUES ...)` applies only ONE arbitrary tuple when
 * a contact id repeats (a long chat is staged as several rows per person), so several merges
 * for one contact are folded first: the interaction window widens across all of them, and
 * every other field takes the first defined value, in order.
 */
export function foldMergesByContact(
  merges: Array<{ contactId: string; input: Partial<ContactInput> }>
): Array<{ contactId: string; input: Partial<ContactInput> }> {
  const byId = new Map<string, Record<string, unknown>>();
  for (const m of merges) {
    const acc = byId.get(m.contactId);
    if (!acc) {
      byId.set(m.contactId, { ...m.input });
      continue;
    }
    for (const [k, v] of Object.entries(m.input)) {
      if (v === undefined || v === null) continue;
      if (k === "firstInteractionAt" || k === "lastInteractionAt") {
        const next = safeTimestamp(v as string | Date);
        const cur = safeTimestamp(acc[k] as string | Date | null | undefined);
        if (!next) continue;
        if (!cur || (k === "firstInteractionAt" ? next < cur : next > cur)) acc[k] = next;
      } else if (acc[k] === undefined || acc[k] === null) {
        acc[k] = v;
      }
    }
  }
  return [...byId].map(([contactId, input]) => ({
    contactId,
    input: input,
  }));
}

/**
 * Apply a column patch to many existing contacts in one statement.
 *
 * The import merge path used to call `updateContactForUser` per row, which re-resolved the
 * company through the *uncached* `companyFieldsForWrite` — throwing away the resolver the
 * caller had already preloaded and spending two to three round trips per merged row.
 *
 * IMPORTANT: this is the second contact-write path in the codebase. Its column list must
 * be kept in sync by hand with `updateContactForUser` below — with two deliberate
 * exceptions. Not `relationshipScore`, because mirroring that into `statedCloseness` is
 * reserved for a human moving the slider (see the comment on `relationshipScore` in
 * `updateContactForUser`). And not `firstInteractionAt`/`lastInteractionAt`: those two use
 * WIDEN, not COALESCE-set-or-leave-alone (see below), which is import-merge-specific
 * semantics that make no sense for a person editing a contact by hand — `updateContactForUser`
 * does not write either column at all, on purpose, and should not gain matching
 * `LEAST`/`GREATEST` clauses just to "stay in sync."
 *
 * `undefined` means "leave alone", matching `updateContactForUser`'s `!== undefined`
 * checks: each field is passed as NULL and coalesced against the existing column. The two
 * interaction-timestamp columns are the one exception to "leave alone" — see below.
 *
 * FILL-ONLY columns: `first_name`, `last_name`, `source`, `how_met`, `met_context` and
 * `date_met` take the incoming value only when the contact has none. An import is a source
 * re-telling what it always says ("LinkedIn connection", the connection date); what the
 * person or an earlier note recorded about where they met wins.
 *
 * KNOWN LIMITATION: COALESCE cannot tell "this field was explicitly normalized/resolved to
 * null" apart from "this field was never mentioned" — both arrive as SQL NULL in the VALUES
 * tuple, so this path can only set a column or leave it alone, never clear one. Four fields
 * can legitimately resolve to null from a defined input, and for all four that null is
 * indistinguishable from absence here: `company`/`companyId` (an unresolvable or blank name
 * resolves to `{company: null, companyId: null}` via `companyFieldsForWriteCached`),
 * `metContext` (an invalid string normalizes to null via `normalizeMetContext`),
 * `profileImageUrl`, and `dateMet` (both typed nullable on `ContactInput`).
 * `updateContactForUser` does not have this problem — its `!== undefined` checks see the
 * whole patch object, including a null-valued one, and apply it — so it can clear any of
 * these where this path cannot. It stays safe only because today's one caller (the LinkedIn
 * merge builder in `import-job-processor.ts`) never asks to clear any of them. The day an
 * importer needs to clear one of these fields during a merge, this silently keeps the stale
 * value instead; that importer needs a different encoding here (e.g. a sentinel that
 * distinguishes "clear" from "leave alone"), not a fix to this comment.
 *
 * `first_interaction_at`/`last_interaction_at` deliberately do NOT follow the
 * set-or-leave-alone rule above — they WIDEN via `LEAST`/`GREATEST` instead of `COALESCE`.
 * An import merging in more history should only ever grow the known interaction window,
 * never narrow or clobber it: a messages CSV re-exported six months later, carrying six
 * months of new conversation, must be able to push `last_interaction_at` forward even
 * though the column is already non-null (ruling out COALESCE, which only fires on NULL),
 * and a re-import that happens not to mention an earlier/later date than what is already
 * stored must leave both columns exactly where they are (ruling out a plain overwrite).
 * `LEAST`/`GREATEST` ignore NULL operands and return the non-null one — verified against
 * this project's own PGlite, not assumed — so an input that supplies neither leaves both
 * columns untouched, and one that supplies only a later date advances only that side.
 *
 * Returns the `updated_at` it stamped on every row it touched, or null for an empty call.
 * The import engine records that value in each merged row's revert snapshot: an undo
 * compares it against the contact's current `updated_at` and refuses to restore a person
 * who has been edited since. Returned rather than passed in, because this function also
 * uses the same instant for `embedding_stale_at` and the two must not drift.
 */
export async function bulkMergeContactsForUser(
  userId: string,
  merges: Array<{ contactId: string; input: Partial<ContactInput> }>,
  companyResolve: CompanyResolver,
  /**
   * Which source these merges come from (`@/lib/contact-fields`). Defaults to "import": a
   * file the user exported, which fills blanks and never replaces what Orbit already holds.
   */
  opts?: { source?: FieldSource; at?: Date }
): Promise<Date | null> {
  if (merges.length === 0) return null;
  // Same cleaning every other write path gets (audit M-05): imported text is the most
  // likely to carry a NUL or an unbounded field.
  merges = foldMergesByContact(merges).map((m) => ({ ...m, input: cleanContactFreeText(m.input) }));
  const db = await getDb();
  const now = new Date();

  // The field-source gate. Losing values become NULL below, which COALESCE then leaves alone.
  // ponytail: read-then-write without a lock; a writer landing in between is judged against
  // the older value, and the next write of that field re-judges it.
  const source = opts?.source ?? "import";
  // Every email and phone a merge carries is the person's, written to the column or not: kept
  // as identifiers so the next import or sync finds them by it. A LinkedIn URL or X handle
  // is claimed only when it was written (a different one may be a namesake's).
  const identityClaims = merges.map((m) => ({
    contactId: m.contactId,
    keys: identityKeysFor({ email: m.input.email, phone: m.input.phone }),
  }));
  const current = await readSourcedFields(userId, merges.map((m) => m.contactId));
  const stampsById = new Map<string, FieldSources>();
  const changeRows: Array<{ contactId: string; source: FieldSource; change: FieldChange }> = [];
  merges = merges.map((m) => {
    const cur = current.get(m.contactId);
    const incoming = sourcedPart(m.input);
    if (!cur || Object.keys(incoming).length === 0) return m;
    const d = decideFieldWrites(cur, cur.fieldSources, incoming, source, opts?.at ?? now);
    if (Object.keys(d.stamps).length) stampsById.set(m.contactId, d.stamps);
    for (const change of d.changes) changeRows.push({ contactId: m.contactId, source, change });
    return { ...m, input: withGatedFields(m.input, d.write) };
  });

  // See `createContactsBulkForUser` above, and `CompanyResolver.prime` itself.
  await companyResolve.prime(
    merges.map((m) => (m.input.company !== undefined ? m.input.company : null))
  );
  const companyFields = await Promise.all(
    merges.map((m) =>
      m.input.company !== undefined
        ? companyFieldsForWriteCached(companyResolve, m.input.company)
        : Promise.resolve({ company: null, companyId: null })
    )
  );

  const tuples = merges.map((m, i) => {
    const v = m.input;
    return sql`(
      ${m.contactId}::uuid,
      ${companyFields[i].company}::text,
      ${companyFields[i].companyId}::uuid,
      ${v.title ?? null}::text,
      ${v.email ?? null}::text,
      ${v.phone ?? null}::text,
      ${v.linkedinUrl ?? null}::text,
      ${v.firstName ?? null}::text,
      ${v.lastName ?? null}::text,
      ${v.profileImageUrl ?? null}::text,
      ${v.profileImageUrl ? (v.profileImageSource ?? null) : null}::text,
      ${v.source ?? null}::text,
      ${v.howMet ?? null}::text,
      ${normalizeMetContext(v.metContext)}::text,
      ${safeTimestamp(v.dateMet)}::timestamptz,
      ${safeTimestamp(v.firstInteractionAt)}::timestamptz,
      ${safeTimestamp(v.lastInteractionAt)}::timestamptz,
      ${v.location ?? null}::text,
      ${v.school ?? null}::text,
      ${v.xHandle ?? null}::text,
      ${v.website ?? null}::text,
      ${v.industry ?? null}::text,
      ${JSON.stringify(stampsById.get(m.contactId) ?? {})}::jsonb
    )`;
  });

  await db.execute(sql`
    UPDATE contacts AS c
    -- Sourced fields arrive already gated (decideFieldWrites): a value here won.
    SET company           = COALESCE(v.company, c.company),
        company_id        = COALESCE(v.company_id, c.company_id),
        title             = COALESCE(v.title, c.title),
        email             = COALESCE(v.email, c.email),
        phone             = COALESCE(v.phone, c.phone),
        linkedin_url      = COALESCE(v.linkedin_url, c.linkedin_url),
        location          = COALESCE(v.location, c.location),
        school            = COALESCE(v.school, c.school),
        x_handle          = COALESCE(v.x_handle, c.x_handle),
        website           = COALESCE(v.website, c.website),
        industry          = COALESCE(v.industry, c.industry),
        field_sources     = COALESCE(c.field_sources, '{}'::jsonb) || v.field_sources,
        -- FILL-ONLY: the name parts, origin and where-met are what the person (or the first
        -- source) said; a re-import must not turn "Met at AWS Summit" into "LinkedIn connection".
        first_name        = COALESCE(NULLIF(c.first_name, ''), v.first_name),
        last_name         = COALESCE(NULLIF(c.last_name, ''), v.last_name),
        profile_image_url = COALESCE(v.profile_image_url, c.profile_image_url),
        profile_image_source = CASE WHEN v.profile_image_url IS NULL THEN c.profile_image_source
                                    ELSE v.profile_image_source END,
        source            = COALESCE(NULLIF(c.source, ''), v.source),
        how_met           = COALESCE(NULLIF(c.how_met, ''), v.how_met),
        met_context       = COALESCE(NULLIF(c.met_context, ''), v.met_context),
        -- ...except a met date this same source read off the first message it had: an older
        -- conversation with them moves it back. One a person typed is not that instant.
        date_met          = CASE WHEN c.source = v.source AND c.date_met = c.first_interaction_at
                                      AND v.first_interaction_at < c.date_met THEN v.date_met
                                 ELSE COALESCE(c.date_met, v.date_met) END,
        -- WIDEN, not set-or-leave-alone — see this function's doc comment. A re-import
        -- can only push the known interaction window outward, never narrow it.
        first_interaction_at = LEAST(c.first_interaction_at, v.first_interaction_at),
        last_interaction_at  = GREATEST(c.last_interaction_at, v.last_interaction_at),
        embedding_stale_at = ${now},
        updated_at        = ${now}
    FROM (VALUES ${sql.join(tuples, sql`, `)}) AS v(
      id, company, company_id, title, email, phone, linkedin_url,
      first_name, last_name, profile_image_url, profile_image_source, source, how_met, met_context, date_met,
      first_interaction_at, last_interaction_at, location, school, x_handle, website, industry, field_sources
    )
    WHERE c.id = v.id AND c.user_id = ${userId}
  `);
  await recordFieldChanges(userId, changeRows);
  for (const [i, m] of merges.entries()) {
    identityClaims[i].keys.push(...identityKeysFor({ linkedinUrl: m.input.linkedinUrl, xHandle: m.input.xHandle }));
  }
  await claimIdentitiesBulk(userId, identityClaims, source);

  return now;
}

/**
 * Read the contact's current lists and union the incoming ones into them.
 *
 * Returns only the keys the patch actually carries, so a note that mentions no shared
 * interests leaves that column entirely alone rather than rewriting it with itself.
 * Returns null when the patch carries none of the three, so the extra read is skipped.
 */
/**
 * The fact-list union as ONE SQL expression over the row being updated (audit M-13).
 *
 * This used to read the current lists, merge in JavaScript and write the result back — so
 * two captures saving onto the same contact at once each wrote "what I read plus mine", and
 * the second write deleted the first one's facts. Evaluated inside the UPDATE, the existing
 * list is whatever the row holds at that moment, and Postgres' row lock serialises the two
 * writers. Same rule as `mergeFactList`: existing entries first, then new ones, deduplicated
 * case- and whitespace-insensitively, capped at `FACT_LIST_CAP`. The incoming list is cleaned
 * and deduplicated in JavaScript first (`mergeFactList(null, incoming)`), so the SQL only has
 * to union two clean lists.
 */
export function factListMergeSql(column: SQL | AnyColumn, incoming: unknown): SQL {
  const clean = mergeFactList(null, incoming);
  const norm = (v: SQL) => sql`lower(regexp_replace(btrim(${v}), '[[:space:]]+', ' ', 'g'))`;
  return sql`(
    SELECT coalesce(jsonb_agg(d.v ORDER BY d.ord), '[]'::jsonb) FROM (
      SELECT v, ord FROM (
        SELECT DISTINCT ON (${norm(sql`u.v`)}) u.v, u.ord FROM (
          SELECT e.value #>> '{}' AS v, e.ord FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(${column}) = 'array' THEN ${column} ELSE '[]'::jsonb END
          ) WITH ORDINALITY AS e(value, ord)
          UNION ALL
          SELECT i.x, 1000000 + i.o FROM jsonb_array_elements_text(${JSON.stringify(clean)}::jsonb) WITH ORDINALITY AS i(x, o)
        ) u
        WHERE u.v IS NOT NULL AND btrim(u.v) <> ''
        ORDER BY ${norm(sql`u.v`)}, u.ord
      ) firsts
      ORDER BY ord
      LIMIT ${FACT_LIST_CAP}
    ) d
  )`;
}

function mergedFactListsSql(
  input: Partial<ContactInput>
): Partial<Record<"keyFacts" | "sharedInterests" | "opportunities", SQL>> | null {
  const patch: Partial<Record<"keyFacts" | "sharedInterests" | "opportunities", SQL>> = {};
  if (input.keyFacts !== undefined) patch.keyFacts = factListMergeSql(contacts.keyFacts, input.keyFacts);
  if (input.sharedInterests !== undefined) patch.sharedInterests = factListMergeSql(contacts.sharedInterests, input.sharedInterests);
  if (input.opportunities !== undefined) patch.opportunities = factListMergeSql(contacts.opportunities, input.opportunities);
  return Object.keys(patch).length ? patch : null;
}

export async function updateContactForUser(
  userId: string,
  id: string,
  rawInput: Partial<ContactInput>,
  options?: ContactWriteOptions
) {
  // Same contract as create, applied to whichever fields this patch actually carries.
  let input = parseContactPatch(rawInput);

  const db = await getDb();
  const staleAt = new Date();

  // The field-source gate (`@/lib/contact-fields`). ponytail: read-then-write, so a second
  // writer landing between the read and the UPDATE is judged against the older value; the
  // window is one round trip, and the next write of that field re-judges it.
  let stamps: FieldSources = {};
  let changes: FieldChange[] = [];
  const by = options?.by;
  const incomingSourced = sourcedPart(input);
  const setsMet = by === "user" && (input.howMet !== undefined || input.dateMet !== undefined || input.metContext !== undefined);
  const companyOf = async (company: ContactInput["company"]) =>
    company !== undefined ? await companyFieldsForWrite(userId, company) : null;
  // The gate below can turn down an automated writer's company; a person's own is final.
  const companyIsFinal = !by || by === "user";
  // None of the three needs another's answer, and each is a round trip or two.
  const [sourced, metRows, finalCompany] = await Promise.all([
    // Read once for the gate and for the identity sync below (what this write replaces).
    Object.keys(incomingSourced).length > 0 ? readSourcedFields(userId, [id]) : null,
    setsMet
      ? db
          .select({ howMet: contacts.howMet, dateMet: contacts.dateMet, metContext: contacts.metContext })
          .from(contacts)
          .where(and(eq(contacts.id, id), eq(contacts.userId, userId)))
          .limit(1)
      : [],
    companyIsFinal ? companyOf(input.company) : null,
  ]);
  const current = sourced?.get(id);
  // An email or phone the gate does not write is still this person's: kept as an identifier.
  const extraIdentities = by && by !== "user" ? identityKeysFor({ email: input.email, phone: input.phone }) : [];
  if (by) {
    if (current) {
      if (by === "user") {
        stamps = userStamps(current, incomingSourced, staleAt);
      } else {
        const decision = decideFieldWrites(current, current.fieldSources, incomingSourced, by, options?.at ?? staleAt);
        input = withGatedFields(input, decision.write);
        stamps = decision.stamps;
        changes = decision.changes;
      }
    }
  }
  // How you met, when the person sets it: the LinkedIn deep read never writes over it
  // (`canReplaceMet`). Not a FieldKey, so no merge tier reads this stamp.
  // Only on a real change: the contact form sends all three on every save.
  if (setsMet) {
    const was = metRows.at(0);
    const text = (v: string | null | undefined) => (v ?? "").trim();
    const day = (v: string | Date | null | undefined) => safeTimestamp(v)?.toISOString().slice(0, 10) ?? "";
    const changed =
      (input.howMet !== undefined && text(input.howMet) !== text(was?.howMet)) ||
      (input.dateMet !== undefined && day(input.dateMet) !== day(was?.dateMet)) ||
      (input.metContext !== undefined && (normalizeMetContext(input.metContext) ?? "") !== text(was?.metContext));
    if (changed) stamps = { ...stamps, met: { s: "user", at: staleAt.toISOString() } };
  }

  const companyPatch = companyIsFinal ? finalCompany : await companyOf(input.company);

  // One extra read, and only on extraction paths that asked for it. Done here rather than at
  // each call site so the union rule lives with the writer it qualifies — there is one
  // writer for these columns and adding a second place that decides this is how the two
  // drift apart.
  const factPatch = options?.mergeFactLists ? mergedFactListsSql(input) : null;

  const [contact] = await db
    .update(contacts)
    .set({
      // The embedding is rebuilt after the response; see deferEmbeddingRebuild.
      embeddingStaleAt: staleAt,
      ...(input.fullName !== undefined ? { fullName: input.fullName } : {}),
      ...(input.firstName !== undefined ? { firstName: input.firstName } : {}),
      ...(input.lastName !== undefined ? { lastName: input.lastName } : {}),
      ...(input.preferredName !== undefined
        ? { preferredName: input.preferredName }
        : {}),
      // A new name drops Cosmo's guess at saying the old one; the name sweep guesses again.
      ...(input.fullName !== undefined
        ? {
            namePronunciation: sql`CASE WHEN ${contacts.fullName} IS DISTINCT FROM ${input.fullName}
              THEN NULL ELSE ${contacts.namePronunciation} END`,
          }
        : {}),
      ...(input.nameGuess !== undefined
        ? { nameGuess: input.nameGuess }
        : input.fullName !== undefined && options?.nameBy === "user"
          ? {
              // The person named them: final, whatever a guess said before.
              nameGuess: sql`jsonb_build_object('from', ${contacts.fullName}::text, 'source', 'user', 'weak', false, 'at', ${staleAt.toISOString()}::text)`,
            }
          : input.fullName !== undefined
          ? {
              // Old values on the right of SET: only a name that actually changed settles it.
              nameGuess: sql`CASE WHEN ${contacts.nameGuess} IS NOT NULL AND ${contacts.fullName} IS DISTINCT FROM ${input.fullName}
                THEN ${contacts.nameGuess} || '{"weak": false}'::jsonb ELSE ${contacts.nameGuess} END`,
            }
          : {}),
      ...(companyPatch
        ? { company: companyPatch.company, companyId: companyPatch.companyId }
        : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.location !== undefined ? { location: input.location } : {}),
      ...(input.school !== undefined ? { school: input.school } : {}),
      ...(input.email !== undefined ? { email: input.email } : {}),
      ...(input.phone !== undefined ? { phone: input.phone } : {}),
      ...(input.linkedinUrl !== undefined
        ? { linkedinUrl: input.linkedinUrl }
        : {}),
      ...(input.xHandle !== undefined ? { xHandle: input.xHandle } : {}),
      ...(input.website !== undefined ? { website: input.website } : {}),
      // Normalized, and cleared by an empty or unrecognizable value rather than stored raw.
      ...(input.blueskyHandle !== undefined ? { blueskyHandle: normalizeBlueskyHandle(input.blueskyHandle) } : {}),
      ...(input.mastodonAcct !== undefined ? { mastodonAcct: normalizeMastodonAcct(input.mastodonAcct) } : {}),
      ...(input.profileImageUrl !== undefined
        ? {
            profileImageUrl: input.profileImageUrl,
            profileImageSource: input.profileImageUrl ? (input.profileImageSource ?? null) : null,
          }
        : {}),
      // Reset avatar backoff/schedule immediately when a lookup identifier changes (never touches manual uploads).
      ...(() => {
        const changes: ReturnType<typeof sql>[] = [];
        if (input.email !== undefined) changes.push(sql`${contacts.email} IS DISTINCT FROM ${input.email}`);
        if (input.linkedinUrl !== undefined) changes.push(sql`${contacts.linkedinUrl} IS DISTINCT FROM ${input.linkedinUrl}`);
        if (input.xHandle !== undefined) changes.push(sql`${contacts.xHandle} IS DISTINCT FROM ${input.xHandle}`);
        if (input.website !== undefined) changes.push(sql`${contacts.website} IS DISTINCT FROM ${input.website}`);
        if (input.blueskyHandle !== undefined) {
          changes.push(sql`${contacts.blueskyHandle} IS DISTINCT FROM ${normalizeBlueskyHandle(input.blueskyHandle)}`);
        }
        if (input.mastodonAcct !== undefined) {
          changes.push(sql`${contacts.mastodonAcct} IS DISTINCT FROM ${normalizeMastodonAcct(input.mastodonAcct)}`);
        }
        if (changes.length === 0 || input.profileImageUrl !== undefined) return {};
        const changedExpr = sql.join(changes, sql` OR `);
        return {
          profileImageDueAt: sql`CASE WHEN ${contacts.profileImageSource} IS DISTINCT FROM 'upload' AND (${changedExpr}) THEN NULL ELSE ${contacts.profileImageDueAt} END`,
          profileImageMisses: sql`CASE WHEN ${contacts.profileImageSource} IS DISTINCT FROM 'upload' AND (${changedExpr}) THEN 0 ELSE ${contacts.profileImageMisses} END`,
        };
      })(),
      // A user moving this slider (contact-form.tsx, or the AI-capture review
      // step) is the strongest closeness signal the app ever gets, and it is
      // what lifts a contact above EVIDENCE_FLOOR. Mirror it here — but only
      // here, not on create — because no importer's update payload includes
      // relationshipScore (verified: LinkedIn/Google/Outlook/messages imports
      // only ever *create* with a default score, never *update* one). Create
      // paths still coalesce `input.relationshipScore ?? 2`, which is
      // indistinguishable from a real rating of 2, so they must never mirror.
      ...(input.relationshipScore !== undefined
        ? {
            relationshipScore: input.relationshipScore,
            statedCloseness: input.relationshipScore,
          }
        : {}),
      ...(input.priorityLevel !== undefined
        ? { priorityLevel: input.priorityLevel }
        : {}),
      ...(input.source !== undefined ? { source: input.source } : {}),
      ...(input.industry !== undefined ? { industry: input.industry } : {}),
      ...(input.metContext !== undefined
        ? { metContext: normalizeMetContext(input.metContext) }
        : {}),
      ...(input.dateMet !== undefined
        ? { dateMet: safeTimestamp(input.dateMet) }
        : {}),
      ...(input.howMet !== undefined ? { howMet: input.howMet } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      ...(input.aiSummary !== undefined ? { aiSummary: input.aiSummary } : {}),
      ...(input.keyFacts !== undefined ? { keyFacts: input.keyFacts } : {}),
      ...(input.sharedInterests !== undefined
        ? { sharedInterests: input.sharedInterests }
        : {}),
      ...(input.opportunities !== undefined
        ? { opportunities: input.opportunities }
        : {}),
      ...(input.cadenceDays !== undefined ? { cadenceDays: input.cadenceDays } : {}),
      ...(input.cadencePhrase !== undefined ? { cadencePhrase: input.cadencePhrase } : {}),
      ...(input.cadenceSource !== undefined ? { cadenceSource: input.cadenceSource } : {}),
      ...(input.cadenceSetAt !== undefined ? { cadenceSetAt: input.cadenceSetAt } : {}),
      // Last, so it overrides the three replacements above when the caller asked to merge.
      ...(factPatch ?? {}),
      ...(input.nextFollowUpAt !== undefined
        ? { nextFollowUpAt: safeTimestamp(input.nextFollowUpAt) }
        : {}),
      ...(Object.keys(stamps).length ? { fieldSources: stampsSql(stamps) } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(contacts.id, id), eq(contacts.userId, userId)))
    .returning();

  if (contact && by && by !== "user") {
    await recordFieldChanges(userId, changes.map((change) => ({ contactId: id, source: by, change })));
  }

  // Keep identity rows in step with the columns. An email corrected here must release the
  // old address and claim the new one, or duplicate prevention keeps matching on a value
  // the contact no longer has.
  //
  // Best-effort: if the new identifier already belongs to somebody else, the claim simply
  // does not land and the pair surfaces on the review page. Merging from here is not
  // possible without an import cycle, and silently merging two contacts because a user
  // fixed a typo would be worse than surfacing it.
  const syncIdentities = async () => {
    if (
      contact &&
      (input.email !== undefined ||
        input.phone !== undefined ||
        input.linkedinUrl !== undefined ||
        input.xHandle !== undefined)
    ) {
      await syncIdentitiesForContact(userId, id, contact, input.source, current ?? {});
    }
    if (contact && extraIdentities.length) {
      await claimIdentitiesBulk(userId, [{ contactId: id, keys: extraIdentities }], by);
    }
  };

  // Identifiers and tags are different tables, so they are written side by side.
  //
  // Tags only once the update matched the caller's own row. The UPDATE above is user-scoped, but
  // `syncTags` deletes and attaches by contact id alone: run for another account's id, it
  // stripped that contact's tags and attached the caller's (scripts/smoke-contact-tags-ownership.ts).
  //
  // Settled, not raced: each clears its old rows before it writes the new ones, so a failure in
  // one is only reported once the other has finished. Answering earlier could stop it in between.
  const written = await Promise.allSettled([
    syncIdentities(),
    contact && input.tagNames ? syncTags(userId, id, input.tagNames) : null,
  ]);
  for (const w of written) if (w.status === "rejected") throw w.reason;

  if (!options?.skipEmbedding) {
    deferEmbeddingRebuild(userId, id, staleAt);
  }

  const significant =
    input.fullName !== undefined ||
    input.preferredName !== undefined ||
    input.title !== undefined ||
    input.company !== undefined ||
    input.industry !== undefined ||
    input.howMet !== undefined ||
    input.metContext !== undefined ||
    input.notes !== undefined ||
    input.keyFacts !== undefined ||
    input.sharedInterests !== undefined;

  if (significant && !options?.skipRevalidate && !options?.skipSummary) {
    deferBriefRefresh(userId, id);
  }

  if (contact && input.linkedinUrl !== undefined && input.linkedinUrl?.trim()) {
    deferAvatarResolution(userId, id);
  }

  await scoreAfterWrite(userId, id, options);

  if (!options?.skipRevalidate) {
    revalidatePath("/");
    revalidatePath("/contacts");
    revalidatePath(`/contacts/${id}`);
    revalidatePath("/graph");
  }

  return contact;
}

/**
 * What `last_interaction_at` becomes once a touch is dated `when`: the LATEST of that, the
 * touches already logged and the stored date, so writing up March's coffee does not undo
 * yesterday's call. Two stored dates are no touch at all and are left out: the stamp every
 * create writes (`metAt ?? now`), or the first note about someone added today could never say
 * when you really spoke; and a synced meeting that is still to come. `movedFrom` is the date a
 * corrected note used to have: a stored date that came from it goes too.
 */
function lastTouchWith(userId: string, contactId: string, when: Date | null, movedFrom?: Date): SQL {
  return sql`greatest(
               ${when?.toISOString() ?? null}::timestamptz,
               case when ${contacts.lastInteractionAt} <= now() + interval '1 day'
                     and ${contacts.lastInteractionAt} not between ${contacts.createdAt} - interval '5 minutes'
                                                              and ${contacts.createdAt} + interval '5 minutes'
                     and ${contacts.lastInteractionAt} is distinct from ${movedFrom?.toISOString() ?? null}::timestamptz
                    then ${contacts.lastInteractionAt} end,
               (select max(${interactions.interactionDate}) from ${interactions}
                 where ${interactions.userId} = ${userId}
                   and ${interactions.contactId} = ${contactId}
                   and ${countsAsTouch()} and ${hasHappened()})
             )`;
}

/**
 * After a logged note's date was corrected (the row already holds the new one, and `from` is what
 * it was): last touch and closeness follow. A date still to come counts for nothing, and where no
 * touch is left that has happened it goes back to the stamp a create writes, which means none yet.
 */
export async function moveLastTouch(userId: string, contactId: string, from: Date) {
  const db = await getDb();
  await db
    .update(contacts)
    .set({
      lastInteractionAt: sql`coalesce(${lastTouchWith(userId, contactId, null, from)}, ${contacts.createdAt})`,
      updatedAt: new Date(),
    })
    .where(and(eq(contacts.id, contactId), eq(contacts.userId, userId)));
  await scoreAfterWrite(userId, contactId);
}

/** The note an earlier try of the same save made, if there is one. */
async function noteSavedBefore(userId: string, saveKey: string | undefined): Promise<Interaction | undefined> {
  if (!saveKey) return undefined;
  const db = await getDb();
  return db.query.interactions.findFirst({
    where: and(eq(interactions.userId, userId), eq(interactions.saveKey, saveKey)),
  });
}

export async function logInteractionForUser(
  userId: string,
  input: LogInteractionInput,
  options?: ContactWriteOptions
) {
  const db = await getDb();
  // For a repeat too: the answer that was lost was carrying the new page.
  const revalidate = () => {
    if (options?.skipRevalidate) return;
    revalidatePath(`/contacts/${input.contactId}`);
    revalidatePath("/");
    revalidatePath("/dashboard");
    revalidatePath("/graph");
  };

  const earlier = await noteSavedBefore(userId, input.saveKey);
  if (earlier) {
    revalidate();
    return earlier;
  }

  const { clampSameDayToNow, parseInteractionDateFromNotes } = await import(
    "@/lib/interaction-date"
  );

  // A date-only value is a day, stored at noon — except today, which must not be stored
  // in the future (see `clampSameDayToNow`).
  const parsedDate =
    input.interactionDate instanceof Date
      ? input.interactionDate
      : input.interactionDate
        ? input.interactionDate.length <= 10
          ? clampSameDayToNow(input.interactionDate, new Date(`${input.interactionDate}T12:00:00`))
          : new Date(input.interactionDate)
        : null;
  let when =
    parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : null;

  if (!when && input.parseDateFromNotes) {
    when = parseInteractionDateFromNotes(input.rawNotes, new Date());
  }
  if (!when) when = new Date();

  // Touch the contact first: the userId-scoped WHERE doubles as the ownership
  // check, so an unowned contactId returns no rows and we bail before writing
  // an orphaned interaction. Costs no extra round trip.
  //
  // Only the names come back: they are all that is read below (the passage label), and a
  // bare `.returning()` shipped the whole row — notes, enrichment blobs, an inline base64
  // avatar — on every logged note. Raw SQL because an explicit `.returning({ … })` does not
  // type-check against the union `Db` (see contact-identity.ts); the timestamps are bound
  // as `toISOString()`, which is exactly what the columns' own mapper sends.
  const ownedRows = rowsOf<{ preferred_name: string | null; full_name: string }>(
    await db.execute(sql`
      update ${contacts}
         set last_interaction_at = ${lastTouchWith(userId, input.contactId, when)},
             updated_at = ${new Date().toISOString()}::timestamptz
       where ${contacts.id} = ${input.contactId}
         and ${contacts.userId} = ${userId}
      returning ${contacts.preferredName}, ${contacts.fullName}
    `)
  );
  const owned = ownedRows[0]
    ? { preferredName: ownedRows[0].preferred_name, fullName: ownedRows[0].full_name }
    : undefined;

  if (!owned) {
    throw new ContactNotFoundError();
  }

  const [row] = await db
    .insert(interactions)
    .values({
      userId,
      contactId: input.contactId,
      // Cleaned and capped (audit M-05): a NUL failed the insert, and nothing bounded a
      // single note — a 2 MB paste was stored and indexed whole.
      rawNotes: cleanOptionalText(input.rawNotes, TEXT_LIMITS.rawNotes),
      aiSummary: cleanOptionalText(input.aiSummary, TEXT_LIMITS.summary),
      topics: cleanTextList(input.topics, TEXT_LIMITS.listItem),
      actionItems: cleanTextList(input.actionItems, TEXT_LIMITS.listItem),
      interactionType: input.interactionType ?? "note",
      source: input.source,
      interactionDate: when,
      sameDayOrder: 0,
      externalId: input.externalId,
      noteBatchId: input.noteBatchId,
      direction: input.direction ?? null,
      ownWords: input.ownWords || null,
      saveKey: input.saveKey || null,
    })
    // Only this index: a clash on `external_id` still throws, which `logNoteInteractionForUser` reads.
    .onConflictDoNothing({ target: [interactions.userId, interactions.saveKey], where: sql`save_key is not null` })
    .returning();

  if (!row) {
    // Another try of this save got there between the look and the insert. Its note is the note, and
    // what follows a note is its to do.
    const winner = await noteSavedBefore(userId, input.saveKey);
    if (!winner) throw new Error("The note this save made is gone");
    // "Now" is a moment later here than in the winner's note, and that is what the contact was just
    // stamped with. Left there, correcting the note's date later would not move the last touch.
    if (winner.interactionDate.getTime() !== when.getTime()) await moveLastTouch(userId, input.contactId, when);
    revalidate();
    return winner;
  }

  if (input.actionItems?.length) {
    const { syncActionItems } = await import("@/lib/action-items");
    await syncActionItems(userId, row.id, input.contactId, row.actionItems ?? []);
  }

  // A capture does this itself, so its Undo knows what to put back (`saveNoteBatch`). What the
  // person sent is their own words, not a note about somebody.
  if (!input.noteBatchId && !input.forSeveralPeople && input.direction !== "out") {
    await takeBackOffers(userId, { contactId: input.contactId, note: row.rawNotes, noteDate: when }).catch(
      reportAndContinue({ where: "job.stale-offers.note", userId }, [])
    );
  }

  let indexing: Promise<unknown> | null = null;
  if ((input.rawNotes || input.aiSummary) && !options?.skipEmbedding) {
    await scheduleEmbeddingRebuild(userId, input.contactId);
    // Index the note as passages, now, using the row and contact already in hand — no extra
    // reads. Inline rather than left to the sweep because this is the path a person is
    // waiting on (a typed note, a capture, an assistant's add_note), and a note that is not
    // searchable until tomorrow's cron is not searchable when they ask about it tonight.
    //
    // Bulk paths pass `skipEmbedding` and are deliberately not indexed here: an import
    // writing thousands of rows should not pay per row. `backfillMemoryChunks` sweeps them,
    // along with all the history that predates this table.
    //
    // Never fatal. Failing to index a note must not fail writing it.
    indexing = syncMemoryChunks(userId, {
      sourceKind: "interaction",
      sourceId: row.id,
      // Without this the row would read as stale to the next sweep and be re-chunked for
      // nothing — the hash is what says "these passages describe the text as it stands".
      sourceHash: memorySourceHash({
        text: input.rawNotes || input.aiSummary,
        occurredAt: when,
        interactionType: row.interactionType,
        contactId: input.contactId,
      }),
      drafts: buildMemoryChunks({
        text: input.rawNotes || input.aiSummary,
        occurredAt: when,
        kindLabel: interactionTypeLabel(row.interactionType),
        contactId: input.contactId,
        contactName: owned.preferredName || owned.fullName,
        // No mentions to fold in: `interaction_mentions` hangs off the row that was just
        // inserted, so nothing can name it yet. The paths that DO write mentions widen the
        // array themselves (`syncMemoryChunkMentions`, called from `note-batch-save`), and
        // the sweep reads them for everything it indexes.
        contactIds: [],
      }),
    }).catch((err) => {
      console.warn("[memory-chunks] could not index interaction", row.id, err);
    });
  }

  // Significant change: refresh stored person summary
  if (!options?.skipSummary) {
    deferBriefRefresh(userId, input.contactId);
  }

  // Recency and cadence are the two components an interaction actually moves, so this is
  // the write most likely to change a contact's ring. Beside the indexing, which reads and
  // writes nothing it uses; neither ever rejects.
  await Promise.all([indexing, scoreAfterWrite(userId, input.contactId, options)]);

  revalidate();
  return row;
}
/**
 * `logInteractionForUser` for note pastes: keyed on `externalId` so a second paste of the
 * same note is a no-op rather than a duplicate timeline row. When the row already exists the
 * side effects (embedding, summary, closeness) are skipped — nothing changed.
 */
export async function logNoteInteractionForUser(
  userId: string,
  input: LogInteractionInput & { externalId: string },
  options?: ContactWriteOptions
): Promise<{ row: Interaction; created: boolean }> {
  const db = await getDb();
  const existing = await db.query.interactions.findFirst({
    where: and(eq(interactions.userId, userId), eq(interactions.externalId, input.externalId)),
  });
  if (existing) return { row: existing, created: false };
  try {
    const row = await logInteractionForUser(userId, input, options);
    return { row, created: true };
  } catch (err) {
    // Lost a race with a concurrent paste of the same note: the unique index fired.
    const message = err instanceof Error ? err.message : String(err);
    if (/interactions_user_external_uidx|duplicate key/i.test(message)) {
      const row = await db.query.interactions.findFirst({
        where: and(eq(interactions.userId, userId), eq(interactions.externalId, input.externalId)),
      });
      if (row) return { row, created: false };
    }
    throw err;
  }
}

/**
 * Delete one interaction and put the contact back in the state it would have been in had the
 * interaction never been logged.
 *
 * The row itself is the easy part — `action_items` and `interaction_mentions` cascade, and
 * `reminders.source_interaction_id` is ON DELETE SET NULL so reminders the note produced
 * survive on purpose (a commitment you made does not stop existing because you tidied up the
 * note it came from).
 *
 * The part that needs care is `contacts.last_interaction_at`. Every other writer only ever
 * stamps it forward, so this is the one path that has to walk it back: it is recomputed from
 * the touches that remain (a noticed job move is on the timeline but is not one), and set to
 * null when none do. Leaving it stale would keep a deleted touch propping up the recency half
 * of the closeness score indefinitely.
 *
 * `previousLastInteractionAt` is for an Undo that knows the date the interaction overwrote. That
 * date can have no row behind it (a date met, an import), so it stands unless a touch is newer.
 */
export async function deleteInteractionForUser(
  userId: string,
  interactionId: string,
  options?: ContactWriteOptions & { previousLastInteractionAt?: Date | null }
) {
  const db = await getDb();

  const existing = await db.query.interactions.findFirst({
    where: and(eq(interactions.id, interactionId), eq(interactions.userId, userId)),
    columns: { contactId: true, rawNotes: true, interactionDate: true, createdAt: true },
  });
  if (!existing) throw new Error("Interaction not found");
  const contactId = existing.contactId;

  await db
    .delete(interactions)
    .where(and(eq(interactions.id, interactionId), eq(interactions.userId, userId)));
  await giveBackOffers(userId, { contactId, note: existing.rawNotes, noteDate: existing.interactionDate, savedAt: existing.createdAt }).catch(
    reportAndContinue({ where: "job.stale-offers.delete", userId }, undefined)
  );

  // `memory_chunks.source_id` is a plain uuid with no foreign key — deliberately, so the
  // table can index things that are not interactions — so nothing cascades here. Left to the
  // prune, a deleted note stays quotable until the next sweep, which is the one kind of
  // staleness in this table that is a privacy problem rather than a quality one.
  await deleteMemoryChunks(userId, {
    sourceKind: "interaction",
    sourceIds: [interactionId],
  }).catch((err) => {
    console.warn("[memory-chunks] could not drop passages for", interactionId, err);
  });

  const [remaining] = await db
    .select({ latest: sql<Date | null>`max(${interactions.interactionDate})` })
    .from(interactions)
    .where(and(eq(interactions.userId, userId), eq(interactions.contactId, contactId), countsAsTouch()));

  const newestTouch = remaining?.latest ? new Date(remaining.latest) : null;
  const previous = options?.previousLastInteractionAt ?? null;
  const latest = previous && (!newestTouch || previous > newestTouch) ? previous : newestTouch;
  await db
    .update(contacts)
    .set({ lastInteractionAt: latest, updatedAt: new Date() })
    .where(and(eq(contacts.id, contactId), eq(contacts.userId, userId)));

  if (!options?.skipEmbedding) {
    await scheduleEmbeddingRebuild(userId, contactId);
  }
  if (!options?.skipSummary) {
    deferBriefRefresh(userId, contactId);
  }
  await scoreAfterWrite(userId, contactId, options);

  if (!options?.skipRevalidate) {
    revalidatePath(`/contacts/${contactId}`);
    revalidatePath("/");
    revalidatePath("/dashboard");
    revalidatePath("/graph");
  }

  return { contactId, lastInteractionAt: latest };
}
