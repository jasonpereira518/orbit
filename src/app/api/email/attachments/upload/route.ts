import { rateLimitGuard } from "@/lib/api/route-error";
import { sameOriginGuard } from "@/lib/api/same-origin";
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { NextResponse } from "next/server";
import { hasBlobTokenInEnv } from "@/lib/contact-avatar";
import { attachmentPrefixFor, isBlockedFilename } from "@/lib/email/attachment-paths";
import { MAX_ATTACHMENT_BYTES_GMAIL } from "@/lib/email/config";
import { requireUserForSurface } from "@/lib/plan-guards";
import { RATE_LIMITS, consumeBucket } from "@/lib/rate-limit";
import { reportError, reportUnlessQuiet } from "@/lib/report-error";
import { COMPOSE_SURFACE_KEY } from "@/lib/surfaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Issues a one-file upload token for an email attachment (direct-email P4). The browser uploads
 * straight to Blob, so the 4.5 MB function body limit never applies. A token is only good for a
 * path under the caller's own prefix, and enqueue re-checks the prefix and reads the real size
 * from Blob before anything is sent. No completion callback: the send, not the upload, is what
 * records an attachment — and Blob's callback would arrive without a session.
 */
export async function POST(request: Request) {
  if (!hasBlobTokenInEnv()) {
    return NextResponse.json({ error: "Attachments aren’t available" }, { status: 503 });
  }
  let userId: string;
  try {
    userId = await requireUserForSurface(COMPOSE_SURFACE_KEY);
  } catch (err) {
    reportUnlessQuiet(err, { where: "route.email-attachment-upload.gate", words: "Didn’t upload", seen: true });
    return new NextResponse(null, { status: 401 });
  }
  // The browser's `upload()` posts JSON from the compose dialog. Vercel Blob's own
  // `blob.upload-completed` callback would come from Vercel's servers, but this route never
  // registers one (`onUploadCompleted` is unset) and refuses that type below anyway.
  const refused = sameOriginGuard(request, { json: true });
  if (refused) return refused;
  let body: HandleUploadBody;
  try {
    body = (await request.json()) as HandleUploadBody;
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }
  if (body.type !== "blob.generate-client-token") {
    return NextResponse.json({ error: "Unsupported" }, { status: 400 });
  }
  const limited = await rateLimitGuard(() => consumeBucket("emailAttachmentUpload", userId, RATE_LIMITS.emailAttachmentUpload));
  if (limited) return limited;
  try {
    const json = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        if (!pathname.startsWith(attachmentPrefixFor(userId)) || pathname.includes("..")) {
          throw new Error("Invalid upload path");
        }
        if (isBlockedFilename(pathname)) throw new Error("That file type can’t be sent by email");
        return {
          addRandomSuffix: true,
          maximumSizeInBytes: MAX_ATTACHMENT_BYTES_GMAIL,
          tokenPayload: JSON.stringify({ userId }),
        };
      },
    });
    return NextResponse.json(json);
  } catch (err) {
    // `onBeforeGenerateToken`'s refusals are Orbit's words; anything else from the SDK is not
    // repeated verbatim (FIX_PLAN 3.2).
    const message = err instanceof Error ? err.message : "";
    const ours = message === "Invalid upload path" || message === "That file type can’t be sent by email";
    if (!ours) reportError(err, { where: "route.email-attachment-upload", userId, words: "Didn’t upload", seen: true });
    return NextResponse.json({ error: ours ? message : "Upload refused" }, { status: 400 });
  }
}
