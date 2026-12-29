/**
 * Tell Jason: files the error someone just read as ordinary feedback, so the inbox, the
 * message to Jason, replies and limits all work as they do for the panel. See
 * `src/lib/tell-jason.ts` for why this is a route.
 */
import { authErrorResponse, routeError } from "@/lib/api/route-error";
import { sameOriginGuard } from "@/lib/api/same-origin";
import { requireUserId } from "@/lib/auth";
import { submitFeedbackFor } from "@/lib/feedback-submit";
import { problemReportSchema, problemSubmission } from "@/lib/problem-report";

export async function POST(request: Request) {
  const refused = sameOriginGuard(request, { json: true });
  if (refused) return refused;

  let userId: string;
  try {
    userId = await requireUserId();
  } catch (err) {
    return authErrorResponse(err, "Sign in to tell Jason");
  }

  const report = problemReportSchema.safeParse(await request.json().catch(() => null));
  if (!report.success) return Response.json({ error: "Couldn’t read that report" }, { status: 400 });

  try {
    const result = await submitFeedbackFor(userId, problemSubmission(report.data), {
      errorRef: report.data.ref ?? null,
    });
    if (result.ok) return Response.json({ ok: true });
    return Response.json({ message: result.message }, { status: result.limited ? 429 : 422 });
  } catch (err) {
    return routeError(err, { fallback: "Couldn’t send that to Jason", where: "route.feedback.problem", userId });
  }
}
