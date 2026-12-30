import { NextResponse } from "next/server";
import { finishCronRun, startCronRun } from "@/lib/cron-runs";
import "@/lib/email/origin-registrations";
import { drainEmailSends, hasDueEmailSends } from "@/lib/email/outbox";
import { isInternalRequest } from "@/lib/internal-auth";
import { reportError } from "@/lib/report-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: Request) {
  if (!isInternalRequest(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  // Every tick, so a scheduled or stranded send waits at most one tick; idle ticks write no ledger rows.
  if (!(await hasDueEmailSends())) return NextResponse.json({ ok: true, idle: true });
  const handle = await startCronRun("email.drain");
  try {
    // The drain starts nothing in its last 30s, so this is 210s of sending; the minute after it
    // is for the last send (60s with files) and the ledger write.
    const stats = await drainEmailSends({ budgetMs: 240_000, max: 200 });
    await finishCronRun(handle, { status: stats.failed > 0 ? "partial" : "ok", stats });
    return NextResponse.json({ ok: true, ...stats });
  } catch (err) {
    const ref = reportError(err, { where: "job.email-drain" });
    await finishCronRun(handle, { status: "failed", error: err });
    return NextResponse.json({ error: "drain failed", ref }, { status: 500 });
  }
}
