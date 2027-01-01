/**
 * Guards the two delete dialogs in Settings, where a slip costs someone their data.
 *
 * They are downloaded when one may be wanted. So a press before they have come still opens its
 * dialog, unless the person has gone on to something else, and a download that doesn't come is said
 * out loud and can be tried again. Once here, a dialog closes nothing but itself, and the word
 * typed to confirm never outlives it.
 *
 * The export button above them is pressed here too, as nothing else draws it.
 *
 * The real dialogs, drawn with real React into linkedom. There is no layout and no animation, so
 * how they look, and where the browser puts the focus, are still checked by eye.
 *
 * Run: npx tsx scripts/smoke-delete-dialogs.ts
 */
import { createRequire, registerHooks } from "node:module";
import { mock } from "node:test";
import { parseHTML } from "linkedom";
import type { ComponentType, ReactElement } from "react";

const page = parseHTML("<!doctype html><html><body><main tabindex='-1'></main><textarea></textarea></body></html>");
const g = globalThis as unknown as Record<string, unknown>;
class KeyboardEvent extends page.window.Event {}
class MouseEvent extends page.window.Event {}
const browser = {
  KeyboardEvent,
  MouseEvent,
  PointerEvent: MouseEvent,
  requestAnimationFrame: (run: (at: number) => void) => setImmediate(() => run(Date.now())),
  cancelAnimationFrame: (frame: NodeJS.Immediate) => clearImmediate(frame),
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
};
for (const key of ["HTMLElement", "HTMLInputElement", "Element", "Node", "Event", "MutationObserver", "ShadowRoot"]) {
  g[key] = (page.window as unknown as Record<string, unknown>)[key];
}
Object.assign(g, browser, { window: page.window, self: page.window, document: page.document });
Object.assign(page.window, browser, { setTimeout, clearTimeout });
// React hears typing only where there are `input` events, in a field that says it holds text.
Object.assign(page.document, { oninput: null });
Object.defineProperty(page.window.HTMLInputElement.prototype, "type", {
  get(this: Element) { return this.getAttribute("type") ?? "text"; },
  set(this: Element, type: string) { this.setAttribute("type", type); },
  configurable: true,
});
Object.defineProperty(page.window, "location", { value: { pathname: "/settings" }, configurable: true });

// Focus falls back to <body> when what had it is taken off the page, as in a browser.
let active: unknown = null;
const focusOn = (el: unknown) => { active = el; };
Object.defineProperty(page.window.HTMLElement.prototype, "focus", { value(this: unknown) { focusOn(this); } });
Object.defineProperty(page.document, "activeElement", {
  get: () => (active && page.document.documentElement.contains(active as never) ? active : page.document.body),
});

const nodeRequire = createRequire(__filename);
/** Whatever loads `id` from here on gets `exports`. */
function plant(id: string, exports: Record<string, unknown>) {
  const path = nodeRequire.resolve(id);
  const Module = nodeRequire("node:module") as new (id: string) => { filename: string; loaded: boolean; exports: unknown };
  (nodeRequire.cache as Record<string, unknown>)[path] = Object.assign(new Module(path), { filename: path, loaded: true, exports });
}

/** Nothing here deletes anything: the action is this, and answers when it is told to. */
type Deleted = { deleted: string[]; pending: string[] };
const deletes: { chosen: string[]; answer: (result: Deleted) => void; fail: (err: Error) => void }[] = [];
plant("../src/actions/settings", {
  deleteAllData: (chosen: string[]) => new Promise((answer, fail) => { deletes.push({ chosen, answer, fail }); }),
  getDeletableDataFootprint: async () => ({}),
});
let accountDeletes = 0;
plant("../src/actions/account", { deleteMyAccount: () => { accountDeletes++; return new Promise(() => {}); } });
plant("../src/lib/import-job-runner", { cancelImportJob() {} });

const { createElement, useState } = nodeRequire("react") as typeof import("react");
const { createRoot } = nodeRequire("react-dom/client") as typeof import("react-dom/client");
const { AppRouterContext } = nodeRequire("next/dist/shared/lib/app-router-context.shared-runtime") as typeof import("next/dist/shared/lib/app-router-context.shared-runtime");

