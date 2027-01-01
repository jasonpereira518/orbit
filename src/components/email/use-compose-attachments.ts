"use client";

import { upload } from "@vercel/blob/client";
import { useState, type DragEvent } from "react";
import type { ComposeAttachment } from "@/components/email/attachment-list";
import { formatUploadSize } from "@/lib/capture-limits";
import type { ComposeRequest } from "@/lib/compose-events";
import { attachmentPrefixFor, BLOB_ACCESS, isBlockedFilename, safeFilename } from "@/lib/email/attachment-paths";
import { MAX_ATTACHMENTS, maxAttachmentBytesFor } from "@/lib/email/config";
import type { MailboxId } from "@/lib/email/sender";
import { toast } from "@/lib/toast";

/** The composer's files: picked or dropped, uploaded straight to storage, and held to the mailbox's size limit. */
export function useComposeAttachments({
  userId,
  initial,
  mailbox,
  enabled,
}: {
  userId: string;
  initial: ComposeRequest["attachments"];
  /** The one the email would leave from: Outlook's limit is smaller. */
  mailbox: MailboxId;
  /** Storage is configured, so files can be taken. */
  enabled: boolean;
}) {
  const [attachments, setAttachments] = useState<ComposeAttachment[]>(() =>
    (initial ?? []).map((a) => ({ ...a, id: a.pathname, progress: 100 }))
  );
  const maxBytes = maxAttachmentBytesFor(mailbox);
  const mailboxName = mailbox === "outlook" ? "Outlook" : "Gmail";
  const attachedBytes = attachments.reduce((n, a) => n + (a.error ? 0 : a.size), 0);
  const uploading = attachments.some((a) => !a.pathname && !a.error);
  // Switching to Outlook can put files already attached over its smaller limit.
  const overLimit =
    attachedBytes > maxBytes
      ? `Attachments over ${formatUploadSize(maxBytes)} can’t be sent from ${mailboxName} — ${formatUploadSize(attachedBytes)} attached`
      : null;

  function addFiles(files: File[]) {
    let count = attachments.filter((a) => !a.error).length;
    let total = attachedBytes;
    for (const file of files) {
      const filename = safeFilename(file.name);
      if (isBlockedFilename(filename)) {
        toast.error(`${filename} can’t be sent by email`, { record: "That file can’t be sent by email" });
        continue;
      }
      if (count >= MAX_ATTACHMENTS) {
        toast.error(`Attach up to ${MAX_ATTACHMENTS} files`);
        break;
      }
      if (total + file.size > maxBytes) {
        const why = `is too big for ${mailboxName} — ${formatUploadSize(maxBytes)} total`;
        toast.error(`${filename} ${why}`, { record: `That file ${why}` });
        continue;
      }
      count++;
      total += file.size;
      const id = crypto.randomUUID();
      setAttachments((list) => [...list, { id, filename, size: file.size, progress: 0 }]);
      const update = (patch: Partial<ComposeAttachment>) =>
        setAttachments((list) => list.map((a) => (a.id === id ? { ...a, ...patch } : a)));
      upload(`${attachmentPrefixFor(userId)}${id}/${filename}`, file, {
        access: BLOB_ACCESS,
        handleUploadUrl: "/api/email/attachments/upload",
        onUploadProgress: ({ percentage }) => update({ progress: percentage }),
      })
        .then((blob) => update({ pathname: blob.pathname, progress: 100 }))
        .catch(() => update({ error: "Didn’t upload" }));
    }
  }

  function onDragOver(e: DragEvent) {
    if (enabled && e.dataTransfer.types.includes("Files")) e.preventDefault();
  }

  function onDrop(e: DragEvent) {
    if (!enabled || !e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    // Read synchronously: the DataTransfer is emptied once the event returns.
    const files = Array.from(e.dataTransfer.files);
    if (files.length) addFiles(files);
  }

  return {
    attachments,
    count: attachments.filter((a) => !a.error).length,
    uploading,
    overLimit,
    addFiles,
    onDragOver,
    onDrop,
    remove: (id: string) => setAttachments((list) => list.filter((a) => a.id !== id)),
    clear: () => setAttachments([]),
  };
}
