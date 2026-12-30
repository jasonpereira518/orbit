import { parseLinkedInMessagesCsv, resolveConversations } from "../src/lib/linkedin-messages";
import { LinkedInExportError, parseLinkedInConnectionsCsv } from "../src/lib/linkedin-connections";
import { parseIcsEvents, peopleFromEvent } from "../src/lib/calendar-import";
import type { Contact } from "../src/db/schema";
import { normalizeEmailToCapture, normalizeIcsToCapture, normalizePastedCaptureText } from "../src/lib/capture-ingest";
import { calendarAdapter, calendarMeetingExternalId } from "../src/lib/import-adapters/calendar";
import { calendarExternalIdBase, interactionExternalId } from "../src/lib/ingest/external-id";
import { calendarUploadRows, uploadedCalendarEvents } from "../src/lib/imports/calendar-upload";
import { seriesUidOf } from "../src/lib/recurrence";
import { offsetMinutes } from "../src/lib/events/wall-clock";
import { WINDOWS_ZONES } from "../src/lib/windows-zones";

const csv = `CONVERSATION ID,CONVERSATION TITLE,FROM,SENDER PROFILE URL,TO,DATE,SUBJECT,CONTENT
c1,Jane Doe,Jane Doe,https://www.linkedin.com/in/jane-doe,Me,2024-06-01 12:00:00 UTC,,Hey about the internship
c1,Jane Doe,Me,https://www.linkedin.com/in/me,Jane Doe,2024-06-02 12:00:00 UTC,,Thanks Jane!
c2,Alex Kim,Alex Kim,https://linkedin.com/in/alexkim,Me,2024-07-10T15:00:00Z,,Are you free next week?`;

const { messages } = parseLinkedInMessagesCsv(csv);
if (messages.length !== 3) throw new Error(`expected 3 messages, got ${messages.length}`);

const existing = [
  {
    id: "1",
    userId: "u",
    fullName: "Jane Doe",
    linkedinUrl: "https://www.linkedin.com/in/jane-doe",
    email: null,
    company: null,
    title: null,
  },
] as Contact[];

const conv = resolveConversations(
  messages,
  existing,
  "https://www.linkedin.com/in/me"
);
if (conv.length !== 2) throw new Error(`expected 2 conversations, got ${conv.length}`);
const jane = conv.find((c) => c.conversationTitle === "Jane Doe");
if (!jane?.match?.fullName) throw new Error("Jane should match existing contact");
const alex = conv.find((c) => c.conversationTitle === "Alex Kim");
if (alex?.match) throw new Error("Alex should be unmatched");

const ics = `BEGIN:VCALENDAR
BEGIN:VEVENT
UID:abc
SUMMARY:Coffee with Jane
DTSTART:20240615T150000Z
DTEND:20240615T160000Z
ATTENDEE;CN=Jane Doe:mailto:jane@example.com
END:VEVENT
END:VCALENDAR`;

const events = parseIcsEvents(ics);
if (events.length !== 1) throw new Error(`expected 1 event, got ${events.length}`);
if (events[0].summary !== "Coffee with Jane") throw new Error("bad summary");
if (events[0].attendees[0]?.email !== "jane@example.com") {
  throw new Error("bad attendee email");
}

// Organizer also listed as an ATTENDEE — routine in real ICS exports (Google/Outlook both
// do this for the event creator). Without dedupe by resolved identity, `peopleFromEvent`
// would return this person twice, producing two identical `import_job_rows` for the same
// (event, attendee) pair — see Task 15's review for the duplicate-reminder bug this caused.
const icsWithSelfOrganizer = `BEGIN:VCALENDAR
BEGIN:VEVENT
UID:dup-organizer
SUMMARY:Team sync
DTSTART:20240615T150000Z
DTEND:20240615T160000Z
ORGANIZER;CN=Jane Doe:mailto:jane@example.com
ATTENDEE;CN=Jane Doe:mailto:jane@example.com
ATTENDEE;CN=Sam Lee:mailto:sam@example.com
END:VEVENT
END:VCALENDAR`;
const dupEvents = parseIcsEvents(icsWithSelfOrganizer);
if (dupEvents.length !== 1) throw new Error(`expected 1 event, got ${dupEvents.length}`);
const dedupedPeople = peopleFromEvent(dupEvents[0]);
if (dedupedPeople.length !== 2) {
  throw new Error(
    `expected 2 deduped people (Jane once, Sam once), got ${dedupedPeople.length}: ${JSON.stringify(dedupedPeople)}`
  );
}
if (!dedupedPeople.some((p) => p.email === "jane@example.com")) {
  throw new Error("Jane (organizer + attendee) should still appear once");
}
if (!dedupedPeople.some((p) => p.email === "sam@example.com")) {
  throw new Error("Sam (attendee only) should still appear");
}

