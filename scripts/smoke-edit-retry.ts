/**
 * Guards what a late Try again does to the page behind the card.
 *
 * An editor stays open after a failed save, so by the time Try again works the person may have
 * typed more, or opened another item. The retry must then leave the editor alone, and the ones
 * that show their change at once must show it again, or put back what was really saved.
 *
 * And a snooze's Try again must be gone before the same reminder is changed in a place that isn't
 * about reminders: a note's page, the list of notes, the pop-up after logging one, or a spoken yes.
 *
 * The real components, rendered by real React into linkedom. Their Server Actions, the router and
 * the frames they open in (dialog, sheet, popover) are stand-ins planted in `require.cache`
 * before anything loads, as in smoke-extension-auth.ts. That a press on the card leaves a real
 * dialog or sheet open is Base UI's doing and can only be seen in a browser; a popover it would
 * close, and `components/ui/popover.tsx` stops that.
 *
 * Run: npx tsx scripts/smoke-edit-retry.ts
 */
import { createRequire } from "node:module";
import { parseHTML } from "linkedom";
import type { ReactElement, ReactNode } from "react";
import type { ErrorCard } from "../src/lib/error-card";

const page = parseHTML("<!doctype html><html><body><main></main></body></html>");
const saved = new Map<string, string>();
const g = globalThis as unknown as Record<string, unknown>;
g.localStorage = {
  getItem: (k: string) => saved.get(k) ?? null,
  setItem: (k: string, v: string) => void saved.set(k, v),
  removeItem: (k: string) => void saved.delete(k),
};
g.window = page.window;
g.self = page.window;
// React looks for `oninput` to decide whether typing can be heard as `input` events.
g.document = Object.assign(page.document, { oninput: null });
g.HTMLElement = page.window.HTMLElement;
g.Element = page.window.Element;
g.ResizeObserver = class { observe() {} disconnect() {} };
g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
Object.defineProperty(page.window, "location", { value: { pathname: "/contacts/c1" }, configurable: true });
Object.assign(page.window, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });

// Two things a browser has and linkedom doesn't: React hears typing only in an input whose type is
// a text one, and fills a new textarea through `defaultValue`.
Object.defineProperty(page.window.HTMLInputElement.prototype, "type", {
  get(this: HTMLInputElement) { return this.getAttribute("type") ?? "text"; },
  set(this: HTMLInputElement, type: string) { this.setAttribute("type", type); },
});
Object.defineProperty(page.window.HTMLTextAreaElement.prototype, "defaultValue", {
  get(this: HTMLTextAreaElement) { return this.textContent; },
  set(this: HTMLTextAreaElement, value: string) { this.textContent = value; },
});

const nodeRequire = createRequire(__filename);
/** Whatever loads `id` from here on gets `exports`. */
function plant(id: string, exports: Record<string, unknown>) {
  const path = nodeRequire.resolve(id);
  const Module = nodeRequire("node:module") as new (id: string) => { filename: string; loaded: boolean; exports: unknown };
  (nodeRequire.cache as Record<string, unknown>)[path] = Object.assign(new Module(path), { filename: path, loaded: true, exports });
}

// Node can't read a stylesheet, and nothing here looks at a class name.
nodeRequire.extensions[".css"] = (module) => { module.exports = {}; };

let failures = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) { console.log(`  ok   ${name}`); return; }
  failures++; console.log(`  FAIL ${name}`, extra ?? "");
}
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

// --- The server: every action waits here until the test says how it went. ------------------------
type Asked = { action: string; args: unknown[]; works: (value?: unknown) => Promise<void>; fails: () => Promise<void> };
const asked: Asked[] = [];
/**
 * How many times the page was drawn again: by `router.refresh()`, or by the answer to an action
 * that revalidates it, which carries the page. One save should draw it once, by either.
 */
let refreshes = 0;
/** These revalidate the page they are used on. `smoke-no-double-render.ts` holds the server to it. */
const REVALIDATE = new Set(["updateReminder", "updateContact", "setKeepInTouchCadence", "removeContactRelationshipKind", "markReminderDone"]);
const server = (action: string) => (...args: unknown[]) =>
  new Promise((resolve, reject) => {
    let waiting = true;
    asked.push({
      action,
      args,
      works: async (value) => {
        if (waiting && REVALIDATE.has(action)) refreshes++;
        waiting = false;
        resolve(value);
        await wait();
      },
      fails: async () => { waiting = false; reject(new Error("An unexpected response was received from the server.")); await wait(); },
    });
  });
