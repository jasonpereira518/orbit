/**
 * The capture history and the photos behind it, end to end against PGlite.
 *
 * What this pins, in the order a capture lives it:
 *   - a photo is re-encoded on the way in: shrunk, JPEG, and stripped of its metadata
 *   - on Vercel the encoder function does that. From Sep to Dec 2026 this code loaded `sharp`
 *     itself, where a deploy has none, and every photo was dropped without a word
 *   - an upload stores photos unattached; a save claims them, and only its owner's
 *   - a forged or reused id cannot move a photo between captures or between people
 *   - the history pages newest-first with no repeats or gaps, even across rows that share
 *     a millisecond (the reason its cursor is Postgres text, not a JS Date)
 *   - the daily prune removes unsaved captures' photos and nothing else
 *   - deleting a capture takes its record and photos, undoes what it scheduled, and
 *     leaves nothing pointing at it
 *
 * Runs with Blob storage forced off, so every photo is stored inline — the configuration
 * Orbit is in without a provisioned store, and the one a smoke run can check byte for byte.
 *
 * Run: npx tsx scripts/smoke-capture-history.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.BLOB_STORE_ID;
delete process.env.VERCEL_OIDC_TOKEN;
process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ||= "pk_test_smoke-capture-history";
process.env.CLERK_SECRET_KEY ||= "sk_test_smoke-capture-history";

import sharp from "sharp";
import { eq, inArray, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import { captureJobs, capturePhotos, contacts, interactions, noteBatches, reminders, userSettings } from "../src/db/schema";
import {
  attachCapturePhotos,
  discardCapturePhotos,
  encodeCapturePhoto,
  listCapturePhotosForBatches,
  pruneUnattachedCapturePhotos,
  purgeCapturePhotosForUser,
  storeCapturePhotos,
} from "../src/lib/capture-photos";
import { CAPTURE_REQUEST_FILE_BYTES, PLATFORM_REQUEST_BODY_MAX_BYTES } from "../src/lib/capture-limits";
import { AVATAR_ENCODE_MAX_INPUT_BYTES, CAPTURE_PHOTO_MAX_EDGE } from "../src/lib/avatar-encode";
import { ENCODER_SECRET, ON_VERCEL, reportsFrom, setSharp, withEncoderStub, withEnv, type EncoderStub } from "./smoke/image-encoder";
import { captureMethodFor, isCaptureBatchFor, listCaptureHistoryFor } from "../src/lib/capture-history";
import { deleteNoteBatchForUser, saveNoteBatch } from "../src/lib/note-batch-save";
import {
  captureAttendeeNames,
  captureExcerpt,
  captureHistoryTitle,
  captureMethod,
  captureNextStep,
  captureSourceKinds,
  captureSummary,
  emptyNoteBatchResult,
} from "../src/lib/note-batches";
import { hashSourceNote } from "../src/lib/suggested-reminder-utils";
import { ensureUserSettings } from "../src/lib/user-settings";

const USER = "smoke-capture-history-user";
const OTHER = "smoke-capture-history-other";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

async function reset() {
  const db = await getDb();
  for (const user of [USER, OTHER]) {
    await purgeCapturePhotosForUser(user);
    await db.delete(reminders).where(eq(reminders.userId, user));
    await db.delete(captureJobs).where(eq(captureJobs.userId, user));
    await db.delete(interactions).where(eq(interactions.userId, user));
    await db.delete(contacts).where(eq(contacts.userId, user));
    await db.delete(noteBatches).where(eq(noteBatches.userId, user));
    await db.delete(userSettings).where(eq(userSettings.userId, user));
  }
  await ensureUserSettings(USER);
}

/** A wide photo with EXIF on it, so the re-encode has something to shrink and strip. */
async function fixturePhotoBase64() {
  const buf = await sharp({
    create: { width: 3200, height: 1200, channels: 3, background: { r: 200, g: 180, b: 90 } },
  })
    .withExif({
      IFD0: { Copyright: "smoke fixture", Artist: "a phone with GPS on" },
      IFD3: { GPSLatitudeRef: "N", GPSLatitude: "35/1 54/1 0/1", GPSLongitudeRef: "W", GPSLongitude: "79/1 3/1 0/1" },
    })
    .jpeg()
    .toBuffer();
  return buf.toString("base64");
}

