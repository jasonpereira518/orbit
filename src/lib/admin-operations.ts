import { clerkClient } from "@clerk/nextjs/server";
import { reportError } from "@/lib/report-error";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  adminAuditLog,
  calendarSubscriptions,
  imports,
  userSettings,
} from "@/db/schema";
import { isAdminUser } from "@/lib/admin";
import { getAppBaseUrl } from "@/lib/app-url";
import {
  RESUMABLE_IMPORT_TYPES,
  runImportJobById,
} from "@/lib/import-job-dispatch";
import { CRON_STALL_THRESHOLD_MS } from "@/lib/import-stall";
import { purgeUserData } from "@/lib/user-data";
import { disconnectGoogleForUser, disconnectMicrosoftForUser } from "@/lib/provider-disconnect";

/**
 * The operator write operations, as plain functions taking an explicit `adminUserId`.
 *
 * They live here rather than in `src/actions/admin.ts` for the reason every other domain in
 * this repo splits the same way: an action resolves identity and delegates, a lib does the
 * work and never reads auth itself. Two things fall out of that here specifically.
 *
 * First, these are reachable from scripts. `requireAdminUserId()` needs a Clerk request
 * context, so an action body cannot be exercised outside a request — which would have left
 * the guards below, the most safety-critical code in the console, untested.
 * `scripts/smoke-admin-actions.ts` covers them because they are here.
 *
 * Second, taking the admin id as an argument makes it obvious at every call site that
 * somebody upstream had to establish it. The gate is still in the action, and still
 * mandatory: every export in `src/actions/admin.ts` calls `requireAdminUserId()` first,
 * because layouts do not re-run for Server Action POSTs.
 *
 * WHAT IS DELIBERATELY NOT HERE: `revalidatePath` and `after`. Both only mean anything
 * inside a request — `after` throws outright without one — so putting either here would
 * make these functions silently request-bound again, which is the thing the split avoids.
 * `retryImport` therefore prepares the job and hands the caller back the id to schedule.
 */

export { recordAdminAction } from "@/lib/admin-audit";
import { recordAdminAction } from "@/lib/admin-audit";

export function requireReason(reason: string, minimum = 4): string {
  const trimmed = reason.trim();
  if (trimmed.length < minimum) {
    throw new Error(
      `Describe why this is being done (at least ${minimum} characters).`
    );
  }
  return trimmed;
}

/**
 * The guard on every destructive operation.
 *
 * Suspending or deleting your own account would lock you out of the console that contains
 * the unlock button — `requireAdminUserId()` calls `requireUserId()`, which is where the
 * suspension check lives. Refusing any operator id, not just the caller's, covers the case
 * where ADMIN_USER_IDS lists more than one person.
 */
export function assertNotOperator(adminUserId: string, targetUserId: string) {
  if (targetUserId === adminUserId) {
    throw new Error("Refusing to act on your own account.");
  }
  if (isAdminUser(targetUserId)) {
    throw new Error("Refusing to act on an operator account.");
  }
}

async function requireAccount(targetUserId: string) {
  const db = await getDb();
  const row = await db.query.userSettings.findFirst({
    where: eq(userSettings.userId, targetUserId),
    columns: { userId: true, email: true, suspendedAt: true },
  });
  if (!row) throw new Error("No such account.");
  return row;
}

/* -------------------------------------------------------------------------- account view */

/**
 * How long one `account.view` row stands for. A second look inside this window does not
 * write another.
 */
const VIEW_AUDIT_WINDOW_MS = 60 * 60 * 1000;

/**
 * Records that the operator opened an account.
 *
 * This is what remains of the reveal gate. Contact records used to be masked until the
 * operator requested a time-boxed grant with a typed reason; the friction was removed
 * because on a single-operator console it was paid entirely by the person it was meant to
 * check. The *record* was the part worth keeping — "which accounts did I look at, and
 * when" stays answerable from `admin_audit_log` — so the ceremony went and the row stayed.
 *
 * THROTTLED, and that is load-bearing rather than tidiness. The inspector re-renders on
 * every mutation that calls `revalidatePath`, on every back-navigation and on every manual
 * refresh, so an unconditional insert would write dozens of identical rows per support
 * question and bury the entries that describe an actual change. One row per hour reads as
 * a session.
 *
 * Never throws. An audit row is worth writing, but not worth failing a page render over —
 * losing the log would otherwise mean losing the console.
 */