type DeleteDialog = ComponentType<{ open: boolean; onOpenChange: (open: boolean) => void }>;
const { DeleteDataDialog } = nodeRequire("../src/components/settings/delete-data-dialog") as { DeleteDataDialog: DeleteDialog };
const { DeleteAccountDialog } = nodeRequire("../src/components/settings/delete-account-dialog") as { DeleteAccountDialog: DeleteDialog };
/** Whether the page drew each open or closed, in order: one that starts out open doesn't move in. */
const drawn: string[] = [];
const noted = (name: string, Dialog: DeleteDialog): DeleteDialog => (props) => {
  drawn.push(`${name} ${props.open ? "open" : "closed"}`);
  return createElement(Dialog, props);
};

/** The download of the dialogs: this says when it comes, and throws if it doesn't. */
let download: () => Promise<void> = () => { throw new Error("Loading chunk 7 failed."); };
let asked = 0;
const refused = download;
const comes = async () => {};
const hangs = () => new Promise<void>(() => {});
let arrive = () => {};
const slow = () => new Promise<void>((resolve) => { arrive = resolve; });
g.dialogs = { DeleteDataDialog: noted("data", DeleteDataDialog), DeleteAccountDialog: noted("account", DeleteAccountDialog) };
registerHooks({
  resolve(id, context, next) {
    if (!/delete-(data|account)-dialog$/.test(id)) return next(id, context);
    asked++;
    g.coming ??= download();
    // Numbered, or the second time would be answered from memory.
    const code = `await globalThis.coming; export const { DeleteDataDialog, DeleteAccountDialog } = globalThis.dialogs; // ${asked}`;
    return { url: `data:text/javascript,${encodeURIComponent(code)}`, format: "module", shortCircuit: true };
  },
});
const downloading = (how: typeof download) => { download = how; g.coming = undefined; };

let failures = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) { console.log(`  ok   ${name}`); return; }
  failures++;
  console.log(`  FAIL ${name}`, extra ?? "");
}
const complaints: unknown[][] = [];
console.error = (...args: unknown[]) => { complaints.push(args); };
const unhandled: unknown[] = [];
process.on("unhandledRejection", (err) => { unhandled.push(err); });

/** The pop-ups, line by line. */
const popUps: string[] = [];
const sonner = (nodeRequire("sonner") as typeof import("sonner")).toast as unknown as Record<string, unknown>;
sonner.error = (message: ReactElement<{ card: { view(): { title: string; detail: string | null } } }>) => {
  const { title, detail } = message.props.card.view();
  popUps.push([title, detail].filter(Boolean).join(" / "));
  return popUps.length;
};
sonner.success = sonner.warning = () => 0;
sonner.getToasts = () => [];

const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
const main = page.document.querySelector("main")!;
const elsewhere = page.document.querySelector("textarea")!;
const { document } = page;
const button = (label: string, within: { querySelectorAll(s: string): Iterable<Element> } = document as never) => {
  const found = [...within.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!found) throw new Error(`no “${label}” in: ${document.body.textContent}`);
  return found as HTMLButtonElement;
};
const fire = (el: unknown, type: string, more: object = {}) => {
  const Kind = type.startsWith("key") ? KeyboardEvent : /click|pointer|mouse/.test(type) ? MouseEvent : page.window.Event;
  (el as EventTarget).dispatchEvent(Object.assign(new Kind(type, { bubbles: true, cancelable: true }), { button: 0 }, more) as never);
};
/** A press as a browser makes it, which puts the focus on the button first. */
const press = (el: HTMLButtonElement) => { el.focus(); fire(el, "click"); };
const dialogs = () => [...document.querySelectorAll("[role=dialog]")] as unknown as Element[];
const up = () => dialogs().map((d) => (d.textContent!.startsWith("Delete your account") ? "account" : "data")).join();
const DATA = "Delete data…";
const ACCOUNT = "Delete account…";
const PHRASE = { data: "delete", account: "delete my account" };

