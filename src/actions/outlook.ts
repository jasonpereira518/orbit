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
  startOutlookOAuthInputSchema,
} from "@/lib/connectors/action-input";
import { cookies } from "next/headers";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { revalidatePathIfRequestScoped } from "@/lib/reminder-paths";
import { purgeUserData } from "@/lib/user-data";
import { DISCONNECT_DELETE_CATEGORIES } from "@/lib/data-categories";
import { getDb } from "@/db";
import { outlookConnections, imports } from "@/db/schema";
import { deleteCalendarSourcesForProvider } from "@/lib/calendar-sources";
import { requireUserId } from "@/lib/auth";
import { deriveConnectionHealth, type ConnectionHealth } from "@/lib/connection-status";
import { requireRecruitersUser } from "@/lib/plan-guards";
import { getAiConfig } from "@/lib/ai";
import { isAiAccessError } from "@/lib/ai-access";
import { type ActionResult, asActionResult, splitReference, UserFacingError } from "@/lib/errors";
import { reportError } from "@/lib/report-error";
import { demoWorkspaceEmail, isDemoWorkspace } from "@/lib/demo-workspace";
import { demoOutlookConnectionStatus } from "@/lib/demo-workspace-connections";
import { recordDemoRecruiterScan } from "@/lib/demo-workspace-actions";
import {
  OUTLOOK_SCAN_IMPORT_TYPE,
  runOutlookRecruiterScanJob,
} from "@/lib/outlook-scan-processor";
import { type RecruitingCycle } from "@/lib/recruiter-scan-state";
import {
  buildMicrosoftAuthUrl,
  getOutlookOAuthConfigSummary,
  hasCalendarScope,
  hasContactsScope,
  hasMailScope,
  hasSendScope,
} from "@/lib/outlook";
import {
  grantCovers,
  isMicrosoftPurpose,
  parseMicrosoftPurposes,
  serializeMicrosoftPurposes,
  type MicrosoftPurpose,
} from "@/lib/microsoft-scopes";
import { dropCloudNoteSource } from "@/lib/cloud-notes/sources";

const OAUTH_STATE_COOKIE = "orbit_outlook_oauth_state";

export type OutlookConnectionStatus = {
  configured: boolean;
  connected: boolean;
  emailAddress: string | null;
  lastSyncedAt: string | null;
  /** False for a connection that came in through calendar or mail alone — "Import contacts" must ask first. */
  hasContactsScope: boolean;
  /**
   * False until the person turns calendar sync on. Each Outlook feature asks for its own
   * scope (`microsoft-scopes.ts`), so a connected account can lack any of the three.
   */
  hasCalendarScope: boolean;
  /** False until the person allows mail access for the recruiter scan. */
  hasMailScope: boolean;
  /** False until the person allows Orbit to send as them (Mail.Send). */
  canSend: boolean;
  /** True when the person switched meetings off with the Meetings switch (`setCalendarSync`). */
  syncPaused: boolean;
  /** The "Keep contacts in sync" switch; on unless turned off (v194). */
  contactsSyncEnabled: boolean;
  /** Files.Read: OneDrive notes are being watched. */
  canReadFiles: boolean;
  /** Null when there is no connection row. See `deriveConnectionHealth`. */
  status: ConnectionHealth | null;
  /** The scheduler's last error, verbatim — never rendered as-is (`calendarPauseLine`). */
  syncError: string | null;
  /** ISO time of the next calendar sync, or null when none is scheduled. */
  nextSyncAt: string | null;
  /** Safe: configured redirect URI only (no secrets). */
  redirectUri: string | null;
};

