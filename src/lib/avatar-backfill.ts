import { and, asc, eq, notInArray, or, sql } from "drizzle-orm";
import { notTourExample } from "@/lib/onboarding-examples/sql";
import type { getDb } from "@/db";
import { contacts } from "@/db/schema";
import { AvatarSourceRateLimitError, AvatarStorageError } from "@/lib/contact-avatar";
import { sharedAvatarUrlSql } from "@/lib/contact-avatar-sql";
import type { ProfileImageSource, SharedLinkedInPhoto } from "@/lib/shared-avatars";
import { deadlineReached } from "@/lib/time-budget";

type Db = Awaited<ReturnType<typeof getDb>>;

/**
 * Selecting which contacts still need a photo, and resolving a bounded batch of them.
 *
 * The backfill is mounted on every authenticated page and fires on mount, so it is the
 * one piece of work whose cost every visit pays. It used to load `profile_image_url` —
 * base64 up to 120 KB — for EVERY contact just to classify the stored value in JS, then
 * resolve up to five contacts one after another with 15–20 s network timeouts each. On a
 * large network that alone could outrun the function's 60 s ceiling, and it was the most
 * likely producer of the exactly-60-seconds kills on whatever page happened to be open.
 *
 * Two changes, both asserted by `scripts/smoke-page-budgets.ts`:
 *   - the classification happens in SQL (`storedKind` below), the query is LIMITed, and
 *     the stored value is returned only when it is a short remote URL we intend to fetch;
 *   - the batch stops at a wall-clock deadline, so the action returns in bounded time
 *     whatever the network does. Unattempted contacts are simply pending for next tick.
 */

/**
 * How long a failed lookup is remembered before the contact is tried again.
 *
 * The backfill is mounted on every authenticated page, so without this every visit
 * re-attempted every unresolvable contact against every free tier. Free in dollars,
 * but not in latency or in goodwill with the upstream services.
 */
export const AVATAR_RECHECK_DAYS = 30;

/**
 * What the stored `profile_image_url` is, decided in SQL so the value never leaves Postgres.
 *
 * The inline-photo test comes first and reads an 11-character `substr`: Postgres then
 * decompresses only that prefix of a toasted value instead of the whole base64 photo (up to
 * 120 KB). Testing `btrim(...)` or `LIKE 'data:image/%'` first decompressed every inline
 * photo on every probe, which made this the slowest call on every page load (LATENCY_PLAN
 * SRV-16: 835 ms at 5,000 contacts). Same answers: a data URL is never blank, so the order
 * of the first three branches does not change any result.
 */
const storedKind = sql<"none" | "durable" | "unusable" | "remote">`CASE
  WHEN ${contacts.profileImageUrl} IS NULL THEN 'none'
  WHEN substr(${contacts.profileImageUrl}, 1, 11) = 'data:image/' THEN 'durable'
  WHEN btrim(${contacts.profileImageUrl}) = '' THEN 'none'
  WHEN ${contacts.profileImageUrl} LIKE '%.public.blob.vercel-storage.com%' THEN 'durable'
  WHEN ${contacts.profileImageUrl} LIKE '%unavatar.io%'
    OR ${contacts.profileImageUrl} LIKE '%static.licdn.com/aero%' THEN 'unusable'
  ELSE 'remote'
END`;

