/**
 * The input boundary of the admin finance Server Actions: the YC console's runway, economics
 * and fundraising writes (`src/actions/admin-yc.ts`) and the Money section's cost entry
 * (`src/actions/admin-money.ts`).
 *
 * Every export there re-asserts `requireAdminUserId()` because a Server Action is a public POST
 * endpoint; the same fact means its arguments are whatever got posted. These schemas are the
 * SHAPE gate `parseInput(schema, …)` runs right after that gate and before any read or write:
 * the right keys (`strictObject`, so a key the forms never send is refused rather than carried
 * along), the right types, bounded strings, finite numbers, and the closed sets (non-dilutive
 * kind and form, round status) taken from the constants below, which the actions use too.
 *
 * Value-level rules stay where they were and still run after this, because they give the
 * operator a sentence: an amount must be positive and under the 100M sanity cap, a percentage
 * 0–100, a date real and not a typo'd year, a month `YYYY-MM`, a round must still exist. The
 * numeric ceilings here sit far above those caps, so the gate only turns a payload no form
 * produces (a string amount, Infinity, a megabyte of "note") into the generic message.
 *
 * Pure (zod and constants only), so smoke tests can import it without a database.
 */
import { z } from "zod";

/** The kinds of money that cost no equity (`non_dilutive_funding.kind`). */
export const NON_DILUTIVE_KINDS = ["credit", "grant", "prize", "accelerator", "loan", "other"] as const;
/** Whether it arrives as cash or as credits/services (`non_dilutive_funding.form`). */
export const NON_DILUTIVE_FORMS = ["cash", "in_kind"] as const;
/** A fundraising round's lifecycle (`fundraising_rounds.status`). */
export const FUNDRAISING_ROUND_STATUSES = ["open", "closed"] as const;

/**
 * One recurring provider bill, stored in INTEGER cents (`infra_costs.amount_cents`). A value
 * past about $21.4M overflowed that column as a raw database error, and a negative or NaN one
 * was stored as entered, so this is the bill's own bound, not just a shape check.
 */
export const INFRA_COST_MAX_USD = 20_000_000;

/** Far above the actions' 100M sanity cap: their own messages still fire for real typos. */
const AMOUNT_CEILING = 1_000_000_000;
/** Labels (category, channel, provider, round, investor, source): one line of text. */
const LABEL_MAX = 200;
/** A free-text note on a cost or a commitment. */
const NOTE_MAX = 2_000;

/** A dollar figure: finite (zod 4 refuses NaN and ±Infinity), sign and cap left to the action. */
const amount = z.number().gte(-AMOUNT_CEILING).lte(AMOUNT_CEILING);
const label = z.string().max(LABEL_MAX);
const note = z.string().max(NOTE_MAX);
/** A date string as a form sends it (ISO instant or yyyy-mm-dd); the action checks the value. */
const clientDate = z.string().max(64);
/** A row id; the action checks it is a uuid and names the field when it is not. */
const id = z.string().max(64);

export const startupExpenseInputSchema = z.strictObject({
  category: label,
  amountUsd: amount,
  incurredAt: clientDate,
  note: note.optional(),
});

export const cashSnapshotInputSchema = z.strictObject({
  balanceUsd: amount,
  asOf: clientDate,
});

export const acquisitionSpendInputSchema = z.strictObject({
  channel: label,
  amountUsd: amount,
  /** `YYYY-MM`; the action checks the pattern and that the month has started. */
  month: z.string().max(16),
});

export const estimatedChurnInputSchema = z.strictObject({
  monthlyChurnPct: amount,
});

export const fundraisingRoundInputSchema = z.strictObject({
  name: label,
  targetUsd: amount,
});

export const fundraisingInvestorInputSchema = z.strictObject({
  roundId: id,
  name: label,
  amountUsd: amount,
  committedAt: clientDate,
  receivedAt: clientDate.nullish(),
  note: note.optional(),
});

export const investorReceivedInputSchema = z.strictObject({
  investorId: id,
  receivedAt: clientDate.nullable(),
});

export const investorIdInputSchema = z.strictObject({ investorId: id });

export const roundStatusInputSchema = z.strictObject({
  roundId: id,
  status: z.enum(FUNDRAISING_ROUND_STATUSES),
});

export const nonDilutiveFundingInputSchema = z.strictObject({
  source: label,
  kind: z.enum(NON_DILUTIVE_KINDS),
  form: z.enum(NON_DILUTIVE_FORMS),
  amountUsd: amount,
  awardedAt: clientDate,
  receivedAt: clientDate.nullish(),
  expiresAt: clientDate.nullish(),
  repayable: z.boolean().optional(),
  note: note.optional(),
});

export const loanRepaymentInputSchema = z.strictObject({
  id,
  repaidUsd: amount,
});

export const fundingIdInputSchema = z.strictObject({ id });

/**
 * `setInfraCostAction`. Unlike the YC writes there was no value check behind this one, so the
 * bounds are real here: a provider that is not blank, and a bill from $0 to the column's range.
 */
export const infraCostInputSchema = z.strictObject({
  provider: label.refine((v) => v.trim().length > 0, { message: "Provider is required" }),
  month: clientDate,
  amountUsd: z.number().gte(0).lte(INFRA_COST_MAX_USD),
  note: note.optional(),
});
