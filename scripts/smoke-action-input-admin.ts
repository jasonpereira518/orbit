/**
 * The admin console's Server Actions (`src/actions/admin.ts`) check their arguments' shape
 * right after the admin gate and before anything else runs (batch 4 of the action
 * input-validation plan; schemas in `src/lib/admin-action-input.ts`).
 *
 * For all 49 object-taking actions:
 *   - a well-formed call gets PAST the schema: whatever it answers next (a missing account, a
 *     reason that is too short, an unknown surface, Clerk not configured, an exact success),
 *     it is not the generic input refusal and raises no `invalid-input` report. These run
 *     first, because input-refusal reports are throttled per action and an earlier refusal
 *     would hide a later one. Most use values the action itself then refuses (a reason under
 *     four characters, an account that does not exist), so nothing global changes in a shard's
 *     shared database. Three are checked at the schema with the console's exact shapes instead
 *     of run: the global contact upkeep (it visits other accounts' contacts) and the two AI
 *     kill switches (they store an explicit state later smokes would read);
 *   - a handful are real positive controls (comp and account kind on a test account, a
 *     broadcast draft created and deleted, plan rules set to their defaults, an interest-list
 *     row unsubscribed, resubscribed and deleted);
 *   - malformed calls (an extra key, a wrong type, an oversized value, a value outside the
 *     closed set) are refused with `INVALID_INPUT_MESSAGE`: thrown as a `UserFacingError`, as
 *     every action in the file reports failure, except `inviteToSiteAction`, which returns
 *     `{ kind: "error", message }` for its form. They change no rows, raise no fault report and
 *     make no outbound request.
 *
 * And the gate still comes first: a non-admin caller gets `AdminForbiddenError`, malformed
 * input or not.
 *
 * Runs as `demo-user` with NODE_ENV=development, which `isAdminUser` treats as an operator (a
 * local dev server reaches the console). The non-admin case flips NODE_ENV for its calls.
 *
 * Run: npx tsx scripts/smoke-action-input-admin.ts
 */
import "./smoke/_env";

process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import { createRequire } from "node:module";
import { eq, sql, type SQL } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { getDb } from "../src/db";
import {
  adminAuditLog,
  appSurfaceFlags,
  broadcasts,
  calendarSubscriptions,
  constellationSettings,
  feedback,
  feedbackScreenshots,
  imports,
  interestListSignups,
  linkedinAvatars,
  siteSettings,
  userSettings,
} from "../src/db/schema";
import { INVALID_INPUT_MESSAGE } from "../src/lib/action";
import { AdminForbiddenError } from "../src/lib/admin";
import { globalUpkeepOptionsSchema, pauseSwitchInputSchema } from "../src/lib/admin-action-input";
import { FEATURE_KEYS, PLAN_CONFIG } from "../src/lib/plans/plan-config";
import { plansWithFeature } from "../src/lib/plans/plan-overrides";
import { ensureUserSettings } from "../src/lib/user-settings";
import { getWaitlistDemoEnabled } from "../src/lib/waitlist-demo";
import * as admin from "../src/actions/admin";

