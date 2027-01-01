/**
 * What the grant dialogs tell the admin when Stripe let a grant down. The server saves the same
 * words with the error behind them. Import-free: the dialogs are client components.
 */

/** The end of a sentence that starts with what was granted. */
export const MAY_STILL_BE_CHARGED = "a subscription may still be charging them; check in Stripe";
export const STRIPE_NOT_CHECKED = "Stripe could not be reached to check for a subscription — check it in Stripe after granting.";
