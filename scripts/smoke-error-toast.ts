/**
 * Guards the error pop-up: which button it has, how long it stays, and what happens to it when
 * the person closes it, or code takes it down, while a press is still running.
 *
 * What a card says and what a press does are decided in `lib/error-card.ts` and tested beside
 * it. This covers the two parts around it: `toast.error` sending the card to sonner, and
 * `ErrorCardBody` drawing it, which also tells the server that it was read.
 *
 * As in smoke-toast-actions.ts, sonner is replaced with a recorder (the import is static so the
 * patch reaches the copy `lib/toast.tsx` calls). The drawing half renders into linkedom, with no
 * stylesheet, so how it looks is still checked by eye.
 *
 * Run: npx tsx scripts/smoke-error-toast.ts
 */
import { createRequire, registerHooks } from "node:module";
import { mock } from "node:test";
import { parseHTML } from "linkedom";

const page = parseHTML("<!doctype html><html><body><main></main></body></html>");
const saved = new Map<string, string>();
const g = globalThis as unknown as Record<string, unknown>;
g.localStorage = {
  getItem: (k: string) => saved.get(k) ?? null,
  setItem: (k: string, v: string) => void saved.set(k, v),
  removeItem: (k: string) => void saved.delete(k),
};
g.window = page.window;
g.self = page.window; // next/link looks for `requestIdleCallback` there
g.document = page.document;
// Orbit's own Button looks for these.
for (const key of ["HTMLElement", "Element", "Node"]) g[key] = (page.window as unknown as Record<string, unknown>)[key];
g.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
Object.defineProperty(page.window, "location", { value: { pathname: "/contacts" }, configurable: true });
/** What the server is told: where to, and what. */
const told: { url: string; body: Promise<Record<string, unknown>> }[] = [];
let beacons = true;
const browser = {
  onLine: true,
  sendBeacon: (url: string, blob: Blob) => {
    if (beacons) told.push({ url, body: blob.text().then((text) => JSON.parse(text)) });
    return beacons;
  },
};
Object.defineProperty(globalThis, "navigator", { value: browser, configurable: true });

import { StrictMode, createElement, isValidElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { toast as sonnerToast } from "sonner";
import { ErrorCardBody, InlineError } from "../src/components/ui/error-card";
import { setAdminViewer } from "../src/lib/admin-viewer";
import { createErrorCard, type ErrorCard } from "../src/lib/error-card";
import { MISSING_AI_API_KEY_MESSAGE, OFFLINE_MESSAGE, UserFacingError, friendlyError } from "../src/lib/errors";
import { setFeedbackWidgetMounted, takeFeedbackOpenRequest } from "../src/lib/feedback-events";
import { hasLiveAction, runKeptAction } from "../src/lib/kept-notifications";
import { plainErrorRead } from "../src/lib/plain-error";
import { toast } from "../src/lib/toast";

/** The code behind a press on Tell Jason, which is downloaded then: does it come, and how often was it asked for? */
let download: "comes" | "fails" | "hangs" = "fails";
let asked = 0;
/** And the code behind Details, which is an admin's alone. */
let detailsDownload: "comes" | "fails" = "fails";
let detailsAsked = 0;
registerHooks({
  resolve(id, context, next) {
    if (id === "@/components/admin/error-details") {
      detailsAsked++;
      if (detailsDownload === "fails") throw new Error("Loading chunk 8 failed.");
    }
    if (id !== "@/lib/tell-jason") return next(id, context);
    asked++;
    if (download === "fails") throw new Error("Loading chunk 7 failed.");
    if (download === "comes") return next(id, context);
    return { url: "data:text/javascript,await new Promise(() => {})", format: "module", shortCircuit: true };
  },
});

let failures = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) { console.log(`  ok   ${name}`); return; }
  failures++; console.log(`  FAIL ${name}`, extra ?? "");
}
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const ticks = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
/** Longer than `lib/toast.tsx` gives sonner to let go of a card someone closed. */
const AFTER_EXIT = 350;

type Leave = (toast: { id: string | number }) => void;
type Sent = {
  id: string | number;
  message: unknown;
  data: Record<string, unknown> & { duration?: number; className?: string; onDismiss?: Leave; onAutoClose?: Leave };
};
/** Every call, with what sonner would then hold: it lays each one over the last with that id. */
const calls: Sent[] = [];
const dismissed: (string | number | undefined)[] = [];
let onScreen: { id: string | number }[] = [];
let nextId = 0;
const leaving = new Map<string | number | undefined, ReturnType<typeof setTimeout>>();
const patchable = sonnerToast as unknown as Record<string, unknown>;
patchable.error = patchable.success = (message: unknown, given: Sent["data"] = {}) => {
  const id = (given.id as string | number | undefined) ?? `id-${++nextId}`;
  clearTimeout(leaving.get(id)); // sent again before it had gone: sonner keeps it
  const held = onScreen.some((t) => t.id === id) ? calls.findLast((c) => c.id === id)?.data : undefined;
  calls.push({ id, message, data: { ...held, ...given } });
  if (!onScreen.some((t) => t.id === id)) onScreen.push({ id });
  return id;
};
patchable.getToasts = () => onScreen;
patchable.dismiss = (id?: string | number) => {
  dismissed.push(id);
  const up = onScreen.some((t) => t.id === id);
  onScreen = onScreen.filter((t) => t.id !== id);
  // Sonner calls `onDismiss` for a dismissal from code too, a frame later.
  if (up) leaving.set(id, setTimeout(() => calls.findLast((c) => c.id === id)?.data.onDismiss?.({ id: id! }), 0));
  return id;
};

const last = () => calls[calls.length - 1];
const props = (sent = last()) =>
  (sent.message as ReactElement<{ card: ErrorCard; onLayoutChange: () => void; onClose: () => void }>).props;
const card = (sent = last()) => props(sent).card;
const phase = (sent = last()) => card(sent).view().phase;
const reset = () => { calls.length = 0; dismissed.length = 0; onScreen = []; };

/** The close button or a swipe, and the timer, as sonner reports them. */
function leave(how: "onDismiss" | "onAutoClose", sent = last()) {
  onScreen = onScreen.filter((t) => t.id !== sent.id);
  sent.data[how]?.({ id: sent.id });
}
const closeByHand = (sent = last()) => leave("onDismiss", sent);
const timeOut = (sent = last()) => leave("onAutoClose", sent);

/** Something that is still running until it is told how it went. */
function pending() {
  let works!: () => void;
  let fails!: (err: unknown) => void;
  const promise = new Promise<void>((res, rej) => { works = res; fails = rej; });
  return { retry: () => promise, works, fails };
}

/** The report's answer, held until this is called. It can be before the report has gone out. */
function holdReport() {
  let answer!: (status: number) => void;
  const reply = new Promise<Response>((res) => { answer = (status) => res(new Response("{}", { status })); });
  g.fetch = () => reply;
  return answer;
}

type Filed = { id: string; tone: string; title: string; description?: string; actionLabel?: string; href?: string };
const bell = () => JSON.parse(saved.get("orbit:kept-notifications:v1") ?? "[]") as Filed[];
const filed = (title: string) => bell().find((n) => n.title === title);

const digested = Object.assign(
  new Error("An error occurred in the Server Components render. The specific message is omitted in production builds"),
  { digest: "517068523" }
);

