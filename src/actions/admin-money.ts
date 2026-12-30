"use server";

import { revalidatePath } from "next/cache";
import { requireAdminUserId } from "@/lib/admin";
import { setInfraCost } from "@/lib/infra-costs";
import { requireClientDate } from "@/lib/input/dates";
import { addStartupExpenseAction } from "@/actions/admin-yc";
import { parseInput } from "@/lib/action";
import { UserFacingError } from "@/lib/errors";
import { infraCostInputSchema, startupExpenseInputSchema } from "@/lib/admin-finance-input";

/**
 * Cost entry for the Money section.
 *
 * ONE FORM, TWO DESTINATIONS, because the two kinds of cost genuinely behave differently.
 * A monthly provider bill is upserted per provider per month — a restated bill has to
 * replace the earlier figure, not double it. A one-off is appended — upserting those would
 * silently collapse two real expenses that shared a category and a month.
 *
 * `requireAdminUserId` is called here rather than relied upon from the layout: layouts do
 * not re-run for Server Action POSTs, so the route guard does not cover this path.
 *
 * Every export in a "use server" file must be async. A single non-async export breaks every
 * export in the file, and tsc cannot see it.
 */

export async function setInfraCostAction(rawInput: {
  provider: string;
  month: string;
  amountUsd: number;
  note?: string;
}): Promise<{ ok: true }> {
  await requireAdminUserId();
  // The shape gate (`@/lib/admin-finance-input`), and the only check this bill had: a blank
  // provider, a negative or NaN amount, or one past the INTEGER cents column used to be stored
  // as posted (or fail as a raw database error).
  const parsed = parseInput(infraCostInputSchema, rawInput, "admin-money.setInfraCostAction");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const input = parsed.value;
  await setInfraCost({
    provider: input.provider,
    month: requireClientDate(input.month, "month"),
    // Entered in dollars because that is what the bill says; stored in cents because
    // floats do not survive being summed.
    amountCents: Math.round(input.amountUsd * 100),
    note: input.note?.trim() || null,
  });

  revalidatePath("/admin/billing/costs");
  revalidatePath("/admin/billing");
  return { ok: true };
}

export async function addOneOffCostAction(rawInput: {
  category: string;
  amountUsd: number;
  incurredAt: string;
  note?: string;
}): Promise<{ ok: true }> {
  // Gate and shape-check here too, rather than only inside the delegate: this export is its
  // own POST endpoint, and nothing below may run for a non-operator or a malformed payload.
  await requireAdminUserId();
  const parsed = parseInput(startupExpenseInputSchema, rawInput, "admin-money.addOneOffCostAction");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const input = parsed.value;
  // One insert path, with its validation (category, positive amount, date), shared with the
  // Runway form; this wrapper only adds the Money pages' revalidation.
  await addStartupExpenseAction(input);

  revalidatePath("/admin/billing/costs");
  revalidatePath("/admin/billing");
  // Runway reads the same rows through `monthlyCosts`, so it must not keep a stale burn.
  revalidatePath("/admin/yc/runway");
  return { ok: true };
}
