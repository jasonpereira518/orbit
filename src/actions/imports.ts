"use server";

import { requirePageUser } from "@/lib/plan-guards";
import { and, desc, eq, gt, inArray, ne, sql } from "drizzle-orm";
import { consumeDailyCap } from "@/lib/rate-limit";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import Papa from "papaparse";
import { getDb, rowsOf } from "@/db";
import { stageImportRows } from "@/lib/import-job-rows";
import { importRowProblemLine } from "@/lib/import-errors";
import {
  countImportPeople,
  listImportPeople,
  type ImportPeoplePage,
  type ImportPersonOutcome,
} from "@/lib/imports/import-people";
import {
  finishPartFromImport,
  type FinishSummary,
} from "@/lib/imports/import-finish";
import { importIdsFrom, isImportId } from "@/lib/imports/import-ids";
import { readImportJobStatus, type ImportJobStatus } from "@/lib/imports/import-job-status";
import { MAX_FACES } from "@/lib/imports/finish-scene-geometry";
import {
  performUndo,
  previewUndo,
  type UndoPreview,
  type UndoResult,
} from "@/lib/imports/import-undo";
import {
  contacts,
  gmailConnections,
  imports,
  importJobRows,
  outlookConnections,
  userSettings,
  type CalendarEventRowPayload,
  type ImportStats,
} from "@/db/schema";
import { requireUserId } from "@/lib/auth";
import { patchYou, previewYou } from "@/lib/career-profile";
import { clearCareerProfile, loadYouCurrent, saveCareerPatch } from "@/lib/career-profile-server";
import { deepReadOn } from "@/lib/deep-read";
import { isYouTarget, type YouTarget } from "@/lib/linkedin-you-shape";
import { parseInput } from "@/lib/action";
import {
  MAX_IMPORT_TEXT_CHARS,
  MAX_YOU_FILE_CHARS,
  applyLinkedInYouInputSchema,
  confirmCalendarImportInputSchema,
  listImportsInputSchema,
  previewCalendarImportInputSchema,
} from "@/lib/imports/action-input";
import { REVERT_REFUSAL_MESSAGE, describeRevert } from "@/lib/import-revert-policy";
import { revertImport } from "@/lib/import-revert";
import {
  DUPLICATE_MERGE_CONFIDENCE,
  buildDuplicateIndex,
  findDuplicateCandidatesIndexed,
} from "@/lib/duplicates";
import { runLinkedInImportJob } from "@/lib/import-job-processor";
import {
  GOOGLE_CONTACTS_IMPORT_TYPE,
  OUTLOOK_CONTACTS_IMPORT_TYPE,
  CONTACTS_FILE_IMPORT_TYPE,
  LINKEDIN_MESSAGES_IMPORT_TYPE,
  CALENDAR_ICS_IMPORT_TYPE,
  CALENDAR_CSV_IMPORT_TYPE,
  runImportJobById,
} from "@/lib/import-job-dispatch";
import {
  ENCODING_ARTIFACTS_WARNING,
  hasEncodingArtifacts,
  LinkedInExportError,
  parseLinkedInConnectionsCsv,
} from "@/lib/linkedin-connections";
import {
  ContactsFileError,
  parseContactsFile,
  type ContactsFileFormat,
} from "@/lib/contacts-file";
import {
  messageDirection,
  parseLinkedInMessagesCsv,
  participantIdentity,
  resolveConversations,
  resolveSelfIdentity,
  nameFromLinkedInSlug,
  type ParsedLinkedInMessage,
} from "@/lib/linkedin-messages";
import {
  mapCalendarCsvRow,
  parseIcsEvents,
  peopleFromEvent,
  windowCalendarEvents,
  type ParsedCalendarEvent,
} from "@/lib/calendar-import";
import {
  fetchGooglePeopleContacts,
  getValidAccessToken,
  hasContactsScope,
} from "@/lib/gmail";
import {
  fetchOutlookContacts,
  getValidAccessToken as getValidOutlookAccessToken,
  hasContactsScope as hasOutlookContactsScope,
} from "@/lib/outlook";
import { actionFailure } from "@/lib/action-failure";
import { lastCompletedImportAt } from "@/lib/import-history";
import { LINKEDIN_UPLOAD_IMPORT_TYPES } from "@/lib/import-adapters/linkedin-import-types";
import { UserFacingError } from "@/lib/errors";
import { avatarRouteUrl } from "@/lib/contact-avatar-url";
import { isDemoWorkspace } from "@/lib/demo-workspace";
import { demoAddressBookPreview, recordDemoContactsImport } from "@/lib/demo-workspace-actions";
import { RATE_LIMITS, consumeBucket, isRateLimitedError } from "@/lib/rate-limit";

