/**
 * Validating and storing what a user sends through the feedback widget.
 *
 * Split from `src/actions/feedback.ts` for the same reason `admin-operations.ts` is split
 * from `actions/admin.ts`: the safety-critical part of this feature is the validation, and
 * a `"use server"` module can only export async functions and cannot be exercised outside a
 * request. Everything here is a plain function, so `scripts/smoke-feedback-image.ts` can
 * hammer it without a database or a server.
 *
 * Deliberately NOT added to `src/lib/feedback.ts`. That module is the read/analytics side,
 * and its one writer (`recordFeedback`) swallows every error on purpose — the right call
 * for an unprompted PMF answer nobody is watching, and the wrong one for a form with a
 * submit button.
 */

import { put } from "@/lib/blob-lazy";
import { z } from "zod";
import { getDb } from "@/db";
import { feedback, feedbackScreenshots, userSettings } from "@/db/schema";
import { sql } from "drizzle-orm";
import { hasBlobStorage } from "@/lib/contact-avatar";
import { safeReturnPath } from "@/lib/safe-return-path";
import {
  FEEDBACK_AREAS,
  FEEDBACK_CATEGORIES,
  MAX_FEEDBACK_SUBJECT,
  MAX_FEEDBACK_TEXT,
  MAX_PATH,
  MAX_SCREENSHOTS,
  MAX_SCREENSHOT_BYTES,
  MAX_SHOT_NOTE,
  MAX_SUBMISSION_BYTES,
  type FeedbackArea,
  type FeedbackCategory,
  type FeedbackSource,
} from "@/lib/feedback-report";

/**
 * Re-exported so server callers have one import for the whole feature. The definitions
 * live in `feedback-report.ts` because the FORM needs them too, and this module reaches
 * `@/db` — a client component that imports anything reaching `@/db` fails the build with a
 * `node:fs` chunking error naming neither file. The dependency only points this way.
 */
export {
  FEEDBACK_AREAS,
  FEEDBACK_CATEGORIES,
  MAX_FEEDBACK_TEXT,
  MAX_PATH,
  MAX_SCREENSHOTS,
  MAX_SCREENSHOT_BYTES,
  MAX_SHOT_NOTE,
  MAX_SUBMISSION_BYTES,
  type FeedbackArea,
  type FeedbackCategory,
};

export const screenshotSchema = z.object({
  /**
   * A `data:image/...;base64,...` string. The declared mime is parsed and then DISCARDED —
   * see `decodeScreenshot`. The length bound here is a cheap early-out on the encoded
   * string; the real check is on the decoded bytes.
   */
  dataUrl: z.string().min(1).max(Math.ceil(MAX_SCREENSHOT_BYTES * 1.4)),
  note: z.string().trim().max(MAX_SHOT_NOTE).optional(),
  width: z.number().int().positive().max(20_000).optional(),
  height: z.number().int().positive().max(20_000).optional(),
});

export const feedbackSubmissionSchema = z.object({
  text: z.string().trim().min(1, "Add a note before sending.").max(MAX_FEEDBACK_TEXT),
  /** Required: a new message to the operator starts with a subject line. */
  subject: z.string().trim().min(1, "Add a subject before sending.").max(MAX_FEEDBACK_SUBJECT),
  area: z.enum(FEEDBACK_AREAS).optional(),
  category: z.enum(FEEDBACK_CATEGORIES).optional(),
  /** Where they were. Pathname only — see `sanitizePath`. */
  path: z.string().max(MAX_PATH).optional(),
  viewport: z
    .object({
      w: z.number().int().min(0).max(20_000),
      h: z.number().int().min(0).max(20_000),
    })
    .optional(),
  devicePixelRatio: z.number().min(0).max(10).optional(),
  theme: z.enum(["light", "dark"]).optional(),
  timeZone: z.string().max(80).optional(),
  clientBuildTime: z.string().max(40).optional(),
  contactOk: z.boolean().optional(),
  screenshots: z.array(screenshotSchema).max(MAX_SCREENSHOTS).default([]),
});