// Same identity, resolved two different ways — one entry has only an email, the other only
// a name that happens to match nothing (a stand-in for "one attendee line is email-only, a
// separate one is name-only, and they really are the same person"). This dedupe key can only
// catch exact matches on its own resolved key, not cross-reference email against name, so two
// entries that only share an email dedupe correctly while a name-only + email-only pair for
// the *same* real person does not — documenting that limit here, not just asserting around it.
const sameEmailTwice = peopleFromEvent({
  uid: "dup-email",
  summary: "",
  description: "",
  location: "",
  start: null,
  end: null,
  attendees: [
    { name: "Jane Doe", email: "jane@example.com" },
    { name: "J. Doe", email: "jane@example.com" },
  ],
  organizer: null,
});
if (sameEmailTwice.length !== 1) {
  throw new Error(
    `expected 1 deduped person for two entries sharing an email, got ${sameEmailTwice.length}`
  );
}

// RECURRENCE-ID marks an override VEVENT of one occurrence of a series sharing its UID —
// resolved the same TZID-aware way EXDATE already is, falling back to DTSTART's zone when the
// line carries none. `recurrence.ts`'s `expandEvent`/`expandIcsEvents` are what consume this;
// here we only pin that the parser actually keeps it (it used to drop it entirely, which is
// REGRESSION 1: a rescheduled instance silently replacing the meeting it moved).
const icsWithOverride = `BEGIN:VCALENDAR
BEGIN:VEVENT
UID:series-with-override
SUMMARY:Weekly sync
DTSTART;TZID=America/New_York:20240610T090000
DTEND;TZID=America/New_York:20240610T093000
RRULE:FREQ=WEEKLY;COUNT=3
ATTENDEE;CN=Jane Doe:mailto:jane@example.com
END:VEVENT
BEGIN:VEVENT
UID:series-with-override
RECURRENCE-ID;TZID=America/New_York:20240617T090000
SUMMARY:Weekly sync (moved)
DTSTART;TZID=America/New_York:20240618T140000
DTEND;TZID=America/New_York:20240618T143000
ATTENDEE;CN=Jane Doe:mailto:jane@example.com
END:VEVENT
END:VCALENDAR`;
const overrideEvents = parseIcsEvents(icsWithOverride);
if (overrideEvents.length !== 2) {
  throw new Error(`expected 2 VEVENTs (master + override), got ${overrideEvents.length}`);
}
const [masterEvent, overrideEvent] = overrideEvents;
if (masterEvent!.recurrenceId != null) {
  throw new Error("the master VEVENT must carry no RECURRENCE-ID");
}
if (overrideEvent!.recurrenceId?.toISOString() !== "2024-06-17T13:00:00.000Z") {
  throw new Error(
    `RECURRENCE-ID should resolve against its own TZID like DTSTART does, got ${overrideEvent!.recurrenceId?.toISOString()}`
  );
}
if (overrideEvent!.rrule !== null) {
  throw new Error("an override VEVENT should carry no RRULE of its own");
}