function simpleHash(input: string) {
  let h = 0;
  for (let i = 0; i < input.length; i++) {
    h = (h * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(h).toString(36);
}

/**
 * Deterministic across re-imports of the same CSV: same conversation, same message date,
 * same content hashes to the same id every time, with no dependence on wall-clock time even
 * when `date` is null (an unparseable date in the export). That determinism is what makes
 * this id safe to carry straight through to `interactions.externalId` — see
 * `linkedinMessagesAdapter` — as the sole dedupe key for a re-imported conversation.
 */
function linkedInMessageExternalId(
  conversationId: string,
  date: Date | null,
  content: string,
) {
  return `li-msg:${conversationId}:${date ? date.toISOString() : "unknown"}:${simpleHash(content.slice(0, 240))}`;
}


/**
 * What a LinkedIn preview tells the person when the parser refuses a file. Only a
 * `LinkedInExportError` is forwarded word for word: anything else is a bug, or
 * PapaParse's own wording, and was never written to be read in a toast.
 */
async function linkedInExportErrorMessage(
  err: unknown,
  where: string,
): Promise<string> {
  // A LinkedInExportError is about the person's file. Anything else is a parser fault, and
  // it used to be reported to them as "is it the right export?" with no trace anywhere.
  return err instanceof LinkedInExportError
    ? err.message
    : actionFailure(
        err,
        "Couldn’t read that file — is it the LinkedIn export this card asks for?",
        where,
      );
}

type PreviewRefusal = { error: string };

/**
 * A refusal, typed rather than written as a literal. Two object literals in one inferred
 * return type get normalised — each side grows optional `undefined` copies of the other's
 * keys — and then `"error" in res` no longer narrows on the client.
 */
function refusal(message: string): PreviewRefusal {
  return { error: message };
}

// ------------------------------------------------------------ import limits


/**
 * Rows one import will stage. Well above LinkedIn's 30,000-connection maximum and the size
 * of any Address Book export, and low enough that a crafted CSV cannot create a job table
 * row per byte.
 */
const MAX_IMPORT_ROWS = 50_000;

/**
 * A job that still says `processing` after this long is stalled, not in flight (the backstop
 * resumes at six minutes). The window exists so a job that died without being reaped cannot
 * block the account's next import forever.
 */
const IMPORT_CONCURRENCY_WINDOW_MS = 15 * 60_000;

const IMPORT_TOO_LARGE = "That file is too large to import. Try splitting it into smaller files.";

function assertImportTextFits(text: string): void {
  if (typeof text !== "string" || text.length > MAX_IMPORT_TEXT_CHARS) {
    throw new UserFacingError(IMPORT_TOO_LARGE);
  }
}

function assertImportRowsFit(count: number): void {
  if (count > MAX_IMPORT_ROWS) throw new UserFacingError(IMPORT_TOO_LARGE);
}

/**
 * One server-owned import at a time. Two runs on the same account race the duplicate index
 * and can double-write the same people; the rate limit bounds the count, this bounds the
 * overlap. Demo workspaces return before this — they never create a job.
 */
async function assertNoImportInFlight(userId: string): Promise<void> {
  const db = await getDb();
  const active = await db.query.imports.findFirst({
    where: and(
      eq(imports.userId, userId),
      eq(imports.status, "processing"),
      gt(imports.updatedAt, new Date(Date.now() - IMPORT_CONCURRENCY_WINDOW_MS)),
    ),
    columns: { id: true },
  });
  if (active) {
    throw new UserFacingError(
      "An import is already running — wait for it to finish before starting another",
    );
  }
}

/** Charge a preview bucket, returning the refusal rather than throwing it at a form. */
async function chargePreviewOrRefuse(
  scope: "importPreview",
  userId: string,
): Promise<PreviewRefusal | null> {
  try {
    await consumeBucket(scope, userId, RATE_LIMITS[scope]);
    return null;
  } catch (err) {
    if (isRateLimitedError(err)) return refusal(err.message);
    throw err;
  }
}

// ------------------------------------------------------------ the files about the user

// MAX_IMPORT_TEXT_CHARS and MAX_YOU_FILE_CHARS live in `@/lib/imports/action-input`, next to
// the input schemas that sit above them (a "use server" file can export only functions).

/**
 * What a Profile / Positions / Skills / SavedJobAlerts file would change, field by field, next
 * to what Orbit holds now. Read-only. Refusals come back as data for the same reason as the
 * other previews: a thrown message is stripped in production.
 */
export async function previewLinkedInYou(target: YouTarget, text: string) {
  const userId = await requirePageUser("page.imports");
  if (!isYouTarget(target) || text.length > MAX_YOU_FILE_CHARS) {
    return refusal("That file isn’t one Orbit can read for your profile.");
  }
  try {
    const history = await deepReadOn(userId);
    return { fields: previewYou(target, text, await loadYouCurrent(userId), { history }) };
  } catch (err) {
    return refusal(await linkedInExportErrorMessage(err, "imports.preview-linkedin-you"));
  }
}

/**
 * Save the fields the person kept ticked. Re-parses the text server-side; the browser only
 * says which keys. Merges into `career_profile` one top-level key at a time, so importing
 * Skills never disturbs the headline, and writes `sender_bio` only when the patch carries one.
 */
export async function applyLinkedInYou(rawInput: { target: YouTarget; text: string; keys: string[] }) {
  const parsed = parseInput(applyLinkedInYouInputSchema, rawInput, "imports.applyLinkedInYou");
  if (!parsed.ok) return refusal(parsed.error);
  const input = parsed.value;
  const userId = await requirePageUser("page.imports");
  if (!isYouTarget(input.target) || input.text.length > MAX_YOU_FILE_CHARS) {
    return refusal("That file isn’t one Orbit can read for your profile.");
  }
  let patch: ReturnType<typeof patchYou>;
  try {
    const history = await deepReadOn(userId);
    patch = patchYou(input.target, input.text, input.keys, await loadYouCurrent(userId), new Date(), { history });
  } catch (err) {
    return refusal(await linkedInExportErrorMessage(err, "imports.apply-linkedin-you"));
  }
  if (!patch) return refusal("Nothing was selected to save.");

  await saveCareerPatch(userId, patch);
  revalidatePath("/settings");
  return { message: patch.message };
}

/** Forget everything imported from the user's LinkedIn export. Leaves what they typed alone. */
export async function clearLinkedInYou() {
  const userId = await requireUserId();
  await clearCareerProfile(userId);
  revalidatePath("/settings");
  return { ok: true as const };
}

export async function previewLinkedInCsv(csvText: string) {
  const userId = await requirePageUser("page.imports");
  const limited = await chargePreviewOrRefuse("importPreview", userId);
  if (limited) return limited;
  if (typeof csvText !== "string" || csvText.length > MAX_IMPORT_TEXT_CHARS) {
    return refusal(IMPORT_TOO_LARGE);
  }
  // parseLinkedInConnectionsCsv throws for expected validation failures (empty
  // file, wrong export type, no rows found). Server Actions strip thrown error
  // messages in production, replacing them with a generic digest — so those
  // failures must come back as data, not a throw, to reach the client's toast.
  let parsed: ReturnType<typeof parseLinkedInConnectionsCsv>;
  try {
    parsed = parseLinkedInConnectionsCsv(csvText);
  } catch (err) {
    return refusal(
      await linkedInExportErrorMessage(err, "imports.preview-linkedin"),
    );
  }
  const { columns, rows, warnings } = parsed;
  if (rows.length > MAX_IMPORT_ROWS) return refusal(IMPORT_TOO_LARGE);
  if (hasEncodingArtifacts(rows)) warnings.push(ENCODING_ARTIFACTS_WARNING);
  const db = await getDb();
  const existing = await db.query.contacts.findMany({
    where: eq(contacts.userId, userId),
    columns: {
      id: true,
      fullName: true,
      email: true,
      linkedinUrl: true,
      xHandle: true,
      company: true,
      title: true,
    },
  });

  // One index for the whole preview. Scanning `existing` per row made this an all-pairs
  // comparison with a Levenshtein in the inner loop — ~8s for a 3,000-row export against
  // 3,000 contacts, which is the everyday case once you have imported once already.
  const duplicateIndex = buildDuplicateIndex(existing);

  const people = rows.map((row, index) => {
    const fullName = `${row.firstName} ${row.lastName}`.trim();
    const dups = findDuplicateCandidatesIndexed(duplicateIndex, {
      fullName,
      email: row.email,
      linkedinUrl: row.url,
      company: row.company,
      title: row.position,
    });
    const top = dups[0];
    return {
      id: String(index),
      index,
      ...row,
      fullName,
      isRepeat: Boolean(top && top.confidence >= DUPLICATE_MERGE_CONFIDENCE),
      duplicate: top
        ? {
            id: top.contact.id,
            fullName: top.contact.fullName,
            reason: top.reason,
            confidence: top.confidence,
          }
        : null,
    };
  });

  return {
    columns,
    totalRows: people.length,
    people,
    duplicateCount: people.filter((p) => p.isRepeat).length,
    warnings,
  };
}

/**
 * Starts a server-owned LinkedIn connections import: persists the selected
 * rows once, then processes them in the background via `after()`. Survives
 * tab close/navigation — the client should poll `getImportJobStatus`.
 */
export async function startLinkedInImport(
  csvText: string,
  fileName: string,
  selectedIds?: string[],
): Promise<{ importId: string; totalRows: number }> {
  const userId = await requirePageUser("page.imports");
  assertImportTextFits(csvText);
  await consumeBucket("importStart", userId, RATE_LIMITS.importStart);
  await consumeDailyCap("importDaily", userId);
  const db = await getDb();

  const { rows } = parseLinkedInConnectionsCsv(csvText);
  assertImportRowsFit(rows.length);
  const selectedIndexes =
    selectedIds === undefined
      ? rows.map((_, i) => i)
      : selectedIds
          .map((id) => Number(id))
          .filter((i) => Number.isInteger(i) && i >= 0 && i < rows.length);

  if (selectedIndexes.length === 0) {
    throw new Error("No rows selected to import");
  }

  await assertNoImportInFlight(userId);

  const [importRow] = await db
    .insert(imports)
    .values({
      userId,
      importType: "linkedin_connections",
      fileName,
      status: "processing",
      totalRows: selectedIndexes.length,
      stats: {},
    })
    .returning();

  await stageImportRows(
    selectedIndexes.map((index) => {
      const row = rows[index];
      return {
        importId: importRow.id,
        userId,
        rowIndex: index,
        payload: {
          index,
          firstName: row.firstName,
          lastName: row.lastName,
          email: row.email,
          company: row.company,
          position: row.position,
          connectedOn: row.connectedOn,
          url: row.url,
        },
      };
    }),
  );

  after(() => runLinkedInImportJob(importRow.id).catch(() => {}));

  revalidatePath("/capture");

  return { importId: importRow.id, totalRows: selectedIndexes.length };
}

export type { ImportJobStatus } from "@/lib/imports/import-job-status";

/** One row's worth of trouble, named for the person rather than for the database. */
export type ImportRowProblem = {
  status: "failed" | "skipped";
  /** Who the row was about, when the payload says. */
  who: string | null;
  reason: string;
};

export type ImportDetail = {
  item: ImportHistoryItem;
  counts: { done: number; skipped: number; failed: number; pending: number };
  problems: ImportRowProblem[];
  /** Problems beyond the ones listed. */
  moreProblems: number;
  /** How many distinct people this import added, and how many it matched to someone already here. */
  people: { added: number; existing: number };
};

/** Problem rows shown before it stops being a list and starts being a dump. */
const IMPORT_PROBLEM_SAMPLE = 25;

/**
 * Everything the detail sheet shows for one import.
 *
 * This is the first thing anywhere to read `import_job_rows.error_message`. The engine has
 * been writing a per-row reason all along — which row, and why — and until now the only
 * signal a person got was an aggregate count with no way to find out what was in it.
 *
 * Rows survive as long as the import does (they cascade with it, and `purgeUserData` covers
 * them), so this works for old imports too.
 */
export async function getImportDetail(
  importId: string,
): Promise<ImportDetail | null> {
  const userId = await requireUserId();
  // Not a uuid, so not an import: "no such import" is the true answer, not a failed cast.
  if (!isImportId(importId)) return null;
  const db = await getDb();

  // The import row and both row reads go out together: none needs another's result, and
  // each is scoped to `userId` on its own, so for an import that is missing or someone
  // else's they read nothing and the answer is still null below. Only the people count waits,
  // because it needs the import's `created_at`.
  const [row, groupedResult, problemResult] = await Promise.all([
    db.query.imports.findFirst({
      where: and(eq(imports.id, importId), eq(imports.userId, userId)),
    }),
    // One grouped count, served by `import_job_rows_import_status_idx`.
    db
      .select({ status: importJobRows.status, n: sql<number>`count(*)::int` })
      .from(importJobRows)
      .where(
        and(
          eq(importJobRows.importId, importId),
          eq(importJobRows.userId, userId),
        ),
      )
      .groupBy(importJobRows.status),
    db
      .select({
        status: importJobRows.status,
        payload: importJobRows.payload,
        errorMessage: importJobRows.errorMessage,
      })
      .from(importJobRows)
      .where(
        and(
          eq(importJobRows.importId, importId),
          eq(importJobRows.userId, userId),
          inArray(importJobRows.status, ["failed", "skipped"]),
        ),
      )
      .orderBy(importJobRows.rowIndex)
      .limit(IMPORT_PROBLEM_SAMPLE),
  ]);
  if (!row) return null;

  const grouped = rowsOf<{ status: string; n: number }>(groupedResult);

  const counts = { done: 0, skipped: 0, failed: 0, pending: 0 };
  for (const g of grouped) {
    if (g.status === "done") counts.done += g.n;
    else if (g.status === "skipped") counts.skipped += g.n;
    else if (g.status === "failed") counts.failed += g.n;
    else counts.pending += g.n;
  }

  const problemRows = rowsOf<{
    status: string;
    payload: unknown;
    errorMessage: string | null;
  }>(problemResult);

  const problems: ImportRowProblem[] = problemRows.map((r) => ({
    status: r.status === "failed" ? "failed" : "skipped",
    who: nameFromRowPayload(r.payload),
    // Mapped here rather than in the client so a raw driver string never crosses the wire.
    // Orbit's own row copy (a Drive doc's skip reason) passes through as written.
    reason: importRowProblemLine(
      r.status === "failed" ? "failed" : "skipped",
      r.errorMessage,
    ),
  }));

  const totalProblems = counts.failed + counts.skipped;
  const people = await countImportPeople(userId, importId, row.createdAt);

  return {
    item: {
      id: row.id,
      importType: row.importType,
      fileName: row.fileName,
      status: row.status,
      totalRows: row.totalRows,
      rowsProcessed: row.rowsProcessed,
      contactsCreated: row.contactsCreated,
      contactsUpdated: row.contactsUpdated,
      duplicatesFound: row.duplicatesFound,
      errorMessage: row.errorMessage,
      createdAt: row.createdAt,
      stats: {
        skipped: row.stats?.skipped,
        blockedByPlan: row.stats?.blockedByPlan,
        failedRows: row.stats?.failedRows,
        interactionsLogged: row.stats?.interactionsLogged,
        remindersCreated: row.stats?.remindersCreated,
        messagesImported: row.stats?.messagesImported,
        meetingsLogged: row.stats?.meetingsLogged,
        errorCode: row.stats?.errorCode,
        docsRead: row.stats?.docsRead,
        docsAlreadyImported: row.stats?.docsAlreadyImported,
        flaggedCommitments: row.stats?.flaggedCommitments,
        // Without these the sheet goes on offering an undo for an import that has already
        // had one — the row beside it, which reads the same fields through `listImports`,
        // would say "Undone" at the same moment.
        undoneAt: row.stats?.undoneAt,
        undoneRemoved: row.stats?.undoneRemoved,
        undoneKept: row.stats?.undoneKept,
        filesSaved: row.stats?.filesSaved,
        filesTooLarge: row.stats?.filesTooLarge,
        filesPrivate: row.stats?.filesPrivate,
        targetsAdded: row.stats?.targetsAdded,
        backgroundAdded: row.stats?.backgroundAdded,
      },
    },
    counts,
    problems,
    moreProblems: Math.max(0, totalProblems - problems.length),
    people,
  };
}

/** One page of the people an import added, or matched to someone already here. */
export async function getImportPeople(
  importId: string,
  outcome: ImportPersonOutcome,
  offset = 0,
): Promise<ImportPeoplePage> {
  const userId = await requireUserId();
  if (!isImportId(importId)) return { people: [], hasMore: false };
  return listImportPeople(userId, importId, outcome, offset);
}

/** What the done card shows for the most recent completed import. See `finishCopy` in
 *  `import-finish.ts` for how these numbers become words. */
export type LatestFinishedImport = FinishSummary & {
  /** Set once this import's undo has run — Task 9 checks this before rendering the card. */
  undoneAt: string | null;
  /** Up to `MAX_FACES` of the people it added, for the swarm scene. */
  avatars: { contactId: string; name: string; photo: string | null }[];
};

/**
 * One import row, as the done card's arithmetic.
 *
 * Shared by both entry points below so the refresh path and the just-finished-a-run path
 * cannot drift into two readings of the same row.
 */
async function finishForImport(
  userId: string,
  row: typeof imports.$inferSelect,
): Promise<LatestFinishedImport> {
  const people = await listImportPeople(userId, row.id, "added", 0);
  return {
    // The numbers themselves are `finishPartFromImport`'s, in the pure finish module, where
    // a smoke can hold them — this adds only what needs the database.
    ...finishPartFromImport(row),
    undoneAt: row.stats?.undoneAt ?? null,
    avatars: people.people.slice(0, MAX_FACES).map((p) => ({
      contactId: p.id,
      name: p.name,
      // Right after an import almost nobody has a stored photo yet — the backfill runs later —
      // so a face that can be looked up is pointed at the on-demand route. Its initials turn
      // into the photo if one comes back, and stay initials on a miss.
      photo: p.profileImageUrl ?? (p.canResolvePhoto ? avatarRouteUrl(p.id, null) : null),
    })),
  };
}

/**
 * The most recent completed import, shaped for the done card. Null once there isn't one.
 *
 * This is the REFRESH path only — the card a person comes back to. While a run is still in the
 * page's memory the queue asks `getFinishedImportsFor` with the ids that run actually wrote,
 * because "newest on the account" is not the same claim and has been wrong in both directions:
 * a drop of unreadable files, or a run whose every step broke, would otherwise celebrate
 * somebody else's import and offer a button into its people.
 */
export async function getLatestFinishedImport(): Promise<LatestFinishedImport | null> {
  const userId = await requireUserId();
  const db = await getDb();
  const row = await db.query.imports.findFirst({
    where: and(eq(imports.userId, userId), eq(imports.status, "completed")),
    orderBy: [desc(imports.createdAt)],
  });
  if (!row) return null;
  return finishForImport(userId, row);
}

/** A run's ids are one per queued step, and a drop is capped well below this. */
const MAX_RUN_IMPORTS = 12;

/**
 * The imports a single run produced, each shaped for the done card.
 *
 * Returned as parts rather than pre-summed: `mergeFinishSummaries` is pure and already carries
 * the rule (and its own smoke), so the arithmetic stays in one testable place. Rows that are
 * not this user's, not completed, or already undone simply do not come back — an empty array
 * is a run with nothing to celebrate, and the caller draws no card.
 */
export async function getFinishedImportsFor(
  importIds: string[],
): Promise<LatestFinishedImport[]> {
  // Only uuid-shaped ids reach `inArray` on a uuid column: one forged id would otherwise fail
  // the cast and take the whole run's card down with it.
  const wanted = importIdsFrom(importIds).slice(0, MAX_RUN_IMPORTS);
  if (!wanted.length) return [];
  const userId = await requireUserId();
  const db = await getDb();
  const rows = await db.query.imports.findMany({
    where: and(
      eq(imports.userId, userId),
      eq(imports.status, "completed"),
      inArray(imports.id, wanted),
    ),
  });
  // Back into the order the steps ran in — `findMany` has no reason to preserve it, and the
  // sources line is "From Connections.csv and messages.csv", not whatever Postgres returned.
  const byId = new Map(rows.map((row) => [row.id, row]));
  const ordered = wanted
    .map((id) => byId.get(id))
    .filter((row): row is NonNullable<typeof row> => Boolean(row))
    .filter((row) => !row.stats?.undoneAt);
  return Promise.all(ordered.map((row) => finishForImport(userId, row)));
}

/** Preview of what undoing this import would remove — see `previewUndo` in `import-undo.ts`. */
export async function previewImportUndo(importId: string): Promise<UndoPreview | null> {
  const userId = await requireUserId();
  // The same answer as an import that does not exist, which the dialog already handles.
  if (!isImportId(importId)) return null;
  return previewUndo(userId, importId);
}

/**
 * Wall-clock ceiling on the whole undo, across every `performUndo` call this action makes —
 * well inside the route's own 300s `maxDuration`. `performUndo`'s own budget
 * (`UNDO_BUDGET_MS`, ~20s) bounds ONE invocation so a single call can't blow past a request's
 * time limit on its own; this bounds how long THIS action spends draining the whole job
 * before handing back to the caller. Both exist because a large enough import still needs
 * more than one round trip, and neither layer alone can promise "finished" in one request —
 * this loop drains what it can inside its ceiling, and a caller that gets back `done: false`
 * is expected to call `undoImport` again (see `UndoResult.done`'s own doc comment).
 */
const UNDO_ACTION_BUDGET_MS = 120_000;

/**
 * Undo an import: remove the people it created, if nobody has touched them since. Loops on
 * `performUndo` while it reports `done: false` (a budget-exhausted single call, not a
 * finished one — see `UNDO_ACTION_BUDGET_MS` above), accumulating `removed` across calls, so
 * a caller only needs to retry when even 120s wasn't enough to finish a very large import.
 */
export async function undoImport(importId: string): Promise<UndoResult> {
  const userId = await requireUserId();
  // What `performUndo` answers for an import it cannot find: nothing removed, nothing left.
  if (!isImportId(importId)) return { removed: 0, kept: 0, done: true, remaining: 0 };
  await consumeBucket("importUndo", userId, RATE_LIMITS.importUndo);
  const startedAt = Date.now();
  let removed = 0;
  let result: UndoResult = { removed: 0, kept: 0, done: true, remaining: 0 };
  do {
    result = await performUndo(userId, importId);
    removed += result.removed;
  } while (!result.done && Date.now() - startedAt < UNDO_ACTION_BUDGET_MS);
  revalidatePath("/capture");
  // The people just removed were on the People list too — and the done card's own button
  // links there, filtered to this import.
  revalidatePath("/contacts");
  return { ...result, removed };
}

/** A person's name out of whichever row payload this import type stages. */
function nameFromRowPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  const candidates = [
    p.fullName,
    p.name,
    p.displayName,
    p.title,
    p.summary,
    p.email,
    p.from,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
  }
  const first = typeof p.firstName === "string" ? p.firstName : "";
  const last = typeof p.lastName === "string" ? p.lastName : "";
  const joined = `${first} ${last}`.trim();
  return joined || null;
}

/** Read-only status poll for a server-owned import job (see `startLinkedInImport`). */
export async function getImportJobStatus(
  importId: string,
): Promise<ImportJobStatus> {
  const userId = await requireUserId();
  const status = await readImportJobStatus(userId, importId);
  if (!status) throw new Error("Import session not found");
  return status;
}

/** Stop a processing import; rows already written are kept. */
export async function cancelImportSession(importId: string) {
  const userId = await requireUserId();
  if (!isImportId(importId)) throw new Error("Import session not found");
  const db = await getDb();
  const existing = await db.query.imports.findFirst({
    where: and(eq(imports.id, importId), eq(imports.userId, userId)),
  });
  if (!existing) throw new Error("Import session not found");
  if (existing.status !== "processing") return existing;

  const [updated] = await db
    .update(imports)
    .set({
      status: "cancelled",
      updatedAt: new Date(),
    })
    .where(and(eq(imports.id, importId), eq(imports.userId, userId)))
    .returning();

  revalidatePath("/");
  revalidatePath("/contacts");
  revalidatePath("/capture");
  revalidatePath("/graph");
  revalidatePath("/chat");
  return updated;
}

/**
 * The user's own LinkedIn URL, as they entered it in settings.
 *
 * Handed to `resolveSelfIdentity` so it never has to guess who owns an export. Both the
 * preview and the import must pass the same value: if one infers an owner and the other is
 * told one, the review screen can show a sent/received split that the written rows contradict.
 */
async function storedSelfLinkedInUrl(userId: string): Promise<string | null> {
  const db = await getDb();
  const settings = await db.query.userSettings.findFirst({
    where: eq(userSettings.userId, userId),
    columns: { socialLinks: true },
  });
  return settings?.socialLinks?.linkedin?.trim() || null;
}

/**
 * Refusals come back as `{ error }` data rather than a throw, for the reason
 * `previewLinkedInCsv` gives: a thrown message never survives production, and "This looks
 * like a Connections export" is only worth writing if it reaches the person.
 */
export async function previewLinkedInMessagesCsv(csvText: string) {
  const userId = await requirePageUser("page.imports");
  const limited = await chargePreviewOrRefuse("importPreview", userId);
  if (limited) return limited;
  if (typeof csvText !== "string" || csvText.length > MAX_IMPORT_TEXT_CHARS) {
    return refusal(IMPORT_TOO_LARGE);
  }
  let parsed: ReturnType<typeof parseLinkedInMessagesCsv>;
  try {
    parsed = parseLinkedInMessagesCsv(csvText);
  } catch (err) {
    return refusal(
      await linkedInExportErrorMessage(
        err,
        "imports.preview-linkedin-messages",
      ),
    );
  }
  const { columns, messages } = parsed;
  if (!messages.length) {
    return refusal(
      "No messages found in that file — upload messages.csv from your LinkedIn data download",
    );
  }
  if (messages.length > MAX_IMPORT_ROWS) return refusal(IMPORT_TOO_LARGE);

  const db = await getDb();
  const [existing, storedSelfUrl] = await Promise.all([
    db.query.contacts.findMany({
      where: eq(contacts.userId, userId),
      columns: {
        id: true,
        fullName: true,
        email: true,
        linkedinUrl: true,
        xHandle: true,
        company: true,
        title: true,
      },
    }),
    storedSelfLinkedInUrl(userId),
  ]);

  const self = resolveSelfIdentity(messages, storedSelfUrl);
  const conversations = resolveConversations(
    messages,
    existing,
    self.url || null,
  );

  // Per-thread sent/received split, so an inverted owner guess is visible on the review
  // screen rather than discovered later in twenty thousand mislabelled rows.
  const directionByConversation = new Map<
    string,
    { sent: number; received: number }
  >();
  for (const m of messages) {
    const direction = messageDirection(m, self);
    if (!direction || !m.conversationId) continue;
    const split = directionByConversation.get(m.conversationId) || {
      sent: 0,
      received: 0,
    };
    if (direction === "out") split.sent += 1;
    else split.received += 1;
    directionByConversation.set(m.conversationId, split);
  }

  const people = conversations.map((c) => ({
    id: c.conversationId,
    conversationId: c.conversationId,
    title: c.conversationTitle,
    messageCount: c.messageCount,
    sentByYou: directionByConversation.get(c.conversationId)?.sent ?? null,
    receivedFromThem:
      directionByConversation.get(c.conversationId)?.received ?? null,
    latestDate: c.latestDate?.toISOString() ?? null,
    sampleContent: c.sampleContent,
    match: c.match,
    willCreate: !c.match && !!c.primaryUrl,
    isRepeat: Boolean(c.match),
    displayName:
      c.match?.fullName ||
      c.primaryName ||
      (c.primaryUrl ? nameFromLinkedInSlug(c.primaryUrl) : "Unknown"),
    linkedinUrl: c.primaryUrl,
  }));

  const matched = people.filter((c) => c.isRepeat);
  const unmatched = people.filter((c) => !c.isRepeat);

  return {
    columns,
    totalMessages: messages.length,
    totalConversations: people.length,
    matchedCount: matched.length,
    unmatchedCount: unmatched.length,
    people,
    // keep legacy key
    preview: people,
  };
}

/**
 * Starts a server-owned LinkedIn messages import: parses the CSV and resolves every
 * conversation's primary participant exactly **once**, writes one job row per selected
 * conversation, and hands them to the engine in the background via `after()`. Survives tab
 * close/navigation — the client should poll `getImportJobStatus`, same as `startLinkedInImport`.
 *
 * This replaces an importer that re-uploaded and re-parsed the whole CSV, and re-fetched
 * every contact, once per client-side batch of `IMPORT_BATCH_SIZE` conversations. Parsing
 * once here and letting the engine's own chunked, resumable loop (Tasks 10-13) own the
 * duplicate matching and the writes is what fixes that — the same shape as
 * `confirmGoogleContactsImport` and `confirmOutlookContactsImport`.
 *
 * `resolveConversations` is called with an empty `existing` list rather than a real contacts
 * fetch: its `match` field (used by the old per-row importer to decide create-vs-merge) is
 * unused here — the engine's own indexed duplicate matching (`identity()` below) makes that
 * decision instead, from one bulk contacts query per job rather than one per conversation.
 * Everything else `resolveConversations` computes (primary participant, display name,
 * per-conversation message grouping) is still needed and is CPU-only, not a DB round trip.
 */
export async function startLinkedInMessagesImport(
  csvText: string,
  fileName: string,
  selectedConversationIds?: string[],
): Promise<{ importId: string; totalRows: number }> {
  const userId = await requirePageUser("page.imports");
  assertImportTextFits(csvText);
  await consumeBucket("importStart", userId, RATE_LIMITS.importStart);
  await consumeDailyCap("importDaily", userId);
  const db = await getDb();

  const { messages } = parseLinkedInMessagesCsv(csvText);
  assertImportRowsFit(messages.length);
  // Same owner the preview resolved, from the same stored URL — see `storedSelfLinkedInUrl`.
  const self = resolveSelfIdentity(
    messages,
    await storedSelfLinkedInUrl(userId),
  );
  const conversations = resolveConversations(messages, [], self.url || null);
  const selected =
    selectedConversationIds === undefined
      ? null
      : new Set(selectedConversationIds);
  const selectedConversations = selected
    ? conversations.filter((c) => selected.has(c.conversationId))
    : conversations;

  if (selectedConversations.length === 0) {
    throw new Error("No conversations selected to import");
  }

  const byConv = new Map<string, ParsedLinkedInMessage[]>();
  for (const m of messages) {
    const list = byConv.get(m.conversationId) || [];
    list.push(m);
    byConv.set(m.conversationId, list);
  }

  await assertNoImportInFlight(userId);

  const [importRow] = await db
    .insert(imports)
    .values({
      userId,
      importType: LINKEDIN_MESSAGES_IMPORT_TYPE,
      fileName,
      status: "processing",
      totalRows: selectedConversations.length,
      stats: {},
    })
    .returning();

  await stageImportRows(
    selectedConversations.map((conv, index) => {
      const identity = participantIdentity(conv);
      const msgs = byConv.get(conv.conversationId) || [];
      return {
        importId: importRow.id,
        userId,
        rowIndex: index,
        payload: {
          kind: "linkedin_message_thread" as const,
          conversationId: conv.conversationId,
          fullName: identity?.fullName ?? "",
          firstName: identity?.firstName ?? "",
          lastName: identity?.lastName ?? "",
          linkedinUrl: identity?.linkedinUrl ?? "",
          messages: msgs
            .filter((m) => m.content.trim())
            .map((m) => ({
              id: linkedInMessageExternalId(
                conv.conversationId,
                m.parsedDate,
                m.content,
              ),
              body: m.content,
              // `null`, not an epoch sentinel: an unparseable date must be excluded from
              // the conversation's date range, not silently reported as 1970 (see
              // `LinkedInMessageThreadRowPayload.messages`).
              sentAt: m.parsedDate ? m.parsedDate.toISOString() : null,
              // Deliberately NOT part of `linkedInMessageExternalId` above. That id hashes
              // (conversation, date, content), so a re-upload reproduces it exactly and the
              // engine's ON CONFLICT DO UPDATE writes direction onto rows imported before
              // this column existed. Hashing direction would make those inserts instead,
              // duplicating every message rather than backfilling it.
              direction: messageDirection(m, self),
            })),
        },
      };
    }),
  );

  after(() => runImportJobById(importRow.id).catch(() => {}));

  revalidatePath("/capture");

  return { importId: importRow.id, totalRows: selectedConversations.length };
}

/** What the history list actually renders. Everything else stays on the server. */
export type ImportHistoryItem = {
  id: string;
  importType: string;
  fileName: string | null;
  status: string;
  totalRows: number | null;
  rowsProcessed: number | null;
  contactsCreated: number | null;
  contactsUpdated: number | null;
  duplicatesFound: number | null;
  errorMessage: string | null;
  createdAt: Date;
  stats: {
    skipped?: number;
    blockedByPlan?: number;
    failedRows?: number;
    interactionsLogged?: number;
    remindersCreated?: number;
    messagesImported?: number;
    meetingsLogged?: number;
    errorCode?: string;
    docsRead?: number;
    docsAlreadyImported?: number;
    flaggedCommitments?: NonNullable<ImportStats["flaggedCommitments"]>;
    /** Set once this import's undo finished — the row then says so instead of its chips. */
    undoneAt?: string;
    undoneRemoved?: number;
    undoneKept?: number;
    /** A LinkedIn export: see `ImportStats.filesSaved`. */
    filesSaved?: number;
    filesTooLarge?: number;
    filesPrivate?: number;
    targetsAdded?: number;
    backgroundAdded?: number;
  };
};

/**
 * Rows per page. History is a record, not a feed — nobody scrolls past a screenful.
 *
 * Deliberately not exported: this is a "use server" file, and a single non-async export makes
 * every export in it fail to compile. TypeScript does not catch that.
 */
const IMPORT_HISTORY_PAGE = 25;

/**
 * Recent imports, narrowed to what the list draws.
 *
 * Two things were wrong with returning the rows whole. It had no limit, and it selected the
 * entire `stats` blob — which for a multi-chunk messages import carries `touchedContactIds`,
 * an array of every contact UUID the job touched. Those went straight into the RSC payload of
 * a page that never reads them. The `(user_id, created_at)` index already backs the ordering.
 */
export async function listImports(
  rawOptions: { limit?: number; offset?: number; importTypes?: string[] } = {},
): Promise<ImportHistoryItem[]> {
  const parsed = parseInput(listImportsInputSchema, rawOptions, "imports.listImports");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const options = parsed.value ?? {};
  const userId = await requireUserId();
  const db = await getDb();
  // One source's history (the LinkedIn integration page). Bounded like `limit`: it is a client
  // argument.
  const types = Array.isArray(options.importTypes)
    ? options.importTypes.filter((t): t is string => typeof t === "string" && t.length <= 64).slice(0, 10)
    : [];
  const rows = await db.query.imports.findMany({
    // A `staging` chat import is an upload still in flight (or abandoned, and swept in a
    // day): nothing has been imported yet, so it is not history.
    where: and(
      eq(imports.userId, userId),
      ne(imports.status, "staging"),
      types.length ? inArray(imports.importType, types) : undefined,
    ),
    orderBy: (i, { desc }) => [desc(i.createdAt)],
    // Arguments to a server action come from any client: bounded, so one call can't page the table.
    limit: Math.min(Math.max(Math.trunc(Number(options.limit) || IMPORT_HISTORY_PAGE), 1), 200),
    offset: Math.max(Math.trunc(Number(options.offset) || 0), 0),
    columns: {
      id: true,
      importType: true,
      fileName: true,
      status: true,
      totalRows: true,
      rowsProcessed: true,
      contactsCreated: true,
      contactsUpdated: true,
      duplicatesFound: true,
      errorMessage: true,
      createdAt: true,
      stats: true,
    },
  });

  return rows.map((r) => ({
    ...r,
    // Picked field by field rather than spread: `stats` is where `touchedContactIds` lives.
    stats: {
      skipped: r.stats?.skipped,
      blockedByPlan: r.stats?.blockedByPlan,
      failedRows: r.stats?.failedRows,
      interactionsLogged: r.stats?.interactionsLogged,
      remindersCreated: r.stats?.remindersCreated,
      messagesImported: r.stats?.messagesImported,
      meetingsLogged: r.stats?.meetingsLogged,
      errorCode: r.stats?.errorCode,
      docsRead: r.stats?.docsRead,
      docsAlreadyImported: r.stats?.docsAlreadyImported,
      flaggedCommitments: r.stats?.flaggedCommitments,
      undoneAt: r.stats?.undoneAt,
      undoneRemoved: r.stats?.undoneRemoved,
      undoneKept: r.stats?.undoneKept,
      filesSaved: r.stats?.filesSaved,
      filesTooLarge: r.stats?.filesTooLarge,
      filesPrivate: r.stats?.filesPrivate,
      targetsAdded: r.stats?.targetsAdded,
      backgroundAdded: r.stats?.backgroundAdded,
    },
  }));
}

/** When the last LinkedIn import finished — the LinkedIn line on the Integrations overview. */
export async function getLastLinkedInImportAt(): Promise<Date | null> {
  const userId = await requireUserId();
  return lastCompletedImportAt(userId, LINKEDIN_UPLOAD_IMPORT_TYPES);
}

export async function previewCalendarImport(rawPayload: {
  kind: "ics" | "csv";
  text: string;
}) {
  const parsedPayload = parseInput(previewCalendarImportInputSchema, rawPayload, "imports.previewCalendarImport");
  if (!parsedPayload.ok) throw new UserFacingError(parsedPayload.error);
  const payload = parsedPayload.value;
  const userId = await requirePageUser("page.imports");
  await consumeBucket("importPreview", userId, RATE_LIMITS.importPreview);
  assertImportTextFits(payload.text);
  const db = await getDb();
  const existing = await db.query.contacts.findMany({
    where: eq(contacts.userId, userId),
    columns: {
      id: true,
      fullName: true,
      email: true,
      linkedinUrl: true,
      xHandle: true,
      company: true,
      title: true,
    },
  });

  let events: ParsedCalendarEvent[] = [];

  if (payload.kind === "ics") {
    events = parseIcsEvents(payload.text);
  } else {
    const parsed = Papa.parse<Record<string, string>>(payload.text, {
      header: true,
      skipEmptyLines: true,
    });
    events = parsed.data.map((row, i) => {
      const mapped = mapCalendarCsvRow(row);
      const attendees = mapped.attendees
        .split(/[,;]/)
        .map((part) => {
          const emailMatch = part.match(/([\w.+-]+@[\w.-]+)/);
          return {
            name: part.replace(/<[^>]+>/, "").trim(),
            email: (emailMatch?.[1] || "").toLowerCase(),
          };
        })
        .filter((p) => p.email || p.name);
      return {
        uid: `csv-${i}-${mapped.summary}`,
        summary: mapped.summary,
        description: mapped.description,
        location: mapped.location,
        start: mapped.start,
        end: mapped.end,
        attendees,
        organizer: null,
      } satisfies ParsedCalendarEvent;
    });
  }

  // One-time calendar upload: reach back CALENDAR_BACKFILL_DAYS.
  const windowed = windowCalendarEvents(events);
  assertImportRowsFit(events.length);

  const duplicateIndex = buildDuplicateIndex(existing);

  const preview = windowed.slice(0, 40).map((event) => {
    const people = peopleFromEvent(event);
    const matches = people
      .map((person) => {
        const dups = findDuplicateCandidatesIndexed(duplicateIndex, {
          fullName: person.name || undefined,
          email: person.email || undefined,
        });
        return dups[0]
          ? {
              person,
              contactId: dups[0].contact.id,
              fullName: dups[0].contact.fullName,
              reason: dups[0].reason,
            }
          : { person, contactId: null, fullName: null, reason: null };
      })
      .filter((m) => m.contactId || m.person.email || m.person.name);

    return {
      uid: event.uid,
      summary: event.summary || "(untitled event)",
      start: event.start?.toISOString() ?? null,
      attendeeCount: people.length,
      matchedContacts: matches.filter((m) => m.contactId).length,
      matches: matches.slice(0, 6),
    };
  });

  return {
    totalEvents: events.length,
    windowedEvents: windowed.length,
    matchedEventCount: preview.filter((p) => p.matchedContacts > 0).length,
    preview,
  };
}

/**
 * Starts a server-owned calendar import: parses and windows the file once, explodes every
 * windowed event into one job row per (event, attendee) pair — see
 * `CalendarEventRowPayload`'s doc comment for why a pair, not one row per event — and hands
 * them to the engine in the background via `after()`. Survives tab close/navigation — the
 * client should poll `getImportJobStatus`, same as `startLinkedInImport`.
 *
 * This replaces an importer the client drove chunk by chunk (`chunk: { offset, limit }`),
 * accumulating `meetingsLogged`/`contactsMatched` across calls and re-querying every one of
 * the user's contacts on every chunk to check `dups[0].confidence < 0.6` and read
 * `lastInteractionAt`/`firstInteractionAt` off whichever contact matched. The engine's own
 * duplicate index (built once per job) and `calendarAdapter.toMerge`'s
 * `bulkMergeContactsForUser`-based widening (see that adapter's comments) replace both of
 * those, the same shape as `confirmGoogleContactsImport` and `startLinkedInMessagesImport`.
 */
export async function confirmCalendarImport(rawPayload: {
  kind: "ics" | "csv";
  text: string;
  fileName: string;
  createFollowUps?: boolean;
}): Promise<{ importId: string; totalRows: number }> {
  const parsedPayload = parseInput(confirmCalendarImportInputSchema, rawPayload, "imports.confirmCalendarImport");
  if (!parsedPayload.ok) throw new UserFacingError(parsedPayload.error);
  const payload = parsedPayload.value;
  const userId = await requirePageUser("page.imports");
  assertImportTextFits(payload.text);
  await consumeBucket("importStart", userId, RATE_LIMITS.importStart);
  await consumeDailyCap("importDaily", userId);
  const db = await getDb();
  const createFollowUps = payload.createFollowUps !== false;

  let events: ParsedCalendarEvent[] = [];
  if (payload.kind === "ics") {
    events = parseIcsEvents(payload.text);
  } else {
    const parsed = Papa.parse<Record<string, string>>(payload.text, {
      header: true,
      skipEmptyLines: true,
    });
    events = parsed.data.map((row, i) => {
      const mapped = mapCalendarCsvRow(row);
      const attendees = mapped.attendees
        .split(/[,;]/)
        .map((part) => {
          const emailMatch = part.match(/([\w.+-]+@[\w.-]+)/);
          return {
            name: part.replace(/<[^>]+>/, "").trim(),
            email: (emailMatch?.[1] || "").toLowerCase(),
          };
        })
        .filter((p) => p.email || p.name);
      return {
        uid: `csv-${i}-${mapped.summary}`,
        summary: mapped.summary,
        description: mapped.description,
        location: mapped.location,
        start: mapped.start,
        end: mapped.end,
        attendees,
        organizer: null,
      } satisfies ParsedCalendarEvent;
    });
  }

  // Same one-time-upload backfill window as previewCalendarImport, so a confirm always
  // processes exactly what the preview showed.
  const windowed = windowCalendarEvents(events);

  // One row per (event, attendee) pair — see `CalendarEventRowPayload`'s doc comment. An
  // event with no attendees and no organizer contributes no rows at all, same as it
  // contributed nothing for the old importer's per-event `people.length === 0` skip.
  const rowPayloads: CalendarEventRowPayload[] = [];
  for (const event of windowed) {
    for (const person of peopleFromEvent(event)) {
      rowPayloads.push({
        kind: "calendar_event",
        eventUid: event.uid,
        summary: event.summary,
        description: event.description,
        location: event.location,
        start: event.start ? event.start.toISOString() : null,
        end: event.end ? event.end.toISOString() : null,
        attendeeName: person.name,
        attendeeEmail: person.email,
        createFollowUps,
      });
    }
  }

  assertImportRowsFit(rowPayloads.length);
  await assertNoImportInFlight(userId);

  const [importRow] = await db
    .insert(imports)
    .values({
      userId,
      importType:
        payload.kind === "ics"
          ? CALENDAR_ICS_IMPORT_TYPE
          : CALENDAR_CSV_IMPORT_TYPE,
      fileName: payload.fileName,
      status: "processing",
      totalRows: rowPayloads.length,
      stats: {},
    })
    .returning();

  if (rowPayloads.length > 0) {
    await stageImportRows(
      rowPayloads.map((rowPayload, index) => ({
        importId: importRow.id,
        userId,
        rowIndex: index,
        payload: rowPayload,
      })),
    );
  }

  after(() => runImportJobById(importRow.id).catch(() => {}));
  revalidatePath("/capture");

  return { importId: importRow.id, totalRows: rowPayloads.length };
}

export type GoogleContactPerson = {
  id: string;
  fullName: string;
  company: string;
  title: string;
  email: string;
  phone: string;
  photoUrl: string | null;
  isRepeat: boolean;
  duplicate: {
    id: string;
    fullName: string;
    reason: string;
    confidence: number;
  } | null;
};

export async function previewGoogleContacts(): Promise<{
  connected: boolean;
  contactsScopeGranted: boolean;
  people: GoogleContactPerson[];
}> {
  const userId = await requirePageUser("page.imports");
  if (await isDemoWorkspace(userId)) {
    return { connected: true, contactsScopeGranted: true, people: await demoAddressBookPreview(userId) };
  }
  const db = await getDb();
  const conn = await db.query.gmailConnections.findFirst({
    where: and(
      eq(gmailConnections.userId, userId),
      eq(gmailConnections.status, "active"),
    ),
  });
  if (!conn) {
    return { connected: false, contactsScopeGranted: false, people: [] };
  }
  if (!hasContactsScope(conn.scopes)) {
    return { connected: true, contactsScopeGranted: false, people: [] };
  }

  await consumeBucket("importPreview", userId, RATE_LIMITS.importPreview);
  const accessToken = await getValidAccessToken(userId);
  const googleContacts = await fetchGooglePeopleContacts(accessToken);

  const existing = await db.query.contacts.findMany({
    where: eq(contacts.userId, userId),
    columns: {
      id: true,
      fullName: true,
      email: true,
      linkedinUrl: true,
      xHandle: true,
      company: true,
      title: true,
    },
  });

  const duplicateIndex = buildDuplicateIndex(existing);

  const people = googleContacts.map((p) => {
    const dups = findDuplicateCandidatesIndexed(duplicateIndex, {
      fullName: p.fullName,
      email: p.email,
      company: p.company,
      title: p.title,
    });
    const top = dups[0];
    return {
      id: p.resourceName,
      fullName: p.fullName,
      company: p.company,
      title: p.title,
      email: p.email,
      phone: p.phone,
      photoUrl: p.photoUrl,
      isRepeat: Boolean(top && top.confidence >= DUPLICATE_MERGE_CONFIDENCE),
      duplicate: top
        ? {
            id: top.contact.id,
            fullName: top.contact.fullName,
            reason: top.reason,
            confidence: top.confidence,
          }
        : null,
    };
  });

  return { connected: true, contactsScopeGranted: true, people };
}

/**
 * Starts a server-owned Google Contacts import: snapshots the selected contacts once, then
 * hands them to the engine in the background via `after()`. Survives tab close/navigation —
 * the client should poll `getImportJobStatus`, same as `startLinkedInImport`.
 *
 * This used to be the entire import inline, one contact at a time — a headroom count, a
 * company resolve, an insert, a tag sync, an embedding API call, and a rescore, per contact.
 * A large mailbox hit the 300s function ceiling and died with nothing recoverable. Snapshotting
 * into `import_job_rows` and letting the engine's own chunked, resumable loop (Tasks 10-12)
 * own the writes is what fixes that.
 */
export async function confirmGoogleContactsImport(
  selectedIds: string[],
): Promise<{ importId: string; totalRows: number }> {
  const userId = await requirePageUser("page.imports");
  await consumeDailyCap("importDaily", userId);
  if (await isDemoWorkspace(userId)) {
    return recordDemoContactsImport(userId, "google_contacts", selectedIds.length);
  }
  assertImportRowsFit(selectedIds.length);
  await consumeBucket("importStart", userId, RATE_LIMITS.importStart);
  const db = await getDb();

  const accessToken = await getValidAccessToken(userId);
  const googleContacts = await fetchGooglePeopleContacts(accessToken);
  const selected = new Set(selectedIds);
  const rows = googleContacts.filter((p) => selected.has(p.resourceName));
  if (rows.length === 0) throw new Error("No contacts selected to import");
  assertImportRowsFit(rows.length);
  await assertNoImportInFlight(userId);

  const [importRow] = await db
    .insert(imports)
    .values({
      userId,
      importType: GOOGLE_CONTACTS_IMPORT_TYPE,
      fileName: "Google Contacts",
      status: "processing",
      totalRows: rows.length,
      stats: {},
    })
    .returning();

  await stageImportRows(
    rows.map((row, index) => ({
      importId: importRow.id,
      userId,
      rowIndex: index,
      payload: {
        kind: "google_contact" as const,
        resourceName: row.resourceName,
        fullName: row.fullName,
        firstName: row.firstName,
        lastName: row.lastName,
        company: row.company,
        title: row.title,
        email: row.email,
        phone: row.phone,
        photoUrl: row.photoUrl ?? "",
      },
    })),
  );

  after(() => runImportJobById(importRow.id).catch(() => {}));
  revalidatePath("/capture");

  return { importId: importRow.id, totalRows: rows.length };
}

export type OutlookContactPerson = {
  id: string;
  fullName: string;
  company: string;
  title: string;
  email: string;
  phone: string;
  isRepeat: boolean;
  duplicate: {
    id: string;
    fullName: string;
    reason: string;
    confidence: number;
  } | null;
};

export async function previewOutlookContacts(): Promise<{
  connected: boolean;
  contactsScopeGranted: boolean;
  people: OutlookContactPerson[];
}> {
  const userId = await requirePageUser("page.imports");
  if (await isDemoWorkspace(userId)) {
    const people = await demoAddressBookPreview(userId);
    return {
      connected: true,
      contactsScopeGranted: true,
      people: people.map(({ photoUrl: _photo, ...p }) => p),
    };
  }
  const db = await getDb();
  const conn = await db.query.outlookConnections.findFirst({
    where: and(
      eq(outlookConnections.userId, userId),
      eq(outlookConnections.status, "active"),
    ),
  });
  if (!conn) return { connected: false, contactsScopeGranted: false, people: [] };
  if (!hasOutlookContactsScope(conn.scopes)) {
    return { connected: true, contactsScopeGranted: false, people: [] };
  }

  await consumeBucket("importPreview", userId, RATE_LIMITS.importPreview);
  const accessToken = await getValidOutlookAccessToken(userId);
  const outlookContacts = await fetchOutlookContacts(accessToken);

  const existing = await db.query.contacts.findMany({
    where: eq(contacts.userId, userId),
    columns: {
      id: true,
      fullName: true,
      email: true,
      linkedinUrl: true,
      xHandle: true,
      company: true,
      title: true,
    },
  });

  const duplicateIndex = buildDuplicateIndex(existing);

  const people = outlookContacts.map((p) => {
    const dups = findDuplicateCandidatesIndexed(duplicateIndex, {
      fullName: p.fullName,
      email: p.email,
      company: p.company,
      title: p.title,
    });
    const top = dups[0];
    return {
      id: p.id,
      fullName: p.fullName,
      company: p.company,
      title: p.title,
      email: p.email,
      phone: p.phone,
      isRepeat: Boolean(top && top.confidence >= DUPLICATE_MERGE_CONFIDENCE),
      duplicate: top
        ? {
            id: top.contact.id,
            fullName: top.contact.fullName,
            reason: top.reason,
            confidence: top.confidence,
          }
        : null,
    };
  });

  return { connected: true, contactsScopeGranted: true, people };
}

/**
 * Starts a server-owned Outlook Contacts import: snapshots the selected contacts once, then
 * hands them to the engine in the background via `after()`. Identical shape to
 * `confirmGoogleContactsImport` — see its comment for why this collapsed from a per-row loop
 * to a snapshot-and-handoff.
 */
export async function confirmOutlookContactsImport(
  selectedIds: string[],
): Promise<{ importId: string; totalRows: number }> {
  const userId = await requirePageUser("page.imports");
  await consumeDailyCap("importDaily", userId);
  if (await isDemoWorkspace(userId)) {
    return recordDemoContactsImport(userId, "outlook_contacts", selectedIds.length);
  }
  assertImportRowsFit(selectedIds.length);
  await consumeBucket("importStart", userId, RATE_LIMITS.importStart);
  const db = await getDb();

  const conn = await db.query.outlookConnections.findFirst({
    where: and(eq(outlookConnections.userId, userId), eq(outlookConnections.status, "active")),
  });
  if (!hasOutlookContactsScope(conn?.scopes)) {
    throw new UserFacingError("Allow Orbit to read your contacts first — reconnect Outlook and tick contacts access");
  }

  const accessToken = await getValidOutlookAccessToken(userId);
  const outlookContacts = await fetchOutlookContacts(accessToken);
  const selected = new Set(selectedIds);
  const rows = outlookContacts.filter((p) => selected.has(p.id));
  if (rows.length === 0) throw new Error("No contacts selected to import");
  assertImportRowsFit(rows.length);
  await assertNoImportInFlight(userId);

  const [importRow] = await db
    .insert(imports)
    .values({
      userId,
      importType: OUTLOOK_CONTACTS_IMPORT_TYPE,
      fileName: "Outlook Contacts",
      status: "processing",
      totalRows: rows.length,
      stats: {},
    })
    .returning();

  await stageImportRows(
    rows.map((row, index) => ({
      importId: importRow.id,
      userId,
      rowIndex: index,
      payload: {
        kind: "outlook_contact" as const,
        id: row.id,
        fullName: row.fullName,
        firstName: row.firstName,
        lastName: row.lastName,
        company: row.company,
        title: row.title,
        email: row.email,
        phone: row.phone,
      },
    })),
  );

  after(() => runImportJobById(importRow.id).catch(() => {}));
  revalidatePath("/capture");

  return { importId: importRow.id, totalRows: rows.length };
}

export type ContactsFilePerson = {
  id: string;
  fullName: string;
  company: string;
  title: string;
  email: string;
  phone: string;
  isRepeat: boolean;
  duplicate: {
    id: string;
    fullName: string;
    reason: string;
    confidence: number;
  } | null;
};

/**
 * Previews an uploaded address-book file (vCard or Google/Outlook contacts CSV) against the
 * user's existing contacts — the file-upload counterpart of `previewGoogleContacts`, for the
 * people who haven't connected Google or Outlook, or whose deployment can't offer OAuth at all.
 *
 * Parse failures come back as data, not a throw, for the reason `previewLinkedInCsv` spells
 * out: Server Actions replace thrown messages with a digest in production, and "This looks like
 * a LinkedIn export" is only useful if it survives the trip. Only `ContactsFileError` messages
 * are forwarded — anything else thrown by the parser is a bug, and its message was never
 * written for the person reading the toast.
 *
 * Returns only what the review list renders. The parsed rows also carry notes, which can run
 * to paragraphs each and which the confirm step re-derives from the file anyway.
 */
export async function previewContactsFile(
  text: string,
  fileName: string,
): Promise<
  | { error: string }
  | {
      format: ContactsFileFormat;
      totalRows: number;
      people: ContactsFilePerson[];
      duplicateCount: number;
      warnings: string[];
    }
> {
  const userId = await requirePageUser("page.imports");
  const limited = await chargePreviewOrRefuse("importPreview", userId);
  if (limited) return limited;
  if (typeof text !== "string" || text.length > MAX_IMPORT_TEXT_CHARS) {
    return { error: IMPORT_TOO_LARGE };
  }
  let parsed: ReturnType<typeof parseContactsFile>;
  try {
    parsed = parseContactsFile(text, fileName);
  } catch (err) {
    return {
      error:
        err instanceof ContactsFileError
          ? err.message
          : await actionFailure(
              err,
              "Couldn’t read that file — export your contacts again as a vCard (.vcf) and try that",
              "imports.preview-contacts-file",
              { fileName },
            ),
    };
  }

  if (parsed.rows.length > MAX_IMPORT_ROWS) return { error: IMPORT_TOO_LARGE };

  const db = await getDb();
  const existing = await db.query.contacts.findMany({
    where: eq(contacts.userId, userId),
    columns: {
      id: true,
      fullName: true,
      email: true,
      linkedinUrl: true,
      xHandle: true,
      company: true,
      title: true,
    },
  });

  // Hoisted for the same reason as `previewLinkedInCsv`: an address book is thousands of
  // rows, and matching each one by scanning every existing contact is all-pairs.
  const duplicateIndex = buildDuplicateIndex(existing);

  const people = parsed.rows.map((row, index): ContactsFilePerson => {
    const dups = findDuplicateCandidatesIndexed(duplicateIndex, {
      fullName: row.fullName,
      email: row.email,
      linkedinUrl: row.linkedinUrl,
      company: row.company,
      title: row.title,
    });
    const top = dups[0];
    return {
      // Row position, which the confirm step re-derives by parsing the same text again —
      // the same contract as `startLinkedInImport`'s `selectedIds`.
      id: String(index),
      fullName: row.fullName,
      company: row.company,
      title: row.title,
      email: row.email,
      phone: row.phone,
      isRepeat: Boolean(top && top.confidence >= DUPLICATE_MERGE_CONFIDENCE),
      duplicate: top
        ? {
            id: top.contact.id,
            fullName: top.contact.fullName,
            reason: top.reason,
            confidence: top.confidence,
          }
        : null,
    };
  });

  return {
    format: parsed.format,
    totalRows: people.length,
    people,
    duplicateCount: people.filter((p) => p.isRepeat).length,
    warnings: parsed.warnings,
  };
}

/**
 * Starts a server-owned address-book file import: re-parses the file text the client sends
 * back — never rows it sends back, which would let a tampered request write fields the parser
 * never produced — snapshots the selected rows into `import_job_rows`, and hands them to the
 * engine in the background via `after()`. The same shape as `startLinkedInImport` (which is
 * also re-parse-by-index) and `confirmGoogleContactsImport` (which is also contacts-only);
 * the client polls `getImportJobStatus`.
 *
 * Nothing here checks the plan's contact cap, and that is deliberate: none of the other contact
 * imports do either. The engine counts headroom once per job and marks every row past it
 * `skipped` / `blockedByPlan` (see `runImportJob`), so a free account importing a 3,000-card
 * address book gets its first rows up to the limit, exactly as a LinkedIn or Google import
 * would, rather than a refusal up front.
 */
export async function confirmContactsFileImport(
  text: string,
  fileName: string,
  selectedIds: string[],
): Promise<{ importId: string; totalRows: number }> {
  const userId = await requirePageUser("page.imports");
  assertImportTextFits(text);
  await consumeBucket("importStart", userId, RATE_LIMITS.importStart);
  await consumeDailyCap("importDaily", userId);
  const db = await getDb();

  // Throws on a file the preview would have refused — the client only gets here from a
  // successful preview of this same text, so reaching the throw means the text changed.
  const { rows } = parseContactsFile(text, fileName);
  assertImportRowsFit(rows.length);
  const selectedIndexes = [
    ...new Set(
      selectedIds
        .map((id) => Number(id))
        .filter((i) => Number.isInteger(i) && i >= 0 && i < rows.length),
    ),
  ].sort((a, b) => a - b);
  if (selectedIndexes.length === 0)
    throw new Error("No contacts selected to import");

  await assertNoImportInFlight(userId);

  const [importRow] = await db
    .insert(imports)
    .values({
      userId,
      importType: CONTACTS_FILE_IMPORT_TYPE,
      fileName: fileName || "Contacts file",
      status: "processing",
      totalRows: selectedIndexes.length,
      stats: {},
    })
    .returning();

  await stageImportRows(
    selectedIndexes.map((index) => {
      const row = rows[index];
      return {
        importId: importRow.id,
        userId,
        rowIndex: index,
        payload: {
          kind: "contacts_file_contact" as const,
          fullName: row.fullName,
          firstName: row.firstName,
          lastName: row.lastName,
          company: row.company,
          title: row.title,
          email: row.email,
          phone: row.phone,
          linkedinUrl: row.linkedinUrl,
          notes: row.notes,
        },
      };
    }),
  );

  after(() => runImportJobById(importRow.id).catch(() => {}));
  revalidatePath("/capture");

  return { importId: importRow.id, totalRows: selectedIndexes.length };
}

export type GooglePhotoMatchResult = {
  connected: boolean;
  contactsScopeGranted: boolean;
  /** Contacts that gained a photo. */
  matched: number;
  /** Contacts still without one after the pass. */
  remaining: number;
};

/** Contacts per photo UPDATE: two parameters each. */
const PHOTO_MATCH_CHUNK = 500;

/**
 * Fill missing contact photos from Google Contacts.
 *
 * Google People photos already flow in at import time, but only for the people you
 * select in that wizard — contacts added any other way never get matched, even when
 * Google has a picture of them. This is that pass, over the contacts you already have.
 *
 * Matching is EXACT ON EMAIL, deliberately. The fuzzy duplicate matcher used by the
 * import wizard is fine when a human is confirming each row, but here nobody is
 * looking: putting the wrong face on a contact is a worse outcome than leaving the
 * silhouette, and is invisible until someone notices a stranger in their list.
 *
 * The remote Google URL is what gets stored; the avatar backfill caches it durably on
 * its next tick, the same as any other remote photo.
 */
export async function matchGooglePhotos(): Promise<GooglePhotoMatchResult> {
  const userId = await requirePageUser("page.imports");
  if (await isDemoWorkspace(userId)) {
    return { connected: true, contactsScopeGranted: true, matched: 0, remaining: 0 };
  }
  const db = await getDb();

  const conn = await db.query.gmailConnections.findFirst({
    where: and(
      eq(gmailConnections.userId, userId),
      eq(gmailConnections.status, "active"),
    ),
  });
  if (!conn) {
    return {
      connected: false,
      contactsScopeGranted: false,
      matched: 0,
      remaining: 0,
    };
  }
  if (!hasContactsScope(conn.scopes)) {
    return {
      connected: true,
      contactsScopeGranted: false,
      matched: 0,
      remaining: 0,
    };
  }

  const accessToken = await getValidAccessToken(userId);
  const googleContacts = await fetchGooglePeopleContacts(accessToken);

  // One lookup table keyed by lowercased email, so the pass is O(people + contacts)
  // rather than running the duplicate matcher for every pair.
  const photoByEmail = new Map<string, string>();
  for (const person of googleContacts) {
    const email = person.email?.trim().toLowerCase();
    const photo = person.photoUrl?.trim();
    if (!email || !photo) continue;
    if (!photoByEmail.has(email)) photoByEmail.set(email, photo);
  }

  const needPhoto = await db
    .select({ id: contacts.id, email: contacts.email })
    .from(contacts)
    .where(
      and(
        eq(contacts.userId, userId),
        sql`${contacts.email} IS NOT NULL AND btrim(${contacts.email}) <> ''`,
        // Same "nothing usable stored" test the backfill uses.
        sql`(${contacts.profileImageUrl} IS NULL
             OR btrim(${contacts.profileImageUrl}) = ''
             OR ${contacts.profileImageUrl} LIKE '%unavatar.io%'
             OR ${contacts.profileImageUrl} LIKE '%static.licdn.com/aero%')`,
      ),
    );

  const matches: Array<{ id: string; photo: string }> = [];
  for (const row of needPhoto) {
    const photo = photoByEmail.get(row.email!.trim().toLowerCase());
    if (photo) matches.push({ id: row.id, photo });
  }
  const matched = matches.length;

  // One `UPDATE ... FROM (VALUES ...)` per chunk rather than one UPDATE per contact: on
  // neon-http each statement is its own HTTPS request. Same columns as a per-row write.
  const updatedAt = new Date().toISOString();
  for (let i = 0; i < matches.length; i += PHOTO_MATCH_CHUNK) {
    const tuples = matches
      .slice(i, i + PHOTO_MATCH_CHUNK)
      .map(({ id, photo }) => sql`(${id}::uuid, ${photo}::text)`);
    await db.execute(sql`
      UPDATE contacts AS c
         SET profile_image_url = v.url,
             profile_image_source = 'google',
             -- A photo found here clears any cooldown the backfill set, so it caches promptly.
             profile_image_checked_at = NULL,
             updated_at = ${updatedAt}::timestamptz
        FROM (VALUES ${sql.join(tuples, sql`, `)}) AS v(id, url)
       WHERE c.id = v.id AND c.user_id = ${userId}
    `);
  }

  if (matched > 0) {
    revalidatePath("/contacts");
    revalidatePath("/graph");
  }

  return {
    connected: true,
    contactsScopeGranted: true,
    matched,
    remaining: needPhoto.length - matched,
  };
}

export async function revertImportAction(importId: string) {
  const userId = await requireUserId();
  const result = await revertImport(userId, importId);

  if (!result.ok) {
    return { ok: false as const, message: REVERT_REFUSAL_MESSAGE[result.reason] };
  }

  // Everything an import touches, in reverse.
  revalidatePath("/");
  revalidatePath("/contacts");
  revalidatePath("/capture");
  revalidatePath("/graph");
  revalidatePath("/chat");
  revalidatePath("/reminders");

  return { ok: true as const, message: describeRevert(result.stats), stats: result.stats };
}