/** Mirrors the JS predicate the action used to apply after loading every row. */
function needsWorkPredicate(userId: string, skipIds: string[]) {
  const hasLinkedIn = sql`${contacts.linkedinUrl} IS NOT NULL AND btrim(${contacts.linkedinUrl}) <> ''`;
  const hasEmail = sql`${contacts.email} IS NOT NULL AND btrim(${contacts.email}) <> ''`;
  const hasBluesky = sql`${contacts.blueskyHandle} IS NOT NULL AND btrim(${contacts.blueskyHandle}) <> ''`;
  const hasMastodon = sql`${contacts.mastodonAcct} IS NOT NULL AND btrim(${contacts.mastodonAcct}) <> ''`;
  const hasX = sql`${contacts.xHandle} IS NOT NULL AND btrim(${contacts.xHandle}) <> ''`;
  const hasWebsite = sql`${contacts.website} IS NOT NULL AND btrim(${contacts.website}) <> ''`;
  return and(
    eq(contacts.userId, userId),
    skipIds.length > 0 ? notInArray(contacts.id, skipIds) : undefined,
    or(
      // Something to look up — LinkedIn, email, or a public social/website handle — and
      // nothing usable stored on the contact OR in the shared pools (`sharedAvatarUrlSql`).
      //
      // A contact we already tried and failed is left alone until the cooldown
      // expires; otherwise the backlog never shrinks and every visit re-pays for it.
      sql`(${hasLinkedIn} OR ${hasEmail} OR ${hasBluesky} OR ${hasMastodon} OR ${hasX} OR ${hasWebsite})
        AND ${storedKind} IN ('none', 'unusable')
        AND ${sharedAvatarUrlSql} IS NULL
        AND ${contacts.profileImageSource} IS DISTINCT FROM 'upload'
        AND (
          (${contacts.profileImageDueAt} IS NOT NULL AND ${contacts.profileImageDueAt} <= now())
          OR (${contacts.profileImageDueAt} IS NULL AND (
            ${contacts.profileImageCheckedAt} IS NULL
            OR ${contacts.profileImageCheckedAt} < now() - ${sql.raw(`interval '${AVATAR_RECHECK_DAYS} days'`)}
          ))
        )
        AND ${notTourExample(contacts.source)}`,
      // A usable remote photo that is not yet in durable storage. Always worth a go:
      // it costs no third-party quota, just a fetch we already know the URL for.
      sql`${storedKind} = 'remote'`
    )
  );
}

/** Order meaningful people first: inner -> close -> warm -> dormant -> untiered, then most recent. */
const priorityOrderSql = sql`CASE ${contacts.closenessTier}
  WHEN 'inner' THEN 0
  WHEN 'close' THEN 1
  WHEN 'warm' THEN 2
  WHEN 'dormant' THEN 3
  ELSE 4
END`;

export type AvatarCandidate = {
  id: string;
  linkedinUrl: string | null;
  email: string | null;
  xHandle?: string | null;
  blueskyHandle?: string | null;
  mastodonAcct?: string | null;
  website?: string | null;
  /** The stored URL, only when it is a remote photo worth caching. Never a data: URL. */
  remoteUrl: string | null;
};

/**
 * Wall-clock budget for resolving ONE photo inline, on the save that created the contact.
 *
 * Much tighter than {@link AVATAR_BACKFILL_BUDGET_MS}: this one is in front of a person
 * waiting on a save, not a background tick on an already-rendered page. If the lookup
 * doesn't answer inside it the save returns anyway and the ordinary backfill picks the
 * contact up on the next page they open — a missing photo is never worth a slow save.
 */
const AVATAR_INLINE_BUDGET_MS = 6_000;

/**
 * The one contact, if it still needs a photo at all.
 *
 * Goes through the same `needsWorkPredicate` the batch uses rather than re-deciding in JS:
 * a contact that already has a durable photo, or has no LinkedIn URL to look one up from,
 * must cost nothing here.
 */
async function findAvatarCandidateById(
  db: Db,
  userId: string,
  contactId: string
): Promise<AvatarCandidate | null> {
  const [row] = await db
    .select({
      id: contacts.id,
      linkedinUrl: contacts.linkedinUrl,
      email: contacts.email,
      xHandle: contacts.xHandle,
      blueskyHandle: contacts.blueskyHandle,
      mastodonAcct: contacts.mastodonAcct,
      website: contacts.website,
      remoteUrl: sql<string | null>`CASE WHEN ${storedKind} = 'remote' THEN ${contacts.profileImageUrl} ELSE NULL END`,
    })
    .from(contacts)
    .where(and(eq(contacts.id, contactId), needsWorkPredicate(userId, [])))
    .limit(1);
  if (!row) return null;
  return {
    id: row.id,
    linkedinUrl: row.linkedinUrl?.trim() || null,
    email: row.email?.trim() || null,
    xHandle: row.xHandle?.trim() || null,
    blueskyHandle: row.blueskyHandle?.trim() || null,
    mastodonAcct: row.mastodonAcct?.trim() || null,
    website: row.website?.trim() || null,
    remoteUrl: row.remoteUrl?.trim() || null,
  };
}

/**
 * Up to `limit` contacts that still need a photo, cheapest & most important work first:
 * remote->durable caching runs ahead of lookups, then inner-orbit and recently touched people.
 */
