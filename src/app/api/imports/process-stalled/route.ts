import { isNotNull } from "drizzle-orm";
import { sweepExpiredHolds } from "@/lib/credits/ledger";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { contacts, errorEvents } from "@/db/schema";
import { pruneAiResultCache } from "@/lib/ai-result-cache";
import { pruneRateLimitBuckets } from "@/lib/rate-limit";
import { pruneOlderThan, pruneUsageEvents } from "@/lib/event-prune";
import { runAiBatchSweep } from "@/lib/ai-batch-apply";
import { resumeStalledImports } from "@/lib/import-stall";
import { resumeStrandedPurges } from "@/lib/user-data";
import { sweepOrphanedAccounts } from "@/lib/clerk-orphan-sweep";
import { isClerkConfigured } from "@/lib/demo-account";
import { sweepAbandonedMeetingSessions } from "@/lib/meeting-sessions";
import { sweepAbandonedStaging } from "@/lib/chat-import-preview";
import { clearFinishedChatTranscripts } from "@/lib/conversations/clear-finished";
import { sweepExpiredHandoffs } from "@/lib/scan-handoff";
import { clerkClient } from "@clerk/nextjs/server";
import { kickCaptureJob, resumeStalledCaptureJobs } from "@/lib/capture-jobs";
import { pruneUnattachedCapturePhotos } from "@/lib/capture-photos";
import { hasBlobStorage } from "@/lib/contact-avatar";
import { fillSharedAvatars, sweepOrphanedSharedAvatars } from "@/lib/shared-avatar-upkeep";
import { isLinkedInPhotoQueueRunning, resumeLinkedInPhotoQueueIfDue } from "@/lib/linkedin-photo-queue";
import { kickFreeAvatarSweep, usersWithFreeAvatarCandidates } from "@/lib/avatar-free-sweep";
import { sweepPublicWorkHistory } from "@/lib/public-work-history";
import { sweepEmailAttachments } from "@/lib/email/attachments";
import { runRetentionSweeps } from "@/lib/retention";
import { closePassedOffers } from "@/lib/stale-offers";
import { backfillInterestListTokens } from "@/lib/interest-list-tokens";
import {
  cronTrigger,
  finishCronRun,
  startCronRun,
  type CronRunStatus,
} from "@/lib/cron-runs";
import { runLeasedRecalibration } from "@/lib/closeness-cohort";
import { findStaleCohorts } from "@/lib/closeness-materialize";
import { accountCanEmbed, kickEmbeddingBackfill, runEmbeddingBackfill } from "@/lib/embedding-backfill";
import { usersWithPendingMemoryWork } from "@/lib/memory-backfill";
import {
  kickLinkedInTimelineBackfill,
  usersWithPendingTimelineEvents,
} from "@/lib/linkedin-timeline-backfill";
import { backfillEmbeddingVectors, neonClient } from "@/db";
import { runAnalyticsRetention } from "@/lib/analytics-retention";
import { isInternalRequest } from "@/lib/internal-auth";
import { reportAndContinue, reportError } from "@/lib/report-error";
import { kickRelationshipRun } from "@/lib/relationship-engine/runner";
import { usersWithPendingRelationshipWork } from "@/lib/relationship-engine/pending";
import { deepReadLaunched } from "@/lib/deep-read";
import { runDeepReadCatchUp } from "@/lib/deep-read-catch-up";

export const maxDuration = 300;

// The stall threshold and the resume limit live in `src/lib/import-stall.ts`.

/**
 * `usage_events` is write-only and nothing user-facing reads it, so without a sweep it
 * quietly becomes the largest table in the database. Six months is well past the window
 * any admin view looks at. The one exception is Orbit-paid rows inside a managed AI pool's
 * open window, which the pool's budget still counts (`pruneUsageEvents`).
 */
const USAGE_EVENT_RETENTION_DAYS = 180;

/** Networks recalibrated per run. Bounded so one huge orbit cannot eat the invocation. */
const RECALIBRATE_BATCH = 25;

