import type { ParsedCalendarEvent } from "@/lib/calendar-import";
import { isEventPlatformInvite } from "@/lib/events/discovery/from-calendar";
import { displayNameFor } from "@/lib/names/from-identifier";
import { nameKey } from "@/lib/names/key";

const NETWORKING_TITLE =
  /\b(1\s*[:/.-]?\s*1|one[-\s]?on[-\s]?one|coffee|catch[-\s]?up|catchup|intro(duction)?|networking|coffee chat|get to know|office hours|informational|mentor|meet(?:ing)?\s+with|chat\s+with|lunch\s+with|dinner\s+with|sync\s+with|call\s+with|walk\s+with|zoom\s+with|hang\s+with)\b/i;

const EXCLUDE_TITLE =
  /\b(all[\s-]?hands|stand[\s-]?up|standup|sprint|retro(spective)?|planning|all team|team meeting|staff meeting|interview panel|focus time|ooo|out of office|pto|vacation|holiday|birthday|block|hold|busy|doctor|dentist|flight|travel|commute|gym|workout|haircut)\b/i;

/** A word of a name: "José", "McDonald", "O'Neil", "Smith-Jones", and not "NYC". */
const WORD = String.raw`\p{Lu}(?:\p{Ll}|['’-]?\p{Lu}(?=\p{Ll}))+`;
const upTo = (more: number) => String.raw`(${WORD}(?:\s+${WORD}){0,${more}})`;
/** The name ends here, and is not the first part of one: "Anna" of "Anna O'Neil", "Maya" of "Maya's team". */
const ENDS = String.raw`(?!\p{L}|['’-]\p{L}|\s+\p{Lu}['’]?\p{Ll})`;

const PERSON_NAME = new RegExp(`^${upTo(3)}$`, "u");

export type EventClassification = {
  keep: boolean;
  reason: string;
  kind: "one_on_one" | "networking" | "skip";
  counterpartCount: number;
};

function durationMinutes(event: ParsedCalendarEvent) {
  if (!event.start || !event.end) return null;
  return (event.end.getTime() - event.start.getTime()) / 60000;
}

/**
 * People on the event excluding the calendar owner.
 * Google Calendar ICS feeds usually omit ATTENDEE lines; the ORGANIZER is the
 * calendar owner, not a guest — so we only use organizer when real attendees exist
 * and self emails weren't provided to filter them.
 */
export function counterpartsOf(
  event: ParsedCalendarEvent,
  selfEmails: string[] = []
) {
  const self = new Set(
    selfEmails.map((e) => e.trim().toLowerCase()).filter(Boolean)
  );
  const attendees = event.attendees.filter((p) => p.email || p.name);
  const people =
    attendees.length > 0
      ? [
          ...attendees,
          // Organizer may also be listed; include only if not clearly self
          ...(event.organizer ? [event.organizer] : []),
        ]
      : // No attendees (typical Google ICS) — never treat organizer as a guest
        [];

  const seen = new Set<string>();
  const counterparts: Array<{ name: string; email: string }> = [];

  for (const person of people) {
    const email = (person.email || "").toLowerCase();
    const key = email || person.name.toLowerCase();
    if (!key || seen.has(key)) continue;
    if (email && self.has(email)) continue;
    seen.add(key);
    counterparts.push({
      name: displayNameFor({ name: person.name, email }),
      email,
    });
  }

  return counterparts;
}

/**
 * The calendar owner's own answer: what the source reported as theirs, else the answer on their
 * own line. An .ics invite to several people carries every guest's `PARTSTAT`, and only the
 * address says which one is the owner's.
 */
export function ownResponse(event: ParsedCalendarEvent, selfEmails: string[] = []): string | null {
  if (event.selfResponse) return event.selfResponse;
  const self = new Set(selfEmails.map((e) => e.trim().toLowerCase()).filter(Boolean));
  const answers = event.attendees.flatMap((a) => (a.partstat && self.has(a.email.toLowerCase()) ? [a.partstat] : []));
  // Invited at two addresses, they may decline one and go by the other.
  return answers.find((a) => /^(accepted|tentative)$/i.test(a)) ?? answers.find((a) => /^declined$/i.test(a)) ?? answers[0] ?? null;
}

