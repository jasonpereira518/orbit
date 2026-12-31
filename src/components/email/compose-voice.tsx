"use client";

import { Loader2 } from "lucide-react";
import dynamic from "next/dynamic";
import { useId, useRef, useState } from "react";
import { getVoiceMessages } from "@/actions/email-compose";
import { Button } from "@/components/ui/button";
import { ExpandableText } from "@/components/ui/expandable-text";
import { CHANNEL_LABEL } from "@/lib/compose-channels";
import { voiceLine, type VoiceMessage, type VoiceUsed } from "@/lib/compose-text";
import { friendlyError } from "@/lib/errors";

// Fetched when it is first opened: most people never do.
const WritingInstructionsField = dynamic(
  () =>
    import("@/components/chat/writing-instructions-field").then(
      (m) => m.WritingInstructionsField,
      // Offline, or a deploy in between. Thrown, it would take the whole page down with the window.
      () => NotLoaded
    ),
  { ssr: false, loading: () => <Waiting>Getting your writing style…</Waiting> }
);

function NotLoaded() {
  return (
    <p className="text-destructive" role="alert">
      Couldn’t open that — refresh the page and try again
    </p>
  );
}

function Waiting({ children }: { children: string }) {
  return (
    <p className="flex items-center gap-2 text-muted-foreground" role="status">
      <Loader2 className="size-4 animate-spin" aria-hidden /> {children}
    </p>
  );
}

/**
 * The line under a draft that says what it was modelled on, and what a press on it opens below.
 * There for as long as the window is, whatever text is on screen: the style section holds notes
 * that may not be saved yet.
 */
export function ComposeVoice({ voice }: { voice: VoiceUsed | undefined }) {
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const line = voiceLine(voice);
  const ids = voice?.kind === "examples" ? voice.ids : null;
  /** Which draft's line this is. Another's starts closed, and never shows this one's messages. */
  const key = JSON.stringify(voice ?? null);
  const [openFor, setOpenFor] = useState<string | null>(null);
  const open = Boolean(line) && openFor === key;
  /** From then on the section is only ever hidden. */
  const [styleOpened, setStyleOpened] = useState(false);
  /** The messages last asked for, or why they couldn't be read. `found` is null while they are on their way. */
  const [asked, setAsked] = useState<{ key: string; found: VoiceMessage[] | string | null } | null>(null);
  const found = asked?.key === key ? asked.found : undefined;
  if (!line && !styleOpened) return null;

  async function load() {
    if (!ids) return;
    setAsked({ key, found: null });
    const res = await getVoiceMessages(ids).catch((err) => ({ ok: false as const, error: friendlyError(err, "Couldn’t get those messages") }));
    // Unless another draft's were asked for meanwhile.
    setAsked((a) => (a?.key === key ? { key, found: res.ok ? res.messages : res.error } : a));
  }

  const what = ids ? `the ${ids.length === 1 ? "message" : "messages"} this draft sounds like` : "the writing style Orbit learned";
  return (
    <div
      className="flex min-w-0 flex-col gap-2"
      hidden={!line}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        // This line, not the window around it.
        e.stopPropagation();
        toggle.current?.focus();
        setOpenFor(null);
      }}
    >
      {line && (
        <p className="flex items-center gap-1 text-xs text-muted-foreground">
          <span className="min-w-0">{line.text}</span>
          <Button
            ref={toggle}
            type="button"
            variant="link"
            className="h-auto px-1 text-xs"
            aria-label={`${line.action}: ${what}`}
            aria-expanded={open}
            aria-controls={id}
            onClick={() => {
              if (!ids) setStyleOpened(true);
              else if (found === undefined) void load();
              setOpenFor(open ? null : key);
            }}
          >
            {line.action}
          </Button>
        </p>
      )}
      <div id={id} hidden={!open} className="rounded-lg bg-muted/60 px-3 py-2.5">
        {styleOpened && (
          // Made for a sheet of its own, where it draws the edge and the padding itself.
          <div hidden={Boolean(ids)} className="[&>section]:border-0 [&>section]:p-0">
            <WritingInstructionsField active={open && !ids} />
          </div>
        )}
        {found === undefined ? null : found === null ? (
          <Waiting>Getting those messages…</Waiting>
        ) : typeof found === "string" ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-destructive" role="alert">
              {found}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                // This button goes while it tries, so a keyboard moves to the one that stays.
                toggle.current?.focus();
                void load();
              }}
            >
              Try again
            </Button>
          </div>
        ) : found.length ? (
          <ul className="flex flex-col gap-3" aria-label="Messages this draft sounds like">
            {found.map((m) => (
              <li key={m.id} className="flex min-w-0 flex-col gap-0.5">
                <p className="text-xs break-words text-muted-foreground">
                  <span className="font-medium text-foreground">{m.name}</span>
                  {m.channel && ` · ${CHANNEL_LABEL[m.channel]}`} · {m.month}
                </p>
                <div dir="auto">
                  <ExpandableText
                    text={m.text}
                    lines={4}
                    buttonClassName="rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50 max-sm:min-h-11"
                  />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground" role="status">
            Those messages are no longer in Orbit.
          </p>
        )}
      </div>
    </div>
  );
}
