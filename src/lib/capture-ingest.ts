import PostalMime from "postal-mime";
import { parseIcsEvents } from "@/lib/calendar-import";
import { mergeHints } from "@/lib/capture/merge-hints";
import {
  transcribeAudioWithAI,
  type TranscriptionEngine,
  transcribeImagePages,
  type CaptureParseHints,
} from "@/lib/ai";
import {
  MAX_SCAN_PAGES,
  pageUnreadableMarker,
  scanSourceLabel,
} from "@/lib/scan-image";
import { UserFacingError } from "@/lib/errors";
import { firstFault, reportError } from "@/lib/report-error";
import { ymdInZone } from "@/lib/reminder-due-bucket";
import { nowInZone } from "@/lib/user-clock";
import { viewerTimeZone } from "@/lib/viewer-time-zone";

export type CaptureMediaFile = {
  filename: string;
  mimeType: string;
  /** Raw base64 (no data: URL prefix). */
  base64: string;
};

export type NormalizedCaptureInput = {
  text: string;
  hints: CaptureParseHints;
  /** Human-readable labels of what was ingested (for UI). */
  sources: string[];
  /**
   * Which engine transcribed the audio, when there was any.
   *
   * Absent when nothing was transcribed.
   */
  transcriptionEngine?: TranscriptionEngine;
};

/** Shared with the scan UI's page counter — see `scan-image.ts`. */
const MAX_IMAGES = MAX_SCAN_PAGES;
const MAX_AUDIO_FILES = 3;
const MAX_TOTAL_BYTES = 25 * 1024 * 1024;
const MAX_SINGLE_BYTES = 12 * 1024 * 1024;

function extOf(filename: string) {
  const i = filename.lastIndexOf(".");
  return i >= 0 ? filename.slice(i + 1).toLowerCase() : "";
}

function decodedBytes(base64: string) {
  // Rough decoded size from base64 length.
  return Math.floor((base64.length * 3) / 4);
}

function stripDataUrl(base64OrDataUrl: string) {
  const m = base64OrDataUrl.match(/^data:[^;]+;base64,(.+)$/i);
  return m ? m[1] : base64OrDataUrl;
}

function isImage(file: CaptureMediaFile) {
  const ext = extOf(file.filename);
  return (
    file.mimeType.startsWith("image/") ||
    ["png", "jpg", "jpeg", "gif", "webp", "heic", "heif"].includes(ext)
  );
}

/**
 * The photos in an upload, as `normalizeCaptureInput` will classify them, with any `data:`
 * prefix stripped. Exported so the capture action can keep a copy of exactly the files the
 * transcription reads — one classifier, so the two can never disagree about which files
 * were photos.
 */
export function captureImageFiles(files: CaptureMediaFile[] | undefined): CaptureMediaFile[] {
  return (files || [])
    .map((f) => ({ ...f, base64: stripDataUrl(f.base64), mimeType: f.mimeType || "application/octet-stream" }))
    .filter((f) => !isIcs(f) && !isEml(f) && !isPlainText(f) && isImage(f));
}

function isAudio(file: CaptureMediaFile) {
  const ext = extOf(file.filename);
  return (
    file.mimeType.startsWith("audio/") ||
    ["webm", "mp3", "wav", "m4a", "ogg", "aac", "mp4", "mpeg"].includes(ext)
  );
}

function isIcs(file: CaptureMediaFile) {
  const ext = extOf(file.filename);
  return (
    ext === "ics" ||
    file.mimeType.includes("calendar") ||
    file.mimeType === "text/calendar"
  );
}

function isEml(file: CaptureMediaFile) {
  const ext = extOf(file.filename);
  return (
    ext === "eml" ||
    file.mimeType === "message/rfc822" ||
    file.mimeType === "application/eml"
  );
}

function isPlainText(file: CaptureMediaFile) {
  const ext = extOf(file.filename);
  return (
    file.mimeType.startsWith("text/") ||
    ["txt", "md", "markdown", "csv"].includes(ext)
  );
}

