"use client";

import { previewConnections } from "@/lib/imports/linkedin-connections-client";
import { useSyncExternalStore } from "react";
import {
  applyLinkedInYou,
  previewCalendarImport,
  previewContactsFile,
  previewLinkedInMessagesCsv,
  previewLinkedInYou,
} from "@/actions/imports";
import type { YouField } from "@/lib/career-profile";
import { isYouTarget, type YouTarget } from "@/lib/linkedin-you-shape";
import { compactContactsFileText } from "@/lib/contacts-file";
import { fitsInOneRequest } from "@/lib/capture-limits";
import { RUN_ORDER } from "@/lib/imports/import-constants";
import { failureText, friendlyError, UserFacingError } from "@/lib/errors";
import {
  awaitImportJob,
  markQueuedImportJob,
  startImportJob,
  cancelImportJob,
  type ImportJobInput,
  type ImportJobKind,
} from "@/lib/import-job-runner";
import type { ReviewPerson } from "@/components/imports/import-people-review";
import {
  connectionToReviewPerson,
  contactsFileToReviewPerson,
  messageThreadToReviewPerson,
} from "@/lib/imports/review-people";
import {
  acceptsNewDrop,
  advance,
  nextRunnable,
  queueFromDetection,
  stopAll,
  summarize,
  summaryMessage,
  type ImportQueueSnapshot,
  type QueuePhase,
  type QueuedImport,
} from "@/lib/imports/import-queue";
import {
  LINKEDIN_PRIVATE,
  type Detected,
  type DetectionResult,
  type ExportMember,
  type ImportTarget,
} from "@/lib/imports/detect-import-file";
import { IMPORT_COPY } from "@/lib/imports/import-copy";
import { toast } from "@/lib/toast";

/**
 * The store and driver behind a multi-file drop.
 *
 * Shaped like `import-job-runner.ts` — a module-level singleton read through
 * `useSyncExternalStore` — for the same reason it is: the queue has to outlive any one
 * component, so that closing a panel or navigating within the page cannot orphan a run.
 *
 * The reducer next door holds every decision worth testing; this file holds the effects.
 */

/**
 * The single bridge between the detection vocabulary (which aliases `imports.import_type`) and
 * the runner's shorter one. Two vocabularies with one crossing, rather than three.
 */
const KIND_FOR_TARGET: Record<
  Exclude<ImportTarget, "unknown" | YouTarget>,
  ImportJobKind
> = {
  linkedin_connections: "connections",
  linkedin_messages: "messages",
  contacts_file: "contacts_file",
  calendar_ics: "calendar",
  calendar_csv: "calendar",
  linkedin_export: "linkedin_export",
};

/** Previews are read-only server actions, so a couple at a time is safe and keeps the first
 * section reviewable while the rest load. Matches the capture fan-out's own ceiling. */
const PREVIEW_CONCURRENCY = 2;

type QueueState = {
  items: QueuedImport[];
  /** Raw text per item id, held until the confirm action re-parses it server-side. */
  payloads: Map<
    string,
    { text: string; fileName: string; target: ImportTarget }
  >;
  people: Map<string, ReviewPerson[]>;
  /**
   * What each "about you" file would change, by item id. Their `ids` are the field keys the
   * person kept ticked, which is how they reuse the people-selection plumbing.
   */
  you: Map<string, YouField[]>;
  /** Files the drop could not use, for the "Not imported" list. */
  ignored: { name: string; reason: string }[];
  /** The LinkedIn export's CSVs to keep, held until its step runs. */
  exportFiles: ExportMember[];
  truncated: boolean;
  phase: QueuePhase;
  /** Set while the whole queue is being torn down by the Stop button. */
  stopping: boolean;
};

const EMPTY: QueueState = {
  items: [],
  payloads: new Map(),
  people: new Map(),
  you: new Map(),
  ignored: [],
  exportFiles: [],
  truncated: false,
  phase: "idle",
  stopping: false,
};

let state: QueueState = EMPTY;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

function setState(next: Partial<QueueState>) {
  state = { ...state, ...next };
  emit();
}