/** Pull guest names/emails from DESCRIPTION when ATTENDEE is missing (Google ICS). */
export function peopleFromDescription(description: string): EventPerson[] {
  if (!description.trim()) return [];

  const people: EventPerson[] = [];
  const seen = new Set<string>();

  const add = (name: string, email: string, knownOnly = !email) => {
    const key = (email || name).toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    people.push({ name: displayNameFor({ name, email }), email, knownOnly });
  };

  // "Guests: Jane Doe <jane@x.com>, Bob <bob@y.com>"
  const guestsLine = description.match(
    /(?:^|\n)\s*Guests?:\s*([^\n]+)/i
  )?.[1];
  if (guestsLine) {
    for (const part of guestsLine.split(/[,;]/)) {
      const email =
        part.match(/<([^>]+@[^>]+)>/)?.[1]?.toLowerCase() ||
        part.match(/([\w.+-]+@[\w.-]+)/)?.[1]?.toLowerCase() ||
        "";
      const name = part
        .replace(/<[^>]+>/, "")
        .replace(/[\w.+-]+@[\w.-]+/, "")
        .replace(/[<>]/g, "")
        .trim();
      if (name || email) add(name, email);
    }
  }

  // mailto: links scattered in the description
  for (const match of description.matchAll(/mailto:([\w.+-]+@[\w.-]+)/gi)) {
    add("", match[1].toLowerCase(), true);
  }

  return people;
}

function describedPeople(event: ParsedCalendarEvent, selfEmails: string[]) {
  const self = new Set(selfEmails.map((e) => e.trim().toLowerCase()));
  return peopleFromDescription(event.description || "").filter((p) => !p.email || !self.has(p.email.toLowerCase()));
}

export type EventPerson = {
  name: string;
  email: string;
  /**
   * Too little to make a contact of: a name alone, off the title or a guest list, or an address
   * the description only links to. "1:1 Weekly Sync" names nobody, and a contact made from a
   * name alone would be made again after each rename, merge or delete.
   */
  knownOnly?: boolean;
};

/**
 * Who an event was with, for every calendar that logs meetings: its guests, else the people its
 * description lists, else the one its title names. The last two are all a Google calendar link
 * has, and `classifyCalendarEvent` keeps events on them. Never the user, whose own name on an
 * address Orbit has not seen is still theirs.
 */
export function peopleOnEvent(
  event: ParsedCalendarEvent,
  selfEmails: string[] = [],
  ownName: string | null = null
): EventPerson[] {
  const own = nameKey(ownName ?? "");
  const others = (people: EventPerson[]) =>
    people.filter((p) => !own || (nameKey(p.name) !== own && !(p.knownOnly && own.startsWith(`${nameKey(p.name)} `))));
  const listed = others(counterpartsOf(event, selfEmails));
  if (listed.length > 0) return listed;
  const described = others(describedPeople(event, selfEmails));
  if (described.length > 0) return described;
  const name = nameFromNetworkingTitle(event.summary || "");
  return others(name ? [{ name, email: "", knownOnly: true }] : []);
}

/**
 * Keep events that look like 1:1s or networking, drop obvious team/admin noise.
 * Google ICS often has titles only (no attendees) — those still count when the
 * title names a person or uses networking language.
 */