function decodeTextFile(file: CaptureMediaFile) {
  return Buffer.from(stripDataUrl(file.base64), "base64").toString("utf8");
}

/** "Tue, 3 Nov 2026 20:00:00 -0500", "… +0000 (UTC)", "… EST": a time that says its zone. */
const HAS_ZONE = /(?:[+-]\d{2}:?\d{2}|\b(?:GMT|UTC?|Z|[ECMP][SD]T)|\dZ)\s*(?:\([^)]*\))?\s*$/i;

/**
 * An email's Date header on the user's clock: "Tuesday 2026-11-03 20:00". A date with no zone (one
 * pasted from a mail app, or this function's own output read again) already says the user's day,
 * and is read as written.
 */
function writtenDate(header: string, tz: string): string | null {
  const d = new Date(header);
  if (Number.isNaN(d.getTime())) return null;
  return nowInZone(d, HAS_ZONE.test(header) ? tz : Intl.DateTimeFormat().resolvedOptions().timeZone);
}

/** Turn ICS calendar text into capture notes + seed attendees. Days and times are in `tz`, the user's zone. */
export function normalizeIcsToCapture(icsText: string, tz: string): NormalizedCaptureInput {
  const events = parseIcsEvents(icsText, tz);
  if (!events.length) {
    return {
      text: icsText.trim(),
      hints: {},
      sources: ["calendar"],
    };
  }

  const seedPeople: CaptureParseHints["seedPeople"] = [];
  const seen = new Set<string>();
  const blocks: string[] = [];
  let eventDate: string | null = null;

  for (const ev of events) {
    // An all-day event is a date, stored as UTC midnight; anything else is a moment.
    const start = ev.start && !Number.isNaN(ev.start.getTime()) ? ev.start : null;
    const day = start ? ymdInZone(start, ev.allDay ? "UTC" : tz) : null;
    if (!eventDate) eventDate = day;

    const people = [
      ...(ev.organizer ? [ev.organizer] : []),
      ...ev.attendees,
    ];
    for (const p of people) {
      const key = `${(p.email || "").toLowerCase()}|${(p.name || "").toLowerCase()}`;
      if (!p.email && !p.name) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      seedPeople.push({ name: p.name || null, email: p.email || null });
    }

    const lines = [
      ev.summary ? `Event: ${ev.summary}` : null,
      start ? `When: ${ev.allDay ? day : nowInZone(start, tz)}` : null,
      ev.location ? `Where: ${ev.location}` : null,
      people.length
        ? `Attendees:\n${people
            .map((p) => {
              if (p.name && p.email) return `- ${p.name} <${p.email}>`;
              return `- ${p.name || p.email}`;
            })
            .join("\n")}`
        : null,
      ev.description ? `Notes:\n${ev.description}` : null,
    ].filter(Boolean);
    blocks.push(lines.join("\n"));
  }

  return {
    text: blocks.join("\n\n---\n\n"),
    hints: {
      eventDate,
      seedPeople,
      interactionType: "meeting",
    },
    sources: ["calendar"],
  };
}

/** An HTML-only email as text: enough for the model to read, not a renderer. */
function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n\s*/g, "\n");
}

/**
 * A MIME message (what every mail app saves as .eml) as the plain headers-then-body text the
 * rest of this file reads: names and subject decoded, the readable part picked out of the
 * multipart, attachments left behind. Null when it isn't one — pasted text, mostly.
 */
