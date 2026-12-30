/**
 * What Claude and ChatGPT must never be handed: text from mail, meeting transcripts and imported
 * messages. One marker is planted per kind, every MCP read tool is RUN with real ids, and each
 * whole JSON answer is searched. A tool that errors, or a tool that holds conversations and
 * comes back without the planted person, fails too, so nothing passes by returning nothing.
 *
 * To cover another kind of text: add a recipe to `PLANT`, list the kind in `NEVER_SHARED`, and
 * give any new tool that needs arguments an entry in `argsFor`.
 *
 * PGlite, no AI key. Run: npx tsx scripts/smoke-assistant-leaks.ts
 */
import "./smoke/_env";

import { eq } from "drizzle-orm";
import { getDb } from "../src/db";
import {
  contactBriefs,
  contacts,
  eventAttendees,
  events,
  interactions,
  meetingSessions,
  meetingTranscriptSegments,
  noteBatches,
} from "../src/db/schema";
import { emptyNoteBatchResult } from "../src/lib/note-batches";
import { ORBIT_TOOLS } from "../src/lib/tools/definitions";
import { isToolError, runTool, toolsFor, type OrbitTool, type ToolSurface } from "../src/lib/tools/registry";
import { ensureUserSettings } from "../src/lib/user-settings";

const USER = "smoke-assistant-leaks-user";
const HOUR = 3_600_000;

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}

const ids = { contact: "", event: "" };
const markers: Record<string, string> = {};
/** Every planted interaction, newest first by `ageHours`. */
const rows: Array<{ kind: string; id: string }> = [];

/** A conversation row carrying the marker in both its summary and its notes. */
function conversation(
  ageHours: number,
  values: { interactionType: string; source: string | null; direction?: "in" | "out"; externalId?: string }
) {
  return async (marker: string, kind: string) => {
    const db = await getDb();
    const [row] = await db
      .insert(interactions)
      .values({
        userId: USER,
        contactId: ids.contact,
        ...values,
        aiSummary: `${marker} summary`,
        rawNotes: `${marker} notes`,
        interactionDate: new Date(Date.now() - ageHours * HOUR),
      })
      .returning();
    rows.push({ kind, id: row.id });
  };
}

/**
 * `get_contact` returns only the ten newest rows, so every never-shared conversation is newer
 * than the controls that may be shared.
 */
const PLANT: Record<string, (marker: string, kind: string) => Promise<void>> = {
  gmail: conversation(1, { interactionType: "email", source: "gmail_activity", direction: "in" }),
  inboundMail: conversation(2, { interactionType: "email", source: "inbound_mail", direction: "in" }),
  linkedin: conversation(3, { interactionType: "linkedin_message", source: "linkedin_messages", direction: "out" }),
  whatsapp: conversation(4, { interactionType: "message", source: "whatsapp", direction: "in" }),
  imessage: conversation(5, { interactionType: "message", source: "imessage", direction: "out" }),
  unsourcedEmail: conversation(6, { interactionType: "email", source: null }),
  reachOut: conversation(7, { interactionType: "reach_out", source: "ai_derived" }),
  api: conversation(8, { interactionType: "message", source: "api:x" }),
  note: conversation(9, { interactionType: "note", source: "capture" }),
  calendar: conversation(30, { interactionType: "meeting", source: "google_calendar" }),
  followUp: conversation(31, { interactionType: "message", source: "follow_up" }),
  ownSend: conversation(32, { interactionType: "email", source: "email_send", direction: "out" }),
  transcript: async (marker) => {
    const db = await getDb();
    const [session] = await db
      .insert(meetingSessions)
      .values({ userId: USER, title: "Pilot sync", status: "saved", attendees: [{ name: "Ada Lovelace" }] })
      .returning();
    await db.insert(meetingTranscriptSegments).values({
      sessionId: session.id,
      userId: USER,
      seq: 0,
      startMs: 0,
      endMs: 1000,
      text: `${marker} said out loud`,
      engine: "deepgram",
    });
  },
  captureText: async (marker) => {
    const db = await getDb();
    await db.insert(noteBatches).values({
      userId: USER,
      sourceHash: "smoke-assistant-leaks",
      sourceText: `Meeting: ${marker}\n\n${marker} body`,
      anchorDate: new Date(),
      result: emptyNoteBatchResult(),
    });
  },
};