export function subscribeImportQueue(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getImportQueueState() {
  return state;
}

export function clearImportQueue() {
  state = { ...EMPTY, payloads: new Map(), people: new Map(), you: new Map(), exportFiles: [] };
  emit();
}

export type ImportQueueView = ImportQueueSnapshot & {
  people: Map<string, ReviewPerson[]>;
  you: Map<string, YouField[]>;
  ignored: { name: string; reason: string }[];
  truncated: boolean;
  phase: QueueState["phase"];
  stopping: boolean;
};

export function useImportQueue(): ImportQueueView {
  const snap = useSyncExternalStore(
    subscribeImportQueue,
    getImportQueueState,
    () => EMPTY,
  );
  return {
    ...summarize(snap.items),
    people: snap.people,
    you: snap.you,
    ignored: snap.ignored,
    truncated: snap.truncated,
    phase: snap.phase,
    stopping: snap.stopping,
  };
}

// ------------------------------------------------------------------------------- previewing

async function readText(d: Detected): Promise<string> {
  // ZIP members were decompressed to be identified; re-reading the archive would be wasted
  // work, and a `File` cannot be recovered from a ZIP entry anyway.
  const raw = d.text ?? (await d.file.text());
  // Same as the contacts card: photos are stripped in the browser before anything is sent.
  const text = d.target === "contacts_file" ? compactContactsFileText(raw) : raw;
  // Measured after unzipping and compacting: the file's size says nothing about the text a
  // Server Action carries. Connections never travel as one request — they are checked and
  // uploaded in batches (`linkedin-connections-client.ts`) — so any size of export goes.
  if (d.target !== "linkedin_connections" && !fitsInOneRequest(text)) {
    throw new UserFacingError(IMPORT_COPY.tooLarge);
  }
  return text;
}

type PreviewOutcome =
  | {
      ok: true;
      people: ReviewPerson[];
      ids: string[];
      text: string;
      fileName: string;
      /** Set for the "about you" files: what each would change. */
      fields?: YouField[];
    }
  | { ok: false; error: string };

async function previewOne(d: Detected): Promise<PreviewOutcome> {
  const fileName = d.displayName;
  try {
    const text = await readText(d);

    if (isYouTarget(d.target)) {
      const res = await previewLinkedInYou(d.target, text);
      if ("error" in res) throw new UserFacingError(res.error, { ref: res.ref });
      const ids = res.fields.filter((f) => f.defaultOn).map((f) => f.key);
      return { ok: true, people: [], ids, text, fileName, fields: res.fields };
    }
    if (d.target === "linkedin_connections") {
      // Parsed here and checked in chunks: no ceiling on the export's size.
      const res = await previewConnections(text);
      if ("error" in res) throw new UserFacingError(res.error, { ref: res.ref });
      const people = res.people.map(connectionToReviewPerson);
      // Everyone, people already in Orbit included: the export is their own current record, and
      // a merge only updates what Orbit guessed, never what you typed (`@/lib/contact-fields`).
      return { ok: true, people, ids: people.map((p) => p.id), text, fileName };
    }
    if (d.target === "linkedin_messages") {
      const res = await previewLinkedInMessagesCsv(text);
      if ("error" in res) throw new UserFacingError(res.error, { ref: res.ref });
      const people = res.people.map(messageThreadToReviewPerson);
      return { ok: true, people, ids: unrepeated(people), text, fileName };
    }
    if (d.target === "contacts_file") {
      const res = await previewContactsFile(text, fileName);
      if ("error" in res) throw new UserFacingError(res.error, { ref: res.ref });
      const people = res.people.map(contactsFileToReviewPerson);
      return { ok: true, people, ids: unrepeated(people), text, fileName };
    }
    // Calendar has no per-person review — a whole file is confirmed at once — so its "ids" is
    // a single sentinel, which is also what makes it runnable in the reducer.
    const res = await previewCalendarImport({
      kind: d.target === "calendar_ics" ? "ics" : "csv",
      text,
    });
    if ("error" in res)
      throw new UserFacingError((res as { error: string }).error, { ref: (res as { ref?: string | null }).ref });
    return { ok: true, people: [], ids: ["calendar"], text, fileName };
  } catch (err) {
    return { ok: false, error: friendlyError(err, IMPORT_COPY.previewFailed) };
  }
}

/** Everyone the engine does not already have, which is what each card pre-selects today. */
function unrepeated(people: ReviewPerson[]): string[] {
  return people.filter((p) => !p.isRepeat).map((p) => p.id);
}

/**
 * Stage a drop: build the queue, then preview everything so one review screen can cover it.
 */
export async function stageDrop(result: DetectionResult): Promise<boolean> {
  // Synchronous, before any await: two drops racing through detection both reach here, and
  // only the first may stage. See `acceptsNewDrop`.
  if (!acceptsNewDrop(state.phase)) {
    toast.message(IMPORT_COPY.queueBusy);
    return false;
  }
  const items = queueFromDetection(result.staged);
  // The export is not a classified file, so it never passes through `staged` (the folder
  // review rebuilds that). It is its own step, last, runnable without a preview.
  if (result.exportFiles.length) {
    items.push({
      id: `q${items.length}-linkedin_export`,
      target: "linkedin_export",
      label: "LinkedIn export files",
      fileName: `${result.exportFiles.length} files`,
      status: "needs_review",
      ids: ["export"],
    });
  }
  const payloads = new Map<
    string,
    { text: string; fileName: string; target: ImportTarget }
  >();
  const people = new Map<string, ReviewPerson[]>();
  const you = new Map<string, YouField[]>();

  setState({
    items,
    payloads,
    people,
    you,
    ignored: [...result.ignored, ...result.skipped].map((d) => ({
      name: d.displayName,
      reason: d.reason,
    })),
    exportFiles: result.exportFiles,
    truncated: result.truncated,
    phase: items.length ? "previewing" : "done",
    stopping: false,
  });
  if (!items.length) return true;

  const byId = new Map(
    items.map(
      (item, i) => [item.id, result.staged.slice().sort(orderOf)[i]] as const,
    ),
  );

  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(PREVIEW_CONCURRENCY, items.length) },
    async () => {
      for (;;) {
        const index = cursor++;
        if (index >= items.length) return;
        const item = items[index];
        const source = byId.get(item.id);
        if (!source) continue;

        setState({
          items: advance(state.items, item.id, { status: "previewing" }),
        });
        const outcome = await previewOne(source);
        if (!outcome.ok) {
          setState({
            items: advance(state.items, item.id, {
              status: "failed",
              error: outcome.error,
            }),
          });
          continue;
        }
        state.payloads.set(item.id, {
          text: outcome.text,
          fileName: outcome.fileName,
          target: source.target,
        });
        state.people.set(item.id, outcome.people);
        if (outcome.fields) state.you.set(item.id, outcome.fields);
        setState({
          items: advance(state.items, item.id, {
            status: "needs_review",
            ids: outcome.ids,
            reviewCount: outcome.fields?.length ?? outcome.people.length,
          }),
        });
      }
    },
  );

  await Promise.all(workers);
  setState({
    phase: state.items.some((i) => i.status === "needs_review")
      ? "review"
      : "done",
  });
  return true;
}