export async function getOutlookConnectionStatus(): Promise<OutlookConnectionStatus> {
  const userId = await requireUserId();
  const demoEmail = await demoWorkspaceEmail(userId);
  if (demoEmail) return demoOutlookConnectionStatus(demoEmail);
  const summary = getOutlookOAuthConfigSummary();
  if (!summary.configured) {
    return {
      configured: false,
      connected: false,
      emailAddress: null,
      lastSyncedAt: null,
      hasContactsScope: false,
      hasCalendarScope: false,
      hasMailScope: false,
      canSend: false,
      syncPaused: false,
      contactsSyncEnabled: true,
      canReadFiles: false,
      status: null,
      syncError: null,
      nextSyncAt: null,
      redirectUri: summary.redirectUri,
    };
  }

  const db = await getDb();
  const conn = await db.query.outlookConnections.findFirst({
    where: eq(outlookConnections.userId, userId),
  });

  return {
    configured: true,
    connected: Boolean(conn && conn.status === "active"),
    emailAddress: conn?.emailAddress || null,
    lastSyncedAt: conn?.lastSyncedAt?.toISOString() || null,
    hasContactsScope: Boolean(conn && conn.status === "active" && hasContactsScope(conn.scopes)),
    hasCalendarScope: Boolean(conn && conn.status === "active" && hasCalendarScope(conn.scopes)),
    hasMailScope: Boolean(conn && conn.status === "active" && hasMailScope(conn.scopes)),
    canSend: Boolean(conn && conn.status === "active" && hasSendScope(conn.scopes)),
    // The Meetings switch is its own lane now (v194), not a paused connection.
    syncPaused: Boolean(conn && conn.calendarSyncEnabled === 0),
    contactsSyncEnabled: !conn || conn.contactsSyncEnabled !== 0,
    canReadFiles: Boolean(conn && conn.status === "active" && grantCovers("files", conn.scopes)),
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
    redirectUri: summary.redirectUri,
  };
}

export async function startOutlookOAuth(rawInput: {
  /** One purpose — the way every feature button asks. */
  purpose?: MicrosoftPurpose;
  /** Several at once — what Connect sends (`MICROSOFT_CONNECT_PURPOSES`). */
  purposes?: readonly MicrosoftPurpose[];
  returnTo?: string;
}): Promise<{ url: string }> {
  const parsed = parseInput(startOutlookOAuthInputSchema, rawInput, "outlook.startOutlookOAuth");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const input = parsed.value;
  const purposes = input.purposes ?? (input.purpose ? [input.purpose] : []);
  if (purposes.length === 0 || !purposes.every(isMicrosoftPurpose)) {
    throw new Error("Unknown Microsoft connection purpose");
  }
  // Connecting Microsoft is free for the Free Plan's ONE Google or Microsoft account; a
  // second provider needs a paid plan (`connection-limits.ts`). Paid features that use the
  // connection (the recruiter inbox scan) are gated where they run.
  const userId = await requireUserId();
  if (!(await canConnect(userId, "microsoft"))) {
    return { url: refusedConnectUrl(safeReturnPath(input.returnTo) ?? "", "microsoft") };
  }
  const summary = getOutlookOAuthConfigSummary();
  if (!summary.configured) {
    const hint = summary.redirectUriError ? ` (${summary.redirectUriError})` : "";
    throw new Error(
      `Outlook is not configured. Set MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET, and MICROSOFT_REDIRECT_URI.${hint}`
    );
  }

  // returnTo is a same-origin path only — never an absolute/external URL.
  const safeReturnTo = safeReturnPath(input.returnTo) ?? "";
  // The purposes ride in the state so the callback can check that Microsoft granted the
  // scopes this entry point asked for. encodeURIComponent keeps ':' out of returnTo.
  const state = `${userId}:${crypto.randomUUID()}:${encodeURIComponent(safeReturnTo)}:${serializeMicrosoftPurposes(purposes)}`;
  const jar = await cookies();
  jar.set(OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 600,
  });

  // What the person already enabled rides along, so the newest grant covers all of it (see
  // `microsoftScopesFor`). Read for the current user only, and only ever passed to their own
  // authorization request.
  const db = await getDb();
  const existing = await db.query.outlookConnections.findFirst({
    where: eq(outlookConnections.userId, userId),
    columns: { scopes: true },
  });

  return { url: buildMicrosoftAuthUrl(state, purposes, existing?.scopes) };
}

