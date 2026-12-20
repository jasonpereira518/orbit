/**
 * Free, unmetered post-import avatar sweep (Tier 0–2 only).
 *
 * Runs immediately on the server after any import completes (and can be kicked manually or
 * after an OAuth address-book grant). Uses ZERO quota'd APIs (no Unavatar, no Microlink,
 * no LinkedIn direct, no Apollo) and NEVER touches `updated_at` (so "recently updated" sorting
 * and import undo stay accurate).
 *
 * Sources attempted (in order):
 *   1. Remote -> durable Blob/inline caching
 *   2. Connected Google Contacts photo (email match, index built once per user)
 *   3. Connected Outlook Contacts photo (email match, index built once per user)
 *   4. Gravatar + Libravatar (pooled in `email_avatars` by SHA-256 hash)
 *   5. Bluesky public API (`blueskyHandle`)
 *   6. Mastodon lookup API (`mastodonAcct`)
 *   7. GitHub profile PNG (`website` = github.com/<user>)
 *   8. Personal site JSON-LD `Person.image` (`website`)
 *
 * IMPORTANT: Never stamps `profile_image_checked_at` on a miss when the contact still has
 * a `linkedinUrl` or `xHandle` waiting for Tier 3 quota'd resolution — only stamps when
 * every source this contact qualifies for has been tried. Uses `afterId` keyset pagination
 * so a single sweep advances cleanly without looping.
 */