function pureChecks() {
  console.log("Pure helpers");
  check("typed notes read as text", captureSourceKinds([]).join() === "text");
  check(
    "ingest labels fold into kinds, in display order",
    captureSourceKinds(["text", "photos:2", "voice:rec.wav", "calendar:a.ics"]).join() ===
      "voice,photo,calendar,text"
  );
  check("an uploaded text file is a file, not typing", captureSourceKinds(["text:notes.md"]).join() === "file");
  check("stored kinds survive a second pass unchanged", captureSourceKinds(["voice", "photo", "file"]).join() === "voice,photo,file");
  check(
    "unknown or non-string labels are dropped, never stored",
    captureSourceKinds(["<script>", 42, null, "email:x.eml"]).join() === "email"
  );

  const result = emptyNoteBatchResult();
  result.participants = ["Sarah Chen", "Marcus Lee", " Priya Nair ", "Sarah Chen"].map((name, i) => ({
    contactId: `c${i}`,
    interactionId: null,
    name,
    created: true,
    duplicate: false,
  }));
  const names = captureAttendeeNames(result.participants);
  check("attendees are listed once each, trimmed, in order", names.join() === "Sarah Chen,Marcus Lee,Priya Nair", names.join());
  const title = (over: Partial<Parameters<typeof captureHistoryTitle>[0]>) =>
    captureHistoryTitle({ head: "", names: [], reminders: [], ...over });
  check("a meeting's own title wins", title({ meetingTitle: "Q3 webinar", head: "Notes from “Other”", names }) === "Q3 webinar");
  check(
    "then a calendar-seeded first line",
    title({ head: "Notes from “Design crit” with Sarah Chen, Marcus Lee:\nwent well", names }) === "Design crit"
  );
  check("  or a Granola header", title({ head: "Meeting: Investor update\n\nWhen: today", names }) === "Investor update");
  check("  but not the seed's untitled stand-in", title({ head: "Notes from “the meeting”:\n", names: ["Ana"] }) === "Note · Ana");
  check("then who it was with, two named and the rest counted", title({ names }) === "Note · Sarah Chen / Marcus Lee +1 more", String(title({ names })));
  check("  two people, no count", title({ names: ["A", "B"] }) === "Note · A / B");
  // The 2026-11-27 audit (CAPTURE-10): every capture read "Chat with …", whatever it was.
  const placed = (head: string, who = "Dana Whitlock") => String(title({ head, names: [who] }));
  check(
    "a note that says where you met is titled by the place",
    placed("Met Dana Whitlock at the UNC career fair today, she's a PM at Stripe. Follow up in two weeks.") === "UNC career fair · Dana Whitlock",
    placed("Met Dana Whitlock at the UNC career fair today, she's a PM at Stripe. Follow up in two weeks.")
  );
  check(
    "  the place stops where the sentence moves on",
    placed("Also met Leo Marquez at the Figma booth who wants intros to designers", "Leo Marquez") === "Figma booth · Leo Marquez",
    placed("Also met Leo Marquez at the Figma booth who wants intros to designers", "Leo Marquez")
  );
  check("  and starts with a capital", placed("We met at a coffee shop near campus.") === "Coffee shop near campus · Dana Whitlock", placed("We met at a coffee shop near campus."));
  check("  a time is not a place", placed("Met Dana at 3pm to talk about the APM program") === "Note · Dana Whitlock", placed("Met Dana at 3pm to talk about the APM program"));
  check("  'at length' is not a place", placed("Talked with Dana at length about the APM program") === "Note · Dana Whitlock", placed("Talked with Dana at length about the APM program"));
  check("  a place alone does not title a capture with nobody in it", title({ head: "Met at the UNC career fair.", reminders: [{ title: "Board review" }] }) === "Board review");
  check("a dates-only capture is titled by its first reminder", title({ reminders: [{ title: " Board review " }] }) === "Board review");
  check("nothing to title → null", title({}) === null);

  check(
    "every method resolves in evidence order",
    [
      captureMethod({ meeting: true, granola: true, jobSource: "voice", kinds: ["voice"] }),
      captureMethod({ meeting: false, granola: true, jobSource: "messy", kinds: ["text"] }),
      captureMethod({ meeting: false, granola: false, jobSource: "phone", kinds: ["text"] }),
      captureMethod({ meeting: false, granola: false, jobSource: "messy", kinds: ["photo", "text"] }),
      captureMethod({ meeting: false, granola: false, jobSource: undefined, kinds: ["calendar"] }),
      captureMethod({ meeting: false, granola: false, jobSource: null, kinds: [] }),
    ].join() === "meeting,granola,phone,scan,calendar,notes"
  );
  check(
    "a Drive / OneDrive doc is named by its drive, after Granola",
    [
      captureMethod({ meeting: false, granola: false, jobSource: "messy", jobTags: ["cloud:google"], kinds: ["text"] }),
      captureMethod({ meeting: false, granola: false, jobSource: "messy", jobTags: ["cloud:microsoft"], kinds: ["text"] }),
      captureMethod({ meeting: false, granola: true, jobSource: "messy", jobTags: ["cloud:google"], kinds: ["text"] }),
      captureMethod({ meeting: false, granola: false, jobSource: "messy", jobTags: ["cloud:notion"], kinds: ["text"] }),
    ].join() === "drive,onedrive,granola,notion"
  );

  check("summary prefers the meeting's, as plain text", captureSummary("**Big** call", ["person"]) === "Big call.");
  check("  else the first person summary that has words", captureSummary(null, [null, "  ", "- Talked _roadmap_"]) === "Talked roadmap.");
  check("  read like /meetings: headings dropped, lines end as sentences", captureSummary("### Overview\n- Met Ana\n- Next: deck", []) === "Met Ana. Next: deck.");
  check("  else nothing", captureSummary("", []) === null);

  const steps = emptyNoteBatchResult();
  steps.reminders = [{ id: "r", contactId: null, title: "Send deck", dueIso: "2026-10-15", dateBasis: "absolute", rawDatePhrase: null, sourceExcerpt: null }];
  check("next step falls back to the first reminder", captureNextStep(steps) === "Send deck");
  steps.actionItems = [{ id: "a", contactId: "c", text: "Intro to **Ana**", reminderId: null }];
  check("  a note's action item beats it", captureNextStep(steps) === "Intro to Ana");
  check(
    "  a meeting's action item beats both",
    captureNextStep({ ...steps, meeting: { actionItems: [{ text: "Ship v2", owner: null }] } as never }) === "Ship v2"
  );
  check("  an old snapshot with no keys is fine", captureNextStep({} as never) === null);

  check("short notes pass through, whitespace collapsed", captureExcerpt("  Met   Sarah\n\nat AWS  ") === "Met Sarah at AWS");
  const long = captureExcerpt("word ".repeat(100), 40);
  check("long notes cut on a word boundary with an ellipsis", long.endsWith("…") && long.length <= 41 && !long.includes("wor…"), long);
}

