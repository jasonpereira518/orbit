/**
 * The four guards that are both the sign-in check and the paywall for their actions: who each
 * lets through, who it refuses and how, and that every call judges the account as it is now.
 *
 * Demo mode can't show this. Under NODE_ENV=development every account is a demo account and no
 * plan gate refuses, so these run as a Clerk session, with `auth()` stubbed through
 * `require.cache` the way scripts/smoke-extension-auth.ts does it.
 */
import "../../scripts/smoke/_env";

import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import { before, describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { gateEvents, userSettings } from "@/db/schema";
import { PLANS } from "@/lib/plans/plan-config";
import { setFeaturePlans } from "@/lib/plans/plan-rules";
import { capturedQueries, startQueryCount, stopQueryCount } from "@/lib/query-counter";
import { ensureUserSettings } from "@/lib/user-settings";
import { fakeUserId } from "../../scripts/smoke/factories";

Object.assign(process.env, {
  NODE_ENV: "test",
  ORBIT_DEMO_DATA: "off",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_fake",
});

/** Who is signed in, per call, so two accounts can be mid-call at the same time. */
const session = new AsyncLocalStorage<string | null>();
const nodeRequire = createRequire(__filename);
{
  const path = nodeRequire.resolve("@clerk/nextjs/server");
  const real = nodeRequire("@clerk/nextjs/server") as Record<string, unknown>;
  const Module = nodeRequire("node:module") as new (id: string) => { filename: string; loaded: boolean; exports: unknown };
  const stub = new Module(path);
  stub.filename = path;
  stub.loaded = true;
  stub.exports = { ...real, auth: async () => ({ userId: session.getStore() ?? null }) };
  (nodeRequire.cache as Record<string, unknown>)[path] = stub;
}

// Loaded after the stub is planted, so the gate's `auth` is the stub.
const guards = nodeRequire("./plan-guards") as typeof import("./plan-guards");
const surfaces = nodeRequire("./surface-visibility") as typeof import("./surface-visibility");

const ADMIN = fakeUserId("guards_operator");
const PAID = PLANS.filter((p) => p !== "free");

type Row = Partial<typeof userSettings.$inferInsert>;

async function change(userId: string, set: Row) {
  const db = await getDb();
  await db.update(userSettings).set(set).where(eq(userSettings.userId, userId));
}

async function account(set: Row = {}): Promise<string> {
  const userId = fakeUserId("guards");
  await ensureUserSettings(userId);
  if (Object.keys(set).length > 0) await change(userId, set);
  return userId;
}

async function rowReads(call: () => Promise<unknown>): Promise<number> {
  startQueryCount();
  try {
    await call();
    return capturedQueries().filter((q) => /^select\b[\s\S]*\bfrom "user_settings"/i.test(q)).length;
  } finally {
    stopQueryCount();
  }
}

const GUARDS = [
  { name: "requireSyncUser", guard: guards.requireSyncUser, feature: "sync", route: "action.sync", page: null, surface: null },
  {
    name: "requireRecruitersUser",
    guard: guards.requireRecruitersUser,
    feature: "recruiters",
    route: "action.recruiters",
    page: "page.recruiters",
    surface: surfaces.requireVisibleSurface,
  },
  {
    name: "requireMeetingsUser",
    guard: guards.requireMeetingsUser,
    feature: "meetings",
    route: "action.meetings",
    page: "page.meetings",
    surface: surfaces.requireVisibleSurface,
  },
  {
    name: "requireOutreachUser",
    guard: guards.requireOutreachUser,
    feature: "outreach",
    route: "action.outreach",
    page: "page.outreach",
    surface: surfaces.requireReleasedSurface,
  },
] as const;

for (const { name, guard, feature, route, page, surface } of GUARDS) {
  const as = (userId: string | null, from?: string) => session.run(userId, () => guard(from));
  const refusedByPlan = { name: "PaywallError", feature };

  describe(name, () => {
    before(async () => {
      // Outreach ships closed; released here so its plan check can be seen letting someone in.
      if (page === "page.outreach") await surfaces.setSurfaceComingSoon(ADMIN, page, false);
    });

    it("refuses a signed-out caller", async () => {
      await assert.rejects(as(null), { name: "UnauthorizedError" });
    });

    it("lets every paid plan through as itself", async () => {
      for (const set of [
        { compedPlan: "orbit" },
        { compedPlan: "max" },
        { lifetimePurchasedAt: new Date() },
        { subscriptionPlan: "orbit", subscriptionStatus: "active" },
      ] satisfies Row[]) {
        const userId = await account(set);
        assert.equal(await as(userId), userId, JSON.stringify(set));
      }
    });

    it("refuses Free, and records where", async () => {
      const free = await account();
      await assert.rejects(as(free), { ...refusedByPlan, currentPlan: "free", message: /available on Orbit Pro/ });
      await assert.rejects(as(free, "api.somewhere"), refusedByPlan);

      const db = await getDb();
      const hits = await db.select().from(gateEvents).where(eq(gateEvents.userId, free));
      assert.deepEqual(
        hits.map((h) => [h.feature, h.plan, h.context?.surface, h.context?.route].join(" ")).sort(),
        [`${feature} free web ${route}`, `${feature} free web api.somewhere`].sort()
      );
    });

    it("honours a canceled subscription until the paid period ends, and not after", async () => {
      const canceled = { subscriptionPlan: "orbit", subscriptionStatus: "canceled" } as const;
      const userId = await account({ ...canceled, subscriptionPeriodEnd: new Date(Date.now() + 86_400_000) });
      assert.equal(await as(userId), userId);
      await change(userId, { subscriptionPeriodEnd: new Date(Date.now() - 1_000) });
      await assert.rejects(as(userId), refusedByPlan);
    });

    it("refuses the next call once the plan is gone, and opens again when it is back", async () => {
      const userId = await account({ compedPlan: "orbit" });
      assert.equal(await as(userId), userId);
      await change(userId, { compedPlan: null });
      await assert.rejects(as(userId), refusedByPlan);
      await change(userId, { compedPlan: "orbit" });
      assert.equal(await as(userId), userId);
    });

    it("refuses the next call once the account is suspended", async () => {
      const userId = await account({ compedPlan: "orbit" });
      assert.equal(await as(userId), userId);
      await change(userId, { suspendedAt: new Date() });
      await assert.rejects(as(userId), { name: "AccountSuspendedError" });
    });

    it("follows an operator who moves the feature to other plans", async () => {
      const [free, pro, max] = [await account(), await account({ compedPlan: "orbit" }), await account({ compedPlan: "max" })];
      assert.equal(await as(pro), pro);
      try {
        await setFeaturePlans(ADMIN, feature, ["max"]);
        await assert.rejects(as(pro), { ...refusedByPlan, currentPlan: "orbit", message: /available on Orbit Max/ });
        assert.equal(await as(max), max);
        await setFeaturePlans(ADMIN, feature, PLANS);
        assert.equal(await as(free), free);
      } finally {
        await setFeaturePlans(ADMIN, feature, PAID);
      }
      await assert.rejects(as(free), refusedByPlan);
    });

    it("answers two accounts calling at once from their own rows", async () => {
      const [free, pro] = [await account(), await account({ compedPlan: "orbit" })];
      const results = await Promise.allSettled([as(free), as(pro), as(free), as(pro)]);
      assert.deepEqual(
        results.map((r) => (r.status === "fulfilled" ? r.value : (r.reason as Error).name)),
        ["PaywallError", pro, "PaywallError", pro]
      );
    });

    if (page) {
      it("refuses while the page is hidden, after the plan check", async () => {
        const [free, pro] = [await account(), await account({ compedPlan: "orbit" })];
        assert.equal(await as(pro), pro);
        try {
          await surfaces.setSurfaceHidden(ADMIN, page, true);
          await assert.rejects(as(pro), { name: "SurfaceHiddenError" });
          await assert.rejects(as(free), refusedByPlan);
        } finally {
          await surfaces.setSurfaceHidden(ADMIN, page, false);
        }
        assert.equal(await as(pro), pro);
      });
    }

    if (page === "page.outreach") {
      it("refuses a paid plan while the page is coming soon", async () => {
        const pro = await account({ compedPlan: "orbit" });
        try {
          await surfaces.setSurfaceComingSoon(ADMIN, page, true);
          await assert.rejects(as(pro), { name: "SurfaceHiddenError" });
        } finally {
          await surfaces.setSurfaceComingSoon(ADMIN, page, false);
        }
      });
    }

    // `cache()` is a pass-through here exactly as it is in a Server Action, so the count is the
    // one production pays. The page's own reads are subtracted: they belong to its guard.
    it("reads the account row once for sign-in and plan together", async () => {
      const pro = await account({ compedPlan: "orbit" });
      const own = surface ? await rowReads(() => surface(pro, page)) : 0;
      assert.equal((await rowReads(() => as(pro))) - own, 1);
    });
  });
}
