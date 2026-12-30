/**
 * What Claude and ChatGPT must never be handed: text from mail, meeting transcripts and imported
 * messages, and what Orbit read about a person out of their mail. One marker is planted per kind,
 * every MCP read tool is RUN with real ids, and each whole JSON answer is searched. A tool that
 * errors fails.
 *
 * A tool with nothing to return passes the search and proves nothing. The tools that hold
 * conversations or people are checked for the planted rows too; the rest are named at the end of
 * the run while they still come back empty.
 *
 * To cover another kind of text: add a recipe to `PLANT`, list the kind in `NEVER_SHARED`, and
 * give any new tool that needs arguments an entry in `argsFor`.
 *
 * PGlite, no AI key. Run: npx tsx scripts/smoke-assistant-leaks.ts
 */
import "./smoke/_env";

import { and, eq } from "drizzle-orm";
import { getDb } from "../src/db";
import {
  aiSuggestions,
  contactBriefs,
  contactOpportunities,
  contacts,
  emailEvents,
  emailThreads,
  eventAttendees,
  events,
  interactions,
  jobFeedSources,
  jobPostings,
  meetingSessions,
  meetingTranscriptSegments,
  noteBatches,
  recommendations,
  userSettings,
} from "../src/db/schema";
import { buildRecentDiscussions } from "../src/lib/contact-brief";
import { createContactForUser, updateContactForUser } from "../src/lib/contact-writes";
import { addInboxPersonForUser } from "../src/lib/email-intel/inbox-actions";
import { upsertThreadResult } from "../src/lib/email-intel/store";
import { attendeeIdentityKey } from "../src/lib/events/identity";
import { recordMetAtEvent, upsertEventAttendees } from "../src/lib/events/store";
import { detectJobChanges, loadJobBaseline, recordJobChanges } from "../src/lib/job-changes";
import { jobCompanyBucketKey, jobCompanyKeys } from "../src/lib/jobs/company-match";
import { matchJobPostings } from "../src/lib/jobs/matcher";
import { emptyNoteBatchResult } from "../src/lib/note-batches";
import { ORBIT_TOOLS } from "../src/lib/tools/definitions";
import { isToolError, runTool, toolsFor, type OrbitTool, type ToolSurface } from "../src/lib/tools/registry";
import { ensureUserSettings } from "../src/lib/user-settings";

const USER = "smoke-assistant-leaks-user";
const HOUR = 3_600_000;
const FEED = "smoke-assistant-leaks.feed";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}

const ids = { contact: "", event: "", summit: "" };
const markers: Record<string, string> = {};
/** The people Orbit read something about out of mail, by the kind planted on them. */
const people: Record<string, { id: string; name: string; email: string }> = {};
const QUIETLY = { skipRevalidate: true, skipEmbedding: true, skipSummary: true } as const;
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