/**
 * The Meetings switch on the Microsoft account page. Off leaves the grant alone.
 *
 * Answers rather than throws, for the same reason as the Google twin: the switch shows the
 * refusal below verbatim, and a thrown Server Action message becomes a digest in production.
 */
export async function setCalendarSync(enabled: boolean): Promise<ActionResult<void>> {
  return asActionResult(async () => {
    const userId = await requireUserId();
    if (enabled) {
      // Same guard as the Google twin: `resumeSync` arms the row whatever the grant covers, and
      // arming one without Calendars.Read only gets it claimed, disarmed for the missing scope,
      // and reported as paused to someone who never asked for calendar. `hasCalendarScope`
      // normalizes Graph's several spellings, so a real grant is never read as none.
      const db = await getDb();
      const conn = await db.query.outlookConnections.findFirst({
        where: eq(outlookConnections.userId, userId),
        columns: { scopes: true },
      });
      if (!hasCalendarScope(conn?.scopes)) {
        throw new UserFacingError(
          "Allow Orbit to see your calendar first — reconnect Outlook and accept calendar access"
        );
      }
    }
    // Only the calendar lane: contacts keep syncing (it used to pause the whole connection).
    await setOutlookLane(userId, { calendarSyncEnabled: enabled ? 1 : 0 }, enabled);
    revalidatePathIfRequestScoped("/settings");
  });
}

/** "Keep contacts in sync" on the Microsoft page: the background contacts lane only. */
export async function setOutlookContactsSync(enabled: boolean): Promise<ActionResult<void>> {
  return asActionResult(async () => {
    const userId = await requireUserId();
    if (enabled) {
      const db = await getDb();
      const conn = await db.query.outlookConnections.findFirst({
        where: eq(outlookConnections.userId, userId),
        columns: { scopes: true },
      });
      if (!hasContactsScope(conn?.scopes)) {
        throw new UserFacingError("Allow Orbit to see your contacts first — reconnect Outlook and accept contacts access");
      }
    }
    await setOutlookLane(userId, { contactsSyncEnabled: enabled ? 1 : 0 }, enabled);
    revalidatePathIfRequestScoped("/settings");
  });
}

/** Flip one lane switch; turning one on also makes the connection due now, so it starts soon. */
async function setOutlookLane(
  userId: string,
  set: { calendarSyncEnabled?: number; contactsSyncEnabled?: number },
  dueNow: boolean
): Promise<void> {
  const db = await getDb();
  await db
    .update(outlookConnections)
    .set({ ...set, ...(dueNow ? { nextSyncAt: new Date() } : {}), updatedAt: new Date() })
    .where(and(eq(outlookConnections.userId, userId), eq(outlookConnections.status, "active")));
}

/**
 * Deleting the row is all Orbit can do: Microsoft has no endpoint that revokes one app's
 * delegated token (`revokeSignInSessions` would sign the user out of every app). The
 * disconnect dialog links the user to their Microsoft account to remove the grant there.
 */
export async function disconnectOutlook(rawOpts: { alsoDelete?: boolean } = {}) {
  const parsed = parseInput(disconnectInputSchema, rawOpts, "outlook.disconnectOutlook");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const opts = parsed.value;
  const userId = await requireUserId();
  // Nothing is stored to disconnect, and `alsoDelete` would purge the seeded workspace.
  if (await isDemoWorkspace(userId)) return;
  const db = await getDb();
  await db.delete(outlookConnections).where(eq(outlookConnections.userId, userId));
  await recordAccountAudit({ userId, action: "integration.disconnect", resourceType: "outlook" });
  // Explicit, not a cascade: calendar_sources has no FK to any connection table (they are
  // deliberately separate — see provider-connections.ts), so a reconnect's fresh connection
  // id would otherwise never dedupe against the orphaned row and seedCalendarSources would
  // double the calendar.
  await deleteCalendarSourcesForProvider(userId, "microsoft");
  await dropCloudNoteSource(userId, "microsoft");
  const extra = DISCONNECT_DELETE_CATEGORIES.outlook;
  if (opts.alsoDelete === true && extra.length > 0) {
    await purgeUserData(userId, { only: extra });
  }
  revalidatePath("/settings");
  revalidatePath("/recruiters");
  revalidatePath("/capture");
}

