import "../../scripts/smoke/_env";
import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import { eq } from "drizzle-orm";
import type Stripe from "stripe";
import { MAY_STILL_BE_CHARGED, STRIPE_NOT_CHECKED } from "@/lib/subscription-warnings";
import { setErrorSaver, type ErrorToSave } from "@/lib/user-errors/hook";

const SUBSCRIBER = "unit-subman-subscriber";
const PERIOD_END = Math.floor(Date.now() / 1000) + 20 * 86_400;

const sub = {
  id: "sub_unit",
  object: "subscription",
  status: "active",
  created: 100,
  cancel_at_period_end: false,
  cancel_at: null,
  metadata: { orbit_plan: "orbit" },
  items: {
    data: [
      {
        id: "si_unit",
        quantity: 1,
        current_period_end: PERIOD_END,
        price: { id: "price_unit", lookup_key: "orbit_pro_monthly_v2", unit_amount: 899, currency: "usd", recurring: { interval: "month", interval_count: 1 } },
      },
    ],
  },
} as unknown as Stripe.Subscription;

const boom = new Error("stripe down");
const okStripe = {
  list: async () => [sub],
  update: async () => sub,
  cancel: async () => sub,
  portal: async () => ({ url: "https://billing.test/s" }),
  priceFor: async () => "price_unit_max",
  portalConfiguration: async () => "bpc_unit",
};

describe("subscription-management reports caught Stripe failures", () => {
  let sm: typeof import("./subscription-management");
  let errorMock: ReturnType<typeof mock.method>;
  let saved: ErrorToSave[];

  before(async () => {
    const { getDb } = await import("@/db");
    const { userSettings } = await import("@/db/schema");
    const { ensureUserSettings } = await import("@/lib/user-settings");
    sm = await import("./subscription-management");
    const db = await getDb();
    await ensureUserSettings(SUBSCRIBER);
    await db
      .update(userSettings)
      .set({ stripeCustomerId: "cus_unit", subscriptionPlan: "orbit", subscriptionStatus: "active", subscriptionPeriodEnd: new Date(PERIOD_END * 1000) })
      .where(eq(userSettings.userId, SUBSCRIBER));
  });

  function capture() {
    errorMock = mock.method(console, "error", () => {});
    saved = [];
    setErrorSaver((e) => saved.push(e));
  }
  function lines(where: string) {
    return errorMock.mock.calls
      .map((c) => String(c.arguments[0]))
      .filter((l) => l.startsWith(`[orbit:${where}] ref=`));
  }
  /** The code on the line logged there, which the person's answer must carry too. */
  function loggedRef(where: string) {
    const [, ref] = lines(where)[0]?.match(/ ref=([^ ]+) /) ?? [];
    assert.ok(ref, `no code logged by ${where}`);
    return ref;
  }
  after(() => {
    mock.restoreAll();
    setErrorSaver(null);
  });

  it("lookup failure", async () => {
    capture();
    const res = await sm.getSubscriptionDetails(SUBSCRIBER, { stripe: { ...okStripe, list: async () => { throw boom; } } });
    assert.deepEqual(res, { ok: false, error: sm.SUBSCRIPTION_COPY.unavailable, ref: loggedRef("lib.subscription.lookup") });
    assert.equal(lines("lib.subscription.lookup").length, 1);
    assert.match(lines("lib.subscription.lookup")[0], new RegExp(`user=${SUBSCRIBER}`));
    assert.deepEqual(saved.map((e) => [e.userId, e.words]), [[SUBSCRIBER, sm.SUBSCRIPTION_COPY.unavailable]]);
    errorMock.mock.restore();
  });

  it("update failure", async () => {
    capture();
    const res = await sm.cancelSubscription(SUBSCRIBER, { stripe: { ...okStripe, update: async () => { throw boom; } } });
    assert.deepEqual(res, { ok: false, error: sm.SUBSCRIPTION_COPY.unavailable, ref: loggedRef("lib.subscription.update") });
    assert.equal(lines("lib.subscription.update").length, 1);
    errorMock.mock.restore();
  });

  it("plan-switch failure", async () => {
    capture();
    const res = await sm.createPlanSwitchUrl(SUBSCRIBER, "max", { stripe: { ...okStripe, portal: async () => { throw boom; } } });
    assert.deepEqual(res, { ok: false, error: sm.SUBSCRIPTION_COPY.unavailable, ref: loggedRef("lib.subscription.plan-switch") });
    assert.equal(lines("lib.subscription.plan-switch").length, 1);
    errorMock.mock.restore();
  });

  it("lifetime lookup failure", async () => {
    capture();
    const res = await sm.lifetimeGrantSubscriptionEffect(SUBSCRIBER, { stripe: { ...okStripe, list: async () => { throw boom; } } });
    assert.deepEqual(res, { kind: "error", error: sm.SUBSCRIPTION_COPY.unavailable });
    assert.equal(lines("lib.subscription.lifetime-lookup").length, 1);
    assert.deepEqual(errorMock.mock.calls[0].arguments[2], { accountId: SUBSCRIBER });
    assert.deepEqual(saved.map((e) => [e.userId, e.words]), [[null, STRIPE_NOT_CHECKED]], "the admin read it, not the customer");
    errorMock.mock.restore();
  });

  it("lifetime end failure", async () => {
    capture();
    const res = await sm.endSubscriptionForGrant(SUBSCRIBER, { stripe: { ...okStripe, update: async () => { throw boom; } } });
    assert.equal(res, "error");
    assert.equal(lines("lib.subscription.grant-end").length, 1);
    assert.deepEqual(saved.map((e) => [e.userId, e.words]), [[null, MAY_STILL_BE_CHARGED]], "the admin read it, not the customer");
    errorMock.mock.restore();
  });

  it("two subscriptions refused are both logged, and saved as the one warning the admin got", async () => {
    capture();
    const two = [sub, { ...sub, id: "sub_unit_2" } as Stripe.Subscription];
    const res = await sm.endSubscriptionForGrant(SUBSCRIBER, { stripe: { ...okStripe, list: async () => two, update: async () => { throw boom; } } });
    assert.equal(res, "error");
    assert.equal(lines("lib.subscription.grant-end").length, 2);
    assert.equal(saved.length, 1);
    errorMock.mock.restore();
  });
});