import { and, asc, eq, gt, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { contacts } from "@/db/schema";
import { resolveFreeSocialAvatarCandidateUrl } from "@/lib/avatar-sources";
import { downloadAndPersistAvatar, hasBlobStorage } from "@/lib/contact-avatar";
import {
  buildGooglePhotoIndex,
  buildOutlookContactIndex,
  fetchOutlookContactPhoto,
} from "@/lib/contact-avatar-connectors";
import { sharedAvatarUrlSql } from "@/lib/contact-avatar-sql";
import { internalFetch } from "@/lib/internal-auth";
import { notTourExample } from "@/lib/onboarding-examples/sql";
import { reportError } from "@/lib/report-error";
import { nextAvatarMissDue, nextAvatarRefreshDue } from "@/lib/avatar-schedule";
import { resolveGravatarCached, type ProfileImageSource } from "@/lib/shared-avatars";
import { deadlineReached } from "@/lib/time-budget";

const FREE_SWEEP_BATCH = 50;
const FREE_SWEEP_BUDGET_MS = 120_000;

const storedKind = sql<"none" | "durable" | "unusable" | "remote">`CASE
  WHEN ${contacts.profileImageUrl} IS NULL THEN 'none'
  WHEN substr(${contacts.profileImageUrl}, 1, 11) = 'data:image/' THEN 'durable'
  WHEN btrim(${contacts.profileImageUrl}) = '' THEN 'none'
  WHEN ${contacts.profileImageUrl} LIKE '%.public.blob.vercel-storage.com%' THEN 'durable'
  WHEN ${contacts.profileImageUrl} LIKE '%unavatar.io%'
    OR ${contacts.profileImageUrl} LIKE '%static.licdn.com/aero%' THEN 'unusable'
  ELSE 'remote'
END`;

function freeSweepPredicate(userId: string, afterId?: string) {
  const hasEmail = sql`${contacts.email} IS NOT NULL AND btrim(${contacts.email}) <> ''`;
  const hasBluesky = sql`${contacts.blueskyHandle} IS NOT NULL AND btrim(${contacts.blueskyHandle}) <> ''`;
  const hasMastodon = sql`${contacts.mastodonAcct} IS NOT NULL AND btrim(${contacts.mastodonAcct}) <> ''`;
  const hasWebsite = sql`${contacts.website} IS NOT NULL AND btrim(${contacts.website}) <> ''`;

  return and(
    eq(contacts.userId, userId),
    afterId ? gt(contacts.id, afterId) : undefined,
    notTourExample(contacts.source),
    or(
      sql`${storedKind} = 'remote'`,
      sql`(${hasEmail} OR ${hasBluesky} OR ${hasMastodon} OR ${hasWebsite})
        AND ${storedKind} IN ('none', 'unusable')
        AND ${sharedAvatarUrlSql} IS NULL
        AND ${contacts.profileImageSource} IS DISTINCT FROM 'upload'
        AND (
          (${contacts.profileImageDueAt} IS NOT NULL AND ${contacts.profileImageDueAt} <= now())
          OR (${contacts.profileImageDueAt} IS NULL AND (
            ${contacts.profileImageCheckedAt} IS NULL
            OR ${contacts.profileImageCheckedAt} < now() - interval '30 days'
          ))
        )`
    )
  );
}

export type FreeAvatarSweepStats = {
  checked: number;
  saved: number;
  pooled: number;
  more: boolean;
  lastId: string | null;
};

export async function runFreeAvatarSweep(
  userId: string,
  options?: { afterId?: string; deadline?: number; batchSize?: number }
): Promise<FreeAvatarSweepStats> {
  const db = await getDb();
  const deadline = options?.deadline ?? Date.now() + FREE_SWEEP_BUDGET_MS;
  const batchSize = Math.min(Math.max(1, options?.batchSize ?? FREE_SWEEP_BATCH), 200);

  const rows = await db
    .select({
      id: contacts.id,
      email: contacts.email,
      linkedinUrl: contacts.linkedinUrl,
      xHandle: contacts.xHandle,
      blueskyHandle: contacts.blueskyHandle,
      mastodonAcct: contacts.mastodonAcct,
      website: contacts.website,
      closenessTier: contacts.closenessTier,
      profileImageMisses: contacts.profileImageMisses,
      remoteUrl: sql<string | null>`CASE WHEN ${storedKind} = 'remote' THEN ${contacts.profileImageUrl} ELSE NULL END`,
    })
    .from(contacts)
    .where(freeSweepPredicate(userId, options?.afterId))
    .orderBy(asc(contacts.id))
    .limit(batchSize);

  const stats: FreeAvatarSweepStats = {
    checked: 0,
    saved: 0,
    pooled: 0,
    more: false,
    lastId: options?.afterId ?? null,
  };

  if (rows.length === 0) return stats;

  const hasAnyEmail = rows.some((r) => Boolean(r.email?.trim()));
  const [googleSettled, outlookSettled] = hasAnyEmail
    ? await Promise.allSettled([
        buildGooglePhotoIndex(userId),
        buildOutlookContactIndex(userId),
      ])
    : [
        { status: "fulfilled" as const, value: new Map<string, string>() },
        { status: "fulfilled" as const, value: new Map<string, string>() },
      ];
  const googleByEmail = googleSettled.status === "fulfilled" ? googleSettled.value : new Map<string, string>();
  const outlookByEmail = outlookSettled.status === "fulfilled" ? outlookSettled.value : new Map<string, string>();
  const addressBookFailed = googleSettled.status === "rejected" || outlookSettled.status === "rejected";

  for (const c of rows) {
    if (deadlineReached(deadline)) {
      stats.more = true;
      return stats;
    }

    stats.checked += 1;
    stats.lastId = c.id;

    let photoUrl: string | null = null;
    let source: ProfileImageSource | undefined;
    let shared = false;

    try {
      const remoteUrl = c.remoteUrl?.trim() || null;
      const email = c.email?.trim() || null;

      if (remoteUrl) {
        photoUrl = await downloadAndPersistAvatar(c.id, remoteUrl);
      }

      if (!photoUrl && email) {
        const key = email.toLowerCase();
        const gPhoto = googleByEmail.get(key);
        if (gPhoto) {
          const persisted = await downloadAndPersistAvatar(c.id, gPhoto);
          if (persisted) {
            photoUrl = persisted;
            source = "google";
          }
        }

        if (!photoUrl) {
          const outId = outlookByEmail.get(key);
          if (outId) {
            const raw = await fetchOutlookContactPhoto(userId, outId);
            if (raw) {
              const persisted = await downloadAndPersistAvatar(c.id, raw);
              if (persisted) {
                photoUrl = persisted;
                source = "outlook";
              }
            }
          }
        }
      }

      if (!photoUrl && email) {
        const emailHit = await resolveGravatarCached(c.id, email);
        if (typeof emailHit === "string") {
          photoUrl = emailHit;
          source = "gravatar";
        } else if (emailHit?.sharedUrl) {
          shared = true;
        }
      }

      if (!photoUrl && !shared && (c.blueskyHandle || c.mastodonAcct || c.website)) {
        const socialUrl = await resolveFreeSocialAvatarCandidateUrl(c);
        if (socialUrl) {
          const persisted = await downloadAndPersistAvatar(c.id, socialUrl);
          if (persisted) {
            photoUrl = persisted;
            source = "public";
          }
        }
      }

      if (shared) {
        stats.pooled += 1;
        // Pooled photo covers the contact now; only update if Blob is configured.
        if (hasBlobStorage()) {
          await db
            .update(contacts)
            .set({ profileImageCheckedAt: new Date(), profileImageMisses: 0, profileImageDueAt: null })
            .where(and(eq(contacts.id, c.id), eq(contacts.userId, userId)));
        }
        continue;
      }

      if (photoUrl) {
        // Deliberately leave updatedAt alone so Recent sorting & import Undo stay intact.
        await db
          .update(contacts)
          .set({
            profileImageUrl: photoUrl,
            profileImageMisses: 0,
            profileImageDueAt:
              source === "public" ? nextAvatarRefreshDue(c.closenessTier) : null,
            ...(source ? { profileImageSource: source } : {}),
            profileImageCheckedAt: new Date(),
          })
          .where(and(eq(contacts.id, c.id), eq(contacts.userId, userId)));
        stats.saved += 1;
        continue;
      }

      // Only start exponential miss backoff when no Tier 3 source remains to try
      // and no connected address book lookup failed.
      const hasTier3 = Boolean(c.linkedinUrl?.trim() || c.xHandle?.trim());
      if (!hasTier3 && !(email && addressBookFailed)) {
        const nextMisses = (c.profileImageMisses ?? 0) + 1;
        await db
          .update(contacts)
          .set({
            profileImageCheckedAt: new Date(),
            profileImageMisses: nextMisses,
            profileImageDueAt: nextAvatarMissDue(nextMisses),
          })
          .where(and(eq(contacts.id, c.id), eq(contacts.userId, userId)));
      }
    } catch {
      // One contact failure must never stall the rest of the free sweep.
    }
  }

  stats.more = rows.length === batchSize;
  return stats;
}

/**
 * Users who still have contacts needing a free Tier 0–2 avatar check (backstop for dropped kicks).
 */
export async function usersWithFreeAvatarCandidates(limit = 25): Promise<string[]> {
  const db = await getDb();
  const hasFreeId = sql`(
    (${contacts.email} IS NOT NULL AND btrim(${contacts.email}) <> '')
    OR (${contacts.blueskyHandle} IS NOT NULL AND btrim(${contacts.blueskyHandle}) <> '')
    OR (${contacts.mastodonAcct} IS NOT NULL AND btrim(${contacts.mastodonAcct}) <> '')
    OR (${contacts.website} IS NOT NULL AND btrim(${contacts.website}) <> '')
  )`;
  const rows = await db
    .selectDistinct({ userId: contacts.userId })
    .from(contacts)
    .where(
      and(
        notTourExample(contacts.source),
        sql`${contacts.profileImageSource} IS DISTINCT FROM 'upload'`,
        or(
          sql`${storedKind} = 'remote'`,
          sql`${hasFreeId}
            AND ${storedKind} IN ('none', 'unusable')
            AND ${sharedAvatarUrlSql} IS NULL
            AND (
              (${contacts.profileImageDueAt} IS NOT NULL AND ${contacts.profileImageDueAt} <= now())
              OR (${contacts.profileImageDueAt} IS NULL AND (
                ${contacts.profileImageCheckedAt} IS NULL
                OR ${contacts.profileImageCheckedAt} < now() - interval '30 days'
              ))
            )`
        )
      )
    )
    .limit(limit);
  return rows.map((r) => r.userId);
}

/** Fire-and-forget internal kick for a user's free Tier 0–2 avatar sweep. */
export async function kickFreeAvatarSweep(userId: string, afterId?: string): Promise<void> {
  try {
    await internalFetch("/api/contacts/avatar-sweep", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(afterId ? { userId, afterId } : { userId }),
    });
  } catch (err) {
    reportError(err, { where: "job.avatar-sweep.kick", userId, level: "warning" });
  }
}
