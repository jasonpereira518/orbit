/**
 * Encoding an image from any function: contact photos, capture photos, logos.
 *
 * On Vercel only `/api/avatars/encode` carries `sharp` (see `avatar-encode.ts`), so this is
 * the way to reach it from everywhere else. `VERCEL` is exactly what gates the trace exclusion
 * in `next.config.ts`: where `sharp` is missing we go over HTTP, elsewhere it is called directly.
 */
import {
  encodedContentType,
  encodeWithSharp,
  UndecodableImageError,
  type ImageEncoding,
} from "@/lib/avatar-encode";
import { internalFetch } from "@/lib/internal-auth";

export { UndecodableImageError };

/** The encoder route itself failed — not the same thing as an image it cannot decode. */
export class ImageEncoderUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ImageEncoderUnavailableError";
  }
}

/**
 * `buf` as one of the encoder's outputs.
 *
 * Throws `UndecodableImageError` when the bytes are not an image it can decode: that image is
 * no good, and there is nothing to report. ANY other error is a broken encoder. The caller must
 * report it (`reportError`), or every image is dropped and nothing says so.
 *
 * Targets `getAppBaseUrl()` via `internalFetch`, like every other internal kick — which means
 * a preview deployment asks production, and is refused without its `CRON_SECRET`.
 *
 * One image per call: Vercel refuses a request body over 4.5MB. An image that reached a
 * function in an upload has already passed that limit, so it fits here too.
 */
export async function encodeImage(buf: Buffer, as: ImageEncoding, signal: AbortSignal): Promise<Buffer> {
  if (!process.env.VERCEL) return encodeWithSharp(buf, as);

  let res: Response;
  let out: Buffer;
  try {
    res = await internalFetch(`/api/avatars/encode?as=${as}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: new Uint8Array(buf),
      signal,
    });
    out = Buffer.from(await res.arrayBuffer());
  } catch (err) {
    throw new ImageEncoderUnavailableError("The photo encoder could not be reached", { cause: err });
  }
  if (res.status === 422) throw new UndecodableImageError();
  if (!res.ok) throw new ImageEncoderUnavailableError(`The photo encoder answered ${res.status}`);
  // A page answering 200 in the encoder's place must not be stored as somebody's photo.
  const type = res.headers.get("content-type");
  if (type !== encodedContentType(as)) {
    throw new ImageEncoderUnavailableError(`The photo encoder answered with ${type ?? "no content type"}`);
  }
  if (out.byteLength === 0) throw new ImageEncoderUnavailableError("The photo encoder sent no bytes");
  return out;
}
