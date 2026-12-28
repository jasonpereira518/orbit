import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { appleConnections, gmailConnections, outlookConnections, userSettings } from "@/db/schema";

/**
 * Who the user is on their own calendars: every address of theirs Orbit knows (their account's,
 * and any mailbox or calendar they connected), and their name. A meeting often invites a second
 * address of theirs, and none of these is someone they met.
 */
export async function ownIdentity(userId: string): Promise<{ emails: string[]; name: string | null }> {
  const db = await getDb();
  const [settings, google, outlook, apple] = await Promise.all([
    db.query.userSettings.findFirst({
      where: eq(userSettings.userId, userId),
      columns: { email: true, firstName: true, lastName: true },
    }),
    db.query.gmailConnections.findMany({ where: eq(gmailConnections.userId, userId), columns: { emailAddress: true } }),
    db.query.outlookConnections.findMany({ where: eq(outlookConnections.userId, userId), columns: { emailAddress: true } }),
    db.query.appleConnections.findMany({ where: eq(appleConnections.userId, userId), columns: { emailAddress: true } }),
  ]);
  return {
    emails: [settings?.email, ...[...google, ...outlook, ...apple].map((c) => c.emailAddress)].filter(
      (address): address is string => Boolean(address)
    ),
    // A first name alone is other people's too.
    name: settings?.firstName && settings.lastName ? `${settings.firstName} ${settings.lastName}` : null,
  };
}
