"use client";

import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { getEvidenceSnippet } from "@/actions/chat";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { friendlyError } from "@/lib/errors";
import { interactionTypeLabel } from "@/lib/interaction-types";
import { plainErrorRead } from "@/lib/plain-error";
import { TOAST_COPY } from "@/lib/toast-copy";
import { cn } from "@/lib/utils";

/** What a citation opens, without the answer that it couldn't be read. */
type Snippet = Exclude<Awaited<ReturnType<typeof getEvidenceSnippet>>, { found: null }>;

const CHIP =
  "mx-0.5 inline-flex size-4 -translate-y-0.5 items-center justify-center rounded-full bg-muted text-3xs font-medium text-muted-foreground align-super";

/**
 * A `[eN]` marker in an answer, rendered as a small numbered chip. Hovering or clicking it
 * fetches the snippet behind it live — nothing about the source is on the wire until then.
 * It opens the words the answer was shown; a deleted note reads as "removed", and one edited
 * since says so. One that couldn't be read says that, and is asked for again the next time.
 *
 * Without `messageId` (the answer is still streaming, so there is no saved row to read the
 * source from yet) it is the same chip, numbered, with nothing to open.
 */
export function SourceChip({ messageId, id, number }: { messageId?: string; id: string; number: number }) {
  if (!messageId) {
    return (
      <span className={CHIP} aria-label={`Source ${number}`}>
        {number}
      </span>
    );
  }
  return <LiveSourceChip messageId={messageId} id={id} number={number} />;
}

function LiveSourceChip({ messageId, id, number }: { messageId: string; id: string; number: number }) {
  const [snippet, setSnippet] = useState<Snippet | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);

  async function load() {
    if (snippet || loading) return;
    setLoading(true);
    setFailed(null);
    try {
      const answer = await getEvidenceSnippet(messageId, id);
      if (answer.found === null) {
        setFailed(answer.error);
        plainErrorRead(answer);
      } else {
        setSnippet(answer);
      }
    } catch (err) {
      const words = friendlyError(err, TOAST_COPY.sourceOpenFailed);
      setFailed(words);
      plainErrorRead({ error: words });
    } finally {
      setLoading(false);
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void load();
      }}
    >
      <PopoverTrigger
        openOnHover
        delay={200}
        className={cn(CHIP, "transition-colors hover:bg-primary hover:text-primary-foreground")}
        aria-label={`Source ${number}`}
      >
        {number}
      </PopoverTrigger>
      <PopoverContent className="w-64" side="top">
        {failed ? (
          <p className="text-xs text-muted-foreground" role="status">{failed}</p>
        ) : !snippet || loading ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
            <Loader2 className="size-3.5 animate-spin" aria-hidden /> Loading…
          </p>
        ) : !snippet.found ? (
          <p className="text-xs text-muted-foreground">That note has been removed.</p>
        ) : (
          <EvidenceSnippetBody snippet={snippet} />
        )}
      </PopoverContent>
    </Popover>
  );
}

const SOURCE_NOUN = { interaction: "note", contact: "profile", meeting: "meeting" } as const;

/** Said above the words, so what a source says now is never taken for what the answer used. */
function ChangeLine({ snippet }: { snippet: Extract<Snippet, { found: true }> }) {
  if (snippet.kind === "email_event" || !snippet.change) return null;
  const noun = SOURCE_NOUN[snippet.kind];
  const line = {
    edited: `This ${noun} has changed since this answer. It still says:`,
    partly: `Some of what this answer read in this ${noun} is no longer there. It still says:`,
    gone: `The words behind this answer are no longer in this ${noun}.${snippet.snippet ? " It now says:" : ""}`,
  }[snippet.change];
  return <p className="text-muted-foreground">{line}</p>;
}

/** What a found citation shows: who or what, when, the words, and a way to the source. Pure, so it renders without a popover. */
export function EvidenceSnippetBody({ snippet }: { snippet: Extract<Snippet, { found: true }> }) {
  return (
    <div className="flex flex-col gap-1.5 text-xs">
      {snippet.kind === "meeting" ? (
        <p className="font-medium text-foreground">{snippet.title}</p>
      ) : (
        <div className="flex items-center gap-2">
          {snippet.contactId && (
            <ContactAvatar
              contactId={snippet.contactId}
              fullName={snippet.contactName ?? ""}
              profileImageUrl={"photoUrl" in snippet ? snippet.photoUrl : null}
              size="sm"
              className="size-6 shrink-0"
            />
          )}
          <span className={cn("min-w-0 flex-1 truncate font-medium text-foreground", !snippet.contactId && "text-muted-foreground")}>
            {snippet.contactName ?? (snippet.kind === "email_event" ? "From your email" : "Not tied to a contact")}
          </span>
        </div>
      )}
      {snippet.kind === "meeting" && <p className="text-muted-foreground">{snippet.date} · Recorded meeting</p>}
      {snippet.kind === "interaction" && (
        <p className="text-muted-foreground">
          {snippet.date} · {interactionTypeLabel(snippet.interactionType)}
        </p>
      )}
      {snippet.kind === "email_event" && <p className="text-muted-foreground">{snippet.date} · Email</p>}
      <ChangeLine snippet={snippet} />
      {snippet.snippet && <p className="leading-relaxed text-foreground">{snippet.snippet}</p>}
      {snippet.kind === "email_event" && snippet.quote && (
        <p className="border-l-2 border-border pl-2 leading-relaxed text-muted-foreground">In the email: “{snippet.quote}”</p>
      )}
      {snippet.kind === "meeting" && (
        <Link href={`/meetings/${snippet.meetingId}`} className="mt-0.5 text-primary underline underline-offset-2">
          Open meeting
        </Link>
      )}
      {snippet.contactId && (
        <Link
          href={
            snippet.kind === "interaction"
              ? `/contacts/${snippet.contactId}?interaction=${snippet.interactionId}`
              : `/contacts/${snippet.contactId}`
          }
          className="mt-0.5 text-primary underline underline-offset-2"
        >
          Open in profile
        </Link>
      )}
    </div>
  );
}
