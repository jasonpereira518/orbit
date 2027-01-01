/**
 * The cloud-notes scan against PGlite, with Google Drive stubbed: the first pass looks back
 * and flags its finds as backlog (never auto-extracted); later passes follow the change cursor;
 * a doc already filed is never filed twice; a name that rules a doc out never opens it; reads
 * and auto-extracts are capped per pass; a dead grant parks the drive for a day instead of
 * failing the pass; the picker says what stopped a drive in Orbit's words only; the lease stops
 * two runs claiming one drive; and the bell gets one row.
 *
 * Run: npx tsx scripts/smoke-cloud-notes-scan.ts
 */
import "./smoke/_env";

import { and, eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { captureJobs, cloudNoteFiles, cloudNoteSources, gmailConnections, outlookConnections, userSettings } from "../src/db/schema";
import { getCloudNotesState } from "../src/actions/cloud-notes";
import {
  claimDueSources,
  claimStaleSourcesForUser,
  MAX_AUTO_EXTRACT,
  MAX_READS,
  scanSource,
  scanStaleCloudNotesForUser,
  type ScanDeps,
} from "../src/lib/cloud-notes/scan";
import { extractCloudFiles } from "../src/lib/cloud-notes/extract";
import { NO_ENGINES } from "../src/lib/decisions/engine";
import { loadNotificationPanel } from "../src/lib/notification-panel";
import { setErrorSaver, type ErrorToSave } from "../src/lib/user-errors/hook";
import { ensureUserSettings } from "../src/lib/user-settings";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

const USER = "user_cloud_notes_smoke";
const DOC = "application/vnd.google-apps.document";
type Doc = { id: string; name: string; text: string; modified?: string };

/** A fake Drive: the backlog listing, change pages keyed by cursor, and each doc's text. */
function fakeDrive(backlog: Doc[], changes: Record<string, { docs: Doc[]; next: string }>, limited: string[] = []) {
  const texts = new Map<string, string>();
  for (const d of [...backlog, ...Object.values(changes).flatMap((c) => c.docs)]) texts.set(d.id, d.text);
  const exported: string[] = [];
  const file = (d: Doc) => ({ id: d.id, name: d.name, mimeType: DOC, modifiedTime: d.modified ?? "2026-10-10T10:00:00Z" });
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("/changes/startPageToken")) return Response.json({ startPageToken: "s1" });
    if (url.includes("/changes?")) {
      const page = changes[new URL(url).searchParams.get("pageToken") ?? ""];
      return Response.json({ newStartPageToken: page?.next ?? "end", changes: (page?.docs ?? []).map((d) => ({ file: file(d) })) });
    }
    if (url.includes("/export")) {
      const id = decodeURIComponent(url.split("/files/")[1].split("/export")[0]);
      exported.push(id);
      if (limited.includes(id)) return new Response("", { status: 429 });
      return new Response(texts.get(id) ?? "", { status: texts.has(id) ? 200 : 404 });
    }
    if (url.includes("/files?")) return Response.json({ files: backlog.map(file) });
    return new Response("", { status: 404 });
  };
  return { fetchImpl, exported };
}

const NOTES = "Notes by Gemini\nAttendees: Ana, Raj\nAna is moving to platform.";