// `after()` only works inside a request; run its callback inline. The real module objects (not
// ESM namespaces): the app reads the properties at call time.
(createRequire(__filename)("next/server") as { after: (fn: () => unknown) => void }).after = (fn) => {
  void Promise.resolve(typeof fn === "function" ? fn() : fn).catch(() => {});
};
(createRequire(__filename)("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};

// No admin action may reach the network on malformed input. Record every attempt and refuse it.
const fetchCalls: string[] = [];
globalThis.fetch = (async (input: unknown) => {
  fetchCalls.push(typeof input === "string" ? input : String((input as { url?: string })?.url ?? input));
  throw new Error("smoke: no network");
}) as typeof fetch;

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) return void console.log(`  ok   ${label}`);
  failures++;
  console.log(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
}

// A fault report is a console.error line; input refusals are warnings. Collect both per call.
const realError = console.error;
const realWarn = console.warn;
let faults: string[] = [];
let warnings: string[] = [];
console.error = (...args: unknown[]) => void faults.push(String(args[0]));
console.warn = (...args: unknown[]) => void warnings.push(String(args[0]));

const TARGET = "smoke-admin-input-target";
const NOBODY = "smoke-admin-input-nobody";
const SHORT = "no"; // under requireReason's four characters: the action refuses after the schema
const UUID = "00000000-0000-4000-8000-000000000000";

/** Every table an admin action here can write, hashed, as one comparable string. */
async function state() {
  const db = await getDb();
  const tables: PgTable[] = [
    adminAuditLog,
    appSurfaceFlags,
    broadcasts,
    calendarSubscriptions,
    constellationSettings,
    feedback,
    feedbackScreenshots,
    imports,
    interestListSignups,
    linkedinAvatars,
    siteSettings,
    userSettings,
  ];
  const hashes: string[] = [];
  for (const t of tables) {
    const q: SQL = sql`select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as h from ${t} t`;
    const res = (await db.execute(q)) as unknown as { rows?: { h: string }[] } | { h: string }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    hashes.push(rows[0]?.h ?? "");
  }
  return hashes.join(",");
}

type Outcome = { threw?: unknown; value?: unknown };
async function attempt(call: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { value: await call() };
  } catch (threw) {
    return { threw };
  }
}
const isInvalid = (o: Outcome) =>
  (o.threw instanceof Error && o.threw.message === INVALID_INPUT_MESSAGE) ||
  (typeof o.value === "object" &&
    o.value !== null &&
    (o.value as { kind?: unknown }).kind === "error" &&
    (o.value as { message?: unknown }).message === INVALID_INPUT_MESSAGE);
const describe = (o: Outcome) =>
  o.threw instanceof Error ? `threw ${o.threw.name}: ${o.threw.message.slice(0, 120)}` : `returned ${JSON.stringify(o.value)?.slice(0, 120)}`;

/** A call shaped exactly right reaches the action's own logic: no generic refusal, no report. */
async function passesSchema(name: string, call: () => Promise<unknown>) {
  warnings = [];
  const o = await attempt(call);
  const reported = warnings.some((w) => w.includes(`admin.${name}.invalid-input`));
  check(`${name}: well-formed input gets past the schema (${describe(o)})`, !isInvalid(o) && !reported, warnings);
}

/** A malformed call: refused with the generic message, no row change, no fault, no fetch. */
async function refused(label: string, call: () => Promise<unknown>) {
  const before = await state();
  faults = [];
  const fetchesBefore = fetchCalls.length;
  const o = await attempt(call);
  const after = await state();
  check(
    `${label} is refused, changes nothing and reaches nothing`,
    isInvalid(o) && before === after && faults.length === 0 && fetchCalls.length === fetchesBefore,
    { outcome: describe(o), changed: before !== after, faults, fetches: fetchCalls.slice(fetchesBefore) }
  );
}

type Action = (input: never) => Promise<unknown>;
const call = (fn: unknown, input: unknown) => () => (fn as Action)(input as never);

/**
 * One row per action: a well-formed input (usually one the action then refuses on its own
 * terms, so nothing global changes) and the fields to break. `str` names a bounded string field
 * to oversize; `enumField` a closed-set field to give an unknown value.
 */
type Row = {
  name: keyof typeof admin;
  ok: Record<string, unknown>;
  /** A field set to a wrong type or a value the schema refuses. */
  bad: [string, unknown];
  str?: string;
  enumField?: string;
};
/** Well-formed calls that would flip a global switch: checked at the schema instead (below). */
const SCHEMA_ONLY = new Set<string>(["setManagedAiPausedAction", "setWebSearchPausedAction"]);
const big = (n: number) => "x".repeat(n);
const FEATURE = FEATURE_KEYS[0];

