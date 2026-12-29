/**
 * What a checkout that wouldn't open leaves behind, and what the buyer is told.
 *
 * It lives outside the "use server" action file, which may only export actions, so a smoke can
 * call it. Server-only in practice (it reports and writes to the database); client components
 * take the type alone.
 */
import { ERROR_SOURCES, recordErrorEvent } from "@/lib/error-events";
import { reportError } from "@/lib/report-error";

/**
 * `problem` is set when `checkoutFailed` answered: Orbit is at fault, and the code goes to
 * Tell Jason so the words never have to carry it. `error` alone is shown as plain words: a
 * refusal, or whatever plan switching has to say, which reports its own faults.
 */
export type CheckoutResult = { url: string } | { error: string; problem?: { ref: string } };

/** Says nothing was charged, because that is the first thing anyone wonders. */
const DIDNT_OPEN = "Checkout didn’t open — you haven’t been charged. This one’s on us";

export async function checkoutFailed(err: unknown, userId: string, what: string): Promise<CheckoutResult> {
  const kind = stripeErrorKind(err);
  const ref = reportError(err, { where: "action.billing.checkout", userId, extra: { plan: what, stripeCode: kind } });
  await recordErrorEvent({
    source: ERROR_SOURCES.stripeCheckout,
    kind,
    userId,
    message: err,
    context: { plan: what, ref },
  });
  return { error: DIDNT_OPEN, problem: { ref } };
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