/**
 * Wall-clock ceiling on the recalibration loop. A count alone cannot bound it: one
 * recalibration rewrites every contact of that user, so 25 users at 50k contacts each can
 * outlast the route on their own. Users past the budget are still stale and come back
 * next run.
 */
const RECALIBRATE_BUDGET_MS = 60 * 1000;

/** Users listed per run for the embedding backstop — see the try block below. */
const EMBED_BACKFILL_USERS = 25;

/**
 * Users handed to the LinkedIn timeline backfill per run.
 *
 * Kicked, never run inline — unlike the embedding sweep below, which does drain work here
 * under a wall-clock budget. Timeline derivation costs one AI completion per contact, so
 * even a single user's backlog can exceed this route's whole 300s, and this route has a
 * job-resumption backstop to get to. The route it kicks is self-continuing and has its own
 * 300s per invocation, which is where that work belongs.
 */
const TIMELINE_BACKFILL_USERS = 25;

/**
 * Wall-clock ceiling on the whole embedding sweep, and on any single user inside it.
 *
 * This used to be bounded by *user count* alone (10 users, each free to take
 * `runEmbeddingBackfill`'s own 4.5-minute internal budget) inside a route whose
 * `maxDuration` is 300s. One user with a large backlog therefore consumed the entire
 * invocation and two exceeded the ceiling outright — at which point the function is killed,
 * the `finally` never runs, `finishCronRun` never records anything, and the `cron_run` row
 * is stuck `running` forever while the other users are never reached at all. A 5,000-contact
 * import, the stated target scale, is exactly that case.
 *
 * A count cannot bound unbounded per-item work, so the budget is time. Users still pending
 * when it runs out are not dropped: they get a kick to the backfill route, which is
 * self-continuing and has its own 300s to work in (see `kickEmbeddingBackfill`).
 */
const EMBED_SWEEP_BUDGET_MS = 90 * 1000;

/**
 * Shorter than usage events, because the two answer different questions: usage feeds cost
 * and adoption rollups that look backwards, while this one answers "what is broken now".
 */
const ERROR_EVENT_RETENTION_DAYS = 30;

/** Stages start only inside this much of `maxDuration`, leaving the rest for the one running. */
const ROUTE_BUDGET_MS = 180_000;

/**
 * The hourly backstop, scheduled by `scripts/qstash-schedules.ts` (the only scheduler):
 * resumes server-owned import and capture jobs whose invocation died mid-run. The primary
 * resumption path is still each job's own self-continuation; this is the last resort.
 *
 * Resuming means KICKING each job's own internal route, never running it here. A job
 * can take minutes, and running them inline let two stalled imports kill this 300s route
 * before any of the housekeeping below it ran.
 *
 * Housekeeping rides along and every run is recorded in `cron_runs`. A job that loses
 * self-continuation can sit stalled for up to an hour.
 */
