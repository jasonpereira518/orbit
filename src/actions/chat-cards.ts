"use server";

import { and, eq, inArray } from "drizzle-orm";

import { getDb } from "@/db";
import { calendarEvents, contacts, reminders } from "@/db/schema";
import { requireUserId } from "@/lib/auth";
import { MAX_THINGS_PER_BLOCK } from "@/lib/chat-directives";
import { findOrgRosters } from "@/lib/chat-roster";
import { deleteInteractionForUser, logInteractionForUser } from "@/lib/contact-writes";
import { TEXT_LIMITS } from "@/lib/input/text";
import { requirePageUser } from "@/lib/plan-guards";
import { safeHttpUrl } from "@/lib/safe-links";

/**
 * What chat's meeting, reminder and company cards show, read when the card is drawn — so a
 * reloaded thread shows today's state (a reminder done since, a meeting moved), and the
 * stored answer only has to keep the directive. Every read is the signed-in user's own rows;
 * an id that is not theirs, or not an id at all, just comes back as nothing.
 */

export type ChatCardFace = { id: string; name: string; photoUrl: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FACES = 5;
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
    .select({ id: contacts.id, fullName: contacts.fullName, preferredName: contacts.preferredName, photoUrl: contacts.profileImageUrl })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), inArray(contacts.id, ids)));
  return new Map(rows.map((r) => [r.id, { id: r.id, name: r.preferredName || r.fullName, photoUrl: r.photoUrl }]));
}

/** In the order the answer named them. */
function inOrder<T extends { id: string }>(ids: string[], rows: T[]): T[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is T => Boolean(r));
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
  const faces = await facesOf(userId, linked);
  return inOrder(wanted, rows).map((e) => {
    const attendees = e.attendees
      .map((a) => (a.contactId ? faces.get(a.contactId) : undefined))
      .filter((f): f is ChatCardFace => Boolean(f))
      .slice(0, FACES);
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
    };
  });
}

/**
 * A past meeting card's "Log notes": one note, logged as a meeting on the day it happened, for
 * each guest who is a contact. The guests are read from the event here, never taken from the
 * client. Returns the new rows so the card's Undo can take them back.
 */
export async function logChatMeetingNotes(eventId: string, notes: string): Promise<{ interactionIds: string[] }> {
  const userId = await requirePageUser("page.contacts");
  const text = typeof notes === "string" ? notes.trim().slice(0, TEXT_LIMITS.shortParagraph) : "";
  const [id] = cleanIds([eventId]);
  if (!text || !id) return { interactionIds: [] };
  const db = await getDb();
  const [event] = await db
    .select({ startAt: calendarEvents.startAt, attendees: calendarEvents.attendees })
    .from(calendarEvents)
    .where(and(eq(calendarEvents.userId, userId), eq(calendarEvents.id, id)));
  if (!event) return { interactionIds: [] };
  const people = [...new Set(event.attendees.map((a) => a.contactId).filter((c): c is string => Boolean(c)))].slice(0, MAX_NOTE_GUESTS);
  const interactionIds: string[] = [];
  for (const contactId of (await facesOf(userId, people)).keys()) {
    const row = await logInteractionForUser(userId, { contactId, rawNotes: text, interactionType: "meeting", interactionDate: event.startAt });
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

export type ChatCompanyCard = { name: string; total: number; people: Array<ChatCardFace & { title: string | null }> };

/**
 * A company the user knows people at, folded the way the answer's roster was (`findOrgRosters`
 * reads the name as a question that mentions it), so the count is the roster's count.
 */
export async function getChatCompanyCard(name: string): Promise<ChatCompanyCard | null> {
  const userId = await requireUserId();
  const clean = typeof name === "string" ? name.trim().slice(0, 120) : "";
  if (!clean) return null;
  const roster = (await findOrgRosters(userId, clean)).find((r) => r.kind === "company");
  if (!roster) return null;
  const shown = roster.people.slice(0, FACES);
  const faces = await facesOf(userId, shown.map((p) => p.id));
  return {
    name: roster.name,
    total: roster.total,
    people: shown.map((p) => ({ id: p.id, name: p.name, title: p.title, photoUrl: faces.get(p.id)?.photoUrl ?? null })),
  };
}
