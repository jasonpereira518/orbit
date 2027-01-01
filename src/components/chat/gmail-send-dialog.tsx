"use client";

import { formatDayTime } from "@/lib/dates";
import { AlertTriangle, Check, Copy, ExternalLink, Loader2, Mail } from "lucide-react";
import { IntentLink } from "@/components/ui/intent-link";
import { useCallback, useEffect, useId, useState } from "react";
import { toast } from "@/lib/toast";

import { startGmailOAuth } from "@/actions/gmail";
import { startOutlookOAuth } from "@/actions/outlook";
import { showUndoSendToast } from "@/components/email/undo-send-toast";
import { getChatSendContext, sendChatDraftViaGmail, type ChatSendContext } from "@/actions/chat-send";
import { useChatThreadId } from "@/components/chat/chat-thread-context";
import { useCopied } from "@/components/chat/cards/chat-card";
import { noteDraftLeft } from "@/components/chat/note-draft-left";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SEND_SUBJECT_MAX, TOO_LONG_TO_SEND, checkContent } from "@/lib/chat-send";
import { stashSendResume } from "@/lib/chat-send-resume";
import type { MailboxId } from "@/lib/email/sender";
import { friendlyError } from "@/lib/errors";
import { plainErrorRead } from "@/lib/plain-error";
import { TOAST_COPY } from "@/lib/toast-copy";
import { DraftLinkWarning } from "@/components/follow-up/draft-link-warning";

/**
 * The confirmation step before a chat draft is emailed from the user's own Gmail.
 *
 * It shows what will actually happen — From, To, Subject and the final body — and sends only
 * on the button press. The address shown is the contact record's; nothing here lets the person
 * (or the model) type a different recipient, and the server re-checks that it is unchanged.
 *
 * Every state that is not "ready" says what to do next instead of failing after the click: no
 * Gmail (or no send permission) gets the connect button plus Copy and a mail link, a contact
 * with no usable address is told so. Sending is on every plan. A sent draft goes out after a
 * 10-second undo window (`showUndoSendToast`).
 */
