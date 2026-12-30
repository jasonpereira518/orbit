/**
 * What the done card says. The arithmetic has to agree with the history chips and the People
 * list — they disagreed once already (the engine counts a merged person under two counters),
 * and a third place to get it wrong is exactly how that comes back.
 *
 * Run: npx tsx scripts/smoke-import-finish.ts
 */
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  countingHeadline,
  finishCopy,
  finishPartFromImport,
  foldPreviews,
  importUndoable,
  mergeFinishSummaries,
  undoDismissLabel,
  type FinishSummary,
} from "../src/lib/imports/import-finish";
import { importIdsFrom, isImportId } from "../src/lib/imports/import-ids";
import type { UndoPreview } from "../src/lib/imports/import-undo";
import { IMPORT_COPY, nothingLoggedMessage } from "../src/lib/imports/import-copy";
import {
  ImportFinishCard,
  UndoDialogBody,
} from "../src/components/imports/import-finish-card";
import { Dialog } from "../src/components/ui/dialog";
import { SCENE_HEIGHT } from "../src/lib/imports/finish-scene-geometry";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

const base: FinishSummary = {
  importIds: ["i1"],
  added: 19,
  existing: 6,
  meetingsLogged: 0,
  sources: ["Connections.csv"],
};

const normal = finishCopy(base);
check("counts the new people", normal.headline.includes("19"));
check("names the ones already here", (normal.detail ?? "").includes("6"));
check("the button goes to this import's people", "href" in normal.action && normal.action.href === "/contacts?importId=i1");
check("the button names the number", normal.action.label.includes("19"));
// The list the button opens holds the people the run ADDED and nobody it matched, so the label
// says "new" — the spec's own word, and the one that keeps the promise the right size.
check("…and says they are new", normal.action.label === "Meet your 19 new people", normal.action.label);

const one = finishCopy({ ...base, added: 1, existing: 0 });
check("one person reads as a person", one.headline.includes("1 person") && !one.headline.includes("1 people"));
check("nobody already here means no second line", one.detail === null);
check("one new person reads as one", one.action.label === "Meet your 1 new person", one.action.label);

const nobodyNew = finishCopy({ ...base, added: 0, existing: 25 });
check("nobody new is not a lie", !nobodyNew.headline.includes("0 people"));
check("…and the button changes", "kind" in nobodyNew.action && nobodyNew.action.kind === "detail");

const calendar = finishCopy({ ...base, added: 0, existing: 0, meetingsLogged: 38, sources: ["work.ics"] });
check("a calendar import reports meetings", calendar.headline.includes("38"));
check("…and does not claim people", !calendar.headline.includes("0"));

check(
  "nobody on the invites: said so, never 'already in your orbit'",
  nothingLoggedMessage({ totalRows: 12, contactsUpdated: 0 }) === "No meetings logged — nobody on those invites is in your contacts yet",
  nothingLoggedMessage({ totalRows: 12, contactsUpdated: 0 })
);
check(
  "no guests at all in the file",
  nothingLoggedMessage({ totalRows: 0, contactsUpdated: 0 }) === "No meetings logged — none of the events in that file has a guest list",
  nothingLoggedMessage({ totalRows: 0, contactsUpdated: 0 })
);
check(
  "the same file again is already here",
  nothingLoggedMessage({ totalRows: 12, contactsUpdated: 3 }) === "Nothing new to log — those meetings were already in your orbit",
  nothingLoggedMessage({ totalRows: 12, contactsUpdated: 3 })
);

const several = finishCopy({ ...base, sources: ["Connections.csv", "messages.csv"] });
check("several files are named", (several.detail ?? "").includes("Connections.csv") && (several.detail ?? "").includes("messages.csv"));
const three = finishCopy({ ...base, sources: ["a.csv", "b.csv", "c.vcf"] });
check(
  "three files read as a list",
  (three.detail ?? "").endsWith("From a.csv, b.csv and c.vcf"),
  String(three.detail),
);

const oneAlreadyHere = finishCopy({ ...base, added: 4, existing: 1 });
check(
  "one person already here takes a singular verb",
  (oneAlreadyHere.detail ?? "").startsWith("1 person was already in your orbit"),
  String(oneAlreadyHere.detail),
);
check(
  "…and several still take the plural",
  (normal.detail ?? "").startsWith("6 people were already in your orbit"),
  String(normal.detail),
);

