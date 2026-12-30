/**
 * The import and capture Server Actions check their arguments' shape before anything runs
 * (batch 2 of the action input-validation plan). Schemas:
 *   - `src/lib/imports/action-input.ts`       imports.ts (about-you, calendar, history)
 *   - `src/lib/capture/action-input.ts`       capture.ts (media, parse, confirm)
 *   - `src/lib/capture/job-input.ts`          capture-jobs.ts `recordCaptureDecision`
 *   - `src/lib/chat-import-input.ts`          chat-imports.ts (preview, append)
 *   - `src/lib/imports/linkedin-connections-staging.ts` (match, append)
 *   - `src/lib/linkedin-export-store.ts`      linkedin-export-files.ts (append, start)
 *
 * For each of the fourteen actions: a well-formed call still gets past the boundary (the
 * positive control, so a refusal below means the input was judged and not that the action
 * refuses everything), and malformed ones (an extra key, a wrong type, an oversized value or
 * list, a bad date) are refused with the generic `INVALID_INPUT_MESSAGE`, change no rows, and
 * are not reported as a fault. The AI parse (`parseBulkCaptureNotes`) has malformed cases only.
 *
 * Several positive controls stop at the library's own answer rather than a write: the chat
 * actions are behind a coming-soon surface ("Chat imports aren't available yet"), and the
 * staging actions are pointed at an import that does not exist. That answer is not the
 * generic one, which is what shows the input got past the boundary.
 *
 * The two controls that start background work (saving a capture, starting a calendar import)
 * run last, so their `after()` work cannot land inside another check's snapshot.
 *
 * Runs as `demo-user` (no Clerk keys), the same way `smoke-action-malformed-input.ts` does.
 *
 * Run: npx tsx scripts/smoke-action-input-imports-capture.ts
 */
import "./smoke/_env";

process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import { createRequire } from "node:module";
import { asc, eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { captureJobs, contacts, importFiles, importJobRows, imports, noteBatches, userSettings } from "../src/db/schema";
import { INVALID_INPUT_MESSAGE } from "../src/lib/action";
import { noteParseSchema } from "../src/lib/ai";
import { hashSourceNote } from "../src/lib/suggested-reminder-utils";
import {
  applyLinkedInYou,
  confirmCalendarImport,
  listImports,
  previewCalendarImport,
  previewLinkedInYou,
} from "../src/actions/imports";
import { confirmBulkCapture, ingestCaptureMedia, parseBulkCaptureNotes } from "../src/actions/capture";
import { recordCaptureDecision } from "../src/actions/capture-jobs";
import { appendChatRows, previewChatConversations } from "../src/actions/chat-imports";
import { appendLinkedInConnections, matchLinkedInConnections } from "../src/actions/linkedin-connections";
import { appendLinkedInExportFiles, startLinkedInExport } from "../src/actions/linkedin-export-files";

// `after()` only works inside a request; collect its callbacks so the last two controls can
// wait for them. The real module object (not an ESM namespace): the app reads it at call time.
const pending: Promise<unknown>[] = [];
(createRequire(__filename)("next/server") as { after: (fn: () => unknown) => void }).after = (fn) => {
  pending.push(Promise.resolve(typeof fn === "function" ? fn() : fn).catch(() => {}));
};
(createRequire(__filename)("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};

const USER = "demo-user";
let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) return void console.log(`  ok   ${label}`);
  failures++;
  console.log(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail).slice(0, 600)}`}`);
}

// A fault report is a console.error line; collect them per call. Input refusals are warnings.
const realError = console.error;
const realWarn = console.warn;
let faults: string[] = [];
console.error = (...args: unknown[]) => {
  faults.push(String(args[0]));
};
console.warn = () => {};

/** Everything these actions could change for this user, as one comparable string. */
async function state() {
  const db = await getDb();
  const [c, i, r, f, j, n, s] = await Promise.all([
    db.select({ id: contacts.id }).from(contacts).where(eq(contacts.userId, USER)).orderBy(asc(contacts.id)),
    db
      .select({ id: imports.id, status: imports.status, totalRows: imports.totalRows })
      .from(imports)
      .where(eq(imports.userId, USER))
      .orderBy(asc(imports.id)),
    db.select({ id: importJobRows.id }).from(importJobRows).where(eq(importJobRows.userId, USER)),
    db.select({ path: importFiles.path }).from(importFiles).where(eq(importFiles.userId, USER)),
    db
      .select({ id: captureJobs.id, decisions: captureJobs.decisions })
      .from(captureJobs)
      .where(eq(captureJobs.userId, USER))
      .orderBy(asc(captureJobs.id)),
    db.select({ id: noteBatches.id }).from(noteBatches).where(eq(noteBatches.userId, USER)),
    db
      .select({ career: userSettings.careerProfile })
      .from(userSettings)
      .where(eq(userSettings.userId, USER)),
  ]);
  return JSON.stringify({ c, i, r: r.length, f, j, n: n.length, s });
}

