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
import { readFileSync } from "node:fs";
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
/** And which errors it was told a person read. */
const reads: { code: string; words: string; path: string }[] = [];
const browser = {
  onLine: true,
  userAgent: "smoke",
  webdriver: false,
  sendBeacon: (_url: string, blob: Blob) => {
    void blob.text().then((text) => {
      const body = JSON.parse(text);
      (body.kind === "read" ? reads : events).push(body);
    });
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
// Focus falls back to <body> when what had it is taken off the page, as in a browser.
let active: Element | null = null;
const take = (el: Element) => { focused.push(el.textContent ?? ""); active = el; };
Object.defineProperty(page.window.HTMLElement.prototype, "focus", { value(this: HTMLElement) { take(this); } });
Object.defineProperty(page.document, "activeElement", {
  get: () => (active && page.document.documentElement.contains(active as never) ? active : page.document.body),
});

type Boundary = ComponentType<{ error: unknown; reset: () => void; retry: () => void }>;

const nodeRequire = createRequire(__filename);
/** Whatever loads `id` from here on gets `exports`. */
function plant(id: string, exports: Record<string, unknown>) {
  const path = nodeRequire.resolve(id);
  const Module = nodeRequire("node:module") as new (id: string) => { filename: string; loaded: boolean; exports: unknown };
  (nodeRequire.cache as Record<string, unknown>)[path] = Object.assign(new Module(path), { filename: path, loaded: true, exports });
}

/** The code behind a press on Tell Jason, which is downloaded then: does it come? */
let download: "comes" | "fails" | "hangs" = "comes";
/** How often the code behind Details, an admin's alone, was asked for. */
let detailsAsked = 0;
registerHooks({
  resolve(id, context, next) {
    if (id === "@/components/admin/error-details") detailsAsked++;
    if (id !== "@/lib/error-card" || download === "comes") return next(id, context);
    if (download === "fails") throw new Error("Loading chunk 7 failed.");
    return { url: "data:text/javascript,await new Promise(() => {})", format: "module", shortCircuit: true };
  },
});

let toSentry: unknown[] = [];
plant("../src/lib/sentry-lazy", { reportClientError: (err: unknown) => { toSentry.push(err); } });
/** What a retry did, in order. */
let steps: string[] = [];
plant("../src/components/graph/constellation-modules", { resetConstellationModules: () => { steps.push("reset"); } });
let meeting = false;
plant("../src/components/capture/meeting-session", { useMeetingFlow: () => ({ busy: meeting }) });

const { createElement, Suspense, use } = nodeRequire("react") as typeof import("react");
const { createRoot } = nodeRequire("react-dom/client") as typeof import("react-dom/client");
const { ErrorBoundary } = nodeRequire("next/dist/client/components/error-boundary") as { ErrorBoundary: ComponentType<{ errorComponent: Boundary; children?: ReactNode }> };
const { AppRouterContext } = nodeRequire("next/dist/shared/lib/app-router-context.shared-runtime") as typeof import("next/dist/shared/lib/app-router-context.shared-runtime");
const { PathnameContext } = nodeRequire("next/dist/shared/lib/hooks-client-context.shared-runtime") as typeof import("next/dist/shared/lib/hooks-client-context.shared-runtime");
const { DATABASE_OUTAGE_DIGEST } = nodeRequire("../src/lib/errors") as typeof import("../src/lib/errors");
const { setFeedbackWidgetMounted, takeFeedbackOpenRequest } = nodeRequire("../src/lib/feedback-events") as typeof import("../src/lib/feedback-events");
const { setAdminViewer } = nodeRequire("../src/lib/admin-viewer") as typeof import("../src/lib/admin-viewer");
const { openVoice, closeVoice } = nodeRequire("../src/lib/voice/dock-store") as typeof import("../src/lib/voice/dock-store");

let failures = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) { console.log(`  ok   ${name}`); return; }
  failures++;
  console.log(`  FAIL ${name}`, extra ?? "");
}

// The screens print the error they were given, which is what a console is for but not here.
const given = new Set<unknown>();
const complaints: unknown[][] = [];
console.error = (...args: unknown[]) => { if (!args.some((arg) => given.has(arg))) complaints.push(args); };

