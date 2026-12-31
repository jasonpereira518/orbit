"use server";

import { startJobInOwnInvocation } from "@/lib/import-stall";
import { recordAccountAudit } from "@/lib/account-audit";
import { consumeDailyCap } from "@/lib/rate-limit";
import { canConnect, refusedConnectUrl } from "@/lib/connection-limits";
import { and, desc, eq } from "drizzle-orm";
import { safeReturnPath } from "@/lib/safe-return-path";
import { parseInput } from "@/lib/action";
import {
  disconnectInputSchema,
  recruiterScanInputSchema,
  startGmailOAuthInputSchema,
} from "@/lib/connectors/action-input";
import { cookies } from "next/headers";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { revalidatePathIfRequestScoped } from "@/lib/reminder-paths";
import { getDb } from "@/db";
import { gmailConnections, imports, userSettings } from "@/db/schema";
import { deleteCalendarSourcesForProvider } from "@/lib/calendar-sources";
import { getCurrentUserProfile, requireUserId } from "@/lib/auth";
import { requireRecruitersUser } from "@/lib/plan-guards";
import { getAiConfig } from "@/lib/ai";
import { isAiAccessError } from "@/lib/ai-access";
import {
  GMAIL_SCAN_IMPORT_TYPE,
  runGmailRecruiterScanJob,
} from "@/lib/gmail-scan-processor";
import { type RecruitingCycle } from "@/lib/recruiter-scan-state";
import {
  hasCalendarScope,
  buildGmailAuthUrl,
  getGmailOAuthConfigSummary,
  hasContactsScope,
  hasGmailReadScope,
  hasSendScope,
} from "@/lib/gmail";
import {
  grantCovers,
  isGooglePurpose,
  parseGooglePurposes,
  serializeGooglePurposes,
  type GooglePurpose,
} from "@/lib/google-scopes";
import { deriveConnectionHealth, type ConnectionHealth } from "@/lib/connection-status";
import { revokeGoogleGrant } from "@/lib/oauth-revoke";
import { deleteEventConnection } from "@/lib/events/connections";
import { purgeUserData } from "@/lib/user-data";
import { deleteEmailIntelData } from "@/lib/email-intel/store";
import { DISCONNECT_DELETE_CATEGORIES } from "@/lib/data-categories";
import { type ActionResult, asActionResult, splitReference, UserFacingError } from "@/lib/errors";
import { reportError } from "@/lib/report-error";
import { demoWorkspaceEmail, isDemoWorkspace } from "@/lib/demo-workspace";
import { demoGmailConnectionStatus } from "@/lib/demo-workspace-connections";
import { recordDemoRecruiterScan } from "@/lib/demo-workspace-actions";
import { dropCloudNoteSource } from "@/lib/cloud-notes/sources";

const OAUTH_STATE_COOKIE = "orbit_gmail_oauth_state";

export type GmailConnectionStatus = {
  configured: boolean;
  connected: boolean;
  emailAddress: string | null;
  lastSyncedAt: string | null;
  /**
   * False for connections made before the send scope shipped. Those users are connected
   * and can scan, but must reconnect before Orbit can send on their behalf.
   */
  canSend: boolean;
  /** Null when there is no connection row. See `deriveConnectionHealth`. */
  status: ConnectionHealth | null;
  /** The scheduler's last error, verbatim — never rendered as-is (`calendarPauseLine`). */
  syncError: string | null;
  /** ISO time of the next calendar sync, or null when none is scheduled. */
  nextSyncAt: string | null;
  /** The grant covers gmail.readonly: the recruiter scan and confirmation emails can run. */
  canRead: boolean;
  /** The grant covers contacts.readonly. */
  canImportContacts: boolean;
  /**
   * The grant covers calendar.readonly, so continuous meeting sync can run.
   *
   * `hasCalendarScope` was already read here — it just fed `deriveConnectionHealth` and was
   * never returned, so nothing could tell a person their calendar sync was available and off.
   * Named to match `OutlookConnectionStatus.hasCalendarScope` so one adapter reads both.
   */
  hasCalendarScope: boolean;
  /**
   * True when the person switched meetings off with the Meetings switch (`setCalendarSync`).
   * Since v192 that is the calendar lane's own switch, not a pause of the whole connection.
   */
  syncPaused: boolean;
  /** The Google page's "Keep contacts in sync" switch (`setGoogleContactsSync`). */
  contactsSyncEnabled: boolean;
  /** The grant covers drive.file, so the Drive picker can open. */
  canImportDrive: boolean;
  /** Safe: configured redirect URI only (no secrets). */
  redirectUri: string | null;
};

