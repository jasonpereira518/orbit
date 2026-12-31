import { NextResponse, type NextRequest } from "next/server";
import { requireAdminUserId } from "@/lib/admin";
import { reportError } from "@/lib/report-error";
import { isViewingAsUser } from "@/lib/surface-visibility";
import { errorDetails } from "@/lib/user-errors/read";

// No maxDuration on purpose: each distinct value is another Vercel function, and Hobby is capped.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * What really happened behind an error, by the code that travels beside its words.
 *
 * IT GATES ITSELF, like every handler under `/api/admin`, and this is the only way a saved cause
 * leaves the server. Everyone but an admin gets the export's 404, always the same one and before
 * anything is looked up, so nobody can use it to find out which codes exist. An admin who views the
 * app as a user is everyone else.
 */

const PRIVATE = { "Cache-Control": "private, no-store" };
/** A code of Orbit's own, or a digest of Next's: the shape `/api/p/v` takes them in. */
const ERROR_CODE = /^[\w-]{1,64}$/;

async function adminAsThemselves(): Promise<string | null> {
  try {
    const userId = await requireAdminUserId();
    return (await isViewingAsUser(userId)) ? null : userId;
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest) {
  const viewer = await adminAsThemselves();
  if (!viewer) return new NextResponse("Not found", { status: 404, headers: PRIVATE });

  const code = request.nextUrl.searchParams.get("code") ?? "";
  try {
    const details = ERROR_CODE.test(code) ? await errorDetails(code, viewer) : null;
    return NextResponse.json(details ? { found: true, details } : { found: false }, { headers: PRIVATE });
  } catch (err) {
    // Without `words`, so it isn't saved: an admin looking at errors must not make one.
    reportError(err, { where: "route.admin.error-details", userId: viewer });
    return NextResponse.json({ error: "Couldn’t load the details" }, { status: 500, headers: PRIVATE });
  }
}