const DIGEST = "517068523";
const server = (digest = DIGEST) => () =>
  Object.assign(new Error("An error occurred in the Server Components render."), { digest });
const chunk = () => Object.assign(new Error("Loading chunk 12 failed."), { name: "ChunkLoadError" });
type Answer = (() => unknown) & { gate?: Promise<void>; inLayout?: boolean };
let arrive = () => {};
/** An answer that is out until `arrive()`. */
const slow = (make: () => unknown): Answer =>
  Object.assign(() => make(), { gate: new Promise<void>((resolve) => { arrive = resolve; }) });
const boundary = (file: string) => (nodeRequire(`../src/app/${file}`) as { default: Boundary }).default;
const APP = "(clerk)/(app)/error.tsx";

/** React works in immediates, which the mocked clock leaves alone. */
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
const pass = async (ms: number) => {
  // In steps, so that what one timer starts gets to happen before the next goes off.
  for (; ms > 0; ms -= 1_000) { mock.timers.tick(Math.min(ms, 1_000)); await settle(); }
};

/** React leaves a skeleton up for 0.3 seconds, by the real clock, which it took before this one was mocked. */
const realTimeout = setTimeout;
const skeletonOver = async () => { await new Promise((r) => realTimeout(r, 400)); await settle(); };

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
 * is its own page, so no two share a turn. `skeleton` gives it a loading.tsx, and an answer marked
 * `inLayout` is thrown by the layout around it, which the root's boundary catches.
 */
async function open(file: string, answers: Answer[], { whole = false, skeleton = false } = {}) {
  unmount();
  await settle();
  focused = []; toSentry = []; steps = []; active = null;
  events.length = reads.length = 0;
  route(() => new Response(null, { status: 200 }));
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
  for (const error of thrown) given.add(error);
  const useAnswer = (inLayout: boolean) => {
    if (loads >= answers.length || Boolean(answers[loads].inLayout) !== inLayout) return;
    const { gate } = answers[loads];
    if (gate) use(gate);
    throw thrown[loads];
  };
  const Page = () => {
    useAnswer(false);
    const done = "The page";
    return whole ? createElement("html", null, createElement("body", null, done)) : done;
  };
  const Layout = ({ children }: { children?: ReactNode }) => { useAnswer(true); return children; };
  const router = { refresh: () => { loads++; steps.push("refresh"); draw(); } };
  const root = createRoot(container, { onCaughtError() {}, onUncaughtError: (err) => check("it draws", false, err) });
  unmount = () => root.unmount();
  const value = `/page-${path++}`;
  const draw = () => {
    const drawn = createElement(Page);
    const inside = createElement(ErrorBoundary, { errorComponent: boundary(file) },
      skeleton ? createElement(Suspense, { fallback: "Loading" }, drawn) : drawn);
    root.render(createElement(AppRouterContext.Provider, { value: router as never },
      createElement(PathnameContext.Provider, { value },
        whole ? inside : createElement(ErrorBoundary, { errorComponent: boundary("error.tsx") }, createElement(Layout, null, inside)))));
  };
  draw();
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
  check("the page is an empty block", said() === "" && /\bmin-h-\[50dvh\]/.test(block?.className ?? "") && find("[aria-hidden]") === null, (container as Element).innerHTML);
  check("…announced to nobody", find("[role=alert]") === null && find("[role=status]")?.textContent === "");
  check("…with Sentry told", toSentry.length === 1, toSentry.length);
  await pass(1_000);
  check("a retry that works leaves the page", said() === "The page" && steps.join() === "refresh", { said: said(), steps });
  check("…and no trace", focused.length === 0 && events.length === 0 && reads.length === 0 && toSentry.length === 1, { focused, events, reads, toSentry });

  await open(APP, [server(), server()]);
  await pass(1_000);
  check("one that doesn’t shows the screen", find("h1")?.textContent === "This page didn’t load", said());
  check("…with focus on its heading, once", focused.join() === "This page didn’t load", focused);
  check("…counted once", events.length === 1 && events[0].props.where === "boundary.app" && events[0].props.error_kind === "server", events);
  check("…and the server told once which error it was, in which words and where",
    reads.length === 1 && reads[0].code === DIGEST && reads[0].words === "This page didn’t load" && reads[0].path === "/contacts", reads);
  check("…and the same failure isn’t sent to Sentry again", toSentry.length === 1, toSentry.length);

  await open(APP, [server(), server("99")]);
  await pass(1_000);
  check("a different second failure is sent", toSentry.length === 2, toSentry.length);

  await open(APP, [server(), slow(server())]);
  const region = find("[role=status]");
  await pass(1_000);
  await pass(999);
  check("nothing shows for two seconds", said() === "" && find("[aria-hidden]") === null, (container as Element).innerHTML);
  await pass(1);
  await skeletonOver();
  check("then a small sign of loading does, read out once",
    find("[role=status]") === region && region?.textContent === "Still loading…" && find("[aria-hidden]") !== null && find("[aria-busy=true]") === null, (container as Element).innerHTML);
  await pass(7_000);
  check("…and stays", region?.textContent === "Still loading…", said());
  await pass(1_000);
  check("…until the screen comes", find("h1")?.textContent === "This page didn’t load" && find("[role=status]") === null, said());

  await open(APP, [server(), Object.assign(server(), { inLayout: true })]);
  await pass(1_000);
  await pass(20_000);
  check("a retry whose answer comes up in another boundary isn’t followed by one more",
    steps.join() === "refresh" && labels().join() === "Try again,Back to the homepage", { steps, said: said() });
}