export async function recordAccountView(
  adminUserId: string,
  targetUserId: string,
  now: Date = new Date()
): Promise<void> {
  try {
    const db = await getDb();
    const since = new Date(now.getTime() - VIEW_AUDIT_WINDOW_MS);

    const recent = await db.query.adminAuditLog.findFirst({
      where: and(
        eq(adminAuditLog.adminUserId, adminUserId),
        eq(adminAuditLog.targetUserId, targetUserId),
        eq(adminAuditLog.action, "account.view"),
        sql`${adminAuditLog.createdAt} > ${since}`
      ),
      columns: { id: true },
    });
    if (recent) return;

    await recordAdminAction({
      adminUserId,
      action: "account.view",
      targetUserId,
    });
  } catch (err) {
    reportError(err, { where: "admin.operations.audit-account-view" }); // a lost audit row is not best-effort
    // See above: never fail a render over the audit trail.
  }
}

/**
 * Records that the operator opened one contact record, naming it.
 *
 * `account.view` says which accounts were looked at; this says which PEOPLE inside them.
 * The privacy policy promises that every contact record the operator opens is on the
 * record with its id, so unlike `recordAccountView` this is not throttled. It never throws,
 * for the same reason: the audit trail is not worth failing a render over.
 */
export async function recordContactView(
  adminUserId: string,
  targetUserId: string,
  contactId: string
): Promise<void> {
  try {
    await recordAdminAction({
      adminUserId,
      action: "contact.view",
      targetUserId,
      resourceType: "contact",
      resourceId: contactId,
    });
  } catch (err) {
    reportError(err, { where: "admin.operations.audit-contact-view" });
    // Never fail a render over the audit trail.
  }
}

/* ---------------------------------------------------------------------- sign-in link */

/**
 * How long a minted link stays valid before its first (only) use. A leaked link is a sign-in
 * as that account, admins included, so two hours (audit L-16): long enough to hand over in a
 * call or a message, short enough that one forwarded or logged is soon worthless. Mint a new
 * one for anything later.
 */
export const SIGN_IN_LINK_EXPIRES_SECONDS = 2 * 60 * 60;

/**
 * Mint a one-click sign-in URL for any account, for the operator to hand to whoever needs
 * to be signed in as that user without knowing (or resetting) their password — the
 * showcase demo account being the motivating case, but nothing here is specific to it.
 *
 * This is Clerk's own "sign-in token" ticket strategy: a distinct first factor from
 * password or an emailed code, single-use, consumed the instant the link is opened once.
 * No expiry value changes that — `SIGN_IN_LINK_EXPIRES_SECONDS` only bounds how long an
 * UNUSED link stays valid, which is why it is generous; it is not a session length.
 *
 * The token itself is never written to the audit log — only that one was minted, and
 * when. Anyone who could read the token from an audit row could sign in as the account it
 * names, which would make the log itself a credential.
 */
export async function mintSignInLink(
  adminUserId: string,
  input: { targetUserId: string; reason: string }
): Promise<{ url: string; expiresInSeconds: number }> {
  // A sign-in link is "act as this user". It needs a reason like every other operator
  // write, and the row is written BEFORE the token exists: a link with no log line must be
  // impossible, while a log line for a mint that then errored is merely noisy.
  const reason = requireReason(input.reason, 8);
  await requireAccount(input.targetUserId);

  await recordAdminAction({
    adminUserId,
    action: "auth.sign_in_link",
    targetUserId: input.targetUserId,
    detail: { expiresInSeconds: SIGN_IN_LINK_EXPIRES_SECONDS },
    reason,
  });

  const clerk = await clerkClient();
  const token = await clerk.signInTokens.createSignInToken({
    userId: input.targetUserId,
    expiresInSeconds: SIGN_IN_LINK_EXPIRES_SECONDS,
  });

  const url = `${getAppBaseUrl()}/sign-in?__clerk_ticket=${encodeURIComponent(token.token)}`;
  return { url, expiresInSeconds: SIGN_IN_LINK_EXPIRES_SECONDS };
}