/**
 * Storing photos the way a deployed function does: no `sharp` of its own, the encoder over HTTP.
 * Runs first, because `sharp` cannot be made to go missing once the encoder has loaded it.
 */
async function onVercel(photo: string) {
  const db = await getDb();
  const upload = (...names: string[]) => names.map((filename) => ({ filename, base64: photo }));
  const junk = { filename: "broken.heic", base64: Buffer.from("garbage").toString("base64") };
  const rowCount = async () =>
    (await db.select({ id: capturePhotos.id }).from(capturePhotos).where(eq(capturePhotos.userId, USER))).length;
  const encodeReports = (reports: string[]) => reports.filter((r) => r.startsWith("[orbit:capture.photo-encode]"));
  let kept: Awaited<ReturnType<typeof storeCapturePhotos>> = [];

  console.log("\nThe encoder cannot load sharp");
  setSharp("nowhere");
  await withEnv(ON_VERCEL, () =>
    withEncoderStub({ calls: [], mode: "route" }, async () => {
      const reports = encodeReports(await reportsFrom(async () => {
        kept = await storeCapturePhotos(USER, upload("a.jpg", "b.jpg"));
      }));
      check("nothing is kept, least of all the original with its GPS position", kept.length === 0 && (await rowCount()) === 0);
      check("  and it is reported once, with how many were lost", reports.length === 1 && /"lost":2/.test(reports[0]!), JSON.stringify(reports));
    })
  );
  const local = encodeReports(await reportsFrom(async () => {
    kept = await storeCapturePhotos(USER, upload("a.jpg"));
  }));
  check("off Vercel a broken sharp is reported too", kept.length === 0 && local.length === 1, JSON.stringify(local));

  console.log("\nOn Vercel, where only the encoder has sharp");
  setSharp("encoder");
  await withEnv(ON_VERCEL, async () => {
    const up: EncoderStub = { calls: [], mode: "route" };
    await withEncoderStub(up, async () => {
      const reports = await reportsFrom(async () => {
        kept = await storeCapturePhotos(USER, [...upload("whiteboard.jpg"), junk, ...upload("card.jpg")]);
      });
      check("photos are kept", kept.length === 2, String(kept.length));
      check("  by asking the encoder, once per photo", up.calls.length === 3 && up.calls.every((c) => c.headers.get("authorization") === `Bearer ${ENCODER_SECRET}`));
      check("  a photo that cannot be decoded is skipped quietly", reports.length === 0, JSON.stringify(reports));
      const [row] = await db.select().from(capturePhotos).where(eq(capturePhotos.id, kept[0]!.id));
      const bytes = Buffer.from(row!.inlineData!, "base64");
      const meta = await sharp(bytes).metadata();
      check("  what is stored is a JPEG shrunk to the cap, not cropped", meta.format === "jpeg" && meta.width === CAPTURE_PHOTO_MAX_EDGE && meta.height === 600, `${meta.width}x${meta.height}`);
      check("  its recorded size is the real one", row!.width === meta.width && row!.height === meta.height, `${row!.width}x${row!.height}`);
      check("  with no metadata, so no GPS position", !meta.exif && !bytes.includes("Exif"));
    });

    const flaky: EncoderStub = { calls: [], mode: (call) => (call === 1 ? "500" : "route") };
    await withEncoderStub(flaky, async () => {
      const reports = encodeReports(await reportsFrom(async () => {
        kept = await storeCapturePhotos(USER, upload("lost.jpg", "kept.jpg"));
      }));
      check("one failed call costs one photo, not the rest", kept.length === 1, String(kept.length));
      check("  and is reported", reports.length === 1 && /"lost":1/.test(reports[0]!), JSON.stringify(reports));
    });

    const before = await rowCount();
    for (const mode of ["network", "html"] as const) {
      await withEncoderStub({ calls: [], mode }, async () => {
        const reports = encodeReports(await reportsFrom(async () => {
          kept = await storeCapturePhotos(USER, upload("a.jpg"));
        }));
        check(`encoder ${mode}: not kept, and reported`, kept.length === 0 && reports.length === 1, JSON.stringify(reports));
      });
    }
    check("no failure ever stored a row", (await rowCount()) === before);
  });
  setSharp("everywhere");
  check(
    "the largest photo an upload can carry fits in the encoder's request too",
    CAPTURE_REQUEST_FILE_BYTES < PLATFORM_REQUEST_BODY_MAX_BYTES && CAPTURE_REQUEST_FILE_BYTES <= AVATAR_ENCODE_MAX_INPUT_BYTES
  );
  await purgeCapturePhotosForUser(USER);
}

