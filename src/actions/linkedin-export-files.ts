"use server";

/**
 * Keeping a whole LinkedIn export. Each action is `requireUserId` + one call into
 * `src/lib/linkedin-export-store.ts`. Refusals come back as `{ error }` data — a thrown
 * message is replaced by a digest in production.
 */
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { getDb } from "@/db";
import { imports } from "@/db/schema";
import { requireUserId } from "@/lib/auth";
import { actionFailure, type ActionFailure } from "@/lib/action-failure";
import { isImportId } from "@/lib/imports/import-ids";
import { applyShareTopics } from "@/lib/linkedin-shares";
import { reportError } from "@/lib/report-error";
import { runImportJobById } from "@/lib/import-job-dispatch";
import { applyExportExtras } from "@/lib/linkedin-export-apply";
import { fillFromStoredExport } from "@/lib/linkedin-export-facts";
import { parseInput } from "@/lib/action";
import {
  appendExportFiles,
  appendExportFilesInputSchema,
  beginExport,
  exportUploadCountsInputSchema,
  deleteExportFiles,
  finishExportUpload,
  listExportFiles,
  type ExportFileListing,
  type ExportFileUpload,
} from "@/lib/linkedin-export-store";

type Refusal = { error: string; ref?: string | null };

function refusal(message: string): Refusal {
  return { error: message };
}

/** A `UserFacingError` is written for the person; anything else is reported and replaced. */
async function failure(err: unknown, fallback: string, where: string): Promise<ActionFailure> {
  return actionFailure(err, fallback, where);
}

const TRY_AGAIN = "Couldn’t keep your LinkedIn export — drop it again";

export async function beginLinkedInExport(fileName: string): Promise<{ importId: string } | Refusal> {
  const userId = await requireUserId();
  try {
    return await beginExport(userId, typeof fileName === "string" ? fileName : "");
  } catch (err) {
    return failure(err, TRY_AGAIN, "linkedin-export-files.begin");
  }
}

export async function appendLinkedInExportFiles(
  importId: string,
  rawFiles: ExportFileUpload[],
): Promise<{ saved: number } | Refusal> {
  const parsed = parseInput(appendExportFilesInputSchema, rawFiles, "linkedin-export-files.append");
  if (!parsed.ok) return refusal(parsed.error);
  const userId = await requireUserId();
  if (!isImportId(importId)) return refusal(TRY_AGAIN);
  try {
    return await appendExportFiles(userId, importId, parsed.value);
  } catch (err) {
    return failure(err, TRY_AGAIN, "linkedin-export-files.append");
  }
}

/**
 * Close the upload and read the useful files: target companies and background land now; the
 * per-person notes are staged and attached by the engine in the background, like any import.
 */
export async function startLinkedInExport(
  importId: string,
  rawCounts: { tooLarge: number; private: number },
): Promise<{ importId: string; totalRows: number } | Refusal> {
  const parsed = parseInput(exportUploadCountsInputSchema, rawCounts, "linkedin-export-files.start");
  if (!parsed.ok) return refusal(parsed.error);
  const userId = await requireUserId();
  if (!isImportId(importId)) return refusal(TRY_AGAIN);
  try {
    const stats = await finishExportUpload(userId, importId, parsed.value);
    // Radar's topics from your own posts (Shares.csv). A failure costs the topics, never the upload.
    await applyShareTopics(userId, importId).catch((err) => reportError(err, { where: "linkedin-export-files.share-topics", level: "warning" }));
    const extras = await applyExportExtras(userId, importId);
    const db = await getDb();
    await db
      .update(imports)
      .set({
        status: extras.rows ? "processing" : "completed",
        totalRows: extras.rows,
        stats: {
          ...stats,
          targetsAdded: extras.targetsAdded,
          backgroundAdded: extras.backgroundAdded,
          ...(extras.rows ? {} : { runEndedAt: new Date().toISOString() }),
        },
        updatedAt: new Date(),
      })
      .where(and(eq(imports.id, importId), eq(imports.userId, userId)));
    if (extras.rows) after(() => runImportJobById(importId).catch(() => {}));
    // With no rows the job never runs, so its finish step (which fills the network from the
    // newly kept Connections.csv) doesn't either: do that here.
    else after(() => fillFromStoredExport(userId).catch((err) => reportError(err, { where: "linkedin-export-files.export-fill", level: "warning" })));
    revalidatePath("/capture");
    revalidatePath("/settings");
    return { importId, totalRows: extras.rows };
  } catch (err) {
    return failure(err, TRY_AGAIN, "linkedin-export-files.start");
  }
}

export async function listLinkedInExportFiles(importId: string): Promise<ExportFileListing[]> {
  const userId = await requireUserId();
  if (!isImportId(importId)) return [];
  return listExportFiles(userId, importId);
}

/** Forget the export's files; its history row stays. */
export async function deleteLinkedInExportFiles(importId: string): Promise<{ ok: true } | Refusal> {
  const userId = await requireUserId();
  if (!isImportId(importId)) return refusal("Couldn’t delete those files — try again");
  try {
    await deleteExportFiles(userId, importId);
    revalidatePath("/capture");
    return { ok: true };
  } catch (err) {
    return failure(err, "Couldn’t delete those files — try again", "linkedin-export-files.delete");
  }
}
