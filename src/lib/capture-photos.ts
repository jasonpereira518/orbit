/**
 * Keeping the photos a capture was read from, so the history can show them again.
 *
 * Until this existed every capture photo was transcribed and dropped (`ingestCaptureMedia`
 * said so in as many words). That was the safe default, and the cost was that a capture's
 * results page could show what Orbit *extracted* from a whiteboard but never the whiteboard.
 *
 * The lifecycle, and why it is shaped this way — see `capturePhotos` in `schema.ts`:
 *   1. upload  → `storeCapturePhotos` writes each photo with `note_batch_id` null
 *   2. save    → `attachCapturePhotos` claims them for the new batch
 *   3. abandon → `pruneUnattachedCapturePhotos` (daily cron) deletes what was never claimed
 *
 * No auth and no `"use server"` here, so `scripts/smoke-capture-history.ts` can drive the
 * whole lifecycle against PGlite. Every function takes the user id and scopes by it.
 */
import { randomUUID } from "node:crypto";
import { del, put } from "@/lib/blob-lazy";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { capturePhotos } from "@/db/schema";
import { hasBlobStorage } from "@/lib/contact-avatar";
import { ERROR_SOURCES, recordErrorEvent } from "@/lib/error-events";
import { encodeImage, ImageEncoderUnavailableError, UndecodableImageError } from "@/lib/image-encoder";
import { jpegDimensions } from "@/lib/jpeg-dimensions";
import { reportError } from "@/lib/report-error";

/** How long encoding one photo may take. A second or so, but it can land on a cold function. */
const PHOTO_ENCODE_TIMEOUT_MS = 15_000;

/** And all the photos of one upload: an encoder that hangs must not hold the capture up. */
const UPLOAD_ENCODE_BUDGET_MS = 45_000;

/** How long an unsaved capture's photos wait for the save that would claim them. */
export const UNATTACHED_PHOTO_TTL_MS = 24 * 60 * 60 * 1000;

/** Rows the daily prune deletes per run. Bounded so a backlog cannot eat the cron. */
export const PRUNE_BATCH = 500;

/** More ids than this in one save is a client bug or a forgery, not a real capture. */
export const MAX_PHOTOS_PER_CAPTURE = 24;

export type CapturePhotoUpload = {
  filename: string;
  /** Raw base64, no `data:` prefix — what `normalizeCaptureInput` already works with. */
  base64: string;
};

export type StoredCapturePhoto = {
  id: string;
  width: number | null;
  height: number | null;
};

/**
 * Decode, orient, shrink and re-encode one photo as JPEG.
 *
 * The re-encode is doing three jobs at once. It bounds the size. It strips metadata —
 * sharp writes none unless asked, so a phone photo's GPS position never reaches storage.
 * And it means the stored bytes are always a JPEG the encoder produced, so the serving
 * route can state `image/jpeg` without trusting anything the client declared (the reason
 * `decodeScreenshot` sniffs magic bytes for feedback screenshots).
 *
 * Null when the encoder cannot decode it (HEIC on a build without libheif, a corrupt file):
 * that photo simply is not kept. The capture already read its text; losing the thumbnail is
 * not worth failing it over.
 *
 * Throws when the encoder itself is broken. Never fall back to the original bytes, as contact
 * photos do: they carry the metadata.
 */
export async function encodeCapturePhoto(
  input: Buffer,
  signal: AbortSignal = AbortSignal.timeout(PHOTO_ENCODE_TIMEOUT_MS)
): Promise<{ buf: Buffer; width: number; height: number } | null> {
  let buf: Buffer;
  try {
    buf = await encodeImage(input, "capture", signal);
  } catch (err) {
    if (err instanceof UndecodableImageError) return null;
    throw err;
  }
  const size = jpegDimensions(buf);
  if (!size) throw new ImageEncoderUnavailableError("The photo encoder did not send a JPEG");
  return { buf, ...size };
}

function cleanFileName(name: string): string | null {
  // Control characters out: this is rendered as alt text and a download name.
  const trimmed = name.replace(/\p{Cc}/gu, "").trim().slice(0, 200);
  return trimmed || null;
}

/**
 * Store the photos from one upload, unattached. Returns the ids of the ones that were kept,
 * in upload order; a photo that could not be decoded or stored is left out rather than
 * failing the rest.
 *
 * Photos lost to a broken encoder are reported, once per upload: they cannot be recovered, and
 * for over three months from Sep 20 2026 every one was lost in production without a word.
 */
