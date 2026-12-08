/**
 * "Continue in Claude / ChatGPT": hand a task the user started in Orbit to the assistant
 * they already pay for, where it runs on their plan with their memory and their other
 * connectors (email, calendar, web), and comes back through Orbit's MCP writes.
 *
 * ## How it travels
 *
 * Orbit stores the task here and opens the assistant with one fixed sentence and a code
 * (`handoffInstruction`). The assistant calls `open_handoff` with the code over its Orbit
 * connector and gets the brief. So the URL carries no personal data, and the code is worth
 * nothing without the Orbit sign-in of the account that made it.
 *
 * ## What a hand-off may carry — refs, not content
 *
 * The payload is record ids plus the user's own words (their question, their draft). Never
 * Orbit's generated answer: an Ask Orbit answer is a synthesis over many people's notes, the
 * exact fan-out that keeps `search_notes` off MCP. The assistant rebuilds what it needs with
 * its own fenced reads. Ids are checked against the user at creation; any that are not
 * theirs are dropped rather than refused, so a stale chat citation cannot break the button.
 *
 * ## The code
 *
 * Same discipline as `scan-handoff.ts`: random, stored only as a sha256 hash, shape-checked
 * before any query, matched together with the caller's user id, and short-lived. An unknown,
 * expired or someone else's code all read the same way, so probing learns nothing.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { assistantHandoffs, calendarEvents, contacts } from "@/db/schema";
import { HANDOFF_CODE_SHAPE, type AssistantId } from "@/lib/assistant-status";

export const HANDOFF_TTL_MS = 24 * 60 * 60 * 1000;

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

export function generateHandoffCode(): { code: string; tokenHash: string } {
  const bytes = randomBytes(20);
  let body = "";
  // One byte per character, five bits of it: 20 × 5 = 100 bits, no bias (32 divides 256).
  for (const b of bytes) body += BASE32[b & 31];
  const code = `oh_${body}`;
  return { code, tokenHash: hashHandoffCode(code) };
}

export function hashHandoffCode(code: string): string {
  return createHash("sha256").update(code, "utf8").digest("hex");
}

export function looksLikeHandoffCode(code: unknown): code is string {
  return typeof code === "string" && HANDOFF_CODE_SHAPE.test(code);
}

/* ------------------------------------------------------------------ payloads ------ */

const uuid = z.string().uuid();

export const HandoffInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("ask"),
    question: z.string().trim().min(1).max(500),
    contactIds: z.array(uuid).max(10).default([]),
  }),
  z.object({
    kind: z.literal("contact"),
    contactId: uuid,
    intent: z.enum(["brief", "reconnect"]).default("brief"),
  }),
  z.object({
    kind: z.literal("follow_up"),
    contactId: uuid,
    draft: z.string().max(4000).optional(),
  }),
  z.object({ kind: z.literal("meeting"), eventId: uuid }),
  z.object({
    kind: z.literal("research"),
    name: z.string().trim().min(1).max(100),
    company: z.string().trim().max(100).optional(),
  }),
]);

export type HandoffInput = z.input<typeof HandoffInputSchema>;
export type HandoffPayload = z.output<typeof HandoffInputSchema>;
export type HandoffKind = HandoffPayload["kind"];

/** Keep only the ids that belong to this user. */
async function ownedContactIds(userId: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const db = await getDb();
  const rows = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), inArray(contacts.id, ids)));
  const owned = new Set(rows.map((r) => r.id));
  return ids.filter((id) => owned.has(id));
}

async function ownsEvent(userId: string, eventId: string): Promise<boolean> {
  const db = await getDb();
  const row = await db
    .select({ id: calendarEvents.id })
    .from(calendarEvents)
    .where(and(eq(calendarEvents.userId, userId), eq(calendarEvents.id, eventId)))
    .limit(1);
  return row.length > 0;
}

export class HandoffSubjectError extends Error {}

/**
 * Store a hand-off and return its code. A single-subject hand-off (one contact, one meeting)
 * whose subject is not the user's is refused; a multi-contact one just loses the strays.
 */