async function sending() {
  console.log("what goes to sonner");
  reset();
  toast.error("Couldn’t save that — try again?");
  check("no sonner action; the card has the button", last().data.action === undefined && card().view().button?.kind === "tell");
  check("two lines", card().view().title === "Couldn’t save that" && card().view().detail === "It may work if you try again", card().view());
  check("ten seconds", last().data.duration === 10_000);
  toast.error("Couldn’t open that", { duration: 2_000 });
  check("…unless the caller says how long", last().data.duration === 2_000);

  toast.failure({ error: "Couldn’t load the meeting", ref: "a1b2c3d4" });
  check("the code rides along", card().problem.ref === "a1b2c3d4");
  toast.failure({ error: "Couldn’t read Ada.pdf", ref: "a1b2c3d4", record: "Couldn’t read that file" });
  check("…with the words to tell the server", card().problem.record === "Couldn’t read that file" && card().problem.words === "Couldn’t read Ada.pdf");
  toast.error(friendlyError(digested, "Couldn’t open that"));
  check("…and from a thrown error too", card().problem.ref === "517068523");
  friendlyError(digested, "Couldn’t close that");
  toast.failure({ error: "Couldn’t close that" });
  check("a returned failure with no code doesn’t pick up a thrown one’s", card().problem.ref === null, card().problem);

  const icon = createElement("i");
  toast.error("Couldn’t save that", {
    description: "Your changes are still here",
    icon,
    keep: false,
    report: false,
    ref: "a1b2c3d4",
    record: "Couldn’t save a contact",
    retry: async () => {},
  });
  check("the words to tell the server go with the card", card().problem.record === "Couldn’t save a contact");
  check("a description is the second line", card().view().detail === "Your changes are still here" && last().data.description === undefined);
  check("an icon still goes to sonner", last().data.icon === icon);
  check("what is ours never reaches sonner", ["keep", "report", "ref", "record", "retry"].every((key) => !(key in last().data)), last().data);

  console.log("what a card can’t draw goes to sonner as it is");
  reset();
  const element = createElement("b", null, "Couldn’t save that");
  toast.error(element);
  check("a message that isn’t a string", last().message === element && last().data.duration === 10_000);
  toast.error("Couldn’t save that", { description: element });
  check("a description that isn’t a string", last().message === "Couldn’t save that" && last().data.description === element);
  toast.error("Couldn’t save that", { action: element });
  check("an action that isn’t { label, onClick }", last().message === "Couldn’t save that" && last().data.action === element);
}

async function sameWords() {
  console.log("the same words again");
  reset();
  const shown = toast.error("Couldn’t save that");
  check("update the card that is up", toast.error("Couldn’t save that") === shown && onScreen.length === 1);

  const retry = async () => {};
  reset();
  toast.error("Couldn’t save that", { retry });
  toast.error("Couldn’t save that", { retry });
  check("two errors, each with its own Try again, are two cards", calls[0].id !== calls[1].id);

  reset();
  toast.error(OFFLINE_MESSAGE);
  toast.error(OFFLINE_MESSAGE, { retry });
  check("one offline card", calls.slice(-2).every((c) => c.id === "orbit-offline") && onScreen.length === 1, calls.map((c) => c.id));
  toast.error(OFFLINE_MESSAGE, { id: "import-link" });
  check("…which clears the pop-up it was meant to replace", last().id === "orbit-offline" && dismissed.includes("import-link"));

  console.log("back online");
  reset();
  toast.error(OFFLINE_MESSAGE);
  const offlineId = last().id;
  const missed = bell().length;
  g.fetch = async () => new Response(null);
  page.window.dispatchEvent(new page.window.Event("offline"));
  await wait();
  check("the offline card stays while the connection is gone", dismissed.length === 0, dismissed);
  page.window.dispatchEvent(new page.window.Event("online"));
  await wait();
  check("…and goes when it is back", dismissed.join() === String(offlineId), dismissed);
  await wait();
  check("…without being filed as missed", bell().length === missed, bell());
  toast.error(OFFLINE_MESSAGE);
  check("the next one has an id of its own, or sonner would drop it with the last", last().id !== offlineId && onScreen.length === 1, last().id);
  toast.error(OFFLINE_MESSAGE);
  check("…and is still the only one", onScreen.length === 1, onScreen);

  reset();
  const job = pending();
  toast.error("Couldn’t save that", { retry: job.retry });
  const savedId = last().id;
  void card().press();
  job.fails(new TypeError("Failed to fetch"));
  await wait();
  check("a Try again that loses the connection becomes that one card", /^orbit-offline/.test(String(last().id)) && dismissed.includes(savedId), calls.map((c) => c.id));

  console.log("a repeat while the first is being reported");
  reset();
  let answer = holdReport();
  const busy = toast.error("Couldn’t save that");
  void card().press();
  let before = calls.length;
  check("leaves it alone", toast.error("Couldn’t save that") === busy && calls.length === before && phase() === "sending", phase());
  answer(200);
  await wait();
  check("…so they see its answer", last().id === busy && phase() === "sent", phase());
  before = calls.length;
  check("a repeat doesn’t turn “Jason knows” back into the error", toast.error("Couldn’t save that") === busy && calls.length === before && phase() === "sent", phase());
  toast.error("Couldn’t save that", { id: busy, retry });
  check("…unless it has a Try again of its own", calls.length === before + 1 && phase() === "shown", phase());

  reset();
  answer = holdReport();
  toast.error("Couldn’t save that");
  void card().press();
  answer(200);
  await wait();
  timeOut();
  before = calls.length;
  toast.error("Couldn’t save that");
  check("once “Jason knows” has gone, the next one is a new card", calls.length === before + 1 && phase() === "shown", phase());

  reset();
  answer = holdReport();
  toast.error("Couldn’t save that", { id: "save" });
  void card().press();
  toast.error("Couldn’t save your bio", { id: "save" });
  before = calls.length;
  check("other words under its id replace it", last().id === "save" && phase() === "shown");
  answer(200);
  await wait();
  check("…and its answer doesn’t draw over them", calls.length === before && phase() === "shown", phase());

  reset();
  const first = pending();
  toast.error("Couldn’t save that", { id: "save", retry: first.retry });
  void card().press();
  before = calls.length;
  toast.error("Couldn’t save that", { id: "save" });
  check("trying again is left alone too", calls.length === before && phase() === "trying", phase());
  toast.error("Couldn’t save that", { id: "save", retry });
  check("…unless the repeat has a Try again of its own", calls.length === before + 1 && phase() === "shown", phase());

  reset();
  holdReport();
  toast.error("Couldn’t save that", { id: "save" });
  void card().press();
  closeByHand();
  before = calls.length;
  toast.error("Couldn’t save that", { id: "save" });
  check("one they closed doesn’t keep the repeat from showing", calls.length === before + 1 && phase() === "shown");

  console.log("a repeat without the code");
  const ref = () => card().problem.ref ?? null;
  reset();
  toast.failure({ error: "Couldn’t save that", ref: "K7QM2F4X" });
  toast.error("Couldn’t save that");
  check("keeps the one the card had", ref() === "K7QM2F4X" && onScreen.length === 1, ref());
  toast.failure({ error: "Couldn’t read Ada.pdf", ref: "K7QM2F4X", record: "Couldn’t read that file" });
  toast.error("Couldn’t read Ada.pdf");
  check("…and the words to tell the server", ref() === "K7QM2F4X" && card().problem.record === "Couldn’t read that file", card().problem);
  reset();
  toast.failure({ error: "Couldn’t save that", ref: "K7QM2F4X" });
  toast.error("Couldn’t save that", { ref: "B3D8H2N6" });
  check("…unless it brings its own", ref() === "B3D8H2N6", ref());
  toast.failure({ error: "Couldn’t save that", ref: null });
  check("…or says there is none", ref() === null, ref());
  toast.failure({ error: "Couldn’t save that", ref: "K7QM2F4X" });
  timeOut();
  toast.error("Couldn’t save that");
  check("…or the card has gone", ref() === null, ref());
}

