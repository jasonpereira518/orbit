"use client";

import { tourAnchor } from "@/lib/tour/tour-anchors";
import { upload } from "@vercel/blob/client";
import { Loader2, Paperclip, Sparkles } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition, type DragEvent } from "react";
import { draftComposeWithAi, getComposeContextAction, sendComposedEmail } from "@/actions/email-compose";
import { AttachmentList, type ComposeAttachment } from "@/components/email/attachment-list";
import { ConnectMailboxButton } from "@/components/email/connect-mailbox-button";
import { MailboxSelect } from "@/components/email/mailbox-select";
import { RecipientField } from "@/components/email/recipient-field";
import { ReplyPicker } from "@/components/email/reply-picker";
import { ScheduleMenu, SchedulePicker } from "@/components/email/schedule-menu";
import { showUndoSendToast } from "@/components/email/undo-send-toast";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatUploadSize } from "@/lib/capture-limits";
import {
  clearComposeDraft,
  composeDraftKey,
  readComposeDraft,
  writeComposeDraft,
  type ComposeDraft,
} from "@/lib/compose-draft";
import type { ComposeRequest } from "@/lib/compose-events";
import type { ComposePeople } from "@/lib/compose-text";
import { attachmentPrefixFor, BLOB_ACCESS, isBlockedFilename, safeFilename } from "@/lib/email/attachment-paths";
import type { ComposeContext, ComposeRecipient } from "@/lib/email/compose";
import { MAX_ATTACHMENTS, maxAttachmentBytesFor } from "@/lib/email/config";
import { replySubject } from "@/lib/email/reply-subject";
import { formatScheduled } from "@/lib/email/schedule-presets";
import type { MailboxId } from "@/lib/email/sender";
import { stripSignature } from "@/lib/email/signature";
import { friendlyError } from "@/lib/errors";
import { toast } from "@/lib/toast";
import { DraftLinkWarning } from "@/components/follow-up/draft-link-warning";
import { recordDraftOutcome } from "@/actions/settings";

// ponytail: this window has the email tab only, so a write replaces the whole stored record.
// Nothing stores other tabs until the three-tab window replaces this one (it must use toStored).
function emailDraft({ subject, body, ...people }: ComposePeople & { subject: string; body: string }): ComposeDraft {
  return { ...people, channel: "email", tabs: { email: { subject, body, aiBody: null } } };
}

/**
 * Write an email and send it from the user's own mailbox. It goes out after a 10-second undo
 * window (the outbox), is logged on every matched contact, and answers their due follow-up.
 * An unsent draft is kept in this browser, per contact.
 *
 * One dialog for every screen size: centered from `sm` up, pinned to the bottom below it —
 * CSS, so the server render and the first client paint agree.
 */