const lastAsked = (action?: string) => {
  const found = asked.findLast((a) => !action || a.action === action);
  if (!found) throw new Error(`nothing asked for ${action ?? "anything"}`);
  return found;
};
const actions = (...names: string[]) => Object.fromEntries(names.map((name) => [name, server(name)]));
plant("../src/actions/contacts", actions(
  "updateContact", "reviewContactName", "setConstellationPin", "updateInteraction", "getInteractionDetail", "deleteInteraction",
  "resummarizeInteraction", "reorderSameDayInteractions", "listContactTimelineInteractions", "removeContactRelationshipKind", "regenerateContactSummary"
));
plant("../src/actions/reminders", actions(
  "updateReminder", "setKeepInTouchCadence", "markReminderDone", "snoozeReminderAction", "reopenReminderAction", "unsnoozeReminderAction",
  "clearContactFollowUp", "scheduleContactFollowUp", "scheduleContactFollowUpAt"
));
plant("../src/actions/action-items", actions("setActionItemStatus"));

plant("next/navigation", {
  useRouter: () => ({ refresh: () => { refreshes++; }, push() {}, replace() {}, prefetch() {} }),
  usePathname: () => "/contacts/c1",
  useSearchParams: () => new URLSearchParams(),
});

// --- Everything else, loaded after the stand-ins are in place. -----------------------------------
const { createElement, Fragment } = nodeRequire("react") as typeof import("react");
const { createRoot } = nodeRequire("react-dom/client") as typeof import("react-dom/client");
const { toast: sonnerToast } = nodeRequire("sonner") as typeof import("sonner");

type FrameProps = { open?: boolean; onOpenChange?: (open: boolean) => void; children?: ReactNode };
/** A frame that is there exactly while its owner says it is open. */
const Frame = ({ open, children }: FrameProps) => (open ? createElement("section", null, children) : null);
const Part = ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children);
plant("../src/components/ui/dialog", { Dialog: Frame, DialogContent: Part, DialogDescription: Part, DialogFooter: Part, DialogHeader: Part, DialogTitle: Part });
plant("../src/components/ui/sheet", { Sheet: Frame, SheetContent: Part, SheetDescription: Part, SheetFooter: Part, SheetHeader: Part, SheetTitle: Part });
// A popover's trigger is on the page while it is closed, and is what opens it.
let openPopover: ((open: boolean) => void) | undefined;
plant("../src/components/ui/popover", {
  Popover: ({ open, onOpenChange, children }: FrameProps) => {
    openPopover = onOpenChange;
    return createElement("aside", { "data-open": String(open) }, children);
  },
  PopoverTrigger: () => null,
  PopoverContent: ({ children }: FrameProps) => createElement("section", null, children),
});
plant("../src/components/ui/confirm-dialog", { ConfirmDialog: () => null });
plant("../src/components/ui/dropdown-menu", { DropdownMenu: () => null, DropdownMenuContent: Part, DropdownMenuItem: Part, DropdownMenuSeparator: Part, DropdownMenuTrigger: Part });
plant("../src/components/ui/date-picker", { DatePickerButton: () => null, toLocalYmd: () => "2026-12-30" });
// Base UI's checkbox measures itself; the box itself is not what is tested here.
plant("../src/components/ui/checkbox", {
  Checkbox: ({ checked, disabled, onCheckedChange }: { checked?: boolean; disabled?: boolean; onCheckedChange?: () => void }) =>
    createElement("button", { type: "button", role: "checkbox", "aria-checked": checked ? "true" : "false", disabled, onClick: () => onCheckedChange?.() }),
});

// --- The pop-ups. ---------------------------------------------------------------------------------
type Popup = { id: string | number; variant: string; message: unknown; action?: { label: string; onClick: () => void } };
const popups: Popup[] = [];
let nextId = 0;
const patchable = sonnerToast as unknown as Record<string, unknown>;
for (const variant of ["error", "success", "message"]) {
  patchable[variant] = (message: unknown, data: Pick<Popup, "action"> & { id?: string | number } = {}) => {
    const id = data.id ?? `id-${++nextId}`;
    popups.push({ id, variant, message, action: data.action });
    return id;
  };
}
const gone: unknown[] = [];
patchable.dismiss = (id?: string | number) => { gone.push(id); return id; };
patchable.getToasts = () => [];
const card = () => {
  const props = (popups.findLast((p) => p.variant === "error")?.message as ReactElement<{ card: ErrorCard }> | undefined)?.props;
  if (!props) throw new Error("no card is up");
  return props.card;
};
/** Press Try again. Its answer is given through `lastAsked()`, so this doesn't wait for one. */
async function tryAgain() {
  if (card().view().button?.kind !== "retry") throw new Error(`no Try again on “${card().view().title}”`);
  const before = asked.length;
  void card().press();
  await wait();
  if (asked.length === before) throw new Error("Try again asked the server for nothing");
}
const said = () => popups.filter((p) => p.variant === "success").map((p) => String(p.message));

