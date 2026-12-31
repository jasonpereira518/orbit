/**
 * The one place that loads `sharp`.
 *
 * `sharp` ships ~16MB of native libvips. Bundled into every function that can reach
 * `contact-avatar.ts` it was 75 of them — over a gigabyte per deployment, billed as
 * Vercel Functions Storage. On Vercel, `next.config.ts` strips `sharp` from every function's
 * trace except `/api/avatars/encode`, which includes it back. Everything else calls
 * `encodeImage` (`image-encoder.ts`), which reaches that route over HTTP on Vercel and this
 * module directly everywhere else — `next dev`, local builds, tsx scripts.
 *
 * Do not import `sharp` anywhere else: outside the encoder route it is missing on Vercel.
 */
import type { Sharp } from "sharp";

/** The largest image the encoder accepts. Matches what `downloadImageBytes` will fetch. */
export const AVATAR_ENCODE_MAX_INPUT_BYTES = 5_000_000;

/**
 * The stored photo's edge, in pixels. The profile header shows it at 144 CSS px, which is 288
 * device px on a retina screen and 432 on a 3x phone, so the old 256 was upscaled and soft
 * there. 384 stays sharp on retina and is still ~15-25KB, well under the inline cap.
 */
export const AVATAR_PX = 384;

/**
 * Long edge of a stored capture photo. Big enough to read handwriting full-screen, small enough
 * that a photo is a few hundred kilobytes — which matters more than it looks, because with
 * no Blob store provisioned those kilobytes are base64 in a Postgres row.
 */
export const CAPTURE_PHOTO_MAX_EDGE = 1600;

/** Long edge a logo is shrunk to before its color is read: enough for a dominant hue. */
const ICON_PX = 48;

/**
 * What the encoder can make of an image. None of them keeps metadata — sharp writes none
 * unless asked — so a phone photo's GPS position never reaches storage.
 */
const ENCODINGS = {
  /** A contact's photo: a small square JPEG. */
  avatar: {
    contentType: "image/jpeg",
    run: (image: Sharp) =>
      image
        .rotate()
        .resize(AVATAR_PX, AVATAR_PX, { fit: "cover", withoutEnlargement: true })
        .jpeg({ quality: 85, mozjpeg: true }),
  },
  /** A photo added to a capture: a JPEG of the whole picture. */
  capture: {
    contentType: "image/jpeg",
    run: (image: Sharp) =>
      image
        .rotate()
        .resize(CAPTURE_PHOTO_MAX_EDGE, CAPTURE_PHOTO_MAX_EDGE, { fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 78, mozjpeg: true }),
  },
  /** A logo to read a color from: raw RGBA pixels, four bytes each. */
  icon: {
    contentType: "application/octet-stream",
    run: (image: Sharp) => image.resize(ICON_PX, ICON_PX, { fit: "inside" }).ensureAlpha().raw(),
  },
};

export type ImageEncoding = keyof typeof ENCODINGS;

export function isImageEncoding(value: string): value is ImageEncoding {
  return Object.hasOwn(ENCODINGS, value);
}

export function encodedContentType(as: ImageEncoding): string {
  return ENCODINGS[as].contentType;
}

/** `sharp` ran and could not decode these bytes: a bad photo, not a broken encoder. */
export class UndecodableImageError extends Error {
  constructor(options?: ErrorOptions) {
    super("The image could not be decoded", options);
    this.name = "UndecodableImageError";
  }
}

/**
 * Decoding is strict on purpose (sharp's default `failOn: "warning"`): a photo cut off
 * mid-download throws here instead of decoding to a half-grey picture. Do not loosen it.
 *
 * Throws `UndecodableImageError` for a bad photo. Any other error means the encoder itself is
 * broken, so `sharp` is loaded outside the `try`: when it was inside, a deploy that shipped
 * without all of `sharp` looked like every photo being bad, and nothing reported it.
 */
export async function encodeWithSharp(buf: Buffer, as: ImageEncoding): Promise<Buffer> {
  const sharp = (await import("sharp")).default;
  let out: Buffer;
  try {
    out = await ENCODINGS[as].run(sharp(buf)).toBuffer();
  } catch (err) {
    throw new UndecodableImageError({ cause: err });
  }
  if (out.byteLength === 0) throw new Error("sharp produced no output");
  return out;
}
