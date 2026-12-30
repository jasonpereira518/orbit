/**
 * Turning the morning push on for one device (`src/actions/push.ts`, `src/lib/push.ts`): whose a
 * browser's subscription is when Orbit sees it again, the test push, the account's switch, and
 * who may use any of it. Then sending with the real `web-push` library, to a push service this file
 * starts on this machine (`scripts/smoke/push-service.ts`). Nothing reaches the network.
 *
 * Run: npx tsx scripts/run-smoke.ts --only smoke-push-device
 */
import "./smoke/_env";

process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import { randomUUID } from "node:crypto";
import { createRequire, registerHooks } from "node:module";
import { inspect } from "node:util";
import { eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { pushSubscriptions, userSettings } from "../src/db/schema";
import { loadWebPush, refreshPushSubscription, savePushSubscription, sendPushToUser, sendTestPush, type PushTransport } from "../src/lib/push";
import "./lib/css-modules-stub";
import { checker } from "./smoke/check";
import { deviceAt, startPushService } from "./smoke/push-service";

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

// Request-only Next APIs, shimmed so the actions and the Settings page can run outside a request.
(nodeRequire("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};
(nodeRequire("next/server") as { after: () => void }).after = () => {};
Object.assign(nodeRequire("next/headers") as object, {
  headers: async () => new Headers({ "user-agent": "smoke" }),
  cookies: async () => ({ get: () => undefined, getAll: () => [] }),
});

const actions = nodeRequire("../src/actions/push") as typeof import("../src/actions/push");
const settingsPage = nodeRequire("../src/app/(clerk)/(app)/settings/page") as typeof import("../src/app/(clerk)/(app)/settings/page");

const t = checker();
// Accounts of this run's own: the suite's database is shared, and nothing here cleans it.
const RUN = randomUUID().slice(0, 8);
const ME = `smoke-push-${RUN}`;
const OTHER = `smoke-push-other-${RUN}`;
const OUTSIDER = `smoke-push-outsider-${RUN}`;
const keys = { p256dh: `B${"A".repeat(86)}`, auth: "a".repeat(22) };
const device = (name: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${RUN}-${name}`, keys });

const NOTHING_WENT_OUT = "Nothing went out. Turn this device off and on again, then send another test.";
const MORNING = { title: "2 things for today", body: "Tap to see them.", url: "/dashboard?from=morning", kind: "morning" };
const devicesOf = async (userId: string) => (await getDb()).select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));

/** Everything `reportError` logs while `fn` runs, spelled out in full. */
async function reportsFrom(fn: () => Promise<unknown>): Promise<string[]> {
  const real = console.error;
  const reports: string[] = [];
  console.error = (...args: unknown[]) => void reports.push(args.map((a) => (typeof a === "string" ? a : inspect(a, { depth: 5 }))).join(" "));
  try {
    await fn();
  } finally {
    console.error = real;
  }
  return reports;
}

/** The library Orbit really sends with. Everywhere else a transport stands in for it. */
async function realSends() {
  // What went wrong is printed only when something did: a report is long.
  const check = (label: string, ok: boolean, detail = "") => t.check(label, ok, ok ? "" : detail);
  const env = process.env as Record<string, string | undefined>;

  // First, before anything loads the library: an install where it cannot be found.
  const unlucky = `smoke-push-unlucky-${RUN}`;
  await savePushSubscription(unlucky, deviceAt("https://127.0.0.1:1/phone/201"), "smoke");
  Object.assign(env, { NEXT_PUBLIC_VAPID_PUBLIC_KEY: "smoke", VAPID_PRIVATE_KEY: "smoke", VAPID_SUBJECT: "smoke" });
  const missing = registerHooks({
    resolve(name, context, next) {
      if (name === "web-push") throw new Error("no such library");
      return next(name, context);
    },
  });
  await t.rejects("a library that cannot be loaded is an error, not a push that failed", () => sendPushToUser(unlucky, MORNING));
  check("and counts against no device", (await devicesOf(unlucky))[0]?.failureCount === 0);
  missing.deregister();

  const vapid = (await import("web-push")).generateVAPIDKeys();
  const subject = "mailto:smoke-subject@example.com";
  const service = await startPushService();
  const account = async (name: string, ...paths: string[]) => {
    const userId = `smoke-push-${name}-${RUN}`;
    for (const path of paths) await savePushSubscription(userId, service.device(path), "smoke");
    return userId;
  };
  Object.assign(env, { NEXT_PUBLIC_VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: subject });
  try {
    const reached = await account("reached", "phone/201");
    const counted = await sendPushToUser(reached, MORNING);
    check("the real library delivers a push", counted.sent === 1 && service.received.length === 1, JSON.stringify(counted));
    const got = service.received[0];
    check("signed with the server's own key", /^vapid t=\S+, ?k=/.test(got?.headers.authorization ?? "") && got!.headers.authorization!.endsWith(vapid.publicKey));
    check(
      "and encrypted: the push service cannot read it",
      got?.headers["content-encoding"] === "aes128gcm" && got.body.length > 0 && !got.body.includes("things for today"),
      `${got?.body.length} bytes`
    );
    check("a morning push is dropped after four hours", got?.headers.ttl === String(4 * 3600), got?.headers.ttl as string);
    for (const kind of ["radar_moment", "test"]) {
      await sendPushToUser(reached, { ...MORNING, kind });
      check(`a ${kind} push after twelve`, service.received.at(-1)?.headers.ttl === String(12 * 3600), service.received.at(-1)?.headers.ttl as string);
    }

    const gone = await account("gone", "old-phone/410");
    const quiet = await reportsFrom(async () => {
      check("a device the push service calls gone is deleted", (await sendPushToUser(gone, MORNING)).removed === 1 && (await devicesOf(gone)).length === 0);
    });
    check("which is not a fault to report", quiet.length === 0, quiet.join());

    const hanging = await account("hanging", "phone/hang");
    const started = Date.now();
    const slow = await reportsFrom(async () => {
      const tried = await sendPushToUser(hanging, MORNING, await loadWebPush(300));
      check("a push service that never answers is a failure, not a wait", tried.failed === 1 && Date.now() - started < 5_000, `${JSON.stringify(tried)} in ${Date.now() - started} ms`);
    });
    check("and the device is kept", (await devicesOf(hanging))[0]?.failureCount === 1);
    check("reported by the error's name and the push service's host", slow.length === 1 && slow[0].includes("[orbit:push.send]") && slow[0].includes("'Error'") && slow[0].includes(service.host), slow.join());

    // A wrong key at setup: every device is refused, and nobody would know.
    const refused = await account("refused", "phone/403", "laptop/403", "tablet/500");
    const reports = await reportsFrom(async () => {
      const tried = await sendPushToUser(refused, MORNING);
      check("a refusal is a failure", tried.failed === 3 && tried.sent === 0, JSON.stringify(tried));
    });
    check("reported once a call, by its status and host", reports.length === 1 && reports[0].includes("[orbit:push.send]") && reports[0].includes("403") && reports[0].includes(service.host), reports.join());
    for (const status of [400, 401]) {
      const userId = await account(`refused-${status}`, `phone/${status}`);
      const said = await reportsFrom(() => sendPushToUser(userId, MORNING));
      check(`so is a ${status}`, said.length === 1 && said[0].includes(String(status)), said.join());
    }
    const busy = await account("busy", "phone/429", "laptop/500");
    check("a push service in trouble of its own is not", (await reportsFrom(() => sendPushToUser(busy, MORNING))).length === 0);

    const nobody = `smoke-push-nobody-home-${RUN}`;
    await savePushSubscription(nobody, deviceAt("https://127.0.0.1:1/phone/201"), "smoke");
    const unreachable = await reportsFrom(() => sendPushToUser(nobody, MORNING));
    check("no connection is reported by its code", unreachable.length === 1 && unreachable[0].includes("ECONNREFUSED"), unreachable.join());

    // "Send test", all the way: it may say so only when this browser's own push was taken.
    const tester = await account("tester", "this-browser/201", "other/201", "refusing/403");
    const [mine, other, refusing] = await devicesOf(tester);
    signedInAs = tester;
    const before = service.received.length;
    const good = await actions.sendTestPush(mine.endpoint);
    check("a test this browser's push service took is sent", good.ok && good.message === "Test sent", JSON.stringify(good));
    const went = service.received.slice(before).map((p) => p.path);
    check("to this browser only", went.join() === new URL(mine.endpoint).pathname && other.endpoint !== mine.endpoint, went.join());
    for (const [what, endpoint] of [["one it refused", refusing.endpoint], ["one for a device that is not saved", ""]]) {
      let bad: Awaited<ReturnType<typeof actions.sendTestPush>> | undefined;
      await reportsFrom(async () => (bad = await actions.sendTestPush(endpoint)));
      check(`${what} is not`, bad?.ok === false && bad.error === NOTHING_WENT_OUT, JSON.stringify(bad));
    }
    signedInAs = ME;

    // An error of the library's own can spell out what it was given.
    const loose = Object.assign(new Error(`bad key ${vapid.privateKey} for ${subject}`), { name: "TypeError" });
    const thrown = await reportsFrom(() => sendPushToUser(refused, MORNING, async () => Promise.reject(loose)));
    check("one with no code is reported by its name", thrown.length === 1 && thrown[0].includes("'TypeError'"), thrown.join());

    const all = [...slow, ...reports, ...unreachable, ...thrown].join("\n");
    const saved = [...(await devicesOf(refused)), ...(await devicesOf(hanging)), ...(await devicesOf(nobody))];
    const secrets = [
      vapid.publicKey, vapid.privateKey, subject, "smoke-subject", "bad key", "Socket timeout", "Received unexpected", "things for today",
      ...saved.flatMap((d) => [d.endpoint, new URL(d.endpoint).pathname, d.p256dh, d.auth]),
    ];
    check("no report holds an address, a key, the subject or the library's words", saved.length === 5 && !secrets.some((text) => all.includes(text)), secrets.filter((text) => all.includes(text)).join());
  } finally {
    for (const key of ["NEXT_PUBLIC_VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"]) delete env[key];
    await service.stop();
  }

  // The job tries up to three times a morning, so a wrong key must not cost anyone their devices.
  const flaky = `smoke-push-flaky-${RUN}`;
  await savePushSubscription(flaky, deviceAt("https://push.test/flaky"), "smoke");
  const failing: PushTransport = async () => ({ statusCode: 500 });
  const setFailures = async (failureCount: number) => (await getDb()).update(pushSubscriptions).set({ failureCount }).where(eq(pushSubscriptions.userId, flaky));
  await setFailures(28);
  check("the 29th failure in a row keeps the device", (await sendPushToUser(flaky, MORNING, failing)).failed === 1 && (await devicesOf(flaky))[0]?.failureCount === 29);
  check("the 30th deletes it", (await sendPushToUser(flaky, MORNING, failing)).removed === 1 && (await devicesOf(flaky)).length === 0);
}

/** Settings offers "Notifications on this device" only when a push could really be sent. */
async function settingsRow() {
  const env = process.env as Record<string, string | undefined>;
  /** The props given to `NotificationSettings`, wherever it sits on the page. */
  const find = (node: unknown): { morningPush?: object } | undefined => {
    if (Array.isArray(node)) return node.map(find).find(Boolean);
    if (!node || typeof node !== "object" || !("props" in node)) return undefined;
    const { type, props } = node as { type: { name?: string }; props: { children?: unknown; morningPush?: object } };
    return type?.name === "NotificationSettings" ? props : find(props.children);
  };
  const offered = async () => {
    const props = find(await settingsPage.default({ searchParams: Promise.resolve({}) }));
    return props ? Boolean(props.morningPush) : "no notification settings";
  };
  env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = "smoke";
  t.check("with the public key alone, Settings does not offer this device", (await offered()) === false);
  Object.assign(env, { VAPID_PRIVATE_KEY: "smoke", VAPID_SUBJECT: "mailto:smoke@example.com" });
  t.check("with all three it does", (await offered()) === true);
  for (const key of ["NEXT_PUBLIC_VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"]) delete env[key];
}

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

  // The test push goes to the browser that asked, and to no other device.
  const pushes: { to: string; raw: string }[] = [];
  const push: PushTransport = async ({ endpoint }, raw) => (pushes.push({ to: endpoint, raw }), { statusCode: 201 });
  await savePushSubscription(ME, device("laptop"), "ua-laptop");
  await savePushSubscription(OTHER, device("theirs"), "theirs");
  const sent = await sendTestPush(ME, device("phone").endpoint, push);
  t.check("the test reaches this device only", sent.sent === 1 && pushes.map((p) => p.to).join() === device("phone").endpoint, JSON.stringify([sent, pushes]));
  t.check(
    "it says what it is and opens Settings",
    pushes[0]?.raw === JSON.stringify({ title: "Orbit can reach you here", body: "Morning messages will show up like this.", url: "/settings", kind: "test" }),
    pushes[0]?.raw
  );
  for (const [whose, name] of [["another account's device", "theirs"], ["a device nobody saved", "unknown"]]) {
    const nothing = await sendTestPush(ME, device(name).endpoint, push);
    t.check(`${whose} gets no test`, nothing.sent === 0 && pushes.length === 1, JSON.stringify([nothing, pushes.length]));
  }

  // Push is not set up here (no VAPID keys), so the action reaches nobody and must say so.
  const answers: Awaited<ReturnType<typeof actions.sendTestPush>>[] = [];
  for (let i = 0; i < 6; i++) answers.push(await actions.sendTestPush(device("phone").endpoint));
  const said = answers.map((a) => (a.ok ? "sent" : a.error));
  t.check("a test that reaches nobody says what to do", said[0] === NOTHING_WENT_OUT, said[0]);
  t.check("five an hour", said.slice(0, 5).every((a) => a === said[0]));
  t.check("the sixth is refused", /hit the test notification limit/.test(said[5]), said[5]);

  await realSends();
  await settingsRow();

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
      sendTestPush: await actions.sendTestPush(device("outsider").endpoint),
      setMorningMessage: await actions.setMorningMessage(false),
    };
    for (const [name, r] of Object.entries(refusals)) {
      t.check(`${name} refuses an account outside the audience`, r.ok === false && r.error === "This isn’t available on your account yet", JSON.stringify(r));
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