function orderOf(a: Detected, b: Detected) {
  return RUN_ORDER.indexOf(a.target) - RUN_ORDER.indexOf(b.target);
}

/** Change which people a step will import. */
export function setSelection(itemId: string, ids: string[]) {
  setState({ items: advance(state.items, itemId, { ids }) });
}

/** Drop a step from the run without touching the others. */
export function skipItem(itemId: string) {
  setState({ items: advance(state.items, itemId, { status: "skipped" }) });
}

// ---------------------------------------------------------------------------------- running

function inputFor(item: QueuedImport): ImportJobInput | null {
  if (item.target === "linkedin_export") {
    const files = state.exportFiles;
    state.exportFiles = [];
    if (!files.length) return null;
    return {
      kind: "linkedin_export",
      fileName: "LinkedIn export",
      files: files.map((m) => ({
        path: m.path,
        bytes: m.bytes,
        read: () => (m.text !== undefined ? Promise.resolve(m.text) : (m.file as File).text()),
      })),
      privateCount: state.ignored.filter((f) => f.reason === LINKEDIN_PRIVATE).length,
    };
  }
  const payload = state.payloads.get(item.id);
  if (!payload) return null;
  const ids = item.ids ?? [];

  // Through the one map, not a second switch over targets — the whole point of having it.
  if (isYouTarget(payload.target)) return null;
  const kind =
    KIND_FOR_TARGET[payload.target as Exclude<ImportTarget, "unknown" | YouTarget>];
  switch (kind) {
    case "connections":
    case "messages":
      return { kind, csvText: payload.text, fileName: payload.fileName, ids };
    case "contacts_file":
      return { kind, text: payload.text, fileName: payload.fileName, ids };
    case "calendar":
      return {
        kind,
        calendarKind: payload.target === "calendar_ics" ? "ics" : "csv",
        text: payload.text,
        fileName: payload.fileName,
        createFollowUps: false,
      };
    default:
      return null;
  }
}

