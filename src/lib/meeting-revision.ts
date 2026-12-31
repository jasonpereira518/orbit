import { createHash } from "node:crypto";

/** Fingerprint the excerpt's parent segment without copying its text into chat. */
export function meetingRevision(text: string) {
  return createHash("sha256").update(text).digest("hex");
}
