/**
 * Orbit Lifetime is granted and revoked by an admin only (pricing v2):
 *
 *  - The preview tells the admin what will happen first, including the date a live
 *    subscription will end.
 *  - Granting to a subscriber sets the subscription to end at its period end (never now,
 *    never refunded), and both actions land in the audit log.
 *  - Comping Pro or Max ends a live subscription the same way; taking a comp away leaves it be.
 *  - Revoking a PURCHASED Lifetime needs an explicit second confirmation.
 *  - Lifetime is Max without managed AI, and granting it queues the upgrade celebration.
 *
 * Stripe is a fake; every call is recorded. Run: npx tsx scripts/smoke-admin-lifetime.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import type Stripe from "stripe";

const ADMIN = "smoke-al-admin";
const FREE = "smoke-al-free";
const SUBSCRIBER = "smoke-al-subscriber";
const BUYER = "smoke-al-buyer";
const COMPED = "smoke-al-comped";
const PERIOD_END = Math.floor(Date.now() / 1000) + 12 * 86_400;

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
  }
}

function fakeStripe() {
  const sub = {
    id: "sub_al", object: "subscription", status: "active", created: 1, cancel_at_period_end: false, cancel_at: null,
    metadata: { orbit_plan: "orbit" }, customer: "cus_al",
    items: { data: [{ id: "si_al", quantity: 1, current_period_end: PERIOD_END,
      price: { id: "price_pro", lookup_key: "orbit_pro_monthly_v2", unit_amount: 899, currency: "usd", recurring: { interval: "month", interval_count: 1 } } }] },
  } as unknown as Stripe.Subscription;
  const updates: Array<{ id: string; params: Stripe.SubscriptionUpdateParams }> = [];
  return {
    updates,
    stripe: {
      list: async () => [sub],
      update: async (id: string, params: Stripe.SubscriptionUpdateParams) => {
        updates.push({ id, params });
        return { ...sub, cancel_at_period_end: true } as Stripe.Subscription;
      },
      cancel: async () => sub,
      portal: async () => ({ url: null }),
      priceFor: async () => "price_x",
      portalConfiguration: async () => undefined,
    },
  };
}

run(async () => {
  const { and, eq, inArray } = await import("drizzle-orm");
  const { getDb } = await import("../src/db");
  const { adminAuditLog, planUpgradeEvents, userSettings } = await import("../src/db/schema");
  const { grantLifetime, previewLifetime, revokeLifetime, setComp } = await import("../src/lib/admin-lifetime");
  const { getEntitlements } = await import("../src/lib/entitlements");
  const { STRIPE_NOT_CHECKED } = await import("../src/lib/subscription-warnings");
  const { setErrorSaver } = await import("../src/lib/user-errors/hook");

  const db = await getDb();
  const users = [FREE, SUBSCRIBER, BUYER, COMPED];
  const reset = async () => {
    await db.delete(adminAuditLog).where(inArray(adminAuditLog.targetUserId, users));
    await db.delete(planUpgradeEvents).where(inArray(planUpgradeEvents.userId, users));
    await db.delete(userSettings).where(inArray(userSettings.userId, users));
  };
  await reset();
  await db.insert(userSettings).values([
    { userId: FREE, email: "free@example.test" },
    { userId: SUBSCRIBER, stripeCustomerId: "cus_al", subscriptionPlan: "orbit", subscriptionStatus: "active" },
    { userId: BUYER, lifetimePurchasedAt: new Date("2026-05-01") },
    { userId: COMPED, stripeCustomerId: "cus_al_comped", subscriptionPlan: "orbit", subscriptionStatus: "active" },
  ]);
  const audit = async (userId: string, action: string) =>
    db.select().from(adminAuditLog).where(and(eq(adminAuditLog.targetUserId, userId), eq(adminAuditLog.action, action)));

  console.log("Granting Lifetime to a Free account");
  const freePreview = await previewLifetime(FREE, { stripe: fakeStripe().stripe });
  check("the preview says nothing changes in Stripe", freePreview.subscription.kind === "none" && freePreview.plan === "free", freePreview);
  const g1 = await grantLifetime(ADMIN, { targetUserId: FREE, reason: "early supporter" }, { stripe: fakeStripe().stripe });
  check("granted, with no subscription to end", g1.subscription === "none");
  const ent = await getEntitlements(FREE);
  check("the account is Lifetime: Max features, API included", ent.plan === "lifetime" && ent.canUseApi && ent.contactLimit === null);
  check("…with included AI on its own allowance, and no packs", ent.canUseHostedAi && !ent.canBuyCreditPacks);
  const [grantRow] = await audit(FREE, "lifetime.grant");
  check("the grant is in the audit log, with the reason", grantRow?.adminUserId === ADMIN && grantRow.reason === "early supporter" &&
    (grantRow.detail as { from?: string })?.from === "free", grantRow);
  const [celebrate] = await db.select().from(planUpgradeEvents).where(eq(planUpgradeEvents.userId, FREE));
  check("…and the upgrade celebration is queued for Lifetime", celebrate?.plan === "lifetime", celebrate);

  console.log("\nGranting Lifetime to a Pro subscriber");
  const fake = fakeStripe();
  const subPreview = await previewLifetime(SUBSCRIBER, { stripe: fake.stripe });
  check("the preview shows the subscription ending at its period end, with the date",
    subPreview.subscription.kind === "ends_at_period_end" && subPreview.subscription.periodEnd === PERIOD_END &&
      subPreview.subscription.plan === "orbit", subPreview.subscription);
  check("…and previewing changes nothing", fake.updates.length === 0);
  /** The words saved when Stripe can't be asked while the dialog opens. */
  const savedWithStripeDown = async () => {
    const words: Array<string | null> = [];
    setErrorSaver((e) => words.push(e.words));
    const seen = await previewLifetime(SUBSCRIBER, { stripe: { ...fake.stripe, list: async () => { throw new Error("stripe is down"); } } });
    setErrorSaver(null);
    return { kind: seen.subscription.kind, words };
  };
  const beforeGrant = await savedWithStripeDown();
  check("with Stripe down the grant dialog says so, and that is saved",
    beforeGrant.kind === "error" && beforeGrant.words.join() === STRIPE_NOT_CHECKED, beforeGrant);
  const g2 = await grantLifetime(ADMIN, { targetUserId: SUBSCRIBER, reason: "" }, { stripe: fake.stripe });
  check("granting sets cancel_at_period_end — never an immediate cancel",
    g2.subscription === "scheduled" && fake.updates.length === 1 && fake.updates[0].params.cancel_at_period_end === true &&
      Object.keys(fake.updates[0].params).length === 1, fake.updates);
  check("the subscriber is on Lifetime while the paid period runs out", (await getEntitlements(SUBSCRIBER)).plan === "lifetime");
  const onLifetime = await savedWithStripeDown();
  check("on Lifetime the dialog takes it away and says nothing about Stripe, so nothing is saved",
    onLifetime.kind === "error" && onLifetime.words.length === 0, onLifetime);
  const [subGrant] = await audit(SUBSCRIBER, "lifetime.grant");
  check("the audit row records what happened to the subscription and a default reason",
    (subGrant?.detail as { subscription?: string })?.subscription === "scheduled" && Boolean(subGrant?.reason), subGrant);

  console.log("\nComping Pro or Max");
  const comp = (plan: "orbit" | "max" | null, stripe: ReturnType<typeof fakeStripe>["stripe"], targetUserId = COMPED) =>
    setComp(ADMIN, { targetUserId, plan, reason: "smoke comp" }, { stripe }) as Promise<{ plan: string; subscription?: string }>;
  const outcome = async (action: string) =>
    (await audit(COMPED, action)).map((row) => (row.detail as { subscription?: string }).subscription);

  const paid = fakeStripe();
  const c1 = await comp("max", paid.stripe);
  check("comping a subscriber sets their subscription to end with the period they paid for, not now",
    c1.plan === "max" && c1.subscription === "scheduled" && paid.updates.length === 1 && paid.updates[0].id === "sub_al" &&
      JSON.stringify(paid.updates[0].params) === JSON.stringify({ cancel_at_period_end: true }), { c1, updates: paid.updates });
  check("…and the audit row says so", (await outcome("comp.grant"))[0] === "scheduled", await outcome("comp.grant"));

  const down = fakeStripe();
  const c2 = await comp("orbit", { ...down.stripe, update: async () => { throw new Error("stripe is down"); } });
  check("with Stripe down the comp still lands, and the admin is told the subscription did not end",
    c2.plan === "orbit" && c2.subscription === "error" && (await outcome("comp.grant")).includes("error"), c2);

  const removed = fakeStripe();
  const c3 = await comp(null, removed.stripe);
  check("taking a comp away leaves the subscription alone", c3.subscription === "none" && removed.updates.length === 0 &&
    (await audit(COMPED, "comp.revoke")).length === 1, { c3, updates: removed.updates });

  const c4 = await comp("orbit", fakeStripe().stripe, BUYER);
  check("comping someone who never subscribed touches nothing in Stripe", c4.subscription === "none", c4);
  await comp(null, fakeStripe().stripe, BUYER);

  console.log("\nRevoking");
  const r1 = await revokeLifetime(ADMIN, { targetUserId: FREE, reason: "test over" });
  check("a comped Lifetime is removed; the account falls back to Free", r1.plan === "free");
  check("…and the revoke is in the audit log", (await audit(FREE, "lifetime.revoke")).length === 1);
  let refused: unknown = null;
  try {
    await revokeLifetime(ADMIN, { targetUserId: BUYER, reason: "x" });
  } catch (err) {
    refused = err;
  }
  check("a PURCHASED Lifetime is not revoked without the explicit second confirmation", refused instanceof Error &&
    (await getEntitlements(BUYER)).plan === "lifetime");
  const r2 = await revokeLifetime(ADMIN, { targetUserId: BUYER, reason: "chargeback settled", includePurchase: true });
  check("…and is with it", r2.plan === "free" &&
    ((await audit(BUYER, "lifetime.revoke"))[0]?.detail as { purchaseRevoked?: boolean })?.purchaseRevoked === true);
  let none: unknown = null;
  try {
    await revokeLifetime(ADMIN, { targetUserId: FREE, reason: "again" });
  } catch (err) {
    none = err;
  }
  check("revoking an account with no Lifetime is refused", none instanceof Error);

  await reset();
  if (failures > 0) throw new Error(`${failures} admin-lifetime check(s) failed`);
  console.log("\nAll admin-lifetime checks passed.");
});