export async function findAvatarBackfillCandidates(
  db: Db,
  userId: string,
  options: { limit: number; skipIds: string[] }
): Promise<AvatarCandidate[]> {
  const rows = await db
    .select({
      id: contacts.id,
      linkedinUrl: contacts.linkedinUrl,
      email: contacts.email,
      xHandle: contacts.xHandle,
      blueskyHandle: contacts.blueskyHandle,
      mastodonAcct: contacts.mastodonAcct,
      website: contacts.website,
      remoteUrl: sql<string | null>`CASE WHEN ${storedKind} = 'remote' THEN ${contacts.profileImageUrl} ELSE NULL END`,
    })
    .from(contacts)
    .where(needsWorkPredicate(userId, options.skipIds))
    .orderBy(
      sql`CASE WHEN ${storedKind} = 'remote' THEN 0 ELSE 1 END`,
      priorityOrderSql,
      sql`${contacts.lastInteractionAt} DESC NULLS LAST`,
      asc(contacts.id)
    )
    .limit(Math.max(1, options.limit));
  return rows.map((r) => ({
    id: r.id,
    linkedinUrl: r.linkedinUrl?.trim() || null,
    email: r.email?.trim() || null,
    xHandle: r.xHandle?.trim() || null,
    blueskyHandle: r.blueskyHandle?.trim() || null,
    mastodonAcct: r.mastodonAcct?.trim() || null,
    website: r.website?.trim() || null,
    remoteUrl: r.remoteUrl?.trim() || null,
  }));
}

/** How many contacts still need a photo — the backlog the client shows progress against. */
export async function countAvatarBackfillCandidates(
  db: Db,
  userId: string,
  skipIds: string[]
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(contacts)
    .where(needsWorkPredicate(userId, skipIds));
  return row?.n ?? 0;
}

export type AvatarBatchDeps = {
  /** Epoch ms. The loop attempts no new contact once this has passed. */
  deadline: number;
  now?: () => number;
  /** Cache a remote photo durably; null when it cannot be fetched or decoded. */
  persistRemote: (contactId: string, url: string) => Promise<string | null>;
  /**
   * A connected Google/Outlook account's own address book, matched by email — free,
   * and preferred over LinkedIn sources since it's the user's own contact, not a
   * public-profile guess. Optional so callers without either connection can omit it.
   */
  resolveConnectedAccount?: (
    contactId: string,
    email: string
  ) => Promise<{ url: string; source: "google" | "outlook" } | null>;
  /**
   * Free, unmetered public social/website lookups (Bluesky, Mastodon, GitHub profile PNG,
   * personal site JSON-LD `Person.image`). Runs ahead of quota'd LinkedIn tiers.
   */
  resolveFreeSocial?: (contact: AvatarCandidate) => Promise<string | null>;
  /**
   * Unavatar X/Twitter handle fallback (Tier 3: consumes Unavatar quota).
   */
  resolveXAvatar?: (contactId: string, xHandle: string) => Promise<string | null>;
  /**
   * Resolve a LinkedIn profile photo (Microlink/Unavatar); null when none is findable.
   * `{ sharedUrl }` means the shared pool holds it (`resolveLinkedInPhotoCached`): the
   * contact displays that, so nothing is saved onto it.
   */
  resolveLinkedIn: (
    contactId: string,
    linkedinUrl: string
  ) => Promise<string | SharedLinkedInPhoto | null>;
  /**
   * Resolve a photo from Gravatar by email; null when the address has none. `{ sharedUrl }`
   * means the email pool holds it (`resolveGravatarCached`): nothing is saved onto the contact.
   */
  resolveGravatar: (contactId: string, email: string) => Promise<string | SharedLinkedInPhoto | null>;
  /**
   * Apollo people/match as the last resort for a LinkedIn headshot — it costs a credit,
   * so it only runs once every free source above has already come up empty. Optional
   * so callers without Apollo access can omit it.
   */
  resolveApollo?: (contactId: string, linkedinUrl: string) => Promise<string | null>;
  /**
   * Sources the caller could not stand up for this batch at all — a connected-account
   * index that failed to build, an Apollo key that could not be read. A contact such a
   * source would have answered for never got a real look, so it is deferred exactly as a
   * quota refusal is: kept out of `failedIds` and never cooldown-stamped. Without this the
   * cooldown would mean "every source was tried and none had a photo" when two of them
   * never ran, which is the same reasoning `resolveOneAvatarNow` already applies when it
   * passes a no-op `markChecked`.
   */
  sourcesUnavailable?: { connectedAccount?: boolean; apollo?: boolean };
  /** `source` is undefined when the stored remote photo was only made durable: keep its source. */
  save: (contactId: string, photoUrl: string, source?: ProfileImageSource) => Promise<void>;
  /** Record that a contact was tried and yielded nothing, starting its cooldown. */
  markChecked: (contactId: string) => Promise<void>;
};

