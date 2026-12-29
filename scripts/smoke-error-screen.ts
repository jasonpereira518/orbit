/**
 * Guards what a person sees when a whole page doesn't load: nothing for a second while Orbit tries
 * once more by itself, then a plain screen with no code in it, where Tell Jason is one press.
 *
 * Every `error.tsx`, and `global-error.tsx`, drawn by Next's own error boundary with real React
 * into linkedom, so a prop that Next renames shows here as a Try again that does nothing. When the
 * retry is due and what counts as its answer are in `src/lib/quiet-retry.test.ts`.
 *
 * Run: npx tsx scripts/smoke-error-screen.ts
 */
import { createRequire, registerHooks } from "node:module";
import { mock } from "node:test";
import { parseHTML } from "linkedom";
import type { ComponentType, ReactNode } from "react";

const page = parseHTML("<!doctype html><html><head></head><body><main></main></body></html>");
const g = globalThis as unknown as Record<string, unknown>;
g.window = page.window;
g.self = page.window;
g.document = page.document;
g.HTMLElement = page.window.HTMLElement;
Object.defineProperty(page.document, "visibilityState", { value: "visible" });
Object.defineProperty(page.window, "location", { value: { pathname: "/contacts" }, configurable: true });
const tab = new Map<string, string>();
const sessionStorage = {
  getItem: (k: string) => tab.get(k) ?? null,
  setItem: (k: string, v: string) => void tab.set(k, v),
  removeItem: (k: string) => void tab.delete(k),
};
Object.assign(page.window, { setTimeout, clearTimeout, sessionStorage });

/** The product events sent, as the server would read them. */
const events: { name: string; props: Record<string, string> }[] = [];
const browser = {
  onLine: true,
  userAgent: "smoke",
  webdriver: false,
  sendBeacon: (_url: string, blob: Blob) => {
    void blob.text().then((text) => events.push(JSON.parse(text)));
    return true;
  },
};
Object.defineProperty(globalThis, "navigator", { value: browser, configurable: true });
Object.defineProperty(page.window, "navigator", { value: browser, configurable: true });

// React strips a page's own <html> and <body> through `attributes`, a list that is live in a browser.
for (const el of [page.document.documentElement, page.document.body]) {
  const now = () => [...(Reflect.get(Object.getPrototypeOf(el), "attributes", el) as Iterable<Attr>)];
  Object.defineProperty(el, "attributes", { value: new Proxy([], { get: (_, part) => Reflect.get(now(), part) }) });
}

let focused: string[] = [];
Object.defineProperty(page.window.HTMLElement.prototype, "focus", {
  value(this: HTMLElement) { focused.push(this.textContent ?? ""); },
});

type Boundary = ComponentType<{ error: unknown; reset: () => void; retry: () => void }>;

const nodeRequire = createRequire(__filename);
/** Whatever loads `id` from here on gets `exports`. */
function plant(id: string, exports: Record<string, unknown>) {
  const path = nodeRequire.resolve(id);
  const Module = nodeRequire("node:module") as new (id: string) => { filename: string; loaded: boolean; exports: unknown };
  (nodeRequire.cache as Record<string, unknown>)[path] = Object.assign(new Module(path), { filename: path, loaded: true, exports });
}

/** The code behind a press on Tell Jason, which is downloaded then: can it be? */
let downloads = true;
registerHooks({
  resolve(id, context, next) {
    if (!downloads && id === "@/lib/error-card") throw new Error("Loading chunk 7 failed.");
    return next(id, context);
  },
});

let toSentry: unknown[] = [];
plant("../src/lib/sentry-lazy", { reportClientError: (err: unknown) => { toSentry.push(err); } });
/** What a retry did, in order. */
let steps: string[] = [];
plant("../src/components/graph/constellation-modules", { resetConstellationModules: () => { steps.push("reset"); } });

