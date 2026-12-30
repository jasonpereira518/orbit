/**
 * The account-connection Server Actions check their arguments' shape before anything runs
 * (batch 2 of the action input-validation plan). Schemas:
 *   - `src/lib/calendar-subscription-input.ts` — the ICS subscriptions (`src/actions/calendar.ts`);
 *   - `src/lib/cloud-notes/action-input.ts` — the Drive / OneDrive picker (`src/actions/cloud-notes.ts`);
 *   - `src/lib/imports/drive-input.ts` — the Drive import (`src/actions/drive.ts`);
 *   - `src/lib/connectors/action-input.ts` — Gmail, Outlook, Granola and Notion.
 *
 * Every one of the sixteen actions gets malformed calls (an extra key, a wrong type, an oversized
 * value, an unknown purpose / provider / cycle) that must be refused, change no rows, not be
 * reported as a fault, and make NO outbound request: `fetch` is replaced by a recorder, and a
 * refused input must never reach a provider.
 *
 * Positive controls, because a refusal below has to mean the input was judged:
 *   - `updateCalendarSubscription` and `disconnectGmail` / `disconnectOutlook` run end to end
 *     (no provider is called: there is no connection to revoke);
 *   - every other action talks to a provider (Google, Microsoft, Granola, Notion, an ICS feed),
 *     so its well-formed call is only shown to get PAST the schema: it reaches the action's own
 *     next check (no connection, plan, surface or configuration) instead of the input refusal.
 *     `addCalendarSubscription` gets no positive control at all: a well-formed call fetches the
 *     feed through the SSRF guard (a DNS lookup), which a smoke must not do.
 *
 * What "refused" looks like follows each action's own convention:
 *   - `asActionResult` actions return `{ ok: false, error: INVALID_INPUT_MESSAGE }`;
 *   - the throwing ones (`updateCalendarSubscription`, the OAuth starters, the disconnects)
 *     throw it as a `UserFacingError`.
 *
 * Runs as `demo-user` (no Clerk keys), the same way `smoke-action-malformed-input.ts` does. No
 * credential-shaped literals: fake ids are built from repeated characters.
 *
 * Run: npx tsx scripts/smoke-action-input-connectors.ts
 */
import "./smoke/_env";

process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import { createRequire } from "node:module";
import { and, eq, sql } from "drizzle-orm";
import { getDb, rowsOf } from "../src/db";
import { calendarSubscriptions } from "../src/db/schema";
import { INVALID_INPUT_MESSAGE } from "../src/lib/action";
import { addCalendarSubscription, updateCalendarSubscription } from "../src/actions/calendar";
import {
  cloudNoteThumbnails,
  extractCloudNotes,
  listCloudNoteFiles,
  previewCloudNote,
} from "../src/actions/cloud-notes";
import { startDriveImport } from "../src/actions/drive";
import { disconnectGmail, startGmailOAuth, startGmailRecruiterScan } from "../src/actions/gmail";
import { disconnectOutlook, startOutlookOAuth, startOutlookRecruiterScan } from "../src/actions/outlook";
import { queueGranolaCapture } from "../src/actions/granola";
import { queueNotionPage, setNotionDatabase } from "../src/actions/notion";

// Background work (`after()`) is not under test here, and some of it would reach a provider:
// drop it. The real module objects (not ESM namespaces): the app reads the property at call time.
(createRequire(__filename)("next/server") as { after: (fn: () => unknown) => void }).after = () => {};
(createRequire(__filename)("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};

// Every outbound request is recorded and answered with a failure, so nothing leaves the machine.
const fetched: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  fetched.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  throw new TypeError("fetch disabled in this smoke");
}) as typeof fetch;

const USER = "demo-user";
let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) return void console.log(`  ok   ${label}`);
  failures++;
  console.log(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
}

// A fault report is a console.error line; collect them per call. Input refusals are warnings.
const realError = console.error;
const realWarn = console.warn;
let faults: string[] = [];
console.error = (...args: unknown[]) => {
  faults.push(String(args[0]));
};
console.warn = () => {};

