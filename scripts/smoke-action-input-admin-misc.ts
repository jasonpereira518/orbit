/**
 * The admin finance and voice Server Actions check their arguments' shape (batch 4 of the
 * action input-validation plan; schemas in `src/lib/admin-finance-input.ts` and
 * `src/lib/voice/config.ts`).
 *
 * Eighteen actions in three files:
 *   - `admin-yc.ts` (12): runway, economics and fundraising writes;
 *   - `admin-money.ts` (2): the Money section's recurring bill and one-off cost;
 *   - `voice-admin.ts` (4): Orbit Voice config, the two voice previews, the provider check.
 *
 * For each: a well-formed call still works exactly as before (or, where the next step needs a
 * provider key this smoke does not have, gets past the gate to the action's own answer), and
 * malformed ones (an extra key, a wrong type, an oversized string, a bad enum, an absurd or
 * non-finite amount) are refused with the generic `INVALID_INPUT_MESSAGE`, change no rows (rate
 * buckets and the admin audit log included), are not reported as a fault, and fetch nothing.
 *
 * The existing value checks still answer with their own sentences: one is asserted per file.
 * And the admin gate still runs first: a non-operator is refused with "Not found" for one
 * action per file, before the payload is even looked at.
 *
 * Runs as `demo-user` under NODE_ENV=development, which `isAdminUser` treats as an operator
 * (`isLocalhost()`); the non-operator calls flip NODE_ENV to production for the one call, where
 * no Clerk keys means no signed-in user and the gate refuses.
 *
 * Run: npx tsx scripts/smoke-action-input-admin-misc.ts
 */
import "./smoke/_env";

process.env.ORBIT_DEMO_DATA = "off";
const mutableEnv = process.env as Record<string, string | undefined>;
mutableEnv.NODE_ENV = "development";

import { createRequire } from "node:module";
import { asc, eq } from "drizzle-orm";
import { getDb } from "../src/db";
import {
  acquisitionSpend,
  adminAuditLog,
  cashSnapshots,
  fundraisingInvestors,
  fundraisingRounds,
  infraCosts,
  nonDilutiveFunding,
  rateLimitBuckets,
  siteSettings,
  startupExpenses,
  userSettings,
} from "../src/db/schema";
import { INVALID_INPUT_MESSAGE } from "../src/lib/action";
import {
  addAcquisitionSpendAction,
  addFundraisingInvestorAction,
  addNonDilutiveFundingAction,
  addStartupExpenseAction,
  createFundraisingRoundAction,
  deleteFundraisingInvestorAction,
  deleteNonDilutiveFundingAction,
  markInvestorReceivedAction,
  recordLoanRepaymentAction,
  setCashSnapshotAction,
  setEstimatedChurnAction,
  setFundraisingRoundStatusAction,
} from "../src/actions/admin-yc";
import { addOneOffCostAction, setInfraCostAction } from "../src/actions/admin-money";
import {
  checkOrbitVoiceProvider,
  previewOrbitElevenVoice,
  previewOrbitVoice,
  saveOrbitVoiceConfig,
} from "../src/actions/voice-admin";
import { DEFAULT_VOICE_CONFIG } from "../src/lib/voice/config";

// Outside a request there is no cache to revalidate; `after()` runs its callback inline.
(createRequire(__filename)("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};
(createRequire(__filename)("next/server") as { after: (fn: () => unknown) => void }).after = (fn) => {
  void Promise.resolve(typeof fn === "function" ? fn() : fn).catch(() => {});
};

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) return void console.log(`  ok   ${label}`);
  failures++;
  console.log(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
}

// A fault report is a console.error line; collect them per call. Input refusals are warnings.
const realError = console.error;
let faults: string[] = [];
console.error = (...args: unknown[]) => {
  faults.push(String(args[0]));
};
console.warn = () => {};

// Nothing here may reach a provider: record every outbound request and refuse it.
const fetched: string[] = [];
globalThis.fetch = (async (input: unknown) => {
  fetched.push(String(input instanceof Request ? input.url : input));
  throw new Error("fetch is stubbed in this smoke");
}) as typeof fetch;

/** Everything these actions could change, as one comparable string. */
async function state() {
  const db = await getDb();
  const [se, cs, as, fr, fi, nd, ic, ss, us, al, rl] = await Promise.all([
    db.select().from(startupExpenses).orderBy(asc(startupExpenses.id)),
    db.select().from(cashSnapshots).orderBy(asc(cashSnapshots.id)),
    db.select().from(acquisitionSpend).orderBy(asc(acquisitionSpend.id)),
    db.select().from(fundraisingRounds).orderBy(asc(fundraisingRounds.id)),
    db.select().from(fundraisingInvestors).orderBy(asc(fundraisingInvestors.id)),
    db.select().from(nonDilutiveFunding).orderBy(asc(nonDilutiveFunding.id)),
    db.select().from(infraCosts).orderBy(asc(infraCosts.id)),
    db.select().from(siteSettings),
    db
      .select({ userId: userSettings.userId, churn: userSettings.estimatedMonthlyChurnPct })
      .from(userSettings)
      .orderBy(asc(userSettings.userId)),
    db.select({ id: adminAuditLog.id }).from(adminAuditLog),
    db.select().from(rateLimitBuckets),
  ]);
  return JSON.stringify({ se, cs, as, fr, fi, nd, ic, ss, us, al: al.length, rl });
}

type Outcome = { threw?: unknown; value?: unknown };
async function attempt(call: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { value: await call() };
  } catch (threw) {
    return { threw };
  }
}
const message = (o: Outcome) => (o.threw instanceof Error ? o.threw.message : undefined);

