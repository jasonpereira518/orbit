"use client";

import { Check, Copy, Loader2, Pencil, Undo2, X } from "lucide-react";
import { useRef, useState, type ClipboardEvent } from "react";
import { toast } from "@/lib/toast";

import { refineChatDraft } from "@/actions/chat";
import { CardAction, ChatButton, useCopied } from "@/components/chat/cards/chat-card";
import { noteDraftLeft } from "@/components/chat/note-draft-left";
import { Textarea } from "@/components/ui/textarea";
import { DRAFT_MAX_CHARS } from "@/lib/chat-draft";
import type { RefineKind } from "@/lib/chat-refine";
import { copiedFrom } from "@/lib/compose-text";
import { cn } from "@/lib/utils";

const REWRITES: ReadonlyArray<{ kind: RefineKind; label: string; done: string }> = [
  { kind: "shorter", label: "Shorter", done: "Made it shorter" },
  { kind: "warmer", label: "Warmer", done: "Made it warmer" },
  { kind: "direct", label: "More direct", done: "Made it more direct" },
  { kind: "formal", label: "More formal", done: "Made it more formal" },
];

/**
 * A draft's text reads as text, not as a form: no box until it is pointed at or being typed in,
 * when a faint wash marks it. 16px, so a phone does not zoom in on it. Shared with `DraftBlock`.
 */
export const PLAIN_FIELD =
  "-mx-2 h-auto w-[calc(100%+1rem)] resize-none rounded-lg border-transparent bg-transparent px-2 py-1 text-base text-foreground shadow-none hover:bg-foreground/[0.03] focus-visible:border-transparent focus-visible:bg-foreground/[0.05] focus-visible:ring-0 md:text-base dark:bg-transparent dark:hover:bg-foreground/[0.03] dark:focus-visible:bg-foreground/[0.05]";

/**
 * The draft inside a person's card, as something you can work on rather than just read: type in
 * it where it stands, one-tap rewrites to nudge it, Undo to step back, Copy.
 *
 * The caller holds the text, because its Send button sits outside this. `onText` follows every
 * keystroke; `onSave` is told each time it settles (an edit finished, a rewrite landed, an
 * undo), which is how a draft is kept across a reload.
 *
 * The rewrites send the draft and nothing else: see `chat-refine.ts` for what the server
 * does with it and why the instruction is a fixed enum rather than something typed.
 */
export function DraftEditor({
  text,
  onText,
  subject,
  name,
  onSave,
  onAiText,
  busy,
  setBusy,
  onClose,
}: {
  text: string;
  onText: (text: string) => void;
  /** Told the draft each time it settles, never per keystroke. */
  onSave?: (text: string) => void;
  /**
   * Told Orbit's own text behind the draft: what a rewrite wrote, and after Undo what it went back
   * to. Whose words those are isn't known here, and this way they never pass for the person's.
   */
  onAiText?: (text: string) => void;
  /** The rewrite under way, which the caller holds for its Send button too. */
  busy: RefineKind | null;
  setBusy: (kind: RefineKind | null) => void;
  /** Its subject line, while this visit still has it: only the body is stored. */
  subject?: string;
  /** Who the message is for, for the field's accessible name. */
  name: string;
  onClose: () => void;
}) {
  /** What it opened with, to tell the person's own words in a copy from the draft's. */
  const [initial] = useState(text);
  /** Earlier versions, newest last. Undo pops it. */
  const [stack, setStack] = useState<string[]>([]);
  const [copied, flashCopied] = useCopied();
  const [status, setStatus] = useState("");
  const editStartRef = useRef(text);
  const field = useRef<HTMLTextAreaElement>(null);

  function finishEditing() {
    // One undo step per editing session, not per keystroke.
    const before = editStartRef.current;
    if (text === before) return;
    setStack((s) => [...s, before]);
    onSave?.(text);
  }

  async function refine(kind: RefineKind, done: string) {
    if (busy || !text.trim()) return;
    setBusy(kind);
    setStatus("");
    try {
      const res = await refineChatDraft(text, kind);
      if (res.ok) {
        setStack((s) => [...s, text]);
        onText(res.draft);
        onAiText?.(res.draft);
        onSave?.(res.draft);
        setStatus(done);
      } else {
        toast.error(res.error);
      }
    } catch {
      toast.error("Couldn’t rewrite that — your draft is unchanged");
    } finally {
      setBusy(null);
    }
  }

  function undo() {
    const previous = stack[stack.length - 1];
    if (previous === undefined) return;
    setStack(stack.slice(0, -1));
    onText(previous);
    onAiText?.(previous);
    onSave?.(previous);
    setStatus("Undid the last change");
  }

  /** ⌘C and ⌘X in the message box. A cut is told before the words go, so both read them the same way. */
  function onCopyOrCut(e: ClipboardEvent<HTMLTextAreaElement>) {
    const used = copiedFrom({ subject: "", body: text, aiBody: initial }, e.currentTarget);
    if (used) noteDraftLeft(used.body);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      flashCopied();
      noteDraftLeft(text);
    } catch {
      toast.error("Couldn’t copy that — try selecting the text instead");
    }
  }

  return (
    <div className="space-y-3 border-t pt-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[0.9375rem] font-semibold">Draft email</p>
        <div className="-mr-2 flex">
          <CardAction label="Edit the draft" onClick={() => field.current?.focus()} disabled={busy !== null}>
            <Pencil aria-hidden />
          </CardAction>
          <CardAction label="Undo the last change" onClick={undo} disabled={stack.length === 0 || busy !== null}>
            <Undo2 aria-hidden />
          </CardAction>
          <CardAction label={copied ? "Copied" : "Copy the draft"} onClick={copy}>
            {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          </CardAction>
          <CardAction label="Close the draft" onClick={onClose}>
            <X aria-hidden />
          </CardAction>
        </div>
      </div>

      {subject && <p className="font-medium break-words">{subject}</p>}
      <Textarea
        ref={field}
        value={text}
        onChange={(e) => onText(e.target.value)}
        onFocus={() => {
          editStartRef.current = text;
        }}
        onBlur={finishEditing}
        onCopy={onCopyOrCut}
        onCut={onCopyOrCut}
        onKeyDown={(e) => {
          // Escape leaves the field with the edit kept; it must not also close what is around it.
          if (e.key === "Escape") {
            e.stopPropagation();
            e.currentTarget.blur();
          }
        }}
        readOnly={busy !== null}
        maxLength={DRAFT_MAX_CHARS}
        aria-label={`Message to ${name}`}
        className={cn(PLAIN_FIELD, "max-h-none min-h-0 leading-relaxed", busy && "opacity-60")}
      />

      <div className="flex flex-wrap gap-2" role="group" aria-label="Rewrite the draft">
        {REWRITES.map(({ kind, label, done }) => (
          <ChatButton
            key={kind}
            className="rounded-full font-normal"
            onClick={() => refine(kind, done)}
            disabled={busy !== null}
            aria-busy={busy === kind}
          >
            {busy === kind && <Loader2 className="animate-spin" aria-hidden />}
            {label}
          </ChatButton>
        ))}
      </div>

      {/* Announced, not shown: the text changing under a screen reader says nothing by itself. */}
      <span className="sr-only" role="status" aria-live="polite">
        {status}
      </span>
    </div>
  );
}