/**
 * The SHAPE gates the feedback Server Actions run with `parseInput` before the limiter or any
 * write (`submitFeedback`, `sendFeedbackMessage`): the keys the panel and the chat send
 * (`.strict()`), the right types, and ceilings well above the schemas above, which still run
 * afterwards and still answer with their own messages ("Add a note before sending.", "Up to
 * N screenshots per message"). Only what the widget cannot produce gets the generic refusal,
 * and it gets it before it can spend one of the person's rate tokens.
 */
const screenshotInputSchema = z
  .object({
    dataUrl: z.string().max(Math.ceil(MAX_SCREENSHOT_BYTES * 1.4) * 2),
    note: z.string().max(MAX_SHOT_NOTE * 4).optional(),
    width: z.number().optional(),
    height: z.number().optional(),
  })
  .strict();

/** Above `MAX_SCREENSHOTS`, so the chat's own "Up to N screenshots" message still answers. */
export const feedbackScreenshotsInputSchema = z.array(screenshotInputSchema).max(50);

export const feedbackSubmissionInputSchema = z
  .object({
    text: z.string().max(MAX_FEEDBACK_TEXT * 4),
    subject: z.string().max(MAX_FEEDBACK_SUBJECT * 4),
    area: feedbackSubmissionSchema.shape.area,
    category: feedbackSubmissionSchema.shape.category,
    path: z.string().max(10_000).optional(),
    viewport: z.object({ w: z.number(), h: z.number() }).strict().optional(),
    devicePixelRatio: z.number().optional(),
    theme: feedbackSubmissionSchema.shape.theme,
    timeZone: z.string().max(1_000).optional(),
    clientBuildTime: z.string().max(1_000).optional(),
    contactOk: z.boolean().optional(),
    screenshots: feedbackScreenshotsInputSchema.optional(),
  })
  .strict();

/**
 * `sendFeedbackMessage(feedbackId, body, screenshots)`, checked as the tuple it is posted as,
 * so a body that is not a string is refused rather than thrown on. The message's own length
 * and "write something" rules still run in the action with their own words.
 */
export const feedbackMessageInputSchema = z.tuple([
  z.string().max(200),
  z.string().max(20_000),
  feedbackScreenshotsInputSchema,
]);

export type FeedbackSubmissionInput = z.input<typeof feedbackSubmissionSchema>;
export type FeedbackSubmissionParsed = z.output<typeof feedbackSubmissionSchema>;

/**
 * Image types we accept, identified by their leading bytes.
 *
 * WebP needs BOTH checks: `RIFF` at offset 0 is shared with WAV and AVI, and only the
 * `WEBP` tag at offset 8 distinguishes them.
 */