/** One malformed call: refused with the generic message, writes nothing, reports and fetches nothing. */
async function malformed(label: string, call: () => Promise<unknown>) {
  const before = await state();
  faults = [];
  const fetchesBefore = fetched.length;
  const outcome = await attempt(call);
  const after = await state();
  check(`${label}: throws "${INVALID_INPUT_MESSAGE}"`, message(outcome) === INVALID_INPUT_MESSAGE, {
    threw: message(outcome) ?? outcome.threw,
    value: outcome.value,
  });
  check(`${label}: changes no rows`, before === after);
  check(`${label}: is not reported as a fault`, faults.length === 0, faults);
  check(`${label}: fetches nothing`, fetched.length === fetchesBefore, fetched.slice(fetchesBefore));
}

/** A well-formed call the action's own value check refuses, with its own sentence. */
async function valueRefused(label: string, pattern: RegExp, call: () => Promise<unknown>) {
  const before = await state();
  const outcome = await attempt(call);
  check(`${label}: still refused by the action's own check`, pattern.test(message(outcome) ?? ""), message(outcome));
  check(`${label}: changes no rows`, before === (await state()));
}

/** The admin gate still runs first: as a non-operator the call is refused before anything else. */
async function nonAdmin(label: string, call: () => Promise<unknown>) {
  const before = await state();
  const fetchesBefore = fetched.length;
  mutableEnv.NODE_ENV = "production";
  let outcome: Outcome;
  try {
    outcome = await attempt(call);
  } finally {
    mutableEnv.NODE_ENV = "development";
  }
  check(`${label}: a non-operator is refused ("Not found")`, message(outcome) === "Not found", message(outcome));
  check(`${label}: a non-operator changes no rows`, before === (await state()));
  check(`${label}: a non-operator fetches nothing`, fetched.length === fetchesBefore);
}

const huge = (n: number) => "x".repeat(n);
const TODAY = new Date().toISOString();
const MONTH = TODAY.slice(0, 7);

