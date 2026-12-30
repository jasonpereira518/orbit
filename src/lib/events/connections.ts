/**
 * Storing and scheduling the Luma / Eventbrite connections.
 *
 * ## Why this does not just add an entry to `PROVIDER_TABLES`
 *
 * `src/lib/provider-connections.ts` says a third provider is "a new table plus one entry in
 * `PROVIDER_TABLES`". That presumes byte-identity with the Gmail/Outlook tables, and this one
 * is not: `claimDueConnections` hard-codes `RETURNING ... email_address ...` and its
 * `ClaimedConnection` type requires `emailAddress: string`. An event connection has no email
 * address, and it does have `provider` / `auth_kind` / `api_key_encrypted` that those rows
 * do not.
 *
 * Widening the shared claim to carry a nullable email and three extra columns would make
 * every Gmail sync pay for fields it never reads, so this is a sibling instead — but it
 * IMPORTS the lease term, the failure ceiling and the backoff curve rather than restating
 * them. Those three are the parts that must not drift; the SQL around them can differ.
 *
 * No `next/*` imports — the sync scheduler and smoke scripts both load this.
 */
import { sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { encrypt } from "@/lib/crypto";
import { track } from "@/lib/product-events";
import { eventId } from "@/lib/product-event-ids";
import { decryptAndRewrap } from "@/lib/crypto-rewrap";
import {
  MAX_SYNC_FAILURES,
  SYNC_LEASE_MS,
  backoffMs,
} from "@/lib/provider-connections";
import { eventProviderConnections, type EventProviderSyncCursor } from "@/db/schema";
import type {
  EventConnectionAuthKind,
  EventConnectionProvider,
} from "@/lib/events/types";

/** Matches the Gmail/Outlook cadence. The QStash schedule runs every 15 minutes anyway. */
export const EVENT_SYNC_INTERVAL_MS = 30 * 60 * 1000;

export type ClaimedEventConnection = {
  id: string;
  userId: string;
  provider: EventConnectionProvider;
  authKind: EventConnectionAuthKind;
  accountRef: string | null;
  /** Already decrypted. Null means the row is unusable and the caller must flag reauth. */
  secret: string | null;
  cursor: EventProviderSyncCursor | null;
  syncFailures: number;
};

type ClaimRow = {
  id: string;
  user_id: string;
  provider: EventConnectionProvider;
  auth_kind: EventConnectionAuthKind;
  account_ref: string | null;
  api_key_encrypted: string | null;
  access_token_encrypted: string | null;
  sync_cursor: unknown;
  sync_failures: number | string;
};

function parseCursor(raw: unknown): EventProviderSyncCursor | null {
  if (!raw) return null;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as EventProviderSyncCursor;
    } catch {
      return null;
    }
  }
  return raw;
}

/**
 * Claim due connections under a lease.
 *
 * The `sync_started_at < leaseCutoff` half is load-bearing and copied deliberately: without
 * it, `sync_status = 'syncing'` latches forever the first time an invocation is killed
 * mid-run, and the connection is never swept again.
 */
export async function claimDueEventConnections(
  limit: number,
  now: Date = new Date()
): Promise<ClaimedEventConnection[]> {
  const db = await getDb();
  const leaseCutoff = new Date(now.getTime() - SYNC_LEASE_MS);

  const claimed = await db.execute(sql`
    UPDATE event_provider_connections
       SET sync_status = 'syncing', sync_started_at = ${now}, updated_at = ${now}
     WHERE id IN (
       SELECT id FROM event_provider_connections
        WHERE status = 'active'
          AND next_sync_at IS NOT NULL
          AND next_sync_at <= ${now}
          AND (sync_status IS DISTINCT FROM 'syncing' OR sync_started_at < ${leaseCutoff})
        ORDER BY next_sync_at
        LIMIT ${limit}
     )
    RETURNING id, user_id, provider, auth_kind, account_ref,
              api_key_encrypted, access_token_encrypted, sync_cursor, sync_failures
  `);

  // Re-encrypts a legacy or previous-secret ciphertext on the way past (audit L-06).
  return Promise.all(rowsOf<ClaimRow>(claimed).map(async (row) => ({
    id: row.id,
    userId: row.user_id,
    provider: row.provider,
    authKind: row.auth_kind,
    accountRef: row.account_ref,
    secret: await decryptAndRewrap(
      row.auth_kind === "api_key" ? row.api_key_encrypted : row.access_token_encrypted,
      {
        table: eventProviderConnections,
        column:
          row.auth_kind === "api_key"
            ? eventProviderConnections.apiKeyEncrypted
            : eventProviderConnections.accessTokenEncrypted,
        idColumn: eventProviderConnections.id,
        id: row.id,
      }
    ),
    cursor: parseCursor(row.sync_cursor),
    syncFailures: Number(row.sync_failures ?? 0),
  })));
}

