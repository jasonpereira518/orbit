import { sql } from "drizzle-orm";
import { contacts } from "@/db/schema";
import { AVATAR_NO_VERSION, NO_PHOTO_PREFIX } from "@/lib/contact-avatar-url";
import { cursorTimeSql } from "@/lib/cursor";

/** A contact's LinkedIn URL must be on a linkedin.com host before it may show a shared photo. */
export const LINKEDIN_HOST_RE = "^(https?://)?([a-z0-9-]+\\.)*linkedin\\.com/";

/**
 * `sharedEmailKey` (`src/lib/shared-avatars.ts`) in SQL: sha256 hex of the lowercased, trimmed
 * address. JS refuses non-ASCII addresses, so the two agree on every key that can exist.
 */
export const emailAvatarKeySql = sql<string>`encode(sha256(convert_to(lower(btrim(${contacts.email})), 'UTF8')), 'hex')`;

/**
 * The shared (cross-user) photo for a contact row, or NULL. THE one rule every photo reader
 * uses: precedence is manual upload > LinkedIn pool > email pool > the contact's own photo, so
 * a contact whose `profile_image_source` is 'upload' never gets one; a blocked or "found
 * nothing" row never matches. Scalar subqueries (a primary-key lookup per row) rather than
 * JOINs so it drops into relational `extras`, raw SQL and plain selects alike without adding a
 * statement. `contacts.linkedin_slug` has no host check of its own, hence the regex on the
 * URL. Only an `https://` shared image is ever used (defence in depth: writers validate too).
 * Inner columns are literal `la.*` / `ea.*` so drizzle can never strip their qualifier.
 */
export const sharedAvatarUrlSql = sql<string | null>`(CASE WHEN ${contacts.profileImageSource} IS DISTINCT FROM 'upload' THEN coalesce((
  SELECT la.image_url FROM linkedin_avatars la
   WHERE la.slug = ${contacts.linkedinSlug}
     AND la.blocked_at IS NULL AND la.image_url LIKE 'https://%'
     AND ${contacts.linkedinUrl} ~* ${LINKEDIN_HOST_RE}
), CASE WHEN ${contacts.email} IS NOT NULL THEN (
  SELECT ea.image_url FROM email_avatars ea
   WHERE ea.email_hash = ${emailAvatarKeySql}
     AND ea.blocked_at IS NULL AND ea.image_url LIKE 'https://%'
) END) END)`;

/**
 * `clientContactAvatarUrl()` expressed in SQL, so list scans can return a browser-safe
 * avatar URL WITHOUT selecting `profile_image_url` itself.
 *
 * That column holds base64 up to 120 KB per contact when Blob storage is not configured.
 * Every hot path used to select it for every contact and then rewrite it to
 * `/api/avatars/{id}` server-side — the bytes crossed the wire from Postgres only to be
 * thrown away. Deciding it in Postgres keeps them there. Mirrors `isUnusableAvatarUrl`
 * and `clientContactAvatarUrl` in `src/lib/contact-avatar-url.ts`; keep the three in step.
 *
 * Server-only (imports drizzle); the pure helpers stay in `contact-avatar-url.ts`.
 *
 * The `NO_PHOTO_PREFIX` branch is the one that was missing. The negative-cache marker is not
 * a photo, and without that branch it fell through to the ELSE and was handed to the graph
 * and the dashboard as the src of an image element — a broken image where an initials
 * fallback belongs. `isUnusableAvatarUrl` has refused the marker since it shipped; this
 * mirror never learned it, which is precisely the drift the note above warns about. The
 * prefix is now interpolated from the same constant rather than restated here.
 *
 * The inline-photo branch is tested first, on an 11-character `substr`, so Postgres
 * decompresses only that prefix of a toasted base64 photo rather than all of it: every list,
 * dashboard and graph scan runs this per contact (LATENCY_PLAN DB-4). A data URL is never
 * blank and never the marker, so moving it first changes no result.
 */
export const clientAvatarUrlSql = sql<string | null>`coalesce(${sharedAvatarUrlSql}, CASE
  WHEN ${contacts.profileImageUrl} IS NULL THEN NULL
  WHEN substr(${contacts.profileImageUrl}, 1, 11) = 'data:image/' THEN '/api/avatars/' || ${contacts.id} || ${"?v=" + AVATAR_NO_VERSION}
  WHEN btrim(${contacts.profileImageUrl}) = '' THEN NULL
  WHEN ${contacts.profileImageUrl} LIKE ${NO_PHOTO_PREFIX + "%"} THEN NULL
  WHEN ${contacts.profileImageUrl} LIKE '%unavatar.io%'
    OR ${contacts.profileImageUrl} LIKE '%static.licdn.com/aero%' THEN NULL
  ELSE btrim(${contacts.profileImageUrl})
END)`;

/**
 * The columns the contacts list selects.
 *
 * Exported so `scripts/smoke-page-budgets.ts` can run the real projection and assert the
 * base64 column never leaves Postgres. `listContactsPage` itself calls `requireUserId()`,
 * so a smoke cannot invoke it directly — and an unguarded hot query is exactly how the
 * bare-column regression got in, on the one scan that matters most.
 */
export const contactsListSelection = {
  id: contacts.id,
  fullName: contacts.fullName,
  firstName: contacts.firstName,
  lastName: contacts.lastName,
  preferredName: contacts.preferredName,
  nameGuess: contacts.nameGuess,
  title: contacts.title,
  company: contacts.company,
  school: contacts.school,
  location: contacts.location,
  linkedinUrl: contacts.linkedinUrl,
  profileImageUrl: clientAvatarUrlSql,
  /**
   * Whether `/api/avatars/{id}` has any source to try for this contact.
   *
   * Computed in SQL so the list can opt a row into on-demand resolution without the
   * payload carrying the email address itself — the list has no other use for it.
   */
  canResolveAvatar: sql<boolean>`(
    (${contacts.linkedinUrl} IS NOT NULL AND btrim(${contacts.linkedinUrl}) <> '')
    OR (${contacts.email} IS NOT NULL AND btrim(${contacts.email}) <> '')
  )`,
  relationshipScore: contacts.relationshipScore,
  /** Only read for the "Example" chip on the guided tour’s seeded people. */
  source: contacts.source,
  closeness: contacts.closeness,
  closenessTier: contacts.closenessTier,
  priorityLevel: contacts.priorityLevel,
  nextFollowUpAt: contacts.nextFollowUpAt,
  lastInteractionAt: contacts.lastInteractionAt,
  sortKey: contacts.sortKey,
  /** For the page cursor only (`contactsCursorFor`). */
  updatedAtText: cursorTimeSql(contacts.updatedAt),
  lastInteractionAtText: cursorTimeSql(contacts.lastInteractionAt),
};