/** What is in the dialog that is up. */
const box = () => dialogs()[0].querySelector("input[placeholder]") as HTMLInputElement;
const red = () => [...dialogs()[0].querySelectorAll("button")].filter((b) => /^Delet/.test(b.textContent!)).at(-1) as HTMLButtonElement;
const ticked = () => dialogs()[0].querySelectorAll("[role=checkbox][aria-checked=true]").length;
const inside = () => ({ typed: box().value, ticked: ticked(), off: red().hasAttribute("disabled"), note: dialogs()[0].querySelector("[role=status]")?.textContent ?? null });
const isEmpty = () => { const now = inside(); return now.typed === "" && now.ticked === 0 && now.off; };
async function type(words: string) {
  // Through the prototype, because React watches the element's own `value` to tell a change from an echo.
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box()), "value")!.set!.call(box(), words);
  fire(box(), "input");
  await settle();
}
/** Ready to delete, one press away. */
async function fill(which: "data" | "account") {
  if (which === "data") { fire(dialogs()[0].querySelector("[role=checkbox]"), "click"); await settle(); }
  await type(PHRASE[which]);
}
const escape = () => fire(document, "keydown", { key: "Escape" });
const theX = () => fire(dialogs()[0].querySelector("[data-slot=dialog-close]"), "click");

let root = createRoot(main as unknown as Element);
/** A page of its own, with nothing focused. */
async function show(element: ReactElement) {
  root.unmount();
  await settle();
  active = null;
  root = createRoot(main as unknown as Element, { onUncaughtError: (err) => check("it draws", false, err) });
  root.render(createElement(AppRouterContext.Provider, { value: { refresh() {} } as never }, element));
  await settle();
}

async function downloads(DataSettings: ComponentType) {
  const start = () => show(createElement(DataSettings));
  await start();
  check("the page comes without the dialogs", asked === 0, asked);

  console.log("when they can’t be downloaded");
  const first = button(DATA);
  press(first);
  await settle();
  check("a press says so", popUps.join() === "That didn’t open / Check your connection and try again", popUps);
  check("…and nothing opens", up() === "", up());
  check("…with the page and the button as they were", button(DATA) === first && !first.disabled && !first.hasAttribute("aria-busy"), first.outerHTML);
  for (const [how, event] of [["passing over a button", "pointerover"], ["tabbing to one", "focusin"]]) {
    const before = asked;
    fire(button(ACCOUNT), event);
    await settle();
    check(`${how} asks ahead of the press`, asked > before, asked);
    check("…and says nothing", popUps.length === 1, popUps);
  }
  press(button(DATA));
  await settle();
  check("a second press asks again, and says so again", popUps.length === 2, popUps);

  downloading(hangs);
  mock.timers.enable({ apis: ["setTimeout"] });
  press(button(DATA));
  mock.timers.tick(15_000);
  await settle();
  mock.timers.reset();
  check("a download that hangs is given up on", popUps.length === 3 && up() === "", popUps);

  downloading(slow);
  press(button(DATA));
  root.unmount();
  arrive();
  await settle();
  check("a page that has been left opens nothing", up() === "", up());
  await start();
  downloading(refused);
  press(button(DATA));
  root.unmount();
  await settle();
  check("…and says nothing", popUps.length === 3, popUps);

  console.log("while they are on their way");
  await start();
  downloading(slow);
  drawn.length = 0;
  const pressed = button(DATA);
  const looks = () => ({ busy: pressed.getAttribute("aria-busy"), spins: pressed.querySelector(".animate-spin") !== null, words: pressed.textContent, off: pressed.disabled || pressed.hasAttribute("aria-disabled") });
  press(pressed);
  press(pressed);
  await settle();
  check("the pressed button shows it is waiting", looks().busy === "true" && looks().spins, looks());
  check("…with its words, and not disabled", looks().words === DATA && !looks().off, looks());
  check("…and the other button doesn’t", !button(ACCOUNT).hasAttribute("aria-busy"), button(ACCOUNT).outerHTML);
  check("…and nothing is up", up() === "", up());
  arrive();
  await settle();
  check("the press opens it once it is here", up() === "data", up());
  check("…from closed, so it moves in like any other", drawn[0] === "data closed" && drawn.includes("data open"), drawn);
  check("…and the button has stopped waiting", looks().busy === null && !looks().spins && button(DATA) === pressed, looks());
  escape();
  await settle();
  press(button(ACCOUNT));
  await settle();
  check("from then on a press opens at once", up() === "account" && popUps.length === 3, { up: up(), popUps });

  await start();
  downloading(slow);
  press(button(DATA));
  press(button(ACCOUNT));
  await settle();
  check("of two presses the last one waits", !button(DATA).hasAttribute("aria-busy") && button(ACCOUNT).getAttribute("aria-busy") === "true");
  arrive();
  await settle();
  check("…and opens alone, not on top of the other", up() === "account", up());

  console.log("someone who has gone on to something else");
  for (const [who, meanwhile, opens] of [
    ["typing in another field: left alone", () => elsewhere.focus(), false],
    ["on the other delete button, not pressed: left alone", () => button(ACCOUNT).focus(), false],
    ["nowhere in particular: it opens", () => { active = null; }, true],
    ["still on the button: it opens", () => {}, true],
    ["on the page around the button, as in Safari: it opens", () => main.focus(), true],
  ] as const) {
    await start();
    downloading(slow);
    press(button(DATA));
    meanwhile();
    const was = document.activeElement;
    arrive();
    await settle();
    check(who, up() === (opens ? "data" : "") && (opens || document.activeElement === was), { up: up(), active: (document.activeElement as unknown as Element).outerHTML.slice(0, 80) });
    check("…and the button is itself again", !button(DATA).hasAttribute("aria-busy"));
    if (opens) continue;
    press(button(DATA));
    await settle();
    check("…and a press opens it when they come back", up() === "data", up());
  }
  await start();
  downloading(slow);
  elsewhere.focus();
  fire(button(DATA), "click");
  arrive();
  await settle();
  check("where they already were when they pressed, as a press need not move the focus: it opens", up() === "data", up());
  await start();
  downloading(slow);
  press(button(DATA));
  const other = document.body.appendChild(document.createElement("div"));
  other.setAttribute("data-slot", "dialog-content");
  arrive();
  await settle();
  check("in another dialog: left alone", up() === "", up());
  other.remove();
  check("no more pop-ups", popUps.length === 3, popUps);
}