async function tryAgain() {
  console.log("Try again");
  reset();
  let job = pending();
  toast.error("Couldn’t save that", { retry: job.retry });
  const { id } = last();
  void card().press();
  check("while it runs the card stays, however long", last().id === id && last().data.duration === Infinity && phase() === "trying");
  job.fails(new Error("no"));
  await wait();
  check("if it fails, the same card says still", last().id === id && phase() === "still" && last().data.duration === 10_000, last());

  reset();
  job = pending();
  const sent = toast.error("Couldn’t save that", { retry: job.retry });
  void card().press();
  job.works();
  await wait();
  check("if it works, the card goes", dismissed.length === 1 && dismissed[0] === sent, dismissed);

  console.log("closed by hand while it runs");
  reset();
  job = pending();
  toast.error("Couldn’t save that", { retry: job.retry });
  void card().press();
  closeByHand();
  let before = calls.length;
  job.fails(new Error("no"));
  await wait(AFTER_EXIT);
  check("they are still told if it fails", calls.length === before + 1 && phase() === "still", calls.length - before);

  reset();
  job = pending();
  toast.error("Couldn’t save that", { retry: job.retry });
  void card().press();
  closeByHand();
  before = calls.length;
  job.works();
  await wait(AFTER_EXIT);
  check("…and left alone if it works", calls.length === before);

  console.log("dismissed by code while it runs");
  reset();
  job = pending();
  const old = toast.error("Couldn’t save that", { retry: job.retry });
  void card().press();
  toast.dismiss(old);
  before = calls.length;
  job.fails(new Error("no"));
  await wait(AFTER_EXIT);
  check("it stays gone", calls.length === before && dismissed.includes(old));

  reset();
  job = pending();
  const closed = toast.error("Couldn’t save that", { retry: job.retry });
  void card().press();
  closeByHand();
  before = calls.length;
  job.fails(new Error("no"));
  await wait();
  toast.dismiss(closed);
  await wait(AFTER_EXIT);
  check("…also just before it would have come back", calls.length === before);
}

async function replaced() {
  console.log("a success under a busy card’s id");
  setFeedbackWidgetMounted(true);
  reset();
  const answer = holdReport();
  toast.error("Couldn’t undo that", { id: "send" });
  void card().press();
  toast.success("Sent to Ada", { id: "send" });
  const { data } = last();
  check("goes in its own time", data.duration === undefined, data.duration);
  answer(200);
  await wait(AFTER_EXIT);
  check("the card’s answer doesn’t draw over it", last().message === "Sent to Ada");

  toast.error("Couldn’t undo that", { id: "send" });
  toast.success("Sent to Grace", { id: "send" });
  check("it doesn’t fly to the bell", last().data.className === undefined, last().data.className);
  timeOut();
  check("…or leave the old error there", filed("Couldn’t undo that") === undefined, bell());
  setFeedbackWidgetMounted(false);
}

/** First, because what has been downloaded once is never asked for again. */
async function notDownloaded() {
  console.log("Tell Jason when its code can’t be downloaded");
  let reports = 0;
  g.fetch = async () => { reports++; return new Response("{}", { status: 200 }); };
  toast.error("Couldn’t save that");
  await wait(50);
  check("showing a card doesn’t ask for it", asked === 0, asked);
  const { id } = last();
  void card().press();
  check("the press says “Sending…” at once", last().id === id && phase() === "sending", phase());
  await wait(50);
  const { title, detail, button } = card().view();
  check("…then that it didn’t send, as without a connection",
    title === "That didn’t send" && detail === "Try again in a moment" && button?.kind === "tell" && last().data.duration === 10_000, card().view());
  check("…and nothing went out", reports === 0 && asked === 1, { reports, asked });

  download = "hangs";
  mock.timers.enable({ apis: ["setTimeout"] });
  void card().press();
  mock.timers.tick(14_999);
  await ticks();
  check("one that hangs is still sending after fourteen seconds", phase() === "sending", phase());
  mock.timers.tick(1);
  await ticks();
  mock.timers.reset();
  check("…and not for good", phase() === "unsent" && asked === 2, { phase: phase(), asked });

  download = "comes";
  void card().press();
  await wait(200);
  check("the next press asks again, and sends", phase() === "sent" && reports === 1 && asked === 3, { phase: phase(), reports, asked });
}

async function tellJason() {
  console.log("Tell Jason");
  reset();
  let answer = holdReport();
  toast.error("Couldn’t save that");
  const { id } = last();
  void card().press();
  check("while it sends the card stays", last().id === id && last().data.duration === Infinity && phase() === "sending");
  answer(200);
  await wait();
  check("once sent it says so for four seconds", last().id === id && phase() === "sent" && last().data.duration === 4_000, last().data);

  reset();
  answer = holdReport();
  toast.error("Couldn’t save that");
  void card().press();
  closeByHand();
  let before = calls.length;
  answer(200);
  await wait(AFTER_EXIT);
  check("closed by hand while sending, then sent: not shown again", calls.length === before);

  reset();
  answer = holdReport();
  toast.error("Couldn’t save that");
  void card().press();
  closeByHand();
  before = calls.length;
  answer(500);
  await wait(AFTER_EXIT);
  check("…but told if it didn’t send", calls.length === before + 1 && phase() === "unsent" && last().data.duration === 10_000);
}

async function height() {
  console.log("sonner measures a card once");
  reset();
  toast.error("Couldn’t save that");
  const { onLayoutChange } = props();
  onLayoutChange();
  check("a change of height sends it again, under its own id", calls.length === 2 && calls[1].id === calls[0].id && calls[1].message !== calls[0].message);
  check("…and for the same ten seconds", calls[1].data.duration === 10_000, calls[1].data.duration);
  timeOut();
  onLayoutChange();
  check("…but never brings back one that has gone", calls.length === 2);
  const id = toast.error("Couldn’t open that");
  toast.dismiss(id);
  props().onLayoutChange();
  check("…or one that is on its way out", calls.length === 3, calls.length);
}

