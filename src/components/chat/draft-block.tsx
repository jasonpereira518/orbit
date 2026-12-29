"use client";

import { AlertTriangle, Check, Copy, Loader2, Mail, MessageSquare, UserPlus, X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ClipboardEvent, type ComponentProps } from "react";

import { saveChatDraftBlock } from "@/actions/chat";
import { ChatButton, ChatCard, KindMark, PersonMark, SendEmailButton, SentLine, useCopied } from "@/components/chat/cards/chat-card";
import { useChatThreadId } from "@/components/chat/chat-thread-context";
import { PLAIN_FIELD } from "@/components/chat/draft-editor";
import { preloadComposer } from "@/components/email/compose-host";
import { useComposeLive } from "@/components/email/use-compose-live";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DRAFT_MAX_CHARS } from "@/lib/chat-draft";
import {
  DRAFT_SUBJECT_MAX,
  LINKEDIN_NOTE_MAX,
  LINKEDIN_NOTE_STORE_MAX,
  mayUseNote,
  noteStatus,
  noteStatusText,
  type DraftParts,
} from "@/lib/chat-draft-block";
import { openCompose } from "@/lib/compose-events";
import { copiedFrom, type ComposeText } from "@/lib/compose-text";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { recordDraftOutcome } from "@/actions/settings";

/** Quiet this long after the last keystroke, then the edit is saved. */
const SAVE_AFTER_MS = 700;
/** Below this many characters left the counter starts to say so. */
const NEAR_LIMIT = 20;

export type DraftSegment = DraftParts & { index: number; closed: boolean };

/** Who a draft is for, when the answer named a contact. */
type Recipient = { name?: string | null; photoUrl?: string | null; company?: string | null };

/**
 * A draft the assistant wrote into its answer, as a block you can edit where it stands: an
 * email's Subject and Body, or one connection-request note with a live count against
 * LinkedIn's limit (`@/lib/chat-draft-block`). While the answer is still arriving it is a plain
 * preview; once the block is complete it becomes the editor.
 */
export function DraftBlock({
  draft,
  streaming,
  messageId,
  question,
  sentAt,
  oneOfSeveral,
  onSaved,
  ...to
}: {
  draft: DraftSegment;
  /** The answer is still arriving (or was cut off): show the text, do not edit it. */
  streaming: boolean;
  /** The saved answer this block lives in. Absent until it is saved: edits wait for it. */
  messageId?: string;
  /** The question the answer was for: what the composer says the draft is about. */
  question?: string;
  /** When this email went to them, or is booked to, as the thread was loaded. */
  sentAt?: string;
  /** The answer holds more emails to them, so `sentAt` may be another one's. */
  oneOfSeveral?: boolean;
  /** Told the text each time a save lands, so the message in memory matches what is stored. */
  onSaved?: (index: number, edit: { subject: string; body: string }) => void;
} & Recipient) {
  if (streaming || !draft.closed) return <DraftPreview draft={draft} to={to} live={streaming} />;
  return <DraftEditorBlock draft={draft} messageId={messageId} question={question} sentAt={sentAt} oneOfSeveral={oneOfSeveral} to={to} onSaved={onSaved} />;
}

function kindLabel(channel: DraftParts["channel"]) {
  return channel === "email" ? "Email draft" : "LinkedIn connection note";
}

/** The chat card, headed by who the draft is for (or what kind it is, when that is nobody yet). */
function DraftCard({
  draft,
  to,
  status,
  ...rest
}: { draft: DraftSegment; to: Recipient; status?: React.ReactNode } & Omit<ComponentProps<typeof ChatCard>, "mark" | "title" | "subtitle" | "trailing">) {
  const label = kindLabel(draft.channel);
  return (
    <ChatCard
      mark={
        to.name ? (
          <PersonMark contactId={draft.contactId} name={to.name} photoUrl={to.photoUrl} company={to.company} />
        ) : (
          <KindMark icon={draft.channel === "email" ? Mail : UserPlus} />
        )
      }
      title={to.name || label}
      subtitle={to.name ? label : undefined}
      trailing={status}
      className="my-1"
      {...rest}
    />
  );
}

function DraftPreview({ draft, to, live }: { draft: DraftSegment; to: Recipient; live: boolean }) {
  return (
    <DraftCard
      draft={draft}
      to={to}
      role="group"
      aria-label={`${kindLabel(draft.channel)}${live ? ", being written" : ", cut off"}`}
      aria-busy={live}
      status={
        <span className="flex shrink-0 items-center gap-1 text-sm text-muted-foreground">
          {live ? (
            <>
              <Loader2 className="size-3 animate-spin" aria-hidden /> Writing…
            </>
          ) : (
            "Cut off before it finished"
          )}
        </span>
      }
    >
      <div className="border-t pt-3 text-base leading-relaxed">
        {draft.channel === "email" && draft.subject && <p className="mb-1 font-medium">{draft.subject}</p>}
        <p className="whitespace-pre-wrap">{draft.body}</p>
      </div>
    </DraftCard>
  );
}