export async function getGmailConnectionStatus(): Promise<GmailConnectionStatus> {
  const userId = await requireUserId();
  const demoEmail = await demoWorkspaceEmail(userId);
  if (demoEmail) return demoGmailConnectionStatus(demoEmail);
  const summary = getGmailOAuthConfigSummary();
  if (!summary.configured) {
    return {
      configured: false,
      connected: false,
      emailAddress: null,
      lastSyncedAt: null,
      canSend: false,
      status: null,
      syncError: null,
      nextSyncAt: null,
      canRead: false,
      canImportContacts: false,
      hasCalendarScope: false,
      syncPaused: false,
      contactsSyncEnabled: true,
      canImportDrive: false,
      redirectUri: summary.redirectUri,
    };
  }

  const db = await getDb();
  const conn = await db.query.gmailConnections.findFirst({
    where: eq(gmailConnections.userId, userId),
  });

  return {
    configured: true,
    connected: Boolean(conn && conn.status === "active"),
    emailAddress: conn?.emailAddress || null,
    lastSyncedAt: conn?.lastSyncedAt?.toISOString() || null,
    canSend: Boolean(
      conn && conn.status === "active" && hasSendScope(conn.scopes),
    ),
    status: conn
      ? deriveConnectionHealth({
          status: conn.status,
          nextSyncAt: conn.nextSyncAt,
          syncError: conn.syncError,
          syncStatus: conn.syncStatus,
          calendarScopeGranted: hasCalendarScope(conn.scopes),
        })
      : null,
    syncError: conn?.syncError ?? null,
    nextSyncAt: conn?.nextSyncAt?.toISOString() ?? null,
    canRead: Boolean(conn && conn.status === "active" && hasGmailReadScope(conn.scopes)),
    canImportContacts: Boolean(conn && conn.status === "active" && hasContactsScope(conn.scopes)),
    hasCalendarScope: Boolean(conn && conn.status === "active" && hasCalendarScope(conn.scopes)),
    syncPaused: Boolean(conn && conn.calendarSyncEnabled === 0),
    contactsSyncEnabled: !conn || conn.contactsSyncEnabled !== 0,
    canImportDrive: Boolean(conn && conn.status === "active" && grantCovers("drive", conn.scopes)),
    redirectUri: summary.redirectUri,
  };
}

export async function startGmailOAuth(rawInput: {
  /** One purpose — the way every feature button asks. */
  purpose?: GooglePurpose;
  /** Several at once — what Connect sends (`GOOGLE_CONNECT_PURPOSES`). */
  purposes?: readonly GooglePurpose[];
  returnTo?: string;
}): Promise<{ url: string }> {
  const parsed = parseInput(startGmailOAuthInputSchema, rawInput, "gmail.startGmailOAuth");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const input = parsed.value;
  const purposes = input.purposes ?? (input.purpose ? [input.purpose] : []);
  if (purposes.length === 0 || !purposes.every(isGooglePurpose)) {
    throw new Error("Unknown Google connection purpose");
  }
  // Connecting Google is free for the Free Plan's ONE Google or Microsoft account; a second
  // provider needs a paid plan (`connection-limits.ts`). Paid features that use the
  // connection (the recruiter inbox scan) are gated where they run.
  const userId = await requireUserId();
  if (!(await canConnect(userId, "google"))) {
    return { url: refusedConnectUrl(safeReturnPath(input.returnTo) ?? "", "google") };
  }
  const summary = getGmailOAuthConfigSummary();
  if (!summary.configured) {
    const hint = summary.redirectUriError
      ? ` (${summary.redirectUriError})`
      : "";
    throw new Error(
      `Gmail is not configured. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI.${hint}`,
    );
  }

  // returnTo is a same-origin path only — never an absolute/external URL.
  const safeReturnTo = safeReturnPath(input.returnTo) ?? "";
  // The purposes ride in the state so the callback can check that Google granted the scopes
  // this entry point asked for. encodeURIComponent keeps ':' out of returnTo.
  const state = `${userId}:${crypto.randomUUID()}:${encodeURIComponent(safeReturnTo)}:${serializeGooglePurposes(purposes)}`;
  const jar = await cookies();
  jar.set(OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 600,
  });

  return { url: buildGmailAuthUrl(state, purposes) };
}