export async function storeCapturePhotos(
  userId: string,
  uploads: CapturePhotoUpload[]
): Promise<StoredCapturePhoto[]> {
  if (!uploads.length) return [];
  const db = await getDb();
  const useBlob = hasBlobStorage();
  const stored: StoredCapturePhoto[] = [];
  const budget = AbortSignal.timeout(UPLOAD_ENCODE_BUDGET_MS);
  const encoderFaults: unknown[] = [];

  for (const [position, upload] of uploads.entries()) {
    let encoded: Awaited<ReturnType<typeof encodeCapturePhoto>>;
    try {
      encoded = await encodeCapturePhoto(
        Buffer.from(upload.base64, "base64"),
        AbortSignal.any([budget, AbortSignal.timeout(PHOTO_ENCODE_TIMEOUT_MS)])
      );
    } catch (err) {
      encoderFaults.push(err);
      continue;
    }
    if (!encoded) continue;

    // The id is minted here rather than by the insert so the Blob path can carry it, which
    // is what lets an operator match an object in the store back to its row.
    const id = randomUUID();
    let blobUrl: string | null = null;
    try {
      if (useBlob) {
        // Random suffix, like feedback screenshots and unlike avatars: the id is in the DOM,
        // and a guessable public URL for a photo of someone's notes is not acceptable. The
        // URL never reaches the browser either way — `/api/capture/photos/[id]` proxies it.
        const blob = await put(`capture-photos/${id}.jpg`, encoded.buf, {
          access: "public",
          contentType: "image/jpeg",
          addRandomSuffix: true,
        });
        blobUrl = blob.url;
      }
      await db.insert(capturePhotos).values({
        id,
        userId,
        noteBatchId: null,
        position,
        fileName: cleanFileName(upload.filename),
        storage: blobUrl ? "blob" : "inline",
        blobUrl,
        inlineData: blobUrl ? null : encoded.buf.toString("base64"),
        contentType: "image/jpeg",
        byteSize: encoded.buf.byteLength,
        width: encoded.width,
        height: encoded.height,
      });
      stored.push({ id, width: encoded.width, height: encoded.height });
    } catch (err) {
      if (blobUrl) await del(blobUrl).catch(() => {});
      await recordErrorEvent({
        source: ERROR_SOURCES.capturePhotoStore,
        kind: useBlob ? "blob_or_insert_failed" : "insert_failed",
        userId,
        message: err,
      });
    }
  }
  if (encoderFaults.length) {
    reportError(encoderFaults[0], {
      where: "capture.photo-encode",
      userId,
      extra: { lost: encoderFaults.length, photos: uploads.length },
    });
  }
  return stored;
}

/** Best-effort Blob cleanup. The row going is the contract; an orphaned object is a cost. */
async function deleteBlobs(urls: (string | null)[]) {
  for (const url of urls) {
    if (!url) continue;
    try {
      await del(url);
    } catch {
      // See above — never worth failing the caller over.
    }
  }
}

/**
 * Throw away photos from an upload that went nowhere — the transcription failed, so there
 * is no text for a capture to be saved from. Only ever touches unattached rows.
 */
export async function discardCapturePhotos(userId: string, ids: string[]) {
  if (!ids.length) return;
  const db = await getDb();
  const where = and(
    eq(capturePhotos.userId, userId),
    inArray(capturePhotos.id, ids),
    isNull(capturePhotos.noteBatchId)
  );
  const rows = await db.select({ blobUrl: capturePhotos.blobUrl }).from(capturePhotos).where(where);
  await db.delete(capturePhotos).where(where);
  await deleteBlobs(rows.map((r) => r.blobUrl));
}

/**
 * Every photo a saved capture owns, rows and Blob objects both — for deleting the capture.
 * The rows would go with the batch anyway (`ON DELETE CASCADE`), but the Blob objects
 * would not, so they are read and removed here first.
 */
export async function deleteCapturePhotosForBatch(userId: string, batchId: string) {
  const db = await getDb();
  const where = and(eq(capturePhotos.userId, userId), eq(capturePhotos.noteBatchId, batchId));
  const rows = await db.select({ blobUrl: capturePhotos.blobUrl }).from(capturePhotos).where(where);
  if (!rows.length) return 0;
  await db.delete(capturePhotos).where(where);
  await deleteBlobs(rows.map((r) => r.blobUrl));
  return rows.length;
}