const { createElement } = nodeRequire("react") as typeof import("react");
const { createRoot } = nodeRequire("react-dom/client") as typeof import("react-dom/client");
const { ErrorBoundary } = nodeRequire("next/dist/client/components/error-boundary") as { ErrorBoundary: ComponentType<{ errorComponent: Boundary; children?: ReactNode }> };
const { AppRouterContext } = nodeRequire("next/dist/shared/lib/app-router-context.shared-runtime") as typeof import("next/dist/shared/lib/app-router-context.shared-runtime");
const { PathnameContext } = nodeRequire("next/dist/shared/lib/hooks-client-context.shared-runtime") as typeof import("next/dist/shared/lib/hooks-client-context.shared-runtime");
const { DATABASE_OUTAGE_DIGEST } = nodeRequire("../src/lib/errors") as typeof import("../src/lib/errors");
const { setFeedbackWidgetMounted, takeFeedbackOpenRequest } = nodeRequire("../src/lib/feedback-events") as typeof import("../src/lib/feedback-events");

let failures = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) { console.log(`  ok   ${name}`); return; }
  failures++;
  console.log(`  FAIL ${name}`, extra ?? "");
}

const DIGEST = "517068523";
const server = (digest = DIGEST) => () =>
  Object.assign(new Error("An error occurred in the Server Components render."), { digest });
const boundary = (file: string) => (nodeRequire(`../src/app/${file}`) as { default: Boundary }).default;
const APP = "(clerk)/(app)/error.tsx";

/** React works in immediates, which the mocked clock leaves alone. */
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
const pass = async (ms: number) => { mock.timers.tick(ms); await settle(); };

let container: Element | Document;
let unmount = () => {};
let path = 0;
const said = () => ((container as Element).textContent ?? (container as Document).body?.textContent ?? "").trim();
const find = (selector: string) => container.querySelector(selector) as HTMLElement | null;
const pressable = () => [...container.querySelectorAll("button, a")] as HTMLElement[];
const labels = () => pressable().map((b) => b.textContent);
async function press(label: string) {
  const found = pressable().find((b) => b.textContent === label);
  if (!found) throw new Error(`no “${label}” in: ${said()}`);
  found.dispatchEvent(Object.assign(new page.window.Event("click", { bubbles: true, cancelable: true }), { button: 0 }) as unknown as Event);
  await settle();
}

/**
 * Opens a page that throws `answers` in turn, one for each time it is loaded, and then works. Each
 * is its own page, so no two share a turn.
 */
async function open(file: string, answers: (() => unknown)[], { whole = false } = {}) {
  unmount();
  await settle();
  focused = []; toSentry = []; steps = [];
  events.length = 0;
  if (whole) {
    container = page.document as unknown as Document;
    page.document.title = "Contacts · Orbit";
  }
  else {
    container = page.document.createElement("div") as unknown as Element;
    page.document.querySelector("main")!.replaceChildren(container as never);
  }
  let loads = 0;
  // One error a load: React draws a page that throws more than once before giving up on it.
  const thrown = answers.map((make) => make());
  const Page = () => {
    if (loads < thrown.length) throw thrown[loads];
    const done = "The page";
    return whole ? createElement("html", null, createElement("body", null, done)) : done;
  };
  const router = { refresh: () => { loads++; steps.push("refresh"); } };
  const root = createRoot(container, { onCaughtError() {}, onUncaughtError: (err) => check("it draws", false, err) });
  unmount = () => root.unmount();
  const tree = (inside: ReactNode) =>
    createElement(AppRouterContext.Provider, { value: router as never },
      createElement(PathnameContext.Provider, { value: `/page-${path++}` }, inside));
  root.render(tree(createElement(ErrorBoundary, { errorComponent: boundary(file) }, createElement(Page))));
  await settle();
}

/** What the route behind Tell Jason answers, and what it was sent. */
let sent: { words: string; ref?: string }[] = [];
function route(answer: () => Response | Promise<Response>) {
  sent = [];
  g.fetch = async (_url: string, init: { method: string; body: string }) => {
    // The rest is the connection being checked.
    if (init.method === "POST") sent.push(JSON.parse(init.body));
    return answer();
  };
}