/**
 * The Meetings switch on the Google account page. Off leaves the grant alone.
 *
 * Answers rather than throws, because the switch shows the refusal below verbatim and a
 * thrown Server Action message is replaced by a digest in production — the person would read
 * a paragraph about Server Components instead of the one sentence that says what to do.
 * `asActionResult` rescues the `UserFacingError` as data; a genuine fault still throws, and
 * still reaches the caller's friendly fallback.
 */
export async function setCalendarSync(enabled: boolean): Promise<ActionResult<void>> {
  return asActionResult(async () => {
    const userId = await requireUserId();
    if (enabled) {
      // Turning meetings on makes the connection due, and the upsert deliberately never arms a
      // grant without calendar: the scheduler would claim it for a scope it lacks, and leave
      // the account page saying meetings are on to someone who never granted calendar. A
      // server action takes a direct POST, so the check belongs here and not only in front of
      // the switch.
      const db = await getDb();
      const conn = await db.query.gmailConnections.findFirst({
        where: eq(gmailConnections.userId, userId),
        columns: { scopes: true },
      });
      if (!hasCalendarScope(conn?.scopes)) {
        throw new UserFacingError(
          "Allow Orbit to see your calendar first — reconnect Google and tick calendar access"
        );
      }
    }
    // The calendar lane's own switch (v192). It used to pause the whole connection, which
    // silently stopped background contacts sync and email-activity logging too.
    await setGoogleLane(userId, { calendarSyncEnabled: enabled ? 1 : 0 }, enabled);
    revalidatePathIfRequestScoped("/settings");
  });
}

/** The "Keep contacts in sync" switch on the Google page: background contacts sync only. */
export async function setGoogleContactsSync(enabled: boolean): Promise<ActionResult<void>> {
  return asActionResult(async () => {
    const userId = await requireUserId();
    if (enabled) {
      const db = await getDb();
      const conn = await db.query.gmailConnections.findFirst({
        where: eq(gmailConnections.userId, userId),
        columns: { scopes: true },
      });
      if (!hasContactsScope(conn?.scopes)) {
        throw new UserFacingError("Allow Orbit to see your contacts first — reconnect Google and tick contacts access");
      }
    }
    await setGoogleLane(userId, { contactsSyncEnabled: enabled ? 1 : 0 }, enabled);
    revalidatePathIfRequestScoped("/settings");
  });
}

/** Flip one lane switch; turning one on also makes the connection due now, so it starts soon. */
async function setGoogleLane(
  userId: string,
  set: { calendarSyncEnabled?: number; contactsSyncEnabled?: number },
  dueNow: boolean
): Promise<void> {
  const db = await getDb();
  await db
    .update(gmailConnections)
    .set({ ...set, ...(dueNow ? { nextSyncAt: new Date() } : {}), updatedAt: new Date() })
    .where(and(eq(gmailConnections.userId, userId), eq(gmailConnections.status, "active")));
}

export async function disconnectGmail(rawOpts: { alsoDelete?: boolean } = {}) {
  const parsed = parseInput(disconnectInputSchema, rawOpts, "gmail.disconnectGmail");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const opts = parsed.value;
  const userId = await requireUserId();
  // Nothing is stored to disconnect, and `alsoDelete` would purge the seeded workspace.
  if (await isDemoWorkspace(userId)) return;
  const db = await getDb();
  const grant = await db.query.gmailConnections.findFirst({
    where: eq(gmailConnections.userId, userId),
    columns: { refreshTokenEncrypted: true, accessTokenEncrypted: true },
  });
  // Row first: the disconnect is done even if Google never answers.
  await db.delete(gmailConnections).where(eq(gmailConnections.userId, userId));
  // Email insights reads this mailbox, and its records are derived from that mail: remove them
  // and switch the feature off rather than leave a sweep to fail on a dead grant.
  await deleteEmailIntelData(userId);
  await recordAccountAudit({ userId, action: "integration.disconnect", resourceType: "gmail" });
  // Explicit, not a cascade: calendar_sources has no FK to any connection table (they are
  // deliberately separate — see provider-connections.ts), so a reconnect's fresh connection
  // id would otherwise never dedupe against the orphaned row and seedCalendarSources would
  // double the calendar.
  await deleteCalendarSourcesForProvider(userId, "google");
  await dropCloudNoteSource(userId, "google");
  if (grant) await revokeGoogleGrant(grant);
  if (opts.alsoDelete === true) {
    await purgeUserData(userId, { only: DISCONNECT_DELETE_CATEGORIES.gmail });
  }
  // The confirmation-email scan is an opt-in row that carries no token of its own — it borrows
  // this connection's. Left behind, the scheduler claims it every pass and fails on a mailbox
  // that is no longer connected.
  await deleteEventConnection(userId, "gmail");
  revalidatePath("/recruiters");
  revalidatePath("/settings");
  revalidatePath("/capture");
  revalidatePath("/events");
}