export async function GET(request: Request) {
  // Auth first, before any write: an unauthenticated probe must not be able to
  // insert ledger rows. Fail-closed shared secret — see internal-auth.ts.
  if (!isInternalRequest(request)) {
    return new NextResponse(null, { status: 401 });
  }

  const run = await startCronRun("imports.process-stalled", cronTrigger(request));

  let status: CronRunStatus = "ok";
  let error: unknown = null;
  const stats = {
    stalledFound: 0,
    resumed: 0,
    resumeFailed: 0,
    /** Marked failed after MAX_STALL_RESUMES; the user has to re-upload. */
    resumeGaveUp: 0,
    /** The capture-job backstop: extractions and saves that went quiet. */
    captureStalledFound: 0,
    captureResumed: 0,
    captureGaveUp: 0,
    captureSwept: 0,
    /** Uploads sent in parts whose last part never arrived, closed as failed. */
    captureAbandoned: 0,
    usageEventsPruned: 0,
    errorEventsPruned: 0,
    /** Unsaved captures' photos past `UNATTACHED_PHOTO_TTL_MS`. */
    capturePhotosPruned: 0,
    /** Email attachment blobs deleted: settled sends past ATTACHMENT_RETENTION_MS, and uploads never sent. */
    emailAttachmentsSwept: 0,
    /** Meetings nobody finished, past `ABANDONED_SESSION_TTL_DAYS`. */
    meetingSessionsSwept: 0,
    /** Phone-scan grants past their expiry. */
    handoffsSwept: 0,
    /** Chat uploads whose last chunk never arrived, deleted after 24 h in `staging`. */
    chatStagingSwept: 0,
    /** Rows of finished chat imports whose transcripts were cleared (the import's own finish clears most). */
    chatTranscriptsCleared: 0,
    creditHoldsSwept: 0,
    /** Background AI sent to a provider's Batch API: what came back this sweep. */
    aiBatchesApplied: 0,
    aiBatchesPending: 0,
    /** Shared LinkedIn photo pool: slugs filled / found nothing this run, whether the source
     *  quota stopped the fill, and rows removed because no contact has the slug any more. */
    sharedAvatarsFilled: 0,
    sharedAvatarsMissed: 0,
    sharedAvatarFillDeferred: false,
    sharedAvatarsSwept: 0,
    /** The admin LinkedIn photo queue was kicked: its pause ended or its chain was lost. */
    linkedinPhotoQueueResumed: false,
    /** Users handed to the free Tier 0–2 avatar sweep backstop. */
    freeAvatarSweepsKicked: 0,
    publicWorkHistorySwept: 0,
    cohortsRecalibrated: 0,
    embeddingsBackfilled: 0,
    embeddingsGenerated: 0,
    /** Users handed to the self-continuing backfill route because this run could not
     *  finish them inside `EMBED_SWEEP_BUDGET_MS`. */
    embeddingBackfillsKicked: 0,
    /** Users handed to the self-continuing LinkedIn timeline-event backfill route. */
    timelineBackfillsKicked: 0,
    /** Users handed to the relationship engine runner (the cron backstop). */
    relationshipKicks: 0,
    /** LinkedIn deep read catch-up (`runDeepReadCatchUp`): users whose kept export was checked
     *  for their history, export notes staged, cohorts marked for a redraw, origin-pass kicks. */
    deepHistoryCaughtUp: 0,
    deepSignalsRestaged: 0,
    deepCohortsMarked: 0,
    deepOriginKicks: 0,
    /** Deletion runs picked up, finished, still failing, and given up after 5 attempts. */
    purgesFound: 0,
    purgesFinished: 0,
    purgesStillFailing: 0,
    purgesGaveUp: 0,
    purgeRunsPruned: 0,
    /** Missed user.deleted webhooks: accounts checked against Clerk, and purged. */
    orphansExamined: 0,
    orphansPurged: 0,
    orphanPurgeErrors: 0,
    orphanSweepAborted: false,
    /** Stages left for the next run because the route reached `ROUTE_BUDGET_MS`. */
    stagesSkipped: 0,
    /** Retention windows from `src/lib/retention.ts` (audit M-08): rows deleted or fields emptied. */
    cronRunsPruned: 0,
    webhookDeliveriesPruned: 0,
    webhookRecipientsStripped: 0,
    outboundPayloadsCleared: 0,
    feedbackScreenshotsPruned: 0,
    transcriptSegmentsPruned: 0,
    emailBodiesCleared: 0,
    gateEventsPruned: 0,
    extensionUsagePruned: 0,
    speechUsagePruned: 0,
    /** Pre-v206 interest-list rows moved to hashed + encrypted tokens (audit L-05). */
    interestTokensBackfilled: 0,
    offersExpired: 0,
  };
  /** Wall-clock ms per stage (`ms.<stage>`) and the skipped ones (`skipped.<stage>`), for `cron_runs.stats`. */
  const stageStats: Record<string, number | boolean> = {};

  // Every stage below is bounded on its own, but not their sum: past this, the rest wait
  // for the next hourly run instead of the platform killing the route mid-stage, with the
  // `cron_runs` row left "running".
  const routeDeadline = Date.now() + ROUTE_BUDGET_MS;
  let current: { name: string; at: number } | null = null;
  /** Close the running stage's timing; open `name` unless the route is out of time. */
  function stage(name: string | null): boolean {
    if (current) stageStats[`ms.${current.name}`] = Date.now() - current.at;
    current = null;
    if (name === null) return false;
    if (Date.now() > routeDeadline) {
      stats.stagesSkipped += 1;
      stageStats[`skipped.${name}`] = true;
      return false;
    }
    current = { name, at: Date.now() };
    return true;
  }

  try {
    const db = await getDb();
    const sweep = await resumeStalledImports({ now: new Date() });
    stats.stalledFound = sweep.found;
    stats.resumed = sweep.resumed;
    stats.resumeFailed = sweep.resumeFailed;
    stats.resumeGaveUp = sweep.gaveUp;

    if (stage("captures")) try {
      const captures = await resumeStalledCaptureJobs({ now: new Date(), runner: kickCaptureJob });
      stats.captureStalledFound = captures.found;
      stats.captureResumed = captures.resumed;
      stats.captureGaveUp = captures.gaveUp;
      stats.captureSwept = captures.swept;
      stats.captureAbandoned = captures.abandoned;
    } catch (err) {
      status = "partial";
      reportError(err, { where: "job.process-stalled.captures" });
    }

    if (stage("housekeeping")) try {
      stats.usageEventsPruned = await pruneUsageEvents(USAGE_EVENT_RETENTION_DAYS);
      stats.errorEventsPruned = await pruneOlderThan(
        errorEvents,
        ERROR_EVENT_RETENTION_DAYS
      );
      // The tables that used to grow without a limit: cron_runs, webhook_deliveries (and the
      // recipient addresses in them sooner), gate_events, product_events, and converted
      // waitlist rows. See src/lib/analytics-retention.ts for what is deliberately kept.
      Object.assign(stats, await runAnalyticsRetention());
      // Remembered AI answers past the longest TTL any caller reads them with.
      await pruneAiResultCache();
      // Rate-limit buckets whose window ended long ago; only the next hit ever reset one.
      await pruneRateLimitBuckets();
      // Batched background AI: whatever the providers have finished since the last sweep.
      const batches = await runAiBatchSweep();
      stats.aiBatchesApplied = batches.applied;
      stats.aiBatchesPending = batches.pending;
      // Photos uploaded to a capture that was never saved. Nobody can see these — the
      // history only lists saved captures — so keeping them would be holding pictures of
      // someone's notes for no one.
      stats.capturePhotosPruned = await pruneUnattachedCapturePhotos();
      // Email attachments: kept a week after the send settles (for a retry), and uploads the
      // composer never sent.
      if (hasBlobStorage()) {
        // The Blob listing for never-sent uploads is daily (the 03:30 UTC run); the DB half is hourly.
        const swept = await sweepEmailAttachments(new Date(), 200, { listOrphans: new Date().getUTCHours() === 3 });
        stats.emailAttachmentsSwept = swept.settled + swept.orphans;
      }
      // Abandoned meeting transcripts. The per-user sweep only runs when that user records
      // again; without this, one recording never finished is kept forever.
      stats.meetingSessionsSwept = await sweepAbandonedMeetingSessions();
      // Expired scan grants. Minting sweeps too, but only when someone mints.
      stats.handoffsSwept = await sweepExpiredHandoffs();
      // Credit holds whose call died without settling. They stopped counting when they
      // expired; this only keeps the table small.
      stats.creditHoldsSwept = await sweepExpiredHolds();
    } catch (err) {
      // Housekeeping must never fail the job-resumption backstop this route exists for,
      // but a silent failure here is how a table grows unbounded — so it downgrades the
      // run instead of vanishing, and says why.
      status = "partial";
      reportError(err, { where: "job.process-stalled.housekeeping" });
    }

    if (stage("retention")) try {
      // Retention for the tables nothing else prunes (audit M-08). Its own try block, so a
      // failure here never costs the job-resumption work this route exists for.
      Object.assign(stats, await runRetentionSweeps());
    } catch (err) {
      status = "partial";
      reportError(err, { where: "job.process-stalled.retention" });
    }

    if (stage("passed-offers")) try {
      // Offers whose date has gone, so nothing goes on suggesting them (`@/lib/stale-offers`).
      stats.offersExpired = await closePassedOffers(new Date());
    } catch (err) {
      status = "partial";
      reportError(err, { where: "job.process-stalled.passed-offers" });
    }

    if (stage("interest-tokens")) try {
      // Waitlist tokens still in plaintext from before v206; bounded, a batch an hour.
      stats.interestTokensBackfilled = await backfillInterestListTokens();
    } catch (err) {
      status = "partial";
      reportError(err, { where: "job.process-stalled.interest-tokens" });
    }

    if (stage("chat-staging")) try {
      // A chat import is uploaded in chunks and sits in `staging` until the last one lands.
      // One whose tab closed mid-upload is invisible everywhere (history, engine, this
      // route's own resume sweep), so without this its rows would be kept forever.
      stats.chatStagingSwept = await sweepAbandonedStaging();
    } catch (err) {
      status = "partial";
      reportError(err, { where: "job.process-stalled.chat-staging" });
    }

    if (stage("chat-transcripts")) try {
      // A finished chat import's rows stop holding the messages (they are on the contacts'
      // timelines). The import's own finish does this; here catches one whose finish step
      // failed, and every import that finished before the rule existed.
      stats.chatTranscriptsCleared = await clearFinishedChatTranscripts();
    } catch (err) {
      status = "partial";
      reportError(err, { where: "job.process-stalled.chat-transcripts" });
    }

    if (stage("purges")) try {
      // Deletion requests that stopped part-way: the user was told it is happening, so a
      // stranded run is finished here, and one that keeps failing surfaces as purge.stuck.
      const purges = await resumeStrandedPurges({ now: new Date() });
      stats.purgesFound = purges.found;
      stats.purgesFinished = purges.finished;
      stats.purgesStillFailing = purges.stillFailing;
      stats.purgesGaveUp = purges.gaveUp;
      stats.purgeRunsPruned = purges.pruned;
      if (purges.stillFailing > 0 || purges.gaveUp > 0) status = "partial";
    } catch {
      status = "partial";
    }

    if (stage("orphans")) try {
      if (isClerkConfigured() && process.env.CLERK_SECRET_KEY) {
        const clerk = await clerkClient();
        const sweep = await sweepOrphanedAccounts({
          now: new Date(),
          lookup: async (ids) => {
            const res = await clerk.users.getUserList({ userId: ids, limit: ids.length });
            return new Set(res.data.map((u) => u.id));
          },
        });
        stats.orphansExamined = sweep.examined;
        stats.orphansPurged = sweep.purged;
        stats.orphanPurgeErrors = sweep.purgeErrors;
        stats.orphanSweepAborted = sweep.aborted;
        if (sweep.aborted || sweep.purgeErrors > 0) status = "partial";
      }
    } catch {
      status = "partial";
    }

    if (stage("deep-read-catch-up")) try {
      // LinkedIn deep read: what people who imported before it are owed (their history, the
      // export's notes, closeness marked for the redraw just below, origin-pass kicks).
      // Admins only until the surface is released.
      Object.assign(stats, await runDeepReadCatchUp());
    } catch (err) {
      status = "partial";
      reportError(err, { where: "job.process-stalled.deep-read-catch-up" });
    }

    if (stage("recalibrate")) try {
      // Redraw closeness for users whose ranking has been drifting.
      //
      // Ordinary edits score their own contact immediately and flag the distribution
      // dirty; nothing else redraws it, because doing that on read would hand back the
      // full-network scan that materializing closeness exists to remove. This is what
      // eventually settles it. Bounded per run so one enormous orbit cannot use up the
      // whole invocation.
      const recalibrateDeadline = Date.now() + RECALIBRATE_BUDGET_MS;
      for (const staleUserId of await findStaleCohorts(RECALIBRATE_BATCH)) {
        if (Date.now() > recalibrateDeadline) break;
        // Leased: a user an import finalize or a deferred kick is already redrawing is skipped
        // here rather than rebuilt twice at once.
        const outcome = await runLeasedRecalibration(staleUserId).catch(
          reportAndContinue({ where: "job.process-stalled.recalibrate-user", userId: staleUserId }, null)
        );
        if (outcome?.status === "ran") stats.cohortsRecalibrated += 1;
      }
    } catch (err) {
      status = "partial";
      reportError(err, { where: "job.process-stalled.recalibrate" });
    }

    if (stage("pgvector-copy")) try {
      // Copy JSONB embeddings into the pgvector column. This used to run on every cold
      // start, where it could spend up to 500 sequential round trips before the first
      // request was served. Nothing needs it to be immediate — an uncopied row just misses
      // vector search until it is picked up here.
      const neonSql = neonClient();
      if (neonSql) {
        stats.embeddingsBackfilled =
          (await backfillEmbeddingVectors(neonSql)) +
          // Note passages too: a re-chunk keeps the embedding but has to refill this column.
          (await backfillEmbeddingVectors(neonSql, 200, "memory_chunks"));
      }
    } catch (err) {
      status = "partial";
      reportError(err, { where: "job.process-stalled.pgvector-copy" });
    }

    if (stage("strategy-history")) try {
      const { sweepStrategy } = await import("@/lib/strategy-store");
      stageStats.strategyAccounts = await sweepStrategy(Math.min(routeDeadline, Date.now() + 5000), true);
    } catch (err) {
      reportError(err, { where: "job.process-stalled.strategy", level: "warning" });
    }

    if (stage("embedding-sweep")) try {
      // Backstop only — imports kick the backfill directly on completion. This catches
      // users whose kick was lost along with the invocation that sent it.
      const [staleContactUsers, memoryUsers] = await Promise.all([
        db
          .selectDistinct({ userId: contacts.userId })
          .from(contacts)
          .where(isNotNull(contacts.embeddingStaleAt))
          .limit(EMBED_BACKFILL_USERS),
        // Stale contacts used to be the only way onto this list, so an account whose only
        // outstanding work was passages of its notes — every existing account, the day those
        // shipped — would never have been swept unless it happened to import something.
        usersWithPendingMemoryWork(EMBED_BACKFILL_USERS, accountCanEmbed).catch(
          reportAndContinue({ where: "job.process-stalled.memory-users" }, [] as string[])
        ),
      ]);
      const staleUsers = [
        ...new Set([...staleContactUsers.map((u) => u.userId), ...memoryUsers]),
      ]
        .slice(0, EMBED_BACKFILL_USERS)
        .map((userId) => ({ userId }));

      const sweepDeadline = Date.now() + EMBED_SWEEP_BUDGET_MS;
      for (const { userId: staleUser } of staleUsers) {
        const left = sweepDeadline - Date.now();
        if (left <= 0) {
          // Out of sweep budget. Hand this user to the self-continuing route rather than
          // dropping them until tomorrow's run — the point of the wall-clock bound is that
          // one backlog cannot starve the others, not that the others go unserved.
          stats.embeddingBackfillsKicked += 1;
          await kickEmbeddingBackfill(staleUser);
          continue;
        }
        // The per-user slice is whatever is left of the sweep, so the sum across users
        // cannot exceed the budget no matter how the backlog is distributed.
        const res = await runEmbeddingBackfill(staleUser, undefined, left).catch(
          reportAndContinue({ where: "job.process-stalled.embedding-user", userId: staleUser }, null)
        );
        stats.embeddingsGenerated += res?.embedded ?? 0;
        if ((res?.remaining ?? 0) > 0) {
          stats.embeddingBackfillsKicked += 1;
          await kickEmbeddingBackfill(staleUser);
        }
      }
    } catch (err) {
      status = "partial";
      reportError(err, { where: "job.process-stalled.embedding-sweep" });
    }

    if (stage("timeline-kicks")) try {
      // Backstop only — the LinkedIn messages adapter's `finalize` kicks this directly when
      // an import completes. This catches users whose kick was lost along with the
      // invocation that sent it, and users whose backlog outlived the kick chain.
      for (const pendingUser of await usersWithPendingTimelineEvents(
        TIMELINE_BACKFILL_USERS
      )) {
        await kickLinkedInTimelineBackfill(pendingUser);
        stats.timelineBackfillsKicked += 1;
      }
    } catch (err) {
      status = "partial";
      reportError(err, { where: "job.process-stalled.timeline-kicks" });
    }

    if (stage("relationship-kicks")) try {
      // Backstop only — import finalize and the batch applier kick the runner directly. This
      // catches lost kicks, expired leases, and runs parked in waiting_key whose key came back.
      const pendingUsers = await usersWithPendingRelationshipWork(TIMELINE_BACKFILL_USERS, new Date(), { deepRead: await deepReadLaunched() });
      for (const pendingUser of pendingUsers) {
        await kickRelationshipRun(pendingUser);
        stats.relationshipKicks += 1;
      }
    } catch (err) {
      status = "partial";
      reportError(err, { where: "job.process-stalled.relationship-kicks" });
    }

    if (stage("linkedin-photo-queue")) try {
      stats.linkedinPhotoQueueResumed = await resumeLinkedInPhotoQueueIfDue();
    } catch (err) {
      status = "partial";
      reportError(err, { where: "job.process-stalled.linkedin-photo-queue" });
    }

    if (stage("free-avatar-sweep-kicks")) try {
      // Backstop for dropped post-import kicks (runs free Tier 0–2 sources only, zero quota).
      for (const pendingUser of await usersWithFreeAvatarCandidates(10)) {
        await kickFreeAvatarSweep(pendingUser);
        stats.freeAvatarSweepsKicked += 1;
      }
    } catch (err) {
      status = "partial";
      reportError(err, { where: "job.process-stalled.free-avatar-sweep-kicks" });
    }

    if (stage("shared-avatar-fill")) try {
      // A little of the shared photo pool each hour, multi-account & round-robin first.
      // Skipped while the admin photo queue runs: it covers the same slugs and allowances.
      const fill = (await isLinkedInPhotoQueueRunning())
        ? { found: 0, missed: 0, deferred: false }
        : await fillSharedAvatars();
      stats.sharedAvatarsFilled = fill.found;
      stats.sharedAvatarsMissed = fill.missed;
      stats.sharedAvatarFillDeferred = fill.deferred;
    } catch (err) {
      status = "partial";
      reportError(err, { where: "job.process-stalled.shared-avatar-fill" });
    }

    if (stage("shared-avatar-sweep")) try {
      // Once daily (UTC hour 4) still meets the privacy policy's "within a day" guarantee
      // while eliminating 23 of 24 full-table SHA-256 anti-join scans per day.
      if (new Date().getUTCHours() === 4) {
        stats.sharedAvatarsSwept = await sweepOrphanedSharedAvatars();
      }
    } catch (err) {
      status = "partial";
      reportError(err, { where: "job.process-stalled.shared-avatar-sweep" });
    }

    if (stage("public-work-history-sweep")) try {
      stats.publicWorkHistorySwept = await sweepPublicWorkHistory();
    } catch (err) {
      status = "partial";
      reportError(err, { where: "job.process-stalled.public-work-history-sweep" });
    }

    stage(null);

    if (stats.resumeFailed > 0 || stats.stagesSkipped > 0) status = "partial";
  } catch (err) {
    status = "failed";
    error = err;
    reportError(err, { where: "job.process-stalled" });
  } finally {
    // In `finally` so it survives an early return and cannot be forgotten in a new branch.
    await finishCronRun(run, { status, stats: { ...stats, ...stageStats }, error });
  }

  // A 500 turns the failure red in Vercel's own cron log for free. Vercel does not retry
  // failed crons, so there is no retry-storm risk in reporting honestly.
  return NextResponse.json(
    { runId: run.id, status, ...stats, ...stageStats },
    { status: status === "failed" ? 500 : 200 }
  );
}