/* ------------------------------------------------------------------------------ imports */

/**
 * Re-arm a failed or stuck import, and return the id of the job to run.
 *
 * Only the types in `RESUMABLE_IMPORT_TYPES` can be re-armed: they are the ones that own
 * their server-side processing and stage progress as they go, which is what lets the
 * runner pick up where it stopped. It re-reads job and row status from the database
 * rather than assuming a fresh start, which is exactly what makes a manual retry safe.
 * Client-driven kinds have no server runner to hand the job back to, so there is nothing
 * to resume and the user has to re-upload.
 *
 * That list is the same one the `process-stalled` cron filters on, deliberately: a manual
 * retry is the operator doing by hand what the backstop would eventually do on its own.
 *
 * The job is deliberately not started here. It is time-boxed with self-continuation and can
 * run far longer than a server action should, so the caller schedules it with `after()` —
 * which needs a request scope this function does not assume it has. `runImportJob` below is
 * the shared body both the action and a script can use.
 */
export async function retryImport(adminUserId: string, input: {
  targetUserId: string;
  importId: string;
  reason: string;
}): Promise<{ importId: string }> {
  const reason = requireReason(input.reason);

  const db = await getDb();
  const job = await db.query.imports.findFirst({
    where: and(
      eq(imports.id, input.importId),
      eq(imports.userId, input.targetUserId)
    ),
  });
  if (!job) throw new Error("No such import.");
  const resumable: readonly string[] = RESUMABLE_IMPORT_TYPES;
  if (!resumable.includes(job.importType)) {
    throw new Error(
      "Only server-owned imports stage resumable progress; this type has to be re-uploaded by the user."
    );
  }
  if (job.status === "completed") throw new Error("That import already completed.");
  // A runner lives up to the continue route's maxDuration; starting a second one now would
  // have both claim the same rows.
  if (job.status === "processing" && Date.now() - job.updatedAt.getTime() < CRON_STALL_THRESHOLD_MS) {
    throw new Error("That import is still running — wait a few minutes and retry if it stays stuck.");
  }

  await recordAdminAction({
    adminUserId,
    action: "import.retry",
    targetUserId: input.targetUserId,
    resourceType: "import",
    resourceId: input.importId,
    detail: { fromStatus: job.status, importType: job.importType },
    reason,
  });

  await db
    .update(imports)
    .set({ status: "processing", errorMessage: null, updatedAt: new Date() })
    .where(eq(imports.id, input.importId));

  return { importId: input.importId };
}

/**
 * Runs a re-armed job, swallowing failures the processor already records on the job row.
 *
 * Dispatches on the row's `import_type` rather than calling one runner: the Gmail
 * recruiter scan has its own processor, and handing it to the generic engine would run
 * the wrong one against its rows.
 */
export async function runImportJob(importId: string): Promise<void> {
  try {
    await runImportJobById(importId);
  } catch {
    // best-effort: The processor writes its own error onto the import row; nothing to add here.
  }
}

/** Clear an import wedged in `processing` so the user can start a clean one. */
export async function cancelImport(adminUserId: string, input: {
  targetUserId: string;
  importId: string;
  reason: string;
}): Promise<void> {
  const reason = requireReason(input.reason);

  const db = await getDb();
  const job = await db.query.imports.findFirst({
    where: and(
      eq(imports.id, input.importId),
      eq(imports.userId, input.targetUserId)
    ),
    columns: { id: true, status: true, importType: true },
  });
  if (!job) throw new Error("No such import.");

  await recordAdminAction({
    adminUserId,
    action: "import.cancel",
    targetUserId: input.targetUserId,
    resourceType: "import",
    resourceId: input.importId,
    detail: { fromStatus: job.status },
    reason,
  });

  await db
    .update(imports)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(eq(imports.id, input.importId));

}