/** The screen comes up after ten seconds, and the retry's answer after that. */
async function lateAnswer() {
  console.log("an answer after the screen");
  setFeedbackWidgetMounted(true);
  const box = page.document.body.appendChild(page.document.createElement("textarea")) as unknown as HTMLElement;
  const wait = async (answer: () => unknown = server(), options = {}) => {
    await open(APP, [server(), slow(answer)], options);
    await pass(1_000);
    await pass(9_000);
  };
  const alone = () => ({ said: said(), focused, events: events.length, reads: reads.length, alert: find("[role=alert]")?.textContent });

  await wait();
  const first = find("h1");
  check("the screen is up after ten seconds", said().startsWith("This page didn’t loadOrbit already tried twice.") && focused.length === 1 && events.length === 1, alone());
  arrive();
  await settle();
  check("then the answer swaps it for one saying the same", find("h1") !== first && said().startsWith("This page didn’t loadOrbit already tried twice."), alone());
  check("…which isn’t read out or counted again", find("[role=alert]") === null && events.length === 1 && reads.length === 1 && toSentry.length === 1, alone());
  check("…and takes back the focus that the swap lost", active === find("h1") && focused.length === 2, alone());
  await pass(60_000);
  check("…and isn’t followed by another retry", steps.join() === "refresh", steps);

  await wait();
  box.focus();
  focused = [];
  arrive();
  await settle();
  check("someone typing elsewhere keeps their focus", focused.length === 0 && active === box, alone());

  await wait(server(DATABASE_OUTAGE_DIGEST));
  arrive();
  await settle();
  check("an answer that changes the words is read out", find("[role=alert]")?.textContent?.startsWith("Orbit is down right now") === true && events.length === 2, alone());

  await open(APP, [server(), slow(server())], { skeleton: true });
  await pass(1_000);
  check("a loading skeleton can stand in between", said() === "Loading", said());
  await pass(61_000);
  arrive();
  await skeletonOver();
  await pass(20_000);
  check("…and a slow answer behind it shows the screen, with no other retry", said().startsWith("This page didn’t load") && steps.join() === "refresh", { said: said(), steps });
  check("…read out and counted, as nothing was up before", find("[role=alert]") !== null && events.length === 1, alone());

  let reply = (_: Response) => {};
  await wait();
  route(() => new Promise((resolve) => { reply = resolve; }));
  await press("Tell Jason");
  arrive();
  await settle();
  check("a report still sending goes on sending", labels().join() === "Try again,Go to dashboard,Sending…", labels());
  await press("Sending…");
  pressable().at(-1)!.focus();
  reply(Response.json({ ok: true }));
  await settle();
  check("…once, and says when Jason knows", sent.length === 1 && find("[role=status]")?.textContent === "Jason knows" && labels().length === 2, { sent, said: said() });
  check("…keeping the focus of whoever was on the button", active === find("[role=status]"), active?.textContent);

  await wait();
  route(() => Response.json({ ok: true }));
  await press("Tell Jason");
  arrive();
  await settle();
  check("one that was sent stays sent", said().endsWith("Jason knows") && labels().length === 2, said());
  check("…without being read out again", find("[role=status]") === null, (container as Element).innerHTML);

  await wait();
  route(() => new Response(null, { status: 500 }));
  await press("Tell Jason");
  arrive();
  await settle();
  check("one that didn’t send still offers the panel", labels().at(-1) === "Write to Jason" && said().endsWith("That didn’t send"), said());
  box.remove();
  setFeedbackWidgetMounted(false);
}