/** Every table these actions can write, whole, as one comparable string. */
const TABLES = [
  "calendar_subscriptions",
  "imports",
  "capture_jobs",
  "rate_limit_buckets",
  "account_audit_log",
  "connector_connections",
  "gmail_connections",
  "outlook_connections",
  "cloud_note_files",
  "cloud_note_sources",
] as const;
async function state() {
  const db = await getDb();
  const parts = await Promise.all(
    TABLES.map(async (t) => rowsOf(await db.execute(sql.raw(`select * from ${t} order by 1`))))
  );
  return JSON.stringify(parts);
}

type Outcome = { threw?: unknown; value?: unknown };
async function attempt(call: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { value: await call() };
  } catch (threw) {
    return { threw };
  }
}
const describe = (o: Outcome) => ({
  threw: o.threw instanceof Error ? `${o.threw.name}: ${o.threw.message}` : o.threw,
  value: o.value,
});

const isInvalidThrow = (o: Outcome) => o.threw instanceof Error && o.threw.message === INVALID_INPUT_MESSAGE;
const isInvalidResult = (o: Outcome) => {
  const v = o.value as { ok?: boolean; error?: string } | undefined;
  return o.threw === undefined && v?.ok === false && v.error === INVALID_INPUT_MESSAGE;
};
const CONVENTION = {
  throws: { test: isInvalidThrow, says: `throws "${INVALID_INPUT_MESSAGE}"` },
  result: { test: isInvalidResult, says: `returns { ok: false, error: "${INVALID_INPUT_MESSAGE}" }` },
} as const;

/** One malformed call: refused per the action's convention, writes nothing, reports nothing, fetches nothing. */
async function malformed(label: string, convention: keyof typeof CONVENTION, call: () => Promise<unknown>) {
  const before = await state();
  faults = [];
  fetched.length = 0;
  const outcome = await attempt(call);
  const after = await state();
  const { test, says } = CONVENTION[convention];
  check(`${label}: ${says}`, test(outcome), describe(outcome));
  check(`${label}: changes no rows`, before === after);
  check(`${label}: is not reported as a fault`, faults.length === 0, faults);
  check(`${label}: makes no outbound request`, fetched.length === 0, fetched);
}

/** A well-formed call that must get past the schema: whatever it answers, it is not the input refusal. */
async function passesSchema(label: string, call: () => Promise<unknown>) {
  const outcome = await attempt(call);
  check(`${label}: well-formed input gets past the schema`, !isInvalidThrow(outcome) && !isInvalidResult(outcome), describe(outcome));
  // What it reached instead, so a reader can see the call was judged further on.
  const v = outcome.value as { ok?: boolean; error?: string } | undefined;
  const reached =
    outcome.threw instanceof Error ? outcome.threw.message : v?.ok === false ? v.error : v?.ok === true ? "ok" : "returned";
  console.log(`         → ${String(reached).slice(0, 120)}`);
}

const huge = (n: number) => "x".repeat(n);
/** Shaped like the ids the pickers send; repeated characters, nothing credential-shaped. */
const DOC_ID = "d".repeat(28);
const BATCH = "b".repeat(16);
const NOTION_PAGE = "a".repeat(32);