export type EventSyncOutcome =
  | {
      ok: true;
      cursor: EventProviderSyncCursor | null;
      /**
       * When to run again, for a source that knows it is mid-listing.
       *
       * The mailbox scan walks a year of mail 100 messages at a time; at the standard
       * half-hour cadence that backlog would take days. Passing `now` means "immediately",
       * the same lever `syncGoogleCalendar` pulls when it stops mid-chain.
       */
      nextSyncAt?: Date;
    }
  | { ok: false; error: string; retryable: boolean };

/** Record one run's result and schedule (or disarm) the next. Mirrors `markSyncResult`. */
export async function markEventSyncResult(
  id: string,
  outcome: EventSyncOutcome,
  now: Date = new Date()
): Promise<void> {
  const db = await getDb();

  if (outcome.ok) {
    await db.execute(sql`
      UPDATE event_provider_connections
         SET sync_status = 'idle',
             sync_started_at = NULL,
             sync_error = NULL,
             sync_failures = 0,
             sync_cursor = ${outcome.cursor === null ? null : JSON.stringify(outcome.cursor)}::jsonb,
             next_sync_at = ${outcome.nextSyncAt ?? new Date(now.getTime() + EVENT_SYNC_INTERVAL_MS)},
             last_synced_at = ${now},
             updated_at = ${now}
       WHERE id = ${id}
    `);
    return;
  }

  // Truncated like every other error column here: a provider can return a whole HTML page.
  const message = outcome.error.slice(0, 500);
  if (!outcome.retryable) {
    await disarmEventSync(id, message, now);
    await trackEventSyncGaveUp(id, message, now);
    return;
  }

  // Read-modify-write on a row this run holds the lease for, so the increment cannot race.
  const current = rowsOf<{ sync_failures: number }>(
    await db.execute(sql`SELECT sync_failures FROM event_provider_connections WHERE id = ${id}`)
  )[0];
  const failures = Number(current?.sync_failures ?? 0) + 1;

  if (failures >= MAX_SYNC_FAILURES) {
    await disarmEventSync(id, message, now, failures);
    await trackEventSyncGaveUp(id, message, now, failures);
    return;
  }

  await db.execute(sql`
    UPDATE event_provider_connections
       SET sync_status = 'error',
           sync_started_at = NULL,
           sync_error = ${message},
           sync_failures = ${failures},
           next_sync_at = ${new Date(now.getTime() + backoffMs(failures))},
           updated_at = ${now}
     WHERE id = ${id}
  `);
}

/** A closed set of codes from an error message: the text itself never reaches an event. */
function eventSyncErrorKind(message: string): string {
  if (/reauth|unauthori[sz]ed|forbidden|invalid.*(key|token)|\b40[13]\b/i.test(message)) return "reauth_required";
  if (/fetch failed|econnreset|econnrefused|enotfound|network|timed? ?out|socket hang up/i.test(message)) return "network";
  return "unexpected";
}

/**
 * `sync_failed` for Luma, Eventbrite and the event iCal feeds: the sync has stopped for good,
 * either a dead grant (disarmed at once) or the failure that spends the last retry. A run
 * that fails and recovers records nothing, the same rule as the calendar connections. One per
 * connection per day and failure count. Never throws: a telemetry write must not undo the
 * disarm it follows.
 */
