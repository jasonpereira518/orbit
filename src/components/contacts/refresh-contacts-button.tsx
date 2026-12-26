"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Download, Ellipsis, RefreshCw, Upload } from "lucide-react";
import { toast } from "@/lib/toast";
import {
  listLinkedInRefreshTargets,
  refreshContactsFromLinkedIn,
  type LinkedInRefreshTarget,
} from "@/actions/contacts";
import { LINKEDIN_REFRESH_BATCH_SIZE } from "@/lib/outreach-types";
import { useHiddenSurfaces } from "@/components/layout/hidden-surfaces";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  finishBackgroundJob,
  startBackgroundJob,
  updateBackgroundJob,
} from "@/lib/background-jobs";
import { friendlyError } from "@/lib/errors";

type RefreshProgress = {
  done: number;
  total: number;
};

/**
 * The contacts list's "⋯" menu: bringing people in, taking them out, possible duplicates, and
 * "Update from LinkedIn", a network-wide, paid, background re-check of LinkedIn profiles. That
 * one used to be a plain "Refresh" button beside Add contact, which reads as "reload the list"
 * (CONTACTS-3), so it sits one menu away and asks first, saying how many people it will check.
 */
export function RefreshContactsButton({
  duplicates,
}: {
  /** The menu's item for possible duplicates, drawn by the page: only there when there are some. */
  duplicates?: ReactNode;
}) {
  const hidden = useHiddenSurfaces();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [progress, setProgress] = useState<RefreshProgress | null>(null);
  const [targets, setTargets] = useState<LinkedInRefreshTarget[] | null>(null);
  const [counting, setCounting] = useState(false);

  /** Counts who would be checked, then asks; nothing is fetched from LinkedIn until confirmed. */
  async function askToUpdate() {
    if (pending || counting) return;
    setCounting(true);
    try {
      const { targets } = await listLinkedInRefreshTargets();
      if (targets.length === 0) {
        toast.message("No contacts to refresh", {
          description: "All contacts have verified names and profile photos",
        });
        return;
      }
      setTargets(targets);
    } catch (err) {
      toast.error(friendlyError(err, "Couldn’t refresh your contacts — try again?"));
    } finally {
      setCounting(false);
    }
  }

  const pct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.done / progress.total) * 100))
      : 0;

  async function handleRefresh(targets: LinkedInRefreshTarget[]) {
    if (pending) return;
    setPending(true);
    setProgress({ done: 0, total: 0 });
    const jobId = `linkedin-refresh-${Date.now()}`;

    try {
      setProgress({ done: 0, total: targets.length });
      startBackgroundJob({
        id: jobId,
        kind: "linkedin-refresh",
        label: "Refreshing contacts, names, and photos",
        done: 0,
        total: targets.length,
        startedAt: Date.now(),
      });

      let refreshed = 0;
      let unmatched = 0;
      let failed = 0;
      let rateLimited = false;
      let namesFixed = 0;
      let avatarsUpdated = 0;

      for (let i = 0; i < targets.length; i += LINKEDIN_REFRESH_BATCH_SIZE) {
        const chunk = targets.slice(i, i + LINKEDIN_REFRESH_BATCH_SIZE);
        const result = await refreshContactsFromLinkedIn(
          chunk.map((t) => t.id)
        );
        refreshed += result.refreshed;
        unmatched += result.unmatched;
        failed += result.failed;
        namesFixed += result.namesFixed ?? 0;
        avatarsUpdated += result.avatarsUpdated ?? 0;
        if (result.rateLimited) rateLimited = true;
        const done = Math.min(i + chunk.length, targets.length);
        setProgress({ done, total: targets.length });
        updateBackgroundJob(jobId, { done, total: targets.length });
      }

      let resultMessage: string;
      if (refreshed > 0) {
        if (namesFixed > 0 && avatarsUpdated > 0) {
          resultMessage = `Refreshed ${refreshed} contact${refreshed === 1 ? "" : "s"} (${namesFixed} real name${namesFixed === 1 ? "" : "s"} resolved, ${avatarsUpdated} photo${avatarsUpdated === 1 ? "" : "s"} added)`;
        } else if (namesFixed > 0) {
          resultMessage = `Refreshed ${refreshed} contact${refreshed === 1 ? "" : "s"} (${namesFixed} real name${namesFixed === 1 ? "" : "s"} resolved)`;
        } else if (avatarsUpdated > 0) {
          resultMessage = `Updated photos for ${avatarsUpdated} contact${avatarsUpdated === 1 ? "" : "s"}`;
        } else {
          resultMessage = `Refreshed ${refreshed} contact${refreshed === 1 ? "" : "s"} from LinkedIn`;
        }
        toast.success(resultMessage);
      } else if (rateLimited) {
        resultMessage = "LinkedIn lookup rate limited";
        toast.message(resultMessage, {
          description:
            "LinkedIn isn’t available right now — try again in a few minutes",
        });
      } else {
        resultMessage = "No profiles updated";
        toast.message(resultMessage, {
          description:
            unmatched > 0
              ? "Couldn’t find public details for these profiles — check each is a public linkedin.com/in/… link"
              : "Nothing changed",
        });
      }

      if (failed > 0) {
        toast.error(
          `${failed} contact${failed === 1 ? "" : "s"} didn’t refresh — try again?`
        );
      }

      finishBackgroundJob(jobId, { status: "completed", resultMessage });
      router.refresh();
    } catch (err) {
      // Feeds the toast AND the job's stored error, which the notifications panel
      // renders — so both must be copy a person can read.
      const message = friendlyError(err, "Couldn’t refresh your contacts — try again?");
      toast.error(message);
      finishBackgroundJob(jobId, { status: "failed", error: message });
    } finally {
      setPending(false);
      setProgress(null);
    }
  }

  // Progress is spoken from a live region beside the button, not from the button itself: a
  // button can't carry aria-value* (and turning it into a progressbar mid-run took its role
  // away). Quarter steps, so a 300-contact run doesn't announce every photo.
  const spokenProgress = pending
    ? progress && progress.total > 0
      ? `Refreshing contacts, ${Math.floor(pct / 25) * 25}% done`
      : "Refreshing contacts"
    : "";

  const count = targets?.length ?? 0;

  return (
    <>
    <span role="status" className="sr-only">
      {spokenProgress}
    </span>
    {pending ? (
      // While it runs, the menu gives way to the progress the job reports.
      <Button
        type="button"
        variant="outline"
        disabled
        className="relative h-10 gap-1.5 overflow-hidden pl-3.5"
        aria-busy
      >
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-1 left-1 w-1 overflow-hidden rounded-full bg-border/80"
        >
          <span
            className={cn(
              "absolute inset-x-0 bottom-0 rounded-full bg-primary transition-[height] duration-slow ease-house",
              progress ? "" : "h-0"
            )}
            style={progress ? { height: `${pct}%` } : undefined}
          />
        </span>
        <RefreshCw className="h-4 w-4 animate-spin" aria-hidden />
        {progress && progress.total > 0 ? `${progress.done}/${progress.total}` : "Updating…"}
      </Button>
    ) : (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              aria-label="Import, export and more"
              title="Import, export and more"
              className="size-11 sm:size-10"
              disabled={counting}
            >
              <Ellipsis aria-hidden className="size-4.5" />
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="w-auto min-w-52 *:gap-2.5 *:px-2.5 *:py-1.5 pointer-coarse:*:py-3 pointer-coarse:*:text-base">
          {!hidden.has("page.imports") && (
            <DropdownMenuItem render={<Link href="/imports" />}>
              <Upload aria-hidden /> Import contacts
            </DropdownMenuItem>
          )}
          <DropdownMenuItem render={<Link href="/settings#settings-data" />}>
            <Download aria-hidden /> Export your data
          </DropdownMenuItem>
          {duplicates}
          <DropdownMenuItem onClick={() => void askToUpdate()}>
            <RefreshCw aria-hidden /> Update from LinkedIn…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    )}
    <ConfirmDialog
      open={targets !== null}
      onOpenChange={(open) => {
        if (!open) setTargets(null);
      }}
      title="Update from LinkedIn?"
      description={`Check ${count} LinkedIn profile${count === 1 ? "" : "s"} for new roles, names and photos. This runs in the background.`}
      confirmLabel="Update"
      onConfirm={() => {
        if (targets) void handleRefresh(targets);
      }}
    />
    </>
  );
}