// --- The page. ------------------------------------------------------------------------------------
const main = page.document.querySelector("main")!;
let unmount = () => {};
async function draw(element: ReactElement) {
  // React counts every running save as one, so one left unanswered would hold up the next part.
  await Promise.all(asked.map((a) => a.works()));
  unmount();
  await wait();
  popups.length = 0;
  gone.length = 0;
  asked.length = 0;
  refreshes = 0;
  const host = page.document.createElement("div");
  main.replaceChildren(host);
  const root = createRoot(host as unknown as Element, { onUncaughtError: (err) => check("it draws", false, err) });
  unmount = () => root.unmount();
  root.render(element);
  await wait();
  return async (next: ReactElement) => { root.render(next); await wait(); };
}
const body = () => main.textContent ?? "";
const all = (selector: string) => [...main.querySelectorAll(selector)] as unknown as HTMLElement[];
const button = (label: string) => {
  const found = all("button").find((b) => b.textContent === label || b.getAttribute("aria-label") === label);
  if (!found) throw new Error(`no button “${label}” in: ${body()}`);
  return found;
};
async function press(label: string | HTMLElement) {
  const event = Object.assign(new page.window.Event("click", { bubbles: true, cancelable: true }), { button: 0 });
  (typeof label === "string" ? button(label) : label).dispatchEvent(event as unknown as Event);
  await wait();
}
const field = (selector: string) => {
  const found = main.querySelector(selector) as unknown as HTMLInputElement | null;
  if (!found) throw new Error(`no ${selector} in: ${body()}`);
  return found;
};
/** As a person would: past React's own copy of the value, or it sees no change. */
async function type(selector: string, value: string) {
  const el = field(selector);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
  el.dispatchEvent(new page.window.Event("input", { bubbles: true }) as unknown as Event);
  await wait();
}
const isOpen = (selector: string) => main.querySelector(selector) !== null;

async function reminderNote() {
  const { ContactRemindersSection } = nodeRequire("../src/components/contacts/contact-reminders-section") as typeof import("../src/components/contacts/contact-reminders-section");
  const reminder = (id: string, description: string) => ({ id, title: `Call ${id}`, description, status: "pending", dueDate: null });
  const section = createElement(ContactRemindersSection, { reminders: [reminder("r1", "Old one"), reminder("r2", "Old two")] });
  const edit = (index: number) => press(all('[aria-label="Edit reminder note"]')[index]);
  const failOnce = async () => {
    await draw(section);
    await edit(0);
    await type("textarea", "Bring the book");
    await press("Save");
    await lastAsked().fails();
  };

  console.log("a reminder’s note");
  await failOnce();
  check("the editor stays open after a failure", field("textarea").value === "Bring the book", field("textarea").value);
  await tryAgain();
  await lastAsked().works();
  check("Try again saves the same note", asked.length === 2 && JSON.stringify(asked[1].args) === JSON.stringify(["r1", { description: "Bring the book" }]), asked[1].args);
  check("…closes the editor", !isOpen("textarea"));
  check("…says so and refreshes", said().join() === "Note saved" && refreshes === 1, { said: said(), refreshes });

  await failOnce();
  await type("textarea", "Bring the book and the map");
  await tryAgain();
  await lastAsked().works();
  check("with more typed since, the editor stays open with it", isOpen("textarea") && field("textarea").value === "Bring the book and the map");
  check("…and it still says so and refreshes", said().join() === "Note saved" && refreshes === 1, { said: said(), refreshes });

  await failOnce();
  await press("Cancel");
  await edit(1);
  await tryAgain();
  await lastAsked().works();
  check("another reminder’s editor stays open", isOpen("textarea") && field("textarea").value === "Old two" && body().includes("Call r2"), body());

  await failOnce();
  gone.length = 0; // The card of the part before.
  await press("Save");
  check("saving again takes the first card down", gone.length === 1, gone);
}

async function factList() {
  const { EditableFactList } = nodeRequire("../src/components/contacts/editable-fact-list") as typeof import("../src/components/contacts/editable-fact-list");
  const list = createElement(EditableFactList, { contactId: "c1", field: "keyFacts", title: "Key facts", emptyHint: "", addLabel: "Add fact", items: ["Sails"] });
  const failOnce = async () => {
    await draw(list);
    await press("Edit key facts");
    await type("input", "Sails at weekends");
    await press("Save");
    await lastAsked().fails();
  };

  console.log("a list of facts");
  await failOnce();
  await tryAgain();
  await lastAsked().works();
  check("Try again saves the same list", JSON.stringify(asked[1].args) === JSON.stringify(["c1", { keyFacts: ["Sails at weekends"] }]), asked[1].args);
  check("…closes the editor, says so and refreshes", !isOpen("input") && said().join() === "Key facts saved" && refreshes === 1, said());

  await failOnce();
  await type("input", "Sails in the winter");
  await tryAgain();
  await lastAsked().works();
  check("with more typed since, the editor stays open with it", isOpen("input") && field("input").value === "Sails in the winter");

  await failOnce();
  await press("Add fact");
  await tryAgain();
  await lastAsked().works();
  check("…or with a line added", all("input").length === 2, all("input").length);
}