export type AvatarBatchResult = {
  saved: number;
  savedIds: string[];
  /** Attempted and unresolvable — the client passes these back as `skipIds`. */
  failedIds: string[];
  failed: number;
  /** Candidates left for a later tick: unattempted, or rate-limited and worth retrying. */
  pending: number;
  rateLimitedUntil: number | null;
  /** Set when the photo store itself is broken — the whole run should stop. */
  storageError: string | null;
};

/**
 * Resolve one contact's photo right now, on the request that created them.
 *
 * The backfill exists because resolving photos is slow and quota-limited, so it is worth
 * amortizing across page visits — but that reasoning is about *batches*. When a single
 * person is logged, waiting is the whole cost of the feature: they land on that contact
 * and the face is missing for no reason a person can see. One lookup is cheap enough to
 * pay for inline.
 *
 * Deliberately total: it returns whether a photo landed and never throws. Rate limits, a
 * broken photo store and a profile with no findable picture all mean the same thing to the
 * caller — carry on without a photo and let the ordinary backfill try again later.
 */
export async function resolveAvatarNow(
  db: Db,
  userId: string,
  contactId: string,
  deps: Pick<AvatarBatchDeps, "persistRemote" | "resolveLinkedIn"> &
    Partial<Pick<AvatarBatchDeps, "resolveGravatar">> & {
      deadline?: number;
    }
): Promise<boolean> {
  try {
    const candidate = await findAvatarCandidateById(db, userId, contactId);
    if (!candidate) return false;

    const deadline = deps.deadline ?? Date.now() + AVATAR_INLINE_BUDGET_MS;
    const save = async (id: string, photoUrl: string, source?: ProfileImageSource) => {
      await db
        .update(contacts)
        .set({
          profileImageUrl: photoUrl,
          profileImageMisses: 0,
          profileImageDueAt: null,
          ...(source ? { profileImageSource: source } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(contacts.id, id), eq(contacts.userId, userId)));
    };

    /**
     * The cheap, fast sources only.
     *
     * The full backfill also builds a Google/Outlook address-book index and, as a last
     * resort, spends an Apollo credit. Neither belongs in front of somebody waiting on a
     * save: the index costs a round-trip per connected account to help one contact, and
     * the credit is exactly the spend the backfill's ordering exists to defer.
     *
     * `markChecked` is a no-op here for the same reason. The cooldown means "every source
     * was tried and none had a photo", which is not what happened if only two of them ran
     * — starting it would stop the backfill from ever trying the rest.
     */
    const work = runAvatarBackfillBatch([candidate], {
      deadline,
      persistRemote: deps.persistRemote,
      resolveLinkedIn: deps.resolveLinkedIn,
      resolveGravatar: deps.resolveGravatar ?? (async () => null),
      save,
      markChecked: async () => {},
    });

    /**
     * The batch's own deadline is checked BEFORE it starts a contact, which bounds a run
     * of many and bounds nothing at all for a run of one — the single lookup would still
     * take however long its two HTTP calls take. Racing the timer is what actually holds
     * the save to the budget.
     *
     * The losing lookup is abandoned, not cancelled: if it finishes before the invocation
     * ends it still writes the photo, which is strictly better than dropping it. Either
     * way the contact is left in a state the ordinary backfill will pick up.
     */
    const timer = new Promise<null>((resolve) => {
      const t = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()));
      (t as { unref?: () => void }).unref?.();
    });

    const result = await Promise.race([work, timer]);
    return result !== null && result.saved > 0;
  } catch {
    // Total on purpose: a rate limit, a broken photo store and a profile with no findable
    // picture all mean the same thing to the caller. None of them is a reason the contact
    // should fail to be created, and the backfill surfaces a real storage fault later.
    return false;
  }
}

