"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  acquisitionSpend,
  cashSnapshots,
  fundraisingInvestors,
  fundraisingRounds,
  nonDilutiveFunding,
  startupExpenses,
  userSettings,
} from "@/db/schema";
import { requireAdminUserId } from "@/lib/admin";
import { churnOverrideOwner } from "@/lib/admin-yc-metrics";
import { requireClientDate } from "@/lib/input/dates";
import { parseInput, type ParsedInput } from "@/lib/action";
import { UserFacingError } from "@/lib/errors";
import {
  FUNDRAISING_ROUND_STATUSES,
  NON_DILUTIVE_FORMS,
  NON_DILUTIVE_KINDS,
  acquisitionSpendInputSchema,
  cashSnapshotInputSchema,
  estimatedChurnInputSchema,
  fundingIdInputSchema,
  fundraisingInvestorInputSchema,
  fundraisingRoundInputSchema,
  investorIdInputSchema,
  investorReceivedInputSchema,
  loanRepaymentInputSchema,
  nonDilutiveFundingInputSchema,
  roundStatusInputSchema,
  startupExpenseInputSchema,
} from "@/lib/admin-finance-input";

/**
 * The shape gate's verdict (`@/lib/admin-finance-input`): the parsed value, or the generic
 * "that didn't look right" refusal for a payload no form produces. Runs right after
 * `requireAdminUserId()` and before any read or write; the value checks below still follow.
 */
function shapeOf<T>(parsed: ParsedInput<T>): T {
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  return parsed.value;
}

/**
 * Every write below used to trust its input outright — fine for the forms, which already
 * check client-side, but every export here is a Server Action and therefore reachable by a
 * direct POST that skips the form entirely (the same reason every export re-asserts
 * `requireAdminUserId()`). A garbage value written here doesn't fail loudly; it just quietly
 * corrupts burn, CAC, LTV, or fundraising-progress math the next time someone reads it.
 */
function requirePositiveAmount(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0 || value > 100_000_000) {
    throw new Error(`${label} must be a number greater than zero.`);
  }
  return value;
}

function requireNonNegativeAmount(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0 || value > 100_000_000) {
    throw new Error(`${label} must be zero or a positive number.`);
  }
  return value;
}

function requirePercent(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    throw new Error(`${label} must be a percentage between 0 and 100.`);
  }
  return value;
}