async function theBell() {
  console.log("the bell keeps what left by itself");
  setFeedbackWidgetMounted(true);
  reset();
  toast.error("Couldn’t log that — try again?");
  check("a card that will be kept leaves toward the bell", last().data.className === "orbit-toast-kept");
  timeOut();
  check("timed out: filed as plain strings", filed("Couldn’t log that")?.description === "It may work if you try again", bell());
  check("…with Tell Jason", filed("Couldn’t log that")?.actionLabel === "Tell Jason");
  toast.error("Couldn’t open that");
  closeByHand();
  check("closed by hand: not filed", filed("Couldn’t open that") === undefined, bell());
  toast.error("Couldn’t print that", { description: createElement("b", null, "No") });
  closeByHand();
  check("…nor one sonner draws itself", filed("Couldn’t print that") === undefined, bell());
  toast.success("Moved to the list", { action: { label: "View", onClick: () => {} } });
  closeByHand();
  check("a pop-up with an action is still filed when closed by hand", filed("Moved to the list")?.actionLabel === "View", bell());
  toast.error("Couldn’t rename that", { action: { label: "Rename", onClick: () => {} } });
  timeOut();
  check("a caller’s own button keeps its label", filed("Couldn’t rename that")?.actionLabel === "Rename");
  const heard: string[] = [];
  toast.error("Couldn’t sync that", { retry: async () => {} });
  timeOut();
  check("Try again is filed as Tell Jason", filed("Couldn’t sync that")?.actionLabel === "Tell Jason", filed("Couldn’t sync that"));
  toast.error(MISSING_AI_API_KEY_MESSAGE);
  const aiTitle = card().view().title;
  timeOut();
  check("Orbit’s own fix is filed as a link", filed(aiTitle)?.actionLabel === "Open AI settings" && filed(aiTitle)?.href === "/settings#settings-ai", filed(aiTitle));
  toast.error("Couldn’t merge those", { report: false });
  timeOut();
  check("report: false is filed without a button", filed("Couldn’t merge those") !== undefined && filed("Couldn’t merge those")?.actionLabel === undefined, filed("Couldn’t merge those"));
  toast.error("Couldn’t split those", { report: false, action: { label: "Open them", onClick: () => {} } });
  timeOut();
  check("…unless it has a fix", filed("Couldn’t split those")?.actionLabel === "Open them", filed("Couldn’t split those"));
  toast.error("Couldn’t load that", { onDismiss: () => heard.push("closed"), onAutoClose: () => heard.push("timed out") });
  timeOut();
  closeByHand();
  check("a caller’s own handlers still run", heard.join() === "timed out,closed", heard);

  toast.error(OFFLINE_MESSAGE);
  timeOut();
  const firstOffline = saved.get("orbit:kept-notifications:v1");
  await wait();
  toast.error(OFFLINE_MESSAGE);
  timeOut();
  check("offline twice is one row, with the later time", bell().filter((n) => n.title === "Couldn’t reach Orbit").length === 1 && saved.get("orbit:kept-notifications:v1") !== firstOffline);

  let answer = holdReport();
  toast.failure({ error: "Couldn’t load the map — try again?" });
  void card().press();
  answer(500);
  await wait();
  check("a report that didn’t send", phase() === "unsent");
  timeOut();
  check("…files what went wrong, not that", filed("Couldn’t load the map")?.description === "It may work if you try again" && filed("That didn’t send") === undefined, bell());

  console.log("…and not what has been dealt with");
  const before = bell().length;
  toast.error("Couldn’t send a test", { keep: false });
  check("keep: false", last().data.className === undefined);
  timeOut();
  answer = holdReport();
  toast.error("Couldn’t load the file");
  void card().press();
  check("a card that is busy doesn’t leave toward the bell", last().data.className === undefined, last().data.className);
  answer(200);
  await wait();
  timeOut();
  check("timed out after “Jason knows”: not filed", filed("Couldn’t load the file") === undefined, bell());
  toast.error("Couldn’t pin that", { retry: async () => {} });
  await card().press();
  await wait();
  toast.error("Couldn’t reconnect", { action: { label: "Reconnect", onClick: () => {} } });
  props().onClose();
  await wait();
  check("a preview, a reported one, a retry that worked, a fix that was pressed", bell().length === before, bell());
  setFeedbackWidgetMounted(false);
}

async function tellingFromTheBell() {
  console.log("Tell Jason from the bell");
  setFeedbackWidgetMounted(true);
  reset();
  const sentBodies: { words: string; ref?: string }[] = [];
  let status = 200;
  g.fetch = async (_url: string, init: { body: string }) => {
    sentBodies.push(JSON.parse(init.body));
    return new Response("{}", { status });
  };
  const fileAndPress = async (title: string, ref: string, data?: { description: string; record: string }) => {
    toast.failure({ error: title, ref }, data);
    timeOut();
    const row = bell().find((n) => n.actionLabel === "Tell Jason" && title.startsWith(n.title))!;
    check("the row has a live button", hasLiveAction(row.id), row);
    reset();
    runKeptAction(row.id);
    await wait();
  };

  await fileAndPress("Couldn’t tag that — try again?", "K7QM2F4X");
  check("one press sends the words and the code", sentBodies.length === 1 && sentBodies[0].words === "Couldn’t tag that — try again?" && sentBodies[0].ref === "K7QM2F4X", sentBodies);
  check("…and says Jason knows", calls.length === 1 && last().message === "Jason knows", calls);
  check("the code is never stored", !saved.get("orbit:kept-notifications:v1")!.includes("K7QM2F4X"));

  status = 500;
  sentBodies.length = 0;
  await fileAndPress("Couldn’t star Ada", "B3D8H2N6", { description: "Your list is unchanged", record: "Couldn’t star a contact" });
  check("when it doesn’t send, a card says so", calls.length === 1 && card().view().title === "That didn’t send" && card().view().button?.kind === "tell", calls);
  check("…one that isn’t headed back to the bell", last().data.className === undefined, last().data.className);
  check("…and tells the server the same words as before", card().problem.record === "Couldn’t star a contact", card().problem);
  status = 200;
  await card().press();
  await wait();
  check("…and can send the same words and code again", sentBodies.length === 2 && sentBodies[1].words === "Couldn’t star Ada — Your list is unchanged" && sentBodies[1].ref === "B3D8H2N6" && phase() === "sent", sentBodies);

  status = 500;
  reset();
  toast.error(friendlyError(new TypeError("x is undefined"), "Couldn’t pin that"));
  timeOut();
  const row = filed("Couldn’t pin that")!;
  friendlyError(new RangeError("too deep"), "Couldn’t pin that");
  reset();
  runKeptAction(row.id);
  await wait();
  check("the card still has what was thrown, and not what was held since", card().problem.thrown === "TypeError: x is undefined", card().problem);
  check("…which wasn’t sent or stored", !JSON.stringify([sentBodies, [...saved.values()]]).includes("x is undefined"), sentBodies);
  timeOut();
  check("…and is not filed", filed("That didn’t send") === undefined && bell().filter((n) => n.title === "Couldn’t star Ada").length === 1, bell());

  const turn = async (to: "offline" | "online") => { page.window.dispatchEvent(new page.window.Event(to)); await wait(); };
  let drop!: (err: unknown) => void;
  for (const [when, title] of [["pressed with no connection", "Couldn’t sort that"], ["when it goes while sending", "Couldn’t move that"]] as const) {
    toast.failure({ error: title, ref: "C4K9P3R7" });
    timeOut();
    reset();
    g.fetch = () => new Promise((_, rej) => { drop = rej; });
    if (when === "pressed with no connection") await turn("offline");
    runKeptAction(filed(title)!.id);
    await wait();
    await turn("offline");
    drop?.(new TypeError("Failed to fetch"));
    await wait();
    check(`${when}: it says it didn’t send, with a button to send it again`, calls.length === 1 && card().view().title === "That didn’t send" && card().view().button?.kind === "tell", calls.map((c) => card(c).view()));
    g.fetch = async () => new Response("{}");
    await turn("online");
  }
  setFeedbackWidgetMounted(false);
}

