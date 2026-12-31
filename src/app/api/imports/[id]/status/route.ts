import { NextResponse } from "next/server";
import { getImportJobStatus } from "@/actions/imports";
import { sameOriginGuard } from "@/lib/api/same-origin";
import { reportUnlessQuiet } from "@/lib/report-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

/**
 * The import progress poll (every 1.5 s for the whole import), over `fetch` instead of a
 * Server Action, for the reason `/api/capture/jobs/[id]/status` gives: as an action it held
 * the tab's one-at-a-time action queue, so every click during an import waited behind it
 * (LATENCY_PLAN SRV-5). Same function and auth. Where the action threw (a missing or foreign
 * import, no session) this answers 500, and the runner retries either one the same way.
 */
export async function POST(request: Request, { params }: Params) {
  const refused = sameOriginGuard(request, { message: "Cross-origin request refused" });
  if (refused) return refused;
  const { id } = await params;
  try {
    return NextResponse.json(await getImportJobStatus(id));
  } catch (err) {
    // The next poll asks again, so reported and not saved.
    reportUnlessQuiet(err, { where: "route.import-status", extra: { importId: id } });
    return NextResponse.json({ error: "Couldn't read that import's progress" }, { status: 500 });
  }
}
