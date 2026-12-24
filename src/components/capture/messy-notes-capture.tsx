"use client";

/**
 * The Messy Notes tab: a box for the notes, and under it the three other ways they can
 * arrive — a file, the webcam, or your phone. Whatever comes in lands in the box; Extract
 * is the one button.
 *
 * The box is a `MentionComposer`, so `@` names somebody already in the orbit. That earns its
 * place here and not only in chat: extraction otherwise works out who a note is about from
 * the prose, and a guess is exactly what you do not want for the person whose name you were
 * about to type anyway. A pick skips the guessing — see `resolveMentionsWithPicks`.
 *
 * Two or more files at once open the notes sorter first, as the Notes Library tab does, and
 * whatever it confirms — one note or twelve — is read as background jobs that join the
 * upload's queue. Only a SINGLE file lands in the box. The sorter used to send a one-note
 * sort to the box too, but that path fired one upload per file kind ("merge" for text,
 * "replace" for pages) without awaiting either, so which one won the box was a race.
 *
 * A single file is checked against what was already captured (by content hash) before it
 * is read ("Checking your file…"), and its transcribing ("Transcribing…") carries a Stop.
 */
import { formatDay } from "@/lib/dates";
import { tourAnchor } from "@/lib/tour/tour-anchors";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Info, Loader2 } from "lucide-react";
import { useConnectivity } from "@/lib/connectivity-store";
import { findCapturedFiles } from "@/actions/capture-jobs";
import { hashFilesSequentially } from "@/lib/capture/file-hash";
import { toast } from "@/lib/toast";
import { AiKeyNotice } from "@/components/ai-key-notice";
import { clearCaptureDraft, readCaptureDraft, writeCaptureDraft } from "@/lib/capture-draft";
import { CAPTURE_HANDOFF_EVENT, appendHandoff, takeCaptureHandoff } from "@/lib/capture-handoff";
import { ScanControls, useScanDropZone, sortAndNormalizeScanFiles } from "@/components/scan/scan-controls";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  FIELD_BARE,
  FIELD_SHELL,
  MentionComposer,
} from "@/components/composer/mention-composer";
import { MarkdownToolbar } from "@/components/composer/markdown-toolbar";
import { useModKeyLabel } from "@/lib/use-mod-key";
import { CAPTURE_FILE_ACCEPT } from "@/lib/capture/ingest-client";
import { extractLinkedInProfileRefs, isLinkedInOnlyPaste } from "@/lib/linkedin-paste";
import type { CaptureIngest } from "@/lib/capture/use-capture-ingest";
import { isIgnorableFile } from "@/lib/capture/file-drop";
import { useCaptureFanout } from "@/lib/capture/use-capture-fanout";
import {
  emptyState,
  oversizedUploads,
  planUploads,
  separateTray,
  stageFiles,
  type PlannedUpload,
  type StagedFile,
} from "@/lib/capture/bins";
import { anchorForFile } from "@/lib/capture/file-date";
import { estimatePreparedBytes } from "@/lib/capture/prepare-upload";
import { CAPTURE_MAX_UPLOAD_BYTES, formatUploadSize } from "@/lib/capture-limits";
import { UploadFilesDialog } from "@/components/capture/upload-files-dialog";
import { NotesSorterDialog } from "@/components/capture/notes-sorter-dialog";
import { NotesFanoutList } from "@/components/capture/notes-library-upload";
import { DriveCaptureButton, type DriveCaptureConfig } from "@/components/capture/drive-capture-button";
import { cn } from "@/lib/utils";
import type { AiAccessDenial } from "@/lib/managed-ai-policy";

/** Debounce for the draft autosave: long enough not to write on every keystroke. */
const DRAFT_SAVE_DELAY_MS = 500;

