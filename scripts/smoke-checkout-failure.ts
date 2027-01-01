/**
 * Guards what a person sees when Stripe's checkout doesn't open: that they weren't charged,
 * that it is Orbit's fault, and one press to tell Jason. The reference code never appears in
 * the words; it travels in `ref` to Jason and in `error_events` to the admin console.
 * A refusal (not on sale, Lifetime) is words for the person and stays plain.
 *
 * The real actions and buttons run, against a throwaway PGlite database. Only the two Stripe
 * calls they make are replaced, so nothing leaves the machine.
 *
 * Run: npx tsx scripts/smoke-checkout-failure.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

import { createRequire } from "node:module";
import { parseHTML } from "linkedom";

const page = parseHTML("<!doctype html><html><body><main></main></body></html>");
const g = globalThis as unknown as Record<string, unknown>;
g.window = page.window;
g.self = page.window;
g.document = page.document;
// Base UI, under the pack button, asks what kind of node it was given.
for (const name of ["Node", "Element", "HTMLElement"]) g[name] = (page as unknown as Record<string, unknown>)[name] ?? (page.window as unknown as Record<string, unknown>)[name];
g.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
Object.defineProperty(page.window, "location", { value: { pathname: "/pricing", href: "" }, configurable: true });

/** Whether the admin's browser has the cookie of someone looking at the app as a user. */
let viewingAsUser = false;
const headers = createRequire(__filename).resolve("next/headers");
createRequire(__filename).cache[headers] = {
  id: headers,
  loaded: true,
  exports: {
    ...createRequire(__filename)("next/headers"),
    cookies: async () => ({ get: () => (viewingAsUser ? { value: "1" } : undefined) }),
  },
} as unknown as NodeJS.Module;

// Demo mode, so `requireUserId` answers without a request. The key only has to be present.
(process.env as Record<string, string>).NODE_ENV = "development";
process.env.STRIPE_SECRET_KEY = "sk_test_smoke_placeholder";

const WORDS = "Checkout didn’t open — you haven’t been charged. This one’s on us";
const SHOWN = "Checkout didn’t openYou haven’t been charged. This one’s on usTell Jason";

let failures = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) { console.log(`  ok   ${name}`); return; }
  failures++; console.log(`  FAIL ${name}`, extra ?? "");
}
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));
async function until(done: () => boolean) {
  for (let i = 0; i < 400 && !done(); i++) await wait(10);
}