async function contactName() {
  const { ContactName } = nodeRequire("../src/components/contacts/contact-name") as typeof import("../src/components/contacts/contact-name");
  const guess = { from: "ada_l", source: "handle", weak: true, at: "" } as unknown as import("../src/lib/contact-name-guess").NameGuess;
  const name = (now: typeof guess | null) => createElement(ContactName, { contactId: "c1", name: "Ada L", guess: now });
  const failOnce = async () => {
    const redraw = await draw(name(guess));
    openPopover!(true);
    await wait();
    await press("Change");
    await type('[aria-label="Last name"]', "Lovelace");
    await press(button("Save"));
    // linkedom doesn't submit a form when its button is pressed.
    if (!asked.length) all("form")[0].dispatchEvent(new page.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    await wait();
    await lastAsked().fails();
    return redraw;
  };

  console.log("a contact’s name");
  await failOnce();
  await tryAgain();
  await lastAsked().works();
  check("Try again saves the same name", JSON.stringify(asked[1].args) === JSON.stringify(["c1", { firstName: "Ada", lastName: "Lovelace" }]), asked[1].args);
  check("…shows it, and the “?” goes", body() === "Ada Lovelace" && !isOpen("aside"), body());

  const redraw = await failOnce();
  await type('[aria-label="Last name"]', "King");
  await tryAgain();
  await lastAsked().works();
  await redraw(name(null)); // the refresh that follows: the name is no longer a guess
  check("with more typed since, the editor stays open with it", isOpen('[aria-label="Last name"]') && field('[aria-label="Last name"]').value === "King", body());
  check("…beside the name that was saved", body().startsWith("Ada Lovelace"), body());
  openPopover!(false);
  await wait();
  check("…and the “?” goes once it is closed", !isOpen("aside"), body());
}

async function interaction() {
  const { InteractionDetailSheet } = nodeRequire("../src/components/contacts/interaction-detail-sheet") as typeof import("../src/components/contacts/interaction-detail-sheet");
  const detail = (id: string, rawNotes: string) => ({
    id, contactId: "c1", interactionType: "note", interactionDate: "2026-12-01T12:00:00.000Z", aiSummary: "", rawNotes, topics: [], source: null,
    actionItems: [{ id: "a1", text: "Send the deck", status: "open", reminderId: null }], actionItemsCheckable: true, mentions: [], batchId: null, meeting: null,
  });
  let closed = 0;
  const onOpenChange = () => { closed++; };
  const sheet = (interactionId: string | null) =>
    createElement(InteractionDetailSheet, {
      interactionId, canReorder: { up: false, down: false }, onReorder() {}, canStep: { newer: true, older: true }, onStep() {}, onOpenChange,
    });
  const notes = "#edit-interaction-notes";
  const failOnce = async () => {
    closed = 0;
    const redraw = await draw(sheet("i1"));
    await lastAsked("getInteractionDetail").works(detail("i1", "Old notes"));
    await press("Edit");
    await type(notes, "Better notes");
    await press("Save");
    await lastAsked("updateInteraction").fails();
    return redraw;
  };

  console.log("an interaction");
  await failOnce();
  check("the form stays open after a failure", field(notes).value === "Better notes");
  await tryAgain();
  const [id, sent] = lastAsked("updateInteraction").args as [string, { rawNotes: string }];
  check("Try again saves the same notes", id === "i1" && sent.rawNotes === "Better notes" && asked.filter((a) => a.action === "updateInteraction").length === 2, sent);
  await lastAsked("updateInteraction").works();
  check("…closes the form and says so", !isOpen(notes) && said().join() === "Interaction updated", said());
  await lastAsked("getInteractionDetail").works(detail("i1", "Better notes"));
  check("…and shows what was saved", body().includes("Better notes") && !body().includes("Old notes"), body());

  await failOnce();
  await type(notes, "Better notes, and more");
  await tryAgain();
  await lastAsked("updateInteraction").works();
  check("with more typed since, the form stays open with it", isOpen(notes) && field(notes).value === "Better notes, and more");
  await lastAsked("getInteractionDetail").fails();
  check("…even when its new details don’t load", isOpen(notes) && closed === 0, closed);

  let redraw = await failOnce();
  await redraw(sheet("i2"));
  await lastAsked("getInteractionDetail").works(detail("i2", "The other notes"));
  await press("Edit");
  await tryAgain();
  await lastAsked("updateInteraction").works();
  const reload = asked.findLast((a) => a.action === "getInteractionDetail" && a.args[0] === "i1")!;
  await reload.works(detail("i1", "Better notes"));
  check("another interaction’s form stays open", isOpen(notes) && field(notes).value === "The other notes", body());
  await press("Cancel");
  check("…and so do its details", body().includes("The other notes"), body());

  redraw = await failOnce();
  await redraw(sheet("i2"));
  await lastAsked("getInteractionDetail").works(detail("i2", "The other notes"));
  await tryAgain();
  await lastAsked("updateInteraction").works();
  await asked.findLast((a) => a.action === "getInteractionDetail" && a.args[0] === "i1")!.fails();
  check("nor is it closed when the first one’s details don’t load", closed === 0 && body().includes("The other notes"), closed);

  console.log("an action item in it");
  await draw(sheet("i1"));
  await lastAsked("getInteractionDetail").works(detail("i1", "Old notes"));
  const box = () => all("[role=checkbox]")[0].getAttribute("aria-checked");
  await press(all("[role=checkbox]")[0]);
  check("is checked at once", box() === "true");
  await lastAsked().fails();
  check("…unchecked when that didn’t save", box() === "false");
  await tryAgain();
  check("…checked again at once by Try again", box() === "true" && JSON.stringify(lastAsked().args) === JSON.stringify(["a1", "done"]), box());
  await lastAsked().works();
  check("…and stays so", box() === "true" && gone.length === 1);
}

async function shownAtOnce() {
  console.log("a next step");
  const { ContactNextSteps } = nodeRequire("../src/components/contacts/contact-next-steps") as typeof import("../src/components/contacts/contact-next-steps");
  await draw(createElement(ContactNextSteps, { items: [{ id: "a1", text: "Send the deck", interactionId: "i1", interactionDate: "2026-12-01", reminderId: null }] }));
  const box = () => all("[role=checkbox]")[0].getAttribute("aria-checked");
  await press(all("[role=checkbox]")[0]);
  check("is checked at once", box() === "true");
  await lastAsked().fails();
  check("…unchecked when that didn’t save", box() === "false");
  await tryAgain();
  check("…and checked again at once by Try again", box() === "true", box());
  await lastAsked().fails();
  check("…until that fails too", box() === "false" && card().view().title === "Still couldn’t update that action item", card().view().title);

  console.log("the constellation pin");
  const { ConstellationPinButton } = nodeRequire("../src/components/contacts/constellation-pin-button") as typeof import("../src/components/contacts/constellation-pin-button");
  await draw(createElement(ConstellationPinButton, { contactId: "c1", pin: null, substantive: false }));
  await press("Add to constellation");
  check("changes at once", body() === "On your constellation", body());
  await lastAsked().fails();
  check("…and back when that didn’t save", body() === "Add to constellation", body());
  await tryAgain();
  check("…and again by Try again", body() === "On your constellation" && JSON.stringify(lastAsked().args) === JSON.stringify(["c1", "in"]), body());
  await lastAsked().works();
  check("…for good", body() === "On your constellation");

  console.log("keeping in touch");
  const { ContactFollowUpSection } = nodeRequire("../src/components/contacts/contact-follow-up-section") as typeof import("../src/components/contacts/contact-follow-up-section");
  const { KEEP_IN_TOUCH_PRESETS: presets } = nodeRequire("../src/lib/keep-in-touch") as typeof import("../src/lib/keep-in-touch");
  const [one, two] = presets;
  const pressed = () => all("[aria-pressed=true]").map((b) => b.textContent).join();
  const every = (days: number | null) => createElement(ContactFollowUpSection, { contactId: "c1", keepInTouchDays: days, details: { email: false, linkedin: false, sms: false } as never });
  await draw(every(14));
  check("an interval none of the four stands for is said in words", body().includes("Every 14 days") && !body().includes("Not set") && pressed() === "", body());
  await draw(every(two.days));
  check("one of the four is only lit", pressed() === two.label && !/Not set|Every \d/.test(body()), body());
  await draw(every(null));
  check("and none is “Not set”", body().includes("Not set") && pressed() === "", body());
  await press(one.label);
  check("changes at once", pressed() === one.label, pressed());
  await lastAsked().fails();
  check("…and back when that didn’t save", pressed() === "", pressed());
  await tryAgain();
  check("…and again by Try again", pressed() === one.label && JSON.stringify(lastAsked().args) === JSON.stringify(["c1", one.days]), pressed());
  const older = lastAsked();
  await press(two.label);
  const newer = lastAsked();
  check("a newer choice shows at once, and the older card goes", pressed() === two.label && gone.length === 1 && newer !== older, pressed());
  await older.fails();
  check("…and the older try failing doesn’t undo it", pressed() === two.label, pressed());
  await newer.fails();
  check("…while its own failing puts back what was saved, not what was only tried", pressed() === "", pressed());
  await tryAgain();
  await lastAsked().works({ keepInTouchDays: two.days });
  check("then it saves, and says so", pressed() === two.label && said().join() === `Keeping in touch — every ${two.days} days` && refreshes === 1, said());
}

async function theRest() {
  console.log("what kind of relationship it is");
  const { ContactProfileOverview } = nodeRequire("../src/components/contacts/contact-profile-overview") as typeof import("../src/components/contacts/contact-profile-overview");
  const overview = createElement(ContactProfileOverview, {
    contactId: "c1", aiSummary: null, keyFacts: [], sharedInterests: [], industry: null, closeness: { strength: 0.5 } as never, lastTouchAt: null,
    hasLoggedInteraction: false, frequencyLabel: "", howMetSummary: null, relationship: { origin: null, kind: "mentor", overlaps: [] } as never, isRated: false,
  });
  await draw(overview);
  await press("Not right?");
  await lastAsked().fails();
  await tryAgain();
  await lastAsked().works({ ok: true });
  check("Try again removes it, says so and refreshes", said().join() === "Removed — Orbit won’t suggest it again" && refreshes === 1, said());
  await draw(overview);
  await press("Not right?");
  await lastAsked().works({ ok: false });
  check("one the server turned down is one card, with no Try again", popups.length === 1 && card().view().title === "Couldn’t remove that" && card().view().button?.kind === "tell", popups.length);

  console.log("a reminder marked done from its card");
  const { ReminderDoneSnooze } = nodeRequire("../src/components/reminders/reminder-done-snooze") as typeof import("../src/components/reminders/reminder-done-snooze");
  const tour = nodeRequire("../src/lib/tour/tour-events") as typeof import("../src/lib/tour/tour-events");
  let heard = 0;
  const Tour = () => { heard = tour.useTourEvents().seq; return null; };
  await draw(createElement(Fragment, null, createElement(Tour), createElement(ReminderDoneSnooze, { id: "r1" })));
  await press("Mark done");
  await lastAsked().fails();
  check("the tour doesn’t hear of a failure", heard === 0, heard);
  await tryAgain();
  await lastAsked().works(null);
  check("…but does when Try again works", heard === 1, heard);
  check("…and the page is refreshed", said().join() === "Marked done" && refreshes === 1, said());
}

async function order() {
  console.log("the order of a day’s interactions");
  let reorder!: (direction: -1 | 1) => void;
  plant("../src/components/contacts/interaction-detail-sheet-lazy", {
    preloadInteractionDetailSheet() {},
    InteractionDetailSheetLazy: (props: { onReorder: typeof reorder }) => { reorder = props.onReorder; return null; },
  });
  plant("../src/components/contacts/log-interaction-sheet-lazy", { preloadLogInteractionSheet() {}, LogInteractionSheetLazy: () => null });
  const { ContactTimeline } = nodeRequire("../src/components/contacts/contact-timeline") as typeof import("../src/components/contacts/contact-timeline");
  const row = (id: string, sameDayOrder: number, day = "2026-12-01") => ({ id, interactionType: "note", interactionDate: `${day}T12:00:00.000Z`, sameDayOrder, notesPreview: `Notes ${id}`, aiSummary: null });
  const interactions = [row("i3", 0, "2026-12-02"), row("i4", 1, "2026-12-02"), row("i1", 0), row("i2", 1)];
  const timeline = createElement(ContactTimeline, { contactId: "c1", contactName: "Ada", interactions, openActionItems: [], hasApiKey: false });
  const moveDown = async (id: string) => {
    await press(all(`[data-interaction-id="${id}"]`)[0]);
    reorder(1);
    await wait();
    return lastAsked("reorderSameDayInteractions");
  };
  await draw(timeline);
  await (await moveDown("i1")).fails();
  await tryAgain();
  const sent = asked.filter((a) => a.action === "reorderSameDayInteractions").map((a) => JSON.stringify(a.args));
  check("Try again sends the same order", sent.length === 2 && sent[0] === sent[1] && sent[1].includes('["i2","i1"]'), sent);

  await draw(timeline);
  const first = await moveDown("i1");
  const second = await moveDown("i3");
  check("two days are two saves", first !== second && first.args[1] === "2026-12-01" && second.args[1] === "2026-12-02", [first.args, second.args]);
  await first.fails();
  check("the first failing late still shows its card", popups.length === 1 && card().view().button?.kind === "retry", popups.length);
  await second.fails();
  check("…which the second failing leaves up", popups.length === 2 && popups[0].id !== popups[1].id && !gone.includes(popups[0].id), [popups.map((p) => p.id), gone]);
}

async function reminderChangedElsewhere() {
  console.log("a snooze with Try again up, and the same reminder changed elsewhere");
  plant("../src/actions/note-batches", actions("deleteNoteBatch", "dismissNoteReminder", "undoNoteBatch"));
  // The list reads itself again after a moment, which is no change of anyone's.
  plant("../src/actions/capture", { ...actions("parseBulkCaptureNotes", "confirmBulkCapture"), listCaptureHistory: () => new Promise(() => {}) });
  plant("../src/actions/capture-jobs", actions("discardCaptureBatch", "discardCaptureJob"));
  plant("../src/actions/settings", actions("saveThemePreference"));
  plant("../src/components/ui/dropdown-menu", {
    DropdownMenu: Part, DropdownMenuContent: Part, DropdownMenuSeparator: () => null, DropdownMenuTrigger: () => null,
    DropdownMenuItem: ({ onClick, children }: { onClick?: () => void; children?: ReactNode }) => createElement("button", { type: "button", onClick }, children),
  });
  plant("../src/components/ui/confirm-dialog", {
    ConfirmDialog: ({ open, onConfirm }: { open: boolean; onConfirm: () => void }) => (open ? createElement("button", { type: "button", onClick: onConfirm }, "Yes, delete") : null),
  });
  plant("../src/components/composer/mention-composer", {
    FIELD_BARE: "", FIELD_SHELL: "",
    MentionComposer: ({ value, onValueChange }: { value: string; onValueChange: (value: string) => void }) =>
      createElement("textarea", { value, onChange: (e: { target: { value: string } }) => onValueChange(e.target.value) }),
  });
  const { runToastAction } = nodeRequire("../src/lib/toast") as typeof import("../src/lib/toast");
  const failedSnooze = async () => {
    void runToastAction({ run: server("snooze"), success: "Snoozed", failure: "Couldn’t snooze that — try again?", offline: { kind: "reminder.snooze", args: ["r1", 7], subject: "r1" } });
    await wait();
    await lastAsked("snooze").fails();
    gone.length = 0;
    return popups.at(-1)!.id;
  };
  /** The change has been asked for and not answered, so its card must have gone by now. */
  const wentBefore = (what: string, card: string | number, asks: string) =>
    check(`${what}: the snooze’s card goes first`, gone.includes(card) && lastAsked().action === asks, { gone, asked: asked.map((a) => a.action) });

  const { NoteBatchResultView } = nodeRequire("../src/components/capture/note-batch-result") as typeof import("../src/components/capture/note-batch-result");
  await draw(createElement(NoteBatchResultView, {
    batchId: "b1", status: "saved", anchorIso: "2026-12-30", anchorBasis: "note", reminderStatus: { r1: "pending" }, reminderDetails: {}, contactNames: {}, contactAvatars: {},
    result: {
      participants: [], mentions: [], unresolvedMentions: [], actionItems: [], skipped: { relative: 0, unverifiable: 0, past: 0, duplicate: 0 },
      reminders: [{ id: "r1", contactId: null, title: "Call Ada", dueIso: "2027-01-02", dateBasis: "absolute", rawDatePhrase: null, sourceExcerpt: null }],
    },
  }));
  let snooze = await failedSnooze();
  await press("Undo this batch");
  wentBefore("undoing a saved note", snooze, "undoNoteBatch");
  await lastAsked().fails();
  snooze = await failedSnooze();
  await press("Dismiss");
  wentBefore("dismissing a note’s reminder", snooze, "dismissNoteReminder");
  await lastAsked().fails();
  snooze = await failedSnooze();
  await press("Delete capture");
  await press("Yes, delete");
  wentBefore("deleting a saved note", snooze, "deleteNoteBatch");

  const { CaptureHistoryList } = nodeRequire("../src/components/capture/capture-history-list") as typeof import("../src/components/capture/capture-history-list");
  const capture: import("../src/lib/capture-history").CaptureHistoryItem = {
    id: "b1", createdAt: "2026-12-30T09:00:00.000Z", status: "saved", entryPoint: "capture", kinds: [], method: "notes", title: "Coffee with Ada", names: [], people: [],
    summary: null, nextSteps: null, excerpt: "", peopleCount: 1, reminderCount: 1, photoCount: 0, thumbnailIds: [],
  };
  await draw(createElement(CaptureHistoryList, { initial: { items: [capture], pending: [], nextCursor: null } }));
  snooze = await failedSnooze();
  await press(all("[aria-label^=Delete]")[0]);
  await press("Yes, delete");
  wentBefore("deleting one from the list", snooze, "deleteNoteBatch");

  const { LogInteractionSheet } = nodeRequire("../src/components/contacts/log-interaction-sheet") as typeof import("../src/components/contacts/log-interaction-sheet");
  await draw(createElement(LogInteractionSheet, { contactId: "c1", contactName: "Ada", hasApiKey: true, open: true, onOpenChange() {} }));
  await type("textarea", "Call back on Friday");
  await press("Log interaction");
  await lastAsked("parseBulkCaptureNotes").works({ ok: true, items: [{ key: "k", parsed: { name: "Ada" }, duplicates: [{ id: "c1" }], notes: "Call back on Friday" }] });
  await lastAsked("confirmBulkCapture").works({ batchId: "b1", remindersCreated: 1 });
  const logged = popups.findLast((p) => p.action?.label === "Undo");
  snooze = await failedSnooze();
  logged!.action!.onClick();
  await wait();
  wentBefore("undoing a logged note", snooze, "undoNoteBatch");

  // The voice call, with a stand-in for the provider's end of it.
  type Events = import("../src/lib/voice/contracts").VoiceAgentEvents;
  let call!: Events;
  plant("next/dynamic", { __esModule: true, default: () => ({ events }: { events: Events }) => { call = events; return null; } });
  Object.defineProperty(globalThis, "navigator", { value: { onLine: true, mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } }, configurable: true });
  const proposal = { messageId: "m1", action: { id: "a1", status: "proposed", preview: "Mark “Call Ada” done", args: { tool: "complete_reminder" } } };
  const answers: Record<string, unknown> = {
    start: { sessionId: "s1", threadId: "t1", expiresAt: new Date(Date.now() + 3_600_000).toISOString(), credentials: { provider: "deepgram" } },
    tool: { result: "Waiting for a yes", proposal },
  };
  g.fetch = async (_url: string, init?: { body?: string }) => {
    const { action } = JSON.parse(init?.body ?? "{}") as { action?: string };
    if (action === "confirm") return Response.json(await server("confirm")());
    return Response.json(answers[action ?? ""] ?? {});
  };
  const { VoiceEngine } = nodeRequire("../src/components/chat/voice/voice-engine") as typeof import("../src/components/chat/voice/voice-engine");
  await draw(createElement(VoiceEngine, { state: { enabled: true, provider: "deepgram", fallbackProvider: null, revision: null }, threadId: "t1", onClose: async () => {} }));
  await wait();
  let line = "";
  call.onReady({ say: (text: string) => { line = text; }, disconnect() {}, setMuted() {}, getLevels: () => ({ input: 0, output: 0 }) });
  await call.onTool("complete_reminder", {});
  call.onMessage("ai", line);
  call.onMode("speaking");
  call.onMode("listening");
  snooze = await failedSnooze();
  call.onUserStarted?.();
  call.onMessage("user", "Yes");
  await wait();
  wentBefore("a spoken yes", snooze, "confirm");
}

