import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { contacts } from "@/db/schema";
import { downloadAndPersistAvatar, isLinkedInProfilePhoto, isUnusableAvatarUrl } from "@/lib/contact-avatar";
import { sharedAvatarUrlSql } from "@/lib/contact-avatar-sql";
import { extensionRoute, preflight } from "@/lib/extension/http";

export const dynamic = "force-dynamic";

const syncAvatarsSchema = z.object({
  avatars: z
    .array(
      z.object({
        slug: z.string().trim().min(1).max(200).transform((s) => s.toLowerCase()),
        photoUrl: z.string().trim().min(1).max(2000),
      })
    )
    .max(50),
});

type SyncAvatarsInput = z.infer<typeof syncAvatarsSchema>;
type SyncAvatarsResponse = { matched: number; saved: number };

/**
 * Passive per-account LinkedIn avatar sync from the Chrome extension.
 *
 * Strictly scoped to the authenticated user's OWN contacts (`profile_image_source: 'extension'`).
 * Never writes into the cross-user `linkedin_avatars` pool, never overwrites manual uploads,
 * and never bumps `updated_at`.
 */
export const POST = extensionRoute<SyncAvatarsInput, SyncAvatarsResponse>({
  schema: syncAvatarsSchema,
  handler: async ({ userId, input }) => {
    const valid = new Map<string, string>();
    for (const item of input.avatars) {
      if (!isLinkedInProfilePhoto(item.photoUrl)) continue;
      if (/[\s/?#]/.test(item.slug)) continue;
      if (!valid.has(item.slug)) valid.set(item.slug, item.photoUrl);
    }
    if (valid.size === 0) return { matched: 0, saved: 0 };

    const db = await getDb();
    const slugs = [...valid.keys()];
    const rows = await db
      .select({
        id: contacts.id,
        slug: contacts.linkedinSlug,
        profileImageUrl: contacts.profileImageUrl,
        profileImageSource: contacts.profileImageSource,
        sharedUrl: sharedAvatarUrlSql,
      })
      .from(contacts)
      .where(
        and(
          eq(contacts.userId, userId),
          inArray(contacts.linkedinSlug, slugs),
          sql`${contacts.profileImageSource} IS DISTINCT FROM 'upload'`
        )
      );

    let matched = 0;
    let saved = 0;
    for (const row of rows) {
      if (!row.slug) continue;
      const photoUrl = valid.get(row.slug);
      if (!photoUrl) continue;
      // Leave contacts that already show a usable own or shared-pool photo untouched.
      if (row.sharedUrl || !isUnusableAvatarUrl(row.profileImageUrl)) continue;
      matched += 1;

      const persisted = await downloadAndPersistAvatar(row.id, photoUrl).catch(() => null);
      if (!persisted) continue;

      await db
        .update(contacts)
        .set({
          profileImageUrl: persisted,
          profileImageSource: "extension",
          profileImageCheckedAt: new Date(),
        })
        .where(and(eq(contacts.id, row.id), eq(contacts.userId, userId)));
      saved += 1;
    }

    return { matched, saved };
  },
});

export function OPTIONS() {
  return preflight();
}
