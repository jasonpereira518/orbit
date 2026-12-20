"use client";

import { useSyncExternalStore } from "react";
import {
  cancelImportSession,
  confirmCalendarImport,
  confirmContactsFileImport,
  confirmGoogleContactsImport,
  confirmOutlookContactsImport,
  startLinkedInMessagesImport,
  type ImportJobStatus,
} from "@/actions/imports";
import { startDriveImport } from "@/actions/drive";
import {
  appendChatRows,
  beginChatImport,
  startChatImport,
} from "@/actions/chat-imports";
import {
  appendLinkedInExportFiles,
  beginLinkedInExport,
  startLinkedInExport,
} from "@/actions/linkedin-export-files";
import { gzipBase64, MAX_EXPORT_APPEND_CHARS, MAX_EXPORT_FILE_GZ_CHARS } from "@/lib/imports/export-upload";
import type { ChatConversationRowPayload } from "@/db/schema";
import { MAX_APPEND_ROWS } from "@/lib/conversations/types";
import { importPayloadFits } from "@/lib/capture-limits";
import { UserFacingError, isUserFacingError } from "@/lib/errors";
import { IMPORT_COPY } from "@/lib/imports/import-copy";
import type { PickedDriveFile } from "@/lib/imports/drive-triage";
import { type ImportProgressState } from "@/components/imports/import-utils";
import {
  dismissBackgroundJob,
  finishBackgroundJob,
  getBackgroundJob,
  startBackgroundJob,
  updateBackgroundJob,
} from "@/lib/background-jobs";
import { couldnt } from "@/lib/jobs/job-copy";
import { sleep } from "@/lib/async";

const POLL_INTERVAL_MS = 1500;

/**
 * One progress poll, through `/api/imports/[id]/status` rather than the `getImportJobStatus`
 * Server Action: a tab runs its actions one at a time, and this poll runs every 1.5 s for the
 * whole import, so as an action every click during an import waited behind it
 * (LATENCY_PLAN SRV-5). Same function on the server; throws where the action threw.
 */
async function fetchImportJobStatus(importId: string): Promise<ImportJobStatus> {
  const res = await fetch(`/api/imports/${encodeURIComponent(importId)}/status`, {
    method: "POST",
    headers: { "content-type": "application/json" },
  });
  if (!res.ok) throw new Error(`Import status poll failed (${res.status})`);
  return (await res.json()) as ImportJobStatus;
}

export type ImportJobKind =
  | "connections"
  | "messages"
  | "google_contacts"
  | "outlook_contacts"
  | "contacts_file"
  | "calendar"
  | "drive_docs"
  | "chat"
  | "linkedin_export";

export type ImportJobSnapshot = {
  id: string;
  kind: ImportJobKind;
  status: "running" | "completed" | "failed" | "cancelled";
  /**
   * The `imports.id` this job is driving, once the server has created it.
   *
   * `id` above is a client-side job id and never was a database key, so a caller that wanted
   * to know which row a finished step actually wrote had nothing to go on. The import queue
   * needs exactly that: a done card speaks for the imports its own run produced, and without
   * this it had to guess by asking for "the newest completed import on the account".
   */
  importId?: string;
  progress: ImportProgressState | null;
  /** Which step of a queued run this is, when a drop staged more than one file. */
  step?: { index: number; total: number };
  cancelling?: boolean;
  error?: string;
  /**
   * Set only when `error` came from an `isUserFacingError` catch — a message written on
   * purpose to be read, not raw driver/server text. `failureText` (see `src/lib/errors.ts`)
   * is what actually branches on it; this field just carries that fact forward past the
   * point where `error` became a plain string and lost it.
   */
  userFacingError?: boolean;
  resultMessage?: string;
  enrichmentMessage?: string;
};