export async function runAvatarBackfillBatch(
  candidates: AvatarCandidate[],
  deps: AvatarBatchDeps
): Promise<AvatarBatchResult> {
  const now = deps.now ?? Date.now;
  let saved = 0;
  let failed = 0;
  const savedIds: string[] = [];
  const failedIds: string[] = [];
  let rateLimitedUntil: number | null = null;
  let storageError: string | null = null;

  for (const contact of candidates) {
    if (deadlineReached(deps.deadline, now)) break;
    try {
      let photoUrl: string | null = null;
      let source: ProfileImageSource | undefined;
      let shared = false;
      // Set when a source refused us for quota rather than answering. Such a contact
      // stays retryable (kept out of failedIds, never cooldown-stamped) so it gets a
      // real look once the source's quota resets.
      let quotaDeferred =
        (deps.sourcesUnavailable?.connectedAccount === true && Boolean(contact.email)) ||
        (deps.sourcesUnavailable?.apollo === true && Boolean(contact.linkedinUrl));

      if (contact.remoteUrl) {
        photoUrl = await deps.persistRemote(contact.id, contact.remoteUrl);
      }

      if (!photoUrl && contact.email && deps.resolveConnectedAccount) {
        const hit = await deps.resolveConnectedAccount(contact.id, contact.email);
        if (hit) ({ url: photoUrl, source } = hit);
      }

      // Free unmetered public lookups run before quota'd tiers (Gravatar/Libravatar, then social/site).
      if (!shared && !photoUrl && contact.email) {
        const gravatar = await deps.resolveGravatar(contact.id, contact.email);
        if (typeof gravatar === "string") {
          photoUrl = gravatar;
          source = "gravatar";
        } else if (gravatar) {
          shared = true;
        }
      }

      if (!shared && !photoUrl && deps.resolveFreeSocial && (contact.blueskyHandle || contact.mastodonAcct || contact.website)) {
        const social = await deps.resolveFreeSocial(contact);
        if (social) {
          photoUrl = social;
          source = "public";
        }
      }

      if (!shared && !photoUrl && contact.linkedinUrl) {
        try {
          const linkedIn = await deps.resolveLinkedIn(contact.id, contact.linkedinUrl);
          if (typeof linkedIn === "string") {
            photoUrl = linkedIn;
            source = "public";
          } else if (linkedIn) {
            shared = true;
          }
        } catch (err) {
          if (err instanceof AvatarSourceRateLimitError) {
            rateLimitedUntil = err.resetAt;
            // A quota'd tier (Unavatar or Microlink) never got a real look. X/Apollo are
            // handled below; keep the contact retryable rather than starting its cooldown.
            quotaDeferred = true;
          } else {
            throw err;
          }
        }
      }

      if (!shared && !photoUrl && contact.xHandle && deps.resolveXAvatar) {
        try {
          const fromX = await deps.resolveXAvatar(contact.id, contact.xHandle);
          if (fromX) {
            photoUrl = fromX;
            source = "public";
          }
        } catch (err) {
          if (err instanceof AvatarSourceRateLimitError) {
            rateLimitedUntil = err.resetAt;
            quotaDeferred = true;
          } else {
            throw err;
          }
        }
      }

      if (shared) {
        // The contact already shows the shared photo. Its cooldown takes it out of the
        // backlog; the next look after that is one cached read.
        await deps.markChecked(contact.id);
        saved += 1;
        savedIds.push(contact.id);
        continue;
      }

      if (!photoUrl && contact.linkedinUrl && deps.resolveApollo) {
        photoUrl = await deps.resolveApollo(contact.id, contact.linkedinUrl);
        if (photoUrl) source = "apollo";
      }

      if (!photoUrl) {
        failed += 1;
        // A quota-deferred contact is not a real miss — do not start its cooldown, or
        // Unavatar's 25-a-day limit would write off everyone past the 25th for a month.
        if (!quotaDeferred) {
          failedIds.push(contact.id);
          await deps.markChecked(contact.id);
        }
        continue;
      }

      await deps.save(contact.id, photoUrl, source);
      saved += 1;
      savedIds.push(contact.id);
    } catch (err) {
      if (err instanceof AvatarSourceRateLimitError) {
        rateLimitedUntil = err.resetAt;
        break;
      }
      if (err instanceof AvatarStorageError) {
        // Every remaining contact would fail the same way — stop the run.
        storageError = err.message;
        break;
      }
      failed += 1;
      failedIds.push(contact.id);
    }
  }

  return {
    saved,
    savedIds,
    failedIds,
    failed,
    pending: Math.max(0, candidates.length - saved - failedIds.length),
    rateLimitedUntil,
    storageError,
  };
}