async function main() {
  const db = await getDb();
  await ensureUserSettings(USER);
  await db.update(userSettings).set({ cloudNotesAutoExtract: 1 }).where(eq(userSettings.userId, USER));
  await db.insert(cloudNoteSources).values({ userId: USER, provider: "google" });

  const started: string[] = [];
  const deps = (fetchImpl: typeof fetch, now: Date): ScanDeps => ({
    now,
    ctxFor: async () => ({ token: "t", fetchImpl }),
    engines: async () => NO_ENGINES,
    startRuns: async (ids) => void started.push(...ids),
  });
  const rows = () => db.select().from(cloudNoteFiles).where(eq(cloudNoteFiles.userId, USER));
  const source = async () =>
    (await db.select().from(cloudNoteSources).where(and(eq(cloudNoteSources.userId, USER), eq(cloudNoteSources.provider, "google"))))[0]!;

  console.log("First pass: the 30-day look-back");
  const pass1 = fakeDrive(
    [
      { id: "doc-sync-aaaa", name: "Weekly sync notes", text: NOTES },
      { id: "doc-numb-aaaa", name: "Q4 numbers", text: "Revenue up 4%." },
      { id: "doc-resu-aaaa", name: "Resume 2026", text: "Experience" },
    ],
    {},
  );
  const t1 = new Date("2026-10-14T10:00:00Z");
  const r1 = await scanSource(USER, "google", deps(pass1.fetchImpl, t1));
  let all = await rows();
  check("the meeting notes are found", r1.found === 1 && all.length === 1 && all[0].fileId === "doc-sync-aaaa");
  check("flagged as backlog", all[0]?.fromBackfill === 1 && all[0]?.status === "found");
  check("the backlog is never auto-extracted", started.length === 0 && all[0]?.captureJobId === null);
  check("a résumé is never opened", !pass1.exported.includes("doc-resu-aaaa"), pass1.exported.join());
  let src = await source();
  check("the cursor is taken before the look-back", src.cursor === "s1" && src.backfilledAt !== null);
  check("due again in 30 minutes", src.nextScanAt.getTime() === t1.getTime() + 30 * 60_000);

  console.log("\nLater pass: the change cursor, and auto-extract");
  const pass2 = fakeDrive([], {
    s1: {
      docs: [
        { id: "doc-sync-aaaa", name: "Weekly sync notes", text: NOTES },
        { id: "doc-gemi-aaaa", name: "Untitled document", text: NOTES },
      ],
      next: "s2",
    },
  });
  const r2 = await scanSource(USER, "google", deps(pass2.fetchImpl, new Date("2026-10-14T10:31:00Z")));
  all = await rows();
  const gem = all.find((r) => r.fileId === "doc-gemi-aaaa");
  check("a doc already filed is not filed again", all.filter((r) => r.fileId === "doc-sync-aaaa").length === 1);
  check("the new doc is found and auto-extracted", r2.found === 1 && r2.autoExtracted === 1 && gem?.status === "queued" && gem.fromBackfill === 0);
  check("…as a capture job that was started", Boolean(gem?.captureJobId) && started.includes(gem!.captureJobId!));
  const [job] = await db.select().from(captureJobs).where(eq(captureJobs.id, gem!.captureJobId!));
  check("the job holds the doc's text, labelled with its name", job?.inputText === NOTES && job.sourceLabel === "Untitled document" && job.status === "queued");
  check("the cursor moves on", (await source()).cursor === "s2");

  console.log("\nCaps");
  const many = Array.from({ length: MAX_READS + 5 }, (_, i) => ({ id: `doc-many-${String(i).padStart(4, "0")}`, name: `Thoughts ${i}`, text: "Nothing here." }));
  const pass3 = fakeDrive([], { s2: { docs: many, next: "s3" } });
  await scanSource(USER, "google", deps(pass3.fetchImpl, new Date("2026-10-14T11:02:00Z")));
  check(`at most ${MAX_READS} docs opened per pass`, pass3.exported.length === MAX_READS, String(pass3.exported.length));

  const burst = Array.from({ length: MAX_AUTO_EXTRACT + 2 }, (_, i) => ({ id: `doc-brst-${String(i).padStart(4, "0")}`, name: `Call ${i}`, text: NOTES }));
  const before = started.length;
  const pass4 = fakeDrive([], { s3: { docs: burst, next: "s4" } });
  const r4 = await scanSource(USER, "google", deps(pass4.fetchImpl, new Date("2026-10-14T11:33:00Z")));
  check(`at most ${MAX_AUTO_EXTRACT} auto-extracts per pass`, r4.autoExtracted === MAX_AUTO_EXTRACT && started.length - before === MAX_AUTO_EXTRACT);
  all = await rows();
  check("the rest wait as found", all.filter((r) => r.fileId.startsWith("doc-brst") && r.status === "found").length === 2);

  console.log("\nThe bell");
  const panel = await loadNotificationPanel(USER, new Date("2026-10-14T12:00:00Z"), { withAlerts: false, cloudNotes: true });
  const row = panel.items.filter((i) => i.kind === "cloud_notes");
  const foundCount = all.filter((r) => r.status === "found").length;
  check("one row for every doc waiting", row.length === 1 && row[0].title.startsWith(`${foundCount} meeting notes found in Google Drive`), row[0]?.title);
  check("the toast feed has the found and the auto-extracted", panel.cloudNotes?.newFound.length === foundCount && panel.cloudNotes.newExtracted.length === 1 + MAX_AUTO_EXTRACT);
  const off = await loadNotificationPanel(USER, new Date(), { withAlerts: false });
  check("no row when the feature is off for the viewer", !off.items.some((i) => i.kind === "cloud_notes") && off.cloudNotes === undefined);

  console.log("\nOpening the app");
  const lastScan = (await source()).lastScanAt!;
  const after = (min: number) => new Date(lastScan.getTime() + min * 60_000);
  check("a drive scanned half an hour ago is left alone", (await claimStaleSourcesForUser(USER, after(30))).length === 0);
  const opened = await claimStaleSourcesForUser(USER, after(61));
  check("an hour away claims the drive", opened.join() === "google");
  check("…once: a second open during the scan claims nothing", (await claimStaleSourcesForUser(USER, after(61.5))).length === 0);
  await db.update(cloudNoteSources).set({ leaseUntil: null }).where(eq(cloudNoteSources.userId, USER));
  const pass5 = fakeDrive([], { s4: { docs: [{ id: "doc-open-aaaa", name: "Intro call", text: NOTES }], next: "s5" } });
  const onOpen = await scanStaleCloudNotesForUser(USER, deps(pass5.fetchImpl, after(90)));
  check("the open scan reads the changes and files the new notes", onOpen.scanned === 1 && onOpen.found === 1);
  check("…and the drive is fresh again", (await source()).lastScanAt?.getTime() === after(90).getTime() && (await source()).cursor === "s5");

  console.log("\nA doc still being written");
  const at = (min: number) => new Date(after(90).getTime() + min * 60_000);
  const live = (modified: number, text: string) => ({ id: "doc-live-aaaa", name: "Call with Priya", text, modified: at(modified).toISOString() });
  const liveRow = async () => (await rows()).find((r) => r.fileId === "doc-live-aaaa");
  const half = fakeDrive([], { s5: { docs: [live(25, NOTES)], next: "s6" } });
  const w1 = await scanSource(USER, "google", deps(half.fetchImpl, at(30)));
  check("it is found, but not extracted half-written", w1.found === 1 && w1.autoExtracted === 0 && (await liveRow())?.status === "found");
  const more = fakeDrive([], { s6: { docs: [live(55, `${NOTES}\nMore to come`)], next: "s7" } });
  const w2 = await scanSource(USER, "google", deps(more.fetchImpl, at(60)));
  check("…nor while the edits keep coming", w2.autoExtracted === 0 && (await liveRow())?.status === "found");
  const FINAL = `${NOTES}\nPriya will send the deck.`;
  const quiet = fakeDrive([live(55, FINAL)], { s7: { docs: [], next: "s8" } });
  const w3 = await scanSource(USER, "google", deps(quiet.fetchImpl, at(90)));
  const done = await liveRow();
  check("once it goes quiet it is extracted", w3.autoExtracted === 1 && done?.status === "queued");
  const [liveJob] = done?.captureJobId ? await db.select().from(captureJobs).where(eq(captureJobs.id, done.captureJobId)) : [];
  check("…with everything that was written", liveJob?.inputText === FINAL, liveJob?.inputText ?? "no job");
  const leftover = (await rows()).filter((r) => r.fileId.startsWith("doc-brst") && r.status === "found").length;
  check("…and docs left waiting by the cap stay waiting", leftover === 2, String(leftover));

  console.log("\nThe drive asks Orbit to slow down");
  const pair = [
    { id: "doc-slow-aaaa", name: "Intro call A", text: NOTES, modified: at(1).toISOString() },
    { id: "doc-slow-bbbb", name: "Intro call B", text: NOTES, modified: at(0).toISOString() },
  ];
  const slow = fakeDrive([], { s8: { docs: pair, next: "s9" } }, ["doc-slow-bbbb"]);
  await scanSource(USER, "google", deps(slow.fetchImpl, at(120)));
  check("what was read is kept", (await rows()).some((r) => r.fileId === "doc-slow-aaaa"));
  check("the place in the drive is held", (await source()).cursor === "s8", (await source()).cursor ?? "null");
  const calm = fakeDrive([], { s8: { docs: pair, next: "s9" } });
  await scanSource(USER, "google", deps(calm.fetchImpl, at(150)));
  check("so the doc it couldn't open is found next time", (await rows()).some((r) => r.fileId === "doc-slow-bbbb") && (await source()).cursor === "s9");

  console.log("\nA doc the drive won't open");
  const saved: ErrorToSave[] = [];
  setErrorSaver((e) => saved.push(e));
  const gone = {
    provider: "google" as const,
    files: [{ id: "doc-gone-aaaa", name: "Intro call C" }, { id: "doc-slow-cccc", name: "Intro call D" }],
    batchGroupId: "batch-gone",
  };
  const ctx = { token: "t", fetchImpl: fakeDrive([], {}, ["doc-slow-cccc"]).fetchImpl };
  const unseen = await extractCloudFiles(USER, gone, { ctx });
  check("is saved for nobody when the scan meets it", saved.length === 0 && unseen.failed.length === 2 && unseen.failed.every((f) => !("ref" in f)));
  const shown = await extractCloudFiles(USER, gone, { ctx, where: "action.cloud-notes.extract" });
  const refused = shown.failed.find((f) => f.fileId === "doc-gone-aaaa");
  check(
    "is saved, with a code, for the person who picked it",
    saved.length === 1 && saved[0].fixable && saved[0].userId === USER && saved[0].code === refused?.ref && saved[0].words === refused?.message,
    JSON.stringify(shown.failed)
  );
  check("a drive asking to slow down is not", shown.failed.some((f) => f.fileId === "doc-slow-cccc" && !f.ref));
  setErrorSaver(null);

  console.log("\nA dead grant");
  const dead: typeof fetch = async () => new Response("", { status: 401 });
  const t5 = new Date("2026-10-14T12:04:00Z");
  const r5 = await scanSource(USER, "google", deps(dead, t5));
  src = await source();
  check("parks the drive instead of failing", r5.found === 0 && Boolean(src.lastError) && src.leaseUntil === null);
  check("for a day", src.nextScanAt.getTime() === t5.getTime() + 24 * 60 * 60_000);
  check("opening the app does not retry a dead grant", (await claimStaleSourcesForUser(USER, new Date("2026-10-14T15:00:00Z"))).length === 0);

  console.log("\nThe lease");
  check("a parked drive is not due", (await claimDueSources(10, new Date("2026-10-14T13:00:00Z"))).length === 0);
  await db.update(cloudNoteSources).set({ nextScanAt: new Date("2026-10-14T12:00:00Z") }).where(eq(cloudNoteSources.userId, USER));
  const claim1 = await claimDueSources(10, new Date("2026-10-14T13:00:00Z"));
  const claim2 = await claimDueSources(10, new Date("2026-10-14T13:00:30Z"));
  check("a due drive is claimed once", claim1.length === 1 && claim2.length === 0);

  console.log("\nWhat the picker says of a drive that stopped");
  // Signed in as the demo user, without the demo people.
  const VIEWER = "demo-user";
  Object.assign(process.env, { NODE_ENV: "development", ORBIT_DEMO_DATA: "off" });
  await ensureUserSettings(VIEWER);
  // Another smoke on the same database may have left some, and must not find these.
  const disconnect = async () => {
    for (const table of [gmailConnections, outlookConnections, cloudNoteSources]) await db.delete(table).where(eq(table.userId, VIEWER));
  };
  await disconnect();
  const connection = { userId: VIEWER, emailAddress: "ada@example.com", accessTokenEncrypted: "x", status: "needs_reauth" as const };
  await db.insert(gmailConnections).values(connection);
  await db.insert(outlookConnections).values(connection);
  const COULDNT_CHECK = "Couldn’t check this drive — will try again";
  for (const [i, provider] of (["google", "microsoft"] as const).entries()) {
    const mine = and(eq(cloudNoteSources.userId, VIEWER), eq(cloudNoteSources.provider, provider));
    await db.insert(cloudNoteSources).values({ userId: VIEWER, provider });
    const stored = async () => (await db.query.cloudNoteSources.findFirst({ where: mine }))!.lastError;
    const shown = async () => (await getCloudNotesState()).drives[i].lastError;

    const answers = (status: number): ScanDeps => deps(async () => new Response("{}", { status }), t5);
    for (const [what, how] of [["an ended sign-in", { now: t5 }], ["a 401", answers(401)], ["a 403", answers(403)]] as const) {
      await scanSource(VIEWER, provider, how);
      const words = await stored();
      check(`${provider}: ${what} says to reconnect`, /reconnect/.test(words ?? "") && (await shown()) === words, `${words} / ${await shown()}`);
    }

    for (const [what, lastError] of [
      ["a provider’s own reply", 'Token refresh rejected: {"error":"invalid_grant","error_description":"AADSTS50173"}'],
      ["a code", `${COULDNT_CHECK} (ref a1b2c3d4)`],
    ]) {
      await db.update(cloudNoteSources).set({ lastError }).where(mine);
      check(`${provider}: ${what} on the row isn’t shown`, (await shown()) === COULDNT_CHECK, String(await shown()));
    }
    await db.update(cloudNoteSources).set({ lastError: null }).where(mine);
    check(`${provider}: nothing when nothing stopped it`, (await shown()) === null);
  }
  await disconnect();

  if (failures) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll cloud-notes scan checks passed");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
