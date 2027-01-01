/** Who each email is switched on for: an operator's saved choice, or the list's own. */
import { eq, sql } from "drizzle-orm";
import { getDb, runAtomicWrite } from "@/db";
import { siteSettings } from "@/db/schema";
import { adminActionInsert } from "@/lib/admin-audit";
import { UserFacingError } from "@/lib/errors";
import { MAIL_IDS, MAILS, type MailId, type MailMode } from "./catalogue";

const MODES: readonly MailMode[] = ["off", "operators", "everyone"];

/**
 * Not cached: an email that is stopped has to stop at the very next send. What is saved is only
 * JSON, so an id or a mode this code does not know is passed over.
 */
export async function getMailModes(): Promise<Record<MailId, MailMode>> {
  const db = await getDb();
  const [row] = await db
    .select({ mailModes: siteSettings.mailModes })
    .from(siteSettings)
    .where(eq(siteSettings.id, 1));
  return Object.fromEntries(
    MAIL_IDS.map((id) => {
      const saved = row?.mailModes?.[id];
      return [id, saved && MODES.includes(saved) ? saved : MAILS[id].mode];
    })
  ) as Record<MailId, MailMode>;
}

/** No auth of its own: the server action is the gate, as with the other site switches. */
export async function setMailMode(adminUserId: string, id: MailId, mode: MailMode): Promise<void> {
  if (MAILS[id].state !== "live") throw new UserFacingError("Only an email Orbit sends now has a switch");
  const from = (await getMailModes())[id];

  // Together or not at all. A mode saved without its audit row would be in force and look like
  // a failure, and trying again would log the new mode as what it was before.
  await runAtomicWrite(await getDb(), (tx) => [
    // One statement that merges one key, so two operators changing two emails at once
    // don't undo each other.
    tx
      .insert(siteSettings)
      .values({ id: 1, mailModes: { [id]: mode } })
      .onConflictDoUpdate({
        target: siteSettings.id,
        set: { mailModes: sql`coalesce(${siteSettings.mailModes}, '{}'::jsonb) || excluded.mail_modes` },
      }),
    adminActionInsert(tx, {
      adminUserId,
      action: "mail.mode",
      resourceType: "site_settings",
      resourceId: "1",
      detail: { mail: id, from, to: mode },
    }),
  ]);
}