/** Inserts a row holding a unique marker and returns the marker. */
async function plant(kind: string): Promise<string> {
  const marker = `CANARY-${kind.toUpperCase()}-7Q`;
  await PLANT[kind](marker, kind);
  markers[kind] = marker;
  return marker;
}

/** Kinds no MCP tool may show. */
const NEVER_SHARED = [
  "gmail",
  "inboundMail",
  "linkedin",
  "whatsapp",
  "imessage",
  "unsourcedEmail",
  "reachOut",
  "api",
  "transcript",
  "captureText",
];
const MAIL_AND_MESSAGES = NEVER_SHARED.filter((k) => k !== "transcript" && k !== "captureText");

/** One or more argument sets per tool. A tool not named here runs with none. */
function argsFor(name: string): unknown[] {
  const contactId = ids.contact;
  const eventId = ids.event;
  const map: Record<string, unknown[]> = {
    search_contacts: [{ query: "Ada" }],
    get_contact: [{ contactId }],
    who_do_i_know_at: [{ company: "Acme" }],
    get_timeline: [{ contactId, limit: 20 }],
    find_path_to: [{ target: "Acme" }],
    query_interactions: [
      { limit: 50 },
      { contactId, limit: 50 },
      { group_by: "source" },
      { group_by: "contact" },
      { group_by: "type" },
    ],
    get_event_roster: [{ eventId }],
    who_to_talk_to: [{ eventId }],
    events_with_contact: [{ contactId }],
    get_dossier: [{ contactId }],
  };
  return map[name] ?? [{}];
}

async function call(name: string, args: unknown, surface: ToolSurface): Promise<string> {
  const tool = ORBIT_TOOLS.find((t) => t.name === name) as OrbitTool;
  const payload = await runTool(tool, USER, args, { surface, scopes: ["read"] });
  check(`${name} answers on ${surface}`, !isToolError(payload), JSON.stringify(payload));
  return JSON.stringify(payload);
}

/** Every tool on the MCP surface, with real ids, as the JSON an assistant would read. */
async function runEveryTool(tools: readonly OrbitTool[]): Promise<{ tool: string; text: string }[]> {
  const out: { tool: string; text: string }[] = [];
  for (const tool of tools) {
    for (const args of argsFor(tool.name)) out.push({ tool: tool.name, text: await call(tool.name, args, "mcp") });
  }
  return out;
}

async function clear() {
  const db = await getDb();
  await db.delete(meetingSessions).where(eq(meetingSessions.userId, USER));
  await db.delete(noteBatches).where(eq(noteBatches.userId, USER));
  await db.delete(eventAttendees).where(eq(eventAttendees.userId, USER));
  await db.delete(events).where(eq(events.userId, USER));
  await db.delete(contactBriefs).where(eq(contactBriefs.userId, USER));
  await db.delete(interactions).where(eq(interactions.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));
}

async function seed() {
  const db = await getDb();
  await ensureUserSettings(USER);
  const [contact] = await db
    .insert(contacts)
    .values({ userId: USER, fullName: "Ada Lovelace", company: "Acme", title: "Engineer" })
    .returning();
  ids.contact = contact.id;
  const [event] = await db
    .insert(events)
    .values({ userId: USER, title: "Founders mixer", startsAt: new Date(Date.now() - 48 * HOUR) })
    .returning();
  ids.event = event.id;
  await db
    .insert(eventAttendees)
    .values({ eventId: event.id, userId: USER, fullName: "Ada Lovelace", contactId: contact.id, identityKey: "ada" });
  for (const kind of Object.keys(PLANT)) await plant(kind);
  // A brief that quotes every conversation, and one line about a row that does not exist.
  await db.insert(contactBriefs).values({
    contactId: contact.id,
    userId: USER,
    standing: "Warm.",
    recentDiscussions: [
      ...rows.map((r) => ({ interactionId: r.id, dateIso: "2026-01-01", line: `${markers[r.kind]} discussed` })),
      { interactionId: "00000000-0000-4000-8000-000000000000", dateIso: "2026-01-01", line: "CANARY-ORPHAN-7Q" },
    ],
  });
}