export async function createHandoff(
  userId: string,
  input: HandoffInput,
  assistant: AssistantId,
  now: Date = new Date()
): Promise<{ code: string; kind: HandoffKind; expiresAt: Date }> {
  const payload = HandoffInputSchema.parse(input);

  let stored: HandoffPayload = payload;
  if (payload.kind === "ask") {
    stored = { ...payload, contactIds: await ownedContactIds(userId, [...new Set(payload.contactIds)]) };
  } else if (payload.kind === "contact" || payload.kind === "follow_up") {
    const [owned] = await ownedContactIds(userId, [payload.contactId]);
    if (!owned) throw new HandoffSubjectError("That person isn’t in your Orbit");
  } else if (payload.kind === "meeting") {
    if (!(await ownsEvent(userId, payload.eventId))) {
      throw new HandoffSubjectError("That meeting is no longer on your calendar");
    }
  }

  const { code, tokenHash } = generateHandoffCode();
  const expiresAt = new Date(now.getTime() + HANDOFF_TTL_MS);
  const db = await getDb();
  await db.insert(assistantHandoffs).values({
    userId,
    tokenHash,
    kind: stored.kind,
    assistant,
    payload: stored,
    expiresAt,
    createdAt: now,
  });
  return { code, kind: stored.kind, expiresAt };
}

/* ------------------------------------------------------------------- the brief ----- */

export type HandoffBrief = {
  task: HandoffKind;
  goal: string;
  steps: string[];
  /** Who or what the task is about: ids and a label, nothing more. Read the rest with tools. */
  subjects: {
    contacts?: { contactId: string; name: string; title: string | null; company: string | null }[];
    meeting?: { eventId: string; title: string; start: string };
  };
  /** What the user themselves typed in Orbit, verbatim. */
  userText?: { question?: string; draft?: string; name?: string; company?: string };
  finish: string;
};

const FINISH =
  "When you are done, save anything worth keeping to Orbit (log_interaction for a conversation " +
  "that happened, add_note for a fact, create_reminder or schedule_follow_up for a commitment). " +
  "Stage any email with request_send: the user approves it in Orbit, so say it is waiting for " +
  "their approval, never that it was sent.";

/** Orbit's own words for each kind of task. Pure: what the user typed goes in `userText`. */
export function briefSteps(payload: HandoffPayload): { goal: string; steps: string[] } {
  switch (payload.kind) {
    case "ask":
      return {
        goal: "Answer the question the user asked in Orbit (userText.question), using Orbit and everything else you can see.",
        steps: [
          "Read the people listed in subjects with get_contact and get_timeline; use search_contacts, who_do_i_know_at or query_contacts for anyone else the question needs.",
          "If you have the user's email, calendar or documents connected, or web search, use them to fill gaps Orbit can't — the latest thread, a recent job change, company news.",
          "Answer directly, and say which parts came from Orbit and which from elsewhere.",
        ],
      };
    case "contact":
      return payload.intent === "reconnect"
        ? {
            goal: "Help the user reconnect with this person.",
            steps: [
              "Read get_contact and get_timeline for the person in subjects: how they know each other and when they last spoke.",
              "If you have the user's email connected, find their last thread; if you can search the web, check what this person has been up to recently.",
              "Suggest a natural reason to reach out and a short message. Stage it with request_send once the user is happy.",
            ],
          }
        : {
            goal: "Brief the user on this person.",
            steps: [
              "Read get_contact and get_timeline for the person in subjects.",
              "If you have the user's email or calendar connected, check recent threads or meetings with them. If you can search the web, look for recent news about them or their company.",
              "Give a short brief: who they are, the relationship so far, what's open between them, and two or three good things to bring up next time.",
            ],
          };
    case "follow_up":
      return {
        goal: "Write the user's follow-up to this person.",
        steps: [
          "Read get_contact and get_timeline for the person in subjects.",
          "If you have the user's email connected, read the latest thread with them so the message picks up where it left off. Use what you know about how the user writes.",
          payload.draft
            ? "The user started a draft in Orbit (userText.draft). Improve it rather than starting over, and keep their voice."
            : "Draft a short, specific follow-up.",
          "Show the draft. When the user is happy, stage it with request_send.",
        ],
      };
    case "meeting":
      return {
        goal: "Prepare the user for the meeting in subjects.",
        steps: [
          "Call upcoming_meetings and find this eventId to see who is attending.",
          "For each attendee in Orbit, read get_contact and get_timeline.",
          "If you have the user's email or calendar connected, read the invite and any recent threads with the attendees. If you can search the web, look up anyone Orbit doesn't know.",
          "Give a short brief: who's there, the history, three things worth raising, and any open follow-ups.",
        ],
      };
    case "research":
      return {
        goal: "Research the person the user named (userText.name, at userText.company if given).",
        steps: [
          "Use your own web search: current role, background, recent news or posts.",
          "Check whether the user already knows them or someone close to them with Orbit's search_contacts and who_do_i_know_at.",
          "Summarise who they are and the warmest way in. If the user wants to keep them, add them with create_contact.",
        ],
      };
  }
}