async function trackEventSyncGaveUp(id: string, message: string, now: Date, failures = MAX_SYNC_FAILURES): Promise<void> {
  try {
    const db = await getDb();
    const row = rowsOf<{ user_id: string; provider: string }>(
      await db.execute(sql`SELECT user_id, provider FROM event_provider_connections WHERE id = ${id}`)
    )[0];
    if (!row) return;
    const provider = row.provider.startsWith("eventbrite") ? "eventbrite" : row.provider.startsWith("luma") ? "luma" : "ics_feed";
    track(
      "sync_failed",
      { provider, error_kind: eventSyncErrorKind(message) },
      {
        userId: row.user_id,
        actor: "system",
        surface: "cron",
        id: eventId("sync_failed", id, String(failures), now.toISOString().slice(0, 10)),
      }
    );
  } catch {
    // Telemetry only.
  }
}

/**
 * Stop sweeping this connection.
 *
 * `next_sync_at = NULL` is the whole mechanism — the claim predicate requires it to be
 * non-null, so a disarmed row is invisible to the scheduler until reconnecting re-arms it.
 * An auth failure also flips `status` so the UI can say "reconnect" rather than "we gave up".
 */
export async function disarmEventSync(
  id: string,
  error: string,
  now: Date = new Date(),
  failures?: number
): Promise<void> {
  const db = await getDb();
  await db.execute(sql`
    UPDATE event_provider_connections
       SET sync_status = 'error',
           sync_started_at = NULL,
           sync_error = ${error.slice(0, 500)},
           sync_failures = ${failures ?? MAX_SYNC_FAILURES},
           next_sync_at = NULL,
           updated_at = ${now}
     WHERE id = ${id}
  `);
}

export async function markNeedsReauth(id: string, error: string): Promise<void> {
  const db = await getDb();
  await db.execute(sql`
    UPDATE event_provider_connections
       SET status = 'needs_reauth', sync_status = 'error', sync_started_at = NULL,
           sync_error = ${error.slice(0, 500)}, next_sync_at = NULL, updated_at = now()
     WHERE id = ${id}
  `);
}

export type EventConnectionSummary = {
  id: string;
  provider: EventConnectionProvider;
  label: string | null;
  status: "active" | "needs_reauth";
  lastSyncedAt: Date | null;
  syncError: string | null;
};

export async function listEventConnections(userId: string): Promise<EventConnectionSummary[]> {
  const db = await getDb();
  const rows = rowsOf<{
    id: string;
    provider: EventConnectionProvider;
    label: string | null;
    status: "active" | "needs_reauth";
    last_synced_at: string | Date | null;
    sync_error: string | null;
  }>(
    await db.execute(sql`
      SELECT id, provider, label, status, last_synced_at, sync_error
        FROM event_provider_connections
       WHERE user_id = ${userId}
       ORDER BY provider
    `)
  );
  return rows.map((r) => ({
    id: r.id,
    provider: r.provider,
    label: r.label,
    status: r.status,
    lastSyncedAt: r.last_synced_at ? new Date(r.last_synced_at) : null,
    syncError: r.sync_error,
  }));
}

/**
 * Create or replace a connection.
 *
 * `next_sync_at = now()` on every upsert is what re-arms a connection that had been disarmed:
 * reconnecting is the one action that says "this credential is good again", so it must clear
 * the failure count and put the row back in front of the scheduler.
 */
