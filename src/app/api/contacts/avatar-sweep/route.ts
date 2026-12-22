/**
 * Free, unmetered Tier 0–2 avatar sweep (`@/lib/avatar-free-sweep`).
 *
 * Kicked right after an import finishes or an address-book OAuth scope is granted.
 * Answers immediately and runs inside `after()`, self-continuing by `afterId` cursor
 * until every eligible contact in the user's network has been checked.
 */
import { NextResponse, after } from "next/server";
import { kickFreeAvatarSweep, runFreeAvatarSweep } from "@/lib/avatar-free-sweep";
import { isInternalRequest } from "@/lib/internal-auth";
import { reportError } from "@/lib/report-error";

export const maxDuration = 300;

export async function POST(request: Request) {
  if (!isInternalRequest(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const body = (await request.json().catch(() => null)) as {
    userId?: unknown;
    afterId?: unknown;
  } | null;

  const userId = typeof body?.userId === "string" ? body.userId.trim() : "";
  const afterId = typeof body?.afterId === "string" ? body.afterId.trim() : undefined;
  if (!userId) {
    return NextResponse.json({ error: "userId required" }, { status: 400 });
  }

  after(async () => {
    try {
      const stats = await runFreeAvatarSweep(userId, { afterId });
      if (stats.more && stats.checked > 0 && stats.lastId) {
        await kickFreeAvatarSweep(userId, stats.lastId);
      }
    } catch (err) {
      reportError(err, { where: "job.avatar-sweep", userId, level: "warning" });
    }
  });

  return NextResponse.json({ ok: true });
}
