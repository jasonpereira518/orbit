import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  contactIdentities,
  emailSends,
  gmailConnections,
  interactions,
  outreachCampaigns,
  outreachMessages,
  outreachProspects,
  type ProviderSyncCursor,
} from "@/db/schema";
import {
  emailEventsFrom,
  normalizeEmail,
} from "@/lib/email-activity";
import "@/lib/email/origin-registrations";
import { originHooks } from "@/lib/email/origins";
import { outreachInteractionExternalId } from "@/lib/outreach-types";
import {
  type fetchGmailHeaders,
  fetchGmailHeadersBatched,
  getValidAccessToken,
  listGmailMessagePage,
} from "@/lib/gmail";
import {
  finalizeIngest,
  ingestEvents,
  openIngestContext,
  type NetworkEvent,
} from "@/lib/ingest/events";

export const EMAIL_ACTIVITY_SOURCE = "gmail_activity";

/** Messages pulled per pass. One page of ids, then one metadata fetch each. */
export const EMAIL_ACTIVITY_PAGE_SIZE = 100;

/**
 * How far back a first sync reaches.
 *
 * A mailbox goes back years, and importing all of it would rewrite every contact's
 * last-touch date in one pass — turning the dormancy queue inside out on the strength of a
 * conversation from 2019. Ninety days is the window in which "when did we last speak"
 * changes any decision the app makes.
 */
export const EMAIL_ACTIVITY_FIRST_SYNC_DAYS = 90;

export type EmailActivityDeps = {
  getAccessToken: typeof getValidAccessToken;
  listPage: typeof listGmailMessagePage;
  fetchHeaders: typeof fetchGmailHeaders;
};

const DEFAULT_DEPS: EmailActivityDeps = {
  getAccessToken: getValidAccessToken,
  listPage: listGmailMessagePage,
  fetchHeaders: fetchGmailHeadersBatched,
};

export type EmailActivityStats = {
  fetched: number;
  matched: number;
  interactionsLogged: number;
  contactsCreated: number;
};

/**
 * Gmail's search query for one pass.
 *
 * `-in:chats` because Hangouts/Chat messages surface through the same API and are not mail.
 * `-category:promotions -category:social` drops the two buckets that are mass mail by
 * definition; the automated-sender filter in `email-activity.ts` catches the rest, and it is
 * the one that is visible and tested. Anchored on a date rather than a history id so a
 * connection that has been idle for months resumes with a bounded window instead of
 * replaying everything since it was last seen.
 */
export function buildActivityQuery(since: Date): string {
  const epochSeconds = Math.floor(since.getTime() / 1000);
  return `after:${epochSeconds} -in:chats -category:promotions -category:social`;
}

/**
 * Every address the network already knows, and every address the user sends from.
 *
 * Read from `contact_identities` rather than `contacts.email`, because that table is the
 * identity of record: it holds the secondary addresses a merge folded in, which is exactly
 * where a real thread tends to come from.
 */
async function loadAddressSets(userId: string, selfEmail: string) {
  const db = await getDb();
  const rows = await db.query.contactIdentities.findMany({
    where: and(
      eq(contactIdentities.userId, userId),
      inArray(contactIdentities.kind, ["email"])
    ),
    columns: { value: true },
  });

  const knownEmails = new Set<string>();
  for (const row of rows) {
    const email = normalizeEmail(row.value);
    if (email) knownEmails.add(email);
  }

  const selfEmails = new Set<string>();
  const self = normalizeEmail(selfEmail);
  if (self) selfEmails.add(self);
  // The user's own address must never count as a contact, even if some import once wrote it
  // as one — that would log every sent message as a conversation with yourself.
  for (const address of selfEmails) knownEmails.delete(address);

  return { knownEmails, selfEmails };
}

/**
 * Notes who already has each email on their timeline because Orbit sent it: the outbox and
 * campaigns log their own sends under their own ids, so without this the mailbox pass logged
 * them a second time. Read from the timeline rows, not the send, which still names a contact
 * merged away since.
 */