/* -------------------------------------------------------------------------- onboarding */

/**
 * Walk an account back through setup.
 *
 * WORTH KNOWING BEFORE USING THIS: `needsOnboarding()` treats "has any contact or import"
 * as onboarded regardless of the timestamp, and backfills the column afterwards. On a
 * populated account this action therefore does nothing the user will ever see. It is for
 * accounts that stalled early — which is the only case where re-running setup helps anyway.
 */
export async function resetOnboarding(adminUserId: string, input: {
  targetUserId: string;
  scope: "onboarding" | "wizard" | "both";
  reason: string;
}): Promise<void> {
  const reason = requireReason(input.reason);
  await requireAccount(input.targetUserId);

  const values: Partial<typeof userSettings.$inferInsert> = { updatedAt: new Date() };
  if (input.scope === "onboarding" || input.scope === "both") {
    values.onboardingCompletedAt = null;
    values.onboardingStep = null;
    values.onboardingPath = null;
    values.tourStartedAt = null;
    values.tourStop = null;
    values.tourExitedAt = null;
    values.tourCompletedAt = null;
  }
  if (input.scope === "wizard" || input.scope === "both") {
    values.wizardCompletedAt = null;
    values.wizardOfferedAt = null;
    values.wizardStep = null;
  }

  await recordAdminAction({
    adminUserId,
    action: "onboarding.reset",
    targetUserId: input.targetUserId,
    detail: { scope: input.scope },
    reason,
  });

  const db = await getDb();
  await db
    .update(userSettings)
    .set(values)
    .where(eq(userSettings.userId, input.targetUserId));

}

/* ------------------------------------------------------------------------ integrations */

/**
 * Force-clear a dead Gmail or Outlook connection so the user can reconnect cleanly.
 *
 * The same sequence the user's own disconnect runs (`provider-disconnect.ts`, privacy audit
 * F-12): this used to delete only the connection row, leaving the grant live at Google and the
 * calendar sources, email insights and confirmation-email scan behind. The token is decrypted
 * only inside the revoke call and never logged. Nothing the user imported is deleted
 * (`alsoDelete` is the user's own choice).
 */
export async function disconnectIntegration(adminUserId: string, input: {
  targetUserId: string;
  provider: "gmail" | "outlook";
  reason: string;
}): Promise<void> {
  const reason = requireReason(input.reason);
  await requireAccount(input.targetUserId);

  await recordAdminAction({
    adminUserId,
    action: "integration.disconnect",
    targetUserId: input.targetUserId,
    resourceType: input.provider,
    detail: { provider: input.provider },
    reason,
  });

  if (input.provider === "gmail") await disconnectGoogleForUser(input.targetUserId);
  else await disconnectMicrosoftForUser(input.targetUserId);

}

/** Silence a calendar feed that is erroring on every sync, without deleting the user's URL. */
export async function setCalendarFeedEnabled(adminUserId: string, input: {
  targetUserId: string;
  subscriptionId: string;
  enabled: boolean;
  reason: string;
}): Promise<void> {
  const reason = requireReason(input.reason);

  const db = await getDb();
  const sub = await db.query.calendarSubscriptions.findFirst({
    where: and(
      eq(calendarSubscriptions.id, input.subscriptionId),
      eq(calendarSubscriptions.userId, input.targetUserId)
    ),
    columns: { id: true, label: true },
  });
  if (!sub) throw new Error("No such calendar subscription.");

  await recordAdminAction({
    adminUserId,
    action: input.enabled ? "calendar.enable" : "calendar.disable",
    targetUserId: input.targetUserId,
    resourceType: "calendar_subscription",
    resourceId: input.subscriptionId,
    reason,
  });

  await db
    .update(calendarSubscriptions)
    .set({ enabled: input.enabled ? 1 : 0, updatedAt: new Date() })
    .where(eq(calendarSubscriptions.id, input.subscriptionId));

}

/* ------------------------------------------------------------------ account lifecycle */

