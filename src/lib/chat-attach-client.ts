import { discardCaptureJob } from "@/actions/capture-jobs";
import { uploadCaptureMedia } from "@/lib/capture/ingest-client";
import { prepareUploadFiles } from "@/lib/capture/prepare-upload";
import { clampAttachment, type ChatAttachment } from "@/lib/chat-attachments";
import { MISSING_AI_API_KEY_MESSAGE, friendlyError, isMissingAiApiKeyError } from "@/lib/errors";

export { CHAT_ATTACH_ACCEPT } from "@/lib/chat-attachments";

export type ReadAttachment =
  | { ok: true; attachment: ChatAttachment }
  | {
      ok: false;
      error: string;
      /** The code of the server's report, when the failure was one. Never shown. */
      ref?: string | null;
      /** `error` without the name of the file in it (`Problem.record`). */
      record?: string;
      aborted?: boolean;
    };

function kindOf(file: File): ChatAttachment["kind"] | null {
  const name = file.name.toLowerCase();
  if (file.type.startsWith("image/")) return "image";
  if (file.type === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (file.type.startsWith("text/") || name.endsWith(".txt") || name.endsWith(".md")) return "text";
  return null;
}

/**
 * Turn a file into the text a chat question can carry (browser only).
 *
 * A text file is read here. A photo or a PDF goes through Capture's own reader: the same
 * prepare step (a PDF becomes page images) and the same upload, which reads the pages with
 * the vision model and so uses AI credits. That upload leaves a capture job behind, meant
 * for the Capture page; this is not a capture, so the job is discarded as soon as its text
 * is in hand and it never shows up there.
 */
export async function readAttachment(file: File, signal?: AbortSignal): Promise<ReadAttachment> {
  const kind = kindOf(file);
  if (!kind) {
    const why = "isn’t a photo, PDF or text file";
    return { ok: false, error: `${file.name} ${why}`, record: `That file ${why}` };
  }
  const unread = `Couldn’t read ${file.name} — try again?`;
  try {
    if (kind === "text") {
      const text = await file.text();
      if (!text.trim()) return { ok: false, error: `${file.name} is empty`, record: "That file is empty" };
      return { ok: true, attachment: clampAttachment({ name: file.name, kind, text }) };
    }
    const prepared = await prepareUploadFiles([file]);
    if (!prepared.files.length) {
      const [failure] = prepared.failures;
      return failure
        ? { ok: false, error: failure.message, record: failure.record }
        : { ok: false, error: `Couldn’t open ${file.name}`, record: "Couldn’t open that file" };
    }
    const res = await uploadCaptureMedia({ sourceKind: "messy", files: prepared.files, signal });
    if (!res.ok) {
      if (res.aborted) return { ok: false, error: "", aborted: true };
      const { error, ref, record } = res;
      return { ok: false, error: isMissingAiApiKeyError(error) ? MISSING_AI_API_KEY_MESSAGE : error, ref, record };
    }
    void discardCaptureJob(res.job.id).catch(() => {});
    if (!res.text.trim()) {
      return { ok: false, error: `Couldn’t find any text in ${file.name}`, record: "Couldn’t find any text in that file" };
    }
    return { ok: true, attachment: clampAttachment({ name: file.name, kind, text: res.text }) };
  } catch (err) {
    if (signal?.aborted) return { ok: false, error: "", aborted: true };
    const error = friendlyError(err, unread);
    return { ok: false, error, record: error === unread ? "Couldn’t read that file — try again?" : undefined };
  }
}