export type RunResult = { message: string };

/**
 * Run every reviewed step, one after another.
 *
 * Each step is awaited to its terminal snapshot before the next starts, which is what keeps
 * the runner's single-job guard satisfied without the queue having to know about it.
 */
export async function runQueue(): Promise<RunResult> {
  // A file whose preview found nobody to import can never run — `nextRunnable` requires a
  // selection — so it would sit in the list forever and make the button's count a lie.
  // Skipping it up front keeps the count, the step totals and the summary all honest.
  let items = state.items;
  for (const item of items) {
    if (item.status === "needs_review" && !(item.ids?.length ?? 0)) {
      items = advance(items, item.id, { status: "skipped" });
    }
  }
  setState({ items, phase: "running", stopping: false });

  for (;;) {
    const item = nextRunnable(state.items);
    if (!item) break;

    // The files about the user are a few KB and one write, so they skip the job runner (no
    // progress bar, no cancel, nothing to resume) and save through their own action.
    if (isYouTarget(item.target)) {
      const payload = state.payloads.get(item.id);
      state.payloads.delete(item.id);
      if (!payload) {
        setState({ items: advance(state.items, item.id, { status: "skipped" }) });
        continue;
      }
      setState({ items: advance(state.items, item.id, { status: "running" }) });
      try {
        const res = await applyLinkedInYou({ target: item.target, text: payload.text, keys: item.ids ?? [] });
        setState({
          items: advance(
            state.items,
            item.id,
            "error" in res
              ? { status: "failed", error: res.error }
              : { status: "done", result: res.message },
          ),
        });
      } catch (err) {
        setState({
          items: advance(state.items, item.id, {
            status: "failed",
            error: friendlyError(err, IMPORT_COPY.importFailed),
          }),
        });
      }
      continue;
    }

    const input = inputFor(item);
    // The runner holds the text from here on, and nothing re-runs a step, so the queue's
    // copy (a LinkedIn export can be tens of MB) must not outlive the job it fed.
    state.payloads.delete(item.id);
    if (!input) {
      setState({ items: advance(state.items, item.id, { status: "skipped" }) });
      continue;
    }

    const remaining = state.items.filter((i) => i.status !== "skipped");
    const stepIndex = remaining.findIndex((i) => i.id === item.id) + 1;

    setState({ items: advance(state.items, item.id, { status: "running" }) });

    try {
      const jobId = startImportJob(input, {
        step: { index: stepIndex, total: remaining.length },
      });
      markQueuedImportJob(jobId);
      const final = await awaitImportJob(jobId);

      if (final.status === "completed") {
        setState({
          items: advance(state.items, item.id, {
            status: "done",
            result: final.resultMessage,
            // The row this step actually wrote. The done card is built by summing these,
            // which is what keeps it from describing somebody else's import.
            importId: final.importId,
          }),
        });
      } else if (final.status === "cancelled") {
        setState({
          items: stopAll(
            advance(state.items, item.id, {
              status: "done",
              result: final.resultMessage,
              importId: final.importId,
              // Done because the rows it wrote before the cancel are kept; stopped because it
              // did not finish. The done card needs both halves — see `QueuedImport.stopped`.
              stopped: true,
            }),
          ),
        });
        break;
      } else {
        setState({
          items: advance(state.items, item.id, {
            status: "failed",
            error: failureText(
              final.error,
              final.userFacingError,
              IMPORT_COPY.importFailed,
            ),
          }),
        });
      }
    } catch (err) {
      // A step that could not even start — the runner's single-job guard, or a thrown action.
      setState({
        items: advance(state.items, item.id, {
          status: "failed",
          error: friendlyError(err, IMPORT_COPY.importFailed),
        }),
      });
    }
  }

  // Steps a Stop skipped never reached `inputFor`. The done card outlives the page — the
  // store is module-level and only its dismiss clears it — so drop their text now.
  setState({ phase: "done", stopping: false, payloads: new Map(), exportFiles: [] });
  return { message: summaryMessage(state.items) };
}

/** Stop the run: cancel what is in flight, and never start what has not begun. */
export function stopQueue() {
  setState({ stopping: true, items: stopAll(state.items) });
  cancelImportJob();
}