async function heldBack() {
  console.log("when the retry must hold back");
  await open(APP, [chunk]);
  route(() => Promise.reject(new TypeError("Failed to fetch")));
  await pass(1_000);
  check("a connection that is gone without anyone noticing shows as that", said().startsWith("No connectionCan’t reach Orbit"), said());
  check("…with no retry, which would end in the browser’s own page", steps.length === 0, steps);
  route(() => new Response(null, { status: 200 }));
  page.window.dispatchEvent(new page.window.Event("offline"));
  page.window.dispatchEvent(new page.window.Event("online"));
  await settle();
  check("…and the page loads once it is back", said() === "The page" && steps.join() === "refresh", { said: said(), steps });

  console.log("back online, with the page still on its way");
  setFeedbackWidgetMounted(true);
  for (const gone of ["You’re offline", "Can’t reach Orbit"]) {
    await open(APP, [server(), server(), slow(server("99"))]);
    await pass(1_000);
    // With no network at all, or with one that Orbit doesn't answer on.
    route(() => Promise.reject(new TypeError("Failed to fetch")));
    page.window.dispatchEvent(new page.window.Event("offline"));
    if (gone === "Can’t reach Orbit") page.window.dispatchEvent(new page.window.Event("online"));
    await settle();
    check(`“${gone}” shows`, said().startsWith(`No connection${gone}`), said());
    route(() => new Response(null, { status: 200 }));
    if (gone === "Can’t reach Orbit") await pass(3_000);
    else page.window.dispatchEvent(new page.window.Event("online"));
    await settle();
    check("…and stays while the page is asked for again", steps.length === 2 && said().startsWith(`No connection${gone}`), { steps, said: said() });
    arrive();
    await settle();
    check("…until it answers", said().startsWith("This page didn’t load"), said());
  }
  setFeedbackWidgetMounted(false);

  const call = () => openVoice(null, {} as never);
  for (const file of [APP, "(clerk)/(app)/(main)/graph/error.tsx"]) {
    for (const [what, on, off] of [
      ["a meeting", () => { meeting = true; }, () => { meeting = false; }],
      ["a voice call", call, closeVoice],
    ] as const) {
      on();
      await open(file, [server()]);
      check(`${file}: during ${what} the screen shows at once`, said().startsWith("This page didn’t loadYour contacts and notes are safe."), said());
      await pass(20_000);
      check("…and nothing is retried", steps.length === 0, steps);
      off();
    }
  }
  await open(APP, [server()]);
  await pass(500);
  call();
  await settle();
  check("a call that starts during the wait ends it", said().startsWith("This page didn’t loadYour contacts and notes are safe."), said());
  await pass(20_000);
  check("…and nothing is retried", steps.length === 0, steps);
  closeVoice();
}