type Outcome = { threw?: unknown; value?: unknown };
async function attempt(call: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { value: await call() };
  } catch (threw) {
    return { threw };
  }
}

const isInvalidThrow = (o: Outcome) => o.threw instanceof Error && o.threw.message === INVALID_INPUT_MESSAGE;
const isInvalidResult = (o: Outcome) => {
  const v = o.value as { ok?: boolean; error?: string } | undefined;
  return o.threw === undefined && v?.ok === false && v.error === INVALID_INPUT_MESSAGE;
};
const isInvalidRefusal = (o: Outcome) =>
  o.threw === undefined && (o.value as { error?: string } | undefined)?.error === INVALID_INPUT_MESSAGE;

const CONVENTION = {
  throws: { test: isInvalidThrow, says: `throws "${INVALID_INPUT_MESSAGE}"` },
  result: { test: isInvalidResult, says: `returns { ok: false, error: "${INVALID_INPUT_MESSAGE}" }` },
  refusal: { test: isInvalidRefusal, says: `returns { error: "${INVALID_INPUT_MESSAGE}" }` },
} as const;

/** One malformed call: refused per the action's convention, writes nothing, reports nothing. */
async function malformed(label: string, convention: keyof typeof CONVENTION, call: () => Promise<unknown>) {
  const before = await state();
  faults = [];
  const outcome = await attempt(call);
  const after = await state();
  const { test, says } = CONVENTION[convention];
  check(`${label}: ${says}`, test(outcome), {
    threw: outcome.threw instanceof Error ? outcome.threw.message : outcome.threw,
    value: outcome.value,
  });
  check(`${label}: changes no rows`, before === after);
  check(`${label}: is not reported as a fault`, faults.length === 0, faults);
}

/** A well-formed call that must get past the boundary: no generic refusal, thrown or returned. */
async function passes(label: string, call: () => Promise<unknown>, accept: (value: unknown) => boolean) {
  const o = await attempt(call);
  const generic = isInvalidThrow(o) || isInvalidResult(o) || isInvalidRefusal(o);
  check(`${label}: well-formed input gets past the boundary`, !generic && o.threw === undefined && accept(o.value), {
    threw: o.threw instanceof Error ? o.threw.message : o.threw,
    value: o.value,
  });
}

const huge = (n: number) => "x".repeat(n);
const errorOf = (v: unknown) => (v as { error?: string } | undefined)?.error;
/** An import id that is well-formed but belongs to nobody. */
const NO_IMPORT = "00000000-0000-4000-8000-000000000000";

const ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:smoke-1",
  "SUMMARY:Coffee with Ada",
  `DTSTART:${new Date(Date.now() - 3 * 86_400_000).toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`,
  `DTEND:${new Date(Date.now() - 3 * 86_400_000 + 3_600_000).toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`,
  "ATTENDEE;CN=Ada Lovelace:mailto:ada@example.com",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