export function classifyCalendarEvent(
  event: ParsedCalendarEvent,
  selfEmails: string[] = []
): EventClassification {
  const title = (event.summary || "").trim();
  const fromAttendees = counterpartsOf(event, selfEmails);
  const counterparts = fromAttendees.length > 0 ? fromAttendees : describedPeople(event, selfEmails);
  const count = counterparts.length;
  const minutes = durationMinutes(event);
  const titleName = nameFromNetworkingTitle(title);

  // An event-platform invite is not a meeting, and reading it as one was actively wrong.
  //
  // A Luma or Partiful invite carries the platform's mailer as its organiser, so
  // `counterpartsOf` produced exactly one "counterpart" and this function classified a
  // 200-person party as a 1:1 — which then created a contact named "invites" or "calendar",
  // logged a meeting that never happened, and scheduled a follow-up nudge to a mailbox.
  //
  // These now go to `src/lib/events/discovery/`, where an event is an event.
  if (isEventPlatformInvite(event)) {
    return {
      keep: false,
      reason: "Event-platform invite — tracked in Events, not as a meeting",
      kind: "skip",
      counterpartCount: count,
    };
  }

  // The user's own answer. A meeting they declined did not happen for them, and a cancelled
  // one did not happen at all — both used to be kept on title and attendee count alone,
  // creating the contact, logging the meeting and scheduling a follow-up.
  const response = (ownResponse(event, selfEmails) || "").toLowerCase();
  if (response === "declined") {
    return { keep: false, reason: "You declined it", kind: "skip", counterpartCount: count };
  }
  if ((event.status || "").toLowerCase() === "cancelled") {
    return { keep: false, reason: "The event was cancelled", kind: "skip", counterpartCount: count };
  }

  if (EXCLUDE_TITLE.test(title)) {
    return {
      keep: false,
      reason: "Looks like a team/admin or personal block",
      kind: "skip",
      counterpartCount: count,
    };
  }

  // Explicit networking / 1:1 language in the title
  if (NETWORKING_TITLE.test(title)) {
    if (count === 0 || count <= 3) {
      return {
        keep: true,
        reason: "Title suggests a 1:1 or networking chat",
        kind: count === 1 ? "one_on_one" : "networking",
        counterpartCount: count || (titleName ? 1 : 0),
      };
    }
  }

  // Classic 1:1: exactly one other person, reasonable duration
  if (count === 1) {
    if (minutes !== null && (minutes < 10 || minutes > 180)) {
      return {
        keep: false,
        reason: "Single attendee but unusual duration",
        kind: "skip",
        counterpartCount: count,
      };
    }
    return {
      keep: true,
      reason: "One other attendee (likely 1:1)",
      kind: "one_on_one",
      counterpartCount: count,
    };
  }

  // Small meeting with 2 others + networking-ish duration
  if (count === 2 && minutes !== null && minutes >= 20 && minutes <= 90) {
    if (/\b(with|intro|meet|coffee|chat)\b/i.test(title)) {
      return {
        keep: true,
        reason: "Small meeting that looks like an intro",
        kind: "networking",
        counterpartCount: count,
      };
    }
  }

  // Title like "Jane Doe <> Jason" or "Jane / Jason"
  if (/\b\w+\s*[<>/|]+\s*\w+\b/.test(title) && count <= 2) {
    return {
      keep: true,
      reason: "Title looks like a paired 1:1",
      kind: "one_on_one",
      counterpartCount: count || 1,
    };
  }

  // Google ICS: no guests, title is just a person name + short meeting
  if (count === 0 && titleName) {
    if (minutes === null || (minutes >= 15 && minutes <= 120)) {
      return {
        keep: true,
        reason: "Title names a person (likely 1:1; calendar feed had no guests)",
        kind: "one_on_one",
        counterpartCount: 1,
      };
    }
  }

  return {
    keep: false,
    reason: "Does not look like a 1:1 or networking event",
    kind: "skip",
    counterpartCount: count,
  };
}

const NAME_IN_TITLE = [
  // "Coffee with Jane Doe", "Meeting with Jane", "Call with Jane D"
  new RegExp(String.raw`\b(?:with|\/|<>)\s+${upTo(3)}${ENDS}`, "u"),
  // "1:1 Jane Doe", "1-1 Jane Doe"
  new RegExp(String.raw`\b1\s*[:\/.\-]?\s*1\s+${upTo(3)}${ENDS}`, "u"),
  // "Jane Doe 1:1"
  new RegExp(String.raw`^${upTo(3)}\s+1\s*[:\/.\-]?\s*1\b`, "u"),
  // "Jane Doe <> Jason" / "Jane / Jason"
  new RegExp(String.raw`^${upTo(1)}\s*[<>\/\|]+\s*\p{Lu}`, "u"),
  // "Call: Jane Doe" / "Sync - Jane Doe"
  new RegExp(String.raw`^(?:[Cc]all|[Ss]ync|[Cc]hat|[Mm]eet(?:ing)?|[Zz]oom|[Ii]ntro)\s*[:\-–—]\s*${upTo(3)}${ENDS}`, "u"),
];

/**
 * Extract a person name from titles when attendees are missing
 * (common with Google Calendar ICS).
 */
export function nameFromNetworkingTitle(summary: string): string | null {
  const cleaned = summary
    .replace(/\s*[\([{].*?[)\]}]\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || EXCLUDE_TITLE.test(cleaned)) return null;

  for (const pattern of NAME_IN_TITLE) {
    const match = cleaned.match(pattern);
    if (match?.[1] && !EXCLUDE_TITLE.test(match[1])) {
      return match[1].trim();
    }
  }

  // Entire title is a plausible person name ("Jane Doe")
  if (PERSON_NAME.test(cleaned) && cleaned.includes(" ")) {
    return cleaned;
  }

  return null;
}