async function words() {
  console.log("the screen");
  setFeedbackWidgetMounted(true);
  await open(APP, [server(), server()]);
  await pass(1_000);
  const text = "This page didn’t loadOrbit already tried twice. Your contacts and notes are safe.Try againGo to dashboardTell Jason";
  check("says so, reassures, and has nothing else", said() === text, said());
  check("…with no code anywhere", !(container as Element).innerHTML.includes(DIGEST));
  check("…reads out the heading and the sentence, not the buttons",
    find("[role=alert]")?.textContent === "This page didn’t loadOrbit already tried twice. Your contacts and notes are safe.", find("[role=alert]")?.textContent);
  check("…and keeps the “How was …?” prompt away", find("[data-page-fault]")?.contains(find("[role=alert]")) === true);
  await press("Try again");
  check("Try again loads the page", said() === "The page", said());

  await open(APP, [() => new Error("Cannot read properties of undefined")]);
  check("an error that isn’t a failed load shows at once, not claiming a second try",
    said() === "This page didn’t loadYour contacts and notes are safe.Try againGo to dashboardTell Jason" && steps.length === 0, said());
  check("…and has no code to tell the server", events.length === 1 && reads.length === 0, { events, reads });
  for (const thrown of [null, undefined, "boom", {}]) {
    await open(APP, [() => thrown]);
    check(`so does ${JSON.stringify(thrown)} when that is what was thrown`, said().startsWith("This page didn’t loadYour contacts and notes are safe."), said());
  }
  setFeedbackWidgetMounted(false);

  await open("(site)/error.tsx", [server(), server()]);
  await pass(1_000);
  check("outside the app it promises nothing about contacts, and has no Tell Jason",
    said() === "This page didn’t loadOrbit already tried twice. You can try again or head back.Try againBack to the homepage", said());
}

async function unchanged() {
  console.log("an outage, and offline");
  // Inside the app, where Tell Jason could show: neither screen offers it, as nothing would arrive.
  setFeedbackWidgetMounted(true);
  await open(APP, [server(DATABASE_OUTAGE_DIGEST)]);
  check("an outage shows at once in its own words",
    said() === "Temporarily unavailableOrbit is down right nowThis is on our side, not yours. Try again in a little while.Try againGo to dashboard", said());
  await pass(20_000);
  check("…and isn’t retried", steps.length === 0, steps);
  check("…nor told as an error of Orbit’s that someone read", events.length === 1 && reads.length === 0, { events, reads });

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
  check("…with nothing to tell the server, as the words are about the connection", reads.length === 0, reads);
  await pass(20_000);
  check("…and drops the retry", steps.length === 0, steps);
  browser.onLine = true;
  route(() => new Response(null, { status: 200 }));
  page.window.dispatchEvent(new page.window.Event("online"));
  await settle();
  check("being back online loads the page", said() === "The page" && steps.join() === "refresh", { said: said(), steps });
  setFeedbackWidgetMounted(false);
}