// Outlook names its zones the Windows way. Read as an unknown zone, 9am in New York was logged
// as 9am UTC: four or five hours early, and on the wrong day for an evening meeting.
for (const [tzid, want] of [
  ["Eastern Standard Time", "2024-06-10T13:00:00.000Z"],
  ['"Eastern Standard Time"', "2024-06-10T13:00:00.000Z"],
  ["pacific standard time", "2024-06-10T16:00:00.000Z"],
  ["GMT Standard Time", "2024-06-10T08:00:00.000Z"],
  ["India Standard Time", "2024-06-10T03:30:00.000Z"],
  ["AUS Eastern Standard Time", "2024-06-09T23:00:00.000Z"],
  ['"America/New_York"', "2024-06-10T13:00:00.000Z"],
] as const) {
  const [e] = parseIcsEvents(`BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:w\nSUMMARY:Sync\nDTSTART;TZID=${tzid}:20240610T090000\nDTEND;TZID=${tzid}:20240610T093000\nEND:VEVENT\nEND:VCALENDAR`);
  if (e?.start?.toISOString() !== want || (e.end?.getTime() ?? 0) - e.start.getTime() !== 30 * 60_000) {
    throw new Error(`9:00 in ${tzid} should be ${want}, got ${e?.start?.toISOString()} to ${e?.end?.toISOString()}`);
  }
}
for (const [windows, iana] of Object.entries(WINDOWS_ZONES)) {
  if (offsetMinutes(iana) === null) throw new Error(`${windows} maps to ${iana}, which is not a zone`);
}

// RECURRENCE-ID with no TZID of its own falls back to DTSTART's zone — same rule EXDATE
// already follows.
const icsOverrideNoTzid = `BEGIN:VCALENDAR
BEGIN:VEVENT
UID:series-fallback-tz
SUMMARY:Weekly sync
DTSTART;TZID=America/New_York:20240610T090000
DTEND;TZID=America/New_York:20240610T093000
RRULE:FREQ=WEEKLY;COUNT=3
END:VEVENT
BEGIN:VEVENT
UID:series-fallback-tz
RECURRENCE-ID:20240617T090000
DTSTART;TZID=America/New_York:20240618T140000
DTEND;TZID=America/New_York:20240618T143000
END:VEVENT
END:VCALENDAR`;
const fallbackTzEvents = parseIcsEvents(icsOverrideNoTzid);
if (fallbackTzEvents[1]?.recurrenceId?.toISOString() !== "2024-06-17T13:00:00.000Z") {
  throw new Error(
    `a bare RECURRENCE-ID should still resolve to the right instant, got ${fallbackTzEvents[1]?.recurrenceId?.toISOString()}`
  );
}

// The interaction external-id format is a stored data contract, not an implementation
// detail: `interactions_user_external_uidx` dedupes re-imports and re-syncs on it, so every
// id already written to a database was produced by the literal below. Extracting the formula
// into `src/lib/ingest/external-id.ts` must therefore be byte-identical, and every producer
// must route through it — otherwise re-syncing an already-imported calendar silently doubles
// every meeting instead of updating it. Frozen here against the literal, deliberately, so
// this fails if anyone "tidies" the format.
const FROZEN_UID = "abc-123@google.com";
const FROZEN_CONTACT = "5c1f0e2a-0000-4000-8000-000000000001";
const FROZEN_EXPECTED = `cal:${FROZEN_UID}:${FROZEN_CONTACT}`;

const viaHelper = interactionExternalId(calendarExternalIdBase(FROZEN_UID), FROZEN_CONTACT);
if (viaHelper !== FROZEN_EXPECTED) {
  throw new Error(`external-id helper drifted: expected ${FROZEN_EXPECTED}, got ${viaHelper}`);
}

// The adapter's exported function is what the import engine actually calls; it must still
// agree after being made to delegate.
const viaAdapter = calendarMeetingExternalId(FROZEN_UID, FROZEN_CONTACT);
if (viaAdapter !== FROZEN_EXPECTED) {
  throw new Error(`calendarMeetingExternalId drifted: expected ${FROZEN_EXPECTED}, got ${viaAdapter}`);
}

// Two attendees of one event must not collide — the reason the contact is in the key at all.
const attendeeA = interactionExternalId(calendarExternalIdBase(FROZEN_UID), "contact-a");
const attendeeB = interactionExternalId(calendarExternalIdBase(FROZEN_UID), "contact-b");
if (attendeeA === attendeeB) {
  throw new Error("two attendees of one event produced the same external id");
}