export type ImportJobInput =
  | { kind: "connections"; csvText: string; fileName: string; ids: string[] }
  | { kind: "messages"; csvText: string; fileName: string; ids: string[] }
  | { kind: "google_contacts"; ids: string[] }
  | { kind: "outlook_contacts"; ids: string[] }
  | { kind: "contacts_file"; text: string; fileName: string; ids: string[] }
  | {
      kind: "calendar";
      calendarKind: "ics" | "csv";
      text: string;
      fileName: string;
      createFollowUps: boolean;
    }
  | { kind: "drive_docs"; files: PickedDriveFile[] }
  | {
      kind: "chat";
      source: "whatsapp" | "imessage";
      fileName: string;
      selfNames: string[];
      rows: ChatConversationRowPayload[];
    }
  | {
      kind: "linkedin_export";
      fileName: string;
      /** Every kept CSV; `read` yields its text (a folder `File`, or a ZIP member already open). */
      files: { path: string; bytes: number; read: () => Promise<string> }[];
      /** Private members left on the device, counted for the history row. */
      privateCount: number;
    };

type Listener = () => void;

let snapshot: ImportJobSnapshot | null = null;
const listeners = new Set<Listener>();
/** Job id that should stop after the current in-flight chunk. */
let cancelJobId: string | null = null;

function emit() {
  for (const listener of listeners) listener();
}

/**
 * What "imported" means for a given kind, read off the same `ImportJobStatus` the poll loop
 * already has. Calendar is the one kind where `contactsCreated`/`contactsUpdated` never move
 * (it logs meetings, not contacts — see `createsContacts: false` on its adapter), so showing
 * "0 contacts imported" for the whole run would be actively misleading there.
 */
function importedLabelFor(kind: ServerOwnedKind): string {
  if (kind === "calendar") return "meetings logged";
  // Each staged chat row is one participant, linked or created, not necessarily a new contact.
  if (kind === "chat") return "people";
  if (kind === "linkedin_export") return "files kept";
  return "contacts imported";
}

function importedFigure(
  kind: ServerOwnedKind,
  status: Pick<
    ImportJobStatus,
    "contactsCreated" | "contactsUpdated" | "interactionsLogged"
  >,
): { imported: number; importedLabel: string } {
  return {
    imported:
      kind === "calendar"
        ? status.interactionsLogged
        : status.contactsCreated + status.contactsUpdated,
    importedLabel: importedLabelFor(kind),
  };
}

function importJobLabel(kind: ImportJobKind) {
  switch (kind) {
    case "connections":
      return "Importing LinkedIn connections";
    case "messages":
      return "Importing LinkedIn messages";
    case "google_contacts":
      return "Importing Google contacts";
    case "outlook_contacts":
      return "Importing Outlook contacts";
    case "contacts_file":
      return "Importing address book";
    case "calendar":
      return "Importing calendar";
    case "drive_docs":
      return "Reading Google Drive files";
    case "chat":
      return "Importing chats";
    case "linkedin_export":
      return "Keeping your LinkedIn export";
  }
}

/** Mirrors the singleton import snapshot into the shared multi-job store so it
 * shows up in the persistent global progress bar and the notification panel. */
function mirrorToBackgroundJobs(next: ImportJobSnapshot | null) {
  if (!next) return;
  const backgroundJobId = `import:${next.id}`;

  if (next.status === "running") {
    const done = next.progress?.done ?? 0;
    const total = next.progress?.total ?? 0;
    const startedAt = next.progress?.startedAt ?? Date.now();
    const imported = next.progress?.imported;
    const importedLabel = next.progress?.importedLabel;
    if (!getBackgroundJob(backgroundJobId)) {
      if (next.step) handOverQueuedStep(next.id, next.step);
      startBackgroundJob({
        id: backgroundJobId,
        kind: `${next.kind}-import`,
        label: next.step
          ? `${importJobLabel(next.kind)} (step ${next.step.index} of ${next.step.total})`
          : importJobLabel(next.kind),
        done,
        total,
        startedAt,
        imported,
        importedLabel,
        cancelling: next.cancelling,
        onCancel: cancelImportJob,
      });
    } else {
      updateBackgroundJob(backgroundJobId, {
        done,
        total,
        imported,
        importedLabel,
        cancelling: next.cancelling,
      });
    }
    return;
  }

  finishBackgroundJob(backgroundJobId, {
    status: next.status,
    resultMessage: next.resultMessage,
    error: next.error,
  });
}