export function MessyNotesCapture({
  ingest,
  onExtract,
  extracting,
  preferredContactName,
  panelId,
  tabId,
  draftKey,
  acceptsHandoff = false,
  onQueued,
  drive = null,
  canUseSync = false,
}: {
  ingest: CaptureIngest;
  onExtract: () => void;
  extracting: boolean;
  preferredContactName?: string | null;
  panelId: string;
  tabId: string;
  /** `captureDraftKey(userId, contactId)` — the notes box autosaves under it (see capture-draft.ts). */
  draftKey?: string | null;
  /** The command palette's "Capture this" text lands here. Off when logging with one person. */
  acceptsHandoff?: boolean;
  /** The jobs a multi-note sort created, once every note has settled. */
  onQueued?: (jobIds: string[]) => void;
  /** Google Picker config; the Drive button hides itself when this is incomplete. */
  drive?: DriveCaptureConfig | null;
  canUseSync?: boolean;
}) {
  const fanout = useCaptureFanout({ onSettled: onQueued });
  const [incoming, setIncoming] = useState<{ file: File; path: string }[]>([]);
  /** How many files are being hashed, checked and decoded before their upload starts. */
  const [preparing, setPreparing] = useState(0);
  const [uploadOpen, setUploadOpen] = useState(false);
  /** Set once a single uploaded file has been read into the box; the effect below then extracts. */
  const extractWhenRead = useRef(false);
  const busy = ingest.busy || extracting || fanout.running || preparing > 0;
  const { notes, setNotes, mentionPicks, setMentionPicks } = ingest;
  // A paste of nothing but profile URLs is looked up directly, with no model pass — so it
  // has to stay available when there is no AI key, which is exactly when it matters most.
  const pastedProfiles = extractLinkedInProfileRefs(notes);
  const linkedInOnly = pastedProfiles.length > 0 && isLinkedInOnlyPaste(notes);
  // Extract with no network used to spin forever. The shell's banner already says why;
  // the button says it too, and nothing is sent.
  const offline = useConnectivity().status !== "online";
  const canExtract = !busy && !offline && Boolean(notes.trim()) && (ingest.hasApiKey || linkedInOnly);
  // From a person's page the note is about them, so the box asks about them by first name.
  const firstName = preferredContactName?.trim().split(/\s+/)[0];
  const placeholder = firstName ? `What happened with ${firstName}?` : "Who did you meet? Jot it down messy.";
  const [restored, setRestored] = useState(false);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const mod = useModKeyLabel();
  const loadedKeyRef = useRef<string | null>(null);

  // Restore the draft (and take a waiting handoff) once per key. Deferred a microtask —
  // this reads an external store, not props — and a superseded run must not read at all,
  // because taking the handoff is destructive.
  useEffect(() => {
    if (!draftKey) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const draft = readCaptureDraft(window.localStorage, draftKey);
      const handed = acceptsHandoff ? takeCaptureHandoff(window.sessionStorage) : null;
      const current = notesRef.current?.value ?? "";
      const base = current.trim() ? current : (draft?.notes ?? "");
      const next = handed ? appendHandoff(base, handed) : base;
      if (next !== current) setNotes(next);
      // Picks come back only alongside the draft's own text. Restored over something the
      // user has already typed they would claim tokens that are not in the box — inert
      // while that is true, and wrong the moment one of those names gets typed.
      if (draft?.notes && !current.trim()) {
        setMentionPicks(draft.mentionPicks);
        setRestored(true);
      }
      loadedKeyRef.current = draftKey;
      if (handed) notesRef.current?.focus();
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, acceptsHandoff]);

  // "Capture this" while this page is already open: no navigation, so no mount to read it.
  useEffect(() => {
    if (!acceptsHandoff) return;
    function onHandoff() {
      const handed = takeCaptureHandoff(window.sessionStorage);
      if (!handed) return;
      setNotes(appendHandoff(notesRef.current?.value ?? "", handed));
      notesRef.current?.focus();
    }
    window.addEventListener(CAPTURE_HANDOFF_EVENT, onHandoff);
    return () => window.removeEventListener(CAPTURE_HANDOFF_EVENT, onHandoff);
  }, [acceptsHandoff, setNotes]);

  // Autosave while the notes are being written; flushed on pagehide so closing the tab
  // right after typing — the case the draft exists for — loses nothing.
  useEffect(() => {
    if (!draftKey || loadedKeyRef.current !== draftKey) return;
    const draft = { notes, sources: ingest.sources, photoIds: [] as string[], mentionPicks };
    const flush = () => writeCaptureDraft(window.localStorage, draftKey, draft);
    // Emptying the box removes the draft on the spot. Debouncing that write let a quick
    // navigation cancel it (`pagehide` does not fire on an in-app route change), so the text
    // the person had just deleted came back on the next visit.
    if (!notes.trim()) {
      flush();
      return;
    }
    const timer = window.setTimeout(flush, DRAFT_SAVE_DELAY_MS);
    window.addEventListener("pagehide", flush);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pagehide", flush);
    };
  }, [draftKey, notes, ingest.sources, mentionPicks]);

  const { dragging, dropProps } = useScanDropZone({
    onFiles: (files) => void acceptDropped(files),
    disabled: busy,
  });

  async function acceptDropped(files: File[]) {
    if (files.length > 1) return openSorter(files);
    await ingestIntoBox(files);
  }

  /**
   * The single-file path: whatever the file says lands in the box, ready to extract.
   *
   * Hashed and checked first. A file this person already captured is not read again
   * unless they say so — the toast's action re-enters here with `force` — because reading
   * it would bill the same pages twice and, once extracted, file the same meeting on the
   * same timeline twice. A failed check is not a refusal: the file is read as it always was.
   */
  async function ingestIntoBox(files: File[], opts: { force?: boolean } = {}) {
    if (!files.length) return;
    setPreparing(files.length);
    try {
      const fileHashes = (await hashFilesSequentially(files)).filter(Boolean);
      if (!opts.force && fileHashes.length) {
        const res = await findCapturedFiles(fileHashes).catch(() => null);
        const match = res?.ok ? res.matches[0] : null;
        if (match) {
          const when = formatDay(match.capturedAt);
          toast.message(
            files.length === 1 ? `You already captured ${files[0].name} on ${when}` : `You already captured these on ${when}`,
            {
              description: "Nothing new was read",
              action: { label: "Read it again", onClick: () => void ingestIntoBox(files, { force: true }) },
            }
          );
          return;
        }
      }
      const { pages, raw } = await sortAndNormalizeScanFiles(files);
      // One file makes one of these, never both, so the two uploads cannot race for the box.
      if (raw.length) ingest.handleFilesSelected(raw, { fileHashes });
      if (pages.length) ingest.ingestScanPages(pages, { fileHashes });
    } finally {
      setPreparing(0);
    }
  }

  /**
   * Extract people from the upload pop-up. It does what pressing Extract on the box does, for
   * the files: one file is read into the box and extracted from there; several are each their
   * own note, read as background jobs in this upload's queue — the sorter's "separate" layout,
   * without stopping to ask, since the person has just said what they want done.
   */
  async function extractUploaded(files: File[]) {
    const kept = files.filter((f) => !isIgnorableFile(f.name));
    if (!kept.length) return;
    if (kept.length === 1) {
      await ingestIntoBox(kept);
      extractWhenRead.current = true;
      return;
    }
    setPreparing(kept.length);
    try {
      const hashes = await hashFilesSequentially(kept);
      const byId = new Map<string, File>();
      const staged: StagedFile[] = kept.map((file, i) => {
        const id = crypto.randomUUID();
        byId.set(id, file);
        return {
          id,
          name: file.name,
          size: file.size,
          type: file.type,
          lastModified: file.lastModified,
          path: "",
          hash: hashes[i] ?? "",
        };
      });
      let state = separateTray(
        stageFiles(emptyState(), staged).state,
        () => crypto.randomUUID(),
        (file) => {
          const guess = anchorForFile({ name: file.name, lastModified: file.lastModified });
          return { name: file.name.replace(/\.[^.]+$/, "").trim() || file.name, anchorIso: guess.iso };
        }
      );
      // A file captured before is left out, as the sorter does by default — reading it again
      // would bill the same pages twice.
      const known = new Set<string>();
      const res = await findCapturedFiles(state.files.map((f) => f.hash).filter(Boolean)).catch(() => null);
      if (res?.ok) for (const m of res.matches) known.add(m.hash);
      const skipped = state.files.filter((f) => f.hash && known.has(f.hash));
      if (skipped.length) {
        state = { ...state, excludedIds: skipped.map((f) => f.id) };
        toast.message(
          skipped.length === 1
            ? `Skipped ${skipped[0].name} — you already captured it`
            : `Skipped ${skipped.length} files you already captured`
        );
      }
      const plans = planUploads(
        state,
        (file) => {
          const guess = anchorForFile({ name: file.name, lastModified: file.lastModified });
          return { name: file.name.replace(/\.[^.]+$/, "").trim() || file.name, anchorIso: guess.iso };
        },
        estimatePreparedBytes
      );
      if (!plans.length) return;
      const oversized = oversizedUploads(plans, CAPTURE_MAX_UPLOAD_BYTES);
      if (oversized.length) {
        toast.error(`${oversized[0].label} is over ${formatUploadSize(CAPTURE_MAX_UPLOAD_BYTES)} — remove it and try again`);
        return;
      }
      fanout.start(plans, (id) => byId.get(id));
    } finally {
      setPreparing(0);
    }
  }

  // Extract once the single uploaded file has finished reading into the box. Waits on `busy`
  // rather than the read's own promise so the click handler sees the notes it just produced.
  useEffect(() => {
    if (!extractWhenRead.current || busy) return;
    extractWhenRead.current = false;
    if (ingest.notes.trim() && (ingest.hasApiKey || linkedInOnly)) onExtract();
  }, [busy, ingest.notes, ingest.hasApiKey, linkedInOnly, onExtract]);

  function openSorter(files: File[]) {
    const kept = files.filter((f) => !isIgnorableFile(f.name));
    if (kept.length === 1) return void ingestIntoBox(kept);
    if (kept.length) setIncoming(kept.map((file) => ({ file, path: "" })));
  }

  /** Every note the sorter confirms is its own job — even when there is only one. */
  function onSorted(plans: PlannedUpload[], resolve: (fileId: string) => File | undefined) {
    setIncoming([]);
    fanout.start(plans, resolve);
  }

  return (
    <div
      id={panelId}
      role="tabpanel"
      aria-labelledby={tabId}
      {...tourAnchor("capture.notes")}
      {...dropProps}
      className={cn(
        "space-y-4 rounded-2xl border border-border/70 bg-card p-5 transition-colors sm:p-6",
        dragging && "border-dashed border-import-scan bg-import-scan/5"
      )}
    >
      {!ingest.hasApiKey && (
        <>
          <MissingKeyNotice reason={ingest.aiReason} />
          <p className="-mt-2 text-xs text-muted-foreground">
            Pasting a LinkedIn profile URL on its own still works without a key.
          </p>
        </>
      )}
      {preferredContactName && (
        <p className="rounded-xl bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
          Logging with <span className="font-medium text-foreground">{preferredContactName}</span> ·{" "}
          <Link href="/capture" className="underline underline-offset-2 hover:text-foreground">
            change
          </Link>
        </p>
      )}
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label htmlFor="capture-notes">Your notes</Label>
          <div className="flex items-center gap-2">
            {restored && notes.trim() && (
              <button
                type="button"
                className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                onClick={() => {
                  setNotes("");
                  setMentionPicks([]);
                  setRestored(false);
                  if (draftKey) clearCaptureDraft(window.localStorage, draftKey);
                }}
              >
                Restored from your last visit · clear
              </button>
            )}
            {/* Above the box rather than inside it: the box's top-right is the tips button's,
                and a row of buttons over the first line would need the text pushed down. */}
            <MarkdownToolbar textareaRef={notesRef} disabled={extracting} />
          </div>
        </div>
        {/* `relative` so the `@` menu — which `MentionComposer` renders as a sibling of the
            field box — anchors to the notes box rather than to the whole card. Below it
            rather than above: this box is most of a screen tall and you type at the bottom
            of it, so a menu above the box would open a long way from the caret. */}
        <div className="group/notes relative mt-2">
          <MentionComposer
            className={FIELD_SHELL}
            textareaRef={notesRef}
            value={ingest.notes}
            onValueChange={ingest.setNotes}
            picks={ingest.mentionPicks}
            onPicksChange={ingest.setMentionPicks}
            menuPlacement="below"
            // People only — `events` stays off. An event row splices a sentence about a past
            // conversation, which is something you do when asking a question, not when
            // writing one up.
            menuEnabled={!extracting}
            markdown
            id="capture-notes"
            // Short native placeholder for screen readers only; the visible one is the centered
            // overlay below (a native placeholder can't be vertically centered).
            placeholder={placeholder}
            // pr-10 keeps the first line clear of the tips button; same box feeds the highlights.
            boxClassName="py-2 pl-2.5 pr-10 text-base md:text-sm"
            textareaClassName={cn("min-h-[220px] placeholder:text-transparent", FIELD_BARE)}
            disabled={extracting}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
              e.preventDefault();
              if (canExtract) onExtract();
            }}
          />
          {!ingest.notes && (
            <p
              aria-hidden
              // Gone the moment the box is focused, not only once text arrives.
              className="pointer-events-none absolute inset-0 z-[2] flex items-center justify-center px-10 text-center text-sm text-muted-foreground transition-opacity duration-fast group-has-[textarea:focus]/notes:opacity-0"
            >
              {placeholder}
            </p>
          )}
          <Popover>
            <PopoverTrigger
              aria-label="Show tips and examples"
              className="absolute right-1.5 top-1.5 z-[2] flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Info className="size-4" />
            </PopoverTrigger>
            <PopoverContent
              side="bottom"
              align="end"
              // Below the button, or above it when there's no room: never beside it, and
              // shifted rather than flipped along the edge, so scrolling only ever moves it
              // between two spots.
              collisionAvoidance={{ side: "flip", align: "shift", fallbackAxisSide: "none" }}
              className="w-80 space-y-2 text-xs leading-relaxed">
              <p className="text-sm font-medium text-foreground">Tips</p>
              <p className="text-muted-foreground">
                Type <span className="font-medium text-foreground">@</span> to name someone already
                in your orbit, or paste a LinkedIn profile URL on its own to log someone.
              </p>
              <p className="text-muted-foreground">
                Markdown works: <span className="font-medium text-foreground">**bold**</span>,{" "}
                <span className="font-medium text-foreground">_italic_</span>,{" "}
                <span className="font-medium text-foreground"># heading</span>,{" "}
                <span className="font-medium text-foreground">- list</span>. {mod}+B and {mod}+I
                format the selection, Enter continues a list, Tab indents it.
              </p>
              <p className="pt-1 font-medium text-foreground">Example note</p>
              <div className="space-y-1.5 rounded-lg bg-muted/50 p-2.5 text-muted-foreground">
                <p>AWS Summit afterparty — talked with a few people over drinks about AI tooling.</p>
                <p>Met Sarah Chen — she leads Codex partnerships at OpenAI.</p>
                <p>Also caught up with Marcus Lee (Stripe, recruiting). He offered an intro to their AI infra team.</p>
              </div>
              <p className="text-muted-foreground">
                Or paste nothing but a profile URL: linkedin.com/in/sarah-chen
              </p>
            </PopoverContent>
          </Popover>
        </div>
      </div>

      <div className="space-y-2">
        <ScanControls
          accept={CAPTURE_FILE_ACCEPT}
          disabled={busy}
          onRawFiles={ingest.handleFilesSelected}
          onPages={ingest.ingestScanPages}
          onFiles={(files) => void acceptDropped(files)}
          onUploadClick={() => setUploadOpen(true)}
          onTranscript={(text, sources, jobId) => ingest.onPhoneTranscript(text, sources, jobId ?? null)}
        />
        <div className="flex flex-wrap items-center gap-2">
          {/* Each picked doc becomes its own job in this upload's queue, never box text —
              the same rule as a multi-file drop. */}
          <DriveCaptureButton
            drive={drive}
            canUseSync={canUseSync}
            disabled={busy || !ingest.hasApiKey}
            onQueued={(ids) => onQueued?.(ids)}
          />
          {/* Two different waits: a file hashed and checked against what was captured before
              (nothing has been sent yet, so there is nothing to stop), then its upload and
              transcription, which Stop can cancel. */}
          {ingest.busy ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" /> Transcribing…
              <StopReadingButton onStop={ingest.cancel} />
            </span>
          ) : preparing > 0 ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              {preparing === 1 ? "Checking your file…" : "Checking your files…"}
            </span>
          ) : null}
          <IngestMeta fileName={ingest.fileName} sources={ingest.sources} />
        </div>
        <p className="hidden text-xs text-muted-foreground md:block">Drop a file anywhere on this card, or paste a screenshot.</p>
      </div>

      <Button
        {...tourAnchor("capture.extract")}
        disabled={!canExtract}
        aria-keyshortcuts="Meta+Enter Control+Enter"
        className="w-full bg-primary text-primary-foreground hover:bg-primary/90 sm:w-auto"
        onClick={onExtract}
      >
        {offline
          ? "Offline"
          : linkedInOnly
            ? extracting
              ? "Looking up…"
              : pastedProfiles.length === 1
                ? "Look up profile"
                : `Look up ${pastedProfiles.length} profiles`
            : extracting
              ? "Reading…"
              : "Extract people"}
        {canExtract && (
          <span aria-hidden className="ml-1 hidden text-xs opacity-70 md:inline">
            {mod === "⌘" ? "⌘↵" : "Ctrl ↵"}
          </span>
        )}
      </Button>

      <UploadFilesDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        onExtract={(files) => void extractUploaded(files)}
        busy={busy}
        canExtract={ingest.hasApiKey}
      />
      {/* Mounted only while open: closing unmounts it, which is what revokes its previews. */}
      {incoming.length > 0 && (
        <NotesSorterDialog incoming={incoming} onCancel={() => setIncoming([])} onConfirm={onSorted} />
      )}
      <NotesFanoutList fanout={fanout} />
    </div>
  );
}

/** Capture's "AI can't run" notice — the shared one, worded for the gate's `reason`. */
export function MissingKeyNotice({ reason }: { reason?: AiAccessDenial | null }) {
  return <AiKeyNotice feature="capture" reason={reason} />;
}

/**
 * Stop, beside a "Reading…" / "Transcribing…" indicator. Shared with the voice tab. Small and
 * quiet on purpose: it sits in a status line, and a loud button there would read as the
 * thing to press next.
 */
export function StopReadingButton({ onStop }: { onStop: () => void }) {
  return (
    <button
      type="button"
      onClick={onStop}
      className="ml-1 rounded font-medium text-foreground underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
    >
      Stop
    </button>
  );
}

/** Filename and provenance for whatever was last ingested — "note.jpg · via photos:2". */
export function IngestMeta({ fileName, sources }: { fileName: string | null; sources: string[] }) {
  if (!fileName && !sources.length) return null;
  return (
    <span className="truncate text-xs text-muted-foreground">
      {fileName}
      {fileName && sources.length ? " · " : ""}
      {sources.length ? `via ${sources.join(", ")}` : ""}
    </span>
  );
}