function requireNonEmpty(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${label} is required.`);
  return trimmed;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Shape-check an id before it reaches a query. Without this a malformed value reaches
 * Postgres and comes back as a raw `invalid input syntax for type uuid`, which is a
 * database error surfacing as a page crash rather than a message anyone can act on.
 */
function requireUuid(value: string, label: string): string {
  if (!UUID_RE.test(value ?? "")) throw new Error(`${label} is not a valid id.`);
  return value;
}

/**
 * Parse a date the form supplied. Rejects unparseable strings, anything before 2000 (a
 * mistyped year, not a real commitment) and anything more than a year out — a scheduled
 * wire is legitimate, a typo'd `2206` is not.
 */
function requireDate(value: string, label: string): Date {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new Error(`${label} is not a valid date.`);
  const year = parsed.getUTCFullYear();
  if (year < 2000) throw new Error(`${label} looks mistyped — it is before 2000.`);
  if (parsed.getTime() > Date.now() + 365 * 24 * 60 * 60 * 1000) {
    throw new Error(`${label} is more than a year in the future.`);
  }
  return parsed;
}

function requireOptionalDate(value: string | undefined | null, label: string): Date | null {
  if (!value) return null;
  return requireDate(value, label);
}

function requireOneOf<T extends string>(
  value: string,
  allowed: readonly T[],
  label: string
): T {
  if (!allowed.includes(value as T)) {
    throw new Error(`${label} must be one of: ${allowed.join(", ")}.`);
  }
  return value as T;
}

export async function addStartupExpenseAction(rawInput: {
  category: string;
  amountUsd: number;
  incurredAt: string;
  note?: string;
}): Promise<{ ok: true }> {
  await requireAdminUserId();
  const input = shapeOf(parseInput(startupExpenseInputSchema, rawInput, "admin-yc.addStartupExpenseAction"));
  const db = await getDb();

  await db.insert(startupExpenses).values({
    category: requireNonEmpty(input.category, "Category"),
    amountUsd: requirePositiveAmount(input.amountUsd, "Amount"),
    incurredAt: requireClientDate(input.incurredAt, "date"),
    note: input.note?.trim() || null,
  });

  revalidatePath("/admin/yc/runway");
  return { ok: true };
}

export async function setCashSnapshotAction(rawInput: {
  balanceUsd: number;
  asOf: string;
}): Promise<{ ok: true }> {
  await requireAdminUserId();
  const input = shapeOf(parseInput(cashSnapshotInputSchema, rawInput, "admin-yc.setCashSnapshotAction"));
  const db = await getDb();

  await db.insert(cashSnapshots).values({
    balanceUsd: requireNonNegativeAmount(input.balanceUsd, "Cash balance"),
    asOf: requireClientDate(input.asOf, "as-of date"),
  });

  revalidatePath("/admin/yc/runway");
  return { ok: true };
}

/**
 * Log one month of acquisition spend.
 *
 * The row belongs to exactly ONE calendar month: `created_at` is stamped at that month's
 * first instant, which is what `monthlyCosts` and `cacFor` attribute by. (The form used to
 * write "the 30 days ending now" for every entry, so a row logged on the 10th overlapped two
 * months and was counted in both.) `period_start` / `period_end` are still filled — with the
 * month's bounds — so anything reading them keeps working.
 */
export async function addAcquisitionSpendAction(rawInput: {
  channel: string;
  amountUsd: number;
  /** `YYYY-MM`, a month that has started (UTC). */
  month: string;
}): Promise<{ ok: true }> {
  await requireAdminUserId();
  const input = shapeOf(parseInput(acquisitionSpendInputSchema, rawInput, "admin-yc.addAcquisitionSpendAction"));
  const db = await getDb();

  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(input.month ?? "");
  if (!match) throw new Error("Month must look like 2026-09.");
  const monthStartAt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  const nextMonthAt = new Date(Date.UTC(Number(match[1]), Number(match[2]), 1));
  if (monthStartAt.getTime() > Date.now()) throw new Error("That month hasn’t started yet.");

  await db.insert(acquisitionSpend).values({
    channel: requireNonEmpty(input.channel, "Channel"),
    amountUsd: requirePositiveAmount(input.amountUsd, "Amount"),
    periodStart: monthStartAt,
    periodEnd: new Date(nextMonthAt.getTime() - 1),
    createdAt: monthStartAt,
  });

  revalidatePath("/admin/yc/economics");
  revalidatePath("/admin/yc/runway");
  revalidatePath("/admin/billing/costs");
  revalidatePath("/admin/billing");
  return { ok: true };
}

/**
 * Set the typed monthly-churn estimate.
 *
 * The column is per-admin (no `site_settings` column without a schema change), so the value
 * is written to the row that currently OWNS it — the first admin in `ADMIN_USER_IDS` order
 * with a value set, else the caller — which is also the row `loadChurnOverride` reads. Every
 * admin therefore sees and edits one number.
 */
export async function setEstimatedChurnAction(rawInput: {
  monthlyChurnPct: number;
}): Promise<{ ok: true }> {
  const adminUserId = await requireAdminUserId();
  const input = shapeOf(parseInput(estimatedChurnInputSchema, rawInput, "admin-yc.setEstimatedChurnAction"));
  const db = await getDb();
  const monthlyChurnPct = requirePercent(input.monthlyChurnPct, "Estimated monthly churn");
  const ownerId = await churnOverrideOwner(adminUserId);

  await db
    .insert(userSettings)
    .values({ userId: ownerId, estimatedMonthlyChurnPct: monthlyChurnPct })
    .onConflictDoUpdate({
      target: userSettings.userId,
      set: { estimatedMonthlyChurnPct: monthlyChurnPct, updatedAt: new Date() },
    });

  revalidatePath("/admin/yc/economics");
  return { ok: true };
}

export async function createFundraisingRoundAction(rawInput: {
  name: string;
  targetUsd: number;
}): Promise<{ ok: true }> {
  await requireAdminUserId();
  const input = shapeOf(parseInput(fundraisingRoundInputSchema, rawInput, "admin-yc.createFundraisingRoundAction"));
  const db = await getDb();

  await db.insert(fundraisingRounds).values({
    name: requireNonEmpty(input.name, "Round name"),
    targetUsd: requirePositiveAmount(input.targetUsd, "Target"),
  });

  revalidatePath("/admin/yc/fundraising");
  return { ok: true };
}

/**
 * Confirm a round exists before writing a child row against it.
 *
 * The FK would catch a bad id anyway, but only as a raw constraint violation from the
 * driver. Every other guard in this file exists to turn a direct POST into a sentence;
 * this one does the same for the id.
 */
async function requireRound(roundId: string) {
  const db = await getDb();
  const round = await db.query.fundraisingRounds.findFirst({
    where: eq(fundraisingRounds.id, requireUuid(roundId, "Round")),
  });
  if (!round) throw new Error("That round no longer exists.");
  return round;
}

export async function addFundraisingInvestorAction(rawInput: {
  roundId: string;
  name: string;
  amountUsd: number;
  committedAt: string;
  receivedAt?: string | null;
  note?: string;
}): Promise<{ ok: true }> {
  await requireAdminUserId();
  const input = shapeOf(parseInput(fundraisingInvestorInputSchema, rawInput, "admin-yc.addFundraisingInvestorAction"));
  const round = await requireRound(input.roundId);
  const db = await getDb();

  await db.insert(fundraisingInvestors).values({
    roundId: round.id,
    name: requireNonEmpty(input.name, "Investor"),
    amountUsd: requirePositiveAmount(input.amountUsd, "Amount"),
    committedAt: requireDate(input.committedAt, "Committed"),
    receivedAt: requireOptionalDate(input.receivedAt, "Received"),
    note: input.note?.trim() || null,
  });

  revalidatePath("/admin/yc/fundraising");
  return { ok: true };
}

/**
 * Mark a commitment as actually wired, or (with a null date) walk that back.
 *
 * `receivedAt` is what separates "In the bank" from "Committed, not received" on the
 * Funding page — before this action existed both columns were the same number wearing
 * two labels.
 */
export async function markInvestorReceivedAction(rawInput: {
  investorId: string;
  receivedAt: string | null;
}): Promise<{ ok: true }> {
  await requireAdminUserId();
  const input = shapeOf(parseInput(investorReceivedInputSchema, rawInput, "admin-yc.markInvestorReceivedAction"));
  const db = await getDb();

  await db
    .update(fundraisingInvestors)
    .set({ receivedAt: requireOptionalDate(input.receivedAt, "Received") })
    .where(eq(fundraisingInvestors.id, requireUuid(input.investorId, "Commitment")));

  revalidatePath("/admin/yc/fundraising");
  return { ok: true };
}

export async function deleteFundraisingInvestorAction(rawInput: {
  investorId: string;
}): Promise<{ ok: true }> {
  await requireAdminUserId();
  const input = shapeOf(parseInput(investorIdInputSchema, rawInput, "admin-yc.deleteFundraisingInvestorAction"));
  const db = await getDb();

  await db
    .delete(fundraisingInvestors)
    .where(eq(fundraisingInvestors.id, requireUuid(input.investorId, "Commitment")));

  revalidatePath("/admin/yc/fundraising");
  return { ok: true };
}

/**
 * Close a round, or reopen one closed by mistake.
 *
 * `status` and `closed_at` have existed since the table was created and were written by
 * nothing — every round read as permanently "open", and the page printed that dead
 * literal in its own title.
 */
export async function setFundraisingRoundStatusAction(rawInput: {
  roundId: string;
  status: "open" | "closed";
}): Promise<{ ok: true }> {
  await requireAdminUserId();
  const input = shapeOf(parseInput(roundStatusInputSchema, rawInput, "admin-yc.setFundraisingRoundStatusAction"));
  const round = await requireRound(input.roundId);
  const status = requireOneOf(input.status, FUNDRAISING_ROUND_STATUSES, "Status");
  const db = await getDb();

  await db
    .update(fundraisingRounds)
    .set({ status, closedAt: status === "closed" ? new Date() : null })
    .where(eq(fundraisingRounds.id, round.id));

  revalidatePath("/admin/yc/fundraising");
  return { ok: true };
}

/**
 * Record money that cost no equity: a grant, a prize, cloud or model credits, accelerator
 * cash, or a loan.
 *
 * `form` is validated separately from `kind` because it is the field that changes the
 * arithmetic — an `in_kind` row never enters the cash total. See the schema comment on
 * `nonDilutiveFunding` for why the two are not one column.
 */
export async function addNonDilutiveFundingAction(rawInput: {
  source: string;
  kind: string;
  form: string;
  amountUsd: number;
  awardedAt: string;
  receivedAt?: string | null;
  expiresAt?: string | null;
  repayable?: boolean;
  note?: string;
}): Promise<{ ok: true }> {
  await requireAdminUserId();
  const input = shapeOf(parseInput(nonDilutiveFundingInputSchema, rawInput, "admin-yc.addNonDilutiveFundingAction"));
  const db = await getDb();

  const awardedAt = requireDate(input.awardedAt, "Awarded");
  const expiresAt = requireOptionalDate(input.expiresAt, "Expires");
  if (expiresAt && expiresAt.getTime() <= awardedAt.getTime()) {
    throw new Error("Expiry must be after the award date.");
  }

  await db.insert(nonDilutiveFunding).values({
    source: requireNonEmpty(input.source, "Source"),
    kind: requireOneOf(input.kind, NON_DILUTIVE_KINDS, "Kind"),
    form: requireOneOf(input.form, NON_DILUTIVE_FORMS, "Form"),
    repayable: input.repayable === true,
    amountUsd: requirePositiveAmount(input.amountUsd, "Amount"),
    awardedAt,
    receivedAt: requireOptionalDate(input.receivedAt, "Received"),
    expiresAt,
    note: input.note?.trim() || null,
  });

  revalidatePath("/admin/yc/fundraising");
  return { ok: true };
}

/**
 * Record repayment against a loan or revenue-based financing.
 *
 * Absolute rather than incremental — the operator types what has been repaid in total, so
 * a double-submit corrects the figure instead of doubling it.
 */
export async function recordLoanRepaymentAction(rawInput: {
  id: string;
  repaidUsd: number;
}): Promise<{ ok: true }> {
  await requireAdminUserId();
  const input = shapeOf(parseInput(loanRepaymentInputSchema, rawInput, "admin-yc.recordLoanRepaymentAction"));
  const db = await getDb();
  const id = requireUuid(input.id, "Funding");

  const row = await db.query.nonDilutiveFunding.findFirst({
    where: eq(nonDilutiveFunding.id, id),
  });
  if (!row) throw new Error("That funding record no longer exists.");
  if (!row.repayable) throw new Error("That funding is not repayable.");

  const repaidUsd = requireNonNegativeAmount(input.repaidUsd, "Repaid");
  if (repaidUsd > row.amountUsd) {
    throw new Error("Repaid cannot exceed the amount borrowed.");
  }

  await db
    .update(nonDilutiveFunding)
    .set({ repaidUsd })
    .where(eq(nonDilutiveFunding.id, id));

  revalidatePath("/admin/yc/fundraising");
  return { ok: true };
}

export async function deleteNonDilutiveFundingAction(rawInput: {
  id: string;
}): Promise<{ ok: true }> {
  await requireAdminUserId();
  const input = shapeOf(parseInput(fundingIdInputSchema, rawInput, "admin-yc.deleteNonDilutiveFundingAction"));
  const db = await getDb();

  await db
    .delete(nonDilutiveFunding)
    .where(eq(nonDilutiveFunding.id, requireUuid(input.id, "Funding")));

  revalidatePath("/admin/yc/fundraising");
  return { ok: true };
}