type JobWaiter = {
  jobId: string;
  resolve: (snapshot: ImportJobSnapshot) => void;
};
const waiters = new Set<JobWaiter>();

/**
 * Job ids the import queue owns.
 *
 * `ImportJobWatcher` reads this to stay quiet for a queued step: three files dropped at once
 * would otherwise fire three success toasts and three `router.refresh()` calls, and each
 * refresh remounts the dynamic panels underneath someone who is still mid-import. The queue
 * emits one summary instead.
 *
 * Ids are never removed on completion — the watcher reads this *after* the queue has already
 * been resumed by its waiter, so unregistering eagerly would race. It is bounded instead.
 */
const queuedJobIds = new Set<string>();
const MAX_REMEMBERED_QUEUED_JOBS = 50;

export function markQueuedImportJob(jobId: string) {
  queuedJobIds.add(jobId);
  while (queuedJobIds.size > MAX_REMEMBERED_QUEUED_JOBS) {
    const oldest = queuedJobIds.values().next().value;
    if (oldest === undefined) break;
    queuedJobIds.delete(oldest);
  }
}

export function isQueuedImportJob(jobId: string) {
  return queuedJobIds.has(jobId);
}

/** The queued step that started last, so the step after it can take over its card. */
let lastQueuedStep: string | null = null;

/**
 * A queued step is starting: the step before it in the same queue hands over its card. A
 * success leaves, so one card stands for the queue; a failure stays until it is dismissed.
 * The first step of a new queue takes nothing over. Exported for its test.
 */
export function handOverQueuedStep(jobId: string, step: { index: number; total: number }) {
  const previous = lastQueuedStep;
  lastQueuedStep = jobId;
  if (!previous || previous === jobId || step.index <= 1 || !isQueuedImportJob(previous)) return;
  const cardId = `import:${previous}`;
  if (getBackgroundJob(cardId)?.status === "completed") dismissBackgroundJob(cardId);
}

/**
 * Resolve when `jobId` reaches a terminal state.
 *
 * Settled from inside `setSnapshot` rather than by polling `getImportJobSnapshot`, and that is
 * the whole point: `ImportJobWatcher` calls `clearImportJob()` on a 50ms timer once a job
 * finishes, so a poller on any interval can miss the terminal snapshot entirely and leave the
 * queue waiting on a step that ended long ago.
 */
export function awaitImportJob(jobId: string): Promise<ImportJobSnapshot> {
  if (snapshot && snapshot.id === jobId && snapshot.status !== "running") {
    return Promise.resolve(snapshot);
  }
  return new Promise<ImportJobSnapshot>((resolve) => {
    waiters.add({ jobId, resolve });
  });
}

function settleWaiters(next: ImportJobSnapshot | null) {
  if (!next || next.status === "running") return;
  for (const waiter of [...waiters]) {
    if (waiter.jobId !== next.id) continue;
    waiters.delete(waiter);
    waiter.resolve(next);
  }
}

function setSnapshot(next: ImportJobSnapshot | null) {
  snapshot = next;
  mirrorToBackgroundJobs(next);
  settleWaiters(next);
  emit();
}

export function getImportJobSnapshot() {
  return snapshot;
}

