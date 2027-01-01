"use server";

import { and, desc, eq, inArray, isNotNull, isNull, lte, notInArray, notLike, or, sql } from "drizzle-orm";

import { getDb } from "@/db";
import { calendarEvents, contacts, interactions, reminders } from "@/db/schema";
import { requireUserId } from "@/lib/auth";
import { MAX_THINGS_PER_BLOCK } from "@/lib/chat-directives";
import { findOrgRosters } from "@/lib/chat-roster";
import { clientAvatarUrlSql } from "@/lib/contact-avatar-sql";
import { deleteInteractionForUser, logInteractionForUser } from "@/lib/contact-writes";
import { TEXT_LIMITS } from "@/lib/input/text";
import { countsAsTouch } from "@/lib/interaction-provenance";
import { requirePageUser } from "@/lib/plan-guards";
import { safeHttpUrl } from "@/lib/safe-links";
import { withShownLastTouch } from "@/lib/shown-last-touch";

/**
 * What chat's meeting, reminder and company cards show, read when the card is drawn — so a
 * reloaded thread shows today's state (a reminder done since, a meeting moved), and the
 * stored answer only has to keep the directive. Every read is the signed-in user's own rows;
 * an id that is not theirs, or not an id at all, just comes back as nothing.
 */

export type ChatCardFace = { id: string; name: string; photoUrl: string | null; lastSpokeAt: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FACES = 5;
/** A company card names the three people spoken to most recently; "See all" has the rest. */
const COMPANY_PEOPLE = 3;
/** A meeting's notes go to at most this many guests: past it, it was a conference, not a meeting. */
const MAX_NOTE_GUESTS = 25;

function cleanIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && UUID.test(id)))].slice(0, MAX_THINGS_PER_BLOCK);
}

async function facesOf(userId: string, ids: string[]): Promise<Map<string, ChatCardFace>> {
  if (!ids.length) return new Map();
  const db = await getDb();
  const rows = await db
    .select({
      id: contacts.id,
      fullName: contacts.fullName,
      preferredName: contacts.preferredName,
      photoUrl: clientAvatarUrlSql.as("photo_url"),
      lastInteractionAt: contacts.lastInteractionAt,
    })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), inArray(contacts.id, ids)));
  return new Map(
    (await withShownLastTouch(userId, rows)).map((r) => [
      r.id,
      { id: r.id, name: r.preferredName || r.fullName, photoUrl: r.photoUrl, lastSpokeAt: r.lastInteractionAt?.toISOString() ?? null },
    ])
  );
}

/** In the order the answer named them. */
function inOrder<T extends { id: string }>(ids: string[], rows: T[]): T[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is T => Boolean(r));
}

/** Written messages, and rows nobody wrote as notes: "last time" is about a conversation. */
const NOT_NOTES = ["email", "linkedin_message", "message", "outreach", "reach_out", "job_change"];
/** A note on the meeting's own day counts as about it, though quick notes are stamped at noon. */
const SAME_DAY_MS = 12 * 3_600_000;
const NOTE_CHARS = 220;

type LatestNote = { at: Date; text: string };

/** Each contact's newest note up to now, in one read. Calendar sync logs meetings too: not notes. */
async function latestNotes(userId: string, contactIds: string[]): Promise<Map<string, LatestNote>> {
  if (!contactIds.length) return new Map();
  const db = await getDb();
  const text = sql<string | null>`coalesce(nullif(btrim(${interactions.aiSummary}), ''), nullif(btrim(left(${interactions.rawNotes}, 1000)), ''))`;
  const rows = await db
    .selectDistinctOn([interactions.contactId], { contactId: interactions.contactId, at: interactions.interactionDate, text })
    .from(interactions)
    .where(
      and(
        eq(interactions.userId, userId),
        inArray(interactions.contactId, contactIds),
        lte(interactions.interactionDate, new Date()),
        notInArray(interactions.interactionType, NOT_NOTES),
        or(isNull(interactions.source), notLike(interactions.source, "%calendar%")),
        countsAsTouch(),
        isNotNull(text)
      )
    )
    .orderBy(interactions.contactId, desc(interactions.interactionDate));
  return new Map(
    rows.map((r) => {
      const line = (r.text ?? "").replace(/\s+/g, " ").trim();
      return [r.contactId, { at: r.at, text: line.length > NOTE_CHARS ? `${line.slice(0, NOTE_CHARS - 1).trimEnd()}…` : line }];
    })
  );
}

export type ChatMeetingCard = {
  id: string;
  title: string;
  startAt: string;
  endAt: string | null;
  allDay: boolean;
  /** An http(s) link only; anything else on the invite is dropped. */
  joinUrl: string | null;
  conferenceKind: string | null;
  attendees: ChatCardFace[];
  /** Guests not in Orbit, or past the faces shown. */
  others: number;
  /** Coming up: the newest note with a guest, and whose it is. Nothing written, nothing shown. */
  lastTime: { name: string; text: string } | null;
  /** Over: a note with a guest since that day, so the card doesn't ask for one. */
  noted: boolean;
};