const rows: Row[] = [
  { name: "setCompAction", ok: { targetUserId: NOBODY, plan: "orbit", reason: " " }, bad: ["plan", 3], str: "reason", enumField: "plan" },
  { name: "setAccountKindAction", ok: { targetUserId: NOBODY, kind: "tester", reason: SHORT }, bad: ["kind", true], str: "targetUserId", enumField: "kind" },
  { name: "grantLifetimeAction", ok: { targetUserId: NOBODY, reason: "" }, bad: ["targetUserId", 7], str: "reason" },
  { name: "revokeLifetimeAction", ok: { targetUserId: NOBODY, reason: "", includePurchase: false }, bad: ["includePurchase", "yes"], str: "targetUserId" },
  { name: "mintSignInLinkAction", ok: { targetUserId: NOBODY, reason: SHORT }, bad: ["reason", 1], str: "reason" },
  { name: "retryImportAction", ok: { targetUserId: NOBODY, importId: UUID, reason: SHORT }, bad: ["importId", "not-a-uuid"], str: "reason" },
  { name: "cancelImportAction", ok: { targetUserId: NOBODY, importId: UUID, reason: SHORT }, bad: ["importId", 12], str: "targetUserId" },
  { name: "resetOnboardingAction", ok: { targetUserId: NOBODY, scope: "both", reason: SHORT }, bad: ["scope", null], str: "reason", enumField: "scope" },
  { name: "disconnectIntegrationAction", ok: { targetUserId: NOBODY, provider: "gmail", reason: SHORT }, bad: ["provider", 1], str: "reason", enumField: "provider" },
  { name: "setCalendarFeedEnabledAction", ok: { targetUserId: NOBODY, subscriptionId: UUID, enabled: false, reason: SHORT }, bad: ["enabled", "false"], str: "reason" },
  { name: "setAccountSuspendedAction", ok: { targetUserId: NOBODY, suspended: true, reason: SHORT }, bad: ["suspended", 1], str: "reason" },
  { name: "deleteAccountAction", ok: { targetUserId: NOBODY, confirmEmail: "nobody@example.com", reason: SHORT }, bad: ["confirmEmail", []], str: "confirmEmail" },
  { name: "hardDeleteAccountAction", ok: { targetUserId: NOBODY, confirmEmail: "nobody@example.com", reason: SHORT }, bad: ["targetUserId", {}], str: "confirmEmail" },
  { name: "setSurfaceHiddenAction", ok: { surfaceKey: "smoke-no-such-surface", hidden: true }, bad: ["hidden", "true"], str: "surfaceKey" },
  { name: "setSurfaceComingSoonAction", ok: { surfaceKey: "smoke-no-such-surface", soon: true }, bad: ["soon", 0], str: "surfaceKey" },
  { name: "setSurfaceTiersAction", ok: { surfaceKey: "smoke-no-such-surface", plans: ["orbit"] }, bad: ["plans", "orbit"], str: "surfaceKey" },
  { name: "setFeaturePlansAction", ok: { feature: FEATURE, plans: plansWithFeature(PLAN_CONFIG, FEATURE) }, bad: ["plans", [1]], str: "reason", enumField: "feature" },
  { name: "setPlanLimitAction", ok: { plan: "free", field: "contactLimit", value: -1 }, bad: ["value", "5"], enumField: "field" },
  { name: "resetPlanRuleAction", ok: { kind: "feature", feature: FEATURE }, bad: ["feature", 5], enumField: "feature" },
  { name: "setNavOrderAction", ok: { order: ["smoke-not-in-the-sidebar"] }, bad: ["order", "dashboard"] },
  { name: "setConstellationConfigAction", ok: {}, bad: ["minInbound", "3"] },
  { name: "setViewAsUserAction", ok: { on: false }, bad: ["on", "no"] },
  { name: "setPreviewUnreleasedAction", ok: { on: false }, bad: ["on", 1] },
  { name: "setYcModeAction", ok: { on: false }, bad: ["on", null] },
  { name: "unsubscribeInterestListAction", ok: { id: UUID, reason: SHORT }, bad: ["id", "1"], str: "reason" },
  { name: "resubscribeInterestListAction", ok: { id: UUID, reason: SHORT }, bad: ["id", 1], str: "reason" },
  { name: "addManualInterestListPasteAction", ok: { paste: "", eventLabel: "Smoke", reason: SHORT }, bad: ["paste", ["a"]], str: "eventLabel" },
  { name: "deleteInterestListAction", ok: { id: UUID, confirmEmail: "nobody@example.com", reason: SHORT }, bad: ["confirmEmail", 3], str: "confirmEmail" },
  { name: "bulkUnsubscribeInterestListAction", ok: { ids: [UUID], reason: SHORT }, bad: ["ids", UUID], str: "reason" },
  { name: "bulkDeleteInterestListAction", ok: { ids: [UUID], reason: SHORT }, bad: ["ids", ["not-a-uuid"]], str: "reason" },
  { name: "createBroadcastAction", ok: { subject: "", body: "" }, bad: ["body", 5], str: "body" },
  { name: "sendBroadcastTestAction", ok: { subject: "", body: "", to: "smoke@example.com" }, bad: ["to", ["smoke@example.com"]], str: "subject" },
  { name: "sendBroadcastAction", ok: { id: UUID, confirmSubject: "Smoke", reason: SHORT }, bad: ["id", null], str: "confirmSubject" },
  { name: "deleteBroadcastAction", ok: { id: UUID, reason: SHORT }, bad: ["reason", 4], str: "reason" },
  { name: "setFeedbackStatusAction", ok: { id: UUID, status: "triaged", reason: SHORT }, bad: ["status", 2], str: "resolutionNote", enumField: "status" },
  { name: "logFeedbackAction", ok: { email: "nobody@example.com", text: "Smoke feedback", subject: null, source: "call", area: null }, bad: ["area", 4], str: "text", enumField: "source" },
  { name: "replyToFeedbackAction", ok: { id: UUID, body: "Thanks", resolve: false, thankCredits: null, email: false }, bad: ["resolve", "no"], str: "body" },
  { name: "deleteFeedbackScreenshotAction", ok: { id: UUID, reason: SHORT }, bad: ["id", 9], str: "reason" },
  { name: "setSiteStealthAction", ok: { enabled: true, reason: SHORT }, bad: ["enabled", "on"], str: "reason" },
  { name: "setWaitlistDemoAction", ok: { enabled: true }, bad: ["enabled", 1] },
  { name: "inviteToSiteAction", ok: { email: "not-an-address", notify: false }, bad: ["notify", "true"], str: "firstName" },
  { name: "revokeSiteInviteAction", ok: { invitationId: "inv_smoke123", reason: SHORT }, bad: ["invitationId", "../users/x"], str: "reason" },
  { name: "setManagedAiPausedAction", ok: { paused: false, reason: SHORT }, bad: ["paused", "false"], str: "reason" },
  { name: "setWebSearchPausedAction", ok: { paused: false, reason: SHORT }, bad: ["paused", 0], str: "reason" },
  { name: "setMailModeAction", ok: { id: "receipt", mode: "off" }, bad: ["mode", "sometimes"], str: "id", enumField: "id" },
  { name: "sendMailSampleAction", ok: { id: "credits", caseId: "80" }, bad: ["caseId", "five"], str: "caseId", enumField: "id" },
  { name: "blockSharedAvatarAction", ok: { slug: "smoke-admin-input", reason: SHORT }, bad: ["slug", 1], str: "slug" },
  { name: "unblockSharedAvatarAction", ok: { slug: "smoke-admin-input", reason: SHORT }, bad: ["reason", false], str: "reason" },
];

