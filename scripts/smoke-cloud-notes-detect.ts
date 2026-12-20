/**
 * Cloud notes, without a database: which docs read as meeting notes (rules only), turning a
 * .docx and a Teams/Zoom .vtt into text, and the Drive/Graph listing and change calls against
 * canned responses — including the cursor hand-off and the "only follow Graph's own links" guard.
 *
 * Run: npx tsx scripts/smoke-cloud-notes-detect.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import JSZip from "jszip";
import {
  docxToText,
  listChanges,
  listRecentFiles,
  readFileText,
  startChangeCursor,
  vttToText,
} from "../src/lib/cloud-files";
import { classifyNoteDoc } from "../src/lib/cloud-notes/detect";
import { NOTES_TUNING, notesKindQuestion } from "../src/lib/decisions/catalog";
import { NO_ENGINES } from "../src/lib/decisions/engine";
import { decideNoteDocs } from "../src/lib/decisions/notes";
import { scriptedDecider } from "./smoke/scripted-decider";
import { triageName } from "../src/lib/imports/drive-triage";
import { ReauthRequiredError } from "../src/lib/errors";
import type { NotesDetectEvalFixture } from "./lib/eval-ai-fixtures";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

async function main() {
  const fx: NotesDetectEvalFixture = JSON.parse(
    readFileSync(join(process.cwd(), "scripts", "eval-fixtures", "ai-notes-detect-eval.json"), "utf8"),
  );

  console.log("Fixture");
  const ids = fx.docs.map((d) => d.id);
  check("fixture ids are unique", new Set(ids).size === ids.length);
  check("at least 60 docs", fx.docs.length >= 60, String(fx.docs.length));
  check("at least 28 notes and 28 non-notes", fx.docs.filter((d) => d.note).length >= 28 && fx.docs.filter((d) => !d.note).length >= 28);
  check("every probe case is present", Array.from({ length: 14 }, (_, i) => `probe-${String(i + 1).padStart(2, "0")}`).every((id) => ids.includes(id)));
  check("every doc says why", fx.docs.every((d) => d.why.trim().length > 0));

  console.log("\nDetection");
  const v = (name: string, head: string) => classifyNoteDoc({ name, head }).verdict;
  check("Gemini meeting notes", v("Weekly product sync", "Notes by Gemini\nAttendees: Ana, Raj\nSummary…") === "yes");
  check("attendees line, neutral name", v("Q3 thoughts", "Oct 2, 2026\nAttendees: Priya, Marco\nWe talked about…") === "yes");
  check("action items heading", v("Untitled document", "Spoke with Lena about the role.\n\nAction items\n- send deck") === "no");
  check(
    "chat transcript",
    v("export", "[10:02] Priya Shah: hey!\n[10:03] Jason: hi\n[10:05] Priya Shah: are we still on for Friday?\n[10:06] Jason: yes") === "yes",
  );
  check("named 1:1 with a date line", v("1:1 Priya / Jason", "2026-10-01\nShe wants to move to platform.") === "yes");
  check("named like notes, nothing in the text → ask", v("Coffee with Marco", "He grew up in Lisbon and loves cycling.") === "ask");
  check(
    "a maybe named like notes is offered without an engine",
    classifyNoteDoc({ name: "Coffee with Marco", head: "He grew up in Lisbon." }).fallbackOffer === true,
  );
  check("only a date → ask, not offered without an engine", classifyNoteDoc({ name: "Thoughts", head: "Oct 3\nRandom ideas for the garden" }).fallbackOffer === false);
  check("template is ruled out by name", v("Meeting notes template", "Attendees:\nAgenda:") === "no");
  check("résumé is ruled out by name", v("Resume 2026", "Experience\nAcme — Engineer") === "no");
  check("plain essay is never a rules yes", v("Essay draft", "The history of the bicycle begins in 1817.") !== "yes");
  check("empty doc → no", v("Untitled document", "   ") === "no");

  const c = (name: string, head: string) => classifyNoteDoc({ name, head });
  check("FAQ is not a transcript", c("Onboarding FAQ", "Q: How do I log in?\nA: Use SSO.\nQ: Where are files?\nA: In Drive.").verdict !== "yes");
  check("Spanish meeting notes are never a rules no", c("Reunión semanal", "Asistentes: Ana, Raúl\nAna se muda a Madrid. Hablar con Raúl el lunes.").verdict !== "no");
  check("bullets and whitespace are tiny", c("Thoughts", "•\t\n•\t\n  \n").verdict === "no");
  check("a bulleted person note is not tiny", c("Dan", "• Dan from Ramp\n• hiring new grads\n• email him Friday").verdict !== "no");
  check("Untitled with attendees is kept", c("Untitled document", "Attendees: Ana, Raj\nAna wants intros").verdict === "yes");
  check("a Zoom-named transcript is kept on its title", c("GMT20261003-140000_Recording.transcript.vtt", "WEBVTT stuff here today ok").verdict === "yes");
  check("a Chinese note is never a rules no", c("和小王的会面", "今天和小王喝咖啡，他在字节跳动做产品经理。下周给他发邮件跟进。").verdict !== "no");
  {
    // Who-was-there labels that list a study sample or only the writer are not proof.
    const notYes = (label: string, name: string, head: string) => {
      const r = c(name, head);
      check(label, r.verdict !== "yes", JSON.stringify(r));
    };
    notYes("a study sample under Participants is not a rules yes", "Study write-up", "Participants: Undergraduates (N=40)\nMethod: a two-week diary study of sleep and grades.");
    notYes("lab animals under Participants are not a rules yes", "Maze results", "Participants: Mice (n=12)\nEach mouse ran the maze twice a day for a week.");
    notYes("only me under Attendees is not a rules yes", "Garden plan", "Attendees: Me\nPlanning the raised beds and the drip line for spring.");
    notYes("a group under Participants is not a rules yes", "Survey write-up", "Participants: Graduate Students (N=85)\nMeasures: weekly hours, stress and sleep quality.");
    notYes("a lone first name under Present is not a rules yes", "Thursday", "Present: Lena\nWe walked through the quarterly numbers together.");
    const sample = c("Study write-up", "Participants: Undergraduates (N=40)\nMethod: a two-week diary study of sleep and grades.");
    check("a sample size is not Name (Company)", !sample.fallbackOffer, JSON.stringify(sample));
    const yes = (label: string, name: string, head: string) => {
      const r = c(name, head);
      check(label, r.verdict === "yes", JSON.stringify(r));
    };
    yes("Attendees with two names is a rules yes", "Budget sync", "Attendees: Ana, Raj\nAction items:\n- send numbers");
    yes("Attendees with one name is a rules yes", "Q3 thoughts", "Attendees: Lena\nShe wants the beta out in November.");
    yes("Attendees with me and a name is a rules yes", "Q3 thoughts", "Attendees: me, Lena\nShe wants the beta out in November.");
    yes("Participants with two names is a rules yes", "Thesis check-in", "Participants: Prof. Marlowe, Keiko\nDiscussed the thesis timeline and the March deadline.");
    yes("Present with one full name is a rules yes", "Thursday", "Present: Lena Okafor\nWe walked through the quarterly numbers together.");
  }
  {
    // Tiny but not empty: only a neutral or bot name rules it out.
    const weakTiny = c("Coffee with Marco", "Wants intro");
    check("a tiny doc named like notes asks, offered without AI", weakTiny.verdict === "ask" && weakTiny.fallbackOffer, JSON.stringify(weakTiny));
    check("a tiny doc with a strong name is kept", c("Zoom transcript", "Ana: hi").verdict === "yes");
    check("a tiny doc with a neutral name is a no", c("Thoughts", "Buy milk").verdict === "no");
    check("an empty doc is a no whatever its name", c("Meeting notes", "   ").verdict === "no");
  }

  const byId = new Map(fx.docs.map((d) => [d.id, c(d.name, d.head)]));
  for (const id of ["probe-01", "probe-02", "probe-03", "probe-04", "probe-05", "probe-06"]) check(`${id} is no longer a rules yes`, byId.get(id)!.verdict !== "yes", byId.get(id)!.reason);
  for (const id of ["probe-09", "probe-10"]) check(`${id} is a rules yes`, byId.get(id)!.verdict === "yes");
  for (const id of ["probe-11", "probe-14"]) check(`${id} asks, offered without AI`, byId.get(id)!.verdict === "ask" && byId.get(id)!.fallbackOffer);
  for (const id of ["probe-07", "probe-08", "probe-13"]) check(`${id} asks`, byId.get(id)!.verdict === "ask");
  check("probe-12 (template) is a no", byId.get("probe-12")!.verdict === "no");

  const wrongYes = fx.docs.filter((d) => !d.note && byId.get(d.id)!.verdict === "yes");
  const wrongNo = fx.docs.filter((d) => d.note && byId.get(d.id)!.verdict === "no" && triageName(d.name).tier !== "bot");
  check("zero rules yes on non-notes", wrongYes.length === 0, wrongYes.map((d) => d.id).join());
  check("zero rules no on notes (bot-named excluded by rule)", wrongNo.length === 0, wrongNo.map((d) => d.id).join());
  const unclean = [...byId.values()].map((r) => r.reason).filter((r) => !r.trim() || r.endsWith(".") || r.includes("'"));
  check("every reason reads clean", unclean.length === 0, unclean.join(" | "));
  const asks = fx.docs.filter((d) => byId.get(d.id)!.verdict === "ask");
  console.log(`  info ${asks.length}/${fx.docs.length} go to the AI; fallback right on ${asks.filter((d) => byId.get(d.id)!.fallbackOffer === d.note).length}/${asks.length}`);

  console.log("\nReading formats");
  const zip = new JSZip();
  zip.file(
    "word/document.xml",
    `<?xml version="1.0"?><w:document><w:body><w:p><w:r><w:t>Attendees: Ana &amp; Raj</w:t></w:r></w:p><w:p><w:r><w:t>Next</w:t></w:r><w:r><w:tab/><w:t>steps</w:t></w:r></w:p></w:body></w:document>`,
  );
  const docx = await zip.generateAsync({ type: "arraybuffer" });
  const docxText = await docxToText(docx);
  check("docx paragraphs become lines, entities decoded", docxText === "Attendees: Ana & Raj\nNext\tsteps", JSON.stringify(docxText));
  {
    // A .docx is a ZIP, so the transfer cap does not bound what it expands to.
    const bomb = new JSZip();
    for (let i = 0; i < 1_001; i++) bomb.file(`x/${i}.xml`, "x");
    let refused = false;
    try {
      await docxToText(await bomb.generateAsync({ type: "arraybuffer" }));
    } catch {
      refused = true;
    }
    check("a docx with an implausible number of entries is refused", refused);
  }
  {
    let refused = false;
    try {
      await docxToText(new Uint8Array(10 * 1024 * 1024 + 1));
    } catch {
      refused = true;
    }
    check("a docx over the transfer cap is refused before unzipping", refused);
  }
  const vtt = vttToText("WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\n<v Priya Shah>Hello there</v>\n\n2\n00:00:04.000 --> 00:00:05.000\n<v Jason>Hi</v>\n");
  check("vtt keeps speaker: line, drops timings", vtt === "Priya Shah: Hello there\nJason: Hi", JSON.stringify(vtt));

  console.log("\nGoogle Drive calls");
  const seen: string[] = [];
  const google: typeof fetch = async (input) => {
    const url = String(input);
    seen.push(url);
    if (url.includes("/changes/startPageToken")) return Response.json({ startPageToken: "100" });
    if (url.includes("/changes?")) {
      const page = new URL(url).searchParams.get("pageToken");
      if (page === "100") {
        return Response.json({
          nextPageToken: "101",
          changes: [
            { file: { id: "doc-aaaaaaaaaa", name: "Sync notes", mimeType: "application/vnd.google-apps.document", modifiedTime: "2026-10-10T10:00:00Z" } },
            { file: { id: "sheet-aaaaaaaa", name: "Budget", mimeType: "application/vnd.google-apps.spreadsheet" } },
            { removed: true },
          ],
        });
      }
      return Response.json({ newStartPageToken: "102", changes: [] });
    }
    if (url.includes("/files?")) {
      return Response.json({ files: [{ id: "doc-bbbbbbbbbb", name: "1:1 Ana", mimeType: "application/vnd.google-apps.document", modifiedTime: "2026-10-09T10:00:00Z" }] });
    }
    return new Response("nope", { status: 404 });
  };
  const gctx = { token: "t", fetchImpl: google };
  check("start cursor", (await startChangeCursor(gctx, "google")) === "100");
  const page1 = await listChanges(gctx, "google", "100");
  check("changes keep Docs only", page1.files.length === 1 && page1.files[0].id === "doc-aaaaaaaaaa");
  check("a next page is not done", page1.cursor === "101" && !page1.done);
  const page2 = await listChanges(gctx, "google", "101");
  check("the last page hands back the from-now cursor", page2.cursor === "102" && page2.done);
  await listRecentFiles(gctx, "google", { query: "Ana's", since: new Date("2026-09-14T00:00:00Z") });
  const q = new URL(seen.at(-1)!).searchParams.get("q") ?? "";
  check("search quotes the name and bounds the date", q.includes("name contains 'Ana\\'s'") && q.includes("modifiedTime > '2026-09-14"), q);

  const dead: typeof fetch = async () => new Response("", { status: 401 });
  let reauth = false;
  try {
    await listChanges({ token: "t", fetchImpl: dead }, "google", "100");
  } catch (err) {
    reauth = err instanceof ReauthRequiredError;
  }
  check("a 401 is a reconnect, not a crash", reauth);

  console.log("\nOneDrive calls");
  const GRAPH = "https://graph.microsoft.com/v1.0";
  const ms: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("delta?token=latest")) return Response.json({ value: [], "@odata.deltaLink": `${GRAPH}/me/drive/root/delta?token=d1` });
    if (url.includes("token=d1")) {
      return Response.json({
        value: [
          { id: "ITEM!1aaaa", name: "Standup.docx", file: {}, lastModifiedDateTime: "2026-10-10T10:00:00Z", size: 1000 },
          { id: "ITEM!2aaaa", name: "photo.jpg", file: {} },
          { id: "ITEM!3aaaa", name: "Folder", folder: {} },
          { id: "ITEM!4aaaa", name: "Old.docx", file: {}, deleted: {} },
        ],
        "@odata.deltaLink": `${GRAPH}/me/drive/root/delta?token=d2`,
      });
    }
    if (url.includes("/me/drive/recent")) {
      return Response.json({ value: [{ id: "ITEM!5aaaa", name: "Call.txt", file: {}, lastModifiedDateTime: "2026-10-01T10:00:00Z" }] });
    }
    if (url.includes("/content")) return new Response(docx);
    return new Response("nope", { status: 404 });
  };
  const mctx = { token: "t", fetchImpl: ms };
  const mstart = await startChangeCursor(mctx, "microsoft");
  check("delta link as the cursor", mstart.endsWith("token=d1"));
  const mpage = await listChanges(mctx, "microsoft", mstart);
  check("only readable, live files", mpage.files.map((f) => f.id).join() === "ITEM!1aaaa");
  check("the delta link closes the page", mpage.done && mpage.cursor.endsWith("token=d2"));
  let refused = false;
  try {
    await listChanges(mctx, "microsoft", "https://evil.example.com/steal");
  } catch {
    refused = true;
  }
  check("never follows a cursor that is not Graph's", refused);
  const recent = await listRecentFiles(mctx, "microsoft");
  check("recent lists text files", recent.files.length === 1 && recent.files[0].name === "Call.txt");
  const text = await readFileText(mctx, "microsoft", { id: "ITEM!1aaaa", name: "Standup.docx" });
  check("a OneDrive .docx reads as text", text.startsWith("Attendees: Ana & Raj"));

  console.log("The AI question");
  check("the question asks about people the user has met", /people the user has met/.test(notesKindQuestion("d1").instructions));
  check("auto-extract threshold ships off", NOTES_TUNING.act === null);
  check("offer threshold leans toward offering", NOTES_TUNING.offerAtOrAbove === 0.4);
  const none = await decideNoteDocs(NO_ENGINES, [{ name: "Priya", head: "Met Priya" }]);
  check("no engines → rules, no probability", none[0].engine === "rules" && none[0].probability === null);
  const llm = scriptedDecider((t) => (t === "Priya" ? 0.9 : 0.1));
  const got = await decideNoteDocs({ jev: null, llm }, [{ name: "Priya", head: "Met Priya at Stripe" }, { name: "Lasagna", head: "Serves: 6" }]);
  check("the model's probability comes back per doc", got[0].engine === "llm" && got[0].probability === 0.9 && got[1].probability === 0.1, JSON.stringify(got));

  if (failures) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll cloud-notes detection checks passed");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
