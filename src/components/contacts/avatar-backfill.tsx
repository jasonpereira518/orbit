"use client";

import { useEffect, useRef } from "react";
import type { AvatarBackfillResult } from "@/actions/contacts";
import {
  dismissBackgroundJob,
  finishBackgroundJob,
  getBackgroundJob,
  startBackgroundJob,
  updateBackgroundJob,
} from "@/lib/background-jobs";
import { sleep } from "@/lib/async";

const BATCH_PAUSE_MS = 750;
const MAX_WAIT_MS = 15 * 60_000;
/** Passes with no progress at all before we stop for this page load. */
const MAX_IDLE_PASSES = 3;
const JOB_ID = "avatar-backfill";
const LABEL = "Fetching LinkedIn photos";
/** One probe per tab session — every AppShell mount used to POST the scan (SRV-16). */
const SESSION_KEY = "orbit:avatar-backfill-ran";

export const AVATARS_UPDATED_EVENT = "orbit:avatars-updated";
export const CONTACTS_IMPORTED_EVENT = "orbit:contacts-imported";

export type AvatarsUpdatedDetail = {
  contactIds: string[];
};

/**
 * One batch, through a route handler rather than the Server Action: actions run one at a time
 * per tab, and a batch's external lookups used to hold every other action on the page for
 * about a second. See `src/app/api/contacts/avatar-backfill/route.ts`.
 */
async function requestBackfillBatch(
  skipIds: string[],
  signal: AbortSignal
): Promise<AvatarBackfillResult> {
  const res = await fetch("/api/contacts/avatar-backfill", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ skipIds }),
    signal,
  });
  if (!res.ok) throw new Error(`Avatar backfill failed (${res.status})`);
  return (await res.json()) as AvatarBackfillResult;
}

function notifyAvatarsUpdated(contactIds: string[]) {
  if (typeof window === "undefined" || contactIds.length === 0) return;
  window.dispatchEvent(
    new CustomEvent<AvatarsUpdatedDetail>(AVATARS_UPDATED_EVENT, {
      detail: { contactIds },
    })
  );
}

function summarize(saved: number, unresolved: number) {
  const photos = `Fetched ${saved} LinkedIn photo${saved === 1 ? "" : "s"}`;
  if (unresolved === 0) return photos;
  return `${photos} · no public photo for ${unresolved}`;
}

/**
 * Quietly fills missing LinkedIn photos in the background.
 * Soft-updates the UI via `orbit:avatars-updated` instead of a full
 * `router.refresh()` so browsing stays smooth.
 */