async function main() {
  const db = await getDb();
  await ensureUserSettings(TARGET);
  const target = await db.select({ id: userSettings.userId }).from(userSettings).where(eq(userSettings.userId, TARGET));
  check("the test account exists", target.length === 1);
  // The waitlist demo switch is global and other smokes in a shard share this database:
  // the well-formed call sets it to what it already is.
  const demoRow = rows.find((r) => r.name === "setWaitlistDemoAction")!;
  demoRow.ok = { enabled: await getWaitlistDemoEnabled({ fresh: true }) };

  console.log("Well-formed input gets past the schema (all 49)");
  check("the table covers all 49 object-taking actions (48 here plus the upkeep trigger)", rows.length + 1 === 49, rows.length + 1);
  for (const r of rows) {
    if (SCHEMA_ONLY.has(r.name)) continue;
    await passesSchema(r.name, call(admin[r.name], r.ok));
  }
  // The two AI kill switches store an explicit state that later smokes in a shard would read,
  // so they are checked at the schema with the console's exact shapes rather than run.
  check(
    "setManagedAiPausedAction / setWebSearchPausedAction: the Money page's shapes pass the schema",
    pauseSwitchInputSchema.safeParse({ paused: true, reason: "Paused from the Money page" }).success &&
      pauseSwitchInputSchema.safeParse({ paused: false, reason: "" }).success
  );
  // Upkeep visits other accounts' contacts, so it is checked at the schema with the caller's
  // exact shape (`contact-upkeep-panel.tsx` sends `{ batchSize: 100 }`) rather than run here.
  check(
    "triggerGlobalContactUpkeepAction: the console's { batchSize: 100 } and no options pass the schema",
    globalUpkeepOptionsSchema.safeParse({ batchSize: 100 }).success && globalUpkeepOptionsSchema.safeParse(undefined).success
  );

  console.log("\nPositive controls");
  {
    const comp = await admin.setCompAction({ targetUserId: TARGET, plan: "orbit", reason: "smoke comp grant" });
    const back = await admin.setCompAction({ targetUserId: TARGET, plan: null, reason: "smoke comp revoke" });
    check("setCompAction grants and revokes a comp", comp.plan === "orbit" && back.plan === "free", { comp, back });

    const kind = await admin.setAccountKindAction({ targetUserId: TARGET, kind: "tester", reason: "smoke tester" });
    const none = await admin.setAccountKindAction({ targetUserId: TARGET, kind: null, reason: "smoke customer" });
    check("setAccountKindAction marks a tester and back", kind.kind === "tester" && none.kind === null, { kind, none });

    const draft = await admin.createBroadcastAction({ subject: "Smoke broadcast", body: "A smoke-test broadcast body, long enough." });
    const removed = await admin.deleteBroadcastAction({ id: draft.id, reason: "smoke cleanup" });
    check("createBroadcastAction and deleteBroadcastAction save and remove a draft", draft.ok && removed.ok);

    const config = await admin.setConstellationConfigAction({});
    check("setConstellationConfigAction with no change returns the config", typeof config.enabled === "boolean");

    const plans = await admin.setFeaturePlansAction({ feature: FEATURE, plans: plansWithFeature(PLAN_CONFIG, FEATURE) });
    const reset = await admin.resetPlanRuleAction({ kind: "feature", feature: FEATURE });
    check("setFeaturePlansAction (to the default) and resetPlanRuleAction succeed", plans.ok && reset.ok);

    const [row] = await db
      .insert(interestListSignups)
      .values({ email: "smoke-admin-input@example.com" })
      .returning();
    const unsub = await admin.unsubscribeInterestListAction({ id: row!.id, reason: "smoke unsubscribe" });
    const resub = await admin.resubscribeInterestListAction({ id: row!.id, reason: "smoke resubscribe" });
    const del = await admin.deleteInterestListAction({
      id: row!.id,
      confirmEmail: "smoke-admin-input@example.com",
      reason: "smoke delete",
    });
    check(
      "an interest-list row is unsubscribed, resubscribed and deleted",
      unsub.email === "smoke-admin-input@example.com" && resub.ok && del.ok
    );
  }

  console.log("\nMalformed input is refused (every action)");
  for (const r of rows) {
    const fn = admin[r.name];
    await refused(`${r.name}(extra key)`, call(fn, { ...r.ok, userId: "someone-else" }));
    const [k, v] = r.bad;
    await refused(`${r.name}(${k}: ${JSON.stringify(v)})`, call(fn, { ...r.ok, [k]: v }));
    if (r.str) await refused(`${r.name}(${r.str}: oversized)`, call(fn, { ...r.ok, [r.str]: big(200_001) }));
    if (r.enumField) await refused(`${r.name}(${r.enumField}: not in the set)`, call(fn, { ...r.ok, [r.enumField]: "smoke-unknown" }));
  }
  await refused("setPlanLimitAction(plan: not a plan)", call(admin.setPlanLimitAction, { plan: "platinum", field: "contactLimit", value: 5 }));
  await refused("resetPlanRuleAction(kind: unknown)", call(admin.resetPlanRuleAction, { kind: "everything" }));
  await refused("setSurfaceTiersAction(plans: unknown plan)", call(admin.setSurfaceTiersAction, { surfaceKey: "graph", plans: ["platinum"] }));
  await refused("bulkDeleteInterestListAction(ids: 1,001)", call(admin.bulkDeleteInterestListAction, { ids: Array(1_001).fill(UUID), reason: "smoke bulk" }));
  await refused("setNavOrderAction(order: 101 entries)", call(admin.setNavOrderAction, { order: Array(101).fill("graph") }));
  await refused("replyToFeedbackAction(thankCredits: a string)", call(admin.replyToFeedbackAction, { id: UUID, body: "x", resolve: false, thankCredits: "50", email: false }));
  await refused("sendMailSampleAction(an address)", call(admin.sendMailSampleAction, { id: "credits", caseId: "80", to: "someone@example.com" }));
  await refused("setCompAction(not an object)", call(admin.setCompAction, "orbit"));
  await refused("inviteToSiteAction(not an object)", call(admin.inviteToSiteAction, null));
  for (const bad of [{ batchSize: 0 }, { batchSize: 1.5 }, { batchSize: 10_000 }, { batchSize: "100" }, { batchSize: 5, everything: true }]) {
    await refused(`triggerGlobalContactUpkeepAction(${JSON.stringify(bad)})`, call(admin.triggerGlobalContactUpkeepAction, bad));
  }

  console.log("\nThe admin gate still comes first");
  {
    (process.env as Record<string, string>).NODE_ENV = "test";
    try {
      for (const [label, fn, input] of [
        ["setCompAction, well-formed", admin.setCompAction, { targetUserId: TARGET, plan: "max", reason: "not allowed" }],
        ["setCompAction, malformed", admin.setCompAction, { targetUserId: TARGET, plan: "max", reason: "x", extra: 1 }],
        ["setSiteStealthAction, well-formed", admin.setSiteStealthAction, { enabled: false, reason: "not allowed" }],
        ["triggerGlobalContactUpkeepAction, malformed", admin.triggerGlobalContactUpkeepAction, { batchSize: -1 }],
      ] as const) {
        const before = await state();
        const o = await attempt(call(fn, input));
        check(`a non-admin is refused by the gate (${label})`, o.threw instanceof AdminForbiddenError && before === (await state()), describe(o));
      }
    } finally {
      (process.env as Record<string, string>).NODE_ENV = "development";
    }
  }

}

main()
  .then(() => {
    console.error = realError;
    console.warn = realWarn;
    if (failures) {
      console.log(`\n${failures} check(s) failed.`);
      process.exit(1);
    }
    console.log("\nAll admin action input checks passed.");
    process.exit(0);
  })
  .catch((err) => {
    console.error = realError;
    console.warn = realWarn;
    console.error(err);
    process.exit(1);
  });