async function main() {
  const { createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { desc, sql } = await import("drizzle-orm");
  const { getDb } = await import("../src/db");
  const { errorEvents } = await import("../src/db/schema");
  const { checkoutFailed } = await import("../src/lib/checkout-failure");
  const { getStripe } = await import("../src/lib/stripe");
  const { PRICE_LOOKUP_KEYS } = await import("../src/lib/stripe-config");
  const { startSubscriptionCheckout, startCreditPackCheckout } = await import("../src/actions/billing");
  const { SubscriptionCheckoutButton } = await import("../src/components/pricing/subscription-checkout-button");
  const { BuyPackButton } = await import("../src/components/credits/buy-pack-button");
  const { setCompedPlan } = await import("../src/lib/user-settings");

  const db = await getDb();
  const newestRow = async () =>
    (await db.select().from(errorEvents).orderBy(desc(errorEvents.createdAt)).limit(1))[0];
  const rows = async () => (await db.select().from(errorEvents)).length;

  console.log("a failed checkout");
  const res = await checkoutFailed(new Error("Stripe returned no checkout URL"), "demo-user", "pro");
  if (!("error" in res) || !res.ref) throw new Error(`no code on ${JSON.stringify(res)}`);
  check("says they weren’t charged, and whose fault it is", res.error === WORDS, res.error);
  check("the code rides beside the words", /^[0-9a-f]{8}$/.test(res.ref), res.ref);
  const row = await newestRow();
  check("the same code is on the row", (row?.context as { ref?: string }).ref === res.ref, row);
  check("the row the ops sweep pages on", row?.source === "stripe.checkout" && row.userId === "demo-user", row);

  const stripe = getStripe();
  const patch = (target: object, name: string, value: unknown) => Object.assign(target, { [name]: value });
  patch(stripe.prices, "list", async () => ({
    data: Object.values(PRICE_LOOKUP_KEYS).map((key) => ({ lookup_key: key, id: `price_${key}` })),
  }));
  let session: () => Promise<unknown> = async () => ({ id: "cs_test_smoke", url: null });
  patch(stripe.checkout.sessions, "create", () => session());

  const actions = [
    ["subscription", () => startSubscriptionCheckout("orbit")],
    ["credit pack", () => startCreditPackCheckout()],
  ] as const;

  console.log("a session with no url, and a call Stripe refuses");
  for (const [name, call] of actions) {
    for (const [how, create, kind] of [
      ["no url", async () => ({ id: "cs_test_smoke", url: null }), "unknown"],
      ["refused", async () => Promise.reject(Object.assign(new Error("No such price"), { code: "resource_missing" })), "resource_missing"],
    ] as const) {
      session = create;
      const before = await rows();
      const got = await call();
      const ref = "error" in got ? got.ref : undefined;
      check(`${name}, ${how}: the plain words and a code`, "error" in got && got.error === WORDS && /^[0-9a-f]{8}$/.test(ref ?? ""), got);
      const last = await newestRow();
      check(`${name}, ${how}: reported`, (await rows()) === before + 1 && last.kind === kind && (last.context as { ref?: string }).ref === ref, last);
    }
  }

  console.log("who is told that they are an admin");
  // In development everyone is one.
  const env = process.env as Record<string, string>;
  const refused = () => checkoutFailed(new Error("No such price"), "demo-user", "orbit");
  const forAdmin = await refused();
  check("an admin is", "error" in forAdmin && forAdmin.admin === true, forAdmin);
  viewingAsUser = true;
  const asUser = await refused();
  check("not one who is viewing as a user", "error" in asUser && !("admin" in asUser), asUser);
  viewingAsUser = false;
  env.NODE_ENV = "production";
  const forOthers = await refused();
  env.NODE_ENV = "development";
  check("nobody else, and nothing hints at it", "error" in forOthers && Object.keys(forOthers).join() === "error,ref", forOthers);

  async function press(element: Parameters<ReturnType<typeof createRoot>["render"]>[0]) {
    const host = page.document.createElement("div");
    page.document.querySelector("main")!.replaceChildren(host);
    const root = createRoot(host as unknown as Element, { onUncaughtError: (err) => check("it draws", false, err) });
    root.render(element);
    await until(() => host.querySelector("button") !== null);
    const click = async (label: RegExp) => {
      // The message can be up a moment before the button is itself again, longer on a busy machine.
      const target = () => [...host.querySelectorAll("button")].find((b) => label.test(b.textContent ?? "") && !b.hasAttribute("disabled"));
      await until(() => target() !== undefined);
      const event = new page.window.Event("click", { bubbles: true, cancelable: true });
      Object.assign(event, { button: 0 });
      target()!.dispatchEvent(event);
    };
    await click(/Start|Buy/);
    await until(() => host.querySelector('[role="alert"]') !== null);
    return { host, click, alert: () => host.querySelector('[role="alert"]') };
  }

  const buttons = [
    ["subscription button", () => createElement(SubscriptionCheckoutButton, { plan: "orbit" })],
    ["pack button", () => createElement(BuyPackButton, {})],
  ] as const;

  console.log("on the button");
  session = async () => ({ id: "cs_test_smoke", url: null });
  for (const [name, make] of buttons) {
    let sent = "";
    g.fetch = async (_url: unknown, init?: { body?: unknown }) => {
      const body = init?.body;
      sent = body instanceof FormData ? JSON.stringify([...body.entries()]) : String(body);
      return new Response("{}", { status: 200 });
    };
    const view = await press(make());
    const { ref } = (await newestRow()).context as { ref: string };
    check(`${name}: the card, with Tell Jason`, view.alert()?.textContent === SHOWN, view.alert()?.textContent);
    check(`${name}: no code on screen`, !view.host.innerHTML.includes(ref), view.host.innerHTML);
    // Nothing else on these pages knows who is looking.
    const line = () => view.host.querySelector("[data-slot=error-details]");
    await until(() => line() !== null);
    check(`${name}: Details under it for an admin, closed and not read out`,
      line()?.textContent === "DetailsOnly admins see this" && line()?.closest('[role="alert"]') === null, view.host.innerHTML);
    await view.click(/Tell Jason/);
    await until(() => view.alert()?.textContent?.startsWith("Jason knows") === true);
    check(`${name}: Jason gets the code`, sent.includes(ref), sent);
    check(`${name}: and still no code on screen`, !view.host.innerHTML.includes(ref), view.host.innerHTML);

    // Pressed again, with Stripe not yet answering: the old message must not sit beside it.
    let answer!: (value: unknown) => void;
    const answers = session;
    session = () => new Promise((resolve) => { answer = resolve; });
    await view.click(/Start|Buy/);
    await until(() => answer !== undefined && /Opening checkout/.test(view.host.textContent ?? ""));
    check(`${name}: pressing again clears the message`, view.alert() === null, view.alert()?.textContent);
    // Let it finish: React holds later updates behind an action that is still running.
    answer({ id: "cs_test_smoke", url: null });
    await until(() => !/Opening checkout/.test(view.host.textContent ?? ""));
    session = answers;
  }

  console.log("a refusal");
  const unreported = await rows();
  await setCompedPlan("demo-user", "lifetime");
  const lifetime = await startSubscriptionCheckout("orbit");
  check("Lifetime: words alone", "error" in lifetime && lifetime.error.startsWith("You have Orbit Lifetime") && lifetime.ref === undefined, lifetime);
  check("Lifetime: nothing is reported", (await rows()) === unreported);
  await setCompedPlan("demo-user", null);
  delete process.env.STRIPE_SECRET_KEY;
  const before = await rows();
  for (const [name, call] of actions) {
    const got = await call();
    check(`${name}: words alone`, "error" in got && got.error === "Checkout isn’t open yet. Check back shortly." && got.ref === undefined, got);
  }
  for (const [name, make] of buttons) {
    const view = await press(make());
    check(`${name}: plain text, no card`, view.alert()?.textContent === "Checkout isn’t open yet. Check back shortly." && view.alert()?.querySelector("button") === null, view.alert()?.outerHTML);
  }
  check("nothing is reported for a refusal", (await rows()) === before);

  console.log("a call that throws");
  const BROKE = "Checkout didn’t openIt may work if you try againTell Jason";
  process.env.STRIPE_SECRET_KEY = "sk_test_smoke_placeholder";
  // The read before Stripe is outside the action's own `try`, so this rejects the whole call.
  await db.execute(sql`alter table user_settings rename to user_settings_away`);
  try {
    for (const [name, make] of buttons) {
      const view = await press(make());
      check(`${name}: stays up and says so, with Tell Jason`, view.alert()?.textContent === BROKE && view.host.querySelector("button") !== null, view.alert()?.textContent ?? view.host.innerHTML);
    }
  } finally {
    await db.execute(sql`alter table user_settings_away rename to user_settings`);
  }

  // What the browser is left with in production: a digest, or no answer at all.
  const connect = g.orbitDrizzlePglite;
  const breakReads = (err: Error) => {
    g.orbitDrizzlePglite = () => {
      throw err;
    };
  };
  try {
    for (const [name, make] of buttons) {
      let sent = "";
      g.fetch = async (_url: unknown, init?: { body?: unknown }) => {
        sent = String(init?.body);
        return new Response("{}", { status: 200 });
      };
      breakReads(Object.assign(new Error("An error occurred in the Server Components render."), { digest: "4031337" }));
      const broke = await press(make());
      check(`${name}: and no Details, as no answer said who is looking`, broke.host.querySelector("[data-slot=error-details]") === null, broke.host.innerHTML);
      check(`${name}: a thrown error’s code stays off the screen`, broke.alert()?.textContent === BROKE && !broke.host.innerHTML.includes("4031337"), broke.host.innerHTML);
      await broke.click(/Tell Jason/);
      await until(() => broke.alert()?.textContent?.startsWith("Jason knows") === true);
      check(`${name}: and reaches Jason`, sent.includes("4031337"), sent);

      breakReads(new TypeError("Failed to fetch"));
      const away = await press(make());
      check(`${name}: with no connection, nothing to press`, away.alert()?.textContent === "Couldn’t reach OrbitCheck your connection and try again" && away.alert()?.querySelector("button") === null, away.alert()?.outerHTML);
    }
  } finally {
    g.orbitDrizzlePglite = connect;
  }

  if (failures) throw new Error(`${failures} checkout failure check(s) failed`);
  console.log("All checkout failure checks passed.");
}

run(main);
