import { after, NextResponse } from "next/server";
import { kickFreeAvatarSweep, usersWithFreeAvatarCandidates } from "@/lib/avatar-free-sweep";
import { isInternalRequest } from "@/lib/internal-auth";
import { resumeLinkedInPhotoQueueIfDue } from "@/lib/linkedin-photo-queue";
import { runOpsSweep } from "@/lib/ops-sweep";
import { reportError } from "@/lib/report-error";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Trigger for the known-condition sweep (`src/lib/ops-sweep.ts`). Started every thirty minutes
 * by the tick (`src/lib/schedules.ts`), and every three hours by the GitHub drift run, which also tells us where `main` is
 * so the sweep can notice production pinned to an old deploy. Shared-secret auth, fail-closed.
 */
export async function POST(request: Request) {
  if (!isInternalRequest(request)) {
    return new NextResponse(null, { status: 401 });
  }

  const started = Date.now();
  const body = (await request.json().catch(() => null)) as
    | { mainSha?: string; mainCommittedAt?: string }
    | null;
  const deploy =
    body?.mainSha && body?.mainCommittedAt && !Number.isNaN(Date.parse(body.mainCommittedAt))
      ? { mainSha: body.mainSha, mainCommittedAt: new Date(body.mainCommittedAt) }
      : null;

  // The LinkedIn photo queue's auto-start/resume rides this 30-minute schedule too: GitHub drops
  // scheduled runs, and this keeps avatars filling continuously in the background.
  try {
    await resumeLinkedInPhotoQueueIfDue();
    for (const pendingUser of await usersWithFreeAvatarCandidates(10)) {
      await kickFreeAvatarSweep(pendingUser);
    }
  } catch (err) {
    reportError(err, { where: "job.ops-sweep.linkedin-photo-queue", level: "warning" });
  }

  try {
    const result = await runOpsSweep({ trigger: "schedule", deploy });
    after(async () => {
      try {
        const { sweepStrategy } = await import("@/lib/strategy-store");
        await sweepStrategy(Math.min(started + 50_000, Date.now() + 5_000));
      } catch (err) {
        reportError(err, { where: "job.strategy.discovery", level: "warning" });
      }
    });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    // The database is unreachable or the sweep itself broke. The uptime monitor owns
    // "down", but a sweep that breaks while the site is up would otherwise be invisible:
    // it is the thing that sends every other alert.
    const ref = reportError(err, { where: "job.ops-sweep" });
    return NextResponse.json({ status: "failed", ref }, { status: 503 });
  }
}