async function markSentByOrbit(userId: string, events: NetworkEvent[]): Promise<NetworkEvent[]> {
  const db = await getDb();
  const gmailId = (event: NetworkEvent) => event.externalIdBase.replace(/^gmail:/, "");
  const gmailIds = events.map(gmailId);
  const [sends, campaignMail] = await Promise.all([
    db.query.emailSends.findMany({
      where: and(eq(emailSends.userId, userId), inArray(emailSends.providerMessageId, gmailIds)),
      columns: { id: true, origin: true, originRef: true, idempotencyKey: true, contactIds: true, providerMessageId: true },
    }),
    db
      .select({ id: outreachMessages.id, deliveryId: outreachMessages.deliveryId })
      .from(outreachMessages)
      .innerJoin(outreachProspects, eq(outreachProspects.id, outreachMessages.prospectId))
      .innerJoin(outreachCampaigns, eq(outreachCampaigns.id, outreachProspects.campaignId))
      .where(and(eq(outreachCampaigns.userId, userId), inArray(outreachMessages.deliveryId, gmailIds))),
  ]);
  const sentAs = new Map<string, string | null>([
    ...sends.flatMap((send) =>
      send.contactIds.map((id) => [originHooks(send.origin).interactionExternalId(send, id), send.providerMessageId] as const)
    ),
    ...campaignMail.map((m) => [outreachInteractionExternalId(m.id), m.deliveryId] as const),
  ]);
  if (sentAs.size === 0) return events;
  const logged = await db.query.interactions.findMany({
    where: and(eq(interactions.userId, userId), inArray(interactions.externalId, [...sentAs.keys()])),
    columns: { externalId: true, contactId: true },
  });
  return events.map((event) => ({
    ...event,
    loggedFor: logged.flatMap((row) =>
      row.contactId && sentAs.get(row.externalId ?? "") === gmailId(event) ? [row.contactId] : []
    ),
  }));
}

/**
 * Record one pass of email activity for a connected mailbox.
 *
 * Deliberately records activity ONLY against people already in the network
 * (`createsContacts: false`). A mailbox holds every newsletter and recruiter blast the user
 * has ever received; a sync that created contacts would fill the network with strangers and,
 * on a metered plan, charge for them.
 *
 * `matchConfidence: 0.95` is the "Same email" tier in `duplicates.ts`, and nothing below it
 * is allowed to match. The calendar path can afford fuzzier matching because an attendee
 * list is curated; a mailbox is not, and folding "sarah@" into the wrong Sarah by name
 * writes a conversation onto someone who never had it.
 *
 * Note the ceiling: the highest confidence any matcher produces is 0.98, so a threshold of 1
 * silently matches NOTHING — the sync runs, reports messages fetched, and records nothing at
 * all. That is what this was set to first, and only the smoke test noticed.
 */
export async function syncEmailActivity(
  userId: string,
  options: { selfEmail: string; since: Date; pageToken?: string | null },
  deps: Partial<EmailActivityDeps> = {}
): Promise<EmailActivityStats & { nextPageToken: string | null; searched: boolean }> {
  const d = { ...DEFAULT_DEPS, ...deps };
  const stats: EmailActivityStats = {
    fetched: 0,
    matched: 0,
    interactionsLogged: 0,
    contactsCreated: 0,
  };

  const { knownEmails, selfEmails } = await loadAddressSets(userId, options.selfEmail);
  // Nothing in the network has an email address, so nothing can match. Skipped before the
  // provider call rather than after it: the request would be answered and thrown away.
  if (knownEmails.size === 0) return { ...stats, nextPageToken: null, searched: false };

  const accessToken = await d.getAccessToken(userId);
  const page = await d.listPage(accessToken, {
    query: buildActivityQuery(options.since),
    pageToken: options.pageToken ?? null,
    maxResults: EMAIL_ACTIVITY_PAGE_SIZE,
  });
  if (page.messages.length === 0) {
    return { ...stats, nextPageToken: page.nextPageToken, searched: true };
  }

  const headers = await d.fetchHeaders(accessToken, page.messages);
  stats.fetched = headers.length;

  const events = emailEventsFrom({
    headers: headers,
    selfEmails,
    knownEmails,
  });
  stats.matched = events.length;
  if (events.length === 0) {
    return { ...stats, nextPageToken: page.nextPageToken, searched: true };
  }

  const ctx = await openIngestContext(userId, {
    source: EMAIL_ACTIVITY_SOURCE,
    createsContacts: false,
    matchConfidence: 0.95,
  });
  const ingested = await ingestEvents(ctx, await markSentByOrbit(userId, events));
  await finalizeIngest(ctx);

  stats.interactionsLogged = ingested.interactionsLogged;
  stats.contactsCreated = ingested.contactsCreated;
  return { ...stats, nextPageToken: page.nextPageToken, searched: true };
}