async function main() {
  const db = await getDb();

  // ── addCalendarSubscription (asActionResult) ──
  await malformed("addCalendarSubscription(extra key)", "result", () =>
    addCalendarSubscription({ icsUrl: "https://calendar.example.com/a.ics", userId: "someone-else" } as never));
  await malformed("addCalendarSubscription(icsUrl: number)", "result", () =>
    addCalendarSubscription({ icsUrl: 42 } as never));
  await malformed("addCalendarSubscription(icsUrl: 10 KB)", "result", () =>
    addCalendarSubscription({ icsUrl: `https://calendar.example.com/${huge(10_000)}` }));
  await malformed("addCalendarSubscription(null)", "result", () => addCalendarSubscription(null as never));
  {
    // The URL is only type-checked here: a non-https link still gets normalizeIcsUrl's own words.
    const before = await state();
    const o = await attempt(() => addCalendarSubscription({ icsUrl: "not a link at all" }));
    const v = o.value as { ok?: boolean; error?: string } | undefined;
    check(
      "addCalendarSubscription(icsUrl: not a link): refused by normalizeIcsUrl, in its own words",
      v?.ok === false && v.error !== INVALID_INPUT_MESSAGE,
      describe(o)
    );
    check("addCalendarSubscription(icsUrl: not a link): changes no rows", before === (await state()));
  }

  // ── updateCalendarSubscription (throws) ──
  const [sub] = await db
    .insert(calendarSubscriptions)
    .values({ userId: USER, icsUrl: "sealed-placeholder", label: "Work", enabled: 1 })
    .returning();
  const updated = await attempt(() => updateCalendarSubscription(sub.id, { enabled: false, label: "Home", selfEmail: null }));
  const [after] = await db
    .select()
    .from(calendarSubscriptions)
    .where(and(eq(calendarSubscriptions.id, sub.id), eq(calendarSubscriptions.userId, USER)));
  check(
    "updateCalendarSubscription: well-formed input saves",
    updated.threw === undefined && after.enabled === 0 && after.label === "Home",
    describe(updated)
  );
  await malformed("updateCalendarSubscription(extra key)", "throws", () =>
    updateCalendarSubscription(sub.id, { enabled: true, userId: "someone-else" } as never));
  await malformed("updateCalendarSubscription(enabled: string)", "throws", () =>
    updateCalendarSubscription(sub.id, { enabled: "yes" } as never));
  await malformed("updateCalendarSubscription(label: 1 MB)", "throws", () =>
    updateCalendarSubscription(sub.id, { label: huge(1_000_000) }));
  await malformed("updateCalendarSubscription(icsUrl: object)", "throws", () =>
    updateCalendarSubscription(sub.id, { icsUrl: { href: "https://x" } } as never));

  // ── listCloudNoteFiles ──
  await passesSchema("listCloudNoteFiles", () => listCloudNoteFiles({ provider: "google", query: "notes" }));
  await malformed("listCloudNoteFiles(provider: unknown)", "result", () =>
    listCloudNoteFiles({ provider: "dropbox" } as never));
  await malformed("listCloudNoteFiles(extra key)", "result", () =>
    listCloudNoteFiles({ provider: "google", token: "t".repeat(40) } as never));
  await malformed("listCloudNoteFiles(query: number)", "result", () =>
    listCloudNoteFiles({ provider: "google", query: 7 } as never));
  await malformed("listCloudNoteFiles(pageToken: 100 KB)", "result", () =>
    listCloudNoteFiles({ provider: "microsoft", pageToken: huge(100_000) }));

  // ── cloudNoteThumbnails ──
  await passesSchema("cloudNoteThumbnails", () =>
    cloudNoteThumbnails({ provider: "google", files: [{ id: DOC_ID, name: "Notes" }] }));
  await malformed("cloudNoteThumbnails(file extra key)", "result", () =>
    cloudNoteThumbnails({ provider: "google", files: [{ id: DOC_ID, name: "Notes", url: "https://x" }] } as never));
  await malformed("cloudNoteThumbnails(files: object)", "result", () =>
    cloudNoteThumbnails({ provider: "google", files: { id: DOC_ID } } as never));
  await malformed("cloudNoteThumbnails(10,000 files)", "result", () =>
    cloudNoteThumbnails({ provider: "google", files: Array.from({ length: 10_000 }, () => ({ id: DOC_ID, name: "n" })) }));

  // ── previewCloudNote ──
  await passesSchema("previewCloudNote", () =>
    previewCloudNote({ provider: "microsoft", file: { id: DOC_ID, name: "Notes" } }));
  await malformed("previewCloudNote(file missing)", "result", () =>
    previewCloudNote({ provider: "google" } as never));
  await malformed("previewCloudNote(name: 1 MB)", "result", () =>
    previewCloudNote({ provider: "google", file: { id: DOC_ID, name: huge(1_000_000) } }));
  await malformed("previewCloudNote(provider: number)", "result", () =>
    previewCloudNote({ provider: 1, file: { id: DOC_ID, name: "n" } } as never));

  // ── extractCloudNotes ──
  await passesSchema("extractCloudNotes", () =>
    extractCloudNotes({
      provider: "google",
      batchGroupId: BATCH,
      files: [{ id: DOC_ID, name: "Notes", webUrl: undefined, modifiedTime: null }],
    }));
  await malformed("extractCloudNotes(extra key)", "result", () =>
    extractCloudNotes({ provider: "google", batchGroupId: BATCH, files: [], userId: "x" } as never));
  await malformed("extractCloudNotes(file extra key)", "result", () =>
    extractCloudNotes({ provider: "google", batchGroupId: BATCH, files: [{ id: DOC_ID, name: "n", jobId: "j" }] } as never));
  await malformed("extractCloudNotes(batchGroupId: number)", "result", () =>
    extractCloudNotes({ provider: "google", batchGroupId: 5, files: [] } as never));
  await malformed("extractCloudNotes(webUrl: 1 MB)", "result", () =>
    extractCloudNotes({ provider: "google", batchGroupId: BATCH, files: [{ id: DOC_ID, name: "n", webUrl: huge(1_000_000) }] }));

  // ── startDriveImport ──
  await passesSchema("startDriveImport", () =>
    startDriveImport([
      { id: DOC_ID, name: "Notes", mimeType: "application/vnd.google-apps.document", modifiedTime: new Date().toISOString() },
    ]));
  await malformed("startDriveImport(not a list)", "result", () => startDriveImport({ id: DOC_ID } as never));
  await malformed("startDriveImport(file extra key)", "result", () =>
    startDriveImport([{ id: DOC_ID, name: "n", mimeType: "m", modifiedTime: "t", ownerId: "o" }] as never));
  await malformed("startDriveImport(id: number)", "result", () =>
    startDriveImport([{ id: 7, name: "n", mimeType: "m", modifiedTime: "t" }] as never));
  await malformed("startDriveImport(5,000 picks)", "result", () =>
    startDriveImport(Array.from({ length: 5_000 }, () => ({ id: DOC_ID, name: "n", mimeType: "m", modifiedTime: "t" }))));

  // ── startGmailOAuth / startOutlookOAuth (throw) ──
  await passesSchema("startGmailOAuth", () => startGmailOAuth({ purposes: ["contacts", "calendar"], returnTo: "/settings" }));
  await passesSchema("startOutlookOAuth", () => startOutlookOAuth({ purpose: "files", returnTo: "/capture" }));
  await malformed("startGmailOAuth(purpose: unknown)", "throws", () => startGmailOAuth({ purpose: "everything" } as never));
  await malformed("startGmailOAuth(extra key)", "throws", () =>
    startGmailOAuth({ purpose: "contacts", scopes: ["https://mail.google.com/"] } as never));
  await malformed("startGmailOAuth(returnTo: object)", "throws", () =>
    startGmailOAuth({ purpose: "contacts", returnTo: { href: "https://evil.example" } } as never));
  await malformed("startGmailOAuth(returnTo: 10 KB)", "throws", () =>
    startGmailOAuth({ purpose: "contacts", returnTo: `/${huge(10_000)}` }));
  await malformed("startOutlookOAuth(purposes: unknown)", "throws", () =>
    startOutlookOAuth({ purposes: ["contacts", "admin"] } as never));
  await malformed("startOutlookOAuth(purposes: string)", "throws", () =>
    startOutlookOAuth({ purposes: "contacts" } as never));
  await malformed("startOutlookOAuth(null)", "throws", () => startOutlookOAuth(null as never));

  // ── disconnectGmail / disconnectOutlook (throw) ──
  {
    const o = await attempt(() => disconnectGmail({ alsoDelete: false }));
    check("disconnectGmail: well-formed input runs (nothing connected, nothing to revoke)", o.threw === undefined, describe(o));
    const p = await attempt(() => disconnectOutlook());
    check("disconnectOutlook: no argument still runs", p.threw === undefined, describe(p));
  }
  await malformed("disconnectGmail(alsoDelete: string)", "throws", () => disconnectGmail({ alsoDelete: "true" } as never));
  await malformed("disconnectGmail(extra key)", "throws", () =>
    disconnectGmail({ alsoDelete: true, only: ["contacts"] } as never));
  await malformed("disconnectOutlook(not an object)", "throws", () => disconnectOutlook("all" as never));

  // ── startGmailRecruiterScan / startOutlookRecruiterScan ──
  await passesSchema("startGmailRecruiterScan", () => startGmailRecruiterScan({ cycle: "july" }));
  await passesSchema("startOutlookRecruiterScan (no argument)", () => startOutlookRecruiterScan());
  await malformed("startGmailRecruiterScan(cycle: unknown)", "result", () =>
    startGmailRecruiterScan({ cycle: "forever" } as never));
  await malformed("startGmailRecruiterScan(extra key)", "result", () =>
    startGmailRecruiterScan({ cycle: "current", since: "1970-01-01" } as never));
  await malformed("startOutlookRecruiterScan(cycle: number)", "result", () =>
    startOutlookRecruiterScan({ cycle: 2026 } as never));

  // ── queueGranolaCapture ──
  await passesSchema("queueGranolaCapture", () => queueGranolaCapture({ noteId: "n".repeat(12), batchGroupId: BATCH }));
  await malformed("queueGranolaCapture(extra key)", "result", () =>
    queueGranolaCapture({ noteId: "n".repeat(12), batchGroupId: BATCH, connectionId: "c" } as never));
  await malformed("queueGranolaCapture(noteId: number)", "result", () =>
    queueGranolaCapture({ noteId: 12, batchGroupId: BATCH } as never));
  await malformed("queueGranolaCapture(null)", "result", () => queueGranolaCapture(null as never));
  {
    // A string that fails the note-id pattern still gets the action's own words.
    const o = await attempt(() => queueGranolaCapture({ noteId: "../../etc", batchGroupId: BATCH }));
    const v = o.value as { ok?: boolean; error?: string } | undefined;
    check(
      "queueGranolaCapture(noteId: bad pattern): refused in the action's own words",
      v?.ok === false && v.error !== INVALID_INPUT_MESSAGE,
      describe(o)
    );
  }

  // ── queueNotionPage ──
  await passesSchema("queueNotionPage", () => queueNotionPage({ pageId: NOTION_PAGE, batchGroupId: BATCH }));
  await malformed("queueNotionPage(extra key)", "result", () =>
    queueNotionPage({ pageId: NOTION_PAGE, batchGroupId: BATCH, text: "x" } as never));
  await malformed("queueNotionPage(pageId: 10 KB)", "result", () =>
    queueNotionPage({ pageId: huge(10_000), batchGroupId: BATCH }));
  await malformed("queueNotionPage(batchGroupId missing)", "result", () =>
    queueNotionPage({ pageId: NOTION_PAGE } as never));

  // ── setNotionDatabase ──
  await passesSchema("setNotionDatabase (stop syncing)", () => setNotionDatabase(null));
  await passesSchema("setNotionDatabase", () =>
    setNotionDatabase({ dataSourceId: NOTION_PAGE, title: "People", mapping: { fullName: "title", email: "abcd" } }));
  await malformed("setNotionDatabase(mapping: unknown field)", "result", () =>
    setNotionDatabase({ dataSourceId: NOTION_PAGE, title: "People", mapping: { fullName: "title", ssn: "x" } } as never));
  await malformed("setNotionDatabase(extra key)", "result", () =>
    setNotionDatabase({ dataSourceId: NOTION_PAGE, title: "People", mapping: { fullName: "t" }, cursor: {} } as never));
  await malformed("setNotionDatabase(column id: number)", "result", () =>
    setNotionDatabase({ dataSourceId: NOTION_PAGE, title: "People", mapping: { fullName: 3 } } as never));
  await malformed("setNotionDatabase(not an object)", "result", () => setNotionDatabase("all" as never));

  console.error = realError;
  console.warn = realWarn;
  if (failures) {
    console.log(`${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("All connector action input checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error = realError;
  console.error(err);
  process.exit(1);
});