/**
 * Claim a saved capture's photos. Scoped to the user AND to rows no batch owns yet, so a
 * forged id can neither steal someone else's photo nor move one between captures. Returns
 * how many were claimed.
 */
export async function attachCapturePhotos(
  userId: string,
  noteBatchId: string,
  ids: string[]
): Promise<number> {
  const unique = [...new Set(ids)].slice(0, MAX_PHOTOS_PER_CAPTURE);
  if (!unique.length) return 0;
  const db = await getDb();
  const claimable = and(
    eq(capturePhotos.userId, userId),
    inArray(capturePhotos.id, unique),
    isNull(capturePhotos.noteBatchId)
  );
  // Counted by a select rather than `.returning()`: a field selector on `.returning` defeats
  // Drizzle's overload resolution in this TS version (see `createFeedbackSubmission`), and a
  // bare one would ship every photo's inline base64 back just to be counted.
  const rows = await db.select({ id: capturePhotos.id }).from(capturePhotos).where(claimable);
  if (!rows.length) return 0;
  await db.update(capturePhotos).set({ noteBatchId }).where(claimable);
  return rows.length;
}

export type CapturePhotoMeta = {
  id: string;
  noteBatchId: string;
  fileName: string | null;
  width: number | null;
  height: number | null;
};

/**
 * Photo metadata for a set of batches, in display order. Never selects the bytes: an inline
 * photo is hundreds of kilobytes of base64, and this feeds lists.
 */
export async function listCapturePhotosForBatches(
  userId: string,
  noteBatchIds: string[]
): Promise<CapturePhotoMeta[]> {
  if (!noteBatchIds.length) return [];
  const db = await getDb();
  const rows = await db
    .select({
      id: capturePhotos.id,
      noteBatchId: capturePhotos.noteBatchId,
      fileName: capturePhotos.fileName,
      width: capturePhotos.width,
      height: capturePhotos.height,
    })
    .from(capturePhotos)
    .where(and(eq(capturePhotos.userId, userId), inArray(capturePhotos.noteBatchId, noteBatchIds)))
    .orderBy(asc(capturePhotos.createdAt), asc(capturePhotos.position));
  return rows.filter((r): r is CapturePhotoMeta => r.noteBatchId !== null);
}

/**
 * Delete photos whose capture was never saved. Run by the daily cron; returns how many went.
 *
 * Global rather than per-user, and bounded per run — a backlog just takes a few days. The
 * TTL is generous on purpose: someone who uploads a photo, gets pulled into a meeting and
 * comes back to hit Save that afternoon must still find it attached.
 */
export async function pruneUnattachedCapturePhotos(
  now: Date = new Date(),
  limit = PRUNE_BATCH
): Promise<number> {
  const db = await getDb();
  const cutoff = new Date(now.getTime() - UNATTACHED_PHOTO_TTL_MS).toISOString();
  // Pick and delete in one statement, returning only the Blob URL — never the row, whose
  // `inline_data` may be the photo itself in base64. The outer `note_batch_id IS NULL` is
  // rechecked against a row a save claimed after the inner pick, so that photo stays.
  const res = await db.execute(sql`
    DELETE FROM ${capturePhotos}
     WHERE ${capturePhotos.noteBatchId} IS NULL
       AND ${capturePhotos.id} IN (
         SELECT ${capturePhotos.id} FROM ${capturePhotos}
          WHERE ${capturePhotos.noteBatchId} IS NULL AND ${capturePhotos.createdAt} < ${cutoff}
          LIMIT ${limit}
       )
    RETURNING ${capturePhotos.blobUrl} AS blob_url
  `);
  const stale = rowsOf<{ blob_url: string | null }>(res);
  await deleteBlobs(stale.map((r) => r.blob_url));
  return stale.length;
}

/**
 * Every capture photo a user has, rows and Blob objects both. For `purgeUserData`, which
 * must reach the objects by hand: nothing cascades into the store.
 */
export async function purgeCapturePhotosForUser(userId: string) {
  const db = await getDb();
  const rows = await db
    .select({ blobUrl: capturePhotos.blobUrl })
    .from(capturePhotos)
    .where(eq(capturePhotos.userId, userId));
  await db.delete(capturePhotos).where(eq(capturePhotos.userId, userId));
  await deleteBlobs(rows.map((r) => r.blobUrl));
}
