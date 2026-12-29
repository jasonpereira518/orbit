/**
 * Guards the two buttons in Settings that open a delete dialog. The dialogs are downloaded when
 * one may be wanted, so what matters here is the time before they have come: a press still opens
 * its dialog, and a download that doesn't come is said out loud and can be tried again.
 *
 * The dialogs themselves are stand-ins, drawn with real React into linkedom. What is in them, and
 * where the focus goes, takes a browser.
 *
 * Run: npx tsx scripts/smoke-delete-dialogs.ts
 */
import { createRequire, registerHooks } from "node:module";
import { mock } from "node:test";
import { parseHTML } from "linkedom";
import type { ComponentType, ReactElement } from "react";

const page = parseHTML("<!doctype html><html><body><main></main></body></html>");
const g = globalThis as unknown as Record<string, unknown>;
g.window = page.window;
g.self = page.window;
g.document = page.document;
g.HTMLElement = page.window.HTMLElement;
Object.defineProperty(page.window, "location", { value: { pathname: "/settings" }, configurable: true });

const nodeRequire = createRequire(__filename);
const { createElement } = nodeRequire("react") as typeof import("react");
const { createRoot } = nodeRequire("react-dom/client") as typeof import("react-dom/client");

type StandIn = { open: boolean; onOpenChange: (open: boolean) => void };
/** Whether each was drawn open or closed, in order: one that starts out open doesn't move in. */
const drawn: string[] = [];
function plant(id: string, name: string) {
  const path = nodeRequire.resolve(id);
  const Module = nodeRequire("node:module") as new (id: string) => { filename: string; loaded: boolean; exports: unknown };
  const Dialog = ({ open, onOpenChange }: StandIn) => {
    drawn.push(`${name} ${open ? "open" : "closed"}`);
    return open ? createElement("div", { role: "dialog" }, name, createElement("button", { onClick: () => onOpenChange(false) }, "Cancel")) : null;
  };
  (nodeRequire.cache as Record<string, unknown>)[path] = Object.assign(new Module(path), { filename: path, loaded: true, exports: { [name]: Dialog } });
}
plant("../src/components/settings/delete-data-dialog", "DeleteDataDialog");
plant("../src/components/settings/delete-account-dialog", "DeleteAccountDialog");

/** Do they come, and what was asked for? */
let download: "comes" | "fails" | "hangs" = "fails";
const asked: string[] = [];
registerHooks({
  resolve(id, context, next) {
    if (!/delete-(data|account)-dialog$/.test(id)) return next(id, context);
    asked.push(id);
    if (download === "fails") throw new Error("Loading chunk 7 failed.");
    if (download === "comes") return next(id, context);
    return { url: "data:text/javascript,await new Promise(() => {})", format: "module", shortCircuit: true };
  },
});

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
sonner.getToasts = () => [];

const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
const main = page.document.querySelector("main")!;
const button = (label: string) => {
  const found = [...page.document.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!found) throw new Error(`no “${label}” in: ${main.textContent}`);
  return found;
};
const send = (label: string, type: string) =>
  button(label).dispatchEvent(Object.assign(new page.window.Event(type, { bubbles: true, cancelable: true }), { button: 0 }) as never);
const press = (label: string) => send(label, "click");
const up = () => [...page.document.querySelectorAll("[role=dialog]")].map((d) => d.firstChild?.textContent).join();
const DATA = "Delete data…";
const ACCOUNT = "Delete account…";

async function run() {
  // With no download possible, so that a dialog the page itself imports stops it right here.
  const { DataSettings } = nodeRequire("../src/components/settings/data-settings") as { DataSettings: ComponentType };
  let root = createRoot(main as unknown as Element, { onUncaughtError: (err) => check("it draws", false, err) });
  root.render(createElement(DataSettings));
  await settle();
  check("the page comes without the dialogs", asked.length === 0, asked);

  console.log("when they can’t be downloaded");
  const first = button(DATA);
  press(DATA);
  await settle();
  check("a press says so", popUps.join() === "That didn’t open / Check your connection and try again", popUps);
  check("…and nothing opens", up() === "", up());
  check("…with the page and the button as they were", button(DATA) === first && !first.disabled);
  for (const [how, type] of [["passing over a button", "pointerover"], ["tabbing to one", "focusin"]]) {
    const before = asked.length;
    send(ACCOUNT, type);
    await settle();
    check(`${how} asks ahead of the press`, asked.length > before, asked);
    check("…and says nothing", popUps.length === 1, popUps);
  }
  press(DATA);
  await settle();
  check("a second press asks again, and says so again", popUps.length === 2, popUps);

  download = "hangs";
  mock.timers.enable({ apis: ["setTimeout"] });
  press(DATA);
  mock.timers.tick(15_000);
  await settle();
  mock.timers.reset();
  check("a download that hangs is given up on", popUps.length === 3 && up() === "", popUps);

  console.log("when they can");
  download = "comes";
  drawn.length = 0;
  press(DATA);
  press(DATA);
  check("nothing is up while it loads", up() === "");
  await settle();
  check("one press opens it once it is here", up() === "DeleteDataDialog", up());
  check("…from closed, so it moves in like any other", drawn.indexOf("DeleteDataDialog closed") === 0 && drawn.at(-2) === "DeleteDataDialog open", drawn);
  check("…on the button that was pressed", button(DATA) === first);
  press("Cancel");
  await settle();
  check("it closes", up() === "", up());
  press(ACCOUNT);
  await settle();
  check("the other opens on its own button", up() === "DeleteAccountDialog", up());
  press("Cancel");
  await settle();
  check("no more pop-ups", popUps.length === 3, popUps);

  console.log("two presses while they load");
  const start = async () => {
    root.unmount();
    root = createRoot(main as unknown as Element, { onUncaughtError: (err) => check("it draws", false, err) });
    root.render(createElement(DataSettings));
    await settle();
  };
  await start();
  press(DATA);
  press(ACCOUNT);
  await settle();
  check("open the last one alone, not one on top of the other", up() === "DeleteAccountDialog", up());

  console.log("a page that has been left");
  await start();
  download = "fails";
  press(DATA);
  root.unmount();
  await settle();
  check("hears nothing of a dialog it no longer has", popUps.length === 3, popUps);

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