async function decodeMime(raw: string | Uint8Array): Promise<string | null> {
  const head = (typeof raw === "string" ? raw : Buffer.from(raw).toString("latin1")).split(/\r?\n\r?\n/, 1)[0];
  const isMime = /^[\w-]+:/.test(head) && (/^(content-type|mime-version):/im.test(head) || /=\?[^?\s]+\?[bq]\?/i.test(head));
  if (!isMime) return null;
  const mail = await PostalMime.parse(raw).catch(() => null);
  if (!mail) return null;
  const people = (list: typeof mail.to) =>
    (list ?? [])
      .flatMap((a) => (a.group ? a.group : [a]))
      .filter((a) => a.address || a.name)
      .map((a) => (a.name && a.address ? `"${a.name.replace(/["<>\n]/g, "")}" <${a.address}>` : a.address || a.name))
      .join(", ");
  const line = (value: string | undefined) => value?.replace(/\s+/g, " ").trim();
  const headers = [
    ["Subject", line(mail.subject)],
    ["From", mail.from ? people([mail.from]) : ""],
    ["To", people(mail.to)],
    ["Cc", people(mail.cc)],
    ["Date", mail.date],
  ].flatMap(([name, value]) => (value ? [`${name}: ${value}`] : []));
  const body = mail.text?.trim() || (mail.html ? htmlToText(mail.html).trim() : "");
  return `${headers.join("\n")}\n\n${body}`;
}

/**
 * Best-effort .eml / forwarded-email normalization.
 * Keeps Subject/From/To/Cc + body; strips heavy quoted history when obvious.
 */