async function subjectsFor(userId: string, payload: HandoffPayload): Promise<HandoffBrief["subjects"]> {
  const db = await getDb();
  const ids =
    payload.kind === "ask"
      ? payload.contactIds
      : payload.kind === "contact" || payload.kind === "follow_up"
        ? [payload.contactId]
        : [];
  const out: HandoffBrief["subjects"] = {};
  if (ids.length) {
    const rows = await db
      .select({ id: contacts.id, name: contacts.fullName, title: contacts.title, company: contacts.company })
      .from(contacts)
      .where(and(eq(contacts.userId, userId), inArray(contacts.id, ids)));
    out.contacts = rows.map((r) => ({ contactId: r.id, name: r.name, title: r.title, company: r.company }));
  }
  if (payload.kind === "meeting") {
    const [event] = await db
      .select({ id: calendarEvents.id, title: calendarEvents.title, startAt: calendarEvents.startAt })
      .from(calendarEvents)
      .where(and(eq(calendarEvents.userId, userId), eq(calendarEvents.id, payload.eventId)))
      .limit(1);
    if (event) out.meeting = { eventId: event.id, title: event.title, start: event.startAt.toISOString() };
  }
  return out;
}

function userTextOf(payload: HandoffPayload): HandoffBrief["userText"] {
  switch (payload.kind) {
    case "ask":
      return { question: payload.question };
    case "follow_up":
      return payload.draft ? { draft: payload.draft } : undefined;
    case "research":
      return { name: payload.name, ...(payload.company ? { company: payload.company } : {}) };
    default:
      return undefined;
  }
}

/**
 * The brief for a live code that belongs to this user, or null for anything else. Opening
 * counts: `open_count` and `opened_at` say whether hand-offs are being picked up.
 */
export async function openHandoff(
  userId: string,
  code: string,
  now: Date = new Date()
): Promise<HandoffBrief | null> {
  if (!looksLikeHandoffCode(code)) return null;
  const db = await getDb();
  const [row] = await db
    .update(assistantHandoffs)
    .set({
      openCount: sql`${assistantHandoffs.openCount} + 1`,
      openedAt: sql`coalesce(${assistantHandoffs.openedAt}, ${now.toISOString()}::timestamptz)`,
    })
    .where(
      and(
        eq(assistantHandoffs.tokenHash, hashHandoffCode(code)),
        eq(assistantHandoffs.userId, userId),
        gt(assistantHandoffs.expiresAt, now)
      )
    )
    .returning();
  if (!row) return null;

  const parsed = HandoffInputSchema.safeParse(row.payload);
  if (!parsed.success) return null;
  const payload = parsed.data;
  const { goal, steps } = briefSteps(payload);
  const userText = userTextOf(payload);
  return {
    task: payload.kind,
    goal,
    steps,
    subjects: await subjectsFor(userId, payload),
    ...(userText ? { userText } : {}),
    finish: FINISH,
  };
}

/** Delete hand-offs past their expiry. Called from the stalled-work sweep. */
export async function sweepExpiredAssistantHandoffs(now: Date = new Date()): Promise<number> {
  const db = await getDb();
  const deleted = await db
    .delete(assistantHandoffs)
    .where(lt(assistantHandoffs.expiresAt, now))
    .returning();
  return deleted.length;
}