async function popover() {
  console.log("a press on the card while a popover is open");
  type Details = { reason: string; event: { target?: unknown; relatedTarget?: unknown }; cancel: () => void };
  let change!: (open: boolean, details: Details) => void;
  plant("@base-ui/react/popover", {
    Popover: { Root: (props: { onOpenChange: typeof change }) => { change = props.onOpenChange; return null; } },
  });
  // The real one this time: the stand-in is only for the parts above.
  const path = nodeRequire.resolve("../src/components/ui/popover");
  delete nodeRequire.cache[path];
  const { Popover } = nodeRequire(path) as typeof import("../src/components/ui/popover");

  const heard: boolean[] = [];
  await draw(createElement(Popover, { onOpenChange: (open: boolean) => { heard.push(open); } }));
  const toaster = page.document.createElement("ol");
  toaster.setAttribute("data-sonner-toaster", "true");
  toaster.innerHTML = "<li><button><span>Try again</span></button></li>";
  main.append(toaster);
  const inCard = toaster.querySelector("span");
  const elsewhere = page.document.createElement("p");
  const closes = (reason: string, event: Details["event"]) => {
    let cancelled = false;
    heard.length = 0;
    change(false, { reason, event, cancel: () => { cancelled = true; } });
    if (cancelled === heard.length > 0) throw new Error(`${reason} was both stopped and passed on, or neither`);
    return !cancelled;
  };
  check("doesn’t close it", !closes("outside-press", { target: inCard }));
  check("nor does the focus going to the card", !closes("focus-out", { target: elsewhere, relatedTarget: inCard }));
  check("a press anywhere else does", closes("outside-press", { target: elsewhere }));
  check("…as does the focus going anywhere else", closes("focus-out", { target: inCard, relatedTarget: elsewhere }));
  check("…or nowhere", closes("focus-out", { target: elsewhere, relatedTarget: null }));
  check("Escape still closes it from the card", closes("escape-key", { target: inCard }));
  heard.length = 0;
  change(true, { reason: "trigger-press", event: { target: inCard }, cancel() {} });
  check("and it still opens", heard.join() === "true", heard);
}

async function run() {
  const { setFeedbackWidgetMounted } = nodeRequire("../src/lib/feedback-events") as typeof import("../src/lib/feedback-events");
  setFeedbackWidgetMounted(true);
  for (const part of [reminderNote, factList, contactName, interaction, shownAtOnce, theRest, order, reminderChangedElsewhere, popover]) {
    // One part that can't go on must not hide the others.
    await part().catch((err) => check(`${part.name} ran to the end`, false, err instanceof Error ? err.message : err));
  }
  unmount();
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}
void run();