const mounted: { unmount(): void }[] = [];
async function draw(element: ReactElement) {
  for (const root of mounted.splice(0)) root.unmount();
  await wait();
  const host = page.document.createElement("div");
  page.document.querySelector("main")!.replaceChildren(host);
  const root = createRoot(host as unknown as Element, { onUncaughtError: (err) => check("it draws", false, err) });
  mounted.push(root);
  root.render(element);
  await wait(20);
  return {
    text: () => host.textContent,
    button: () => host.querySelector("button"),
    link: () => host.querySelector("a"),
    host,
    async press(cancel = false, target = host.querySelector("button") ?? host.querySelector("a")) {
      const event = new page.window.Event("click", { bubbles: true, cancelable: true });
      Object.assign(event, { button: 0 });
      if (cancel) event.preventDefault();
      target!.dispatchEvent(event);
      await wait(20);
    },
  };
}

async function drawing() {
  console.log("one button, all the way through");
  const job = pending();
  const failing = createErrorCard({ words: "Couldn’t save that — try again?", retry: job.retry });
  let view = await draw(createElement(ErrorCardBody, { card: failing, signedIn: true }));
  const button = view.button();
  check("the title and Try again", view.text() === "Couldn’t save thatTry again", view.text());
  await view.press();
  check("it says it is trying, and can’t be pressed", view.button()?.textContent === "Trying…" && view.button()?.getAttribute("aria-disabled") === "true" && view.button()?.querySelector("svg") !== null);
  check("…without being read out again", view.button()?.closest("[aria-live]")?.getAttribute("aria-live") === "off");
  job.fails(new Error("no"));
  await wait(20);
  check("then offers Tell Jason", view.text() === "Still couldn’t save thatJason can look into itTell Jason", view.text());
  check("…with an outline you can see", / border-foreground\/20 /.test(button?.className ?? "") && !/ border-transparent /.test(button?.className ?? ""), button?.className);
  check("on the same button, so focus stays on it", view.button() === button && button !== null && button.getAttribute("aria-disabled") === null);

  console.log("Tell Jason shows only where it can work");
  let resized = 0;
  const onLayoutChange = () => { resized++; };
  view = await draw(createElement(ErrorCardBody, { card: createErrorCard({ words: "Couldn’t open that" }), onLayoutChange }));
  check("not on a page with no feedback panel", view.button() === null && view.text() === "Couldn’t open that");
  check("nothing to measure again yet", resized === 0, resized);
  setFeedbackWidgetMounted(true);
  await wait(20);
  check("it turns up once the panel is on the page", view.button()?.textContent === "Tell Jason");
  check("…and sonner is told the card grew", resized === 1, resized);
  setFeedbackWidgetMounted(false);
  const stuck = createErrorCard({ words: "Couldn’t open that", retry: () => Promise.reject(new Error("no")) });
  await stuck.press();
  view = await draw(createElement(ErrorCardBody, { card: stuck }));
  check("Jason isn’t promised where he can’t be told", view.text() === "Still couldn’t open that", view.text());

  console.log("a report that didn’t send");
  let closed = 0;
  const onClose = () => { closed++; };
  g.fetch = async () => new Response("{}", { status: 500 });
  const unsent = createErrorCard({ words: "Couldn’t open that" });
  await unsent.press();
  view = await draw(createElement(ErrorCardBody, { card: unsent, signedIn: true, onClose }));
  check("offers to send it again outside the app", view.button()?.textContent === "Tell Jason", view.text());
  setFeedbackWidgetMounted(true);
  await wait(20);
  check("…and to write to him inside it", view.button()?.textContent === "Write to Jason", view.text());
  takeFeedbackOpenRequest();
  await view.press();
  const target = takeFeedbackOpenRequest()?.target;
  check("with the words filled in", target?.view === "compose" && target.prefill?.subject === "Couldn’t open that", target);
  check("and the card goes", closed === 1);
  setFeedbackWidgetMounted(false);

  console.log("a fix");
  closed = 0;
  let pressed = 0;
  const fix = { label: "Rename", onPress: () => { pressed++; } };
  view = await draw(createElement(ErrorCardBody, { card: createErrorCard({ words: "That name is taken", fix }), onClose }));
  await view.press();
  check("the caller’s button runs, then the card goes", view.button()?.textContent === "Rename" && pressed === 1 && closed === 1, { pressed, closed });
  await view.press(true);
  check("…unless the caller stopped it", pressed === 2 && closed === 1, { pressed, closed });
  view = await draw(createElement(ErrorCardBody, { card: createErrorCard({ words: MISSING_AI_API_KEY_MESSAGE }), onClose }));
  check("Orbit’s own is a link", view.link()?.getAttribute("href") === "/settings#settings-ai" && view.link()?.textContent === "Open AI settings", view.text());
  await view.press();
  check("…which also closes the card", closed === 2, closed);

  console.log("beside a form");
  view = await draw(createElement(InlineError, { problem: { words: "Checkout didn’t open — you haven’t been charged" }, signedIn: true, className: "text-center" }));
  check("the same two lines and button, read out", view.text() === "Checkout didn’t openYou haven’t been chargedTell Jason" && view.host.querySelector(".text-center [role=alert]") !== null, view.text());
  view = await draw(createElement(InlineError, { problem: { words: "Checkout didn’t open" }, signedIn: true, layout: "center" }));
  check("under a full-width button it is centered, with a Tell Jason as wide", view.host.querySelector("[data-slot=error-card].text-center") !== null && / w-full /.test(` ${view.button()?.className} `), view.button()?.className);
  view = await draw(createElement(InlineError, { problem: { words: "Checkout didn’t open" } }));
  check("no Tell Jason for someone signed out", view.button() === null);

  console.log("the server is told what was read");
  type Read = { url: string; id: string; kind: string; code: string; words: string; path: string };
  const reads = async () => Promise.all(told.splice(0).map(async ({ url, body }) => ({ url, ...(await body) }) as Read));
  /** `code: words` of each since the last time this was asked. */
  const said = async () => (await reads()).map((r) => `${r.code}: ${r.words}`).join();
  await reads();
  await draw(createElement(ErrorCardBody, { card: createErrorCard({ words: "Couldn’t save that — try again?", ref: "a1b2c3d4" }) }));
  const [first, ...more] = await reads();
  check("once, when a card with a code is drawn", more.length === 0 && first?.url === "/api/p/v", first);
  check("…with the code, the words and the path, and nothing else",
    first?.kind === "read" && first.code === "a1b2c3d4" && first.words === "Couldn’t save that — try again?" && first.path === "/contacts" &&
      /^[0-9a-f-]{36}$/.test(first.id) && Object.keys(first).length === 6, first);

  await draw(createElement(ErrorCardBody, { card: createErrorCard({ words: "That name is taken" }) }));
  let heard = await said();
  check("not of a card without one", heard === "", heard);
  await draw(createElement(InlineError, { problem: { words: "Couldn’t read those pages", detail: "Ada’s notes are still here", ref: "b1b2c3d4" } }));
  heard = await said();
  check("nor of the caller’s own second line", heard === "b1b2c3d4: Couldn’t read those pages", heard);

  /** A card that is drawn, told of, and then tried again. */
  async function failsAgain(problem: { words: string; record?: string }, err: unknown) {
    const again = createErrorCard({ ...problem, ref: "a1b2c3d4", retry: () => Promise.reject(err) });
    view = await draw(createElement(ErrorCardBody, { card: again }));
    const [title, before] = [view.text(), await said()];
    await again.press();
    await wait(20);
    return { title, before, after: await said(), phase: again.view().phase };
  }
  let twice = await failsAgain({ words: "Couldn’t save that" }, new Error("no"));
  check("a second failure without a code of its own is the same one", twice.phase === "still" && twice.after === "", twice);
  twice = await failsAgain({ words: "Couldn’t send to Ada Lovelace", record: "Couldn’t send to a contact" }, digested);
  check("words with a name in them are read with it, and told without",
    twice.title === "Couldn’t send to Ada LovelaceTry again" && twice.before === "a1b2c3d4: Couldn’t send to a contact", twice);
  check("…also when it fails again under another code", twice.after === "517068523: Couldn’t send to a contact", twice);
  twice = await failsAgain({ words: "Couldn’t read Ada.pdf", record: "Couldn’t read that file" }, new UserFacingError("That file is too big (ref c1b2c3d4)"));
  check("a second failure in other words is told in those", twice.after === "c1b2c3d4: That file is too big", twice);

  plainErrorRead({ error: "Couldn’t draft that", ref: "a1b2c3d4" });
  plainErrorRead({ error: "Couldn’t read Ada.pdf", ref: "b1b2c3d4", record: "Couldn’t read that file" });
  plainErrorRead({ error: friendlyError(digested, "Couldn’t send that") });
  heard = await said();
  check("words shown without a card are told of too, with the code returned or held for them",
    heard === "a1b2c3d4: Couldn’t draft that,b1b2c3d4: Couldn’t read that file,517068523: Couldn’t send that", heard);
  plainErrorRead({ error: "That name is taken" });
  friendlyError(digested, "Couldn’t open that");
  plainErrorRead({ error: "Couldn’t open that", ref: null });
  heard = await said();
  check("…unless they have none", heard === "", heard);

  beacons = false;
  const posted: { url: string; keepalive?: boolean }[] = [];
  g.fetch = async (url: string, init: RequestInit) => { posted.push({ url, keepalive: init.keepalive }); return new Response(null, { status: 204 }); };
  await draw(createElement(ErrorCardBody, { card: createErrorCard({ words: "Couldn’t save that", ref: "a1b2c3d4" }) }));
  check("where the browser won’t take a beacon it is posted", posted.length === 1 && posted[0].url === "/api/p/v" && posted[0].keepalive === true, posted);
  g.fetch = () => { throw new Error("blocked"); };
  view = await draw(createElement(ErrorCardBody, { card: createErrorCard({ words: "Couldn’t save that", ref: "a1b2c3d4" }) }));
  check("…and where nothing goes out the card is the same", view.text() === "Couldn’t save that", view.text());
  beacons = true;
  await reads();
}

