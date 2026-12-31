/**
 * What a checkout that wouldn't open leaves behind, and what the buyer is told.
 *
 * It lives outside the "use server" action file, which may only export actions, so a smoke can
 * call it. Server-only in practice (it reports and writes to the database); client components
 * take the type alone.
 */
import { isAdminUser } from "@/lib/admin-ids";
import { ERROR_SOURCES, recordErrorEvent } from "@/lib/error-events";
import { reportError } from "@/lib/report-error";
import { isViewingAsUser } from "@/lib/surface-visibility";

/**
 * `ref` is set when Orbit is at fault: the code goes to Tell Jason, so the words never have to
 * carry it. `error` alone is a refusal, shown as plain words. `admin` is there only for an admin who
 * isn't viewing as a user, and gets them the Details line: nothing else on the pricing pages knows
 * who is looking.
 */
export type CheckoutResult = { url: string } | { error: string; ref?: string; admin?: true };

/** Says nothing was charged, because that is the first thing anyone wonders. */
const DIDNT_OPEN = "Checkout didn’t open — you haven’t been charged. This one’s on us";

export async function checkoutFailed(err: unknown, userId: string, what: string): Promise<CheckoutResult> {
  const kind = stripeErrorKind(err);
  const ref = reportError(err, { where: "action.billing.checkout", userId, words: DIDNT_OPEN, extra: { plan: what, stripeCode: kind } });
  await recordErrorEvent({
    source: ERROR_SOURCES.stripeCheckout,
    kind,
    userId,
    message: err,
    context: { plan: what, ref },
  });
  const admin = isAdminUser(userId) && !(await isViewingAsUser(userId));
  return { error: DIDNT_OPEN, ref, ...(admin && { admin }) };
}

/**
 * Low-cardinality kind for a failed checkout: Stripe's own error `code` when it has one
 * (`resource_missing` is the live one — a price id from the wrong mode), else its `type`.
 */
function stripeErrorKind(err: unknown): string {
  const e = err as { code?: unknown; type?: unknown } | null;
  if (e && typeof e.code === "string") return e.code;
  if (e && typeof e.type === "string") return e.type;
  return "unknown";
}