export async function getChatMeetingCards(ids: string[]): Promise<ChatMeetingCard[]> {
  const userId = await requireUserId();
  const wanted = cleanIds(ids);
  if (!wanted.length) return [];
  const db = await getDb();
  const rows = await db
    .select()
    .from(calendarEvents)
    .where(and(eq(calendarEvents.userId, userId), inArray(calendarEvents.id, wanted)));
  const linked = [...new Set(rows.flatMap((e) => e.attendees.map((a) => a.contactId).filter((id): id is string => Boolean(id))))];
  const [faces, notes] = await Promise.all([facesOf(userId, linked), latestNotes(userId, linked)]);
  const now = Date.now();
  return inOrder(wanted, rows).map((e) => {
    const known = [...new Set(e.attendees.map((a) => a.contactId))]
      .map((id) => (id ? faces.get(id) : undefined))
      .filter((f): f is ChatCardFace => Boolean(f));
    const attendees = known.slice(0, FACES);
    const latest = known
      .map((f) => ({ name: f.name, note: notes.get(f.id) }))
      .filter((n): n is { name: string; note: LatestNote } => Boolean(n.note))
      .sort((a, b) => b.note.at.getTime() - a.note.at.getTime())[0];
    const over = (e.endAt ?? e.startAt).getTime() < now;
    return {
      id: e.id,
      title: e.title || "Untitled",
      startAt: e.startAt.toISOString(),
      endAt: e.endAt?.toISOString() ?? null,
      allDay: e.allDay,
      joinUrl: safeHttpUrl(e.conferenceUrl),
      conferenceKind: e.conferenceKind,
      attendees,
      others: Math.max(0, e.attendeeCount - attendees.length),
      lastTime: !over && latest ? { name: latest.name, text: latest.note.text } : null,
      noted: over && Boolean(latest) && latest.note.at.getTime() >= e.startAt.getTime() - SAME_DAY_MS,
    };
  });
}

/**
 * A past meeting card's "Log notes": one note, logged as a meeting on the day it happened, for
 * each guest who is a contact. The guests are read from the event here, never taken from the
 * client. Returns every guest's row so the card's Undo can take them back.
 *
 * `saveKey` is one press of Save: sent again, it writes only the guests the first try didn't reach.
 * One that isn't a UUID counts as none.
 */
export async function logChatMeetingNotes(eventId: string, notes: string, saveKey?: string): Promise<{ interactionIds: string[] }> {
  const userId = await requirePageUser("page.contacts");
  const text = typeof notes === "string" ? notes.trim().slice(0, TEXT_LIMITS.shortParagraph) : "";
  const [id] = cleanIds([eventId]);
  const [key] = cleanIds([saveKey]);
  if (!text || !id) return { interactionIds: [] };
  const db = await getDb();
  const [event] = await db
    .select({ startAt: calendarEvents.startAt, attendees: calendarEvents.attendees })
    .from(calendarEvents)
    .where(and(eq(calendarEvents.userId, userId), eq(calendarEvents.id, id)));
  if (!event) return { interactionIds: [] };
  const people = [...new Set(event.attendees.map((a) => a.contactId).filter((c): c is string => Boolean(c)))].slice(0, MAX_NOTE_GUESTS);
  const interactionIds: string[] = [];
  const guests = [...(await facesOf(userId, people)).keys()];
  for (const contactId of guests) {
    const row = await logInteractionForUser(userId, {
      contactId,
      rawNotes: text,
      interactionType: "meeting",
      interactionDate: event.startAt,
      forSeveralPeople: guests.length > 1,
      saveKey: key && `${key}:${contactId}`,
    });
    interactionIds.push(row.id);
  }
  return { interactionIds };
}

/** Undo for `logChatMeetingNotes`. */
export async function undoChatMeetingNotes(interactionIds: string[]): Promise<void> {
  const userId = await requirePageUser("page.contacts");
  const ids = Array.isArray(interactionIds) ? interactionIds.filter((id): id is string => typeof id === "string" && UUID.test(id)) : [];
  for (const id of ids.slice(0, MAX_NOTE_GUESTS)) await deleteInteractionForUser(userId, id);
}

export type ChatReminderCard = {
  id: string;
  title: string;
  dueDate: string | null;
  status: string;
  contact: ChatCardFace | null;
};

export async function getChatReminderCards(ids: string[]): Promise<ChatReminderCard[]> {
  const userId = await requireUserId();
  const wanted = cleanIds(ids);
  if (!wanted.length) return [];
  const db = await getDb();
  const rows = await db
    .select({ id: reminders.id, title: reminders.title, dueDate: reminders.dueDate, status: reminders.status, contactId: reminders.contactId })
    .from(reminders)
    .where(and(eq(reminders.userId, userId), inArray(reminders.id, wanted)));
  // A deleted reminder has nothing left to act on.
  const live = rows.filter((r) => r.status !== "dismissed");
  const faces = await facesOf(userId, [...new Set(live.map((r) => r.contactId).filter((id): id is string => Boolean(id)))]);
  return inOrder(wanted, live).map((r) => ({
    id: r.id,
    title: r.title,
    dueDate: r.dueDate?.toISOString() ?? null,
    status: r.status,
    contact: r.contactId ? (faces.get(r.contactId) ?? null) : null,
  }));
}

export type ChatCompanyCard = {
  name: string;
  total: number;
  /** Whoever was spoken to most recently first; the closest first among those never spoken to. */
  people: Array<ChatCardFace & { title: string | null }>;
};

/**
 * A company the user knows people at, folded the way the answer's roster was (`findOrgRosters`
 * reads the name as a question that mentions it), so the count is the roster's count.
 */
export async function getChatCompanyCard(name: string): Promise<ChatCompanyCard | null> {
  const userId = await requireUserId();
  const clean = typeof name === "string" ? name.trim().slice(0, 120) : "";
  if (!clean) return null;
  const roster = (await findOrgRosters(userId, clean, { recentFirst: true })).find((r) => r.kind === "company");
  if (!roster) return null;
  const shown = roster.people.slice(0, COMPANY_PEOPLE);
  const faces = await facesOf(userId, shown.map((p) => p.id));
  return {
    name: roster.name,
    total: roster.total,
    people: shown.map((p) => {
      const face = faces.get(p.id);
      return { id: p.id, name: p.name, title: p.title, photoUrl: face?.photoUrl ?? null, lastSpokeAt: face?.lastSpokeAt ?? null };
    }),
  };
}
