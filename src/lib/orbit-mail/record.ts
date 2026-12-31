/**
 * What happened to each email Orbit sent, as kept in `orbit_emails`. A row is also the claim
 * on its email: whoever holds it is the only one who may send.
 */
import { and, count, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { getDb, isUniqueViolation } from "@/db";
import { orbitEmails } from "@/db/schema";
import { MAIL_IDS, MAILS, type MailId } from "@/lib/orbit-mail/catalogue";
import { readMailToken } from "@/lib/orbit-mail/links";

/** Longer than any run lives, so a claim this old belongs to one that died. */
const CLAIM_MS = 10 * 60 * 1000;
/**
 * Resend forgets a key after 24 hours, and a retry under it after that could be a second copy.
 * An hour less, because an email leaves a little after its claim. A refused email never left and
 * gets a new key, so this doesn't bind it.
 */
const RETRY_MS = 23 * 60 * 60 * 1000;
/** A run has the email in its hands. */
const CLAIMED: (typeof orbitEmails.$inferSelect)["status"][] = ["sending", "retrying"];

/** maybeSent: an earlier try may have gone out, so this one must keep its key and its row. */
export type MailClaim = { id: string; refusals: number; maybeSent: boolean } | "already_sent" | "in_hand" | "day_taken";

/** The index a statement ran into, as either driver reports it, cause included. */
function violatedIndex(err: unknown): string | undefined {
  if (!isUniqueViolation(err)) return undefined;
  const e = err as { constraint?: string; cause?: { constraint?: string } };
  return e.constraint ?? e.cause?.constraint;
}

/**
 * Takes one email for this run, in one statement, so two runs at once can't both have it.
 *
 * A refused email can be taken again at any age: how long it is still worth sending is for the
 * caller's list and `build` to say. An unclear one can be for 23 hours, and so can one whose run
 * died, except in group 1: there a lost email is better than a repeated one. The statement
 * decides from the row it has locked whether an earlier try may have gone out, and writes it down
 * as `retrying`, so that is still known if this run dies too. It also starts a refused email's 23
 * hours again, because they belong to its new key.
 *
 * The times are the caller's `now`, so every rule here is measured on one clock.
 */
export async function claimMail(c: {
  userId: string;
  mail: MailId;
  occasion: string;
  localDay: string;
  now: Date;
}): Promise<MailClaim> {
  const db = await getDb();
  const diedBefore = new Date(c.now.getTime() - CLAIM_MS);
  const retryAfter = new Date(c.now.getTime() - RETRY_MS);
  let claimed: { id: string; refusals: number; status: string } | undefined;
  try {
    [claimed] = await db
      .insert(orbitEmails)
      .values({
        userId: c.userId,
        mail: c.mail,
        mailGroup: MAILS[c.mail].group,
        occasion: c.occasion,
        localDay: c.localDay,
        createdAt: c.now,
        claimedAt: c.now,
      })
      .onConflictDoUpdate({
        target: [orbitEmails.userId, orbitEmails.mail, orbitEmails.occasion],
        set: {
          status: sql`CASE WHEN ${orbitEmails.status} = 'refused' THEN 'sending' ELSE 'retrying' END`,
          createdAt: sql`CASE WHEN ${orbitEmails.status} = 'refused' THEN excluded.created_at ELSE ${orbitEmails.createdAt} END`,
          claimedAt: sql`excluded.claimed_at`,
          localDay: sql`excluded.local_day`,
        },
        setWhere: or(
          eq(orbitEmails.status, "refused"),
          and(
            gt(orbitEmails.createdAt, retryAfter),
            or(
              eq(orbitEmails.status, "unclear"),
              and(ne(orbitEmails.mailGroup, 1), inArray(orbitEmails.status, CLAIMED), lt(orbitEmails.claimedAt, diedBefore))
            )
          )
        ),
      })
      .returning();
  } catch (err) {
    if (violatedIndex(err) === "orbit_emails_one_a_day_uidx") return "day_taken";
    throw err;
  }
  if (claimed) return { id: claimed.id, refusals: claimed.refusals, maybeSent: claimed.status === "retrying" };

  const [held] = await db
    .select({ status: orbitEmails.status, createdAt: orbitEmails.createdAt, claimedAt: orbitEmails.claimedAt })
    .from(orbitEmails)
    .where(and(eq(orbitEmails.userId, c.userId), eq(orbitEmails.mail, c.mail), eq(orbitEmails.occasion, c.occasion)));
  // Another run had it a moment ago and has let go of it since, so it is not sent and a later
  // run can try. "Already sent" would make the caller stop trying.
  if (!held) return "in_hand";
  // Refused only since the statement above looked, so another run has just let go of it.
  if (held.status === "refused") return "in_hand";
  if (CLAIMED.includes(held.status)) return held.claimedAt >= diedBefore ? "in_hand" : "already_sent";
  return held.status !== "sent" && held.createdAt > retryAfter ? "in_hand" : "already_sent";
}

export async function markSent(id: string, resendId: string | null, now: Date): Promise<void> {
  const db = await getDb();
  await db.update(orbitEmails).set({ status: "sent", resendId, sentAt: now }).where(eq(orbitEmails.id, id));
}

/**
 * Lets go of an email that can be tried again. A refused one gets a new key and gives the day
 * back; one that may have gone out does neither. A row that says `retrying` can't be marked
 * refused, whatever the caller believes: an earlier try may have gone out.
 */
export async function markFailed(id: string, refused: boolean): Promise<void> {
  const db = await getDb();
  await db
    .update(orbitEmails)
    .set(refused ? { status: "refused", refusals: sql`${orbitEmails.refusals} + 1` } : { status: "unclear" })
    .where(and(eq(orbitEmails.id, id), inArray(orbitEmails.status, refused ? ["sending"] : CLAIMED)));
}

/** Forgets an email that never reached Resend. A row that says `retrying` may have, so it stays. */
export async function dropClaim(id: string): Promise<void> {
  const db = await getDb();
  await db.delete(orbitEmails).where(and(eq(orbitEmails.id, id), eq(orbitEmails.status, "sending")));
}

/** How long after sending a return still counts as the email's doing. */
const CAME_BACK_WINDOW_MS = 24 * 60 * 60 * 1000;

const DELIVERY_COLUMN = {
  delivered: "deliveredAt",
  bounced: "bouncedAt",
  complained: "complainedAt",
} as const;

/**
 * Stamps what Resend reports about one email, and returns how many rows carry its id. The
 * earliest time wins, so a redelivered or out-of-order event can't move it.
 */
export async function noteDelivery(
  resendId: string,
  what: keyof typeof DELIVERY_COLUMN,
  at: Date
): Promise<number> {
  const key = DELIVERY_COLUMN[what];
  const column = orbitEmails[key];
  const stamp = at.toISOString();
  const db = await getDb();
  const rows = await db
    .update(orbitEmails)
    .set({ [key]: sql`least(coalesce(${column}, ${stamp}::timestamptz), ${stamp}::timestamptz)` })
    .where(eq(orbitEmails.resendId, resendId))
    .returning();
  return rows.length;
}

/**
 * Marks that an email was turned off from: the account's latest one of that kind that was sent,
 * since the link itself doesn't say which it came in. One already marked stays as it is, so a
 * second click counts nothing and never moves on to an older email.
 */
export async function noteTurnedOff(userId: string, mail: MailId, now: Date = new Date()): Promise<void> {
  const db = await getDb();
  const latest = db
    .select({ id: orbitEmails.id })
    .from(orbitEmails)
    .where(and(eq(orbitEmails.userId, userId), eq(orbitEmails.mail, mail), isNotNull(orbitEmails.sentAt)))
    .orderBy(desc(orbitEmails.sentAt))
    .limit(1);
  await db
    .update(orbitEmails)
    .set({ turnedOffAt: now })
    .where(and(inArray(orbitEmails.id, latest), isNull(orbitEmails.turnedOffAt)));
}

/**
 * Marks that the person an email was sent to is back in Orbit through one of its links, and
 * returns whether this call did the marking. One UPDATE holds every rule, so two tabs at once
 * can't both count. An email that was never sent has no `sent_at`, so it matches nothing.
 */
export async function noteCameBack(token: string, userId: string, now: Date = new Date()): Promise<boolean> {
  const rowId = readMailToken(token);
  if (!rowId) return false;
  const db = await getDb();
  const rows = await db
    .update(orbitEmails)
    .set({ cameBackAt: now })
    .where(
      and(
        eq(orbitEmails.id, rowId),
        eq(orbitEmails.userId, userId),
        gte(orbitEmails.sentAt, new Date(now.getTime() - CAME_BACK_WINDOW_MS)),
        isNull(orbitEmails.cameBackAt)
      )
    )
    .returning();
  return rows.length > 0;
}

export type MailCounts = { sent: number; delivered: number; cameBack: number; turnedOff: number; bounced: number };

const COUNTED_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * What became of the emails sent in the last 30 days, each kind on its own. A row counts by when
 * its email was sent, so each of the other numbers is a part of `sent`.
 */
export async function mailCounts(now: Date = new Date()): Promise<Record<MailId, MailCounts>> {
  const db = await getDb();
  const rows = await db
    .select({
      mail: orbitEmails.mail,
      sent: count(),
      delivered: count(orbitEmails.deliveredAt),
      cameBack: count(orbitEmails.cameBackAt),
      turnedOff: count(orbitEmails.turnedOffAt),
      bounced: count(orbitEmails.bouncedAt),
    })
    .from(orbitEmails)
    .where(gte(orbitEmails.sentAt, new Date(now.getTime() - COUNTED_MS)))
    .groupBy(orbitEmails.mail);
  const found = new Map(rows.map(({ mail, ...counts }) => [mail, counts]));
  const none: MailCounts = { sent: 0, delivered: 0, cameBack: 0, turnedOff: 0, bounced: 0 };
  return Object.fromEntries(MAIL_IDS.map((id) => [id, found.get(id) ?? none])) as Record<MailId, MailCounts>;
}