export function GmailSendDialog({
  open,
  onOpenChange,
  messageId,
  contactId,
  name,
  body,
  subject: suggestedSubject,
  onSent,
  onUndone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  messageId: string;
  contactId: string;
  name: string;
  /** The draft as it currently reads, including the person's edits. */
  body: string;
  /** A subject worked out beforehand (an editable draft block's); otherwise the default one. */
  subject?: string;
  /** Called with the send time; `ambiguous` when Gmail may or may not have accepted it. */
  onSent: (sentAtIso: string, ambiguous: boolean) => void;
  /** Called when the person presses Undo in time and nothing went out. */
  onUndone?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => (busy && !next ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-lg">
        {/* Mounted only while open, so it fetches fresh and forgets on close. */}
        <SendPanel
          messageId={messageId}
          contactId={contactId}
          name={name}
          body={body}
          suggestedSubject={suggestedSubject}
          busy={busy}
          setBusy={setBusy}
          onClose={() => onOpenChange(false)}
          onSent={onSent}
          onUndone={onUndone}
        />
      </DialogContent>
    </Dialog>
  );
}

function SendPanel({
  messageId,
  contactId,
  name,
  body,
  suggestedSubject,
  busy,
  setBusy,
  onClose,
  onSent,
  onUndone,
}: {
  messageId: string;
  contactId: string;
  name: string;
  body: string;
  suggestedSubject?: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onClose: () => void;
  onSent: (sentAtIso: string, ambiguous: boolean) => void;
  onUndone?: () => void;
}) {
  const id = useId();
  const threadId = useChatThreadId();
  const [ctx, setCtx] = useState<ChatSendContext | null | "unavailable">(null);
  const [subject, setSubject] = useState("");
  // Read once: the panel is mounted for one opening of the dialog, and a later edit must not refetch.
  const [openingSubject] = useState(suggestedSubject);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, flashCopied] = useCopied();

  useEffect(() => {
    let cancelled = false;
    getChatSendContext(messageId, contactId)
      .then((res) => {
        if (cancelled) return;
        setCtx(res ?? "unavailable");
        if (res) setSubject(openingSubject?.trim() || res.defaultSubject);
      })
      .catch(() => {
        if (!cancelled) setCtx("unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, [messageId, contactId, openingSubject]);

  // What will go, cleaned exactly as the server will clean it.
  const content = checkContent({ subject, body });
  const finalBody = content.ok ? content.body : body;
  const alert = problem ?? (!content.ok && content.reason === "body_too_long" ? `${TOO_LONG_TO_SEND}.` : null);

  const connect = useCallback(async (provider: MailboxId) => {
    setBusy(true);
    try {
      // Kept across the consent redirect, so the draft is still here when the person returns.
      stashSendResume({ threadId, messageId, contactId, body, subject });
      const returnTo = threadId ? `/chat?thread=${encodeURIComponent(threadId)}` : "/chat";
      const { url } =
        provider === "outlook"
          ? await startOutlookOAuth({ purposes: ["send"], returnTo })
          : await startGmailOAuth({ purpose: "send", returnTo });
      window.location.href = url;
    } catch (err) {
      setBusy(false);
      toast.error(friendlyError(err, TOAST_COPY.connectFailed));
    }
  }, [threadId, messageId, contactId, body, subject, setBusy]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(finalBody);
      flashCopied();
      noteDraftLeft(finalBody);
    } catch {
      toast.error("Couldn’t copy that — try selecting the text instead");
    }
  }

  async function send() {
    if (ctx === null || ctx === "unavailable" || !ctx.to || !content.ok) return;
    setBusy(true);
    setProblem(null);
    try {
      const res = await sendChatDraftViaGmail({
        messageId,
        contactId,
        subject: content.subject,
        body: content.body,
        shownTo: ctx.to,
      });
      if (res.ok) {
        onSent(res.sendAt, false);
        onClose();
        showUndoSendToast({ sendId: res.sendId, recipientLabel: name, onUndone });
        return;
      }
      if (res.reason === "already_sent") {
        onSent(new Date().toISOString(), false);
        onClose();
        return;
      }
      if (res.reason === "needs_reconnect" || res.reason === "missing_scope" || res.reason === "not_connected") {
        // Re-read what's blocking and which mailbox to fix, rather than guessing from the reason.
        getChatSendContext(messageId, contactId)
          .then((fresh) => fresh && setCtx(fresh))
          .catch(() => null);
      }
      setProblem(res.message);
    } catch (err) {
      const words = friendlyError(err, "Couldn’t send that — nothing was sent. Try again?");
      setProblem(words);
      plainErrorRead({ error: words });
    } finally {
      setBusy(false);
    }
  }

  const mailto =
    ctx && ctx !== "unavailable" && ctx.to
      ? `mailto:${ctx.to}?subject=${encodeURIComponent(content.ok ? content.subject : subject)}&body=${encodeURIComponent(finalBody)}`
      : null;

  return (
    <>
      <DialogHeader>
        <DialogTitle>Send to {name}</DialogTitle>
        <DialogDescription>
          Check what will be sent. It goes only when you press Send.
        </DialogDescription>
      </DialogHeader>

      {ctx === null ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Loader2 className="size-4 animate-spin" aria-hidden /> Getting ready…
        </p>
      ) : ctx === "unavailable" ? (
        <p className="text-sm text-muted-foreground" role="alert">
          Couldn’t open this draft for sending. Close it and try again.
        </p>
      ) : (
        <div className="flex flex-col gap-3 text-sm">
          {ctx.identity.canSend && ctx.identity.sendingAs && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <dt className="text-muted-foreground">From</dt>
              <dd className="min-w-0 break-words font-medium">
                {ctx.identity.displayName ? `${ctx.identity.displayName} <${ctx.identity.sendingAs}>` : ctx.identity.sendingAs}
              </dd>
              <dt className="text-muted-foreground">To</dt>
              <dd className="min-w-0 break-words font-medium">{ctx.to ?? "—"}</dd>
            </dl>
          )}
          {!(ctx.identity.canSend && ctx.identity.sendingAs) && ctx.to && (
            <p>
              <span className="text-muted-foreground">To </span>
              <span className="font-medium">{ctx.to}</span>
            </p>
          )}

          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-subject`} className="text-xs font-medium text-muted-foreground">
              Subject
            </label>
            <Input
              id={`${id}-subject`}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              maxLength={SEND_SUBJECT_MAX}
              disabled={busy}
            />
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">Message</span>
            <p className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border/70 bg-muted/40 p-2.5 text-sm">
              {finalBody}
            </p>
            <DraftLinkWarning text={finalBody} />
          </div>

          <Blocker ctx={ctx} name={name} contactId={contactId} onConnect={connect} busy={busy} />

          {ctx.identity.canSend && ctx.identity.sendingAs && ctx.identity.canSend && !ctx.recipientProblem && !ctx.alreadySent && (
            <p className="text-xs text-muted-foreground">
              Replies land in this inbox, and the email appears in your Sent folder.
            </p>
          )}

          {alert && (
            <p className="flex items-start gap-2 text-sm text-foreground" role="alert">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span>{alert}</span>
            </p>
          )}
        </div>
      )}

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        {ctx && ctx !== "unavailable" && !ctx.identity.canSend ? (
          <>
            <Button type="button" variant="outline" onClick={copy}>
              {copied ? <Check className="size-4" /> : <Copy className="size-4" />} Copy
            </Button>
            {mailto && (
              <Button type="button" render={<a href={mailto} />} onClick={() => noteDraftLeft(finalBody)}>
                <ExternalLink className="size-4" /> Open in mail app
              </Button>
            )}
          </>
        ) : (
          <Button
            type="button"
            onClick={send}
            disabled={
              busy ||
              ctx === null ||
              ctx === "unavailable" ||
              !ctx.identity.canSend ||
              Boolean(ctx.recipientProblem) ||
              Boolean(ctx.alreadySent) ||
              !content.ok
            }
          >
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Mail className="size-4" aria-hidden />}
            Send email
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

/** The one thing standing between this dialog and a send, stated plainly, or nothing. */
function Blocker({
  ctx,
  name,
  contactId,
  onConnect,
  busy,
}: {
  ctx: ChatSendContext;
  name: string;
  contactId: string;
  onConnect: (provider: MailboxId) => void;
  busy: boolean;
}) {
  if (ctx.alreadySent) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Check className="size-4" aria-hidden /> Already sent to {name}
        {ctx.alreadySent.at ? ` on ${formatDayTime(ctx.alreadySent.at)}` : ""}.
      </p>
    );
  }
  if (ctx.recipientProblem) {
    const text =
      ctx.recipientProblem === "no_email"
        ? `There’s no email address for ${name} yet.`
        : ctx.recipientProblem === "placeholder"
          ? "That’s a placeholder address, so there’s no real inbox to send to."
          : "The email address on this contact doesn’t look like a single valid address.";
    return (
      <p className="text-sm text-muted-foreground">
        {text}{" "}
        <IntentLink href={`/contacts/${contactId}`} className="underline underline-offset-2 hover:text-foreground">
          Open their profile
        </IntentLink>{" "}
        to fix it.
      </p>
    );
  }
  const block = ctx.identity.block;
  if (!block) return null;
  if (block.reason === "cap_reached") {
    return <p className="text-sm text-muted-foreground">You’ve reached today’s email limit. Try again tomorrow.</p>;
  }
  if (block.reason === "not_connected" || !block.provider) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border/70 p-3">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">Connect your email to send from your own address.</p>
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => onConnect("gmail")} disabled={busy}>
            Connect Gmail
          </Button>
          {ctx.identity.outlookAvailable && (
            <Button type="button" variant="outline" size="sm" onClick={() => onConnect("outlook")} disabled={busy}>
              Connect Outlook
            </Button>
          )}
        </div>
      </div>
    );
  }
  const mailbox = block.provider === "outlook" ? "Outlook" : "Gmail";
  const company = block.provider === "outlook" ? "Microsoft" : "Google";
  const reconnect = block.reason === "needs_reauth";
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/40 p-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{reconnect ? `Reconnect ${mailbox}` : `Allow ${mailbox} to send`}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {reconnect
            ? `Your ${mailbox} connection expired. Reconnect it to send from your own address.`
            : `Sending from your own address needs ${company}’s permission to send as you, which Orbit asks for only when you want it.`}
        </p>
      </div>
      <Button type="button" variant="outline" size="sm" onClick={() => onConnect(block.provider!)} disabled={busy}>
        {reconnect ? "Reconnect" : "Allow"}
      </Button>
    </div>
  );
}
