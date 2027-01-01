import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { contacts } from "@/db/schema";
import { downloadAndPersistAvatar, isLinkedInProfilePhoto, isUnusableAvatarUrl } from "@/lib/contact-avatar";
import { sharedAvatarUrlSql } from "@/lib/contact-avatar-sql";
import { extensionRoute, preflight, SERVER_ERROR_WORDS } from "@/lib/extension/http";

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
  /** Optional explicit refresh flag: replaces non-upload photos with the latest LinkedIn image. */
  force: z.boolean().optional(),
});

type SyncAvatarsInput = z.infer<typeof syncAvatarsSchema>;
type SyncAvatarsResponse = { matched: number; saved: number };

const PERSIST_CONCURRENCY = 4;

/**
 * Per-account LinkedIn avatar sync from the Chrome extension (both passive browsing and the
 * explicit Connections Photo Harvester).
 *
 * Strictly scoped to the authenticated user's OWN contacts (`profile_image_source: 'extension'`).
 * Never writes into the cross-user `linkedin_avatars` pool, never overwrites manual uploads,
 * and never bumps `updated_at`.
 */
export const POST = extensionRoute<SyncAvatarsInput, SyncAvatarsResponse>({
  schema: syncAvatarsSchema,
  // Without `force` it can also be the panel's own sync, which fails in silence.
  shown: (input) => (input.force ? SERVER_ERROR_WORDS : null),
  handler: async ({ userId, input }) => {
    const valid = new Map<string, string>();
    for (const item of input.avatars) {
      if (!isLinkedInProfilePhoto(item.photoUrl)) continue;
      if (/[\s/?#]/.test(item.slug)) continue;
      if (!valid.has(item.slug)) valid.set(item.slug, item.photoUrl);
    }
    if (valid.size === 0) return { matched: 0, saved: 0 };

    const db = await getDb();
    const force = input.force === true;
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

    const targets: Array<{ id: string; photoUrl: string }> = [];
    for (const row of rows) {
      if (!row.slug) continue;
      const photoUrl = valid.get(row.slug);
      if (!photoUrl) continue;
      // Default mode leaves contacts that already show a usable own or shared-pool photo untouched.
      if (!force && (row.sharedUrl || !isUnusableAvatarUrl(row.profileImageUrl))) continue;
      targets.push({ id: row.id, photoUrl });
    }

    const matched = targets.length;
    let saved = 0;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(PERSIST_CONCURRENCY, targets.length) }, async () => {
      while (cursor < targets.length) {
        const item = targets[cursor++];
        if (!item) break;
        const persisted = await downloadAndPersistAvatar(item.id, item.photoUrl).catch(() => null);
        if (!persisted) continue;
        await db
          .update(contacts)
          .set({
            profileImageUrl: persisted,
            profileImageSource: "extension",
            profileImageCheckedAt: new Date(),
            profileImageMisses: 0,
            profileImageDueAt: null,
          })
          .where(and(eq(contacts.id, item.id), eq(contacts.userId, userId)));
        saved += 1;
      }
    });
    await Promise.all(workers);

    return { matched, saved };
  },
});

export const OPTIONS = preflight;