async function wait() {
  console.log("while Orbit tries again by itself");
  await open(APP, [server()]);
  const block = container.querySelector("[aria-busy=true]");
  check("the page is an empty block", said() === "" && block?.className === "min-h-[50dvh]", (container as Element).innerHTML);
  check("…announced to nobody", find("[role]") === null && find("[aria-live]") === null);
  check("…with Sentry told", toSentry.length === 1, toSentry.length);
  await pass(1_000);
  check("a retry that works leaves the page", said() === "The page" && steps.join() === "refresh", { said: said(), steps });
  check("…and no trace", focused.length === 0 && events.length === 0 && toSentry.length === 1, { focused, events, toSentry });

  await open(APP, [server(), server()]);
  await pass(1_000);
  check("one that doesn’t shows the screen", find("h1")?.textContent === "This page didn’t load", said());
  check("…with focus on its heading, once", focused.join() === "This page didn’t load", focused);
  check("…counted once", events.length === 1 && events[0].props.where === "boundary.app" && events[0].props.error_kind === "server", events);
  check("…and the same failure isn’t sent to Sentry again", toSentry.length === 1, toSentry.length);

  await open(APP, [server(), server("99")]);
  await pass(1_000);
  check("a different second failure is sent", toSentry.length === 2, toSentry.length);
}

async function words() {
  console.log("the screen");
  setFeedbackWidgetMounted(true);
  await open(APP, [server(), server()]);
  await pass(1_000);
  const text = "This page didn’t loadOrbit already tried twice. Your contacts and notes are safe.Try againGo to dashboardTell Jason";
  check("says so, reassures, and has nothing else", said() === text, said());
  check("…with no code anywhere", !(container as Element).innerHTML.includes(DIGEST));
  check("…as an alert that keeps the “How was …?” prompt away", find("[role=alert]")?.hasAttribute("data-page-fault") === true);
  await press("Try again");
  check("Try again loads the page", said() === "The page", said());

  await open(APP, [() => new Error("Cannot read properties of undefined")]);
  check("an error that isn’t a failed load shows at once, not claiming a second try",
    said() === "This page didn’t loadYour contacts and notes are safe.Try againGo to dashboardTell Jason" && steps.length === 0, said());
  setFeedbackWidgetMounted(false);

  await open("(site)/error.tsx", [server(), server()]);
  await pass(1_000);
  check("outside the app it promises nothing about contacts, and has no Tell Jason",
    said() === "This page didn’t loadOrbit already tried twice. You can try again or head back.Try againBack to the homepage", said());
}

async function unchanged() {
  console.log("an outage, and offline");
  await open(APP, [server(DATABASE_OUTAGE_DIGEST)]);
  check("an outage shows at once in its own words",
    said() === "Temporarily unavailableOrbit is down right nowThis is on our side, not yours. Try again in a little while.Try againGo to dashboard", said());
  await pass(20_000);
  check("…and isn’t retried", steps.length === 0, steps);

  await open(APP, [() => new TypeError("Failed to fetch")]);
  const offline = "No connectionYou’re offlineThis page needs a connection to load. It’ll try again on its own as soon as you’re back.Try againGo to dashboard";
  check("a dropped connection shows at once in its own words", said() === offline, said());
  await pass(20_000);
  check("…isn’t retried on a clock, or sent to Sentry", steps.length === 0 && toSentry.length === 0, { steps, toSentry });

  await open(APP, [server()]);
  browser.onLine = false;
  page.window.dispatchEvent(new page.window.Event("offline"));
  await settle();
  check("losing the connection while it waits shows the offline screen", said() === offline, said());
  await pass(20_000);
  check("…and drops the retry", steps.length === 0, steps);
  browser.onLine = true;
  route(() => new Response(null, { status: 200 }));
  page.window.dispatchEvent(new page.window.Event("online"));
  await settle();
  check("being back online loads the page", said() === "The page" && steps.join() === "refresh", { said: said(), steps });
}