export async function consumeOutlookOAuthState(
  state: string | null
): Promise<{ userId: string; returnTo: string | null; purposes: MicrosoftPurpose[] }> {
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
    purposes: parseMicrosoftPurposes(rawPurpose),
  };
}

export type OutlookScanStatus = {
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

function toScanStatus(row: typeof imports.$inferSelect): OutlookScanStatus {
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
 * only polls. Mirrors `startGmailRecruiterScan`, including returning the messages written
 * for a person as data — a thrown message reaches the browser as a digest in production.
 */
export async function startOutlookRecruiterScan(rawOpts?: {
  cycle?: RecruitingCycle;
}): Promise<ActionResult<{ importId: string }>> {
  const parsed = parseInput(recruiterScanInputSchema, rawOpts, "outlook.startOutlookRecruiterScan");
  if (!parsed.ok) return parsed;
  const opts = parsed.value;
  return asActionResult(async () => {
    const userId = await requireRecruitersUser();
    await consumeDailyCap("importDaily", userId);
    const demoEmail = await demoWorkspaceEmail(userId);
    if (demoEmail) {
      return { importId: await recordDemoRecruiterScan(userId, OUTLOOK_SCAN_IMPORT_TYPE, demoEmail) };
    }
    const db = await getDb();

    const conn = await db.query.outlookConnections.findFirst({
      where: eq(outlookConnections.userId, userId),
    });
    if (!conn || conn.status !== "active") {
      throw new UserFacingError("Connect Outlook first, then scan");
    }
    if (!hasMailScope(conn.scopes)) {
      throw new UserFacingError("Allow Orbit to read your mail first — reconnect Outlook and accept mail access");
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
      const ref = isAiAccessError(err) ? null : reportError(err, { where: "action.outlook.start-recruiter-scan", userId, words });
      throw new UserFacingError(words, { ref });
    }

    const running = await db.query.imports.findFirst({
      where: and(
        eq(imports.userId, userId),
        eq(imports.importType, OUTLOOK_SCAN_IMPORT_TYPE),
        eq(imports.status, "processing")
      ),
    });
    if (running) return { importId: running.id };

    const [row] = await db
      .insert(imports)
      .values({
        userId,
        importType: OUTLOOK_SCAN_IMPORT_TYPE,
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

    after(() => startJobInOwnInvocation(row.id, runOutlookRecruiterScanJob));
    revalidatePath("/recruiters");
    return { importId: row.id };
  });
}

/** Read-only poll target for the scan panel. */
export async function getOutlookScanStatus(
  importId?: string
): Promise<OutlookScanStatus | null> {
  const userId = await requireUserId();
  const db = await getDb();

  const row = importId
    ? await db.query.imports.findFirst({
        where: and(eq(imports.id, importId), eq(imports.userId, userId)),
      })
    : await db.query.imports.findFirst({
        where: and(
          eq(imports.userId, userId),
          eq(imports.importType, OUTLOOK_SCAN_IMPORT_TYPE)
        ),
        orderBy: [desc(imports.createdAt)],
      });

  if (!row || row.importType !== OUTLOOK_SCAN_IMPORT_TYPE) return null;
  return toScanStatus(row);
}

export async function cancelOutlookRecruiterScan(importId: string) {
  const userId = await requireRecruitersUser();
  const db = await getDb();
  // The runner re-reads status every iteration, so flipping the row is the cancel.
  await db
    .update(imports)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(and(eq(imports.id, importId), eq(imports.userId, userId)));
  revalidatePath("/recruiters");
}
