/**
 * Offers that no longer stand: a later note took one back, or its date has passed.
 *
 * Each is closed with a status of its own rather than deleted or filtered out, so everything that
 * reads open offers stops suggesting it, and the profile still shows what happened with Reopen.
 *
 * Auth-free, like `contact-opportunities.ts`: every caller passes the user it has checked.
 */
import { and, desc, eq, gte, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { contactOpportunities, contacts, interactions, noteBatches, type NoteBatchResult, type OpportunityStatus } from "@/db/schema";
import { syncContactOpportunityMirrors } from "@/lib/contact-opportunities";
import { isoDay } from "@/lib/dates";
import { isSameOffer, mayTakeBack, offersTakenBack, saysAlready } from "@/lib/offer-takeback";
import { DEADLINE, OPEN_OPPORTUNITY_STATUSES, PROMISE_OVERDUE_DAYS, STARTS, isOpenOpportunityStatus, opportunityKindLabel } from "@/lib/opportunity-kinds";
import { reportAndContinue } from "@/lib/report-error";

type TakenBack = NonNullable<NoteBatchResult["takenBack"]>;

/** Over, by Orbit's reading or the person's word. Not `landed`, and not `dismissed`: that was never one. */
const ENDED: readonly OpportunityStatus[] = ["withdrawn", "expired", "passed"];
const isOpen = () => inArray(contactOpportunities.status, [...OPEN_OPPORTUNITY_STATUSES]);
const isOpenOrEnded = () => inArray(contactOpportunities.status, [...OPEN_OPPORTUNITY_STATUSES, ...ENDED]);

/** The offers are closed by now, so a failure here must not hide that from Undo, or stop the rest. */
const refreshMirrors = (userId: string, contactIds: string[]) =>
  syncContactOpportunityMirrors(userId, contactIds).catch(reportAndContinue({ where: "job.stale-offers.mirror", userId }, undefined));

/** What this person has offered, open or over, and the names a note may call them by. */
async function offersBy(userId: string, contactId: string) {
  const db = await getDb();
  const rows = await db
    .select({
      id: contactOpportunities.id,
      kind: contactOpportunities.kind,
      label: contactOpportunities.label,
      status: contactOpportunities.status,
      createdAt: contactOpportunities.createdAt,
      updatedAt: contactOpportunities.updatedAt,
      closedAt: contactOpportunities.closedAt,
      saidAt: interactions.interactionDate,
      name: contacts.fullName,
      preferredName: contacts.preferredName,
    })
    .from(contactOpportunities)
    .innerJoin(contacts, and(eq(contacts.id, contactOpportunities.contactId), eq(contacts.userId, userId)))
    .leftJoin(interactions, and(eq(interactions.id, contactOpportunities.sourceInteractionId), eq(interactions.userId, userId)))
    .where(and(eq(contactOpportunities.userId, userId), eq(contactOpportunities.contactId, contactId), isOpenOrEnded()));
  return { rows, names: rows.length ? [rows[0].name, rows[0].preferredName] : [] };
}

/** What a note takes back of these. Writing up March's coffee cannot undo what was offered in May. */
function takenBackBy(note: string, noteDate: Date, { rows, names }: Awaited<ReturnType<typeof offersBy>>) {
  const day = isoDay(noteDate);
  return offersTakenBack(note, rows.filter((row) => isoDay(new Date(row.saidAt ?? row.createdAt)) <= day), names);
}

/** Longer notes take nothing back (`mayTakeBack`), with room for blank space around one that does. */
const SHORT = 500;

/** This person's short notes, newest first, less one capture's own and any that Undo took back. */
async function shortNotesAbout(userId: string, contactId: string, { since, butBatchId }: { since?: Date; butBatchId?: string } = {}) {
  const db = await getDb();
  const rows = await db
    .select({ text: interactions.rawNotes, date: interactions.interactionDate, savedAt: interactions.createdAt })
    .from(interactions)
    .leftJoin(noteBatches, and(eq(noteBatches.id, interactions.noteBatchId), eq(noteBatches.userId, userId)))
    .where(
      and(
        eq(interactions.userId, userId),
        eq(interactions.contactId, contactId),
        sql`length(${interactions.rawNotes}) <= ${SHORT}`,
        since ? gte(interactions.createdAt, since) : undefined,
        or(isNull(interactions.direction), ne(interactions.direction, "out")),
        or(isNull(noteBatches.id), and(ne(noteBatches.status, "undone"), butBatchId ? ne(noteBatches.id, butBatchId) : undefined))
      )
    )
    .orderBy(desc(interactions.createdAt))
    .limit(50);
  return rows.map((row) => ({ ...row, text: row.text ?? "" }));
}

/**
 * Closes the open offers a note about this person takes back, and returns them for Undo.
 *
 * Words that were read before are not read twice. Fixing a typo, or pasting an old note again,
 * must not close an offer that was reopened or made again since: `edited` is what a note said until
 * now, once the new text is saved, and a note pasted again is known by the words it shares.
 */
export async function takeBackOffers(
  userId: string,
  input: { contactId: string; note: string | null | undefined; noteDate: Date; edited?: { from: string | null; savedAt: Date } }
): Promise<TakenBack> {
  // What an edited note no longer says, it no longer takes back.
  const from = input.edited?.from ?? "";
  if (input.edited) await giveBackOffers(userId, { ...input, note: from, savedAt: input.edited.savedAt });
  if (!input.note || !mayTakeBack(input.note)) return [];
  const known = await offersBy(userId, input.contactId);
  const news = takenBackBy(input.note, input.noteDate, known).filter((t) => isOpenOpportunityStatus(t.offer.status));
  if (!news.length || news.some((t) => saysAlready(from, t.said))) return [];
  const read = await shortNotesAbout(userId, input.contactId);
  const taken = news
    .filter(({ offer, said }) => !read.some((old) => old.savedAt < offer.updatedAt && saysAlready(old.text, said)))
    .map((t) => t.offer);
  if (!taken.length) return [];

  const db = await getDb();
  await db
    .update(contactOpportunities)
    // The database's clock, which also stamps the note: `giveBackOffers` compares the two.
    .set({ status: "withdrawn", closedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(contactOpportunities.userId, userId), inArray(contactOpportunities.id, taken.map((offer) => offer.id)), isOpen()));
  await refreshMirrors(userId, [input.contactId]);
  return taken.map((offer) => ({ id: offer.id, contactId: input.contactId, was: offer.status === "in_progress" ? "in_progress" : "open" }));
}

/**
 * For a note that is gone, deleted or undone: the offers it closed stand again. `taken` is what a
 * capture recorded, which knows the ones in progress.
 *
 * One closed before the note was saved is not its doing. Where a later note says the same, that
 * one has closed the offer now. What was said earlier does not count: the offer was open when this
 * note came, so the person had overruled it. And their decision since then stands.
 */
export async function giveBackOffers(
  userId: string,
  input: { contactId: string; note: string | null; noteDate: Date; savedAt: Date; batchId?: string; taken?: TakenBack }
): Promise<void> {
  const recorded = new Map((input.taken ?? []).map((offer) => [offer.id, offer.was]));
  if (!recorded.size && !(input.note && mayTakeBack(input.note))) return;
  const known = await offersBy(userId, input.contactId);
  const byNote = new Set(input.note ? takenBackBy(input.note, input.noteDate, known).map((t) => t.offer.id) : []);
  const closed = known.rows.filter(
    (row) => row.status === "withdrawn" && row.closedAt && row.closedAt >= input.savedAt && (byNote.has(row.id) || recorded.has(row.id))
  );
  if (!closed.length) return;
  const later = (await shortNotesAbout(userId, input.contactId, { since: input.savedAt, butBatchId: input.batchId })).reverse();

  const db = await getDb();
  for (const offer of closed) {
    const next = later.find((other) => takenBackBy(other.text, other.date, known).some((t) => t.offer.id === offer.id));
    const madeAgain = known.rows.some((row) => isOpenOpportunityStatus(row.status) && isSameOffer(row, offer));
    if (madeAgain && !next) continue;
    await db
      .update(contactOpportunities)
      .set(next ? { closedAt: next.savedAt } : { status: recorded.get(offer.id) ?? "open", closedAt: null, updatedAt: new Date() })
      .where(and(eq(contactOpportunities.userId, userId), eq(contactOpportunities.id, offer.id), eq(contactOpportunities.status, "withdrawn")));
  }
  await refreshMirrors(userId, [input.contactId]);
}

/**
 * Closes open offers whose date has passed, for every account, and returns how many. Hourly.
 *
 * A deadline ends an offer the day after it, and the day something starts never does. Any other
 * date gets `PROMISE_OVERDUE_DAYS`, while Radar asks about it. One marked in progress is in the person's hands, and so is one they have
 * touched since it ended: reopened, or added late by hand, it stays. One a capture read off an old
 * note (`item_hash`) is as past as its date, until somebody changes it.
 */
export async function closePassedOffers(now: Date, limit = 500): Promise<number> {
  const db = await getDb();
  const endsAt = sql`due_date + case
    when raw_date_phrase ~* ${STARTS} then null::interval
    when raw_date_phrase ~* ${DEADLINE} then interval '1 day'
    else ${`${PROMISE_OVERDUE_DAYS} days`}::interval end`;
  const at = sql`${now.toISOString()}::timestamptz`;
  const closed = rowsOf<{ user_id: string; contact_id: string }>(
    await db.execute(sql`
      update contact_opportunities
         set status = 'expired', closed_at = ${at}, updated_at = ${at}
       where status = 'open' and id in (
         select id from contact_opportunities
          where status = 'open' and ${endsAt} < ${at}
            and (updated_at < ${endsAt} or (item_hash is not null and updated_at = created_at))
          order by due_date
          limit ${limit}
       )
      returning user_id, contact_id
    `)
  );
  const contactsByUser = new Map<string, string[]>();
  for (const row of closed) contactsByUser.set(row.user_id, [...(contactsByUser.get(row.user_id) ?? []), row.contact_id]);
  for (const [userId, contactIds] of contactsByUser) await refreshMirrors(userId, contactIds);
  return closed.length;
}

const ENDED_HOW: Record<string, string> = { withdrawn: "taken back", expired: "expired", passed: "you passed on it" };

/**
 * What these people once offered and no longer do, newest first, a line each, less what has been
 * offered again. For chat, which can still find the note the offer was made in.
 */
export async function offersNoLongerStanding(
  userId: string,
  contactIds: readonly string[],
  limit = 30
): Promise<Array<{ contactId: string; line: string }>> {
  if (!contactIds.length) return [];
  const db = await getDb();
  const rows = await db
    .select({
      contactId: contactOpportunities.contactId,
      name: contacts.fullName,
      kind: contactOpportunities.kind,
      label: contactOpportunities.label,
      status: contactOpportunities.status,
      dueDate: contactOpportunities.dueDate,
      closedAt: contactOpportunities.closedAt,
    })
    .from(contactOpportunities)
    .innerJoin(contacts, and(eq(contacts.id, contactOpportunities.contactId), eq(contacts.userId, userId)))
    .where(
      and(
        eq(contactOpportunities.userId, userId),
        inArray(contactOpportunities.contactId, [...new Set(contactIds)]),
        isOpenOrEnded()
      )
    )
    .orderBy(sql`${contactOpportunities.closedAt} desc nulls last`, desc(contactOpportunities.createdAt));
  const standing = rows.filter((row) => isOpenOpportunityStatus(row.status));
  const over = rows.filter((row) => !isOpenOpportunityStatus(row.status) && !standing.some((open) => open.contactId === row.contactId && isSameOffer(open, row)));
  return over.slice(0, limit).map((row) => {
    const on = row.status === "expired" ? (row.dueDate ?? row.closedAt) : row.closedAt;
    return {
      contactId: row.contactId,
      line: `${row.name}: ${opportunityKindLabel(row.kind)} — ${row.label} (${ENDED_HOW[row.status]}${on ? ` ${isoDay(new Date(on))}` : ""})`,
    };
  });
}