export function AvatarBackfill() {
  const running = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    let idleId: number | undefined;
    let timeoutId: number | undefined;
    let inFlight = false;

    let alreadyRan = false;
    try {
      alreadyRan = Boolean(sessionStorage.getItem(SESSION_KEY));
    } catch {
      // private mode / blocked storage — still run once this mount
    }

    async function run() {
      if (inFlight || controller.signal.aborted) return;
      inFlight = true;
      running.current = true;
      try {
        sessionStorage.setItem(SESSION_KEY, "1");
      } catch {
        /* ignore */
      }
      let idlePasses = 0;
      let totalSaved = 0;
      let jobStarted = false;
      let total = 0;
      // Contacts we've already tried and couldn't resolve. Without this the
      // action keeps handing back the same unresolvable batch and the job
      // sits at 0% forever instead of working through the backlog.
      const unresolved = new Set<string>();
      const startedAt = Date.now();

      function progress() {
        if (!jobStarted) return;
        updateBackgroundJob(JOB_ID, {
          label: LABEL,
          done: totalSaved + unresolved.size,
          total,
        });
      }

      while (!controller.signal.aborted) {
        try {
          const result = await requestBackfillBatch(Array.from(unresolved), controller.signal);
          if (controller.signal.aborted) return;

          // Small photos swapped for bigger ones on an otherwise idle tick: refresh them in
          // place, but they are not "fetched photos", so no job card and no counters.
          notifyAvatarsUpdated(result.upgradedIds ?? []);

          if (!jobStarted) {
            // saved + failedIds + pending is exactly this pass's backlog, and
            // on the first pass nothing is skipped yet — so that's the total.
            const backlog =
              result.saved + result.failedIds.length + result.pending;
            if (backlog > 0) {
              jobStarted = true;
              total = backlog;
              startBackgroundJob({
                id: JOB_ID,
                kind: "avatar-backfill",
                label: LABEL,
                done: 0,
                total,
                startedAt,
                ephemeral: true,
              });
            } else if (getBackgroundJob(JOB_ID)) {
              // Nothing to do this run — clear a card left by an earlier pass.
              dismissBackgroundJob(JOB_ID);
            }
          }

          if (result.storageError) {
            // Photo storage is broken, so every remaining contact would fail
            // the same way. Say so instead of spinning at 0%.
            if (jobStarted) {
              finishBackgroundJob(JOB_ID, {
                status: "failed",
                resultMessage: "Couldn't save LinkedIn photos",
                error: result.storageError,
              });
            }
            console.error("[avatars] %s", result.storageError);
            return;
          }

          const madeProgress = result.saved > 0 || result.failedIds.length > 0;

          if (result.saved > 0) {
            totalSaved += result.saved;
            notifyAvatarsUpdated(result.savedIds ?? []);
          }
          for (const id of result.failedIds) unresolved.add(id);

          idlePasses = madeProgress ? 0 : idlePasses + 1;
          progress();

          if (result.pending <= 0) {
            // Nothing left — stop until the next page load.
            if (jobStarted) {
              finishBackgroundJob(JOB_ID, {
                status: "completed",
                resultMessage: summarize(totalSaved, unresolved.size),
              });
            }
            return;
          }

          if (result.rateLimitedUntil && result.rateLimitedUntil > Date.now()) {
            idlePasses = 0; // A rate limit pause is not an idle failure — keep working through the network
            const wait = Math.min(
              MAX_WAIT_MS,
              Math.max(5_000, result.rateLimitedUntil - Date.now() + 1_000)
            );
            if (jobStarted) {
              updateBackgroundJob(JOB_ID, {
                label: `${LABEL} (waiting on rate limit)`,
              });
            }
            await sleep(wait, controller.signal);
            continue;
          }

          if (idlePasses >= MAX_IDLE_PASSES) {
            // Nothing is moving and we aren't rate limited — retrying just
            // burns requests. Report what we got and pick this up next load.
            if (jobStarted) {
              finishBackgroundJob(JOB_ID, {
                status: "completed",
                resultMessage: summarize(totalSaved, unresolved.size),
              });
            }
            return;
          }

          await sleep(BATCH_PAUSE_MS, controller.signal);
        } catch (err) {
          // Unmounting aborts the in-flight fetch; that is not a failed batch.
          if (controller.signal.aborted) return;
          idlePasses += 1;
          if (idlePasses >= MAX_IDLE_PASSES) {
            if (jobStarted) {
              finishBackgroundJob(JOB_ID, {
                status: "failed",
                resultMessage: "Couldn't fetch LinkedIn photos",
                error: err instanceof Error ? err.message : String(err),
              });
            }
            return;
          }
          await sleep(30_000, controller.signal);
        }
      }
    }

    const runSafe = () => {
      void run().finally(() => {
        inFlight = false;
        running.current = false;
      });
    };

    const onImported = () => {
      try {
        sessionStorage.removeItem(SESSION_KEY);
      } catch {
        /* ignore */
      }
      runSafe();
    };
    window.addEventListener(CONTACTS_IMPORTED_EVENT, onImported);

    const start = () => {
      if (alreadyRan) return;
      if (typeof window.requestIdleCallback === "function") {
        idleId = window.requestIdleCallback(runSafe, { timeout: 5_000 });
      } else {
        timeoutId = window.setTimeout(runSafe, 2_000);
      }
    };
    if (!alreadyRan) {
      if (document.readyState === "complete") start();
      else window.addEventListener("load", start, { once: true });
    }

    return () => {
      controller.abort();
      running.current = false;
      if (idleId != null && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleId);
      }
      if (timeoutId != null) window.clearTimeout(timeoutId);
      window.removeEventListener("load", start);
      window.removeEventListener(CONTACTS_IMPORTED_EVENT, onImported);
      // Real work stops here — don't leave a "running" card behind.
      if (getBackgroundJob(JOB_ID)?.status === "running") {
        dismissBackgroundJob(JOB_ID);
      }
    };
  }, []);

  return null;
}
