/**
 * The credit ledger's own rules, on PGlite:
 *
 *  - The allowance resets at each renewal and never rolls over; a comp resets monthly.
 *  - Pro → Max mid-cycle raises the cycle to Max's allowance, keeping what was used; a
 *    downgrade never lowers the cycle it happens in.
 *  - The 80% / 100% notices, and "now on pack credits".
 *  - Plain-language equivalents come from measured cost, and are hidden without enough data.
 *
 * (Holds, the hard stop, packs-after-allowance, own-key calls and freeze/restore are driven
 * through the real gate in smoke-ai-access; pack grants and refunds in smoke-pricing-v2-billing.)
 *
 * Run: npx tsx scripts/smoke-credits.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

const USER = "smoke-credits-user";
const DAY = 86_400_000;

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
  }
}

run(async () => {
  const { and, eq } = await import("drizzle-orm");
  const { getDb } = await import("../src/db");
  const { creditGrants, creditHolds, usageEvents, userSettings } = await import("../src/db/schema");
  const { ensureUserSettings } = await import("../src/lib/user-settings");
  const { getAccountAlerts, loadAccountHealthInput } = await import("../src/lib/account-health");
  const ledger = await import("../src/lib/credits/ledger");
  const { evaluateAccountHealth, toAccountAlerts, isDismissible } = await import("../src/lib/account-alerts");
  const { equivalentsFor, measuredActionCosts, MIN_SAMPLES } = await import("../src/lib/credits/equivalents");

  const db = await getDb();
  const reset = async () => {
    await db.delete(creditGrants).where(eq(creditGrants.userId, USER));
    await db.delete(usageEvents).where(eq(usageEvents.userId, USER));
    await db.delete(creditHolds).where(eq(creditHolds.userId, USER));
  };
  await reset();

  console.log("The allowance period");
  const now = new Date("2026-10-15T12:00:00Z");
  const sub = { subscriptionPeriodStart: new Date("2026-10-03T09:00:00Z"), subscriptionPeriodEnd: new Date("2026-11-03T09:00:00Z") };
  const p1 = ledger.creditPeriodFor(sub, now);
  check("a subscriber's allowance runs on their billing period", p1.start.getTime() === sub.subscriptionPeriodStart.getTime() && p1.end.getTime() === sub.subscriptionPeriodEnd.getTime());
  const comp = ledger.creditPeriodFor({ compedPlan: "orbit" }, now);
  check("a comp (no billing cycle) resets on the calendar month", comp.start.toISOString() === "2026-10-01T00:00:00.000Z" && comp.end.toISOString() === "2026-11-01T00:00:00.000Z");
  const noStart = ledger.creditPeriodFor({ subscriptionPeriodEnd: sub.subscriptionPeriodEnd }, now);
  check("a period end with no recorded start reads as the month before it", noStart.start.toISOString() === "2026-10-03T09:00:00.000Z");
  const annual = { subscriptionPeriodStart: new Date("2026-03-31T09:00:00Z"), subscriptionPeriodEnd: new Date("2027-03-31T09:00:00Z") };
  const slice = ledger.creditPeriodFor(annual, now);
  check("an ANNUAL plan still gets a monthly allowance, on its own anniversaries",
    slice.start.toISOString() === "2026-09-30T09:00:00.000Z" && slice.end.toISOString() === "2026-10-31T09:00:00.000Z",
    [slice.start.toISOString(), slice.end.toISOString()]);
  const feb = ledger.creditPeriodFor(annual, new Date("2027-02-15T00:00:00Z"));
  check("…clamped to short months the way Stripe bills (the 31st renews on Feb 28)",
    feb.start.toISOString() === "2027-01-31T09:00:00.000Z" && feb.end.toISOString() === "2027-02-28T09:00:00.000Z",
    [feb.start.toISOString(), feb.end.toISOString()]);
  const annualNoStart = ledger.creditPeriodFor({ subscriptionPeriodEnd: annual.subscriptionPeriodEnd }, now);
  check("…and without a recorded start it still slices by month, never a year-long allowance",
    annualNoStart.end.getTime() - annualNoStart.start.getTime() < 32 * DAY && annualNoStart.start <= now && now < annualNoStart.end);

  console.log("\nReset at renewal, no rollover");
  const cycle1 = { start: new Date(Date.now() - 20 * DAY), end: new Date(Date.now() + 10 * DAY) };
  await ledger.ensureAllowance(USER, "orbit", cycle1);
  await ledger.ensureAllowance(USER, "orbit", cycle1);
  let grants = await db.select().from(creditGrants).where(eq(creditGrants.userId, USER));
  check("one grant per cycle, however often it is ensured", grants.length === 1 && grants[0].microsGranted === 300 * 10_000, grants.length);
  await db.update(creditGrants).set({ microsRemaining: 150 * 10_000 }).where(eq(creditGrants.userId, USER));
  let bal = await ledger.getCreditBalance(USER, "orbit", { subscriptionPeriodStart: cycle1.start, subscriptionPeriodEnd: cycle1.end });
  check("the balance reads the cycle's remaining allowance", bal.allowance?.remaining === 150 * 10_000 && bal.spendable === 150 * 10_000, bal);

  // Renewal: the mirror moves to the next period.
  const cycle2 = { start: cycle1.end, end: new Date(cycle1.end.getTime() + 30 * DAY) };
  const renewedAt = new Date(cycle1.end.getTime() + DAY);
  bal = await ledger.getCreditBalance(USER, "orbit", { subscriptionPeriodStart: cycle2.start, subscriptionPeriodEnd: cycle2.end }, renewedAt);
  check("the new cycle starts from a full 300", bal.allowance?.granted === 300 * 10_000 && bal.allowance.remaining === 300 * 10_000, bal.allowance);
  check("…and last cycle's 150 unused credits do not roll over", bal.spendable === 300 * 10_000, bal.spendable);

  console.log("\nThe real billing period adopts the provisional grant");
  await reset();
  // Verify-on-return mirrored the plan before Stripe sent the period: calendar fallback.
  const provisional = ledger.creditPeriodFor({ subscriptionPeriodEnd: null }, new Date());
  await ledger.ensureAllowance(USER, "orbit", provisional);
  await db.update(creditGrants).set({ microsRemaining: 270 * 10_000 }).where(eq(creditGrants.userId, USER));
  const real = { start: new Date(Date.now() - DAY), end: new Date(Date.now() + 29 * DAY) };
  await ledger.ensureAllowance(USER, "max", real);
  grants = await db.select().from(creditGrants).where(eq(creditGrants.userId, USER));
  check("still one allowance grant — never a second, overlapping one", grants.length === 1, grants.length);
  check("…moved onto the real billing period", grants[0].periodStart?.getTime() === real.start.getTime() && grants[0].periodEnd?.getTime() === real.end.getTime());
  check("…raised to Max's 650, with the 30 already used still used",
    grants[0].microsGranted === 650 * 10_000 && grants[0].microsRemaining === 620 * 10_000, grants[0]);
  bal = await ledger.getCreditBalance(USER, "max", { subscriptionPeriodStart: real.start, subscriptionPeriodEnd: real.end });
  check("…and the balance resets on the real renewal date", bal.allowance?.periodEnd === real.end.toISOString() && bal.spendable === 620 * 10_000, bal);

  console.log("\nPro → Max mid-cycle");
  await reset();
  await ledger.ensureAllowance(USER, "orbit", cycle1);
  await db.update(creditGrants).set({ microsRemaining: 150 * 10_000 }).where(eq(creditGrants.userId, USER));
  await ledger.ensureAllowance(USER, "max", cycle1);
  grants = await db.select().from(creditGrants).where(eq(creditGrants.userId, USER));
  check("the cycle rises to Max's 650, keeping the 150 already used",
    grants.length === 1 && grants[0].microsGranted === 650 * 10_000 && grants[0].microsRemaining === 500 * 10_000 && grants[0].plan === "max", grants[0]);
  await ledger.ensureAllowance(USER, "orbit", cycle1);
  grants = await db.select().from(creditGrants).where(eq(creditGrants.userId, USER));
  check("a switch back to Pro never lowers the cycle it happens in", grants[0].microsGranted === 650 * 10_000 && grants[0].microsRemaining === 500 * 10_000);
  await reset();
  await ledger.ensureAllowance(USER, "lifetime", ledger.creditPeriodFor(null));
  grants = await db.select().from(creditGrants).where(eq(creditGrants.userId, USER));
  check("Lifetime gets its own 150 allowance on the calendar month, and no starter",
    grants.length === 1 && grants[0].kind === "allowance" && grants[0].microsGranted === 150 * 10_000 && grants[0].plan === "lifetime", grants);

  console.log("\nFree: 50 a month plus 25 to start");
  await reset();
  const month = ledger.creditPeriodFor(null);
  await ledger.ensureAllowance(USER, "free", month);
  await ledger.ensureAllowance(USER, "free", month);
  grants = await db.select().from(creditGrants).where(eq(creditGrants.userId, USER));
  const freeAllowance = grants.filter((g) => g.kind === "allowance");
  const starter = grants.filter((g) => g.kind === "starter");
  check("Free gets one 50-credit allowance on the calendar month",
    freeAllowance.length === 1 && freeAllowance[0].microsGranted === 50 * 10_000 && freeAllowance[0].plan === "free" &&
      freeAllowance[0].periodStart?.getTime() === month.start.getTime(), freeAllowance);
  check("…and exactly one 25-credit starter grant, with no period",
    starter.length === 1 && starter[0].microsGranted === 25 * 10_000 && starter[0].grantKey === `starter:${USER}` &&
      starter[0].periodStart === null && starter[0].periodEnd === null, starter);
  let fbal = await ledger.getCreditBalance(USER, "free", null);
  check("the balance shows 75 spendable, 25 of them starter",
    fbal.spendable === 75 * 10_000 && fbal.starterRemaining === 25 * 10_000 && fbal.allowance?.granted === 50 * 10_000, fbal);

  await ledger.settleCredits({ userId: USER, operation: "x", micros: 52 * 10_000 });
  grants = await db.select().from(creditGrants).where(eq(creditGrants.userId, USER));
  check("spending takes the monthly allowance first, then starter",
    grants.find((g) => g.kind === "allowance")?.microsRemaining === 0 &&
      grants.find((g) => g.kind === "starter")?.microsRemaining === 23 * 10_000, grants.map((g) => [g.kind, g.microsRemaining]));
  await db.insert(creditGrants).values({ userId: USER, kind: "adjustment", grantKey: `adj:smoke:${USER}`, microsGranted: 5 * 10_000, microsRemaining: 5 * 10_000 });
  await ledger.settleCredits({ userId: USER, operation: "x", micros: 24 * 10_000 });
  grants = await db.select().from(creditGrants).where(eq(creditGrants.userId, USER));
  check("…then adjustments once the starter is gone",
    grants.find((g) => g.kind === "starter")?.microsRemaining === 0 &&
      grants.find((g) => g.kind === "adjustment")?.microsRemaining === 4 * 10_000, grants.map((g) => [g.kind, g.microsRemaining]));

  const nextMonth = { start: month.end, end: new Date(Date.UTC(month.end.getUTCFullYear(), month.end.getUTCMonth() + 1, 1)) };
  const inNext = new Date(month.end.getTime() + DAY);
  await ledger.ensureAllowance(USER, "free", nextMonth, inNext);
  grants = await db.select().from(creditGrants).where(eq(creditGrants.userId, USER));
  check("next month brings a fresh 50 and never a second starter",
    grants.filter((g) => g.kind === "starter").length === 1 &&
      grants.some((g) => g.kind === "allowance" && g.periodStart?.getTime() === nextMonth.start.getTime() && g.microsRemaining === 50 * 10_000));

  console.log("\nPaid plans never get a starter; a downgrade keeps one");
  await reset();
  await ledger.ensureAllowance(USER, "orbit", cycle1);
  check("Pro gets no starter", (await db.select().from(creditGrants).where(eq(creditGrants.userId, USER))).every((g) => g.kind !== "starter"));
  await reset();
  await ledger.ensureAllowance(USER, "free", ledger.creditPeriodFor(null));
  fbal = await ledger.getCreditBalance(USER, "orbit", null, new Date(), { ensure: false });
  check("an account that had a starter keeps spending it on another plan", fbal.starterRemaining === 25 * 10_000 && fbal.spendable >= 25 * 10_000, fbal);

  console.log("\nThe 80% and 100% notices");
  const health = (credits: Parameters<typeof evaluateAccountHealth>[0]["credits"]) =>
    evaluateAccountHealth({
      hasAiKey: true, aiProvider: "gemini", onboardingCompletedAt: new Date(), gmail: null, outlook: null,
      googleCalendar: null, microsoftCalendar: null, appleCalendar: null, calendarErrorCount: 0, calendarErrorLabel: null,
      calendarErrorDetail: null, importFailedCount: 0, importFailedLabel: null, importFailedDetail: null, importStalledCount: 0,
      importStalledLabel: null, importStalledRows: null, importStalledTotal: null, plan: "orbit", planSource: "subscription",
      subscriptionStatus: "active", subscriptionPeriodEnd: null, emailBlocked: null, contactLimit: null, contactCount: null, credits,
    } as Parameters<typeof evaluateAccountHealth>[0]).map((f) => f.code);
  const c = (allowanceRemaining: number, packRemaining = 0, starterRemaining = 0) => ({
    allowanceGranted: 2_000_000, allowanceRemaining, packRemaining, starterRemaining,
    spendable: allowanceRemaining + packRemaining + starterRemaining, resetsAt: "2026-11-03T09:00:00.000Z",
  });
  const alertsFor = (plan: "free" | "orbit" | "max" | "lifetime", credits: Parameters<typeof evaluateAccountHealth>[0]["credits"]) =>
    toAccountAlerts(evaluateAccountHealth({
      hasAiKey: true, aiProvider: "gemini", onboardingCompletedAt: new Date(), gmail: null, outlook: null,
      googleCalendar: null, microsoftCalendar: null, appleCalendar: null, calendarErrorCount: 0, calendarErrorLabel: null,
      calendarErrorDetail: null, importFailedCount: 0, importFailedLabel: null, importFailedDetail: null, importStalledCount: 0,
      importStalledLabel: null, importStalledRows: null, importStalledTotal: null, plan, planSource: "free",
      subscriptionStatus: null, subscriptionPeriodEnd: null, emailBlocked: null, contactLimit: null, contactCount: null, credits,
    } as Parameters<typeof evaluateAccountHealth>[0]));
  check("under 80% used: quiet", health(c(1_000_000)).every((code) => !code.startsWith("plan.credits")));
  check("80% used: a heads-up", health(c(400_000)).includes("plan.credits_near"));
  check("100% used with packs: now on pack credits", health(c(0, 500_000)).includes("plan.credits_on_packs"));
  check("100% used, no packs: AI paused, as an error", health(c(0)).includes("plan.credits_out"));
  check("…the two heads-ups can be dismissed; the stop cannot",
    isDismissible("plan.credits_near") && isDismissible("plan.credits_on_packs") && !isDismissible("plan.credits_out"));
  const out = toAccountAlerts(evaluateAccountHealth({ ...({} as object), plan: "orbit", credits: c(0) } as never)).find((a) => a.code === "plan.credits_out");
  check("…and says nothing is charged automatically", /Nothing is charged automatically/.test(out?.body ?? ""), out?.body);
  check("an allowance spent with starter credits left is NOT 'near'",
    !health({ ...c(0, 0, 250_000), allowanceGranted: 100_000, spendable: 250_000 }).includes("plan.credits_near"));

  // Through the real path (getAccountAlerts → creditFacts → getCreditBalance): a Free account
  // can buy packs too, so with the allowance spent, starter left and a pack in hand it is
  // not "out".
  await reset();
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
  await ensureUserSettings(USER);
  await db.update(userSettings).set({ onboardingCompletedAt: new Date() }).where(eq(userSettings.userId, USER));
  await ledger.ensureAllowance(USER, "free", ledger.creditPeriodFor(null));
  await db.update(creditGrants).set({ microsRemaining: 0 }).where(and(eq(creditGrants.userId, USER), eq(creditGrants.kind, "allowance")));
  await db.insert(creditGrants).values({
    userId: USER, kind: "pack", grantKey: `pack:smoke:${USER}`, microsGranted: 250 * 10_000, microsRemaining: 250 * 10_000,
  });
  const frozenInput = await loadAccountHealthInput(USER);
  check("the real path reads a Free account with starter left and its pack spendable",
    frozenInput?.plan === "free" && frozenInput.credits?.starterRemaining === 25 * 10_000 && frozenInput.credits.packRemaining === 250 * 10_000,
    frozenInput?.credits);
  const frozenCodes = (await getAccountAlerts(USER)).map((a) => a.code);
  check("Free with a pack, allowance spent, starter left: not 'out'", !frozenCodes.includes("plan.credits_out"), frozenCodes);
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
  await reset();
  // Out of credits, per plan: the alert offers a pack only where `creditPacks` says one can be bought.
  const outBody = (plan: "free" | "orbit" | "max" | "lifetime") =>
    alertsFor(plan, { allowanceGranted: 100_000, allowanceRemaining: 0, packRemaining: 0, starterRemaining: 0, spendable: 0, resetsAt: "2026-11-01T00:00:00.000Z" })
      .find((a) => a.title === "You’re out of AI credits")?.body ?? "";
  for (const plan of ["free", "orbit", "max"] as const) {
    check(`${plan}'s out-of-credits alert offers a $5 pack and a key`, /\$5 pack/.test(outBody(plan)) && /own key/.test(outBody(plan)), outBody(plan));
  }
  check("Free's alert names the refill date", /refills on November 1/.test(outBody("free")), outBody("free"));
  check("Lifetime's out-of-credits alert offers a key, never a pack",
    outBody("lifetime") !== "" && !/pack/i.test(outBody("lifetime")) && /own key/.test(outBody("lifetime")), outBody("lifetime"));
  check("no credits, no credit notices", health(null).every((code) => !code.startsWith("plan.credits")));

  console.log("\nEquivalents from measured cost");
  check("no measured cost, no equivalents", equivalentsFor(2_000_000, {}).length === 0);
  const eq1 = equivalentsFor(2_500_000, { capture: 8_600, chat: 2_500 });
  check("250 credits ≈ 290 captures and 1,000 chat answers at the eval's measured costs",
    eq1.find((e) => e.action === "capture")?.count === 290 && eq1.find((e) => e.action === "chat")?.count === 1000, eq1);
  const thin = await measuredActionCosts(Date.now() + 2 * 60 * 60 * 1000);
  check(`fewer than ${MIN_SAMPLES} measured actions → no figure is invented`, thin.capture === undefined, thin);
  for (let i = 0; i < MIN_SAMPLES; i++) {
    await db.insert(usageEvents).values([
      { userId: USER, operation: "capture.parse", provider: "gemini", model: "gemini-3.8-flash", kind: "completion", keyOwner: "orbit", estimatedCostMicros: 6_000, success: 1 },
      { userId: USER, operation: "capture.details", provider: "gemini", model: "gemini-3.8-flash", kind: "completion", keyOwner: "orbit", estimatedCostMicros: 2_000, success: 1 },
    ]);
  }
  const measured = await measuredActionCosts(Date.now() + 4 * 60 * 60 * 1000);
  check("with enough captures, a capture costs the sum of its calls per capture", measured.capture === 8_000, measured);

  console.log("\nA balance read is one round once the ledger is current");
  await reset();
  const { startQueryCount, stopQueryCount } = await import("../src/lib/query-counter");
  const fresh = await ledger.getCreditBalance(USER, "free", null);
  check("a Free account seen only through its balance gets the allowance and the starter", fresh.spendable === 75 * 10_000 && fresh.starterRemaining === 25 * 10_000, fresh);
  startQueryCount();
  const again = await ledger.getCreditBalance(USER, "free", null);
  const statements = stopQueryCount();
  check("…and the next read writes nothing: grants and holds, two statements in parallel", statements === 2 && again.spendable === fresh.spendable, { statements });

  console.log("\nSettling releases the live hold, not an expired one");
  await reset();
  await ledger.ensureAllowance(USER, "orbit", cycle1);
  // A call that outlived its hold's TTL left the oldest row behind; the next call's live hold
  // is the one its own settle must release, or the account reads as holding less than it does.
  const [expiredHold] = await db.insert(creditHolds).values({
    userId: USER, micros: 10_000, operation: "capture.parse", createdAt: new Date(Date.now() - 20 * 60_000), expiresAt: new Date(Date.now() - 10 * 60_000),
  }).returning();
  const [liveHold] = await db.insert(creditHolds).values({
    userId: USER, micros: 10_000, operation: "capture.parse", expiresAt: new Date(Date.now() + 10 * 60_000),
  }).returning();
  await ledger.settleCredits({ userId: USER, operation: "capture.parse", micros: 1_000 });
  const heldIds = (await db.select({ id: creditHolds.id }).from(creditHolds).where(eq(creditHolds.userId, USER))).map((h) => h.id);
  check("settle removes the live hold and leaves the older expired one", heldIds.length === 1 && heldIds[0] === expiredHold.id && !heldIds.includes(liveHold.id), heldIds);
  await ledger.settleCredits({ userId: USER, operation: "capture.parse", micros: 1_000 });
  check("with no live hold left, settle never touches an expired one (the sweep owns it)",
    (await db.select({ id: creditHolds.id }).from(creditHolds).where(eq(creditHolds.userId, USER))).length === 1);

  console.log("\nReleasing frees one hold, not every hold for the operation (audit L-26)");
  await reset();
  await ledger.ensureAllowance(USER, "orbit", cycle1);
  const holdA = await ledger.placeHold({ userId: USER, micros: 5_000, operation: "batch:shared", packs: false });
  const holdB = await ledger.placeHold({ userId: USER, micros: 5_000, operation: "batch:shared", packs: false });
  check("two concurrent holds for one operation are both placed", Boolean(holdA && holdB), { holdA, holdB });
  await ledger.releaseHold(USER, "batch:shared");
  const left = (await db.select({ id: creditHolds.id }).from(creditHolds).where(eq(creditHolds.userId, USER))).map((h) => h.id);
  check("releasing by operation frees the oldest and keeps the other call's reservation", left.length === 1 && left[0] === holdB, left);
  await ledger.releaseHold(USER, "batch:shared", holdB!);
  check("releasing by id frees exactly that hold",
    (await db.select({ id: creditHolds.id }).from(creditHolds).where(eq(creditHolds.userId, USER))).length === 0);

  await reset();
  if (failures > 0) throw new Error(`${failures} credit check(s) failed`);
  console.log("\nAll credit checks passed.");
});
