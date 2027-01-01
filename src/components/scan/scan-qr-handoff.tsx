"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { plainErrorRead } from "@/lib/plain-error";
import { toast } from "@/lib/toast";
import { DUR, EASE_HOUSE } from "@/lib/motion";
import { usePrefersReducedMotion } from "@/lib/use-prefers-reduced-motion";
import {
  cancelScanHandoffAction,
  finishScanHandoffAction,
  mintScanHandoffAction,
  watchScanHandoffAction,
  type MintedScanHandoff,
} from "@/actions/scan";
import type { CaptureJobView } from "@/lib/capture-jobs";

/** Matches `POLL_INTERVAL_MS` in `import-job-runner.ts`, so the app polls at one cadence. */
const POLL_INTERVAL_MS = 1500;

function formatRemaining(ms: number) {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** The text the phone has sent so far, in page order. */
export function transcriptFromJob(job: CaptureJobView): string {
  return job.blocks.map((b) => b.text.trim()).filter(Boolean).join("\n\n---\n\n");
}

/**
 * "Send it from your phone": a QR code, and a live view of what the phone is doing.
 *
 * The phone that scans this has no Clerk session and never gets one — signing into a CRM
 * on a phone keyboard is the friction this whole path exists to remove. The grant behind
 * the code is single-use and expires in ten minutes; see `src/lib/scan-handoff.ts`.
 *
 * Pages land on a capture job as they arrive, so the phone can send several batches and
 * either side can say "that's everything": Done on the phone, or the button here.
 */
export function ScanQrHandoff({
  active = true,
  onTranscript,
  onCancel,
}: {
  /**
   * Whether the code should be live. Goes false the instant the host starts closing.
   *
   * Same reasoning as `ScanCamera`'s `active`: this renders in a dialog, and a dialog only
   * unmounts after its exit animation, which a hidden tab never advances. Cancelling on
   * unmount would leave a code "closed" on screen but still redeemable, and still polled.
   */
  active?: boolean;
  onTranscript: (result: { transcript: string; sources: string[]; captureJobId: string }) => void;
  onCancel: () => void;
}) {
  const [handoff, setHandoff] = useState<MintedScanHandoff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<"waiting" | "uploading" | "ready">("waiting");
  const [pages, setPages] = useState(0);
  const [remaining, setRemaining] = useState<number>(0);
  const [finishing, setFinishing] = useState(false);
  const reduced = usePrefersReducedMotion();

  // Kept in a ref so the poll and the unmount cleanup always see the live token without
  // making either of them depend on state that would restart the interval.
  const tokenRef = useRef<string | null>(null);
  const doneRef = useRef(false);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void (async () => {
      const res = await mintScanHandoffAction();
      if (cancelled) {
        // Closed before the code came back: nobody will ever scan this one, so it must
        // not sit redeemable for ten minutes. (Also what stops a dev-mode StrictMode
        // double-mount from leaking a live grant.)
        if (res.ok) void cancelScanHandoffAction(res.handoff.token);
        return;
      }
      if (!res.ok) {
        setError(res.error);
        plainErrorRead(res);
        return;
      }
      tokenRef.current = res.handoff.token;
      setHandoff(res.handoff);
    })();
    return () => {
      // Runs when `active` goes false AND on unmount. A code left on a closed card must
      // not stay redeemable — and clearing the ref is what stops the poll, which bails
      // without a token.
      cancelled = true;
      if (!doneRef.current && tokenRef.current) {
        void cancelScanHandoffAction(tokenRef.current);
      }
      tokenRef.current = null;
    };
  }, [active]);

  // Expiry countdown. Its own interval, not the poll's, so the clock stays smooth even if
  // a poll is slow.
  useEffect(() => {
    if (!handoff) return;
    const expiry = new Date(handoff.expiresAtIso).getTime();
    const tick = () => setRemaining(expiry - Date.now());
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [handoff]);

  const finish = useCallback(
    (job: CaptureJobView) => {
      doneRef.current = true;
      onTranscript({ transcript: transcriptFromJob(job), sources: job.sources, captureJobId: job.id });
    },
    [onTranscript]
  );

  useEffect(() => {
    if (!handoff) return;
    let stopped = false;
    const jobId = handoff.captureJobId;
    /** The failure already shown. Every poll brings it again until the phone sends more pages. */
    let shown: string | null = null;

    // eslint-disable-next-line @typescript-eslint/no-misused-promises -- the async body catches its own errors; nothing can reject out of it
    const id = window.setInterval(async () => {
      const token = tokenRef.current;
      if (!token || stopped || doneRef.current) return;

      let res: Awaited<ReturnType<typeof watchScanHandoffAction>>;
      try {
        res = await watchScanHandoffAction(token, jobId);
      } catch {
        // best-effort: a dropped request is retried on the next tick.
        return;
      }
      if (stopped || doneRef.current) return;
      if (!res.ok) return; // A transient failure is not worth tearing the card down for.

      const watch = res.watch;
      if (watch.state === "expired") {
        stopped = true;
        setError("That code expired. Generate a new one.");
        return;
      }
      const failure = watch.error && `${watch.ref} ${watch.error}`;
      if (watch.error && failure !== shown) toast.failure({ error: watch.error, ref: watch.ref });
      shown = failure;
      setPages(watch.pages);
      if (watch.state === "done" && watch.job) {
        stopped = true;
        finish(watch.job);
        return;
      }
      setPhase(watch.state === "uploading" ? "uploading" : watch.pages > 0 ? "ready" : "waiting");
    }, POLL_INTERVAL_MS);

    return () => {
      stopped = true;
      window.clearInterval(id);
    };
  }, [handoff, finish]);

  async function finishFromDesktop() {
    const token = tokenRef.current;
    if (!token || finishing) return;
    setFinishing(true);
    const res = await finishScanHandoffAction(token);
    setFinishing(false);
    if (!res.ok || !res.job) {
      toast.failure(res.ok ? { error: "Couldn’t find those pages — try again?" } : res);
      return;
    }
    finish(res.job);
  }

  const expired = handoff !== null && remaining <= 0;

  if (error || expired) {
    return (
      <div className="space-y-3 text-center">
        <p className="text-sm text-muted-foreground">
          {error ?? "That code expired."}
        </p>
        <Button size="sm" variant="outline" onClick={onCancel}>
          Close
        </Button>
      </div>
    );
  }

  return (
    // No border of its own: this renders inside a dialog, which is already the frame.
    <div className="flex flex-col items-center gap-3 text-center">
      {handoff ? (
        <div
          // The SVG's fill is `currentColor`, so the code follows the theme instead of
          // vanishing into a dark card.
          className="w-40 text-ink [&>svg]:h-auto [&>svg]:w-full"
          aria-label="QR code linking to the phone camera page"
          role="img"
          data-scan-url={handoff.url}
          dangerouslySetInnerHTML={{ __html: handoff.svg }}
        />
      ) : (
        <Skeleton className="size-40 rounded-lg" />
      )}

      <div className="space-y-1">
        {/*
          A live region, and a crossfade rather than a layout change: the line sits under
          the person's eye while they look at their phone, and a jump would pull it back.
        */}
        <div aria-live="polite" className="h-5 text-xs text-muted-foreground">
          <AnimatePresence mode="wait" initial={false}>
            <motion.p
              key={`${phase}-${pages}`}
              initial={reduced ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={reduced ? undefined : { opacity: 0 }}
              transition={{ duration: DUR.base, ease: EASE_HOUSE }}
            >
              {phase === "uploading"
                ? "Phone connected — reading your pages…"
                : phase === "ready"
                  ? `${pages} ${pages === 1 ? "batch" : "batches"} received — send more, or finish here`
                  : "Waiting for your phone…"}
            </motion.p>
          </AnimatePresence>
        </div>
        {handoff && (
          <p className="text-xs text-muted-foreground-subtle">
            Link expires in {formatRemaining(remaining)}
          </p>
        )}
      </div>

      <div className="flex gap-2">
        {phase === "ready" && (
          <Button size="sm" className="bg-import-scan text-white hover:bg-import-scan/90" disabled={finishing} onClick={() => void finishFromDesktop()}>
            {finishing ? "Finishing…" : "That’s everything"}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