/**
 * One drop is one card.
 *
 * Each file in a queued run writes its own `imports` row, so the card's arithmetic is a sum
 * over those rows and not a reading of any one of them. This is also the guard against the
 * card speaking for a run it had nothing to do with: a run that finished no imports has no
 * summary at all, so there is nothing to render.
 */
console.log("A run of several files is one summary");
const connections: FinishSummary = {
  importIds: ["a"],
  added: 19,
  existing: 6,
  meetingsLogged: 0,
  sources: ["Connections.csv"],
};
const messages: FinishSummary = {
  importIds: ["b"],
  added: 4,
  existing: 11,
  meetingsLogged: 38,
  sources: ["messages.csv"],
};
const run = mergeFinishSummaries([connections, messages]);
check("nothing finished means no card at all", mergeFinishSummaries([]) === null);
check("the people add up", run?.added === 23 && run?.existing === 17);
check("so do the meetings", run?.meetingsLogged === 38);
check("every import in the run is carried", run?.importIds.join(",") === "a,b");
check("both files are named", run?.sources.join("|") === "Connections.csv|messages.csv");
check("a single file is still just itself", mergeFinishSummaries([connections])?.importIds.join(",") === "a");

const runCopy = finishCopy(run!);
check("the run's button counts everyone it added", runCopy.action.label.includes("23"));
check(
  "…and points at every import in it",
  "href" in runCopy.action && runCopy.action.href === "/contacts?importId=a,b",
);
check("…and the detail names both files", (runCopy.detail ?? "").includes("Connections.csv") && (runCopy.detail ?? "").includes("messages.csv"));

const halfDone = mergeFinishSummaries([connections], "Your LinkedIn messages didn’t finish");
check("a step that didn’t land leads the card", halfDone?.unfinished === "Your LinkedIn messages didn’t finish");

const partial = finishCopy({ ...base, unfinished: "LinkedIn messages didn’t finish" });
check("an unfinished step leads", partial.headline.includes("didn’t finish"));
check("…and still offers the people that landed", "href" in partial.action);

/**
 * What the run could not bring in.
 *
 * A step can finish and still leave people behind: the plan's contact cap refuses the tail of
 * a big import (`blockedByPlan`, an upgrade rather than a fault), and chunk narrowing drops rows
 * the database refused (`failedRows` — the runner's own comment calls its completion line "the
 * only place a user is told"). The done card replaced that line, so the card has to say both.
 */
console.log("What the run could not bring in is on the card");
const capped = finishCopy({ ...base, blockedByPlan: 40 });
check(
  "the plan cap is named, as a way to upgrade",
  capped.notices.some(
    (n) =>
      n.text === "40 more are waiting on your plan" &&
      n.href === "/settings#settings-plan" &&
      n.tone === "offer",
  ),
  JSON.stringify(capped.notices),
);
const refusedRows = finishCopy({ ...base, failedRows: 3 });
check(
  "rows the database refused are named",
  refusedRows.notices.some((n) => n.text === "3 rows Orbit couldn’t save" && !n.href),
  JSON.stringify(refusedRows.notices),
);
check(
  "one of each reads as one",
  finishCopy({ ...base, blockedByPlan: 1, failedRows: 1 }).notices.map((n) => n.text).join("|") ===
    "1 more is waiting on your plan|1 row Orbit couldn’t save",
);
check("a clean run says neither", normal.notices.length === 0);
const leftBehind = mergeFinishSummaries([
  { ...connections, blockedByPlan: 10, failedRows: 1 },
  { ...messages, failedRows: 2 },
]);
check(
  "they add up across a run",
  leftBehind?.blockedByPlan === 10 && leftBehind?.failedRows === 3,
  JSON.stringify(leftBehind),
);

for (const copy of [normal, one, nobodyNew, calendar, several, partial, capped, refusedRows]) {
  const lines = [copy.headline, copy.detail ?? "", copy.action.label, ...copy.notices.map((n) => n.text)];
  for (const line of lines) {
    check(`house voice: ${line.slice(0, 40)}`, !/\bfailed\b/i.test(line) && !line.endsWith(".") && !line.includes("'") && (line.match(/ — /g) ?? []).length <= 1, line);
  }
}