// A LinkedIn export uploaded on the wrong card must say which card it belongs on, and say it
// as a `LinkedInExportError` — the only kind the preview actions forward to the toast.
function refusal(fn: () => unknown): LinkedInExportError {
  try {
    fn();
  } catch (err) {
    if (err instanceof LinkedInExportError) return err;
    throw new Error(`expected a LinkedInExportError, got ${String(err)}`);
  }
  throw new Error("expected the parser to refuse this file");
}
const connectionsCsv = `First Name,Last Name,URL,Email Address,Company,Position,Connected On
Jane,Doe,https://www.linkedin.com/in/jane-doe,,Acme,Engineer,15 Jan 2024`;
const onMessagesCard = refusal(() => parseLinkedInMessagesCsv(connectionsCsv));
if (!/Connections export.*Connections tab/.test(onMessagesCard.message)) {
  throw new Error(`Connections on the Messages card: ${onMessagesCard.message}`);
}
const onConnectionsCard = refusal(() => parseLinkedInConnectionsCsv(csv));
if (!/Messages export.*Messages tab/.test(onConnectionsCard.message)) {
  throw new Error(`Messages on the Connections card: ${onConnectionsCard.message}`);
}
if (refusal(() => parseLinkedInConnectionsCsv("  \n")).message !== "That file is empty") {
  throw new Error("an empty Connections file should say so");
}
// The house voice (see scripts/smoke-toast-copy.ts): these are shown verbatim.
for (const message of [onMessagesCard.message, onConnectionsCard.message]) {
  if (message.endsWith(".") || message.includes("'")) {
    throw new Error(`refusal breaks the toast voice: ${message}`);
  }
}
// A Connections file the parser accepts is still accepted.
if (parseLinkedInConnectionsCsv(connectionsCsv).rows.length !== 1) {
  throw new Error("a real Connections export should still parse");
}

function same(label: string, got: unknown, want: unknown) {
  if (got !== want) throw new Error(`${label}: expected ${String(want)}, got ${String(got)}`);
}

/**
 * Email and calendar files dropped on Capture. A real .eml is MIME: encoded names, base64 or
 * quoted-printable parts. Read raw, the model was handed base64 and named someone
 * "=?UTF-8?B?…?=". And the day is the user's, wherever the server is.
 */
async function captureFiles() {
  const NY = "America/New_York";
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
  const multipart = [
    `From: =?UTF-8?B?${b64("José Álvarez")}?= <jose@example.com>`,
    "To: Me <me@example.com>,",
    " Ann Lee <ann@example.com>",
    `Subject: =?UTF-8?B?${b64("Café on Friday")}?=`,
    "Date: Wed, 04 Nov 2026 01:00:00 +0000",
    "MIME-Version: 1.0",
    'Content-Type: multipart/alternative; boundary="b1"',
    "",
    "--b1",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64("Great meeting you at the summit.\n\nOn Tue, Nov 3, 2026 Me wrote:\n> old words\n"),
    "--b1",
    "Content-Type: text/html; charset=utf-8",
    "",
    "<p>Great meeting you</p>",
    "--b1--",
    "",
  ].join("\r\n");
  const mail = await normalizeEmailToCapture(Buffer.from(multipart), NY);
  same("the sender's name is decoded", mail.hints.seedPeople?.[0]?.name, "José Álvarez");
  same("a folded To line keeps everyone", mail.hints.seedPeople?.some((p) => p.email === "ann@example.com"), true);
  same("the body is decoded", mail.text.includes("Great meeting you at the summit."), true);
  same("the subject is decoded", mail.text.includes("Subject: Café on Friday"), true);
  same("nothing encoded is left", /=\?UTF-8|--b1|Content-Transfer/i.test(mail.text), false);
  same("the quoted reply is still dropped", mail.text.includes("old words"), false);
  same("an evening email is dated that evening", mail.hints.eventDate, "2026-11-03");
  // The result is read once more on its way to the model; the day must survive that.
  same("and stays so on a second read", (await normalizePastedCaptureText(mail.text, NY)).hints.eventDate, "2026-11-03");

  const htmlOnly = await normalizeEmailToCapture(
    "From: a@example.com\r\nSubject: Hi\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n<style>p{color:red}</style><p>Lunch at caf=C3=A9 R&amp;D</p><p>Bye</p>",
    NY
  );
  same("an HTML-only email is read as text", /Lunch at café R&D\s+Bye/.test(htmlOnly.text) && !/[<>]|color/.test(htmlOnly.text.split("\n\n").slice(1).join("")), true);

  const plain = await normalizePastedCaptureText("From: Sam <sam@example.com>\nSubject: Hello\nDate: Tue, Nov 3, 2026 2:00 AM\n\nSee you soon", NY);
  same("a pasted email with no zone keeps the day it says", plain.hints.eventDate, "2026-11-03");
  same("and its words", plain.text.includes("See you soon"), true);

  const event = (start: string) => `BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:x\nSUMMARY:Dinner\nDTSTART${start}\nEND:VEVENT\nEND:VCALENDAR`;
  const utc = normalizeIcsToCapture(event(":20261104T010000Z"), NY);
  same("an 8pm New York event is that day", utc.hints.eventDate, "2026-11-03");
  same("and the model is told so", utc.text.includes("When: Tuesday 2026-11-03 20:00"), true);
  same("an all-day event keeps its date", normalizeIcsToCapture(event(";VALUE=DATE:20261103"), NY).hints.eventDate, "2026-11-03");
  same("an event with no zone is on the user's clock", normalizeIcsToCapture(event(":20261103T010000"), NY).hints.eventDate, "2026-11-03");
  for (const zone of ["Eastern Standard Time", "EST", "America/New_York"]) {
    const named = normalizeIcsToCapture(event(`;TZID=${zone}:20261103T200000`), NY).text;
    same(`8pm in "${zone}" is 8pm`, named.includes("When: Tuesday 2026-11-03 20:00"), true);
  }
}