async function tellJason() {
  console.log("Tell Jason");
  setFeedbackWidgetMounted(true);
  const fail = async () => {
    await open(APP, [server(), server()]);
    await pass(1_000);
  };
  // First, because what has been downloaded once is never asked for again.
  const unsent = () => sent.length === 0 && find("[role=status]")?.textContent === "That didn’t send" && labels().includes("Write to Jason");
  await fail();
  route(() => Response.json({ ok: true }));
  download = "fails";
  await press("Tell Jason");
  check("if its code doesn’t download, that reads as not sent", unsent(), said());

  await fail();
  route(() => Response.json({ ok: true }));
  download = "hangs";
  await press("Tell Jason");
  download = "comes";
  await pass(14_000);
  check("while it is on its way the button says so", labels().at(-1) === "Sending…", labels());
  await pass(1_000);
  check("…but not for good", unsent(), said());

  await fail();
  let answer = (_: Response) => {};
  route(() => new Promise((resolve) => { answer = resolve; }));
  await press("Tell Jason");
  check("says it is sending", labels().join() === "Try again,Go to dashboard,Sending…", labels());
  await press("Sending…");
  check("…and sends once however often it is pressed", sent.length === 1, sent);
  pressable().at(-1)!.focus();
  answer(Response.json({ ok: true }));
  await settle();
  check("one press sends which page, with the code beside the words",
    sent[0].words === "Error screen on /contacts" && sent[0].ref === DIGEST, sent);
  check("“Jason knows” takes the button’s place",
    find("[role=status]")?.textContent === "Jason knows" && labels().join() === "Try again,Go to dashboard", said());
  check("…and the focus it had", active === find("[role=status]"), active?.textContent);

  await fail();
  route(() => Response.json({ ok: true }));
  await press("Tell Jason");
  check("…and takes none that was elsewhere", active === find("h1"), active?.textContent);

  console.log("the connection drops with Tell Jason up");
  const drop = async () => {
    page.window.dispatchEvent(new page.window.Event("offline"));
    await settle();
  };
  const back = async () => {
    route(() => new Response(null, { status: 200 }));
    page.window.dispatchEvent(new page.window.Event("online"));
    await settle();
  };
  await fail();
  pressable().at(-1)!.focus();
  await drop();
  check("not pressed, it goes, and focus goes to the heading", labels().length === 2 && active === find("h1"), { labels: labels(), active: active?.textContent });
  await back();
  await fail();
  const elsewhere = page.document.body.appendChild(page.document.createElement("textarea")) as unknown as HTMLElement;
  elsewhere.focus();
  await drop();
  check("…but not from anywhere else", active === elsewhere, active?.textContent);
  elsewhere.remove();
  await back();

  await fail();
  route(() => new Promise((resolve) => { answer = resolve; }));
  await press("Tell Jason");
  pressable().at(-1)!.focus();
  await drop();
  check("once pressed it stays, still sending", labels().at(-1) === "Sending…" && active?.textContent === "Sending…", { labels: labels(), active: active?.textContent });
  answer(Response.json({ ok: true }));
  await settle();
  check("…and says what came of it, with the focus", find("[role=status]")?.textContent === "Jason knows" && active === find("[role=status]"), said());
  await back();

  await fail();
  route(() => new Response(null, { status: 500 }));
  await press("Tell Jason");
  await drop();
  check("one that didn’t send stays too", labels().at(-1) === "Write to Jason" && said().endsWith("That didn’t send"), said());
  await back();

  await fail();
  route(() => Promise.reject(new TypeError("Failed to fetch")));
  const pressing = press("Tell Jason");
  await drop(); // before the code behind the button has come
  await pressing;
  check("one whose code comes only after that says so too, never what it would have sent", labels().at(-1) === "Write to Jason" && said().endsWith("That didn’t send"), said());
  await back();

  for (const status of [429, 422]) {
    await fail();
    route(() => Response.json({ message: "You’ve told Jason a few times just now — try again in 3 minutes" }, { status }));
    await press("Tell Jason");
    check(`a ${status} says why`, find("[role=status]")?.textContent === "That didn’t sendYou’ve told Jason a few times just now — try again in 3 minutes", said());
  }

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

async function details() {
  console.log("Details, for an admin");
  setFeedbackWidgetMounted(true);
  const line = () => find("[data-slot=error-details]");
  const toggle = () => line()?.querySelector("button") ?? null;
  const says = () => (line()?.textContent ?? "").replace("DetailsOnly admins see this", "");
  const pressLine = async () => {
    toggle()!.dispatchEvent(Object.assign(new page.window.Event("click", { bubbles: true, cancelable: true }), { button: 0 }) as unknown as Event);
    await settle();
  };
  const lookups: string[] = [];
  let reply: () => Response | Promise<Response> = () => Response.json({ found: false });
  const fail = async (...answers: Answer[]) => {
    await open(APP, answers.length ? answers : [server(), server()]);
    await pass(1_000);
    lookups.length = 0;
    const rest = g.fetch as (url: string, init?: unknown) => Promise<Response>;
    g.fetch = async (url: string, init?: unknown) => {
      if (!String(url).startsWith("/api/admin/")) return rest(url, init);
      lookups.push(url);
      return reply();
    };
  };

  await fail();
  const plain = (container as Element).innerHTML;
  check("nobody else has the line, or downloads its code", line() === null && detailsAsked === 0, { plain, detailsAsked });

  setAdminViewer(true);
  await skeletonOver();
  await fail();
  check("it is under the buttons, closed, and the rest is what it was", (line()?.textContent ?? "") === "DetailsOnly admins see this" && (container as Element).innerHTML.replace(line()!.outerHTML, "") === plain, (container as Element).innerHTML);
  check("…outside what is read out, and nothing is asked yet", line()?.closest("[role=alert]") === null && line()?.getAttribute("aria-live") === "off" && lookups.length === 0, lookups);
  await pressLine();
  check("open, it asks by the digest and says what it hears",
    lookups.join() === `/api/admin/error-details?code=${DIGEST}` && says() === "No record of this one. The browser says: Error: An error occurred in the Server Components render.Copy", { lookups, says: says() });
  check("…with no code on screen", !said().includes(DIGEST), said());

  reply = () => new Promise<Response>(() => {});
  await fail();
  await pressLine();
  check("while the answer is out it says so", says() === "Loading…", says());
  await pass(15_000);
  check("…but not for good", says().startsWith("Couldn’t load the details. The browser says: Error: "), says());

  await fail(server(DATABASE_OUTAGE_DIGEST));
  await pressLine();
  check("in an outage nothing was saved, so nothing is asked", lookups.length === 0 && says().startsWith("No record of this one. "), { lookups, says: says() });
  for (const [thrown, says_] of [
    [new TypeError("Failed to fetch"), "No record of this one. The browser says: TypeError: Failed to fetchCopy"],
    ["boom", "No record of this one. The browser says: boomCopy"],
    [null, "No record of this oneCopy"],
    [undefined, "No record of this oneCopy"],
    [{}, "No record of this oneCopy"],
  ] as const) {
    await fail(() => thrown);
    await pressLine();
    check(`${thrown instanceof Error ? thrown.name : JSON.stringify(thrown)}: it has only what the browser knows`, lookups.length === 0 && says() === says_, { lookups, says: says() });
  }
  setAdminViewer(false);
  await settle();
  check("it goes when the admin looks at the app as a user", line() === null, said());
  setFeedbackWidgetMounted(false);
}

async function everyBoundary() {
  console.log("every boundary");
  check("the root layout has the screen, or each boundary brings its own copy to every page (12 KB)", readFileSync("src/app/layout.tsx", "utf8").includes("<SharedErrorScreen />"));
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
  check("…and leaves no trace of a retry that works", page.document.body.textContent === "The page" && focused.length === 0 && events.length === 0 && reads.length === 0 && toSentry.length === 1,
    page.document.toString());

  await open("global-error.tsx", [server(), server()], { whole: true });
  await pass(1_000);
  check("then has the same heading and words, Try again and a link home",
    page.document.body.textContent === "This page didn’t loadOrbit already tried twice. You can try again or head back.Try againBack to the homepage"
      && find("a")?.getAttribute("href") === "/", page.document.body.textContent);
  check("…no code", !page.document.toString().includes(DIGEST));
  check("…focus on its heading, one event and one report", focused.join() === "This page didn’t load" && events.length === 1 && events[0].props.where === "boundary.global" && toSentry.length === 1,
    { focused, events, toSentry });
  check("…and the server told once which error it was", reads.length === 1 && reads[0].code === DIGEST && reads[0].words === "This page didn’t load", reads);
  await press("Try again");
  check("Try again loads the page", page.document.body.textContent === "The page", page.document.body.textContent);

  await open("global-error.tsx", [server(), slow(server())], { whole: true });
  await pass(1_000);
  await pass(9_000);
  arrive();
  await settle();
  check("an answer after the screen isn’t counted again", find("h1") !== null && events.length === 1 && reads.length === 1 && toSentry.length === 1 && steps.join() === "refresh", { events, reads, toSentry, steps });
  check("…and takes back the focus that the swap lost", active === find("h1") && focused.length === 2, focused);

  await open("global-error.tsx", [chunk], { whole: true });
  check("code that didn’t download shows at once, as the connection may be gone", find("h1")?.textContent === "This page didn’t load");
  await pass(20_000);
  check("…and isn’t retried", steps.length === 0, steps);

  await open("global-error.tsx", [() => null], { whole: true });
  check("so does null, if that is what was thrown", find("h1")?.textContent === "This page didn’t load" && reads.length === 0, reads);

  browser.onLine = false;
  await open("global-error.tsx", [server()], { whole: true });
  check("offline it shows at once", find("h1")?.textContent === "This page didn’t load" && !page.document.body.textContent!.includes("tried twice"));
  await pass(20_000);
  check("…and isn’t retried", steps.length === 0, steps);
  browser.onLine = true;
}

async function main() {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  // First: once React has drawn into part of a document, it won't hear presses on the whole of it.
  await globalError();
  await wait();
  await words();
  await lateAnswer();
  await heldBack();
  await unchanged();
  await tellJason();
  await details();
  await everyBoundary();
  unmount();
  check("React has nothing to say about any of it", complaints.length === 0, complaints);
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