export function ComposeDialog({
  request,
  userId,
  open,
  onOpenChange,
}: {
  request: ComposeRequest;
  userId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const key = composeDraftKey(userId, request.contactId);
  const [ctx, setCtx] = useState<ComposeContext | null | "unavailable">(null);
  const [to, setTo] = useState<string[]>(request.to ?? []);
  const [cc, setCc] = useState<string[]>([]);
  const [bcc, setBcc] = useState<string[]>([]);
  const [showCopies, setShowCopies] = useState(false);
  const [subject, setSubject] = useState(request.subject ?? "");
  const [body, setBody] = useState(request.body ?? "");
  const [aiBody, setAiBody] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<ComposeAttachment[]>(() =>
    (request.attachments ?? []).map((a) => ({ ...a, id: a.pathname, progress: 100 }))
  );
  const fileInput = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState(false);
  // A reply key (P5). Not kept in the local draft: reopening starts as a new email.
  const [replyTo, setReplyTo] = useState<string | null>(request.replyTo ?? null);
  const [sending, startSend] = useTransition();
  const [drafting, startDraft] = useTransition();

  // Context first; then a saved draft (unless the opener handed in content); then the
  // contact's primary address when To is still empty.
  useEffect(() => {
    let cancelled = false;
    getComposeContextAction(request.contactId)
      .then((c) => {
        if (cancelled) return;
        setCtx(c ?? "unavailable");
        const handed = Boolean(request.to?.length || request.subject || request.body || request.fresh);
        const saved = handed ? null : readComposeDraft(window.localStorage, key);
        const text = saved?.tabs.email;
        if (saved && text) {
          setTo(saved.to);
          setCc(saved.cc);
          setBcc(saved.bcc);
          setShowCopies(saved.cc.length + saved.bcc.length > 0);
          setSubject(text.subject);
          setBody(text.body);
        } else if (!request.to?.length && c?.contact?.emails[0]) {
          setTo([c.contact.emails[0]]);
        }
        // A reopened send carries the signature it went out with; the composer adds its own.
        if (request.body && c?.signature) setBody(stripSignature(request.body, c.signature));
      })
      .catch(() => {
        if (!cancelled) setCtx("unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, [request, key]);

  // Keep the draft as it's typed, once the saved one (if any) has been restored.
  useEffect(() => {
    if (ctx === null || ctx === "unavailable") return;
    writeComposeDraft(window.localStorage, key, emailDraft({ to, cc, bcc, subject, body }));
  }, [ctx, key, to, cc, bcc, subject, body]);

  const ready = ctx !== null && ctx !== "unavailable" ? ctx : null;
  const contact = ready?.contact ?? null;
  const capability = ready?.capability ?? null;

  const suggestions = useMemo<ComposeRecipient[]>(
    () =>
      contact
        ? contact.emails.map((email) => ({ email, contactId: contact.id, name: contact.name, avatarUrl: contact.avatarUrl }))
        : [],
    [contact]
  );

  const sendable = capability?.ok ? capability.mailboxes.filter((m) => m.canSend) : [];
  // The mailbox this send leaves from: the person's pick, else whatever resolved by default.
  const [fromProvider, setFromProvider] = useState<MailboxId | null>(null);
  const provider = fromProvider ?? (capability?.ok ? capability.provider : null);
  const maxBytes = maxAttachmentBytesFor(provider ?? "gmail");
  const mailboxName = provider === "outlook" ? "Outlook" : "Gmail";
  const attachedBytes = attachments.reduce((n, a) => n + (a.error ? 0 : a.size), 0);
  const uploading = attachments.some((a) => !a.pathname && !a.error);
  // Switching From to Outlook can put files already attached over its smaller limit.
  const overLimit =
    attachedBytes > maxBytes
      ? `Attachments over ${formatUploadSize(maxBytes)} can’t be sent from ${mailboxName} — ${formatUploadSize(attachedBytes)} attached`
      : null;
  const canSend =
    Boolean(capability?.ok) && to.length > 0 && body.trim().length > 0 && !sending && !uploading && !overLimit;

  function addFiles(files: File[]) {
    let count = attachments.filter((a) => !a.error).length;
    let total = attachedBytes;
    for (const file of files) {
      const filename = safeFilename(file.name);
      if (isBlockedFilename(filename)) {
        toast.error(`${filename} can’t be sent by email`);
        continue;
      }
      if (count >= MAX_ATTACHMENTS) {
        toast.error(`Attach up to ${MAX_ATTACHMENTS} files`);
        break;
      }
      if (total + file.size > maxBytes) {
        toast.error(`${filename} is too big for ${mailboxName} — ${formatUploadSize(maxBytes)} total`);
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

  function onDrop(e: DragEvent) {
    if (!ready?.attachmentsAvailable || !e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    // Read synchronously: the DataTransfer is emptied once the event returns.
    const files = Array.from(e.dataTransfer.files);
    if (files.length) addFiles(files);
  }

  function draftWithAi() {
    const contactId = request.contactId;
    if (!contactId) return;
    startDraft(async () => {
      const res = await draftComposeWithAi({ contactId, channel: "email" });
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      setBody(res.body);
      setAiBody(res.body);
      // A subject the person already typed stays; otherwise the draft's own, specific one.
      setSubject((s) => (s.trim() ? s : res.subject || s));
    });
  }

  function send(scheduledFor?: Date) {
    setProblem(null);
    const snapshot = { to, cc, bcc, subject, body };
    const files = attachments
      .filter((a) => a.pathname)
      .map((a) => ({ pathname: a.pathname!, filename: a.filename }));
    startSend(async () => {
      try {
        const res = await sendComposedEmail({
          ...snapshot,
          contactId: request.contactId,
          // Only an explicit pick is sent; otherwise the server resolves the default itself.
          provider: fromProvider ?? undefined,
          attachments: files,
          scheduledFor: scheduledFor?.toISOString(),
          replyTo: replyTo ?? undefined,
        });
        if (!res.ok) {
          // The conversation went away: fall back to a new email, keeping what was written.
          if (res.reason === "reply_gone") setReplyTo(null);
          setProblem(res.message);
          return;
        }
        clearComposeDraft(window.localStorage, key);
        // Orbit's draft next to what went out, to learn edits made again and again.
        if (aiBody) void recordDraftOutcome({ surface: "compose", kind: "email", aiText: aiBody, finalText: snapshot.body }).catch(() => {});
        onOpenChange(false);
        const who = contact?.name ?? res.to[0] ?? "them";
        const others = res.to.length - 1;
        showUndoSendToast({
          sendId: res.sendId,
          recipientLabel: others > 0 ? `${who} and ${others} more` : who,
          ...(res.scheduled
            ? { message: `Scheduled — ${formatScheduled(new Date(res.sendAt), new Date())}`, durationMs: 15_000 }
            : {}),
          onUndone: () => {
            // Nothing went out: keep what was written so it can be fixed and sent again.
            writeComposeDraft(window.localStorage, key, emailDraft(snapshot));
            router.refresh();
          },
        });
        router.refresh();
      } catch (err) {
        setProblem(friendlyError(err, "Couldn’t send that — nothing was sent. Try again?"));
      }
    });
  }

  const title = contact ? `Email ${contact.name}` : "New email";
  const lowOnSends = capability?.ok && capability.remainingToday <= Math.ceil(capability.dailyCap / 4);

  return (
    <Dialog open={open} onOpenChange={(next) => (sending && !next ? undefined : onOpenChange(next))}>
      <DialogContent className="gap-3 sm:max-h-[calc(100dvh-2rem)] sm:max-w-xl sm:overflow-y-auto max-sm:top-auto max-sm:bottom-3 max-sm:max-h-[85dvh] max-sm:translate-y-0 max-sm:overflow-y-auto max-sm:rounded-3xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Sends from your own email after a 10-second undo window.</DialogDescription>
        </DialogHeader>

        {ctx === null ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Getting ready…
          </p>
        ) : ctx === "unavailable" ? (
          <p className="text-sm text-muted-foreground" role="alert">
            Couldn’t open the composer. Close it and try again.
          </p>
        ) : (
          <div
            className="flex min-w-0 flex-col gap-2 text-sm"
            onDragOver={(e) => {
              if (ready?.attachmentsAvailable && e.dataTransfer.types.includes("Files")) e.preventDefault();
            }}
            onDrop={onDrop}
          >
            <div className="flex min-h-9 items-center gap-2 border-b border-border/60 py-1.5">
              <span className="w-10 shrink-0 text-xs font-medium text-muted-foreground">From</span>
              {capability?.ok && sendable.length > 1 ? (
                <MailboxSelect mailboxes={capability.mailboxes} value={fromProvider ?? sendable[0].id} onChange={setFromProvider} disabled={sending} />
              ) : capability?.ok ? (
                <span className="min-w-0 truncate font-medium">{capability.fromEmail}</span>
              ) : capability && capability.reason !== "cap_reached" ? (
                <ConnectMailboxButton
                  reason={capability.reason}
                  provider={capability.provider}
                  outlookAvailable={capability.outlookAvailable}
                  returnTo={pathname || "/contacts"}
                />
              ) : (
                <span className="text-muted-foreground">You’ve reached today’s email limit</span>
              )}
            </div>
            <div className="flex items-start gap-1">
              <div className="min-w-0 flex-1">
                <RecipientField
                  id="compose-to"
                  label="To"
                  value={to}
                  onChange={setTo}
                  suggestions={suggestions}
                  autoFocus={!to.length}
                />
              </div>
              {!showCopies && (
                <button
                  type="button"
                  className="shrink-0 px-1 pt-2.5 text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => setShowCopies(true)}
                >
                  Cc/Bcc
                </button>
              )}
            </div>
            {showCopies && (
              <>
                <RecipientField id="compose-cc" label="Cc" value={cc} onChange={setCc} />
                <RecipientField id="compose-bcc" label="Bcc" value={bcc} onChange={setBcc} />
              </>
            )}
            <ReplyPicker
              targets={ready?.replyTargets ?? []}
              value={replyTo}
              onChange={setReplyTo}
              disabled={sending}
              currentSubject={subject}
            />
            {replyTo ? (
              // The server fixes a reply's subject (Gmail threads only on a matching one).
              <p aria-label="Subject" className="min-w-0 truncate border-b border-border/60 py-2">
                {replySubject(ready?.replyTargets.find((t) => t.key === replyTo)?.subject ?? subject)}
              </p>
            ) : (
              <Input
                {...tourAnchor("compose.subject")}
                aria-label="Subject"
                placeholder="Subject"
                value={subject}
                maxLength={200}
                onChange={(e) => setSubject(e.target.value)}
                className="rounded-none border-0 border-b border-border/60 px-0 shadow-none focus-visible:ring-0"
                autoFocus={to.length > 0 && !subject}
              />
            )}
            <Textarea
              {...tourAnchor("compose.body")}
              aria-label="Message"
              rows={9}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Write your message…"
              className="min-h-40 resize-y border-0 px-0 shadow-none focus-visible:ring-0"
            />
            {aiBody && <DraftLinkWarning text={body} aiText={aiBody} />}
            {ready?.signature && (
              <p className="whitespace-pre-wrap text-xs text-muted-foreground" aria-label="Signature">
                {`-- \n${ready.signature}`}
              </p>
            )}
            <AttachmentList
              items={attachments}
              disabled={sending}
              onRemove={(id) => setAttachments((list) => list.filter((a) => a.id !== id))}
            />
            {overLimit && (
              <p className="text-sm text-destructive" role="alert">
                {overLimit}
              </p>
            )}
            {problem && (
              <p className="text-sm text-destructive" role="alert">
                {problem}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex items-center gap-2">
                {request.contactId && (
                  <Button type="button" variant="outline" size="sm" onClick={draftWithAi} disabled={drafting || sending}>
                    {drafting ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                    Draft with AI
                  </Button>
                )}
                {ready?.attachmentsAvailable && (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => fileInput.current?.click()}
                      disabled={sending}
                      aria-label="Attach files"
                    >
                      <Paperclip className="size-3.5" />
                      Attach
                    </Button>
                    <input
                      ref={fileInput}
                      type="file"
                      multiple
                      hidden
                      onChange={(e) => {
                        const files = Array.from(e.target.files ?? []);
                        e.target.value = "";
                        if (files.length) addFiles(files);
                      }}
                    />
                  </>
                )}
              </div>
              <div className="flex items-center gap-2">
                {lowOnSends && capability?.ok && (
                  <span className="text-xs text-muted-foreground">{capability.remainingToday} recipients left today</span>
                )}
                <ScheduleMenu
                  disabled={!canSend}
                  sending={sending}
                  onSendNow={() => send()}
                  onSchedule={(at) => send(at)}
                  onPickCustom={() => setPicking(true)}
                />
              </div>
            </div>
            {picking && (
              <SchedulePicker
                disabled={!canSend}
                onCancel={() => setPicking(false)}
                onConfirm={(at) => {
                  setPicking(false);
                  send(at);
                }}
              />
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