async function main() {
  const db = await getDb();

  // ── admin-yc: addStartupExpenseAction ──
  check(
    "addStartupExpenseAction: well-formed input saves",
    (await addStartupExpenseAction({ category: "Legal", amountUsd: 1200, incurredAt: TODAY, note: "Incorporation" }))
      .ok === true && (await db.select().from(startupExpenses)).length === 1
  );
  await malformed("addStartupExpenseAction(extra key)", () =>
    addStartupExpenseAction({ category: "Legal", amountUsd: 1, incurredAt: TODAY, userId: "x" } as never));
  await malformed("addStartupExpenseAction(amountUsd: string)", () =>
    addStartupExpenseAction({ category: "Legal", amountUsd: "100" as never, incurredAt: TODAY }));
  await malformed("addStartupExpenseAction(amountUsd: Infinity)", () =>
    addStartupExpenseAction({ category: "Legal", amountUsd: Infinity, incurredAt: TODAY }));
  await malformed("addStartupExpenseAction(note: 1 MB)", () =>
    addStartupExpenseAction({ category: "Legal", amountUsd: 1, incurredAt: TODAY, note: huge(1_000_000) }));
  await malformed("addStartupExpenseAction(null)", () => addStartupExpenseAction(null as never));
  await valueRefused("addStartupExpenseAction(amountUsd: -5)", /greater than zero/, () =>
    addStartupExpenseAction({ category: "Legal", amountUsd: -5, incurredAt: TODAY }));
  await nonAdmin("addStartupExpenseAction", () =>
    addStartupExpenseAction({ category: "Legal", amountUsd: 1, incurredAt: TODAY }));
  await nonAdmin("addStartupExpenseAction(malformed)", () => addStartupExpenseAction({ nope: 1 } as never));

  // ── setCashSnapshotAction ──
  check(
    "setCashSnapshotAction: well-formed input saves",
    (await setCashSnapshotAction({ balanceUsd: 250_000, asOf: TODAY })).ok === true
  );
  await malformed("setCashSnapshotAction(extra key)", () =>
    setCashSnapshotAction({ balanceUsd: 1, asOf: TODAY, id: "x" } as never));
  await malformed("setCashSnapshotAction(asOf: number)", () =>
    setCashSnapshotAction({ balanceUsd: 1, asOf: 5 as never }));

  // ── addAcquisitionSpendAction ──
  check(
    "addAcquisitionSpendAction: well-formed input saves",
    (await addAcquisitionSpendAction({ channel: "Ads", amountUsd: 300, month: MONTH })).ok === true
  );
  await malformed("addAcquisitionSpendAction(month: object)", () =>
    addAcquisitionSpendAction({ channel: "Ads", amountUsd: 1, month: { y: 2026 } as never }));
  await malformed("addAcquisitionSpendAction(channel: 1 MB)", () =>
    addAcquisitionSpendAction({ channel: huge(1_000_000), amountUsd: 1, month: MONTH }));
  await valueRefused("addAcquisitionSpendAction(month: 'Sept')", /Month must look like/, () =>
    addAcquisitionSpendAction({ channel: "Ads", amountUsd: 1, month: "Sept" }));

  // ── setEstimatedChurnAction ──
  check(
    "setEstimatedChurnAction: well-formed input saves",
    (await setEstimatedChurnAction({ monthlyChurnPct: 4.5 })).ok === true
  );
  await malformed("setEstimatedChurnAction(extra key)", () =>
    setEstimatedChurnAction({ monthlyChurnPct: 4, userId: "someone-else" } as never));
  await malformed("setEstimatedChurnAction(NaN)", () => setEstimatedChurnAction({ monthlyChurnPct: NaN }));

  // ── createFundraisingRoundAction ──
  check(
    "createFundraisingRoundAction: well-formed input saves",
    (await createFundraisingRoundAction({ name: "Seed", targetUsd: 1_000_000 })).ok === true
  );
  const [round] = await db.select().from(fundraisingRounds);
  await malformed("createFundraisingRoundAction(name: number)", () =>
    createFundraisingRoundAction({ name: 7 as never, targetUsd: 1 }));
  await malformed("createFundraisingRoundAction(extra key)", () =>
    createFundraisingRoundAction({ name: "A", targetUsd: 1, status: "closed" } as never));

  // ── addFundraisingInvestorAction ──
  check(
    "addFundraisingInvestorAction: well-formed input saves (null receivedAt, as the form sends)",
    (
      await addFundraisingInvestorAction({
        roundId: round.id,
        name: "Angel",
        amountUsd: 50_000,
        committedAt: TODAY,
        receivedAt: null,
      })
    ).ok === true
  );
  const [investor] = await db.select().from(fundraisingInvestors);
  await malformed("addFundraisingInvestorAction(roundId: 10 KB)", () =>
    addFundraisingInvestorAction({ roundId: huge(10_000), name: "A", amountUsd: 1, committedAt: TODAY }));
  await malformed("addFundraisingInvestorAction(receivedAt: number)", () =>
    addFundraisingInvestorAction({ roundId: round.id, name: "A", amountUsd: 1, committedAt: TODAY, receivedAt: 1 as never }));
  await malformed("addFundraisingInvestorAction(extra key)", () =>
    addFundraisingInvestorAction({ roundId: round.id, name: "A", amountUsd: 1, committedAt: TODAY, equityPct: 5 } as never));

  // ── markInvestorReceivedAction ──
  check(
    "markInvestorReceivedAction: well-formed input saves",
    (await markInvestorReceivedAction({ investorId: investor.id, receivedAt: TODAY })).ok === true
  );
  check(
    "markInvestorReceivedAction: null walks it back",
    (await markInvestorReceivedAction({ investorId: investor.id, receivedAt: null })).ok === true
  );
  await malformed("markInvestorReceivedAction(receivedAt missing)", () =>
    markInvestorReceivedAction({ investorId: investor.id } as never));
  await malformed("markInvestorReceivedAction(investorId: number)", () =>
    markInvestorReceivedAction({ investorId: 5 as never, receivedAt: null }));

  // ── setFundraisingRoundStatusAction ──
  check(
    "setFundraisingRoundStatusAction: well-formed input saves",
    (await setFundraisingRoundStatusAction({ roundId: round.id, status: "closed" })).ok === true
  );
  await malformed("setFundraisingRoundStatusAction(status: unknown)", () =>
    setFundraisingRoundStatusAction({ roundId: round.id, status: "archived" as never }));
  await malformed("setFundraisingRoundStatusAction(extra key)", () =>
    setFundraisingRoundStatusAction({ roundId: round.id, status: "open", closedAt: TODAY } as never));

  // ── addNonDilutiveFundingAction ──
  check(
    "addNonDilutiveFundingAction: well-formed input saves",
    (
      await addNonDilutiveFundingAction({
        source: "State loan",
        kind: "loan",
        form: "cash",
        amountUsd: 20_000,
        awardedAt: TODAY,
        receivedAt: null,
        expiresAt: null,
        repayable: true,
      })
    ).ok === true
  );
  const [loan] = await db.select().from(nonDilutiveFunding);
  await malformed("addNonDilutiveFundingAction(kind: unknown)", () =>
    addNonDilutiveFundingAction({ source: "S", kind: "bribe", form: "cash", amountUsd: 1, awardedAt: TODAY }));
  await malformed("addNonDilutiveFundingAction(repayable: 'yes')", () =>
    addNonDilutiveFundingAction({ source: "S", kind: "loan", form: "cash", amountUsd: 1, awardedAt: TODAY, repayable: "yes" as never }));
  await malformed("addNonDilutiveFundingAction(form: unknown)", () =>
    addNonDilutiveFundingAction({ source: "S", kind: "grant", form: "equity", amountUsd: 1, awardedAt: TODAY }));

  // ── recordLoanRepaymentAction ──
  check(
    "recordLoanRepaymentAction: well-formed input saves",
    (await recordLoanRepaymentAction({ id: loan.id, repaidUsd: 5_000 })).ok === true
  );
  await malformed("recordLoanRepaymentAction(repaidUsd: string)", () =>
    recordLoanRepaymentAction({ id: loan.id, repaidUsd: "5000" as never }));
  await valueRefused("recordLoanRepaymentAction(more than borrowed)", /cannot exceed/, () =>
    recordLoanRepaymentAction({ id: loan.id, repaidUsd: 99_000 }));

  // ── the two deletes (malformed first, then the real thing) ──
  await malformed("deleteFundraisingInvestorAction(extra key)", () =>
    deleteFundraisingInvestorAction({ investorId: investor.id, roundId: round.id } as never));
  await malformed("deleteFundraisingInvestorAction(array)", () => deleteFundraisingInvestorAction([investor.id] as never));
  check(
    "deleteFundraisingInvestorAction: well-formed input deletes",
    (await deleteFundraisingInvestorAction({ investorId: investor.id })).ok === true &&
      (await db.select().from(fundraisingInvestors)).length === 0
  );
  await malformed("deleteNonDilutiveFundingAction(id: number)", () => deleteNonDilutiveFundingAction({ id: 1 as never }));
  await malformed("deleteNonDilutiveFundingAction(extra key)", () =>
    deleteNonDilutiveFundingAction({ id: loan.id, cascade: true } as never));
  check(
    "deleteNonDilutiveFundingAction: well-formed input deletes",
    (await deleteNonDilutiveFundingAction({ id: loan.id })).ok === true &&
      (await db.select().from(nonDilutiveFunding)).length === 0
  );

  // ── admin-money: setInfraCostAction ──
  check(
    "setInfraCostAction: well-formed input saves, in cents",
    (await setInfraCostAction({ provider: "vercel", month: `${MONTH}-01T00:00:00.000Z`, amountUsd: 20.5 })).ok === true &&
      (await db.select().from(infraCosts))[0]?.amountCents === 2050
  );
  await malformed("setInfraCostAction(amountUsd: negative)", () =>
    setInfraCostAction({ provider: "vercel", month: TODAY, amountUsd: -10 }));
  await malformed("setInfraCostAction(amountUsd: past the cents column)", () =>
    setInfraCostAction({ provider: "vercel", month: TODAY, amountUsd: 50_000_000 }));
  await malformed("setInfraCostAction(amountUsd: NaN)", () =>
    setInfraCostAction({ provider: "vercel", month: TODAY, amountUsd: NaN }));
  await malformed("setInfraCostAction(provider: blank)", () =>
    setInfraCostAction({ provider: "   ", month: TODAY, amountUsd: 10 }));
  await malformed("setInfraCostAction(extra key)", () =>
    setInfraCostAction({ provider: "vercel", month: TODAY, amountUsd: 10, amountCents: 1 } as never));
  await nonAdmin("setInfraCostAction", () => setInfraCostAction({ provider: "vercel", month: TODAY, amountUsd: 10 }));

  // ── addOneOffCostAction ──
  check(
    "addOneOffCostAction: well-formed input saves",
    (await addOneOffCostAction({ category: "Design", amountUsd: 80, incurredAt: TODAY })).ok === true &&
      (await db.select().from(startupExpenses)).length === 2
  );
  await malformed("addOneOffCostAction(extra key)", () =>
    addOneOffCostAction({ category: "Design", amountUsd: 1, incurredAt: TODAY, recurring: true } as never));
  await malformed("addOneOffCostAction(category: array)", () =>
    addOneOffCostAction({ category: ["Design"] as never, amountUsd: 1, incurredAt: TODAY }));
  await nonAdmin("addOneOffCostAction", () => addOneOffCostAction({ category: "Design", amountUsd: 1, incurredAt: TODAY }));

  // ── voice-admin: saveOrbitVoiceConfig ──
  const saved = await attempt(() => saveOrbitVoiceConfig(DEFAULT_VOICE_CONFIG));
  const [settingsRow] = await db.select().from(siteSettings).where(eq(siteSettings.id, 1));
  check(
    "saveOrbitVoiceConfig: the full config the panel sends saves",
    saved.threw === undefined && settingsRow?.orbitVoiceConfig?.provider === "deepgram",
    message(saved)
  );
  await malformed("saveOrbitVoiceConfig(extra key)", () =>
    saveOrbitVoiceConfig({ ...DEFAULT_VOICE_CONFIG, apiKey: "x".repeat(8) }));
  await malformed("saveOrbitVoiceConfig(provider: unknown)", () =>
    saveOrbitVoiceConfig({ ...DEFAULT_VOICE_CONFIG, provider: "openai" }));
  await malformed("saveOrbitVoiceConfig(dailyMinuteBudget: string)", () =>
    saveOrbitVoiceConfig({ ...DEFAULT_VOICE_CONFIG, dailyMinuteBudget: "600" }));
  await nonAdmin("saveOrbitVoiceConfig", () => saveOrbitVoiceConfig(DEFAULT_VOICE_CONFIG));

  // ── previewOrbitVoice: no Deepgram key here, so a good voice reaches the "not configured" answer ──
  {
    const o = await attempt(() => previewOrbitVoice("aura-2-asteria-en"));
    check("previewOrbitVoice: a real voice gets past the gate (to the deployment check)", /isn’t configured/.test(message(o) ?? ""), message(o));
  }
  await malformed("previewOrbitVoice(unknown voice)", () => previewOrbitVoice("aura-2-nobody-en"));
  await malformed("previewOrbitVoice(object)", () => previewOrbitVoice({ voice: "aura-2-asteria-en" }));

  // ── previewOrbitElevenVoice ──
  {
    const o = await attempt(() => previewOrbitElevenVoice("Abc123_def-XYZ"));
    check("previewOrbitElevenVoice: a real-shaped id gets past the gate (to the deployment check)", /isn’t configured/.test(message(o) ?? ""), message(o));
  }
  await malformed("previewOrbitElevenVoice(path segment)", () => previewOrbitElevenVoice("../../v1/user"));
  await malformed("previewOrbitElevenVoice(number)", () => previewOrbitElevenVoice(42));
  await malformed("previewOrbitElevenVoice(empty)", () => previewOrbitElevenVoice(""));

  // ── checkOrbitVoiceProvider: no keys, so the check runs and answers { ok: false } ──
  {
    const fetchesBefore = fetched.length;
    const o = await attempt(() => checkOrbitVoiceProvider("deepgram"));
    check(
      "checkOrbitVoiceProvider: a real provider is checked (unconfigured here, so ok: false)",
      o.threw === undefined && (o.value as { ok?: boolean })?.ok === false,
      message(o) ?? o.value
    );
    check("checkOrbitVoiceProvider: the unconfigured check fetches nothing", fetched.length === fetchesBefore);
  }
  await malformed("checkOrbitVoiceProvider(unknown provider)", () => checkOrbitVoiceProvider("openai"));
  await malformed("checkOrbitVoiceProvider(object)", () => checkOrbitVoiceProvider({ provider: "deepgram" }));
}

main()
  .then(() => {
    console.error = realError;
    if (failures) {
      console.log(`\n${failures} check(s) failed.`);
      process.exit(1);
    }
    console.log("\nAll admin finance and voice action-input checks passed.");
    process.exit(0);
  })
  .catch((err) => {
    console.error = realError;
    console.error(err);
    process.exit(1);
  });