export async function consumeGmailOAuthState(
  state: string | null
): Promise<{ userId: string; returnTo: string | null; purposes: GooglePurpose[] }> {
  const jar = await cookies();
  const expected = jar.get(OAUTH_STATE_COOKIE)?.value;
  jar.delete(OAUTH_STATE_COOKIE);
  if (!state || !expected || state !== expected) {
    throw new Error("Invalid OAuth state");
  }
  const [userId, , encodedReturnTo, rawPurpose] = state.split(":");
  if (!userId) throw new Error("Invalid OAuth state");
  const returnTo = encodedReturnTo ? decodeURIComponent(encodedReturnTo) : "";
  return {
    userId,
    returnTo: safeReturnPath(returnTo),
    purposes: parseGooglePurposes(rawPurpose),
  };
}

export type GmailScanStatus = {
  importId: string;
  status: string;
  /** Null until discovery finishes — the mailbox size is unknown before then. */
  totalSenders: number | null;
  processed: number;
  recruitersFound: number;
  messagesScanned: number;
  discoveryComplete: boolean;
  errorMessage: string | null;
  /** The code of what was reported, for Tell Jason. Never shown. */
  errorRef: string | null;
  updatedAt: string;
};

function toScanStatus(row: typeof imports.$inferSelect): GmailScanStatus {
  const stats = row.stats || {};
  const failed = splitReference(row.errorMessage);
  return {
    importId: row.id,
    status: row.status,
    totalSenders: row.totalRows ?? null,
    processed: row.rowsProcessed ?? 0,
    recruitersFound: stats.recruitersFound ?? 0,
    messagesScanned: stats.messagesScanned ?? 0,
    discoveryComplete: Boolean(stats.discoveryComplete),
    errorMessage: failed.message || null,
    errorRef: failed.ref,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Queue a whole-mailbox recruiter scan and return immediately.
 *
 * The work is owned by the server (rows in `import_job_rows`, self-continuation, cron
 * backstop), so it survives navigation, a closed tab, and a dead invocation. The client
 * only polls.
 */
export async function startGmailRecruiterScan(rawOpts?: {
  cycle?: RecruitingCycle;
}): Promise<
  ActionResult<{ importId: string }>
> {
  const parsed = parseInput(recruiterScanInputSchema, rawOpts, "gmail.startGmailRecruiterScan");
  if (!parsed.ok) return parsed;
  const opts = parsed.value;
  return asActionResult(async () => {
    const userId = await requireRecruitersUser();
    await consumeDailyCap("importDaily", userId);
    const demoEmail = await demoWorkspaceEmail(userId);
    if (demoEmail) {
      return { importId: await recordDemoRecruiterScan(userId, GMAIL_SCAN_IMPORT_TYPE, demoEmail) };
    }
    const db = await getDb();

    const conn = await db.query.gmailConnections.findFirst({
      where: eq(gmailConnections.userId, userId),
    });
    if (!conn || conn.status !== "active") {
      throw new UserFacingError("Connect Gmail first, then scan");
    }
    if (!hasGmailReadScope(conn.scopes)) {
      throw new UserFacingError(
        "Allow Orbit to read your mail first — reconnect Gmail and tick mail access",
      );
    }

    // Fail here rather than after the mailbox sweep: classification is the whole point of
    // the scan, and `getAiConfig` throws when the AI gate would refuse this account. Asked
    // as the scan itself will ask ("recruiter.scan"), so a Lifetime account whose
    // background share of the managed allowance is spent is told so before it starts.
    try {
      await getAiConfig(userId, "recruiter.scan");
    } catch (err) {
      if (isAiAccessError(err) && err.reason !== "key_required") {
        throw new UserFacingError(err.message);
      }
      const words =
        "Add an AI API key in Settings before scanning — the scan uses it to identify recruiters and summarize your threads";
      // Not a missing key but a key that couldn't be read: the same words, and a code for the cause.
      const ref = isAiAccessError(err) ? null : reportError(err, { where: "action.gmail.start-recruiter-scan", userId, words });
      throw new UserFacingError(words, { ref });
    }

    const running = await db.query.imports.findFirst({
      where: and(
        eq(imports.userId, userId),
        eq(imports.importType, GMAIL_SCAN_IMPORT_TYPE),
        eq(imports.status, "processing"),
      ),
    });
    if (running) return { importId: running.id };

    const [row] = await db
      .insert(imports)
      .values({
        userId,
        importType: GMAIL_SCAN_IMPORT_TYPE,
        fileName: conn.emailAddress,
        status: "processing",
        totalRows: null,
        rowsProcessed: 0,
        stats: {
          discoveryComplete: false,
          messagesScanned: 0,
          cycle: opts?.cycle ?? "current",
        },
      })
      .returning();

    after(() => startJobInOwnInvocation(row.id, runGmailRecruiterScanJob));
    revalidatePath("/recruiters");
    return { importId: row.id };
  });
}

/** Read-only poll target for the scan panel. */
export async function getGmailScanStatus(
  importId?: string,
): Promise<GmailScanStatus | null> {
  const userId = await requireUserId();
  const db = await getDb();

  const row = importId
    ? await db.query.imports.findFirst({
        where: and(eq(imports.id, importId), eq(imports.userId, userId)),
      })
    : await db.query.imports.findFirst({
        where: and(
          eq(imports.userId, userId),
          eq(imports.importType, GMAIL_SCAN_IMPORT_TYPE),
        ),
        orderBy: [desc(imports.createdAt)],
      });

  if (!row || row.importType !== GMAIL_SCAN_IMPORT_TYPE) return null;
  return toScanStatus(row);
}

export async function cancelGmailRecruiterScan(importId: string) {
  const userId = await requireRecruitersUser();
  const db = await getDb();
  // The runner re-reads status every iteration, so flipping the row is the cancel.
  await db
    .update(imports)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(and(eq(imports.id, importId), eq(imports.userId, userId)));
  revalidatePath("/recruiters");
}

export type GmailSendIdentity = {
  connected: boolean;
  /** False when the connection predates the send scope — draft is fine, send is not. */
  canSend: boolean;
  /**
   * The address recruiters will actually see. Always the connected Google account:
   * Gmail sends as the account that authorized it and will not honour an arbitrary
   * `From`, so this is a fact to surface, never a preference to set.
   */
  sendingAs: string | null;
  displayName: string | null;
  /** The address this user signs into Orbit with, mirrored from Clerk. */
  loginEmail: string | null;
  /**
   * False when the two differ. Not an error — signing into Orbit with a work SSO
   * address while job-searching from a personal Gmail is legitimate and common — but
   * the compose UI must say so out loud before anything is sent.
   */
  matchesLogin: boolean;
};

export async function getGmailSendIdentity(): Promise<GmailSendIdentity> {
  const userId = await requireUserId();
  const demoEmail = await demoWorkspaceEmail(userId);
  if (demoEmail) {
    const profile = await getCurrentUserProfile().catch(() => null);
    return {
      connected: true,
      canSend: true,
      sendingAs: demoEmail,
      displayName: profile?.name?.trim() || null,
      loginEmail: demoEmail,
      matchesLogin: true,
    };
  }
  const db = await getDb();

  const conn = await db.query.gmailConnections.findFirst({
    where: eq(gmailConnections.userId, userId),
  });

  const profile = await getCurrentUserProfile().catch(() => null);
  let loginEmail = profile?.email?.trim().toLowerCase() || null;
  if (!loginEmail) {
    // Falls back to the column the Clerk webhook mirrors, so this still resolves on
    // background paths and whenever the Clerk lookup is unavailable.
    const settings = await db.query.userSettings.findFirst({
      where: eq(userSettings.userId, userId),
      columns: { email: true },
    });
    loginEmail = settings?.email?.trim().toLowerCase() || null;
  }

  const connected = Boolean(conn && conn.status === "active");
  const sendingAs = connected ? conn!.emailAddress.trim().toLowerCase() : null;

  return {
    connected,
    canSend: connected && hasSendScope(conn!.scopes),
    sendingAs,
    displayName: profile?.name?.trim() || null,
    loginEmail,
    // Unknown login email must not read as a mismatch and raise a false alarm.
    matchesLogin: !sendingAs || !loginEmail || sendingAs === loginEmail,
  };
}