/** Someone whose `field` was read out of an email signature, through the writer that does it. */
function signature(name: string, known: { company?: string; title?: string }, field: "company" | "title") {
  return async (marker: string, kind: string) => {
    const email = `${kind.toLowerCase()}@people.example`;
    const person = await createContactForUser(USER, { fullName: name, email, source: "linkedin", ...known }, QUIETLY);
    await updateContactForUser(USER, person.id, { [field]: marker }, { ...QUIETLY, by: "signature" });
    people[kind] = { id: person.id, name, email };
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
  signatureTitle: signature("Grace Hopper", { company: "Acme" }, "title"),
  signatureCompany: signature("Alan Turing", { title: "Analyst" }, "company"),
  oldEmployer: signature("Katherine Johnson", { title: "Analyst" }, "company"),
  inboxTitle: async (marker, kind) => {
    const db = await getDb();
    const email = "mary@shelley.example";
    await upsertThreadResult(USER, {
      threadId: "smoke-assistant-leaks", lastMessageId: "m1", subject: "x", participants: [email],
      lastDirection: "in", decision: "classify", triageScore: 3, event: null,
    });
    const [thread] = await db.select().from(emailThreads).where(eq(emailThreads.userId, USER));
    await db.insert(emailEvents).values({
      userId: USER, threadRowId: thread.id, source: "ai", kind: "process_update", stage: "screening", company: "Northwind",
      occurredAt: new Date(Date.now() - 24 * HOUR), summary: "A phone screen", confidence: 0.9,
      people: [{ name: "Mary Shelley", email, title: marker }],
    });
    const added = await addInboxPersonForUser(USER, email);
    if (!added.ok) throw new Error(`adding the inbox person failed: ${added.message}`);
    people[kind] = { id: added.contactId, name: "Mary Shelley", email };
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
  "signatureTitle",
  "signatureCompany",
  "oldEmployer",
  "inboxTitle",
];
const MAIL_AND_MESSAGES = ["gmail", "inboundMail", "linkedin", "whatsapp", "imessage", "unsourcedEmail", "reachOut", "api"];

/** What stands in for the words of each, by the row's `source`. */
const REPLACED: Array<[source: string | null, summary: string | null]> = [
  ["gmail_activity", "Email received"],
  ["inbound_mail", "Email received"],
  ["linkedin_messages", "LinkedIn message sent"],
  ["whatsapp", "WhatsApp message received"],
  ["imessage", "iMessage sent"],
  ["ai_derived", "Message"],
  ["api:x", null],
  [null, null],
];

/** One or more argument sets per tool. A tool not named here runs with none. */
function argsFor(name: string): unknown[] {
  const contactId = ids.contact;
  const eventId = ids.event;
  const mailPeople = Object.values(people);
  const map: Record<string, unknown[]> = {
    search_contacts: [{ query: "Ada" }, ...mailPeople.map((p) => ({ query: p.name }))],
    get_contact: [{ contactId }, ...mailPeople.map((p) => ({ contactId: p.id }))],
    who_do_i_know_at: [{ company: "Acme" }],
    get_timeline: [{ contactId, limit: 20 }, { contactId: people.oldEmployer.id }],
    find_path_to: [{ target: "Acme" }, ...mailPeople.map((p) => ({ target: p.name }))],
    query_contacts: [{}, { companies: ["Acme"] }, { group_by: "company" }],
    query_interactions: [
      { limit: 50 },
      { contactId, limit: 50 },
      { group_by: "source" },
      { group_by: "contact" },
      { group_by: "type" },
    ],
    get_event_roster: [{ eventId }],
    who_to_talk_to: [{ eventId }, { eventId: ids.summit }],
    events_with_contact: [{ contactId }],
    what_needs_attention: [{ limit: 15 }],
    get_dossier: [{ contactId }, ...mailPeople.map((p) => ({ contactId: p.id }))],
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

/** Nothing in it but blanks, zeros and empty lists. */
function isEmpty(value: unknown): boolean {
  if (value && typeof value === "object") return Object.values(value).every(isEmpty);
  return !value;
}

/** Which kinds a tool shows Orbit's own chat, so must hold back from an assistant beside the person's name. */
const PEOPLE_TOOLS: Array<[tool: string, args: (person: { id: string; name: string }) => unknown, kinds: string[]]> = [
  ["search_contacts", (p) => ({ query: p.name }), ["signatureTitle", "signatureCompany", "inboxTitle"]],
  ["get_contact", (p) => ({ contactId: p.id }), ["signatureTitle", "signatureCompany", "inboxTitle"]],
  ["who_do_i_know_at", () => ({ company: "Acme" }), ["signatureTitle"]],
  ["due_followups", () => ({}), ["signatureCompany"]],
  ["get_network_overview", () => ({}), ["signatureCompany"]],
  ["find_path_to", () => ({ target: "Acme" }), ["signatureTitle"]],
  ["find_path_to", (p) => ({ target: p.name }), ["signatureTitle", "signatureCompany", "inboxTitle"]],
  ["query_contacts", () => ({}), ["signatureTitle", "signatureCompany", "inboxTitle"]],
  ["get_event_roster", () => ({ eventId: ids.event }), ["signatureTitle", "signatureCompany", "inboxTitle"]],
  ["who_to_talk_to", () => ({ eventId: ids.summit }), ["signatureTitle", "signatureCompany", "inboxTitle"]],
  ["list_radar_cards", () => ({}), ["signatureCompany"]],
  ["radar_briefing", () => ({}), ["signatureCompany"]],
  ["what_needs_attention", () => ({}), ["signatureTitle", "signatureCompany", "inboxTitle"]],
  ["get_dossier", (p) => ({ contactId: p.id }), ["signatureTitle", "signatureCompany", "inboxTitle"]],
];

/** An open role at `company`, and `contactId` watched for one. */
async function opening(company: string, title: string, contactId: string) {
  const db = await getDb();
  const day = new Date(Date.now() - 24 * HOUR);
  await db.insert(contactOpportunities).values({ userId: USER, contactId, kind: "internship", label: "an internship", status: "open", createdBy: "ai" });
  await db.insert(jobPostings).values({
    sourceId: FEED, externalId: title, companyName: company, companyKey: jobCompanyBucketKey(jobCompanyKeys(company)!), title,
    url: "https://jobs.example", datePosted: day, dateUpdated: day,
  });
}

/** Job news about people whose employer came out of mail: openings there, then one of them moves on. */
async function jobNews() {
  const db = await getDb();
  await db.insert(jobFeedSources).values({ id: FEED, label: "Smoke", url: "https://jobs.example", season: "Summer 2027" });
  await opening("Acme, Inc.", "Openrole Intern", ids.contact);
  await opening(markers.signatureCompany, "Heldrole Intern", people.signatureCompany.id);
  await opening(markers.oldEmployer, "Oldrole Intern", people.oldEmployer.id);
  await matchJobPostings();
  const mover = people.oldEmployer.id;
  const now = new Date();
  await recordJobChanges(
    USER,
    mover,
    detectJobChanges(await loadJobBaseline(USER, mover), [
      { kind: "role", organization: "Newco", title: "Lead", fieldOfStudy: null, location: null, description: null, startYear: now.getFullYear(), startMonth: now.getMonth() + 1, endYear: null, endMonth: null, isCurrent: true },
    ]),
    { source: "web" }
  );
  await briefOn(mover);
}

/** The brief's quoted lines, written from the conversations as they read now. */
async function briefOn(contactId: string) {
  const db = await getDb();
  const theirs = await db.query.interactions.findMany({ where: eq(interactions.contactId, contactId) });
  const brief = { standing: "Warm.", recentDiscussions: buildRecentDiscussions(theirs) };
  await db.insert(contactBriefs).values({ contactId, userId: USER, ...brief }).onConflictDoUpdate({ target: contactBriefs.contactId, set: brief });
}

async function clear() {
  const db = await getDb();
  await db.delete(jobFeedSources).where(eq(jobFeedSources.id, FEED));
  await db.delete(aiSuggestions).where(eq(aiSuggestions.userId, USER));
  await db.delete(emailThreads).where(eq(emailThreads.userId, USER));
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
  await db
    .update(userSettings)
    .set({ emailIntelEnabled: 1, radarEnabledAt: new Date(), radarLastRunAt: new Date() })
    .where(eq(userSettings.userId, USER));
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
  // Each of them is due and long unspoken to, was met at the event, and has a Radar card.
  for (const [i, person] of Object.values(people).entries()) {
    await db.insert(interactions).values({
      userId: USER, contactId: person.id, interactionType: "note", source: "capture", aiSummary: "Talked at the mixer",
      interactionDate: new Date(Date.now() - 48 * HOUR),
    });
    await db
      .update(contacts)
      .set({ nextFollowUpAt: new Date(Date.now() - 24 * HOUR), lastInteractionAt: new Date(Date.now() - 5000 * HOUR) })
      .where(eq(contacts.id, person.id));
    await db.insert(recommendations).values({
      userId: USER, contactId: person.id, kind: "reconnect", score: 90 - i, bucket: "soon", inputsHash: person.id,
      reasons: [{ code: "quiet", label: "Quiet for a while", points: 10 }], expiresAt: new Date(Date.now() + 48 * HOUR),
    });
  }
  await recordMetAtEvent(USER, event.id, Object.values(people).map((p) => p.id));
  // Next week's guest list knows only their addresses, so Orbit fills in what the contact says.
  const [summit] = await db
    .insert(events)
    .values({ userId: USER, title: "Summit", startsAt: new Date(Date.now() + 150 * HOUR) })
    .returning();
  ids.summit = summit.id;
  const guests = Object.values(people).map((p) => ({ fullName: p.name, email: p.email, company: null, title: null, linkedinUrl: null, xHandle: null }));
  await upsertEventAttendees(USER, summit.id, guests.map((g) => ({ ...g, identityKey: attendeeIdentityKey(g)! })), "csv");
  await jobNews();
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
  // An event's description is written by whoever sent the invite.
  check("get_contact never shows a calendar event's description", !JSON.stringify(contact).includes(`${markers.calendar} notes`));

  const timeline = answers.find((a) => a.tool === "get_timeline")!.text;
  check("get_timeline still says the email happened", timeline.includes("Email received"));
  check(
    "get_timeline keeps the summaries of notes, meetings, follow-ups and the user's own sends",
    ["note", "calendar", "followUp", "ownSend"].every((k) => timeline.includes(`${markers[k]} summary`))
  );
  check("get_timeline gives no notes text on mcp", !timeline.includes(" notes"));

  const listed = answer("query_interactions") as { total: number; rows: unknown[] };
  // Each planted row, a note about each person, and the one job move.
  const planted = rows.length + Object.keys(people).length + 1;
  check("query_interactions still lists every conversation", listed.total === planted && listed.rows.length === planted, JSON.stringify(listed).slice(0, 300));
  check(
    "query_interactions rows keep their shape",
    Object.keys(listed.rows[0] ?? {}).join() === "id,date,type,source,contactId,contactName,summary",
    Object.keys(listed.rows[0] ?? {}).join()
  );

  type Said = Array<{ source: string | null; summary: string | null; contactId?: string }>;
  const said: Array<[tool: string, entries: Said]> = [
    ["get_contact", contact.interactions],
    ["get_timeline", (JSON.parse(timeline) as { entries: Said }).entries],
    ["query_interactions", (listed.rows as Said).filter((r) => r.contactId === ids.contact)],
  ];
  for (const [tool, entries] of said)
    for (const [source, summary] of REPLACED) {
      const shown = entries.filter((e) => e.source === source).map((e) => e.summary);
      check(`${tool} gives ${summary ? `"${summary}"` : "nothing"} for ${source ?? "an unsourced email"}`, shown.length === 1 && shown[0] === summary, JSON.stringify(shown));
    }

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

  // --- what Orbit read about a person out of their mail ------------------------------------

  for (const [tool, args, kinds] of PEOPLE_TOOLS)
    for (const kind of kinds) {
      const person = people[kind];
      const shared = await call(tool, args(person), "mcp");
      check(`${tool} still names the person behind ${kind}`, shared.includes(person.name), shared.slice(0, 300));
      check(`${tool} holds back their ${kind}`, !shared.includes(markers[kind]), shared.slice(0, 300));
      const own = await call(tool, args(person), "chat");
      check(`Orbit's chat still reads ${kind} through ${tool}`, own.includes(person.name) && own.includes(markers[kind]), own.slice(0, 300));
    }

  // --- job news about them -------------------------------------------------------------------

  type Item = { kind: string; title: string; detail: string | null; contactId: string | null };
  const news = async (contactId: string, surface: ToolSurface) =>
    (JSON.parse(await call("what_needs_attention", { limit: 15 }, surface)) as { items: Item[] }).items
      .filter((i) => i.kind === "suggestion" && i.contactId === contactId)
      .map((i) => `${i.title} | ${i.detail ?? ""}`)
      .sort();
  const [alan, katherine] = [people.signatureCompany.id, people.oldEmployer.id];
  for (const [what, contactId, want] of [
    ["openings at a held company name neither it nor the roles", alan, ["New roles where Alan Turing works | "]],
    ["nor once a job move has replaced it, and the move says only where to", katherine, ["Katherine joined Newco | A good moment to congratulate them.", "New roles where Katherine Johnson works | "]],
    ["openings at a shared company read as they are stored", ids.contact, ["1 new role at Acme, Inc. | Ada Lovelace works there — Openrole Intern"]],
  ] as const) {
    const got = await news(contactId, "mcp");
    check(`what_needs_attention: ${what}`, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
  }
  const [alanNews, katherineNews] = [(await news(alan, "chat")).join(), (await news(katherine, "chat")).join()];
  check("Orbit's chat still reads the openings and the whole move",
    alanNews.includes(`1 new role at ${markers.signatureCompany} | Alan Turing works there — Heldrole Intern`) && katherineNews.includes(`Joined Newco as Lead (from ${markers.oldEmployer})`),
    `${alanNews} ${katherineNews}`);

  const historyTools = ["get_contact", "get_timeline", "get_dossier", "query_interactions"];
  for (const tool of historyTools) {
    const args = { contactId: katherine };
    const [mcp, chat] = [await call(tool, args, "mcp"), await call(tool, args, "chat")];
    check(`${tool} says where they went and not where from`, mcp.includes("Joined Newco as Lead") && !mcp.includes("(from"), mcp.slice(0, 500));
    check(`Orbit's chat still reads the whole move through ${tool}`, chat.includes(`Joined Newco as Lead (from ${markers.oldEmployer})`), chat.slice(0, 500));
  }

  // "Summarize" writes the move again in its own words and leaves the notes alone. The second
  // differs from the notes only past where a listing cuts a summary.
  const db = await getDb();
  const theMove = and(eq(interactions.contactId, katherine), eq(interactions.interactionType, "job_change"));
  const long = `Joined Newco as ${"Senior ".repeat(40)}Lead`;
  for (const [what, aiSummary, rawNotes] of [
    ["reworded", `Joined Newco as Lead from ${markers.oldEmployer}`, `Joined Newco as Lead (from ${markers.oldEmployer})`],
    ["reworded late", `${long} from ${markers.oldEmployer}`, `${long} (from ${markers.oldEmployer})`],
  ]) {
    await db.update(interactions).set({ aiSummary, rawNotes }).where(theMove);
    await briefOn(katherine);
    for (const tool of historyTools) {
      const [mcp, chat] = [await call(tool, { contactId: katherine }, "mcp"), await call(tool, { contactId: katherine }, "chat")];
      check(`${tool} says nothing of a move ${what}`, !mcp.includes("Joined Newco") && !mcp.includes(markers.oldEmployer), mcp.slice(0, 600));
      check(`  Orbit's chat still does`, chat.includes("Joined Newco"), chat.slice(0, 500));
    }
  }

  const answered = new Set(answers.filter((a) => !isEmpty(JSON.parse(a.text))).map((a) => a.tool));
  const empty = tools.map((t) => t.name).filter((name) => !answered.has(name));
  console.log(`\nNothing to return on this account, so not proven here: ${empty.join(", ") || "none"}`);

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
