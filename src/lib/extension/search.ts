/** Contact lookup for the extension, and the columns every list of people in the panel shows. */
import { and, eq, ilike, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { contacts } from "@/db/schema";
import { sharedAvatarUrlSql } from "@/lib/contact-avatar-sql";
import type { ContactSearchResult } from "./contract";

const SEARCH_LIMIT = 10;

export const CONTACT_RESULT_COLUMNS = {
  id: contacts.id,
  fullName: contacts.fullName,
  company: contacts.company,
  title: contacts.title,
  // Only an absolute https photo is useful to the extension: it is a different
  // origin (so `/api/avatars/{id}` would not resolve) and the wire contract
  // requires https. Decided in SQL so an inline row's base64 — up to 120 KB per
  // contact — never crosses the wire just to be dropped here.
  photoUrl: sql<string | null>`coalesce(${sharedAvatarUrlSql}, CASE
    WHEN ${contacts.profileImageUrl} IS NULL
      OR btrim(${contacts.profileImageUrl}) = ''
      OR ${contacts.profileImageUrl} LIKE 'data:%'
      OR ${contacts.profileImageUrl} LIKE '%unavatar.io%'
      OR ${contacts.profileImageUrl} LIKE '%static.licdn.com/aero%'
      OR ${contacts.profileImageUrl} NOT LIKE 'https://%'
    THEN NULL
    ELSE btrim(${contacts.profileImageUrl})
  END)`,
};

/** By name, company or email. */
export async function keywordSearch(
  userId: string,
  q: string,
  limit = SEARCH_LIMIT
): Promise<ContactSearchResult[]> {
  const db = await getDb();
  const like = `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
  return db
    .select(CONTACT_RESULT_COLUMNS)
    .from(contacts)
    .where(
      and(
        eq(contacts.userId, userId),
        or(
          ilike(contacts.fullName, like),
          ilike(contacts.company, like),
          ilike(contacts.email, like)
        )
      )
    )
    .limit(limit);
}
