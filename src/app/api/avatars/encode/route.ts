import { isInternalRequest } from "@/lib/internal-auth";
import {
  AVATAR_ENCODE_MAX_INPUT_BYTES,
  encodedContentType,
  encodeWithSharp,
  isImageEncoding,
  UndecodableImageError,
} from "@/lib/avatar-encode";
import { reportError } from "@/lib/report-error";

/**
 * Internal photo encoder: raw image bytes in, `?as=` out. `avatar` (the default) is a contact's
 * small square JPEG, `capture` a JPEG of the whole picture, `icon` the raw pixels of a logo.
 *
 * This is the only function that carries `sharp` (see `next.config.ts`), so every other
 * route that handles a picture calls it over HTTP (`encodeImage` in `src/lib/image-encoder.ts`)
 * instead of bundling libvips. One route for all of them, because a second would ship libvips
 * twice. Not user-facing: fail-closed shared secret, same gate as the other internal routes.
 *
 * 422 means "these bytes are not a decodable image", which is the picture's fault and no
 * one else's. Anything else non-2xx is a fault in the encoder itself: 503 when
 * `sharp` cannot load or run. Reported here because only this function knows the reason; the
 * caller reports that the encoder was unavailable.
 */
export async function POST(request: Request) {
  if (!isInternalRequest(request)) return new Response(null, { status: 401 });

  const as = new URL(request.url).searchParams.get("as") ?? "avatar";
  if (!isImageEncoding(as)) return new Response(null, { status: 400 });

  const declared = Number(request.headers.get("content-length"));
  if (declared > AVATAR_ENCODE_MAX_INPUT_BYTES) return new Response(null, { status: 413 });

  const input = Buffer.from(await request.arrayBuffer());
  if (input.byteLength === 0) return new Response(null, { status: 422 });
  if (input.byteLength > AVATAR_ENCODE_MAX_INPUT_BYTES) return new Response(null, { status: 413 });

  try {
    const out = await encodeWithSharp(input, as);
    return new Response(new Uint8Array(out), {
      headers: { "Content-Type": encodedContentType(as), "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (err instanceof UndecodableImageError) return new Response(null, { status: 422 });
    reportError(err, { where: "avatar.encode.route", level: "warning" });
    return new Response(null, { status: 503 });
  }
}
