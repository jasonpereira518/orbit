/**
 * Turning the morning push on for one device (`src/actions/push.ts`, `src/lib/push.ts`): whose a
 * browser's subscription is when Orbit sees it again, the test push, the account's switch, and
 * who may use any of it. Every push goes to a transport in this file; nothing reaches the network.
 *
 * Run: npx tsx scripts/run-smoke.ts --only smoke-push-device
 */
import "./smoke/_env";

process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { pushSubscriptions, userSettings } from "../src/db/schema";
import { refreshPushSubscription, savePushSubscription, sendTestPush, type PushTransport } from "../src/lib/push";
import { checker } from "./smoke/check";

const nodeRequire = createRequire(__filename);
let signedInAs: string | null = null;

// Clerk's `auth()`, answering who this smoke says is signed in. Planted before anything loads
// `@/lib/auth`, so the actions below are the real ones asking a fake Clerk.
{
  const path = nodeRequire.resolve("@clerk/nextjs/server");
  const real = nodeRequire("@clerk/nextjs/server") as Record<string, unknown>;
  const stub = new (nodeRequire("node:module").Module)(path) as { filename: string; loaded: boolean; exports: unknown };
  Object.assign(stub, { filename: path, loaded: true, exports: { ...real, auth: async () => ({ userId: signedInAs }) } });
  (nodeRequire.cache as Record<string, unknown>)[path] = stub;
}

// Request-only Next APIs, shimmed so the actions can run outside a request.
(nodeRequire("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};
(nodeRequire("next/headers") as { headers: () => Promise<Headers> }).headers = async () => new Headers({ "user-agent": "smoke" });

const actions = nodeRequire("../src/actions/push") as typeof import("../src/actions/push");

const t = checker();
// Accounts of this run's own: the suite's database is shared, and nothing here cleans it.
const RUN = randomUUID().slice(0, 8);
const ME = `smoke-push-${RUN}`;
const OTHER = `smoke-push-other-${RUN}`;
const OUTSIDER = `smoke-push-outsider-${RUN}`;
const keys = { p256dh: `B${"A".repeat(86)}`, auth: "a".repeat(22) };
const device = (name: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${RUN}-${name}`, keys });

async function main() {
  const db = await getDb();
  // Signed in through the fake Clerk. A local dev server, so everyone is an operator.
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_smoke";
  signedInAs = ME;
  const row = async (name: string) =>
    (await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, device(name).endpoint)))[0];
  const allRows = async () => JSON.stringify(await db.select().from(pushSubscriptions).orderBy(pushSubscriptions.endpoint));

  // Seeing a subscription again: saved if the server dropped it, never taken from someone else.
  t.check("a missing device is saved", await refreshPushSubscription(ME, device("phone"), "ua-1"));
  t.check("and is this account's", (await row("phone"))?.userId === ME);
  await db.update(pushSubscriptions).set({ failureCount: 3 }).where(eq(pushSubscriptions.userId, ME));
  t.check("one already this account's is kept", await refreshPushSubscription(ME, device("phone"), "ua-2"));
  t.check("with its new details", (await row("phone"))?.userAgent === "ua-2");
  t.check("and its failures still counted", (await row("phone"))?.failureCount === 3);

  await savePushSubscription(OTHER, device("shared"), "theirs");
  t.check("another account's answers false", (await refreshPushSubscription(ME, device("shared"), "mine")) === false);
  const theirs = await row("shared");
  t.check("and stays theirs, unchanged", theirs?.userId === OTHER && theirs.userAgent === "theirs");
  const kept = await actions.keepPushDevice(device("shared"));
  t.check("keeping it says no", kept.ok === false);
  t.check("and it is still theirs", (await row("shared"))?.userId === OTHER);
  const quiet = await actions.keepPushDevice(device("phone"));
  t.check("keeping your own says nothing", quiet.ok === true && quiet.message === undefined, JSON.stringify(quiet));
  t.check("pressing Turn on does move it", (await actions.savePushDevice(device("shared"))).ok && (await row("shared"))?.userId === ME);

  t.check("turning it off removes this device only", (await actions.removePushDevice(device("shared").endpoint)).ok);
  t.check("that one is gone", (await row("shared")) === undefined);
  t.check("the other stays", (await row("phone"))?.userId === ME);

  // The test push.
  const pushes: string[] = [];
  const push: PushTransport = async (_target, raw) => (pushes.push(raw), { statusCode: 201 });
  const sent = await sendTestPush(ME, push);
  t.check("the test reaches the saved device", sent.sent === 1 && pushes.length === 1, JSON.stringify(sent));
  t.check(
    "it says what it is and opens Settings",
    pushes[0] === JSON.stringify({ title: "Orbit can reach you here", body: "Morning messages will show up like this.", url: "/settings", kind: "test" }),
    pushes[0]
  );

  // Push is not set up here (no VAPID keys), so the action reaches nobody and must say so.
  const answers: Awaited<ReturnType<typeof actions.sendTestPush>>[] = [];
  for (let i = 0; i < 6; i++) answers.push(await actions.sendTestPush());
  t.check(
    "a test that reaches nobody says what to do",
    answers[0].ok === false && answers[0].message === "Nothing went out. Turn this device off and on again, then send another test.",
    JSON.stringify(answers[0])
  );
  t.check("five an hour", answers.slice(0, 5).every((a) => a.message === answers[0].message));
  t.check("the sixth is refused", answers[5].ok === false && /hit the test notification limit/.test(answers[5].message ?? ""), JSON.stringify(answers[5]));

  // The account's switch.
  const morning = async () => (await db.select().from(userSettings).where(eq(userSettings.userId, ME)))[0]?.morningMessageEnabled;
  t.check("off is saved", (await actions.setMorningMessage(false)).ok && (await morning()) === 0);
  t.check("on is saved", (await actions.setMorningMessage(true)).ok && (await morning()) === 1);

  // Someone signed in who is not an operator, on a deployed server.
  {
    const env = process.env as Record<string, string | undefined>;
    env.NODE_ENV = "test";
    env.ADMIN_USER_IDS = "someone-else";
    signedInAs = OUTSIDER;
    await savePushSubscription(OUTSIDER, device("outsider"), "kept");
    const before = await allRows();
    const refusals = {
      savePushDevice: await actions.savePushDevice(device("outsider-new")),
      keepPushDevice: await actions.keepPushDevice(device("outsider-new")),
      removePushDevice: await actions.removePushDevice(device("outsider").endpoint),
      sendTestPush: await actions.sendTestPush(),
      setMorningMessage: await actions.setMorningMessage(false),
    };
    for (const [name, r] of Object.entries(refusals)) {
      t.check(`${name} refuses an account outside the audience`, r.ok === false && r.message === "This isn’t available on your account yet", JSON.stringify(r));
    }
    t.check("and no device changes", before === (await allRows()));
    const [theirSettings] = await db.select().from(userSettings).where(eq(userSettings.userId, OUTSIDER));
    t.check("nor their switch", theirSettings?.morningMessageEnabled === 1);
  }

  t.done("push-device smoke tests");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