async function tellJason() {
  console.log("Tell Jason");
  setFeedbackWidgetMounted(true);
  const fail = async () => {
    await open(APP, [server(), server()]);
    await pass(1_000);
  };
  // First, because what has been downloaded once is never asked for again.
  await fail();
  route(() => Response.json({ ok: true }));
  downloads = false;
  await press("Tell Jason");
  downloads = true;
  check("if its code doesn’t download, that reads as not sent",
    sent.length === 0 && find("[role=status]")?.textContent === "That didn’t send" && labels().includes("Write to Jason"), said());

  await fail();
  let answer = (_: Response) => {};
  route(() => new Promise((resolve) => { answer = resolve; }));
  await press("Tell Jason");
  check("says it is sending", labels().join() === "Try again,Go to dashboard,Sending…", labels());
  await press("Sending…");
  check("…and sends once however often it is pressed", sent.length === 1, sent);
  answer(Response.json({ ok: true }));
  await settle();
  check("one press sends which page, with the code beside the words",
    sent[0].words === "Error screen on /contacts" && sent[0].ref === DIGEST, sent);
  check("“Jason knows” takes the button’s place",
    find("[role=status]")?.textContent === "Jason knows" && labels().join() === "Try again,Go to dashboard", said());

  for (const [how, reply] of [
    ["an error from the server", () => new Response(null, { status: 500 })],
    ["no connection", () => Promise.reject(new TypeError("Failed to fetch"))],
  ] as const) {
    await fail();
    route(reply);
    await press("Tell Jason");
    check(`${how}: it says so in one line`, find("[role=status]")?.textContent === "That didn’t send", said());
    check("…and offers the panel", labels().join() === "Try again,Go to dashboard,Write to Jason", labels());
    await press("Write to Jason");
    const target = takeFeedbackOpenRequest()?.target;
    check("…with the page filled in and no code",
      target?.view === "compose" && target.prefill?.subject === "Error screen on /contacts" && sent.length === 1, target);
  }
  setFeedbackWidgetMounted(false);
}

async function everyBoundary() {
  console.log("every boundary");
  const files = [
    APP, "(clerk)/(app)/(main)/graph/error.tsx", "(clerk)/(admin)/error.tsx", "(clerk)/(auth)/error.tsx", "(clerk)/(checkout)/error.tsx",
    "(clerk)/(marketing)/error.tsx", "(site)/error.tsx", "error.tsx", "scan/[token]/error.tsx",
  ];
  for (const file of files) {
    const once = file.includes("graph") ? "reset,refresh" : "refresh";
    await open(file, [server(), server()]);
    await pass(1_000);
    check(`${file} retries by itself`, steps.join() === once, steps);
    check("…reassures only someone signed in", said().includes("Your contacts and notes are safe.") === file.startsWith("(clerk)/(app)/"), said());
    await press("Try again");
    check("…and again when pressed", steps.join() === `${once},${once}` && said() === "The page", steps);
  }
}

async function globalError() {
  console.log("global-error.tsx");
  await open("global-error.tsx", [server()], { whole: true });
  check("is an empty page while it waits", page.document.body.textContent === "" && page.document.title === "Contacts · Orbit", page.document.toString());
  await pass(1_000);
  check("…and leaves no trace of a retry that works", page.document.body.textContent === "The page" && focused.length === 0 && events.length === 0 && toSentry.length === 1,
    page.document.toString());

  await open("global-error.tsx", [server(), server()], { whole: true });
  await pass(1_000);
  check("then has the same heading and words, Try again and a link home",
    page.document.body.textContent === "This page didn’t loadOrbit already tried twice. You can try again or head back.Try againBack to the homepage"
      && find("a")?.getAttribute("href") === "/", page.document.body.textContent);
  check("…no code", !page.document.toString().includes(DIGEST));
  check("…focus on its heading, one event and one report", focused.join() === "This page didn’t load" && events.length === 1 && events[0].props.where === "boundary.global" && toSentry.length === 1,
    { focused, events, toSentry });
  await press("Try again");
  check("Try again loads the page", page.document.body.textContent === "The page", page.document.body.textContent);

  browser.onLine = false;
  await open("global-error.tsx", [server()], { whole: true });
  check("offline it shows at once", find("h1")?.textContent === "This page didn’t load" && !page.document.body.textContent!.includes("tried twice"));
  await pass(20_000);
  check("…and isn’t retried", steps.length === 0, steps);
  browser.onLine = true;
}

async function main() {
  // The screens print the error they were given, which is what a console is for but not here.
  console.error = () => {};
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  // First: once React has drawn into part of a document, it won't hear presses on the whole of it.
  await globalError();
  await wait();
  await words();
  await unchanged();
  await tellJason();
  await everyBoundary();
  unmount();
  if (failures) {
    console.log(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll error screen checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.log(err);
  process.exit(1);
});
