/**
 * Mutations and searches render the page once, not twice (LATENCY_PLAN SRV-1, CLI-3), and the
 * one render they keep is guaranteed by the server side.
 *
 * A Server Action that calls `revalidatePath` for the page on screen returns that page's fresh
 * render in its own response. Following it with `router.refresh()` rendered the whole route a
 * second time. Measured with `latency/renders.mjs`: 2 → 1 renders per contacts search and
 * 1 → 0 extra renders per logged interaction, with the timeline still showing the new entry.
 *
 * Removing the client refresh is only safe while the action keeps revalidating the page the
 * component lives on, so this pins both halves:
 *   - the client no longer refreshes in those places;
 *   - the server still revalidates `/contacts/{id}` in `logInteractionForUser`,
 *     `confirmBulkCapture` and `updateContactForUser`, and `/reminders` and `/dashboard` in
 *     every reminder action those pages call, the Undo inverses included, and `/settings` in the
 *     goal, target company, school and delete-data actions.
 * If a revalidate is ever removed, this fails and says which refresh has to come back.
 *
 * Pure (reads source). Run: npx tsx scripts/smoke-no-double-render.ts
 */
import { readFileSync } from "node:fs";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

/** Source with comments removed, so prose that mentions `router.refresh()` is not a call. */
const read = (p: string) =>
  readFileSync(p, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
/** The body of `function name(` / `async function name(` up to the next function declaration. */
function fnBody(src: string, name: string): string {
  const start = src.search(new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`));
  if (start < 0) return "";
  const rest = src.slice(start + 1);
  const next = rest.search(/\n\s*(?:export\s+)?(?:async\s+)?function\s+\w+\s*\(/);
  return next < 0 ? rest : rest.slice(0, next);
}
/** The values (not types) a component imports from an actions module: the actions it can call. */
function actionsFrom(src: string, module: string): string[] {
  const names = src.match(new RegExp(`import \\{([^}]*)\\} from "${module}"`))?.[1] ?? "";
  return names.split(",").map((n) => n.trim()).filter((n) => n && !n.startsWith("type "));
}
/** A direct `router.refresh()`, or one handed to `runToastAction` as its `refresh` option. */
const REFRESHES = /router\.refresh\(|\brefresh:/;

const REMINDERS_STAGE = "src/components/reminders/reminders-stage.tsx";
const DASHBOARD_REMINDER_BUTTONS = [
  "src/components/reminders/reminder-done-snooze.tsx",
  "src/components/dashboard/generate-follow-ups-button.tsx",
];
/** Each settings component, the actions module it saves through, and what revalidates there. */
const SETTINGS_SAVES = [
  { path: "src/components/settings/goals-settings.tsx", module: "goals", revalidates: /^\s*revalidateGoalPaths\(\)/m },
  { path: "src/components/settings/target-companies-settings.tsx", module: "target-companies", revalidates: /^\s*revalidatePath\("\/settings"\)/m },
  { path: "src/components/settings/delete-data-dialog.tsx", module: "settings", revalidates: /^\s*revalidatePath\("\/settings"\)/m },
];
/**
 * Wave 3: everything else that refreshed after a revalidating action. `keeps` is how many
 * refreshes the file still needs, for paths where nothing was re-rendered. `reads` are actions it
 * imports that change nothing.
 */
const NO_REFRESH: { path: string; module: string; keeps?: number; reads?: string[] }[] = [
  { path: "src/components/reminders/reminder-form-dialog.tsx", module: "reminders" },
  { path: "src/components/reminders/reminder-card.tsx", module: "reminders", reads: ["draftFollowUpResponse"] },
  { path: "src/components/dashboard/suggestion-row.tsx", module: "reminders" },
  { path: "src/components/follow-up/easy-follow-up.tsx", module: "reminders" },
  { path: "src/components/contacts/contact-follow-up-section.tsx", module: "reminders" },
  { path: "src/components/contacts/contact-reminders-section.tsx", module: "reminders" },
  // Kept: an Undo that found nothing to restore re-rendered nothing.
  { path: "src/components/reminders/suggested-reminders-panel.tsx", module: "suggested-reminders", keeps: 1 },
  // Kept: an Undo that failed.
  { path: "src/components/contacts/contact-opportunities-section.tsx", module: "opportunities", keeps: 1 },
  { path: "src/components/contacts/contact-profile-overview.tsx", module: "contacts" },
  { path: "src/components/contacts/editable-fact-list.tsx", module: "contacts" },
  // Kept: a delete that failed puts the row back and re-reads the list.
  { path: "src/components/contacts/contacts-list.tsx", module: "contacts", keeps: 1, reads: ["listContactsPage"] },
  { path: "src/components/radar/use-recommendation-actions.ts", module: "radar" },
];
/** Actions that leave revalidating to the function they hand the work to, which is checked too. */
const DELEGATES: Record<string, { to: string; file: string }> = {
  moveReminderToList: { to: "updateReminder", file: "src/actions/reminders.ts" },
  clearContactFollowUp: { to: "clearContactFollowUpForUser", file: "src/lib/reminder-writes.ts" },
  setOpportunityStatus: { to: "updateOpportunity", file: "src/actions/opportunities.ts" },
  updateContact: { to: "updateContactForUser", file: "src/lib/contact-writes.ts" },
};
const REVALIDATES = /\brevalidate(?:Path|PathIfRequestScoped|ReminderPaths|Radar)\(|\bafterWrite\(/;

console.log("Client: no second render after a revalidating action...");
{
  const filters = read("src/components/contacts/contacts-filters.tsx");
  const apply = fnBody(filters, "apply");
  check("contacts search navigates with router.replace", /router\.replace\(href\)/.test(apply));
  check("and does not follow it with router.refresh()", !/router\.refresh\(\)/.test(apply));
  check("the contacts page still renders FreshOnArrival (re-reads a cached search URL)", /<RenderStamp\s*\/>/.test(read("src/app/(clerk)/(app)/(main)/contacts/page.tsx")));

  const sheet = read("src/components/contacts/log-interaction-sheet.tsx");
  check("log sheet, plain save: no router.refresh()", !/router\.refresh\(\)/.test(fnBody(sheet, "savePlain")));
  const afterConfirm = sheet.slice(sheet.indexOf("await confirmBulkCapture("), sheet.indexOf("toast.success(", sheet.indexOf("await confirmBulkCapture(")));
  check("log sheet, AI save: no router.refresh() before the toast", afterConfirm.length > 0 && !/router\.refresh\(\)/.test(afterConfirm));

  const form = read("src/components/contacts/contact-form.tsx");
  check(
    "contact form refreshes only for a create that stays on the page",
    /if \(!contactId && !redirectOnSuccess\) router\.refresh\(\);/.test(form) && (form.match(/router\.refresh\(\)/g) ?? []).length === 1
  );

  // Wave 2: every removed refresh below is paired with a server revalidatePath check.
  for (const [label, file] of [
    ["constellation pin button: no router.refresh()", "src/components/contacts/constellation-pin-button.tsx"],
    ["contact brief card: no router.refresh()", "src/components/contacts/contact-brief-card.tsx"],
    ["contact next steps: no router.refresh()", "src/components/contacts/contact-next-steps.tsx"],
    ["contact timeline: no router.refresh()", "src/components/contacts/contact-timeline.tsx"],
    ["delete contact button: no router.refresh() after router.push", "src/components/contacts/delete-contact-button.tsx"],
    ["duplicate review list: no router.refresh()", "src/components/contacts/duplicate-review-list.tsx"],
    ["interaction detail sheet: no router.refresh()", "src/components/contacts/interaction-detail-sheet.tsx"],
  ] as const) {
    check(label, !/router\.refresh\(\)/.test(read(file)));
  }
  // A failed or queued-offline action re-rendered nothing, and a bulk one can fail after some
  // rows changed, so there the full refresh stays.
  const stage = read(REMINDERS_STAGE);
  for (const name of ["doneOne", "reopenOne", "snoozeOne", "deleteOne", "runBulk", "snoozeBacklog"]) {
    const body = fnBody(stage, name);
    check(`reminders page, ${name}: after a success or an Undo, only the counts are re-read`, /\brefresh: refreshCounts,/.test(body));
    check(
      `reminders page, ${name}: the page is re-read only when the action did not go through`,
      /if \(res === undefined\) resync\(\);/.test(body) &&
        (body.match(/\bresync\(\)/g) ?? []).length === 1 &&
        !/router\.refresh\(|\brefresh\(\)/.test(body)
    );
  }
  const counts = fnBody(stage, "refreshCounts");
  check("reminders page: refreshCounts reads the pulse and not the page", /refreshPulse\(true\)/.test(counts) && !/router\.refresh\(/.test(counts));
  const resync = fnBody(stage, "resync");
  check("reminders page: resync reads both", /router\.refresh\(\)/.test(resync) && /refreshCounts\(\)/.test(resync));
  for (const path of [...DASHBOARD_REMINDER_BUTTONS, ...SETTINGS_SAVES.map((s) => s.path)]) {
    check(`${path}: no refresh after its action`, !REFRESHES.test(read(path)));
  }
  for (const { path, keeps = 0 } of NO_REFRESH) {
    const n = (read(path).match(/router\.refresh\(|\brefresh:/g) ?? []).length;
    check(`${path}: ${keeps ? "refreshes only where nothing was re-rendered" : "no refresh after its actions"}`, n === keeps, `${n} refreshes, ${keeps} expected`);
  }
}

console.log("\nServer: the actions still revalidate the page those components live on...");
{
  const writes = read("src/lib/contact-writes.ts");
  check(
    "logInteractionForUser revalidates /contacts/{id} (else restore the log sheet's refresh)",
    /revalidatePath\(`\/contacts\/\$\{input\.contactId\}`\)/.test(fnBody(writes, "logInteractionForUser"))
  );
  check(
    "updateContactForUser revalidates /contacts/{id} (else restore the contact form's refresh)",
    /revalidatePath\(`\/contacts\/\$\{id\}`\)/.test(fnBody(writes, "updateContactForUser"))
  );
  check(
    "deleteInteractionForUser revalidates /contacts/{id} (else restore interaction sheet's refresh)",
    /revalidatePath\(`\/contacts\/\$\{contactId\}`\)/.test(fnBody(writes, "deleteInteractionForUser"))
  );
  const contactsActions = read("src/actions/contacts.ts");
  check(
    "deleteContact revalidates /contacts (else restore delete button's refresh)",
    /revalidatePath\("\/contacts"\)/.test(fnBody(contactsActions, "deleteContact"))
  );
  check(
    "setConstellationPin revalidates /contacts/{id} (else restore pin button's refresh)",
    /revalidatePath\(`\/contacts\/\$\{contactId\}`\)/.test(fnBody(contactsActions, "setConstellationPin"))
  );
  check(
    "regenerateContactSummary revalidates /contacts/{id} (else restore brief card's refresh)",
    /revalidatePath\(`\/contacts\/\$\{contactId\}`\)/.test(fnBody(contactsActions, "regenerateContactSummary"))
  );
  check(
    "reorderSameDayInteractions revalidates /contacts/{id} (else restore timeline's refresh)",
    /revalidatePath\(`\/contacts\/\$\{contactId\}`\)/.test(fnBody(contactsActions, "reorderSameDayInteractions"))
  );
  check(
    "updateInteraction revalidates /contacts/{id} (else restore interaction sheet's refresh)",
    /revalidatePath\(`\/contacts\/\$\{existing\.contactId\}`\)/.test(fnBody(contactsActions, "updateInteraction"))
  );
  check(
    "resummarizeInteraction revalidates /contacts/{id} (else restore interaction sheet's refresh)",
    /revalidatePath\(`\/contacts\/\$\{existing\.contactId\}`\)/.test(fnBody(contactsActions, "resummarizeInteraction"))
  );
  const itemActions = read("src/actions/action-items.ts");
  check(
    "setActionItemStatus revalidates /contacts/{id} (else restore next steps' refresh)",
    /revalidatePath\(`\/contacts\/\$\{row\.contactId\}`\)/.test(fnBody(itemActions, "setActionItemStatus"))
  );
  const dupActions = read("src/actions/duplicates.ts");
  check(
    "revalidateContactSurfaces revalidates /contacts/duplicates (else restore duplicate review's refresh)",
    /revalidatePath\("\/contacts\/duplicates"\)/.test(fnBody(dupActions, "revalidateContactSurfaces"))
  );
  check(
    "mergeDuplicatePair calls revalidateContactSurfaces",
    /revalidateContactSurfaces\(\)/.test(fnBody(dupActions, "mergeDuplicatePair"))
  );
  check(
    "undoMerge calls revalidateContactSurfaces",
    /revalidateContactSurfaces\(\)/.test(fnBody(dupActions, "undoMerge"))
  );
  check(
    "dismissDuplicatePair revalidates /contacts/duplicates",
    /revalidatePath\("\/contacts\/duplicates"\)/.test(fnBody(dupActions, "dismissDuplicatePair"))
  );
  const capture = read("src/actions/capture.ts");
  check(
    "confirmBulkCapture revalidates every saved contact's page (else restore the AI save's refresh)",
    /for \(const id of out\.contactIds\) revalidatePath\(`\/contacts\/\$\{id\}`\)/.test(fnBody(capture, "confirmBulkCapture"))
  );

  const paths = fnBody(read("src/lib/reminder-paths.ts"), "revalidateReminderPaths");
  check("revalidateReminderPaths covers /reminders and /dashboard", /"\/reminders"/.test(paths) && /"\/dashboard"/.test(paths));
  const reminders = read("src/actions/reminders.ts");
  for (const path of [REMINDERS_STAGE, ...DASHBOARD_REMINDER_BUTTONS]) {
    // Read from the component, so one that starts calling another action is held to this too.
    const called = actionsFrom(read(path), "@/actions/reminders").filter((n) => n !== "loadRemindersPage");
    check(`${path}: its reminder actions are found`, called.length > 0);
    for (const name of called) {
      // This inverse replays its batches through the bulk one, which revalidates.
      const revalidates = name === "undoSnoozeOverdueFromNotes" ? /\bundoBulkReminderAction\(/ : /^\s*revalidateReminderPaths\(/m;
      check(`${name} revalidates (else restore the refresh in ${path})`, revalidates.test(fnBody(reminders, name)));
    }
  }

  check("revalidateGoalPaths covers /settings", /"\/settings"/.test(fnBody(read("src/actions/goals.ts"), "revalidateGoalPaths")));
  for (const { path, module, revalidates } of SETTINGS_SAVES) {
    const actions = read(`src/actions/${module}.ts`);
    const called = actionsFrom(read(path), `@/actions/${module}`).filter((n) => n !== "getDeletableDataFootprint");
    check(`${path}: its actions are found`, called.length > 0);
    for (const name of called) {
      check(`${name} revalidates /settings (else restore the refresh in ${path})`, revalidates.test(fnBody(actions, name)));
    }
  }

  for (const { path, module, reads = [] } of NO_REFRESH) {
    const file = `src/actions/${module}.ts`;
    const called = actionsFrom(read(path), `@/actions/${module}`).filter((n) => !reads.includes(n));
    check(`${path}: its actions are found`, called.length > 0);
    for (const name of called) {
      const body = fnBody(read(file), name);
      const via = DELEGATES[name];
      const ok = via
        ? body.includes(`${via.to}(`) && REVALIDATES.test(fnBody(read(via.file), via.to))
        : REVALIDATES.test(body);
      check(`${name} revalidates (else restore the refresh in ${path})`, ok);
    }
  }
}

console.log(failures === 0 ? "\nAll double-render checks passed." : `\n${failures} check(s) FAILED.`);
if (failures) process.exit(1);