/** The line that only an admin gets, and what opening it says. */
async function details() {
  console.log("Details");
  setFeedbackWidgetMounted(false);
  const lookups: string[] = [];
  let reply: () => Response | Promise<Response> = () => Response.json({ found: false });
  g.fetch = async (url: string) => { lookups.push(url); return reply(); };
  let view: Awaited<ReturnType<typeof draw>>;
  const line = () => view.host.querySelector("[data-slot=error-details]");
  const toggle = () => line()?.querySelector("button") ?? null;
  const says = () => (line()?.textContent ?? "").replace("DetailsOnly admins see this", "");
  const pressLine = () => view.press(false, toggle()!);
  /** The pop-up that is up, as sonner would draw it. */
  const drawn = () => draw(last().message as ReactElement);
  const thrown = (words: string) => friendlyError(new TypeError("x is undefined"), words);
  const FOUND = {
    cause: "TypeError: cannot read “id” of undefined", place: "action.contacts.save", page: "/contacts/[id]", words: "Couldn’t save that",
    fixable: false, times: 12, people: 3, yours: 0, firstAt: "2026-12-30T10:00:00.000Z", lastAt: "2026-12-31T10:00:00.000Z",
  };
  await wait(20);
  told.length = 0;

  reset();
  toast.failure({ error: "Couldn’t save that", ref: "a1b2c3d4" });
  view = await drawn();
  const plain = view.host.innerHTML;
  check("nobody but an admin has the line", view.text() === "Couldn’t save that" && line() === null, plain);
  check("…asks the server anything, or downloads its code", lookups.length === 0 && detailsAsked === 0, { lookups, detailsAsked });

  await draw(createElement("i"));
  setAdminViewer(true);
  await wait(20);
  check("its code is fetched as soon as an admin is known, so it is there for the first error", detailsAsked > 0, detailsAsked);
  // A copy of its own, because the line remembers that its code didn't come.
  const nodeRequire = createRequire(__filename);
  const file = nodeRequire.resolve("../src/components/ui/admin-details.tsx");
  const own = nodeRequire.cache[file];
  delete nodeRequire.cache[file];
  const { AdminDetails } = nodeRequire(file) as typeof import("../src/components/ui/admin-details");
  nodeRequire.cache[file] = own;
  view = await draw(createElement(AdminDetails, { code: "a1b2c3d4", words: "Couldn’t save that", thrown: null, className: "" }));
  check("if it doesn’t come there is nothing, and nothing breaks", view.text() === "", view.host.innerHTML);
  detailsDownload = "comes";

  reset();
  reply = () => Response.json({ found: true, details: FOUND });
  toast.failure({ error: "Couldn’t save that", ref: "a1b2c3d4" });
  view = await drawn();
  // As long as its code takes, the first time.
  for (let i = 0; i < 400 && !line(); i++) await wait(10);
  check("an admin has it, closed", says() === "" && line() !== null && toggle()?.getAttribute("aria-expanded") === "false" && lookups.length === 0, view.host.innerHTML);
  check("under the card, which is what it was to the letter", view.host.innerHTML.startsWith(plain) && view.host.lastElementChild === line(), view.host.innerHTML);
  check("no screen reader is told of it", line()?.getAttribute("aria-live") === "off");
  check("a pop-up with it closed leaves like any other", last().data.duration === 10_000, last().data.duration);

  await pressLine();
  check("opening it asks the server once, by the code", lookups.join() === "/api/admin/error-details?code=a1b2c3d4", lookups);
  check("then what happened, where, and to whom",
    says() === "TypeError: cannot read “id” of undefinedaction.contacts.save on /contacts/[id]3 other people, 12 times in 30 daysCopyOpen in Errors", says());
  check("…said to be open", toggle()?.getAttribute("aria-expanded") === "true" && [...line()!.querySelectorAll("[id]")].some((el) => el.id === toggle()?.getAttribute("aria-controls")));
  check("…with the way to the page about it", view.link()?.getAttribute("href") === "/admin/health/errors?code=a1b2c3d4", view.link()?.getAttribute("href"));
  check("…and no code on screen", !view.text()?.includes("a1b2c3d4"), view.text());
  // Not `Infinity`: sonner would then take the time it was open off the ten seconds after.
  const stays = () => last().data.duration === 2 ** 31 - 1;
  check("a pop-up with it open stays", stays(), last().data.duration);

  let copied = "";
  Object.assign(browser, { clipboard: { writeText: async (text: string) => { copied = text; } } });
  const button = (label: string) => [...line()!.querySelectorAll("button")].find((b) => b.textContent === label) ?? null;
  await view.press(false, button("Copy"));
  check("Copy takes all of it, with the code", button("Copied") !== null &&
    copied === "Couldn’t save that\nTypeError: cannot read “id” of undefined\naction.contacts.save on /contacts/[id]\n3 other people, 12 times in 30 days\nCode a1b2c3d4", copied);

  await pressLine();
  check("closing it gives the pop-up its ten seconds back", says() === "" && last().data.duration === 10_000, last().data.duration);
  await pressLine();
  check("…and what it said isn’t asked for again", lookups.length === 1 && says().startsWith("TypeError") && stays(), lookups);
  closeByHand();
  const before = calls.length;
  await wait(AFTER_EXIT);
  check("closed by hand it goes, open or not", calls.length === before && onScreen.length === 0, calls.length - before);
  await draw(createElement("i"));
  await wait(AFTER_EXIT);
  check("…and its last breath doesn’t bring it back", calls.length === before && onScreen.length === 0, calls.length - before);

  console.log("…when there is little to say");
  const LOST = "Couldn’t load the details";
  for (const [how, answer, start] of [
    ["no record", () => Response.json({ found: false }), "No record of this one"],
    ["a 404", () => new Response("Not found", { status: 404 }), LOST],
    ["a 500", () => Response.json({ error: LOST }, { status: 500 }), LOST],
    ["no connection", () => Promise.reject(new TypeError("Failed to fetch")), LOST],
    ["a page instead of an answer", () => new Response("<html></html>"), LOST],
  ] as const) {
    reset();
    lookups.length = 0;
    reply = answer;
    toast.error(thrown("Couldn’t open that"), { ref: "b1b2c3d4" });
    view = await drawn();
    await pressLine();
    check(`${how}: it says so, with what the browser knows`, says() === `${start}. The browser says: TypeError: x is undefinedCopy`, says());
    await pressLine();
    await pressLine();
    // The save comes after the answer to the browser, so a quick press can be ahead of it.
    check("…and asks again when it is opened again", lookups.length === 2, lookups);

    toast.failure({ error: "Couldn’t close that", ref: "c1b2c3d4" });
    view = await drawn();
    await pressLine();
    check("…or in one line, when that is nothing", says() === `${start}Copy`, says());
  }
  reset();
  lookups.length = 0;
  toast.error(thrown("Couldn’t open that"));
  view = await drawn();
  await pressLine();
  check("an error with no code has nothing to ask for", lookups.length === 0 && says() === "No record of this one. The browser says: TypeError: x is undefinedCopy", { lookups, says: says() });

  toast.error(friendlyError(digested, "Couldn’t open that"));
  reply = () => Response.json({ found: false });
  view = await drawn();
  await pressLine();
  check("what Next gives for any error on the server is no news", says() === "No record of this oneCopy", says());

  console.log("…when the same fails twice");
  reset();
  const reconnect = async () => {
    for (const to of ["offline", "online"]) page.window.dispatchEvent(new page.window.Event(to));
    await wait(20);
  };
  const secondOf = (words: string) => friendlyError(new RangeError("too deep"), words);
  toast.error(thrown("Couldn’t open that"));
  toast.error(secondOf("Couldn’t open that"));
  check("it is one card, about the second", onScreen.length === 1 && card().problem.thrown === "RangeError: too deep", card().problem);
  toast.error("Couldn’t open that");
  check("a parent that repeats its child’s words keeps what was thrown", onScreen.length === 1 && card().problem.thrown === "RangeError: too deep", card().problem);
  thrown("Couldn’t open that");
  toast.failure({ error: "Couldn’t open that" });
  check("a returned failure has nothing of a thrown one with the same words", card().problem.thrown === null, card().problem);

  reset();
  toast.error("Couldn’t save that", { description: "The list was changed meanwhile" });
  view = await drawn();
  await pressLine();
  await view.press(false, button("Copy"));
  check("Copy has the caller’s own second line too", copied === "Couldn’t save that — The list was changed meanwhile\nNo record of this one", copied);

  console.log("…and it is open");
  reset();
  reply = () => Response.json({ found: true, details: FOUND });
  toast.failure({ error: "Couldn’t save that", ref: "a1b2c3d4" });
  view = await draw(createElement(StrictMode, null, last().message as ReactElement));
  await pressLine();
  check("also when React runs every effect twice", stays(), last().data.duration);
  setAdminViewer(false);
  await wait(20);
  check("when the line goes, the pop-up has its ten seconds again", line() === null && last().data.duration === 10_000, last().data.duration);
  setAdminViewer(true);
  await wait(20);
  check("…and comes back closed", toggle()?.getAttribute("aria-expanded") === "false" && last().data.duration === 10_000, last().data.duration);
  timeOut();

  reset();
  toast.error(OFFLINE_MESSAGE);
  view = await drawn();
  await pressLine();
  setAdminViewer(false);
  await wait(20);
  await reconnect();
  check("…so being back online takes that card away", dismissed.length === 1, dismissed);
  setAdminViewer(true);

  reset();
  const busy = pending();
  toast.error("Couldn’t save that", { ref: "a1b2c3d4", retry: busy.retry });
  view = await drawn();
  await pressLine();
  void card().press();
  busy.fails(Object.assign(new UserFacingError("That file is too big"), { ref: "d1b2c3d4" }));
  await wait();
  lookups.length = 0;
  view = await drawn();
  await pressLine();
  check("a second failure is looked up by its own code", lookups.join() === "/api/admin/error-details?code=d1b2c3d4", lookups);

  reset();
  toast.error(OFFLINE_MESSAGE);
  view = await drawn();
  await pressLine();
  await reconnect();
  check("being back online doesn’t take the card away", dismissed.length === 0, dismissed);
  await pressLine();
  timeOut();

  reset();
  const works = pending();
  toast.error("Couldn’t save that", { retry: works.retry });
  view = await drawn();
  await pressLine();
  void card().press();
  works.works();
  await wait();
  check("a Try again that works does", dismissed.length === 1, dismissed);

  console.log("…beside a form");
  view = await draw(createElement(InlineError, { problem: { words: "Checkout didn’t open", ref: "a1b2c3d4" }, className: "text-center" }));
  check("it is under the card, outside what is read out", view.host.querySelector("[role=alert]")?.textContent === "Checkout didn’t open" && line() !== null && line()?.closest("[role=alert]") === null, view.host.innerHTML);
  setAdminViewer(false);
  await wait(20);
  check("and goes when the admin looks at the app as a user", line() === null, view.host.innerHTML);
  view = await draw(createElement(InlineError, { problem: { words: "Checkout didn’t open", ref: "a1b2c3d4" }, admin: true }));
  check("where only the server knows who is looking, its word is enough", line() !== null, view.host.innerHTML);

  const out = JSON.stringify([await Promise.all(told.map(({ body }) => body)), [...saved.values()]]);
  check("what was thrown never leaves the browser, or stays in it", !out.includes("x is undefined"), out);
}