export async function upsertEventConnection(
  userId: string,
  input: {
    provider: EventConnectionProvider;
    authKind: EventConnectionAuthKind;
    secret: string;
    refreshToken?: string | null;
    tokenExpiresAt?: Date | null;
    scopes?: string | null;
    label?: string | null;
    accountRef?: string | null;
  }
): Promise<void> {
  const db = await getDb();
  const encrypted = encrypt(input.secret);
  const apiKey = input.authKind === "api_key" ? encrypted : null;
  const accessToken = input.authKind === "oauth" ? encrypted : null;
  const refresh = input.refreshToken ? encrypt(input.refreshToken) : null;

  await db.execute(sql`
    INSERT INTO event_provider_connections
      (user_id, provider, auth_kind, label, account_ref, api_key_encrypted,
       access_token_encrypted, refresh_token_encrypted, token_expires_at, scopes,
       status, next_sync_at, sync_failures)
    VALUES
      (${userId}, ${input.provider}, ${input.authKind}, ${input.label ?? null},
       ${input.accountRef ?? null}, ${apiKey}, ${accessToken}, ${refresh},
       ${input.tokenExpiresAt ?? null}, ${input.scopes ?? null}, 'active', now(), 0)
    ON CONFLICT (user_id, provider) DO UPDATE SET
      auth_kind = excluded.auth_kind,
      label = COALESCE(excluded.label, event_provider_connections.label),
      account_ref = COALESCE(excluded.account_ref, event_provider_connections.account_ref),
      api_key_encrypted = excluded.api_key_encrypted,
      access_token_encrypted = excluded.access_token_encrypted,
      refresh_token_encrypted = COALESCE(excluded.refresh_token_encrypted,
                                         event_provider_connections.refresh_token_encrypted),
      token_expires_at = excluded.token_expires_at,
      scopes = COALESCE(excluded.scopes, event_provider_connections.scopes),
      status = 'active',
      sync_status = NULL,
      sync_error = NULL,
      sync_failures = 0,
      next_sync_at = now(),
      updated_at = now()
  `);
}

/**
 * Does this user have a Google grant the mailbox scan could ride on?
 *
 * The scan never asks for a new scope. It reuses the `gmail.readonly` grant already made for
 * calendar and contact history, which is why the opt-in switch needs to know whether that
 * grant exists before it offers itself at all.
 */
export async function findGmailGrant(
  userId: string
): Promise<{ emailAddress: string | null; scopes: string | null } | null> {
  const db = await getDb();
  const rows = rowsOf<{ email_address: string | null; scopes: string | null }>(
    await db.execute(sql`
      SELECT email_address, scopes FROM gmail_connections
       WHERE user_id = ${userId} AND status = 'active'
       LIMIT 1
    `)
  );
  return rows[0] ? { emailAddress: rows[0].email_address, scopes: rows[0].scopes } : null;
}

/** Disconnecting deletes the row — the same rule the Gmail/Outlook tables follow. */
/**
 * "Also delete what Orbit synced from this account", for Luma and Eventbrite (privacy audit
 * F-12): every event the provider sync created (`events.provider`), with its guest roster and
 * linked companies (both cascade), its alias rows (which survive an event on purpose and so are
 * deleted explicitly, as the purge does) and its cover image. Events the person added by hand
 * or from a pasted link stay. Returns how many events went.
 */
export async function deleteSyncedProviderEvents(
  userId: string,
  provider: "luma" | "eventbrite"
): Promise<number> {
  const db = await getDb();
  const rows = rowsOf<{ id: string; cover: string | null }>(
    await db.execute(sql`
      SELECT id, cover_image_url AS cover FROM events WHERE user_id = ${userId} AND provider = ${provider}
    `)
  );
  if (rows.length === 0) return 0;
  const list = sql`ARRAY[${sql.join(rows.map((r) => sql`${r.id}::uuid`), sql`, `)}]::uuid[]`;
  await db.execute(sql`DELETE FROM event_aliases WHERE user_id = ${userId} AND event_id = ANY(${list})`);
  await db.execute(sql`DELETE FROM event_attendees WHERE user_id = ${userId} AND event_id = ANY(${list})`);
  await db.execute(sql`DELETE FROM events WHERE user_id = ${userId} AND id = ANY(${list})`);
  const covers = rows
    .map((r) => r.cover)
    .filter((u): u is string => Boolean(u && u.includes(".blob.vercel-storage.com/event-covers/")));
  if (covers.length) {
    const { hasBlobStorage } = await import("@/lib/contact-avatar");
    if (hasBlobStorage()) {
      const { del } = await import("@/lib/blob-lazy");
      await del(covers).catch(() => {});
    }
  }
  return rows.length;
}

export async function deleteEventConnection(
  userId: string,
  provider: EventConnectionProvider
): Promise<void> {
  const db = await getDb();
  await db.execute(sql`
    DELETE FROM event_provider_connections WHERE user_id = ${userId} AND provider = ${provider}
  `);
}
