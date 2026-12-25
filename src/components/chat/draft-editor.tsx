"use client";

import { Briefcase, Check, Copy, Ellipsis, Loader2, MoveRight, Scissors, Sun, Undo2, X } from "lucide-react";
import { useRef, useState, type ClipboardEvent, type ReactNode } from "react";
import { toast } from "@/lib/toast";

import { refineChatDraft } from "@/actions/chat";
import { CardAction, ChatButton, useCopied } from "@/components/chat/cards/chat-card";
import { noteDraftLeft } from "@/components/chat/note-draft-left";
import { Textarea } from "@/components/ui/textarea";
import { DRAFT_MAX_CHARS } from "@/lib/chat-draft";
import type { RefineKind } from "@/lib/chat-refine";
import { copiedFrom } from "@/lib/compose-text";
import { cn } from "@/lib/utils";

const REWRITES: ReadonlyArray<{ kind: RefineKind; label: string; done: string; icon: typeof Sun }> = [
  { kind: "shorter", label: "Shorter", done: "Made it shorter", icon: Scissors },
  { kind: "warmer", label: "Warmer", done: "Made it warmer", icon: Sun },
  { kind: "direct", label: "More direct", done: "Made it more direct", icon: MoveRight },
  { kind: "formal", label: "More formal", done: "Made it more formal", icon: Briefcase },
];
/** In view; the rest wait behind the dots. */
const REWRITES_SHOWN = 2;

/**
 * A draft's text reads as text, not as a form: no box until it is pointed at or being typed in,
 * when a faint wash marks it. 16px, so a phone does not zoom in on it. Shared with `DraftBlock`.
 */
export const PLAIN_FIELD =
  "-mx-2 h-auto w-[calc(100%+1rem)] resize-none rounded-lg border-transparent bg-transparent px-2 py-1 text-base text-foreground shadow-none hover:bg-foreground/[0.03] focus-visible:border-transparent focus-visible:bg-foreground/[0.05] focus-visible:ring-0 md:text-base dark:bg-transparent dark:hover:bg-foreground/[0.03] dark:focus-visible:bg-foreground/[0.05]";

/**
 * The draft inside a person's row, as something you can work on rather than just read: type in
 * it where it stands, one-tap rewrites to nudge it, Undo to step back, Copy.
 *
 * The text is client state while it is being worked on; `onSave` is told each time it settles
 * (an edit finished, a rewrite landed, an undo), which is how the row keeps it across a
 * reload. `actions` is where sending plugs in, handed the text as it stands.
 *
 * The rewrites send the draft and nothing else: see `chat-refine.ts` for what the server
 * does with it and why the instruction is a fixed enum rather than something typed.
 */
export function DraftEditor({
  initial,
  subject,
  name,
  actions,
  onSave,
  onClose,
}: {
  /** Told the draft each time it settles, never per keystroke. */
  onSave?: (text: string) => void;
  initial: string;
  /** Its heading, while this visit still has it: only the body is stored. */
  subject?: string;
  /** Who the message is for, for the field's accessible name. */
  name: string;
  /** The main action (Send), given the draft as it currently reads. */
  actions?: (text: string) => ReactNode;
  onClose: () => void;
}) {
  const [text, setText] = useState(initial);
  /** Earlier versions, newest last. Undo pops it. */
  const [stack, setStack] = useState<string[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState<RefineKind | null>(null);
  const [copied, flashCopied] = useCopied();
  const [status, setStatus] = useState("");
  const editStartRef = useRef(initial);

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
        setText(res.draft);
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
    setText(previous);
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
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-[0.9375rem] font-medium break-words">{subject || `Message to ${name}`}</p>
        <CardAction label="Close draft" onClick={onClose} className="-mr-2">
          <X aria-hidden />
        </CardAction>
      </div>

      <Textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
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

      <div className="flex flex-wrap items-center gap-2">
        {actions?.(text)}
        <ChatButton onClick={copy}>
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? "Copied" : "Copy"}
        </ChatButton>
        {stack.length > 0 && (
          <ChatButton kind="bare" onClick={undo} disabled={busy !== null} aria-label="Undo last change">
            <Undo2 aria-hidden /> Undo
          </ChatButton>
        )}
        <div className="flex flex-wrap items-center gap-1 @lg:ml-auto" role="group" aria-label="Rewrite the draft">
          {REWRITES.slice(0, more ? undefined : REWRITES_SHOWN).map(({ kind, label, done, icon: Icon }) => (
            <ChatButton key={kind} kind="bare" onClick={() => refine(kind, done)} disabled={busy !== null} aria-busy={busy === kind}>
              {busy === kind ? <Loader2 className="animate-spin" aria-hidden /> : <Icon aria-hidden />}
              {label}
            </ChatButton>
          ))}
          {!more && (
            <CardAction label="More ways to rewrite" onClick={() => setMore(true)}>
              <Ellipsis aria-hidden />
            </CardAction>
          )}
        </div>
      </div>

      {/* Announced, not shown: the text changing under a screen reader says nothing by itself. */}
      <span className="sr-only" role="status" aria-live="polite">
        {status}
      </span>
    </div>
  );
}