/** The data delete is still running, its dialog dismissed, when it finishes over the account dialog. */
async function onlyItself(DataSettings: ComponentType) {
  console.log("a data delete that finishes while the account dialog is up");
  downloading(comes);
  await show(createElement(DataSettings));
  press(button(DATA));
  await settle();
  await fill("data");
  fire(red(), "click");
  await settle();
  check("the delete is running", deletes.length === 1 && red().textContent === "Deleting…", red().textContent);
  escape();
  await settle();
  press(button(ACCOUNT));
  await settle();
  await type(PHRASE.account);
  check("the account dialog is ready to delete", up() === "account" && !inside().off, inside());
  deletes[0].answer({ deleted: ["contacts"], pending: [] });
  await settle();
  check("it closes nothing but itself", up() === "account", up());
  if (up() === "account") { check("…and leaves what was typed there", inside().typed === PHRASE.account, inside()); escape(); await settle(); }
  press(button(ACCOUNT));
  await settle();
  check("the account dialog reopens empty, with the red button off", isEmpty(), inside());
  escape();
  await settle();

  console.log("…and one that fails there");
  press(button(DATA));
  await settle();
  await fill("data");
  fire(red(), "click");
  await settle();
  escape();
  await settle();
  press(button(ACCOUNT));
  await settle();
  await type(PHRASE.account);
  popUps.length = 0;
  deletes[1].fail(new Error("no"));
  await settle();
  check("it says which delete that was", popUps.join() === "Couldn’t delete your data / It may work if you try again", popUps);
  check("…and leaves the account dialog as it was, ready to delete", up() === "account" && inside().typed === PHRASE.account && !inside().off, inside());
  escape();
  await settle();

  console.log("reopened while its delete is running");
  press(button(DATA));
  await settle();
  await fill("data");
  fire(red(), "click");
  await settle();
  escape();
  await settle();
  press(button(DATA));
  await settle();
  await fill("data");
  check("nothing can be ticked, or a second one started", red().textContent === "Deleting…" && inside().off && ticked() === 0, inside());
  deletes[2].fail(new Error("no"));
  await settle();
  check("one that fails leaves it open", up() === "data" && red().textContent === "Delete selected", { up: up(), red: red().textContent });
  await fill("data");
  fire(red(), "click");
  await settle();
  check("…and can be tried again", deletes.length === 4, deletes.length);
  escape();
  await settle();
  press(button(DATA));
  await settle();
  deletes[3].answer({ deleted: ["contacts"], pending: [] });
  await settle();
  check("one that works closes it", up() === "", up());
}