/** A calendar file dropped on /imports: which meetings it logs, and on whom. */
function calendarUploads() {
  const now = new Date("2026-12-16T12:00:00Z"); // a Wednesday
  const ics = (...events: string[][]) =>
    ["BEGIN:VCALENDAR", ...events.flatMap((lines) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"]), "END:VCALENDAR"].join("\n");
  const read = (text: string, selfEmails: string[] = []) => uploadedCalendarEvents({ kind: "ics", text, selfEmails, now }).events;
  const days = (events: Array<{ start: Date | null }>) => events.map((e) => e.start?.toISOString().slice(0, 10)).sort();

  // A weekly 1:1 that began three years ago: its one VEVENT is dated outside the two-year window.
  const weekly = read(
    ics(
      ["UID:weekly", "SUMMARY:Dana 1:1", "DTSTART;TZID=America/New_York:20231206T100000", "DTEND;TZID=America/New_York:20231206T103000", "RRULE:FREQ=WEEKLY", "EXDATE;TZID=America/New_York:20261125T100000", "ATTENDEE;CN=Dana Lee:mailto:dana@x.example"],
      ["UID:weekly", "RECURRENCE-ID;TZID=America/New_York:20261209T100000", "SUMMARY:Dana 1:1 (moved)", "DTSTART;TZID=America/New_York:20261210T150000", "ATTENDEE;CN=Dana Lee:mailto:dana@x.example"],
      ["UID:weekly", "RECURRENCE-ID;TZID=America/New_York:20261202T100000", "SUMMARY:Dana 1:1", "STATUS:CANCELLED", "DTSTART;TZID=America/New_York:20261202T100000", "ATTENDEE;CN=Dana Lee:mailto:dana@x.example"]
    )
  );
  same("an uploaded weekly meeting is every week it happened", weekly.length > 95 && weekly.length < 110, true);
  same(
    "with the moved one moved, and the skipped and cancelled ones gone",
    days(weekly).filter((d) => d! >= "2026-11-15").join(" "),
    "2026-11-18 2026-12-10 2026-12-16 2026-12-23"
  );
  same("every one has its own id", new Set(weekly.map((e) => e.uid)).size, weekly.length);

  // Two years of a daily meeting is more than one expansion returns, and it fills from the old end.
  const daily = read(ics(["UID:daily", "SUMMARY:Daily", "DTSTART:20200101T090000Z", "RRULE:FREQ=DAILY", "ATTENDEE:mailto:dana@x.example"]));
  same("a daily meeting reaches this week", days(daily).includes("2026-12-15") && days(daily).includes("2025-01-05"), true);
  same("each day once", new Set(days(daily)).size, daily.length);

  const guests = "ATTENDEE;CN=Dana Lee;PARTSTAT=ACCEPTED:mailto:dana@x.example";
  const oneOffs = ics(
    ["UID:kept", "SUMMARY:Coffee", "DTSTART:20261201T100000Z", "ATTENDEE;PARTSTAT=ACCEPTED:mailto:me@x.example", guests],
    ["UID:off", "SUMMARY:Coffee", "STATUS:CANCELLED", "DTSTART:20261202T100000Z", guests],
    ["UID:no", "SUMMARY:Coffee", "DTSTART:20261203T100000Z", "ATTENDEE;PARTSTAT=DECLINED:mailto:Me@x.example", guests],
    ["UID:undated", "SUMMARY:Coffee", guests]
  );
  same(
    "cancelled, declined and undated events are not logged",
    read(oneOffs, ["me@x.example"]).map((e) => e.uid).join(),
    "kept"
  );
  same("a guest's own no is not the user's", read(ics(["UID:g", "SUMMARY:Coffee", "DTSTART:20261203T100000Z", "ATTENDEE;PARTSTAT=ACCEPTED:mailto:me@x.example", "ATTENDEE;PARTSTAT=DECLINED:mailto:dana@x.example"]), ["me@x.example"]).length, 1);

  // One follow-up per series: only its latest past meeting asks for one.
  const asking = calendarUploadRows(weekly, true, now).filter((r) => r.createFollowUps);
  same("only a series' latest past meeting asks for a follow-up", asking.map((r) => r.start?.slice(0, 10)).join(), "2026-12-10");
  const [reminder] = calendarAdapter.reminders!({ ...asking[0], start: new Date(Date.now() - 86_400_000).toISOString() }, "contact-1", "u");
  same("its follow-up names the series, so next month's upload adds no second one", String(reminder.description).endsWith("Event weekly") && seriesUidOf(asking[0].eventUid) === "weekly" && asking[0].eventUid !== "weekly", true);
  same("follow-ups turned off stay off", calendarUploadRows(weekly, false, now).some((r) => r.createFollowUps), false);

  const csvEvents = (text: string) => uploadedCalendarEvents({ kind: "csv", text, selfEmails: [], now }).events;
  // Outlook's own header row.
  const outlook = csvEvents(
    [
      '"Subject","Start Date","Start Time","End Date","End Time","All day event","Meeting Organizer","Required Attendees","Optional Attendees","Description","Location"',
      '"Roadmap","12/1/2026","10:00:00 AM","12/1/2026","10:30:00 AM","False","Lee, Dana","Park, Sam; Ana Ruiz","bo@x.example","",""',
    ].join("\n")
  );
  same(
    "Outlook's organizer and attendee columns are read, names with commas whole",
    outlook[0]?.attendees.map((a) => a.email || a.name).join(" | "),
    "Park, Sam | Ana Ruiz | bo@x.example | Lee, Dana"
  );
  const addresses = csvEvents('Subject,Start Date,Required Attendees,Organizer\nSync,12/1/2026,"dana@x.example, bo@x.example",ana@x.example');
  same("addresses in those columns still split on commas", addresses[0]?.attendees.map((a) => a.email).join(" | "), "dana@x.example | bo@x.example | ana@x.example");
  const google = csvEvents("Title,Start,Guests\nCoffee,2026-12-01 10:00,\"dana@x.example, Sam Park\"");
  same("a Guests column still splits on commas", google[0]?.attendees.map((a) => a.email || a.name).join(" | "), "dana@x.example | Sam Park");
  same("a row whose date can't be read is left out, not logged as today", csvEvents("Title,Start,Guests\nCoffee,sometime,dana@x.example").length, 0);
}
calendarUploads();

captureFiles().then(
  () => {
    console.log("parser smoke tests passed");
    process.exit(0);
  },
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
