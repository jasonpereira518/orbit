/**
 * Name-and-metadata triage for picked Drive files. Free and instant by design — no model
 * sees anything until the person has chosen — so it only has to be right about the obvious.
 *
 * Run: npx tsx scripts/smoke-drive-triage.ts
 */
import { DRIVE_MIME, triageDriveFile, triageName } from "../src/lib/imports/drive-triage";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

const NOW = new Date("2026-09-21T12:00:00Z");
const RECENT = "2026-08-01T10:00:00Z";
const OLD = "2023-02-01T10:00:00Z";
const doc = (name: string, modifiedTime = RECENT, mimeType: string = DRIVE_MIME.doc) =>
  triageDriveFile({ id: "x", name, mimeType, modifiedTime }, NOW);

const tier = (n: string) => triageName(n).tier;
const strongNames = ["GMT20261003-140000_Recording_1920x1080.mp4", "Notes by Gemini - Oct 3", "Meeting notes: Ana", "Zoom transcript", "GMT20261003-140000_Recording.transcript.vtt", "WhatsApp Chat with Priya", "1:1 Priya / Jason", "Ana — 1:1", "Jason <> Ana intro", "Copy of 1:1 Priya / Jason", "Meeting notes – 2026/10/03 – Notes by Gemini", "Interview transcript - Lena", "Call transcript", "Otter transcript", "Transcript - Teams call", "Meeting in Partner sync-20261005_100312-Meeting Transcript"];
const weakNames = ["DSC-100 Lecture notes", "DSC101 notes", "IMG-3 call notes", "Weekly sync notes", "Biology lecture notes", "☕ Coffee w/ Marco", "Call w/ Sarah (Google recruiter)", "Retro Q3", "Standup", "2026-08-14 call with Stripe", "Interview debrief — Lena Okafor", "Q3/Q4 goals",
  // OneDrive names keep their extension; it is stripped before the weak list.
  "Coffee w/ Marco.docx", "Copy of Coffee w/ Marco",
  // R13: a transcript not tied to a meeting or call, and a bare .vtt, are only weak.
  "Lecture 5 transcript", "Podcast transcript ep 12", "Unofficial transcript", "Lecture 5.vtt",
  // R12: a notes-like title outranks résumé / CV; "with" + a name is weak.
  "Resume review with Prof. Kim", "CV feedback call w/ Priya", "Coffee chat about my resume - Dan", "Document review with Lena",
  // A hyphenated 1-1 (a page range is a harmless pre-tick).
  "1-1 with Priya", "Priya 1-1", "1-1", "Pages 1-1 draft",
  // R14: a title that is only a date.
  "2026-10-03", "2026-10-03.docx", "10/03/2026", "Oct 3", "Oct 3, 2026", "Oct 3.docx", "Fri, Oct 3", "2026-10-03 14:00"];
const negativeNames = ["Resume 2026", "Résumé 2026", "CV 2026", "Meeting notes template", "1:1 notes template", "Invoice #221", "Receipt - Uber", "Cover letter and resume.docx"];
const botNames = ["Untitled document", "Untitled presentation", "Copy of Untitled", "Document1", "New document (3)", "IMG_4021", "DSC_0042.JPG", "PXL_20261003_141522", "Scan 3 Oct 2026", "export_20261003_1432", "3f2a9c1e-7b4d-4e8a-9f1c-2d3e4f5a6b7c", "Recording 12", "12345", "___",
  "Document1.docx", "Untitled.docx", "New document (3).docx", "Document", "Document.docx", "New Microsoft Word Document", "New Microsoft Word Document.docx", "New Text Document.txt", "3f2a9c1e-7b4d-4e8a-9f1c-2d3e4f5a6b7c.txt", ".docx", "Copy of Document1"];
const neutralNames = ["Otter habitat", "Fireflies essay", "Bake 20 minutes", "Priya", "Career fair", "Q4 budget", "Product roadmap", "Spec review", "Pitch deck", "Document review", "Hackathon project", "Working with python"];
for (const [t, names] of [["strong", strongNames], ["weak", weakNames], ["negative", negativeNames], ["bot", botNames], ["neutral", neutralNames]] as const) {
  for (const n of names) check(`${t}: ${n}`, tier(n) === t, tier(n));
}

const likely = [
  "1:1 Priya / Jason",
  "Coffee w/ Marco.docx",
  "2026-10-03",
  "Weekly sync notes",
  "Coffee with Marco",
  "Interview debrief — Lena Okafor",
  "2026-08-14 call with Stripe",
  "Standup",
  "Jason <> Ana intro",
  "Retro Q3",
];
for (const name of likely) check(`likely: ${name}`, doc(name).likely, doc(name).why);

const unlikely = [
  "Resume 2026",
  "Meeting notes template",
  "Q4 budget",
  "Product roadmap",
  "Pitch deck",
  "PRD: onboarding",
  "Invoice #221",
  "Document1.docx",
  "CV 2026",
];
for (const name of unlikely) check(`not likely: ${name}`, !doc(name).likely, doc(name).why);

check("1-1-2026 is not a 1:1", triageName("1-1-2026").why !== triageName("1-1 with Priya").why, triageName("1-1-2026").why);
check("a dated scan stays bot", tier("Scan 3 Oct 2026") === "bot");
check("Zoom names keep their strong marker with an extension", triageName("GMT20261003-140000_Recording.transcript.vtt").tier === "strong");
check("untitled is not pre-picked", !doc("Untitled document").likely);
check("untitled says why", /auto-generated/i.test(doc("Untitled document").why));
check("a negative word beats a positive one", !doc("1:1 notes template").likely);
check("an old notes doc is still likely", doc("Weekly sync notes", OLD).likely);
check("a plain name that's recent is not pre-picked", !doc("Thoughts", RECENT).likely);
check("slides named like a meeting are likely", doc("Team sync", RECENT, DRIVE_MIME.slides).likely);
for (const name of [...likely, ...unlikely, ...strongNames, ...weakNames, ...negativeNames, ...botNames, ...neutralNames]) {
  const why = doc(name).why;
  check(`why reads clean: ${name}`, why.length > 0 && !why.endsWith(".") && !/'/.test(why), why);
}

if (failures) {
  console.error(`smoke-drive-triage: ${failures} failed`);
  process.exit(1);
}
console.log("smoke-drive-triage: all checks passed");
process.exit(0);