/**
 * When this connection's mailbox pass should resume from.
 *
 * Its own cursor key, NOT `last_synced_at`: the calendar/contacts lane stamps that column
 * before the mailbox pass runs, so reading it here gave "now" and the pass searched an empty
 * window every time — Email activity was on and never logged a thing.
 */
export async function emailActivitySince(userId: string): Promise<Date> {
  const db = await getDb();
  const conn = await db.query.gmailConnections.findFirst({
    where: eq(gmailConnections.userId, userId),
    columns: { syncCursor: true },
  });
  const firstWindow = new Date(
    Date.now() - EMAIL_ACTIVITY_FIRST_SYNC_DAYS * 24 * 60 * 60 * 1000
  );
  const raw = conn?.syncCursor?.mailboxSyncedAt;
  const at = raw ? new Date(raw) : null;
  if (!at || Number.isNaN(at.getTime())) return firstWindow;
  // Never reach further back than the first-sync window, however long the connection has
  // been idle: a mailbox that has not synced since last year should not replay a year.
  return at > firstWindow ? at : firstWindow;
}

/** Merges into the connection's cursor; the calendar and contacts keys stay. */
async function patchMailboxCursor(
  userId: string,
  patch: Pick<ProviderSyncCursor, "mailboxSyncedAt" | "mailboxPage">
): Promise<void> {
  const db = await getDb();
  await db.execute(sql`
    UPDATE gmail_connections
       SET sync_cursor = COALESCE(sync_cursor, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb
     WHERE user_id = ${userId}
  `);
}

/** Record that a mailbox pass starting at `at` read every page. */
export async function markEmailActivitySynced(userId: string, at: Date): Promise<void> {
  await patchMailboxCursor(userId, { mailboxSyncedAt: at.toISOString(), mailboxPage: null });
}

/** Pages of 100 message ids one mailbox pass reads before leaving the rest to the next tick. */
const MAILBOX_MAX_PAGES = 5;

/**
 * One tick's worth of a mailbox: up to `MAILBOX_MAX_PAGES`, picking up where the last tick
 * stopped. A first sync reaches back 90 days, which is more pages than one tick may read.
 *
 * The watermark moves only when the last page has been read. Gmail lists newest first, so moving
 * it early skipped the OLDEST mail for good. It does not move for an account with no email
 * address in its network either: nothing was searched, and the mail is still to be read once
 * there is someone to match.
 */
export async function runMailboxPass(
  userId: string,
  selfEmail: string,
  deps: Partial<EmailActivityDeps> = {}
): Promise<{ interactionsLogged: number; searched: boolean }> {
  const db = await getDb();
  const conn = await db.query.gmailConnections.findFirst({
    where: eq(gmailConnections.userId, userId),
    columns: { syncCursor: true },
  });
  const resumed = conn?.syncCursor?.mailboxPage ?? null;
  // Taken BEFORE the reads: mail that lands while the pass runs is then picked up next time.
  const startedAt = resumed ? new Date(resumed.startedAt) : new Date();
  const since = resumed ? new Date(resumed.since) : await emailActivitySince(userId);
  // A page token only means anything with the query that produced it, so `since` travels along.
  const position = (pageToken: string) => ({
    mailboxPage: { since: since.toISOString(), startedAt: startedAt.toISOString(), pageToken },
  });

  let pageToken = resumed?.pageToken ?? null;
  let interactionsLogged = 0;
  for (let page = 0; page < MAILBOX_MAX_PAGES; page++) {
    let result;
    try {
      result = await syncEmailActivity(userId, { selfEmail, since, pageToken }, deps);
    } catch (err) {
      // Keep the pages already read. But a saved token that fails on its first use may have
      // expired, and would fail every pass from here on: start that window over instead.
      if (page > 0 && pageToken) await patchMailboxCursor(userId, position(pageToken));
      else if (resumed) await patchMailboxCursor(userId, { mailboxPage: null });
      throw err;
    }
    if (!result.searched) return { interactionsLogged, searched: false };
    interactionsLogged += result.interactionsLogged;
    pageToken = result.nextPageToken;
    if (!pageToken) {
      await markEmailActivitySynced(userId, startedAt);
      return { interactionsLogged, searched: true };
    }
  }
  if (pageToken) await patchMailboxCursor(userId, position(pageToken));
  return { interactionsLogged, searched: true };
}