/**
 * No swarm over bad news (spec §1: "If any step didn't finish… the scene is not drawn").
 *
 * The guard is one ternary in the card, which is exactly the kind of line a later edit
 * reinstates without noticing: a field of people settling into orbit under "your messages
 * didn't finish" is the card celebrating anyway.
 */
console.log("The scene knows when not to play");
const cardHtml = (summary: FinishSummary) =>
  renderToStaticMarkup(
    React.createElement(ImportFinishCard, { summary, avatars: [] }),
  );
check("a clean finish draws the swarm", cardHtml(base).includes("<canvas"));
// The canvas's first paint, before any effect runs. A fixed inline desktop height meant a phone
// painted 180px and then jumped to 120px once the effect measured; the height now comes from
// SCENE_HEIGHT through CSS variables and a breakpoint class, so the first paint is right at
// every width and the numbers still live in one place.
const canvasTag = cardHtml(base).match(/<canvas[^>]*>/)?.[0] ?? "";
check(
  "the scene's first paint takes both heights from SCENE_HEIGHT",
  canvasTag.includes(`--finish-scene-phone:${SCENE_HEIGHT.phone}px`) &&
    canvasTag.includes(`--finish-scene-desktop:${SCENE_HEIGHT.desktop}px`),
  canvasTag,
);
check(
  "…and lets the breakpoint pick, rather than fixing the desktop height inline",
  !/[;"]height:/.test(canvasTag) &&
    canvasTag.includes("h-[var(--finish-scene-phone)]") &&
    canvasTag.includes("sm:h-[var(--finish-scene-desktop)]"),
  canvasTag,
);
check(
  "a step that didn’t finish does not",
  !cardHtml({ ...base, unfinished: "Your LinkedIn messages didn’t finish" }).includes("<canvas"),
);
check(
  "…and says so instead",
  cardHtml({ ...base, unfinished: "Your LinkedIn messages didn’t finish" }).includes(
    "didn’t finish",
  ),
);

/**
 * The announcement lives in the queue card, not here.
 *
 * A `role="status"` node that mounts with its text already inside is the one case screen
 * readers do NOT reliably announce; the queue card keeps an empty region alive across the
 * running → done transition and sets the sentence into it. A second, pre-filled status node
 * on the card itself would be the old bug back, and a double announcement where it did work.
 */
/**
 * The headline counts up as people settle, and the finished sentence is the same function.
 *
 * The card draws the count in pieces so the number can tick between words that stay put; if
 * that ever drifted from `finishCopy`, the card would end on one sentence and the announcer and
 * the history would say another.
 */
console.log("The headline counts, and ends on the same sentence");
check(
  "the counted headline at the final number is finishCopy's",
  countingHeadline(base.added) === finishCopy(base).headline,
  countingHeadline(base.added),
);
check("one person is a person", countingHeadline(1) === "You added 1 person");
const cardWith = (summary: FinishSummary, arrival?: "live" | "settled") =>
  renderToStaticMarkup(
    React.createElement(ImportFinishCard, { summary, avatars: [], arrival }),
  );
const srOnly = (html: string) =>
  [...html.matchAll(/<span class="sr-only">([^<]*)<\/span>/g)].map((m) => m[1]);
const settledCard = cardWith(base);
check(
  "a screen reader hears the finished sentence",
  srOnly(settledCard).includes(finishCopy(base).headline),
  srOnly(settledCard).join(" | "),
);
check(
  "a card someone comes back to already says the whole number",
  />19<\/span> <span>people</.test(settledCard),
);
const liveCard = cardWith(base, "live");
check(
  "a live card starts its count hidden, so it never says 0",
  /aria-hidden="true"[^>]*style="opacity:0"/.test(liveCard) && />0<\/span>/.test(liveCard),
);
check(
  "…while a screen reader still hears the finished sentence",
  srOnly(liveCard).includes(finishCopy(base).headline),
);
check(
  "the number's slot is as wide as the final number",
  liveCard.includes("min-width:2ch"),
);
check(
  "nobody new means no scene, even when people were matched",
  !cardWith({ ...base, added: 0, existing: 6 }).includes("<canvas"),
);

console.log("The card leaves the announcement to the region that outlives it");
check("the card carries no status region of its own", !cardHtml(base).includes('role="status"'));
check(
  "the card links the plan cap",
  cardHtml({ ...base, blockedByPlan: 40 }).includes("/settings#settings-plan") &&
    cardHtml({ ...base, blockedByPlan: 40 }).includes("40 more are waiting on your plan"),
);
check(
  "…and names the refused rows",
  cardHtml({ ...base, failedRows: 3 }).includes("3 rows Orbit couldn’t save"),
);

/**
 * The dialog's secondary button while people are being taken out.
 *
 * "Keep them" there is a lie at the destructive moment: clicking it only hides the dialog while
 * the removal carries on. During removal the button says what it actually does.
 */
console.log("The undo dialog's buttons say what they do");
check(
  "while removing, the button does not offer to keep them",
  undoDismissLabel("removing", true) === IMPORT_COPY.undoDismiss &&
    undoDismissLabel("removing", true) !== IMPORT_COPY.undoCancel,
  undoDismissLabel("removing", true),
);
check("before confirming, it is still the way out", undoDismissLabel("ready", true) === IMPORT_COPY.undoCancel);
check("with nothing to remove, it only closes", undoDismissLabel("ready", false) === IMPORT_COPY.undoClose);
check("while checking, it only closes", undoDismissLabel("checking", false) === IMPORT_COPY.undoClose);

/**
 * The confirmation, rendered.
 *
 * Inside a Dialog root (the title and description read its context) but without the portal,
 * which renders nothing on the server — so this is the dialog's body exactly as a person reads
 * it before the button that deletes people.
 */
type Preview = React.ComponentProps<typeof UndoDialogBody>["preview"];
const confirmation = (
  preview: Preview,
  phase: "checking" | "ready" | "removing" = "ready",
  removedSoFar = 0,
) =>
  renderToStaticMarkup(
    React.createElement(
      Dialog,
      { open: true },
      React.createElement(UndoDialogBody, { preview, phase, removedSoFar }),
    ),
  );
const ready: NonNullable<Preview> = {
  importId: "a",
  withinWindow: true,
  alreadyUndone: false,
  exact: true,
  candidates: [
    { contactId: "k1", name: "Ada Lovelace", removable: false, reason: "edited" },
    { contactId: "r1", name: "Grace Hopper", removable: true },
  ],
  removable: 1,
  keeping: 1,
};
console.log("The confirmation says what undo does not check");
const readyHtml = confirmation(ready);
check("it asks before removing", readyHtml.includes("Remove 1 person?"));
check("it says matched people stay", readyHtml.includes(IMPORT_COPY.undoKeepsMatched));
// The fingerprint covers ten fields and the trace test five kinds of trace. What neither sees —
// a new photo, a closeness rating, how you met — does not keep anyone, and the person is told
// before they choose rather than finding out afterwards.
check(
  "it says what undo does not count as a change",
  readyHtml.includes(IMPORT_COPY.undoUnchecked),
);

/**
 * A run's previews, read as one.
 *
 * The done card's Undo covers every import the run wrote, so the confirmation folds one
 * preview per import into one. The fold decides what the person is told before anything is
 * deleted, and it had no test: a two-file run where one import was undone separately folded
 * to "the 7-day window has closed" — untrue — and hid the other file's valid undo.
 */
console.log("A run's previews, read as one");
const part = (over: Partial<UndoPreview>): UndoPreview => ({
  importId: "x",
  withinWindow: true,
  alreadyUndone: false,
  exact: true,
  candidates: [],
  removable: 0,
  keeping: 0,
  ...over,
});
const live = part({
  importId: "live",
  removable: 2,
  keeping: 1,
  candidates: [
    { contactId: "l-r1", name: "Live Removable", removable: true },
    { contactId: "l-k1", name: "Live Kept", removable: false, reason: "tagged" },
    { contactId: "l-r2", name: "Live Removable Two", removable: true },
  ],
});
const liveInexact = part({
  importId: "live2",
  exact: false,
  removable: 1,
  keeping: 1,
  candidates: [
    { contactId: "m-r1", name: "Other Removable", removable: true },
    { contactId: "m-k1", name: "Other Kept", removable: false, reason: "noted" },
  ],
});
// `previewUndo` reports an undone import as outside the window too: undo is no longer allowed.
const undoneElsewhere = part({
  importId: "gone",
  withinWindow: false,
  alreadyUndone: true,
  keeping: 1,
  candidates: [{ contactId: "g-k1", name: "Stayed Behind", removable: false, reason: "edited" }],
});
const expired = part({
  importId: "old",
  withinWindow: false,
  exact: false,
  removable: 5,
  candidates: Array.from({ length: 5 }, (_, i) => ({
    contactId: `o-r${i}`,
    name: `Old ${i}`,
    removable: true,
  })),
});

check("one import is its own preview", foldPreviews([live]) === live);

const partlyUndone = foldPreviews([live, undoneElsewhere]);
check(
  "one import undone separately does not close the other's window",
  partlyUndone.withinWindow === true && partlyUndone.alreadyUndone === false,
  JSON.stringify({ withinWindow: partlyUndone.withinWindow, alreadyUndone: partlyUndone.alreadyUndone }),
);
check(
  "…and the counts are the ones undo would act on",
  partlyUndone.removable === 2 && partlyUndone.keeping === 1,
  JSON.stringify({ removable: partlyUndone.removable, keeping: partlyUndone.keeping }),
);
const partlyUndoneHtml = confirmation(partlyUndone);
check(
  "…so the confirmation offers it rather than saying the window closed",
  partlyUndoneHtml.includes("Remove 2 people?") &&
    !partlyUndoneHtml.includes(IMPORT_COPY.undoWindowClosed),
);

const partlyExpired = foldPreviews([live, expired]);
check(
  "an expired import does not inflate the number to remove",
  partlyExpired.withinWindow === true && partlyExpired.removable === 2,
  String(partlyExpired.removable),
);
check(
  "…nor put its people in the list",
  !partlyExpired.candidates.some((c) => c.contactId.startsWith("o-")),
);
check(
  "…nor its caveat on people it will not touch",
  partlyExpired.exact === true,
);

const allGone = foldPreviews([undoneElsewhere, { ...undoneElsewhere, importId: "gone2" }]);
check("every import undone reads as undone", allGone.alreadyUndone === true && allGone.withinWindow === false);
const noneLive = foldPreviews([expired, undoneElsewhere]);
check(
  "nothing left inside the window reads as closed, not undone",
  noneLive.withinWindow === false && noneLive.alreadyUndone === false,
);

const mixedExact = foldPreviews([live, liveInexact]);
check(
  "one import that cannot vouch for itself puts the caveat on the whole run",
  mixedExact.exact === false,
);
check(
  "the counts sum across the imports that can still be undone",
  mixedExact.removable === 3 && mixedExact.keeping === 2,
  JSON.stringify({ removable: mixedExact.removable, keeping: mixedExact.keeping }),
);
check(
  "kept people come first across the whole run, in the order the imports ran",
  mixedExact.candidates.map((c) => c.contactId).join(",") === "l-k1,m-k1,l-r1,l-r2,m-r1",
  mixedExact.candidates.map((c) => c.contactId).join(","),
);

/**
 * One `imports` row, as the card's numbers.
 *
 * The mapping used to live inside the "use server" actions file, where nothing could test it —
 * and it read meetings from `interactionsLogged` only, so a calendar import from before the
 * engine (which kept them in `meetingsLogged`) told its card "Nothing new this time".
 */
console.log("An import row, as the card's numbers");
const row = (over: Partial<Parameters<typeof finishPartFromImport>[0]>) =>
  finishPartFromImport({
    id: "r1",
    importType: "calendar_ics",
    fileName: "work.ics",
    contactsCreated: 0,
    contactsUpdated: 0,
    stats: {},
    ...over,
  });
const legacyCalendar = row({ stats: { meetingsLogged: 38 } });
check(
  "a calendar import from before the engine still reports its meetings",
  legacyCalendar.meetingsLogged === 38,
  String(legacyCalendar.meetingsLogged),
);
check("…so its card says so", finishCopy(legacyCalendar).headline === "38 meetings logged", finishCopy(legacyCalendar).headline);
check("an engine-era calendar import reads its own counter", row({ stats: { interactionsLogged: 12 } }).meetingsLogged === 12);
const chatPart = row({ importType: "whatsapp_chat", fileName: "WhatsApp Chat with Maya.zip", stats: { interactionsLogged: 7 } });
check("a chat import's sessions are not meetings", chatPart.meetingsLogged === 0 && chatPart.chatSessionsLogged === 7, JSON.stringify(chatPart));
check("…its card says chat sessions", finishCopy(chatPart).headline === "7 chat sessions logged", finishCopy(chatPart).headline);
check(
  "…one session reads singular",
  finishCopy(row({ importType: "imessage_chat", stats: { interactionsLogged: 1 } })).headline === "1 chat session logged",
);
const chatRun = mergeFinishSummaries([chatPart, row({ importType: "imessage_chat", stats: { interactionsLogged: 3 } })]);
check("a run of chat imports sums its sessions", chatRun?.chatSessionsLogged === 10 && finishCopy(chatRun!).headline === "10 chat sessions logged", JSON.stringify(chatRun));
const people = row({
  importType: "linkedin_connections",
  fileName: null,
  contactsCreated: 19,
  contactsUpdated: 6,
  stats: { blockedByPlan: 40, failedRows: 3 },
});
check("people added and matched come from the engine's counters", people.added === 19 && people.existing === 6);
check("a file with no name is named for its source", people.sources.join() === "LinkedIn connections", people.sources.join());
check("the plan cap and refused rows ride along", people.blockedByPlan === 40 && people.failedRows === 3);
check("the part speaks for exactly its own import", people.importIds.join() === "r1");

/**
 * Ids are checked before they reach a uuid column.
 *
 * `imports.id` and `import_job_rows.import_id` are uuids: a hand-typed or forged id sent
 * straight into a query fails the cast (22P02) and turns a read into an error instead of "no
 * such import". Every action that takes an import id, and the People list's `importId` filter,
 * filters through this one check.
 */
console.log("Import ids are checked before they are queried");
const uuid = "3f2b8a4c-1d2e-4f5a-9b6c-7d8e9f0a1b2c";
check("a uuid is an import id", isImportId(uuid));
check("…in capitals too", isImportId(uuid.toUpperCase()));
check("anything else is not", !isImportId("not-an-id") && !isImportId("") && !isImportId(`${uuid}x`) && !isImportId(42));
check(
  "a list keeps only the usable ids, trimmed, once each, in order",
  importIdsFrom([` ${uuid} `, "nope", uuid, "1; drop table imports"]).join() === uuid,
  importIdsFrom([` ${uuid} `, "nope", uuid, "1; drop table imports"]).join(),
);

/**
 * A Drive import is not undoable.
 *
 * It saves each doc the way Capture saves a note, so none of its rows carry the provenance
 * stamp undo reads, and a doc naming several people keeps only the first on its row. Offering
 * undo would show the wrong people with a caveat that isn't true.
 */
console.log("Undo is only offered where it can act");
check("a Drive import can't be undone", !importUndoable("drive_docs"));
check("…a LinkedIn one can", importUndoable("linkedin_connections"));
const drivePart = row({ id: "d1", importType: "drive_docs", fileName: null, contactsCreated: 3 });
const linkedinPart = row({ id: "l1", importType: "linkedin_connections", contactsCreated: 3 });
check("a Drive import's card says so", drivePart.notUndoable === true);
check("…and a LinkedIn one's doesn't", linkedinPart.notUndoable === undefined);
check(
  "a run of only Drive imports offers no undo",
  mergeFinishSummaries([drivePart])?.notUndoable === true,
);
check(
  "a mixed run keeps its undo",
  mergeFinishSummaries([drivePart, linkedinPart])?.notUndoable === undefined,
);
// The rendered card, not just the flag: the button is the thing that must be gone.
const undoLink = />Undo</;
check("the LinkedIn card draws Undo", undoLink.test(cardHtml(mergeFinishSummaries([linkedinPart])!)));
check("the Drive card doesn't", !undoLink.test(cardHtml(mergeFinishSummaries([drivePart])!)));

if (failures) {
  console.error(`smoke-import-finish: ${failures} failed`);
  process.exit(1);
}
console.log("smoke-import-finish: all checks passed");
process.exit(0);