async function main() {
  pureChecks();
  await reset();
  const db = await getDb();
  const photo = await fixturePhotoBase64();
  check("the fixture photo carries metadata to strip", Boolean((await sharp(Buffer.from(photo, "base64")).metadata()).exif));
  await onVercel(photo);

  console.log("\nEncoding");
  const encoded = await encodeCapturePhoto(Buffer.from(photo, "base64"));
  check("a real photo encodes", encoded !== null);
  const meta = await sharp(encoded!.buf).metadata();
  check("  as JPEG", meta.format === "jpeg");
  check(
    "  shrunk to the long-edge cap, aspect kept",
    encoded!.width === CAPTURE_PHOTO_MAX_EDGE && encoded!.height === 600,
    `${encoded!.width}x${encoded!.height}`
  );
  check("  with its EXIF stripped", !meta.exif, "exif survived the re-encode");
  check("junk bytes are refused, not stored", (await encodeCapturePhoto(Buffer.from("not an image"))) === null);

  console.log("\nUpload → save");
  const stored = await storeCapturePhotos(USER, [
    { filename: "whiteboard.jpg", base64: photo },
    { filename: "broken.heic", base64: Buffer.from("garbage").toString("base64") },
    { filename: "card\u0000.jpg", base64: photo },
  ]);
  check("the two decodable photos are kept, the junk one skipped", stored.length === 2, String(stored.length));
  const rows = await db.select().from(capturePhotos).where(eq(capturePhotos.userId, USER));
  check("  stored inline without a Blob store", rows.every((r) => r.storage === "inline" && r.inlineData && !r.blobUrl));
  check("  unattached until a save claims them", rows.every((r) => r.noteBatchId === null));
  check("  control characters stripped from the file name", rows.some((r) => r.fileName === "card.jpg"));

  // A real save, through the path the action uses, so input_sources is proven end to end.
  const note = "Board review on October 15th.";
  const saved = await saveNoteBatch(USER, {
    sourceText: note,
    sourceHash: hashSourceNote(note),
    anchorIso: "2026-09-01",
    anchorBasis: "upload",
    entryPoint: "capture",
    participants: [],
    commitments: [
      { title: "Board review", description: null, rawDatePhrase: "October 15th", dueDateIso: "2026-10-15", yearInferred: true, personName: null, actionKind: "meet", confidenceScore: 90, sourceExcerpt: note, dateBasis: "absolute", anchorIso: "2026-09-01" },
    ],
    skipped: { relative: 0, unverifiable: 0, past: 0 },
    inputSources: captureSourceKinds(["photos:2"]),
  });
  const savedRow = await db.query.noteBatches.findFirst({ where: eq(noteBatches.id, saved.batchId) });
  check("the batch records how its notes arrived", savedRow?.inputSources.join() === "photo", JSON.stringify(savedRow?.inputSources));

  check(
    "someone else cannot claim these photos",
    (await attachCapturePhotos(OTHER, saved.batchId, stored.map((s) => s.id))) === 0
  );
  check(
    "the owner's save claims both",
    (await attachCapturePhotos(USER, saved.batchId, [...stored.map((s) => s.id), stored[0]!.id])) === 2
  );
  const [otherBatch] = await db
    .insert(noteBatches)
    .values({ userId: USER, sourceHash: "h-other", sourceText: "other", anchorDate: new Date(), result: emptyNoteBatchResult() })
    .returning();
  check(
    "a claimed photo cannot be moved to another capture",
    (await attachCapturePhotos(USER, otherBatch.id, [stored[0]!.id])) === 0
  );
  const listed = await listCapturePhotosForBatches(USER, [saved.batchId]);
  check("photos list in upload order", listed.map((p) => p.id).join() === stored.map((s) => s.id).join());
  check("  and the list never carries the bytes", listed.every((p) => !("inlineData" in p)));
  check("  scoped to the owner", (await listCapturePhotosForBatches(OTHER, [saved.batchId])).length === 0);

  console.log("\nHistory");
  // Thirteen more captures, ten of them in the same instant. Postgres keeps microseconds and
  // a JS Date keeps milliseconds, so a cursor that went through a Date would split this
  // group wrongly and repeat or drop rows at the page boundary.
  const sameInstant = new Date("2026-09-10T12:00:00.123Z");
  await db.insert(noteBatches).values(
    Array.from({ length: 13 }, (_, i) => ({
      userId: USER,
      sourceHash: `h-${i}`,
      sourceText: `Capture number ${i}`,
      anchorDate: sameInstant,
      result: emptyNoteBatchResult(),
      createdAt: i < 10 ? sameInstant : new Date(sameInstant.getTime() - (i + 1) * 60_000),
    }))
  );
  await db.execute(
    sql`UPDATE note_batches SET created_at = created_at + interval '456 microseconds' WHERE user_id = ${USER} AND source_hash LIKE 'h-%' AND created_at = ${sameInstant.toISOString()}::timestamptz AND source_hash IN ('h-0','h-1','h-2','h-3','h-4')`
  );

  // A relationship-engine run batch is not a capture: never listed, never opened as one.
  const [runBatch] = await db
    .insert(noteBatches)
    .values({ userId: USER, sourceHash: "relationship:smoke", sourceText: "Relationship analysis", entryPoint: "relationship", anchorDate: sameInstant, result: emptyNoteBatchResult() })
    .returning();

  const seen: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const page = await listCaptureHistoryFor(USER, { cursor, limit: 4 });
    seen.push(...page.items.map((i) => i.id));
    cursor = page.nextCursor;
    pages += 1;
  } while (cursor && pages < 20);
  const total = 15; // 13 + the saved capture + otherBatch
  check("paging visits every capture exactly once", seen.length === total && new Set(seen).size === total, `${seen.length} seen, ${new Set(seen).size} unique`);
  check("  in four pages of four", pages === 4, String(pages));

  const firstPage = await listCaptureHistoryFor(USER, { limit: 50 });
  const created = firstPage.items.map((i) => Date.parse(i.createdAt));
  check("newest first", created.every((t, i) => i === 0 || created[i - 1]! >= t));
  const withPhotos = firstPage.items.find((i) => i.id === saved.batchId)!;
  check("the photo capture shows its count and thumbnails", withPhotos.photoCount === 2 && withPhotos.thumbnailIds.length === 2);
  check("  and is labelled a photo capture", withPhotos.kinds.includes("photo"));
  check("  titled by its reminder", withPhotos.title === "Board review" && withPhotos.reminderCount === 1);
  check("a pre-label capture with no photo reads as typed notes", firstPage.items.find((i) => i.id === otherBatch.id)!.kinds.join() === "text");
  check("a junk cursor falls back to the first page", (await listCaptureHistoryFor(USER, { cursor: "'; drop table x;--|nope", limit: 50 })).items.length === total);
  check("another user's history is empty", (await listCaptureHistoryFor(OTHER)).items.length === 0);
  check("a relationship run batch is not in the history", !firstPage.items.some((i) => i.id === runBatch!.id) && !seen.includes(runBatch!.id));
  check("  and is not a capture batch", !(await isCaptureBatchFor(USER, runBatch!.id)));
  check("a real capture is a capture batch", await isCaptureBatchFor(USER, otherBatch.id));
  check("  but not someone else's", !(await isCaptureBatchFor(OTHER, otherBatch.id)));

  console.log("\nHistory row details");
  const [ana] = await db.insert(contacts).values({ userId: USER, fullName: "Ana Ruiz" }).returning();
  const [granolaNote] = await db
    .insert(interactions)
    .values({ userId: USER, contactId: ana!.id, source: "granola", aiSummary: "## Recap\n- Talked **pricing**" })
    .returning();
  const granolaResult = emptyNoteBatchResult();
  granolaResult.participants = [{ contactId: ana!.id, interactionId: granolaNote!.id, name: "Ana Ruiz", created: false, duplicate: false }];
  const phoneResult = emptyNoteBatchResult();
  // The same person twice: the count must agree with the deduped name line.
  phoneResult.participants = [1, 2].map(() => ({ contactId: ana!.id, interactionId: null, name: "Ana Ruiz", created: false, duplicate: false }));
  const later = new Date(Date.now() + 60_000);
  const [granolaBatch, phoneBatch] = await db
    .insert(noteBatches)
    .values([
      { userId: USER, sourceHash: "h-granola", sourceText: "Meeting: Pricing sync\n\nbody", anchorDate: later, result: granolaResult, createdAt: later },
      { userId: USER, sourceHash: "h-phone", sourceText: "met ana", anchorDate: later, result: phoneResult, createdAt: later },
    ])
    .returning();
  await db.insert(captureJobs).values({ userId: USER, sourceKind: "phone", noteBatchId: phoneBatch!.id });
  const details = await listCaptureHistoryFor(USER, { limit: 50 });
  const g = details.items.find((i) => i.id === granolaBatch!.id)!;
  check("a batch whose interactions came from Granola reads as Granola", g.method === "granola", g.method);
  check("  titled by its Granola header", g.title === "Pricing sync", String(g.title));
  check("  summarised from the person's interaction, markdown stripped", g.summary === "Talked pricing.", String(g.summary));
  check("  with its attendees", g.names.join() === "Ana Ruiz");
  const ph = details.items.find((i) => i.id === phoneBatch!.id)!;
  check("a batch saved by a phone job reads as phone", ph.method === "phone", ph.method);
  check("  titled by who it was with", ph.title === "Note · Ana Ruiz", String(ph.title));
  check("a job that saved a batch is not also pending", !details.pending.length, JSON.stringify(details.pending));

  console.log("\nUnsaved extractions");
  // What a drive-scan pass leaves: its docs in one drop, read and waiting for review — one
  // of them unreadable. Plus a lone Notion page still being read. None has a note batch yet.
  const drop = crypto.randomUUID();
  const dropAt = Date.now();
  let nth = 0;
  const driveFile = (label: string, status: "ready" | "failed" | "ingesting", people = 0) => ({
    userId: USER,
    // A second apart, in the order they were dropped.
    createdAt: new Date(dropAt + 1000 * nth++),
    sourceKind: "messy" as const,
    status,
    sources: ["cloud:google"],
    batchGroupId: drop,
    sourceLabel: label,
    error: status === "failed" ? "That file is gone or can’t be opened" : null,
    // Only `items` is read for the count.
    result: people ? ({ items: Array.from({ length: people }, () => ({})) } as never) : null,
  });
  const [syncFile, standupFile, goneFile, notionJob] = await db
    .insert(captureJobs)
    .values([
      driveFile("Weekly sync notes", "ready", 2),
      driveFile("Standup", "ready", 1),
      driveFile("Gone doc", "failed"),
      { userId: USER, sourceKind: "messy", status: "queued", sources: ["cloud:notion"], sourceLabel: "Coffee chats" },
      // A lone draft still being typed, and a finished one: neither is waiting on anyone.
      { userId: USER, sourceKind: "messy", status: "ingesting", inputText: "half a thought" },
      { userId: USER, sourceKind: "messy", status: "saved", sources: ["cloud:google"], sourceLabel: "Done doc" },
    ])
    .returning();
  const withPending = await listCaptureHistoryFor(USER, { limit: 2 });
  check("the first page lists the drop and the lone job, nothing else", withPending.pending.length === 2, JSON.stringify(withPending.pending));
  const dropEntry = withPending.pending.find((p) => p.kind === "drop");
  check("  the drop is one entry, read as Drive", dropEntry?.kind === "drop" && dropEntry.id === drop && dropEntry.method === "drive", JSON.stringify(dropEntry));
  if (dropEntry?.kind !== "drop") throw new Error("no drop");
  check(
    "  with a row per file, in the order they came, each with its status",
    dropEntry.files.map((f) => `${f.title}:${f.status}:${f.peopleCount}`).join() === "Weekly sync notes:ready:2,Standup:ready:1,Gone doc:failed:0",
    dropEntry.files.map((f) => `${f.title}:${f.status}:${f.peopleCount}`).join()
  );
  check("  the failed file carries its error and opens itself", dropEntry.files[2]!.error === "That file is gone or can’t be opened" && dropEntry.files[2]!.href === `/capture?job=${goneFile!.id}`);
  check("  the drop opens on a file that was read", dropEntry.href === `/capture?job=${syncFile!.id}` && standupFile!.id !== syncFile!.id);
  const lone = withPending.pending.find((p) => p.kind === "job");
  check("the Notion page reads as Notion, still extracting", lone?.kind === "job" && lone.id === notionJob!.id && lone.method === "notion" && lone.status === "extracting", JSON.stringify(lone));
  // The same kind of drop once folded into one review: still one card, still file by file.
  const [folded] = await db
    .insert(captureJobs)
    .values({
      userId: USER,
      sourceKind: "messy",
      status: "ready",
      sources: ["cloud:microsoft"],
      sourceLabel: "2 notes",
      result: {
        items: [{ noteLabel: "Coffee.docx" }, { noteLabel: "Intro.docx" }, { noteLabel: "Intro.docx" }],
        parts: [crypto.randomUUID(), crypto.randomUUID()],
      } as never,
    })
    .returning();
  const foldedEntry = (await listCaptureHistoryFor(USER, { limit: 2 })).pending.find((p) => p.id === folded!.id);
  check(
    "a folded drop is still one card listing its files",
    foldedEntry?.kind === "drop" && foldedEntry.jobId === folded!.id && foldedEntry.method === "onedrive" &&
      foldedEntry.files.map((f) => `${f.title}:${f.peopleCount}`).join() === "Coffee.docx:1,Intro.docx:2" &&
      foldedEntry.href === `/capture?job=${folded!.id}`,
    JSON.stringify(foldedEntry)
  );
  await db.delete(captureJobs).where(eq(captureJobs.id, folded!.id));
  check("later pages carry no pending rows", (await listCaptureHistoryFor(USER, { cursor: withPending.nextCursor, limit: 2 })).pending.length === 0);
  check("another user sees none of them", (await listCaptureHistoryFor(OTHER)).pending.length === 0);
  check("  no summary to show, so none", ph.summary === null);
  check("  a person listed twice counts once", ph.peopleCount === 1, String(ph.peopleCount));
  check(
    "the results page names a capture the way its row does",
    [
      await captureMethodFor(USER, { id: granolaBatch!.id, result: granolaResult, kinds: ["text"] }),
      await captureMethodFor(USER, { id: phoneBatch!.id, result: phoneResult, kinds: ["text"] }),
      await captureMethodFor(USER, { id: otherBatch.id, result: emptyNoteBatchResult(), kinds: ["text"] }),
    ].join() === "granola,phone,notes"
  );
  check("a typed capture with no job reads as typed notes", details.items.find((i) => i.id === otherBatch.id)!.method === "notes");
  check(
    "a dates-only capture does not repeat its title as the next step",
    details.items.find((i) => i.id === saved.batchId)!.nextSteps === null
  );
  await db.delete(noteBatches).where(inArray(noteBatches.id, [granolaBatch!.id, phoneBatch!.id]));

  console.log("\nDiscard and prune");
  const [abandoned, fresh] = await storeCapturePhotos(USER, [
    { filename: "abandoned.jpg", base64: photo },
    { filename: "fresh.jpg", base64: photo },
  ]);
  const [discardMe] = await storeCapturePhotos(USER, [{ filename: "failed.jpg", base64: photo }]);
  await discardCapturePhotos(USER, [discardMe!.id, stored[0]!.id]);
  const afterDiscard = await db.select({ id: capturePhotos.id }).from(capturePhotos).where(inArray(capturePhotos.id, [discardMe!.id, stored[0]!.id]));
  check("discard removes an unattached photo and never an attached one", afterDiscard.length === 1 && afterDiscard[0]!.id === stored[0]!.id);

  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  await db.update(capturePhotos).set({ createdAt: twoDaysAgo }).where(inArray(capturePhotos.id, [abandoned!.id, stored[0]!.id]));
  const pruned = await pruneUnattachedCapturePhotos();
  const left = new Set(
    (await db.select({ id: capturePhotos.id }).from(capturePhotos).where(eq(capturePhotos.userId, USER))).map((r) => r.id)
  );
  check("the prune removed exactly the stale unattached photo", pruned === 1 && !left.has(abandoned!.id), String(pruned));
  check("  an old photo that belongs to a capture stays", left.has(stored[0]!.id));
  check("  a fresh unattached photo stays (its save may still be coming)", left.has(fresh!.id));

  console.log("\nDelete");
  check("someone else cannot delete a capture", (await deleteNoteBatchForUser(OTHER, saved.batchId)) === false);
  check("  and it is still there", Boolean(await db.query.noteBatches.findFirst({ where: eq(noteBatches.id, saved.batchId) })));
  check("the owner can", (await deleteNoteBatchForUser(USER, saved.batchId)) === true);
  check("  the record is gone", !(await db.query.noteBatches.findFirst({ where: eq(noteBatches.id, saved.batchId) })));
  check(
    "  its photos went with it",
    (await db.select({ id: capturePhotos.id }).from(capturePhotos).where(inArray(capturePhotos.id, stored.map((p) => p.id)))).length === 0
  );
  check("  a photo not yet claimed by any capture stays", left.has(fresh!.id) && Boolean(await db.query.capturePhotos.findFirst({ where: eq(capturePhotos.id, fresh!.id) })));
  const [keptReminder] = await db.select().from(reminders).where(eq(reminders.userId, USER));
  check(
    "  its reminder is dismissed and detached, not deleted (the hash keeps blocking)",
    keptReminder?.status === "dismissed" && keptReminder.noteBatchId === null,
    JSON.stringify({ status: keptReminder?.status, noteBatchId: keptReminder?.noteBatchId })
  );
  check("  the history no longer lists it", !(await listCaptureHistoryFor(USER, { limit: 50 })).items.some((i) => i.id === saved.batchId));
  check("deleting twice is a no-op", (await deleteNoteBatchForUser(USER, saved.batchId)) === false);

  await purgeCapturePhotosForUser(USER);
  check("purge leaves the user no photos", (await db.select({ id: capturePhotos.id }).from(capturePhotos).where(eq(capturePhotos.userId, USER))).length === 0);

  await reset();
  console.log("\nsmoke-capture-history: all checks passed");
}

run(main);
