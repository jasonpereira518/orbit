/**
 * The morning message: one push a day about what is due (`src/lib/morning-message/send.ts`).
 *
 * Started every hour by the tick (src/lib/schedules.ts); it sends only to people whose own morning
 * it is. Each person's day is claimed first, so a run that overlaps the last one sends nothing twice.
 *
 * Stands down while an operator has the Reminders page hidden.
 *
 * `POST` because it mutates. Route Handlers are uncached by default and `POST` can never be
 * cached, so no cache configuration is needed here.
 */
import { NextResponse } from "next/server";
import { finishCronRun, startCronRun } from "@/lib/cron-runs";
import { isInternalRequest } from "@/lib/internal-auth";
import { hasMorningWork, sendMorningMessages } from "@/lib/morning-message/send";
import { reportError } from "@/lib/report-error";
import { getHiddenSurfaceKeys } from "@/lib/surface-visibility";

export const maxDuration = 300;

export async function POST(request: Request) {
  // Before any write: an unauthenticated probe must not insert ledger rows or send a push.
  if (!isInternalRequest(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  if ((await getHiddenSurfaceKeys()).has("page.reminders")) return NextResponse.json({ ok: true, standDown: true });
  // Idle runs (push not set up, or nobody's morning) write no ledger rows. A failed read falls
  // through: the run below reads again, and records the failure in the ledger.
  const now = new Date();
  if (!(await hasMorningWork(now).catch(() => true))) return NextResponse.json({ ok: true, idle: true });
  const handle = await startCronRun("reminders.morning");
  try {
    const stats = await sendMorningMessages(now);
    await finishCronRun(handle, { status: stats.failed > 0 ? "partial" : "ok", stats: { ...stats } });
    return NextResponse.json({ ok: true, ...stats });
  } catch (err) {
    const ref = reportError(err, { where: "job.reminders.morning" });
    await finishCronRun(handle, { status: "failed", error: err });
    return NextResponse.json({ error: "morning messages failed", ref }, { status: 500 });
  }
}