const SIGNATURES: Array<{ type: string; test: (b: Buffer) => boolean }> = [
  {
    type: "image/webp",
    test: (b) =>
      b.length > 12 &&
      b.toString("ascii", 0, 4) === "RIFF" &&
      b.toString("ascii", 8, 12) === "WEBP",
  },
  {
    type: "image/png",
    test: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")),
  },
  {
    type: "image/jpeg",
    test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
];

export type DecodedScreenshot = { buf: Buffer; contentType: string };

/**
 * Decode one screenshot and identify it BY ITS BYTES.
 *
 * The `data:` header is split off and thrown away. This is the single most important check
 * in the feature: `/api/feedback/screenshots/[shotId]` is same-origin and serves what this
 * function stored with the content type this function chose, so believing a client that
 * claims `image/webp` over an HTML payload is stored XSS with extra steps. The type written
 * to the row is the one the bytes prove, or the row is never written.
 *
 * Returns null on anything suspect; the caller turns that into a message naming which shot.
 */
export function decodeScreenshot(dataUrl: string): DecodedScreenshot | null {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:")) return null;

  const comma = dataUrl.indexOf(",");
  if (comma < 0) return null;

  const header = dataUrl.slice(0, comma);
  if (!header.includes(";base64")) return null;

  const payload = dataUrl.slice(comma + 1);
  if (!payload) return null;

  let buf: Buffer;
  try {
    buf = Buffer.from(payload, "base64");
  } catch {
    return null;
  }

  // Buffer.from ignores non-base64 characters rather than throwing, so an empty or absurd
  // result is the only signal that the payload was junk.
  if (buf.byteLength === 0 || buf.byteLength > MAX_SCREENSHOT_BYTES) return null;

  const match = SIGNATURES.find((sig) => sig.test(buf));
  if (!match) return null;

  return { buf, contentType: match.type };
}

/**
 * Reduce a client-reported location to a pathname, or nothing.
 *
 * Stored and later rendered in the admin console, so a value that could become a link to
 * somewhere else — `javascript:alert(1)`, `https://evil.test/x`, protocol-relative
 * `//evil.test` — has to become null here rather than being cleaned up at render time by
 * everyone who touches it.
 *
 * `safeReturnPath` decides the "is this app-relative" half, and it is the same function the
 * Gmail and Outlook OAuth starts use. This function used to carry its own copy of that
 * check, and the copy was weaker: `startsWith("/")` plus `!startsWith("//")` misses
 * everything the WHATWG URL parser folds into an authority BEFORE it parses one, so
 * `/\evil.example` (backslash folds to slash) and `/<TAB>/evil.example` (tab is stripped
 * outright) both survived it and both resolve to `evil.example`.
 *
 * The fragment strip and the length cap stay here: they are this feature's policy, not a
 * general fact about paths.
 */
export function sanitizePath(raw: string | undefined | null): string | null {
  if (typeof raw !== "string") return null;

  const path = safeReturnPath(raw.split("#")[0].trim());
  if (path === null || path.length > MAX_PATH) return null;

  return path;
}

/** File extension for the types `decodeScreenshot` admits. */
function extensionFor(contentType: string): string {
  if (contentType === "image/png") return "png";
  if (contentType === "image/jpeg") return "jpg";
  return "webp";
}

type PersistedScreenshot =
  | { storage: "blob"; blobUrl: string; inlineData: null }
  | { storage: "inline"; blobUrl: null; inlineData: string };

/**
 * Put one screenshot where it can be served from.
 *
 * Mirrors `persistAvatar` in `src/lib/contact-avatar.ts`, with one deliberate divergence:
 * `addRandomSuffix: true`. Avatars are written to a deterministic `avatars/<contactId>.jpg`
 * whose public URL is therefore guessable from an id that appears in the DOM. That is a
 * tolerable trade for a third-party profile photo and an intolerable one for a picture of
 * somebody's actual CRM.
 *
 * Throws when a CONFIGURED store rejects the upload — a silent fallback to inline would
 * quietly put a 500 KB row in Postgres on every failure and nobody would find out.
 */
async function persistScreenshot(
  feedbackId: string,
  index: number,
  shot: DecodedScreenshot
): Promise<PersistedScreenshot> {
  if (!hasBlobStorage()) {
    return { storage: "inline", blobUrl: null, inlineData: shot.buf.toString("base64") };
  }

  const blob = await put(
    `feedback/${feedbackId}/${index}.${extensionFor(shot.contentType)}`,
    shot.buf,
    { access: "public", contentType: shot.contentType, addRandomSuffix: true }
  );
  return { storage: "blob", blobUrl: blob.url, inlineData: null };
}

export type FeedbackScreenshotInput = DecodedScreenshot & {
  note: string | null;
  width: number | null;
  height: number | null;
};

/**
 * Write one feedback entry and its screenshots.
 *
 * A new function rather than an extension of `recordFeedback`, which swallows every error
 * and returns void. Neither property survives here: a person is watching a submit button,
 * and the child rows need the parent's id. `recordFeedback` is left exactly as it is for
 * the PMF and churn prompts.
 *
 * The parent is inserted first, so a blob failure aborts with one childless parent row
 * rather than a half-populated gallery that reads as "one of my screenshots vanished".
 *
 * Tells nobody. `submitFeedbackFor` triages the report and sends the Slack DM after the
 * response (`after()` in `src/lib/feedback-submit.ts`), so the DM can lead with the triage
 * line; a report the operator logs by hand needs no DM at all.
 */
export async function createFeedbackSubmission(input: {
  userId: string;
  text: string;
  /** Null for the operator's hand-logged entries when none was given. */
  subject: string | null;
  area: FeedbackArea | null;
  category: FeedbackCategory | null;
  context: Record<string, unknown>;
  screenshots: FeedbackScreenshotInput[];
}): Promise<{ id: string; screenshotCount: number }> {
  const db = await getDb();

  const [entry] = await db
    .insert(feedback)
    .values({
      userId: input.userId,
      kind: "freeform",
      text: input.text,
      subject: input.subject,
      area: input.area,
      category: input.category,
      context: input.context,
    })
    // Bare, not `.returning({ id })` — an explicit field selector defeats Drizzle's
    // overload resolution in this TS version, the same way it does in `interest-list.ts`
    // and `import-engine.ts`.
    .returning();

  if (input.screenshots.length === 0) return { id: entry.id, screenshotCount: 0 };

  const rows: (typeof feedbackScreenshots.$inferInsert)[] = [];
  for (const [index, shot] of input.screenshots.entries()) {
    const stored = await persistScreenshot(entry.id, index, shot);
    rows.push({
      feedbackId: entry.id,
      userId: input.userId,
      position: index,
      note: shot.note,
      storage: stored.storage,
      blobUrl: stored.blobUrl,
      inlineData: stored.inlineData,
      contentType: shot.contentType,
      byteSize: shot.buf.byteLength,
      width: shot.width,
      height: shot.height,
    });
  }

  await db.insert(feedbackScreenshots).values(rows);
  return { id: entry.id, screenshotCount: rows.length };
}

/**
 * Screenshots sent later in the conversation, attached to the message they came with. Same
 * storage path and checks as the opening report's (`decodeScreenshot` has already run).
 */
export async function attachMessageScreenshots(input: {
  feedbackId: string;
  messageId: string;
  userId: string;
  screenshots: FeedbackScreenshotInput[];
}): Promise<number> {
  if (input.screenshots.length === 0) return 0;
  const db = await getDb();
  const rows: (typeof feedbackScreenshots.$inferInsert)[] = [];
  for (const [index, shot] of input.screenshots.entries()) {
    // Positions after the report's own, so a blob path never collides with one of them.
    const stored = await persistScreenshot(input.feedbackId, 100 + index, shot);
    rows.push({
      feedbackId: input.feedbackId,
      messageId: input.messageId,
      userId: input.userId,
      position: index,
      note: shot.note,
      storage: stored.storage,
      blobUrl: stored.blobUrl,
      inlineData: stored.inlineData,
      contentType: shot.contentType,
      byteSize: shot.buf.byteLength,
      width: shot.width,
      height: shot.height,
    });
  }
  await db.insert(feedbackScreenshots).values(rows);
  return rows.length;
}

/**
 * File feedback someone gave the operator outside the app — a text, a call, a chat in person —
 * under their account, so it lands in the same inbox, gets triaged like any other report, and
 * can be replied to in Orbit (which is what teaches them the button next time).
 *
 * Matches the person by email, exactly but case-insensitively, against the `user_settings`
 * mirror of Clerk. No account, no entry: feedback that can't be replied to belongs in notes.
 */
export async function logDirectFeedback(input: {
  email: string;
  text: string;
  /** Optional when logging: the first line of what they said stands in when left blank. */
  subject?: string | null;
  source: FeedbackSource;
  area: FeedbackArea | null;
  loggedBy: string;
}): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const email = input.email.trim();
  const text = input.text.trim();
  if (!email) return { ok: false, message: "Add their email" };
  if (!text) return { ok: false, message: "Add what they said" };
  if (text.length > MAX_FEEDBACK_TEXT) {
    return { ok: false, message: `Keep it under ${MAX_FEEDBACK_TEXT} characters` };
  }

  const db = await getDb();
  const [person] = await db
    .select({ userId: userSettings.userId })
    .from(userSettings)
    .where(sql`lower(${userSettings.email}) = lower(${email})`)
    .limit(1);
  if (!person) return { ok: false, message: "No Orbit account with that email" };

  const subject =
    input.subject?.trim().slice(0, MAX_FEEDBACK_SUBJECT) ||
    text.split("\n")[0].slice(0, MAX_FEEDBACK_SUBJECT);
  const created = await createFeedbackSubmission({
    userId: person.userId,
    text,
    subject,
    area: input.area,
    category: null,
    context: { source: input.source, loggedBy: input.loggedBy, loggedAt: new Date().toISOString() },
    screenshots: [],
  });
  return { ok: true, id: created.id };
}