type SaveState = "idle" | "saving" | "saved" | "failed" | "empty";

function DraftEditorBlock({
  draft,
  messageId,
  question,
  sentAt,
  oneOfSeveral,
  to,
  onSaved,
}: {
  draft: DraftSegment;
  messageId?: string;
  question?: string;
  sentAt?: string;
  oneOfSeveral?: boolean;
  to: Recipient;
  onSaved?: (index: number, edit: { subject: string; body: string }) => void;
}) {
  const id = useId();
  const { name } = to;
  const email = draft.channel === "email";
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  const [save, setSave] = useState<SaveState>("idle");
  const [copied, flashCopied] = useCopied();
  const [confirmCopy, setConfirmCopy] = useState(false);
  const composeLive = useComposeLive();
  const threadId = useChatThreadId();
  const [sent, setSent] = useState<{ at: string; oneOfSeveral?: boolean } | null>(sentAt ? { at: sentAt, oneOfSeveral } : null);
  // The block as the answer wrote it, or as the composer drafted it again, compared with what is
  // copied or sent (`recordDraftOutcome`).
  const aiBody = useRef<string | null>(draft.body);
  /** The text last reported as used. */
  const recorded = useRef<string | null>(null);

  // What was last written and what is waiting to be, read by the timer and the blur handler.
  const latest = useRef({ subject, body });
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const messageRef = useRef(messageId);
  const savedRef = useRef(onSaved);
  useLayoutEffect(() => {
    messageRef.current = messageId;
    savedRef.current = onSaved;
  });

  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const id = messageRef.current;
    if (!dirty.current || !id) return; // an unsaved answer keeps the edit until it has a row
    const { subject: s, body: b } = latest.current;
    if (!b.trim()) {
      setSave("empty");
      return;
    }
    dirty.current = false;
    setSave("saving");
    try {
      const res = await saveChatDraftBlock(id, draft.index, { subject: s, body: b });
      if (res.saved) {
        setSave("saved");
        savedRef.current?.(draft.index, { subject: res.subject ?? s, body: res.body ?? b });
      } else {
        dirty.current = true;
        setSave("failed");
      }
    } catch {
      dirty.current = true;
      setSave("failed");
    }
  }, [draft.index]);

  // The answer was saved after the person started editing: write what they have.
  useEffect(() => {
    if (messageId) void flush();
  }, [messageId, flush]);
  // Leaving with an edit still waiting writes it.
  useEffect(() => () => void flush(), [flush]);

  function edited(nextSubject: string, nextBody: string) {
    latest.current = { subject: nextSubject, body: nextBody };
    dirty.current = true;
    setConfirmCopy(false);
    setSave("idle");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), SAVE_AFTER_MS);
  }

  const note = noteStatus(body);
  const band = note.over ? "over" : note.remaining <= NEAR_LIMIT ? "near" : "ok";
  // Said once when the band changes, not on every keystroke.
  const [announce, setAnnounce] = useState("");
  const lastBand = useRef(band);
  useEffect(() => {
    if (email || lastBand.current === band) return;
    lastBand.current = band;
    setAnnounce(band === "ok" ? "Back under the LinkedIn limit" : noteStatusText(noteStatus(latest.current.body)));
  }, [band, email]);

  const current = (): ComposeText => ({ subject, body, aiBody: aiBody.current });

  /** The answer's draft next to what was used, to learn edits made again and again. Not twice in a row for one text. */
  function recordUse(used: ComposeText) {
    if (recorded.current === used.body) return;
    recorded.current = used.body;
    void recordDraftOutcome({
      surface: "chat",
      kind: email ? "email" : "linkedin",
      aiText: used.handed ? null : used.aiBody,
      finalText: used.body,
    }).catch(() => {});
  }

  /** ⌘C and ⌘X in the message box. A cut is told before the words go, so both read them the same way. */
  function onCopyOrCut(e: ClipboardEvent<HTMLTextAreaElement>) {
    const used = copiedFrom(current(), e.currentTarget);
    if (used) recordUse(used);
  }

  async function copy(acknowledged = false) {
    if (!email) {
      const gate = mayUseNote(body, acknowledged);
      if (!gate.ok) {
        setConfirmCopy(true);
        return;
      }
    }
    try {
      await navigator.clipboard.writeText(email && subject.trim() ? `Subject: ${subject.trim()}\n\n${body.trim()}` : body.trim());
      setConfirmCopy(false);
      flashCopied();
      recordUse(current());
    } catch {
      toast.error("Couldn’t copy that — try selecting the text instead");
    }
  }

  const bodyMax = email ? DRAFT_MAX_CHARS : LINKEDIN_NOTE_STORE_MAX;

  /** Opens at once with the text on screen. Its save goes along, and may land later or fail. */
  function openInComposer() {
    void flush();
    openCompose({
      contactId: draft.contactId,
      channel: draft.channel,
      stored: { channel: draft.channel, subject, body, aiBody: aiBody.current },
      about: question,
      chat: { messageId: messageId!, draft: String(draft.index) },
      note: !email,
      returnTo: threadId ? `/chat?thread=${encodeURIComponent(threadId)}` : "/chat",
      // Saved through this answer's own refs, so it lands there even when the chat has left the page.
      onKeep: (kept) => {
        // Stored cut short, it would pass for the whole message. The composer still has all of it.
        if (Array.from(kept.body).length > bodyMax) return;
        aiBody.current = kept.aiBody;
        setSubject(kept.subject);
        setBody(kept.body);
        edited(kept.subject, kept.body);
        void flush();
      },
      // The composer has other tabs, and what left from one of those is not this draft.
      onSent: (at, channel) => {
        if (channel === draft.channel) setSent({ at });
      },
      onUndone: (channel) => {
        if (channel === draft.channel) setSent(null);
      },
    });
  }

  const canOpen = composeLive && !sent && Boolean(messageId && draft.contactId) && body.trim().length > 0;
  const opener = { onClick: openInComposer, onPointerEnter: preloadComposer, onFocus: preloadComposer };
  const status =
    save === "saving"
      ? "Saving…"
      : save === "saved"
        ? "Saved"
        : save === "failed"
          ? "Couldn’t save — your text is still here"
          : save === "empty"
            ? "Not saved — a draft can’t be empty"
            : "";

  return (
    <DraftCard
      draft={draft}
      to={to}
      role="group"
      aria-label={`${kindLabel(draft.channel)}${name ? ` for ${name}` : ""}`}
      status={
        <span
          role="status"
          aria-live="polite"
          className={cn("shrink-0 text-sm", save === "failed" || save === "empty" ? "text-destructive" : "text-muted-foreground")}
        >
          {status}
        </span>
      }
    >
      <div className="space-y-1 border-t pt-2.5">
        {email && (
          <Input
            value={subject}
            aria-label="Subject"
            placeholder="Subject"
            maxLength={DRAFT_SUBJECT_MAX}
            onChange={(e) => {
              setSubject(e.target.value);
              edited(e.target.value, body);
            }}
            onBlur={() => void flush()}
            className={cn(PLAIN_FIELD, "font-medium")}
          />
        )}
        <Textarea
          value={body}
          aria-label={email ? "Message" : "Note"}
          maxLength={bodyMax}
          aria-invalid={!email && note.over ? true : undefined}
          aria-describedby={email ? undefined : `${id}-count`}
          onChange={(e) => {
            setBody(e.target.value);
            edited(subject, e.target.value);
          }}
          onBlur={() => void flush()}
          onCopy={onCopyOrCut}
          onCut={onCopyOrCut}
          className={cn(PLAIN_FIELD, "max-h-none min-h-0 leading-relaxed")}
        />
        {!email && (
          <div className="flex items-center justify-between gap-2 text-sm">
            <span
              id={`${id}-count`}
              className={cn("tabular-nums", note.over ? "font-medium text-destructive" : band === "near" ? "text-foreground" : "text-muted-foreground")}
            >
              {note.over && <AlertTriangle className="mr-1 inline size-3.5 align-[-2px]" aria-hidden />}
              {note.length}/{LINKEDIN_NOTE_MAX}
              {note.over ? ` · ${-note.remaining} over LinkedIn’s limit` : ""}
            </span>
            <span className="sr-only" role="status" aria-live="polite">
              {announce}
            </span>
          </div>
        )}
      </div>

      {confirmCopy && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-2.5 text-sm text-foreground"
        >
          <span className="min-w-0 flex-1">
            This note is {-note.remaining} characters over LinkedIn’s {LINKEDIN_NOTE_MAX}-character limit, so LinkedIn will cut it off or
            refuse it.
          </span>
          <span className="flex gap-2">
            <ChatButton onClick={() => void copy(true)}>
              <Copy aria-hidden /> Copy anyway
            </ChatButton>
            <ChatButton kind="bare" onClick={() => setConfirmCopy(false)}>
              <X aria-hidden /> Keep editing
            </ChatButton>
          </span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {canOpen &&
          (email ? (
            <SendEmailButton {...opener} />
          ) : (
            <ChatButton {...opener}>
              <MessageSquare aria-hidden /> Open message
            </ChatButton>
          ))}
        <ChatButton onClick={() => void copy()}>
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? "Copied" : email ? "Copy email" : "Copy note"}
        </ChatButton>
        {sent && <SentLine name={name} {...sent} />}
      </div>
    </DraftCard>
  );
}