/** From the app to the console and back, each with its own word on who is looking. */
async function movingToTheConsole() {
  console.log("from the app to the admin console");
  const nodeRequire = createRequire(__filename);
  const plant = (id: string, exports: object) => {
    const file = nodeRequire.resolve(id);
    nodeRequire.cache[file] = { id: file, loaded: true, exports } as unknown as NodeJS.Module;
  };
  Object.assign(browser, { userAgent: "" }); // Base UI reads it as it loads.
  plant("next/navigation", { usePathname: () => "/admin", useRouter: () => ({}) });
  plant("../src/actions/app-pulse.ts", { getAppPulse: async () => ({ panel: { canOpenAdmin: true }, radarNew: 0 }) });
  plant("../src/components/admin/yc-mode-toggle.tsx", { YCModeToggle: () => null });
  delete nodeRequire.cache[nodeRequire.resolve("../src/lib/app-pulse-store.ts")];
  const { refreshPulse, useAppPulse } = nodeRequire("../src/lib/app-pulse-store") as typeof import("../src/lib/app-pulse-store");
  const { AdminShell } = nodeRequire("../src/components/admin/admin-shell") as typeof import("../src/components/admin/admin-shell");
  const { useAdminViewer } = nodeRequire("../src/lib/admin-viewer") as typeof import("../src/lib/admin-viewer");
  let admin: boolean | undefined;
  const Who = () => { admin = useAdminViewer(); return null; };
  const App = () => { useAppPulse(); return null; };
  const host = page.document.createElement("div");
  const root = createRoot(host as unknown as Element);
  const show = async (frame: ReactElement) => { root.render(createElement(StrictMode, null, createElement(Who), frame)); await wait(20); };

  await show(createElement(App));
  await refreshPulse();
  await wait(20);
  check("the app has it from the pulse", admin === true, admin);
  await show(createElement(AdminShell, null));
  check("what the app takes back when it goes, the console has said by then", admin === true, admin);
  await show(createElement(AdminShell, { viewingAsUser: true } as Parameters<typeof AdminShell>[0]));
  check("viewing as a user counts there too", admin === false, admin);
  await show(createElement(AdminShell, null));
  await show(createElement(App));
  check("back in the app nobody is until the pulse says so", admin === false, admin);
  await refreshPulse(true);
  await wait(20);
  check("…and then an admin is", admin === true, admin);
  await show(createElement("i"));
  check("on a page of neither, nobody is", admin === false, admin);
  root.unmount();
}