async function main() {
  await clear();
  await seed();

  const tools = toolsFor(ORBIT_TOOLS, "mcp", ["read"]);
  const answers = await runEveryTool(tools);
  const neverShared = NEVER_SHARED.map((kind) => [kind, markers[kind]] as const);
  for (const { tool, text } of answers)
    for (const [kind, marker] of neverShared) check(`${tool} never shows ${kind}`, !text.includes(marker), text.slice(0, 300));

  // --- the tools that hold conversations did return them, only without their words ---------

  const answer = (name: string) => JSON.parse(answers.find((a) => a.tool === name)!.text);

  const contact = answer("get_contact") as { interactions: Array<{ source: string | null; summary: string | null; notes: string | null }> };
  const listedSources = contact.interactions.map((i) => i.source);
  check(
    "get_contact still lists every mail and message row",
    ["gmail_activity", "inbound_mail", "linkedin_messages", "whatsapp", "imessage", null, "ai_derived", "api:x"].every(
      (source) => listedSources.includes(source)
    ),
    JSON.stringify(listedSources)
  );
  check("get_contact still shows the person's own note", JSON.stringify(contact).includes(`${markers.note} notes`));

  const timeline = answers.find((a) => a.tool === "get_timeline")!.text;
  check("get_timeline still says the email happened", timeline.includes("Email received"));
  check(
    "get_timeline keeps the summaries of notes, meetings, follow-ups and the user's own sends",
    ["note", "calendar", "followUp", "ownSend"].every((k) => timeline.includes(`${markers[k]} summary`))
  );
  check("get_timeline gives no notes text on mcp", !timeline.includes(" notes"));

  const listed = answer("query_interactions") as { total: number; rows: Array<Record<string, unknown>> };
  check("query_interactions still lists every conversation", listed.total === rows.length && listed.rows.length === rows.length, JSON.stringify(listed).slice(0, 300));
  check(
    "query_interactions rows keep their shape",
    Object.keys(listed.rows[0] ?? {}).join() === "id,date,type,source,contactId,contactName,summary",
    Object.keys(listed.rows[0] ?? {}).join()
  );

  const dossier = answers.find((a) => a.tool === "get_dossier")!.text;
  check(
    "get_dossier keeps the discussions of notes, meetings, follow-ups and the user's own sends",
    ["note", "calendar", "followUp", "ownSend"].every((k) => dossier.includes(`${markers[k]} discussed`)),
    dossier.slice(0, 600)
  );
  check("get_dossier drops a discussion that matches no conversation", !dossier.includes("CANARY-ORPHAN-7Q"));

  const captures = answer("recent_captures") as Array<{ people: number }>;
  check("recent_captures still lists the capture", captures.length === 1, JSON.stringify(captures));

  // --- Orbit's own chat answers as before ---------------------------------------------------

  const contactId = ids.contact;
  const chatTimeline = await call("get_timeline", { contactId, limit: 20 }, "chat");
  check("Orbit's chat still sees the summary", chatTimeline.includes(`${markers.gmail} summary`));
  for (const [name, args, text] of [
    ["get_timeline", { contactId, limit: 20 }, "summary"],
    ["get_contact", { contactId }, "summary"],
    ["query_interactions", { contactId, limit: 50 }, "summary"],
    ["get_dossier", { contactId }, "discussed"],
  ] as const) {
    const chat = await call(name, args, "chat");
    check(
      `Orbit's chat still reads mail and messages through ${name}`,
      MAIL_AND_MESSAGES.every((k) => chat.includes(`${markers[k]} ${text}`)),
      chat.slice(0, 300)
    );
  }

  await clear();
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll assistant-leak checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
