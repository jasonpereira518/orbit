/**
 * Closing an account, from every door, cancels its billing (privacy audit F-01).
 *
 * Only Settings → Delete account used to cancel a Stripe subscription. The Clerk `user.deleted`
 * webhook, the admin hard-delete and the orphan sweep all run `purgeUserData(userId,
 * { keepSettings: false })`, which deleted `stripe_customer_id` (the one link to the
 * subscription) without a Stripe call, so a person who deleted their account from Clerk's own
 * page went on being charged with no account left to cancel from.
 *
 * Pins, against PGlite with Stripe stood in for:
 * - a closing purge cancels BEFORE the settings row is gone, and leaves nothing queued;
 * - a Stripe failure does not stop the erasure: the customer id alone is queued, the hourly
 *   retry drains it on success and counts attempts on failure, and three failures raise
 *   `billing.cancel_stuck` in the ops sweep;
 * - a "Delete data" that keeps the account cancels nothing.
 *
 * Run: npx tsx scripts/smoke-account-closure.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

import { eq, inArray } from "drizzle-orm";
import { getDb } from "../src/db";
import { billingCancellationQueue, userSettings } from "../src/db/schema";
import {
  BILLING_CANCEL_STUCK_ATTEMPTS,
  countStuckCancellations,
  retryQueuedCancellations,
  setSubscriptionCancellerForTests,
} from "../src/lib/billing-cancel";
import { evaluateOpsConditions } from "../src/lib/ops-alerts";
import { loadOpsSnapshot } from "../src/lib/ops-sweep";
import { purgeUserData } from "../src/lib/user-data";

const CLOSING = "smoke-closure-closing";
const FAILING = "smoke-closure-stripe-down";
const KEEPING = "smoke-closure-keeps-account";
const CUSTOMERS = ["cus_smoke_closing", "cus_smoke_down", "cus_smoke_keeps"];

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

/** Records each cancel, and whether the settings row (the link to the customer) still existed. */
function recordingCanceller(opts: { throws?: boolean } = {}) {
  const calls: Array<{ customerId: string; settingsPresent: boolean }> = [];
  setSubscriptionCancellerForTests(async (customerId) => {
    const db = await getDb();
    const row = await db.query.userSettings.findFirst({ where: eq(userSettings.stripeCustomerId, customerId) });
    calls.push({ customerId, settingsPresent: Boolean(row) });
    if (opts.throws) throw new Error("stripe is down");
  });
  return calls;
}

async function seedAccount(userId: string, customer: string) {
  const db = await getDb();
  await db.insert(userSettings).values({ userId, email: `${userId}@example.test`, stripeCustomerId: customer });
}

async function cleanup() {
  const db = await getDb();
  await db.delete(userSettings).where(inArray(userSettings.userId, [CLOSING, FAILING, KEEPING]));
  await db.delete(billingCancellationQueue).where(inArray(billingCancellationQueue.stripeCustomerId, CUSTOMERS));
}

run(async () => {
  await cleanup();
  const db = await getDb();

  console.log("A closing purge cancels billing before the link to it is deleted");
  await seedAccount(CLOSING, "cus_smoke_closing");
  let calls = recordingCanceller();
  await purgeUserData(CLOSING, { keepSettings: false });
  check("Stripe was asked to cancel once", calls.length === 1 && calls[0].customerId === "cus_smoke_closing", JSON.stringify(calls));
  check("…while the settings row still named the customer", calls[0]?.settingsPresent === true);
  check(
    "the settings row is gone afterwards",
    !(await db.query.userSettings.findFirst({ where: eq(userSettings.userId, CLOSING) }))
  );
  check(
    "nothing is queued when the cancel went through",
    !(await db.query.billingCancellationQueue.findFirst({ where: eq(billingCancellationQueue.stripeCustomerId, "cus_smoke_closing") }))
  );

  console.log("\nA Stripe failure queues the cancel and the erasure still completes");
  await seedAccount(FAILING, "cus_smoke_down");
  calls = recordingCanceller({ throws: true });
  await purgeUserData(FAILING, { keepSettings: false });
  check("the cancel was attempted", calls.length === 1);
  check(
    "the account's data is still erased",
    !(await db.query.userSettings.findFirst({ where: eq(userSettings.userId, FAILING) }))
  );
  let queued = await db.query.billingCancellationQueue.findFirst({
    where: eq(billingCancellationQueue.stripeCustomerId, "cus_smoke_down"),
  });
  check("the customer id is queued", queued?.attempts === 1 && Boolean(queued.lastError), JSON.stringify(queued));
  check("…and the queue row holds nothing else that names the person", queued !== undefined && Object.keys(queued).every((k) => !/user|email/i.test(k)));

  recordingCanceller({ throws: true });
  for (let i = 1; i < BILLING_CANCEL_STUCK_ATTEMPTS; i++) await retryQueuedCancellations({ now: new Date() });
  queued = await db.query.billingCancellationQueue.findFirst({ where: eq(billingCancellationQueue.stripeCustomerId, "cus_smoke_down") });
  check(`each failed retry counts (now ${BILLING_CANCEL_STUCK_ATTEMPTS})`, queued?.attempts === BILLING_CANCEL_STUCK_ATTEMPTS, String(queued?.attempts));
  check("it is counted as stuck", (await countStuckCancellations()) >= 1);
  const now = new Date();
  const snapshot = await loadOpsSnapshot(now, null);
  const alert = evaluateOpsConditions(snapshot, now).find((c) => c.id === "billing.cancel_stuck");
  check("the ops sweep pages billing.cancel_stuck", alert?.severity === "critical", JSON.stringify(alert));

  calls = recordingCanceller();
  const drained = await retryQueuedCancellations({ now: new Date() });
  check("a retry that succeeds drains the queue", drained.cancelled >= 1 && calls.some((c) => c.customerId === "cus_smoke_down"));
  check(
    "…and the row is gone",
    !(await db.query.billingCancellationQueue.findFirst({ where: eq(billingCancellationQueue.stripeCustomerId, "cus_smoke_down") }))
  );

  console.log("\nDeleting data but keeping the account cancels nothing");
  await seedAccount(KEEPING, "cus_smoke_keeps");
  calls = recordingCanceller();
  await purgeUserData(KEEPING, { keepSettings: true });
  check("no cancel when the account stays", calls.length === 0, JSON.stringify(calls));
  check(
    "the settings row and its customer id remain",
    (await db.query.userSettings.findFirst({ where: eq(userSettings.userId, KEEPING) }))?.stripeCustomerId === "cus_smoke_keeps"
  );

  setSubscriptionCancellerForTests(null);
  await cleanup();
  if (failures) {
    console.error(`\n${failures} account-closure check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll account-closure checks passed.");
});