/** The pop-up asks every second and a half how the phone is doing, and hears of a failure each time. */
async function scanningFromThePhone() {
  console.log("pages the phone couldn’t send");
  reset();
  let poll: (() => Promise<void>) | undefined;
  Object.assign(page.window, {
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    setInterval: (fn: () => Promise<void>, ms: number) => { if (ms === 1500) poll = fn; return 1; },
    clearInterval() {},
  });
  let phone: { error: string; ref: string } | null = null;
  const nodeRequire = createRequire(__filename);
  const actions = nodeRequire.resolve("../src/actions/scan.ts");
  nodeRequire.cache[actions] = {
    id: actions,
    loaded: true,
    exports: {
      mintScanHandoffAction: async () => ({ ok: true, handoff: { token: "t", url: "/m/scan/t", svg: "<svg></svg>", expiresAtIso: new Date(Date.now() + 600_000).toISOString(), captureJobId: "job" } }),
      watchScanHandoffAction: async () => ({ ok: true, watch: { state: "waiting", pages: 0, job: null, error: phone?.error ?? null, ref: phone?.ref ?? null } }),
      cancelScanHandoffAction: async () => {},
    },
  } as unknown as NodeJS.Module;
  const { ScanQrHandoff } = await import("../src/components/scan/scan-qr-handoff");
  const host = page.document.createElement("div");
  const root = createRoot(host as unknown as Element);
  root.render(createElement(ScanQrHandoff, { onTranscript() {}, onCancel() {} }));
  // Until it asks, however long that takes: on a busy machine a fixed wait ends too soon.
  for (let i = 0; i < 400 && !poll; i++) await wait(25);
  check("the pop-up asks about the phone", poll !== undefined);
  const polls = async (n: number) => { for (let i = 0; i < n; i++) await poll!(); };

  phone = { error: "Couldn’t read those pages", ref: "a1b2c3d4" };
  await polls(3);
  check("are shown once", calls.length === 1 && card().problem.ref === "a1b2c3d4", calls.length);
  timeOut();
  await polls(3);
  check("…and stay gone once they have been", calls.length === 1, calls.length);
  phone = { error: "Couldn’t read those pages", ref: "b2c3d4e5" };
  await polls(3);
  check("the next pages failing the same way are news", calls.length === 2 && card().problem.ref === "b2c3d4e5", calls.length);
  timeOut();
  phone = null;
  await polls(1);
  phone = { error: "Couldn’t read those pages", ref: "b2c3d4e5" };
  await polls(3);
  check("…and so is any after pages that went through", calls.length === 3, calls.length);
  root.unmount();
}

/** "Extract" in the pop-up about a doc that looks like meeting notes. */
async function extractingFromThePopUp() {
  console.log("a doc the drive won’t give up");
  reset();
  const nodeRequire = createRequire(__filename);
  const plant = (id: string, exports: object) => {
    const file = nodeRequire.resolve(id);
    nodeRequire.cache[file] = { id: file, loaded: true, exports } as unknown as NodeJS.Module;
  };
  const words = "Google wouldn’t open that doc — check you can still open it in Drive";
  let failed: { name: string; message: string; ref: string }[] = [{ name: "Standup", message: words, ref: "a1b2c3d4" }];
  const visited: string[] = [];
  plant("../src/actions/cloud-notes.ts", {
    extractCloudNotes: async () => ({ ok: true, value: { queued: failed.length ? [] : ["job"], duplicates: [], failed } }),
    markCloudNotesNotified: async () => {},
    scanCloudNotesOnOpen: async () => ({ started: false }),
  });
  plant("next/navigation", { useRouter: () => ({ push: (to: string) => visited.push(to) }) });
  plant("../src/lib/app-pulse-store.ts", {
    refreshPulse: async () => {},
    useAppPulse: () => ({ pulse }),
  });
  const pulse = { panel: { cloudNotes: { newFound: [{ id: "f", provider: "google", fileId: "doc", name: "Standup" }], newExtracted: [] } } };
  let extract: (() => Promise<void>) | undefined;
  patchable.message = (_: unknown, data: { action?: { onClick: () => Promise<void> } }) => { extract = data.action?.onClick; return "found"; };
  const { CloudNotesWatcher } = await import("../src/components/notifications/cloud-notes-watcher");
  const root = createRoot(page.document.createElement("div") as unknown as Element);
  root.render(createElement(CloudNotesWatcher));
  for (let i = 0; i < 400 && !extract; i++) await wait(25);
  check("the pop-up offers to extract it", extract !== undefined);

  await extract!();
  check("says which doc and why, with its code",
    calls.length === 1 && card().problem.words === `Standup: ${words}` && card().problem.ref === "a1b2c3d4", calls.length && card().problem);
  check("…and tells the server only why", card().problem.record === words, card().problem);
  check("…and stays put: Capture has nothing to show", visited.length === 0, visited);
  failed = [];
  await extract!();
  check("a doc that is being read opens Capture", visited.join() === "/capture" && calls.length === 1, visited);
  root.unmount();
}

async function pressingFromTheToast() {
  console.log("a caller’s action");
  reset();
  let pressed = 0;
  toast.error("Couldn’t reach that address", { action: { label: "Retry", onClick: () => { pressed++; } } });
  check("is the card’s fix", card().view().button?.kind === "fix" && card().view().button?.label === "Retry" && last().data.action === undefined);
  await card().press();
  props().onClose();
  check("pressing it runs it, and the card goes", pressed === 1 && dismissed.length === 1 && isValidElement(last().message));
}

async function main() {
  await notDownloaded();
  await sending();
  await sameWords();
  await tryAgain();
  await tellJason();
  await replaced();
  await height();
  await theBell();
  await tellingFromTheBell();
  await pressingFromTheToast();
  await scanningFromThePhone();
  await extractingFromThePopUp();
  await drawing();
  await details();
  await movingToTheConsole();
  for (const root of mounted) root.unmount();
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}
void main();
