/**
 * One user's closeness recalibration, in its own invocation.
 *
 * Kicked by `scheduleRecalibration` (`@/lib/closeness-cohort`) after a request that found
 * many unscored contacts or a merge sweep. It answers at once and rebuilds in `after()`, so
 * the full-network rebuild has this route's time budget rather than whatever was left of
 * the page that asked for it. The lease inside `runLeasedRecalibration` makes duplicate
 * kicks harmless.
 */
import { NextResponse, after } from "next/server";
import { isInternalRequest, readInternalUserId } from "@/lib/internal-auth";
import { runLeasedRecalibration } from "@/lib/closeness-cohort";
import { reportError } from "@/lib/report-error";

export const maxDuration = 300;

export async function POST(request: Request) {
  if (!isInternalRequest(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const userId = await readInternalUserId(request);
  if (!userId) return NextResponse.json({ error: "userId required" }, { status: 400 });

  after(async () => {
    try {
      await runLeasedRecalibration(userId);
    } catch (err) {
      // The cohort stays dirty; the hourly sweep in /api/imports/process-stalled retries it.
      reportError(err, { where: "job.closeness-recalibrate", userId, level: "warning" });
    }
  });
  return NextResponse.json({ ok: true });
}