export async function normalizeEmailToCapture(raw: string | Uint8Array, tz: string): Promise<NormalizedCaptureInput> {
  const decoded = (await decodeMime(raw)) ?? (typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8"));
  const text = decoded.replace(/\r\n/g, "\n");
  const headerEnd = text.search(/\n\n/);
  const headerBlock = headerEnd >= 0 ? text.slice(0, headerEnd) : "";
  let body = headerEnd >= 0 ? text.slice(headerEnd + 2) : text;

  const getHeader = (name: string) => {
    const re = new RegExp(`^${name}:\\s*(.+)$`, "im");
    const m = headerBlock.match(re);
    return m?.[1]?.trim() || "";
  };

  const subject = getHeader("Subject");
  const from = getHeader("From");
  const to = getHeader("To");
  const cc = getHeader("Cc");
  const dateHeader = getHeader("Date");

  // Drop common reply/forward quoted tails.
  body = body
    .split(/\nOn .+ wrote:\n/)[0]
    .split(/\n-{2,} Original Message -{2,}\n/i)[0]
    .split(/\nFrom: .+\nSent: /)[0]
    .trim();

  const seedPeople: Array<{ name: string | null; email: string | null }> = [];
  const emailRe = /([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/gi;
  const nameEmailRe =
    /(?:"?([^"<]+)"?\s*)?<([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})>/gi;

  function collect(field: string) {
    if (!field) return;
    let match: RegExpExecArray | null;
    const named = new Set<string>();
    nameEmailRe.lastIndex = 0;
    while ((match = nameEmailRe.exec(field))) {
      const name = match[1]?.trim() || null;
      const email = match[2]?.trim() || null;
      if (!email) continue;
      named.add(email.toLowerCase());
      seedPeople.push({ name, email });
    }
    emailRe.lastIndex = 0;
    while ((match = emailRe.exec(field))) {
      const email = match[1]?.trim();
      if (!email || named.has(email.toLowerCase())) continue;
      seedPeople.push({ name: null, email });
    }
  }

  collect(from);
  collect(to);
  collect(cc);

  const when = dateHeader ? writtenDate(dateHeader, tz) : null;
  const eventDate = when?.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? null;

  const preamble = [
    subject ? `Subject: ${subject}` : null,
    from ? `From: ${from}` : null,
    to ? `To: ${to}` : null,
    cc ? `Cc: ${cc}` : null,
    dateHeader ? `Date: ${when ?? dateHeader}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const out = [preamble, body].filter(Boolean).join("\n\n").trim();

  return {
    text: out || text.trim(),
    hints: {
      eventDate,
      seedPeople: seedPeople.length ? seedPeople : undefined,
      interactionType: "email",
    },
    sources: ["email"],
  };
}

/** Detect pasted calendar/email text without a file upload. */
export async function normalizePastedCaptureText(text: string, tz: string): Promise<NormalizedCaptureInput> {
  const trimmed = text.trim();
  if (!trimmed) {
    return { text: "", hints: {}, sources: [] };
  }

  if (/BEGIN:VCALENDAR/i.test(trimmed) || /BEGIN:VEVENT/i.test(trimmed)) {
    return normalizeIcsToCapture(trimmed, tz);
  }

  // Rough forwarded-email / .eml paste detection.
  const looksLikeEmail =
    (/^From:\s.+/im.test(trimmed) && /^Subject:\s.+/im.test(trimmed)) ||
    /^Content-Type:\s*multipart\//im.test(trimmed) ||
    /^-{2,}\s*Forwarded message\s*-{2,}/im.test(trimmed);

  if (looksLikeEmail) {
    return normalizeEmailToCapture(trimmed, tz);
  }

  return { text: trimmed, hints: {}, sources: ["text"] };
}

/**
 * Normalize text + optional media uploads into a single capture corpus.
 * Nothing here stores anything: audio is transcribed and dropped, and photos are kept only
 * by the capture action, separately (see `src/lib/capture-photos.ts`).
 */
export async function normalizeCaptureInput(
  userId: string,
  input: {
    text?: string;
    files?: CaptureMediaFile[];
    /** This request's pages' place in the whole note, when it arrives in parts. */
    pageNumbering?: { offset: number; total: number };
  }
): Promise<NormalizedCaptureInput> {
  const files = (input.files || []).map((f) => ({
    ...f,
    base64: stripDataUrl(f.base64),
    mimeType: f.mimeType || "application/octet-stream",
  }));

  let totalBytes = 0;
  for (const f of files) {
    const size = decodedBytes(f.base64);
    if (size > MAX_SINGLE_BYTES) {
      throw new Error(
        `That file is too large (max ${Math.floor(MAX_SINGLE_BYTES / (1024 * 1024))}MB).`
      );
    }
    totalBytes += size;
  }
  if (totalBytes > MAX_TOTAL_BYTES) {
    throw new Error(
      `Total upload too large (max ${Math.floor(MAX_TOTAL_BYTES / (1024 * 1024))}MB).`
    );
  }

  const tz = await viewerTimeZone(userId);
  const chunks: string[] = [];
  let hints: CaptureParseHints = {};
  const sources: string[] = [];

  const pasted = (input.text || "").trim();
  if (pasted) {
    const normalized = await normalizePastedCaptureText(pasted, tz);
    if (normalized.text.trim()) chunks.push(normalized.text.trim());
    hints = mergeHints(hints, normalized.hints);
    sources.push(...normalized.sources);
  }

  const images: CaptureMediaFile[] = [];
  const audios: CaptureMediaFile[] = [];

  for (const file of files) {
    if (isIcs(file)) {
      const normalized = normalizeIcsToCapture(decodeTextFile(file), tz);
      if (normalized.text.trim()) chunks.push(normalized.text.trim());
      hints = mergeHints(hints, normalized.hints);
      sources.push(`calendar:${file.filename}`);
      continue;
    }
    if (isEml(file)) {
      const normalized = await normalizeEmailToCapture(Buffer.from(file.base64, "base64"), tz);
      if (normalized.text.trim()) chunks.push(normalized.text.trim());
      hints = mergeHints(hints, normalized.hints);
      sources.push(`email:${file.filename}`);
      continue;
    }
    if (isPlainText(file)) {
      const text = decodeTextFile(file).trim();
      if (text) {
        const normalized = await normalizePastedCaptureText(text, tz);
        chunks.push(normalized.text.trim() || text);
        hints = mergeHints(hints, normalized.hints);
        sources.push(`text:${file.filename}`);
      }
      continue;
    }
    if (isImage(file)) {
      images.push(file);
      continue;
    }
    if (isAudio(file)) {
      audios.push(file);
      continue;
    }
    // Named rather than shrugged at, because one wrong answer here is common enough to be
    // worth its own sentence: a PDF is something every capture picker offers, and nothing
    // on this side reads one. They are rasterized to JPEG pages in the browser — see
    // `src/lib/capture/prepare-upload.ts` — so a PDF arriving here means a client skipped
    // that step, not that the person picked the wrong kind of file.
    if (extOf(file.filename) === "pdf" || file.mimeType === "application/pdf") {
      throw new Error(
        "That file arrived as a PDF. PDF pages are turned into images in the browser before upload."
      );
    }
    // Not which type: whoever sends the file says what it is, and each word would be a new problem.
    throw new Error("Unsupported file type");
  }

  if (images.length > MAX_IMAGES) {
    throw new Error(`Too many images (max ${MAX_IMAGES}).`);
  }
  if (audios.length > MAX_AUDIO_FILES) {
    throw new Error(`Too many audio files (max ${MAX_AUDIO_FILES}).`);
  }

  if (images.length) {
    const pages = await transcribeImagePages(
      userId,
      images.map((img) => ({
        mimeType: img.mimeType.startsWith("image/")
          ? img.mimeType
          : "image/jpeg",
        base64: img.base64,
      })),
      input.pageNumbering
    );

    const succeeded = pages.filter((page) => page.ok && page.text.trim()).length;
    const fault = firstFault(pages.flatMap((page) => page.fault ?? []));
    // A page that failed leaves a visible marker rather than vanishing: to the extraction
    // pass downstream, and to the person reading the transcript, a silent gap is
    // indistinguishable from a page that simply had no people on it.
    const body = pages
      .map((page) =>
        page.ok && page.text.trim()
          ? page.text.trim()
          : pageUnreadableMarker(page.pageNumber)
      )
      .join("\n\n");

    // Every page failing is not partial success — it is the whole step failing. When the
    // pages failed for a REASON (no API key, a provider outage, a rate limit), that reason
    // is what the person needs: told "try a clearer photo" for a missing key, they will
    // retake the photo forever. Only when the model came back successfully but empty is
    // "could not be read" actually true.
    if (!succeeded) {
      const failed = pages.find((page) => page.error);
      // A page that failed for a reason nobody worded is not a photo with nothing in it.
      const blank = pages.every((page) => page.ok);
      const refusal = blank ? new Error(`No text found in ${images.length} of ${images.length} pages`) : failed?.refusal;
      // A UserFacingError, not a plain Error: `ingestCaptureMedia` returns
      // `friendlyError(err, …)`, which flattens anything else to its generic file copy —
      // and this copy says something more useful than that. `failed.error` is already safe to
      // show: it only ever holds what `friendlyError` chose to pass (see transcribeImagePages).
      const words =
        failed?.error ??
        (images.length === 1
          ? "Couldn’t read that photo — try a clearer, better-lit shot"
          : "Couldn’t read any of those photos — try clearer, better-lit shots");
      if (refusal || !fault) throw new UserFacingError(words, refusal ? { cause: refusal } : {});
      throw new UserFacingError(words, { ref: reportError(fault, { where: "capture.photo-pages", level: "warning", userId, words }) });
    }
    if (fault) {
      reportError(fault, {
        where: "capture.photo-pages",
        level: "warning",
        userId,
        extra: { read: succeeded, pages: images.length },
        words: "Some pages could not be read",
      });
    }

    chunks.push(body);
    sources.push(scanSourceLabel(succeeded, images.length));
  }

  let transcriptionEngine: TranscriptionEngine | undefined;
  for (const audio of audios) {
    const result = await transcribeAudioWithAI(userId, {
      mimeType: audio.mimeType.startsWith("audio/")
        ? audio.mimeType
        : "audio/webm",
      base64: audio.base64,
      filename: audio.filename,
    });
    // Last one wins across multiple files. They share a settings snapshot, so they only
    // ever disagree if a key started failing mid-batch — in which case the later, degraded
    // answer is the one worth reporting.
    transcriptionEngine = result.engine;
    if (result.text.trim()) {
      chunks.push(result.text.trim());
      sources.push(`voice:${audio.filename}`);
    }
  }

  const text = chunks.filter(Boolean).join("\n\n---\n\n").trim();
  if (!text) {
    throw new Error("No usable text found in the capture input");
  }

  return {
    text,
    hints,
    sources: sources.length ? sources : ["text"],
    ...(transcriptionEngine ? { transcriptionEngine } : {}),
  };
}
