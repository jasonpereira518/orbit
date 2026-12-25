"use client";

/**
 * `CaptureResumeNotice`: the state /capture opens in when a fresh job is waiting on you:
 * extracted but not reviewed. Deliberately a full card rather than a banner above the input
 * UI — the cards are the thing to do next, and a paste box under them would invite starting
 * something else. `StaleDraftNotice` (bottom of the file) is the opposite: a slim banner for
 * a draft left for days, shown above the normal input UI.
 */
import { formatDay } from "@/lib/dates";
import { motion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { discardStaleDraft } from "@/actions/capture-jobs";
import { clearCaptureJob, useCaptureJob } from "@/lib/capture/job-store";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { friendlyError } from "@/lib/errors";
import { toast } from "@/lib/toast";
import { DUR, EASE_HOUSE } from "@/lib/motion";
import { PlanetBadge } from "@/components/capture/review/planet-badge";
import { firstNameOf, joinNames } from "@/lib/capture/review-copy";

export function CaptureResumeNotice({
  names,
  sourceLabel,
  lead,
  onReview,
  onStartOver,
}: {
  /** Everyone found, in card order. */
  names: readonly string[];
  /** "your notes", "a voice note", "a meeting" */
  sourceLabel: string;
  /** The sentence over the card, drawn the way the host page draws its title. */
  lead: (title: string, sub?: string) => React.ReactNode;
  onReview: () => void;
  onStartOver: () => void;
}) {
  const count = names.length;
  const shown = Math.min(count, 4);
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.98 }}
      transition={{ duration: DUR.base, ease: EASE_HOUSE }}
      className="space-y-6"
    >
      {lead(`${count} ${count === 1 ? "person" : "people"} ready to review`, `Pulled from ${sourceLabel}. Nothing is saved until you check ${count === 1 ? "them" : "each one"}.`)}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-4 rounded-[1.875rem] border border-border/70 bg-card p-5 shadow-md sm:px-7">
        <div aria-hidden className="flex -space-x-3">
          {Array.from({ length: shown }).map((_, i) => (
            <PlanetBadge key={i} index={i} size="sm" className="ring-2 ring-card" />
          ))}
          {count > shown && (
            <span className="grid size-10 place-items-center rounded-full bg-muted text-xs font-medium text-muted-foreground ring-2 ring-card">
              +{count - shown}
            </span>
          )}
        </div>
        <p className="type-row min-w-0 flex-1 basis-40">
          {joinNames(count > 3 ? [...names.slice(0, 3), `${count - 3} more`] : names)}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" className="h-11 rounded-full px-5 text-muted-foreground" onClick={onStartOver}>
            Start over
          </Button>
          <Button className="h-11 rounded-full px-6" onClick={onReview}>
            Review {count === 1 ? firstNameOf(names[0]) : "everyone"}
          </Button>
        </div>
      </div>
    </motion.div>
  );
}

/**
 * A draft left for days: offered, never opened for you. Resume goes to `<path>?job=<id>`,
 * which the pages treat as an explicit ask (`shouldAutoOpenJob`), so it opens where it was left.
 */
export function StaleDraftNotice({
  jobId,
  kind,
  updatedAt,
  itemCount,
  path,
}: {
  jobId: string;
  kind: "meeting" | "notes";
  /** ISO time the draft was last touched. */
  updatedAt: string;
  /** People in the draft still to check. */
  itemCount: number;
  path: "/capture" | "/meetings";
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const date = formatDay(updatedAt);
  // The app-wide job store may still hold this draft from another page; it must not bring
  // the old review back over the input form.
  const { job: stored } = useCaptureJob();
  useEffect(() => {
    if (stored?.id === jobId) clearCaptureJob(jobId);
  }, [stored?.id, jobId]);
  async function discard() {
    setBusy(true);
    try {
      const res = await discardStaleDraft(jobId);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      if (!res.discarded) toast.info("That draft has already changed");
      clearCaptureJob(jobId);
      router.refresh();
    } catch (err) {
      toast.error(friendlyError(err, "Couldn’t discard that draft — try again?"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[1.375rem] border border-border/70 bg-card py-2.5 pr-2.5 pl-5">
      <p className="text-base text-foreground" suppressHydrationWarning>
        Unsaved {kind} from {date}
        {itemCount > 0 ? ` · ${itemCount} ${itemCount === 1 ? "person" : "people"}` : ""}
      </p>
      <div className="flex gap-2">
        {/* A link, not a button: this is the first thing pressed on a fresh page, and a link
            still works when the press lands before React has loaded. */}
        <Link href={`${path}?job=${jobId}`} className={buttonVariants({ className: "rounded-full" })}>
          Resume
        </Link>
        <Button
          variant="ghost"
          className="rounded-full text-muted-foreground"
          disabled={busy}
          onClick={() => setConfirming(true)}
        >
          Discard
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Discard this draft?"
        description="It is deleted and can’t be recovered. Anyone already saved from it stays."
        confirmLabel="Discard draft"
        destructive
        onConfirm={() => void discard()}
      />
    </div>
  );
}