async function main() {
  const db = await getDb();

  // ── listImports ──
  await passes("listImports", () => listImports({ limit: 5, importTypes: ["linkedin"] }), Array.isArray);
  await passes("listImports()", () => listImports(), Array.isArray);
  await malformed("listImports(extra key)", "throws", () => listImports({ limit: 5, userId: "someone-else" } as never));
  await malformed("listImports(limit: string)", "throws", () => listImports({ limit: "5" } as never));
  await malformed("listImports(importTypes: 1,000 entries)", "throws", () =>
    listImports({ importTypes: Array.from({ length: 1_000 }, () => "linkedin") }));

  // ── previewCalendarImport ──
  await passes(
    "previewCalendarImport",
    () => previewCalendarImport({ kind: "ics", text: ICS }),
    (v) => typeof (v as { windowedEvents?: unknown }).windowedEvents === "number",
  );
  await malformed("previewCalendarImport(extra key)", "throws", () =>
    previewCalendarImport({ kind: "ics", text: ICS, createFollowUps: true } as never));
  await malformed("previewCalendarImport(kind: unknown)", "throws", () =>
    previewCalendarImport({ kind: "vcf", text: ICS } as never));
  await malformed("previewCalendarImport(text: number)", "throws", () =>
    previewCalendarImport({ kind: "ics", text: 5 } as never));
  await malformed("previewCalendarImport(text: 11M characters)", "throws", () =>
    previewCalendarImport({ kind: "ics", text: huge(11_000_000) }));
  {
    // Between the import cap and the boundary's ceiling, the import's own message still answers.
    const o = await attempt(() => previewCalendarImport({ kind: "ics", text: huge(5_000_001) }));
    check(
      "previewCalendarImport(text just over 5M): still the import's own 'too large' message",
      o.threw instanceof Error && /too large/.test(o.threw.message),
      o.threw instanceof Error ? o.threw.message : o.value,
    );
  }

  // ── confirmCalendarImport (malformed here; its control runs last) ──
  await malformed("confirmCalendarImport(extra key)", "throws", () =>
    confirmCalendarImport({ kind: "ics", text: ICS, fileName: "cal.ics", importId: NO_IMPORT } as never));
  await malformed("confirmCalendarImport(fileName missing)", "throws", () =>
    confirmCalendarImport({ kind: "ics", text: ICS } as never));
  await malformed("confirmCalendarImport(createFollowUps: string)", "throws", () =>
    confirmCalendarImport({ kind: "ics", text: ICS, fileName: "cal.ics", createFollowUps: "yes" } as never));

  // ── applyLinkedInYou ──
  const skills = "Name\nTypeScript\nPostgres\n";
  const preview = (await previewLinkedInYou("linkedin_skills", skills)) as { fields?: Array<{ key: string }> };
  const offered = (preview.fields ?? []).map((f) => f.key);
  await passes(
    "applyLinkedInYou",
    () => applyLinkedInYou({ target: "linkedin_skills", text: skills, keys: offered }),
    (v) => typeof (v as { message?: unknown }).message === "string",
  );
  await malformed("applyLinkedInYou(extra key)", "refusal", () =>
    applyLinkedInYou({ target: "linkedin_skills", text: skills, keys: offered, history: true } as never));
  await malformed("applyLinkedInYou(target: unknown)", "refusal", () =>
    applyLinkedInYou({ target: "linkedin_connections", text: skills, keys: offered } as never));
  await malformed("applyLinkedInYou(keys: string)", "refusal", () =>
    applyLinkedInYou({ target: "linkedin_skills", text: skills, keys: "skills" } as never));
  await malformed("applyLinkedInYou(keys: 1,000 entries)", "refusal", () =>
    applyLinkedInYou({ target: "linkedin_skills", text: skills, keys: Array.from({ length: 1_000 }, () => "skills") }));

  // ── ingestCaptureMedia ──
  await passes(
    "ingestCaptureMedia(text only)",
    () => ingestCaptureMedia({ text: "Coffee with Ada about the engine." }),
    (v) => (v as { ok?: boolean }).ok === true,
  );
  await malformed("ingestCaptureMedia(extra key)", "result", () =>
    ingestCaptureMedia({ text: "notes", hints: {} } as never));
  await malformed("ingestCaptureMedia(files: not a list)", "result", () =>
    ingestCaptureMedia({ files: { filename: "a.png" } } as never));
  await malformed("ingestCaptureMedia(file: extra key)", "result", () =>
    ingestCaptureMedia({ files: [{ filename: "a.png", mimeType: "image/png", base64: "", url: "x" }] } as never));
  await malformed("ingestCaptureMedia(files: 1,000 entries)", "result", () =>
    ingestCaptureMedia({ files: Array.from({ length: 1_000 }, () => ({ filename: "a.png", mimeType: "image/png", base64: "" })) }));

  // ── parseBulkCaptureNotes (an AI call: malformed cases only) ──
  await malformed("parseBulkCaptureNotes(notes: number)", "result", () => parseBulkCaptureNotes(5 as never));
  await malformed("parseBulkCaptureNotes(hints: extra key)", "result", () =>
    parseBulkCaptureNotes("notes", { eventDate: null, background: true } as never));
  await malformed("parseBulkCaptureNotes(hints.seedPeople: string)", "result", () =>
    parseBulkCaptureNotes("notes", { seedPeople: "Ada" } as never));
  await malformed("parseBulkCaptureNotes(opts: extra key)", "result", () =>
    parseBulkCaptureNotes("notes", null, { engines: {} } as never));
  await malformed("parseBulkCaptureNotes(notes: 6M characters)", "result", () => parseBulkCaptureNotes(huge(6_000_000)));

  // ── recordCaptureDecision ──
  const decision = {
    decision: "accept" as const,
    index: 0,
    mergeContactId: null,
    relationshipScore: 3,
    tagNames: ["robotics"],
    edits: { name: "Ada Lovelace" },
    decidedAt: new Date().toISOString(),
  };
  {
    const o = await attempt(() => recordCaptureDecision(NO_IMPORT, "person-0", decision));
    check(
      "recordCaptureDecision: a well-formed card reaches the job lookup ('no longer open')",
      o.threw === undefined && /no longer open/.test(errorOf(o.value) ?? ""),
      o.value,
    );
    const pendingCard = await attempt(() => recordCaptureDecision(NO_IMPORT, "person-0", { ...decision, decision: null }));
    check(
      "recordCaptureDecision: a pending card (decision: null) reaches the job lookup too",
      /no longer open/.test(errorOf(pendingCard.value) ?? ""),
      pendingCard.value,
    );
  }
  await malformed("recordCaptureDecision(extra key)", "result", () =>
    recordCaptureDecision(NO_IMPORT, "person-0", { ...decision, payload: huge(10) } as never));
  await malformed("recordCaptureDecision(decision: unknown verdict)", "result", () =>
    recordCaptureDecision(NO_IMPORT, "person-0", { ...decision, decision: "merge" } as never));
  await malformed("recordCaptureDecision(edits: 1 MB)", "result", () =>
    recordCaptureDecision(NO_IMPORT, "person-0", { ...decision, edits: { notes: huge(1_000_000) } } as never));
  await malformed("recordCaptureDecision(jobId: object)", "result", () =>
    recordCaptureDecision({ id: NO_IMPORT } as never, "person-0", decision));

  // ── previewChatConversations ──
  const conv = {
    key: "chat-1",
    source: "whatsapp" as const,
    title: "Ada Lovelace",
    isGroup: false,
    participants: [{ key: "Ada", displayName: "Ada", phoneE164: null, email: null }],
    messageCount: 3,
    chars: 120,
    firstAt: new Date(Date.now() - 86_400_000).toISOString(),
    lastAt: new Date().toISOString(),
  };
  {
    const o = await attempt(() => previewChatConversations([conv]));
    check(
      "previewChatConversations: well-formed input reaches the feature gate",
      o.threw === undefined && /aren.t available yet/.test(errorOf(o.value) ?? ""),
      o.value,
    );
  }
  await malformed("previewChatConversations(extra key)", "refusal", () =>
    previewChatConversations([{ ...conv, resolvedContactId: NO_IMPORT }] as never));
  await malformed("previewChatConversations(source: unknown)", "refusal", () =>
    previewChatConversations([{ ...conv, source: "telegram" }] as never));
  await malformed("previewChatConversations(6,000 conversations)", "refusal", () =>
    previewChatConversations(Array.from({ length: 6_000 }, () => conv)));

  // ── appendChatRows ──
  const row = {
    kind: "chat_conversation" as const,
    source: "whatsapp" as const,
    conversationKey: "chat-1",
    isGroup: false,
    title: "Ada Lovelace",
    participant: { key: "Ada", displayName: "Ada", phoneE164: null, email: null },
    createIfUnmatched: true,
    sessions: [
      {
        startAt: conv.firstAt,
        endAt: conv.lastAt,
        messageCount: 3,
        direction: "in" as const,
        transcript: "Ada: hello",
      },
    ],
  };
  {
    const o = await attempt(() => appendChatRows(NO_IMPORT, 0, [row]));
    check(
      "appendChatRows: well-formed rows reach the feature gate",
      o.threw === undefined && /aren.t available yet/.test(errorOf(o.value) ?? ""),
      o.value,
    );
  }
  await malformed("appendChatRows(row: extra key)", "refusal", () => appendChatRows(NO_IMPORT, 0, [{ ...row, userId: USER }]));
  await malformed("appendChatRows(session: bad date)", "refusal", () =>
    appendChatRows(NO_IMPORT, 0, [{ ...row, sessions: [{ ...row.sessions[0], startAt: "yesterday-ish" }] }]));
  await malformed("appendChatRows(empty chunk)", "refusal", () => appendChatRows(NO_IMPORT, 0, []));
  await malformed("appendChatRows(201 rows)", "refusal", () =>
    appendChatRows(NO_IMPORT, 0, Array.from({ length: 201 }, () => row)));

  // ── matchLinkedInConnections ──
  const matchRow = { index: 0, fullName: "Ada Lovelace", email: "", url: "", company: "Analytical", position: "Engineer" };
  await passes("matchLinkedInConnections", () => matchLinkedInConnections([matchRow]), (v) =>
    Array.isArray((v as { matches?: unknown }).matches));
  await malformed("matchLinkedInConnections(extra key)", "refusal", () =>
    matchLinkedInConnections([{ ...matchRow, contactId: NO_IMPORT }]));
  await malformed("matchLinkedInConnections(index: string)", "refusal", () =>
    matchLinkedInConnections([{ ...matchRow, index: "0" }]));
  await malformed("matchLinkedInConnections(not a list)", "refusal", () => matchLinkedInConnections(matchRow));

  // ── appendLinkedInConnections ──
  const stagedRow = {
    index: 0,
    firstName: "Ada",
    lastName: "Lovelace",
    email: "",
    company: "Analytical",
    position: "Engineer",
    connectedOn: "01 Jan 2024",
    url: "",
  };
  {
    const o = await attempt(() => appendLinkedInConnections(NO_IMPORT, 0, [stagedRow]));
    const error = errorOf(o.value);
    check(
      "appendLinkedInConnections: well-formed rows reach the staging import (its own refusal)",
      o.threw === undefined && typeof error === "string" && error !== INVALID_INPUT_MESSAGE,
      o.value,
    );
  }
  await malformed("appendLinkedInConnections(extra key)", "refusal", () =>
    appendLinkedInConnections(NO_IMPORT, 0, [{ ...stagedRow, resolvedContactId: NO_IMPORT }]));
  await malformed("appendLinkedInConnections(company: 600 characters)", "refusal", () =>
    appendLinkedInConnections(NO_IMPORT, 0, [{ ...stagedRow, company: huge(600) }]));
  await malformed("appendLinkedInConnections(empty chunk)", "refusal", () => appendLinkedInConnections(NO_IMPORT, 0, []));

  // ── appendLinkedInExportFiles / startLinkedInExport ──
  const file = { path: "Connections.csv", byteSize: 12, gz: "H4sIAAAAAAAAA0tMSgYA" };
  {
    const o = await attempt(() => appendLinkedInExportFiles(NO_IMPORT, [file]));
    const error = errorOf(o.value);
    check(
      "appendLinkedInExportFiles: well-formed files reach the export lookup (its own refusal)",
      o.threw === undefined && typeof error === "string" && error !== INVALID_INPUT_MESSAGE,
      o.value,
    );
  }
  await malformed("appendLinkedInExportFiles(extra key)", "refusal", () =>
    appendLinkedInExportFiles(NO_IMPORT, [{ ...file, role: "parsed" }] as never));
  await malformed("appendLinkedInExportFiles(gz: number)", "refusal", () =>
    appendLinkedInExportFiles(NO_IMPORT, [{ ...file, gz: 5 }] as never));
  await malformed("appendLinkedInExportFiles(300 files)", "refusal", () =>
    appendLinkedInExportFiles(NO_IMPORT, Array.from({ length: 300 }, () => file)));
  {
    const o = await attempt(() => startLinkedInExport(NO_IMPORT, { tooLarge: 0, private: 1 }));
    const error = errorOf(o.value);
    check(
      "startLinkedInExport: well-formed counts reach the export lookup (its own refusal)",
      o.threw === undefined && typeof error === "string" && error !== INVALID_INPUT_MESSAGE,
      o.value,
    );
  }
  await malformed("startLinkedInExport(extra key)", "refusal", () =>
    startLinkedInExport(NO_IMPORT, { tooLarge: 0, private: 0, rows: 5 } as never));
  await malformed("startLinkedInExport(tooLarge: string)", "refusal", () =>
    startLinkedInExport(NO_IMPORT, { tooLarge: "0", private: 0 } as never));

  // ── confirmBulkCapture ──
  const sourceText = "Met Ada Lovelace at the robotics meetup. She is building a difference engine.";
  // What the parse produces for one person, as the review sends it back.
  const parsed = noteParseSchema.parse({
    name: "Ada Lovelace",
    company: "Analytical Engines",
    role: "Founder",
    presence: "participant",
    met_at: "the robotics meetup",
    topics: ["robotics"],
    summary: "Building a difference engine.",
    relationship_score_suggestion: 3,
    confidence: 0.9,
  });
  const items = [
    {
      notes: sourceText,
      parsed,
      mergeContactId: null,
      createReminder: false,
      relationshipScore: 3,
      closenessChosen: false,
      tagNames: ["robotics"],
      followUpDays: 30,
      interactionDate: null,
      interactionType: "meeting",
    },
  ];
  const batch = {
    sourceHash: hashSourceNote(sourceText),
    sourceText,
    anchorIso: new Date().toISOString(),
    anchorBasis: "note" as const,
    entryPoint: "capture" as const,
    seedContactId: null,
    commitments: [],
    mentions: [],
    skipped: { relative: 0, unverifiable: 0, past: 0 },
    photoIds: [],
    sources: ["text"],
    meeting: null,
  };
  // The server-only participant options the review UI never sends (the H-01 shape).
  for (const [key, value] of [
    ["fillOnly", true],
    ["externalIdBase", "granola:forged"],
    ["interactionSource", "granola"],
    ["opportunities", [{ kind: "job", label: "Forged", direction: null, sourceExcerpt: "", rawDatePhrase: null, confidenceScore: 1 }]],
    ["cadenceDays", 1],
    ["webResearchKey", "forged"],
  ] as const) {
    await malformed(`confirmBulkCapture(participant.${key})`, "throws", () =>
      confirmBulkCapture([{ ...items[0], [key]: value }] as never, batch));
  }
  await malformed("confirmBulkCapture(parsed: not a parsed note)", "throws", () =>
    confirmBulkCapture([{ ...items[0], parsed: { name: 5 } }] as never, batch));
  await malformed("confirmBulkCapture(parsed: 300 KB)", "throws", () =>
    confirmBulkCapture([{ ...items[0], parsed: { ...parsed, summary: huge(300_000) } }] as never, batch));
  await malformed("confirmBulkCapture(batch: extra key)", "throws", () =>
    confirmBulkCapture(items as never, { ...batch, inputSources: ["api"] } as never));
  await malformed("confirmBulkCapture(anchorBasis: unknown)", "throws", () =>
    confirmBulkCapture(items as never, { ...batch, anchorBasis: "model" } as never));
  await malformed("confirmBulkCapture(commitment: bad actionKind)", "throws", () =>
    confirmBulkCapture(items as never, {
      ...batch,
      commitments: [
        {
          title: "Send the deck",
          description: null,
          rawDatePhrase: "Friday",
          dueDateIso: "2030-01-04",
          yearInferred: false,
          personName: "Ada Lovelace",
          actionKind: "launch",
          confidenceScore: 0.9,
          sourceExcerpt: "send the deck Friday",
          dateBasis: "relative",
          anchorIso: batch.anchorIso,
        },
      ],
    } as never));
  await malformed("confirmBulkCapture(items: 600)", "throws", () =>
    confirmBulkCapture(Array.from({ length: 600 }, () => items[0]) as never, batch));

  // ── The two controls that start background work: last. ──
  {
    const o = await attempt(() => confirmBulkCapture(items as never, batch));
    const v = o.value as { batchId?: string; created?: number } | undefined;
    check("confirmBulkCapture: a reviewed person still saves (created 1)", o.threw === undefined && v?.created === 1, {
      threw: o.threw instanceof Error ? o.threw.message : o.threw,
      value: v,
    });
    const saved = await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.fullName, "Ada Lovelace"));
    check("confirmBulkCapture: the contact is there", saved.length >= 1);
  }
  {
    const o = await attempt(() => confirmCalendarImport({ kind: "ics", text: ICS, fileName: "cal.ics", createFollowUps: false }));
    const v = o.value as { importId?: string } | undefined;
    check("confirmCalendarImport: a calendar file still starts an import", o.threw === undefined && typeof v?.importId === "string", {
      threw: o.threw instanceof Error ? o.threw.message : o.threw,
      value: v,
    });
  }
  await Promise.allSettled(pending);

  console.error = realError;
  console.warn = realWarn;
  if (failures) {
    console.log(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll import/capture action-input checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error = realError;
  console.error(err);
  process.exit(1);
});