/**
 * Suspend or restore an account.
 *
 * Enforced in `requireUserId()` (`src/lib/auth.ts`), not in a layout: layouts do not run
 * for Server Action POSTs, and `requireUserId` is the one function every page, action and
 * route handler already funnels through. It already loads the settings row, so the check
 * costs nothing.
 */
export async function setAccountSuspended(adminUserId: string, input: {
  targetUserId: string;
  suspended: boolean;
  reason: string;
}): Promise<{ suspendedAt: Date | null }> {
  const reason = requireReason(input.reason);
  assertNotOperator(adminUserId, input.targetUserId);
  await requireAccount(input.targetUserId);

  const suspendedAt = input.suspended ? new Date() : null;

  await recordAdminAction({
    adminUserId,
    action: input.suspended ? "account.suspend" : "account.unsuspend",
    targetUserId: input.targetUserId,
    reason,
  });

  const db = await getDb();
  await db
    .update(userSettings)
    .set({
      suspendedAt,
      suspendedReason: input.suspended ? reason : null,
      suspendedBy: input.suspended ? adminUserId : null,
      updatedAt: new Date(),
    })
    .where(eq(userSettings.userId, input.targetUserId));

  return { suspendedAt };
}

/**
 * Delete every trace of an account's Orbit data.
 *
 * `confirmEmail` must match the account's own email — or its user id when it has none
 * (case-insensitive). That is not ceremony: the
 * roster is a list of near-identical rows, and the failure mode this guards against is
 * deleting the account next to the one you meant.
 *
 * The audit row is written first, because `purgeUserData` deletes `user_settings` — and
 * that module deliberately preserves `admin_audit_log` rows, so this remains the only
 * lasting record that the account existed and who removed it.
 *
 * Does NOT delete the Clerk account. The user can still sign in; they will land in
 * onboarding with an empty workspace.
 */
export async function deleteAccount(adminUserId: string, input: {
  targetUserId: string;
  confirmEmail: string;
  reason: string;
}): Promise<void> {
  const reason = requireReason(input.reason, 8);
  assertNotOperator(adminUserId, input.targetUserId);
  const account = await confirmAccountIdentity(input.targetUserId, input.confirmEmail);

  await recordAdminAction({
    adminUserId,
    action: "account.delete",
    targetUserId: input.targetUserId,
    detail: { email: account.email },
    reason,
  });

  await purgeUserData(input.targetUserId);
}

/**
 * Shared by `deleteAccount` and `hardDeleteAccount`: resolves the account and checks the
 * typed confirmation against it, so the operator cannot fire either action against the row
 * next to the one they meant.
 *
 * The confirmation is the account's email or, for an account with no email on file (its
 * `user.created` webhook never landed, or it signed up by phone), its user id. Both compare
 * case-insensitively, exactly like the dialog, so the dialog can never enable a button the
 * server then refuses.
 */
async function confirmAccountIdentity(targetUserId: string, confirmation: string) {
  const account = await requireAccount(targetUserId);
  const email = (account.email ?? "").trim().toLowerCase();
  const expected = email || targetUserId.trim().toLowerCase();
  if (confirmation.trim().toLowerCase() !== expected) {
    throw new Error(
      email
        ? "That email does not match this account."
        : "That user id does not match this account."
    );
  }
  return account;
}

/**
 * Hard-delete an account: every row this user's id touches, INCLUDING the fields
 * `deleteAccount` deliberately preserves (credentials, billing/subscription links, the
 * suspension record, the Clerk identity mirror) — plus the Clerk login itself, so the person
 * can never sign in again. This is "delete the entire account," not "delete their data."
 *
 * The DB purge runs before the Clerk API call, deliberately: if Clerk's `deleteUser` fails,
 * the account is left in a half-deleted state either way, and "all local data is gone, Clerk
 * login still works" is the safer half to be stuck in than "Clerk login is gone, but billing/
 * suspension/credentials are still sitting in `user_settings`" — the DB side is fully
 * idempotent to retry, so a failed Clerk call is a "run it again" note, not corruption.
 *
 * The audit row is written before either destructive step, since it is the one artifact that
 * legitimately outlives the account (see `purgeUserData`'s doc comment on `admin_audit_log`).
 */
