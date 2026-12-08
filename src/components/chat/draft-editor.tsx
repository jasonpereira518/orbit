"use client";

import { Check, Copy, Loader2, Pencil, Undo2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "@/lib/toast";

import { refineChatDraft } from "@/actions/chat";
import { CardAction, ChatChip, useCopied } from "@/components/chat/cards/chat-card";
import { Textarea } from "@/components/ui/textarea";
import { DRAFT_MAX_CHARS } from "@/lib/chat-draft";
import type { RefineKind } from "@/lib/chat-refine";
import { cn } from "@/lib/utils";

const CHIPS: ReadonlyArray<{ kind: RefineKind; label: string; done: string }> = [
  { kind: "shorter", label: "Shorter", done: "Made it shorter" },
  { kind: "warmer", label: "Warmer", done: "Made it warmer" },
  { kind: "direct", label: "More direct", done: "Made it more direct" },
  { kind: "formal", label: "More formal", done: "Made it more formal" },
];

/**
 * The draft on a recommendation card, as something you can work on rather than just read:
 * click it (or the pencil) to edit, one-tap rewrites to nudge it, Undo to step back, Copy.
 *
 * The text is client state while it is being worked on; `onSave` is told each time it settles
 * (an edit finished, a rewrite landed, an undo), which is how the card keeps it across a
 * reload. `actions` is where sending plugs in, handed the text as it stands.
 *
 * The rewrite chips send the draft and nothing else — see `chat-refine.ts` for what the server
 * does with it and why the instruction is a fixed enum rather than something typed.
 */
export function DraftEditor({
  initial,
  name,
  actions,
  onSave,
}: {
  /** Told the draft each time it settles, never per keystroke. */
  onSave?: (text: string) => void;
  initial: string;
  /** Who the message is for, for the field's accessible name. */
  name: string;
  /** Extra controls in the toolbar (Send), given the draft as it currently reads. */
  actions?: (text: string) => ReactNode;
}) {
  const [text, setText] = useState(initial);
  /** Earlier versions, newest last. Undo pops it. */
  const [stack, setStack] = useState<string[]>([]);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<RefineKind | null>(null);
  const [copied, flashCopied] = useCopied();
  const [status, setStatus] = useState("");
  const editStartRef = useRef(initial);
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  // Focus with the caret at the end when editing starts, so typing continues the message.
  useEffect(() => {
    if (!editing) return;
    const el = fieldRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [editing]);

  const startEditing = useCallback(() => {
    editStartRef.current = text;
    setEditing(true);
  }, [text]);

  const finishEditing = useCallback(() => {
    setEditing(false);
    // One undo step per editing session, not per keystroke.
    const before = editStartRef.current;
    if (text !== before) {
      setStack((s) => [...s, before]);
      onSave?.(text);
    }
  }, [text, onSave]);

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

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      flashCopied();
    } catch {
      toast.error("Couldn’t copy that — try selecting the text instead");
    }
  }

  return (
    // An inset inside its person's card: the card is the frame, this is the paper.
    <div className="rounded-lg bg-muted/50 p-2.5 text-xs">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-2xs font-medium text-muted-foreground">Draft</span>
        <div className="flex items-center gap-0.5 pointer-coarse:gap-4">
          <CardAction label="Edit draft" onClick={startEditing} disabled={editing || busy !== null}>
            <Pencil className="size-3.5" aria-hidden />
          </CardAction>
          <CardAction label="Undo last change" onClick={undo} disabled={stack.length === 0 || busy !== null}>
            <Undo2 className="size-3.5" aria-hidden />
          </CardAction>
          <CardAction label={copied ? "Copied" : "Copy draft"} onClick={copy}>
            {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
          </CardAction>
        </div>
      </div>

      {editing ? (
        <Textarea
          ref={fieldRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={finishEditing}
          onKeyDown={(e) => {
            // Escape leaves the field with the edit kept; it must not also close a sheet.
            if (e.key === "Escape") {
              e.stopPropagation();
              e.currentTarget.blur();
            }
          }}
          maxLength={DRAFT_MAX_CHARS}
          aria-label={`Draft message to ${name}`}
          className="min-h-20 bg-background text-xs md:text-xs"
        />
      ) : (
        <p
          role="button"
          tabIndex={0}
          aria-label={`Draft message to ${name}. Activate to edit.`}
          onClick={startEditing}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              startEditing();
            }
          }}
          className={cn(
            "cursor-text whitespace-pre-wrap rounded text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/50",
            busy && "opacity-60",
          )}
        >
          {text}
        </p>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-1 pointer-coarse:gap-4" role="group" aria-label="Rewrite the draft">
        {CHIPS.map((chip) => (
          <ChatChip
            key={chip.kind}
            onClick={() => refine(chip.kind, chip.done)}
            disabled={busy !== null || editing}
            aria-busy={busy === chip.kind}
            className="font-normal text-muted-foreground"
          >
            {busy === chip.kind && <Loader2 className="size-3 animate-spin" aria-hidden />}
            {chip.label}
          </ChatChip>
        ))}
      </div>

      {actions && <div className="mt-2">{actions(text)}</div>}

      {/* Announced, not shown: the text changing under a screen reader says nothing by itself. */}
      <span className="sr-only" role="status" aria-live="polite">
        {status}
      </span>
    </div>
  );
}