/** The button above them. Its file comes as a stream, which can break after a 200. */
async function breaksOff(DataSettings: ComponentType) {
  console.log("an export that breaks off");
  const { fetch } = globalThis;
  const exported = async (answer: () => Promise<Response>) => {
    g.fetch = answer;
    await show(createElement(DataSettings));
    popUps.length = 0;
    press(button("Export JSON"));
    await settle();
    g.fetch = fetch;
    return popUps.join();
  };
  // What Chrome says of a body that stops coming, whoever stopped it.
  const half = { ok: true, status: 200, blob: () => Promise.reject(new TypeError("network error")) } as unknown as Response;
  const said = await exported(async () => half);
  check("it doesn’t blame the connection", said === "Couldn’t build your export / It may work if you try again", said);
  const none = await exported(() => Promise.reject(new TypeError("Failed to fetch")));
  check("…as one that never began does", none === "Couldn’t reach Orbit / Check your connection and try again", none);
}

async function reopening() {
  let setOpen: (open: boolean) => void = () => {};
  for (const [which, Dialog] of [["data", DeleteDataDialog], ["account", DeleteAccountDialog]] as const) {
    console.log(`the ${which} dialog reopened`);
    const Parent = () => {
      const [open, set] = useState(false);
      setOpen = set;
      return createElement(Dialog, { open, onOpenChange: set });
    };
    const reopen = async () => { setOpen(true); await settle(); };
    for (const [how, close] of [
      ["Escape", escape],
      ["Cancel", () => fire(button("Cancel"), "click")],
      ["the X", theX],
      ["a close by the parent", () => setOpen(false)],
    ] as const) {
      await show(createElement(Parent));
      await reopen();
      await fill(which);
      const ready = !inside().off;
      close();
      await settle();
      const gone = up() === "";
      await reopen();
      check(`after ${how}: empty, with the red button off`, ready && gone && isEmpty(), { ready, gone, ...inside() });
    }
    if (which === "account") continue;

    console.log("a delete that stopped part-way");
    const partly = { deleted: ["reminders"], pending: ["contacts"] };
    const run = async () => {
      await show(createElement(Parent));
      await reopen();
      await fill("data");
      fire(red(), "click");
      await settle();
    };
    await run();
    deletes.at(-1)!.answer(partly);
    await settle();
    check("says so to whoever is still there", inside().note?.startsWith("Part of this is still being deleted") === true, inside());
    escape();
    await settle();
    await reopen();
    check("…and not again once they have closed it", inside().note === null && isEmpty(), inside());
    await run();
    escape();
    await settle();
    deletes.at(-1)!.answer(partly);
    await settle();
    await reopen();
    check("someone who had closed it finds the note when they come back, and nothing ticked or typed", inside().note !== null && isEmpty(), inside());
    escape();
    await settle();
    await reopen();
    check("…once", inside().note === null, inside());
  }
  check("no account was deleted", accountDeletes === 0, accountDeletes);
}

async function run() {
  // With no download possible, so that a dialog the page itself imports stops it right here.
  const { DataSettings } = nodeRequire("../src/components/settings/data-settings") as { DataSettings: ComponentType };
  await downloads(DataSettings);
  await onlyItself(DataSettings);
  await breaksOff(DataSettings);
  await reopening();
  root.unmount();
  await settle();
  check("nothing was thrown that nobody caught", unhandled.length === 0, unhandled);
  check("React has nothing to say about any of it", complaints.length === 0, complaints);
  if (failures) {
    console.log(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll delete dialog checks passed.");
  process.exit(0);
}

run().catch((err) => {
  console.log(err);
  process.exit(1);
});