export function subscribeImportJob(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function clearImportJob() {
  if (snapshot?.status === "running") return;
  setSnapshot(null);
}

/** Request stop after the current batch; already-imported rows are kept. */
export function cancelImportJob() {
  if (snapshot?.status !== "running") return;
  cancelJobId = snapshot.id;
  setSnapshot({ ...snapshot, cancelling: true });
}

export function useImportJob() {
  return useSyncExternalStore(
    subscribeImportJob,
    getImportJobSnapshot,
    () => null,
  );
}

function isCancelRequested(jobId: string) {
  return cancelJobId === jobId;
}

async function markSessionCancelled(importId: string | undefined) {
  if (!importId) return;
  try {
    await cancelImportSession(importId);
  } catch {
    // keep local cancel state even if session update fails
  }
}

type PollOutcome =
  | { outcome: "stale" }
  | { outcome: "cancelled" }
  | { outcome: "done"; status: ImportJobStatus };

/** The subset of `ImportJobKind` that names a server-owned import — every kind as of
 *  Task 15, all processed by the resumable engine (Tasks 10-15). */
type ServerOwnedKind =
  | "connections"
  | "messages"
  | "google_contacts"
  | "outlook_contacts"
  | "contacts_file"
  | "calendar"
  | "drive_docs"
  | "chat"
  | "linkedin_export";

/** Polls a server-owned import job's status until it leaves "processing"/"pending". */
async function pollServerOwnedImportJob(
  jobId: string,
  kind: ServerOwnedKind,
  importId: string,
  label: string,
  startedAt: number,
): Promise<PollOutcome> {
  while (true) {
    if (snapshot?.id !== jobId) return { outcome: "stale" };

    let status: ImportJobStatus;
    try {
      status = await fetchImportJobStatus(importId);
    } catch {
      await sleep(POLL_INTERVAL_MS);
      continue;
    }

    if (status.status !== "processing" && status.status !== "pending") {
      return { outcome: "done", status };
    }

    if (snapshot?.id !== jobId) return { outcome: "stale" };

    setSnapshot({
      id: jobId,
      kind,
      importId,
      status: "running",
      cancelling: isCancelRequested(jobId),
      progress: {
        done: status.rowsProcessed,
        total: status.totalRows,
        label,
        startedAt,
        ...importedFigure(kind, status),
      },
    });

    if (isCancelRequested(jobId)) {
      await markSessionCancelled(importId);
      return { outcome: "cancelled" };
    }

    await sleep(POLL_INTERVAL_MS);
  }
}

/**
 * Builds the completion toast text from a finished job's counters. Generic across every
 * server-owned kind rather than switching on `kind` — `contactsCreated`/`contactsUpdated`
 * alone told the whole story for LinkedIn/Google/Outlook contacts, but say nothing useful
 * for calendar (`createsContacts: false` — `contactsCreated` is always 0) or LinkedIn
 * messages (the number someone actually cares about is messages logged, not contacts
 * touched). `interactionsLogged`/`remindersCreated` come from `ImportStats` (see
 * `src/db/schema.ts`) via `getImportJobStatus`, and are appended only when nonzero so a
 * plain contacts import's message is unchanged.
 */
/**
 * What a finished job says it did.
 *
 * Kind-aware, because a calendar import runs with `createsContacts: false` by design and
 * would otherwise always announce itself as "0 created, 0 updated" — a true sentence about
 * the wrong thing. What it actually did is log meetings.
 */
function completionMessage(
  status: ImportJobStatus,
  kind?: ImportJobKind,
): string {
  if (kind === "linkedin_export") return exportCompletionMessage(status);
  const logsMeetings = kind === "calendar";
  const readsFiles = kind === "drive_docs";
  const parts = logsMeetings
    ? []
    : readsFiles
      ? [
          // Docs actually read, not rows processed: a skipped or unchanged doc wasn't.
          `${status.docsRead} file${status.docsRead === 1 ? "" : "s"} read`,
          `${status.contactsCreated} created`,
          `${status.contactsUpdated} updated`,
        ]
      : [
          `${status.contactsCreated} created`,
          `${status.contactsUpdated} updated`,
        ];
  if (status.interactionsLogged > 0) {
    parts.push(
      logsMeetings
        ? `${status.interactionsLogged} meeting${status.interactionsLogged === 1 ? "" : "s"} logged`
        : `${status.interactionsLogged} interaction${status.interactionsLogged === 1 ? "" : "s"} logged`,
    );
  }
  if (status.remindersCreated > 0) {
    parts.push(
      `${status.remindersCreated} reminder${status.remindersCreated === 1 ? "" : "s"} created`,
    );
  }
  // Appended last and only when nonzero, so an ordinary import's message is unchanged. This
  // is the only place a user is told their file contained rows the database refused: chunk
  // narrowing drops those rows to keep the rest of the import, and without this the job
  // still reports "completed" with the failures nowhere in the UI.
  if (status.failedRows > 0) {
    parts.push(
      `${status.failedRows} row${status.failedRows === 1 ? "" : "s"} Orbit couldn\u2019t save`,
    );
  }
  if (!parts.length) {
    return logsMeetings
      ? "Nothing new to log \u2014 those meetings were already in your orbit"
      : "Nothing new to import \u2014 everyone was already in your orbit";
  }
  return `Imported: ${parts.join(", ")}`;
}

/** What keeping an export did: the files, then whatever its extras added. */
function exportCompletionMessage(status: ImportJobStatus): string {
  const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  const parts = [`${n(status.filesSaved, "file")} kept`];
  if (status.interactionsLogged > 0) parts.push(`${n(status.interactionsLogged, "note")} added to people`);
  if (status.targetsAdded > 0) parts.push(`${n(status.targetsAdded, "target company", "target companies")} added`);
  if (status.backgroundAdded > 0) parts.push(`${n(status.backgroundAdded, "background entry", "background entries")} added`);
  return `LinkedIn export: ${parts.join(", ")}`;
}

/**
 * Starts a server-owned import job (LinkedIn connections, Google contacts, Outlook
 * contacts — anything the resumable engine drives) and polls it to completion, updating
 * the shared snapshot as it goes. `start` is expected to insert the `imports`/
 * `import_job_rows` snapshot and kick the background run, exactly like `startLinkedInImport`
 * and the `confirm*ContactsImport` actions do.
 *
 * The snapshot is seeded as `running` *before* `start()` is awaited, not after. `start()` is
 * the caller's async action call — the first `await` in this function — so if nothing sets
 * the snapshot until after it resolves, every check further down that guards on
 * `snapshot?.id !== jobId` (including the one in `pollServerOwnedImportJob`, and the
 * catch-all in `startImportJob`) sees the *pre-import* snapshot: `null` initially, or a
 * stale id left over from a previous job (`clearImportJob` only nulls it out ~50ms after a
 * terminal job, not synchronously). Either way `snapshot?.id !== jobId` is true, so the
 * function returns immediately after `start()` resolves — no progress, no poll, no
 * completion toast, and any error `start()` throws is swallowed by the same guard in the
 * `catch` block below. Seeding first closes that gap: by the time `start()`'s promise
 * settles (success or throw), `snapshot.id` already equals `jobId`. `totalRows` isn't known
 * yet at seed time, so the caller's own `ids.length` (`total`) stands in until the
 * post-`start()` `setSnapshot` corrects it with the server's real count.
 */
async function runServerOwnedImportJob(
  jobId: string,
  kind: ServerOwnedKind,
  label: string,
  total: number,
  start: () => Promise<{ importId: string; totalRows: number }>,
  step?: { index: number; total: number },
): Promise<void> {
  const startedAt = Date.now();
  const importedLabel = importedLabelFor(kind);
  setSnapshot({
    id: jobId,
    kind,
    step,
    status: "running",
    progress: { done: 0, total, label, startedAt, imported: 0, importedLabel },
  });

  const { importId, totalRows } = await start();

  if (snapshot?.id !== jobId) return;
  setSnapshot({
    id: jobId,
    kind,
    importId,
    step,
    status: "running",
    progress: {
      done: 0,
      total: totalRows,
      label,
      startedAt,
      imported: 0,
      importedLabel,
    },
  });

  const result = await pollServerOwnedImportJob(
    jobId,
    kind,
    importId,
    label,
    startedAt,
  );
  if (result.outcome === "stale") return;

  if (result.outcome === "cancelled") {
    cancelJobId = null;
    setSnapshot({
      id: jobId,
      kind,
      importId,
      step,
      status: "cancelled",
      progress: null,
      resultMessage: `Import stopped.`,
    });
    return;
  }

  const status = result.status;
  if (status.status === "failed") {
    setSnapshot({
      id: jobId,
      kind,
      importId,
      step,
      status: "failed",
      progress: null,
      error: status.errorMessage || couldnt("finish the import"),
    });
    return;
  }

  if (status.status === "cancelled") {
    setSnapshot({
      id: jobId,
      kind,
      importId,
      step,
      status: "cancelled",
      progress: null,
      resultMessage: `Import stopped. ${status.rowsProcessed} of ${status.totalRows} ${label} kept.`,
    });
    return;
  }

  setSnapshot({
    id: jobId,
    kind,
    importId,
    step,
    status: "completed",
    progress: null,
    resultMessage: completionMessage(status, kind),
  });
}

/**
 * Starts a background LinkedIn import that continues even if the Imports
 * page unmounts (SPA navigation). Completes with a toast via ImportJobWatcher.
 */
export type StartImportJobOptions = {
  /**
   * Which step of a queued run this is. Passed as an option rather than added to every member
   * of `ImportJobInput`, so the five existing call sites stay untouched.
   */
  step?: { index: number; total: number };
};

/**
 * The server action that starts `input`'s import, callable once. Once called it lets go of
 * `input` — the uploaded file's full text (a LinkedIn export can be tens of MB) — which is
 * otherwise held by the thunk for as long as the job is polled.
 */
async function stageAndStartChatImport(
  job: Extract<ImportJobInput, { kind: "chat" }>,
): Promise<{ importId: string; totalRows: number }> {
  const begun = await beginChatImport({
    source: job.source,
    fileName: job.fileName,
    selfNames: job.selfNames,
  });
  if ("error" in begun) throw new UserFacingError(begun.error);
  // The server requires each chunk's startIndex to equal the rows already staged, so a chunk
  // is never retried: any error here is fatal for the job. ~1.5 MB of JSON per call keeps
  // every action well under the 4.5 MB function body limit.
  let batch: ChatConversationRowPayload[] = [];
  let bytes = 0;
  let index = 0;
  const flush = async () => {
    if (!batch.length) return;
    const res = await appendChatRows(begun.importId, index, batch);
    if ("error" in res) throw new UserFacingError(res.error);
    index += batch.length;
    batch = [];
    bytes = 0;
  };
  for (const row of job.rows) {
    const size = JSON.stringify(row).length;
    if (
      batch.length &&
      (bytes + size > 1_500_000 || batch.length >= MAX_APPEND_ROWS)
    ) {
      await flush();
    }
    batch.push(row);
    bytes += size;
  }
  await flush();
  const started = await startChatImport(begun.importId);
  if ("error" in started) throw new UserFacingError(started.error);
  return { importId: begun.importId, totalRows: started.totalRows };
}

/**
 * Gzip each kept file in the browser and send them in appends under the request cap, then
 * close the upload. A file still too big once gzipped is counted, not sent.
 */
async function stageAndStartExport(
  job: Extract<ImportJobInput, { kind: "linkedin_export" }>,
): Promise<{ importId: string; totalRows: number }> {
  const begun = await beginLinkedInExport(job.fileName);
  if ("error" in begun) throw new UserFacingError(begun.error);
  let batch: { path: string; byteSize: number; gz: string }[] = [];
  let chars = 0;
  let tooLarge = 0;
  const flush = async () => {
    if (!batch.length) return;
    const res = await appendLinkedInExportFiles(begun.importId, batch);
    if ("error" in res) throw new UserFacingError(res.error);
    batch = [];
    chars = 0;
  };
  for (const file of job.files) {
    const text = await file.read();
    const gz = await gzipBase64(text);
    if (gz.length > MAX_EXPORT_FILE_GZ_CHARS) {
      tooLarge++;
      continue;
    }
    if (batch.length && chars + gz.length > MAX_EXPORT_APPEND_CHARS) await flush();
    batch.push({ path: file.path, byteSize: new TextEncoder().encode(text).length, gz });
    chars += gz.length;
  }
  await flush();
  const started = await startLinkedInExport(begun.importId, { tooLarge, private: job.privateCount });
  if ("error" in started) throw new UserFacingError(started.error);
  return started;
}

function importStarter(
  input: ImportJobInput,
): () => Promise<{ importId: string; totalRows: number }> {
  let pending: ImportJobInput | null = input;
  return () => {
    const job = pending;
    pending = null;
    if (!job) throw new Error("This import was already started.");
    // The preview already refused anything this big; this covers the cards, which hold their
    // own copy of the text, and keeps every kind from reaching a 413. Measured as the whole
    // payload: the text plus the selected ids that ride in the same action argument.
    // Connections go up in chunks (`stageAndStartConnections`), so only the others are bounded.
    const text =
      job.kind === "messages"
        ? job.csvText
        : job.kind === "contacts_file" || job.kind === "calendar"
          ? job.text
          : null;
    if (!importPayloadFits(text, "ids" in job ? job.ids : [])) {
      throw new UserFacingError(IMPORT_COPY.tooLarge);
    }
    switch (job.kind) {
      case "connections":
        // Loaded when a connections import starts: it brings the CSV parser, and this module
        // is in every signed-in page's first load (the import progress watcher).
        return import("@/lib/imports/linkedin-connections-client").then(({ stageAndStartConnections }) =>
          stageAndStartConnections(job.csvText, job.fileName, job.ids),
        );
      case "google_contacts":
        return confirmGoogleContactsImport(job.ids);
      case "outlook_contacts":
        return confirmOutlookContactsImport(job.ids);
      case "contacts_file":
        return confirmContactsFileImport(job.text, job.fileName, job.ids);
      case "messages":
        return startLinkedInMessagesImport(job.csvText, job.fileName, job.ids);
      case "calendar":
        return confirmCalendarImport({
          kind: job.calendarKind,
          text: job.text,
          fileName: job.fileName,
          createFollowUps: job.createFollowUps,
        });
      case "drive_docs":
        return startDriveImport(job.files).then((r) => {
          if (!r.ok) throw new UserFacingError(r.error);
          return r.value;
        });
      case "chat":
        return stageAndStartChatImport(job);
      case "linkedin_export":
        return stageAndStartExport(job);
    }
  };
}

export function startImportJob(
  input: ImportJobInput,
  { step }: StartImportJobOptions = {},
) {
  if (snapshot?.status === "running") {
    throw new Error("An import is already running. Wait for it to finish.");
  }

  cancelJobId = null;
  const jobId = `import-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  // Calendar has no `ids` — a whole file is confirmed at once, not a selected subset — so it
  // seeds a placeholder total of 1 here; `runServerOwnedImportJob` corrects it to the
  // server's real row count right after `start()` resolves, same as every other kind's
  // placeholder gets corrected. The label is "attendees", not "events": `totalRows` counts
  // (event, attendee) pairs (see `CalendarEventRowPayload`'s doc comment), so an "events"
  // label would understate the total for any multi-attendee file — a 100-event file with 3
  // attendees each is 300 rows, not 100. Fixed at the plural, same simplification every
  // other kind's label already makes (no live re-pluralization as `total` changes) — the
  // singular ("1 attendee") only shows for the placeholder tick before the real total lands.
  const label =
    input.kind === "calendar"
      ? "attendees"
      : input.kind === "drive_docs"
        ? "files"
        : input.kind === "chat"
          ? "people"
          : input.kind === "linkedin_export"
            ? "files"
            : input.ids.length === 1
            ? "person"
            : "people";
  const total =
    input.kind === "calendar"
      ? 1
      : input.kind === "drive_docs"
        ? input.files.length
        : input.kind === "chat"
          ? input.rows.length
          : input.kind === "linkedin_export"
            ? input.files.length
            : input.ids.length;

  const kind = input.kind;
  const begin = importStarter(input);

  // Fire-and-forget — callers should not await completion for navigation safety.
  // Deliberately closes over `kind` and `begin`, never `input`: the import outlives the page
  // that started it by minutes, and `input` carries the whole uploaded file.
  void (async () => {
    try {
      await runServerOwnedImportJob(jobId, kind, label, total, begin, step);
    } catch (err) {
      if (snapshot?.id !== jobId) return;
      cancelJobId = null;
      setSnapshot({
        id: jobId,
        kind,
        step,
        status: "failed",
        progress: null,
        error: err instanceof Error ? err.message : couldnt("finish the import"),
        userFacingError: isUserFacingError(err),
      });
    }
  })();

  return jobId;
}