export async function hardDeleteAccount(adminUserId: string, input: {
  targetUserId: string;
  confirmEmail: string;
  reason: string;
}): Promise<void> {
  const reason = requireReason(input.reason, 20);
  assertNotOperator(adminUserId, input.targetUserId);
  const account = await confirmAccountIdentity(input.targetUserId, input.confirmEmail);

  await recordAdminAction({
    adminUserId,
    action: "account.hard_delete",
    targetUserId: input.targetUserId,
    detail: { email: account.email },
    reason,
  });

  await purgeUserData(input.targetUserId, { keepSettings: false });

  try {
    const clerk = await clerkClient();
    await clerk.users.deleteUser(input.targetUserId);
  } catch (err) {
    throw new Error(
      `Account data was permanently deleted, but removing the Clerk login failed: ${
        err instanceof Error ? err.message : String(err)
      }. Remove user ${input.targetUserId} manually in the Clerk dashboard.`
    );
  }
}

/* ---------------------------------------------------------------------- the audit trail */

export type AuditQuery = {
  action?: string;
  targetUserId?: string;
  page?: number;
  pageSize?: number;
};

export type AuditPage = {
  rows: Array<{
    id: string;
    adminUserId: string;
    action: string;
    targetUserId: string | null;
    targetEmail: string | null;
    resourceType: string | null;
    resourceId: string | null;
    detail: Record<string, unknown>;
    reason: string | null;
    createdAt: Date;
  }>;
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  /** Distinct action names present, for the filter bar. */
  actions: string[];
};

/**
 * The whole audit log, paginated and filterable.
 *
 * `getAuditTrail` in the actions module returns 25 rows for one account, which was right
 * when the console could perform two kinds of write. With fourteen, a per-account window
 * stops being a record you can answer questions from.
 *
 * The target email is LEFT JOINed rather than stored on the row: an account can be deleted,
 * and `purgeUserData` deliberately spares these rows, so the join simply yields null and the
 * entry survives as "some account that no longer exists" — which is the honest rendering.
 */
/** `and()` needs at least one operand; this is the always-true seed. */
function sqlTrue() {
  return sql`true`;
}

export async function loadAuditLog(query: AuditQuery = {}): Promise<AuditPage> {
  const db = await getDb();
  const pageSize = Math.min(Math.max(query.pageSize ?? 50, 1), 200);
  const page = Math.max(query.page ?? 1, 1);

  const filters = [sqlTrue()];
  if (query.action) filters.push(eq(adminAuditLog.action, query.action));
  if (query.targetUserId) {
    filters.push(eq(adminAuditLog.targetUserId, query.targetUserId));
  }
  const where = and(...filters);

  const [rows, totalAgg, actionRows] = await Promise.all([
    db
      .select({
        id: adminAuditLog.id,
        adminUserId: adminAuditLog.adminUserId,
        action: adminAuditLog.action,
        targetUserId: adminAuditLog.targetUserId,
        targetEmail: userSettings.email,
        resourceType: adminAuditLog.resourceType,
        resourceId: adminAuditLog.resourceId,
        detail: adminAuditLog.detail,
        reason: adminAuditLog.reason,
        createdAt: adminAuditLog.createdAt,
      })
      .from(adminAuditLog)
      .leftJoin(userSettings, eq(userSettings.userId, adminAuditLog.targetUserId))
      .where(where)
      .orderBy(desc(adminAuditLog.createdAt))
      .limit(pageSize)
      .offset((page - 1) * pageSize),

    db
      .select({ n: sql<number>`count(*)::int` })
      .from(adminAuditLog)
      .where(where),

    db
      .selectDistinct({ action: adminAuditLog.action })
      .from(adminAuditLog)
      .orderBy(adminAuditLog.action),
  ]);

  const total = totalAgg[0]?.n ?? 0;

  return {
    rows: rows.map((r) => ({
      ...r,
      detail: (r.detail ?? {}),
    })),
    total,
    page,
    pageSize,
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
    actions: actionRows.map((r) => r.action),
  };
}
