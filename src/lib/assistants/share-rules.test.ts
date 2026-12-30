import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import type { ContactJobChangeKind } from "@/db/schema";
import type { FieldSources } from "@/lib/contact-fields";
import { jobChangeSentence } from "@/lib/contact-profile-format";
import { DEMO_SOURCE } from "@/lib/demo-data/seed";
import type { RadarEvidence, RadarProof } from "@/lib/radar/types";
import {
  cardTouchesMail,
  hasHeldFields,
  isEmail,
  isMailConversation,
  isMailRecruiter,
  isMailReminder,
  isMailReport,
  isPassageSource,
  loggedEventId,
  mayNameEvent,
  mayNameFirm,
  mayQuote,
  maySaySuggestion,
  mayShareSubject,
  SAMPLE_SOURCE,
  sharedFields,
  sharedJobMove,
  sharedJobSignal,
  sharedReminder,
  sharedSummary,
  textClassOf,
  type ConversationRow,
  type RecruiterLinkOrigin,
  type ReminderRow,
} from "./share-rules";

const row = (over: Partial<ConversationRow>): ConversationRow => ({
  interactionType: "note",
  source: null,
  direction: null,
  externalId: null,
  aiSummary: null,
  ...over,
});

const mailReminder: ReminderRow = {
  title: "Send the deck",
  description: "They asked for it",
  createdBy: "ai",
  reminderType: "ai_suggested",
  origin: "implied",
  itemHash: "abc",
  noteBatchId: null,
  sourceInteractionId: null,
  importId: null,
};

describe("conversation text", () => {
  it("never repeats mail, message or unlisted text", () => {
    for (const [source, direction, want] of [
      ["gmail_activity", "in", "Email received"], ["inbound_mail", "out", "Email sent"],
      ["gmail_activity", null, "Email"],
      ["linkedin_messages", "in", "LinkedIn message received"], ["whatsapp", "out", "WhatsApp message sent"],
      ["imessage", null, "iMessage"],
      ["api:abc", null, null], ["made_up_source", null, null],
    ] as const) assert.equal(sharedSummary(row({ source, direction, aiSummary: "SECRET" })), want);
  });

  it("keeps what Orbit or the person wrote", () => {
    assert.equal(sharedSummary(row({ source: "capture", aiSummary: "Talked about the PM role" })), "Talked about the PM role");
    assert.equal(sharedSummary(row({ source: "mcp", externalId: "email-send:1:2", aiSummary: "Emailed: Hello" })), "Emailed: Hello");
    for (const source of ["follow_up", "outreach:email", "linkedin_export", "google_calendar", "event:luma"]) {
      assert.equal(sharedSummary(row({ source, aiSummary: "Kept" })), "Kept");
    }
  });

  it("gives an own send's words only while they are Orbit's line about a new message", () => {
    const sends = [
      { source: "email_send" }, { source: "chat_send" }, { source: "follow_up", externalId: "email-send:1:2" }, { source: "mcp", externalId: "mcp:send:1" },
    ];
    const say = (aiSummary: string | null) => sends.map((send) => sharedSummary(row({ ...send, interactionType: "email", direction: "out", aiSummary })));
    for (const subject of ["Lunch on Friday", "(no subject)", "Regarding Friday", "Reach: the plan", "Svelte: a talk", "Forward: march", "About Re: the plan", "Following up · Maya", "Vs 2026: plans", "Reminder: x", "Re 2: x"]) {
      assert.deepEqual(say(`Emailed: ${subject}`), sends.map(() => `Emailed: ${subject}`));
    }
    for (const held of [
      "Emailed: Re: SECRET", "Emailed: RE : SECRET", "Emailed: re:SECRET", "Emailed: Aw: SECRET", "Emailed: SV: SECRET", "Emailed:  Re: SECRET", "Emailed: \u00a0Re: SECRET",
      "Emailed: Re: (no subject)", "Emailed: Fwd: SECRET", "Emailed: FW: SECRET", "Emailed: WG: SECRET", "Emailed: [Fwd: SECRET]",
      "Emailed: Re[2]: SECRET", "Emailed: RE [12] : SECRET", "Emailed: Re(3): SECRET", "Emailed: Fwd[2]: SECRET",
      "Told them SECRET is fine", "emailed: SECRET", "Emailed SECRET", " Emailed: SECRET", "Sent from Chat: SECRET",
    ]) {
      assert.deepEqual(say(held), sends.map(() => "Email sent"), String(held));
      for (const send of sends) {
        const sent = row({ ...send, interactionType: "email", aiSummary: held });
        assert.deepEqual([mayQuote(sent), isEmail(sent), isMailConversation(sent, new Set()), isPassageSource(sent)], [false, true, true, false], String(held));
        assert.equal(sharedSummary(sent), "Email sent", "a send that doesn't say which way it went");
      }
    }
    for (const none of [null, ""]) {
      // An assistant's draft approved before the outbox was logged without a line, and the owner can clear one.
      for (const send of sends) {
        const sent = row({ ...send, interactionType: "email", aiSummary: none, rawNotes: "Re: SECRET" });
        assert.deepEqual([textClassOf(sent), sharedSummary(sent), mayQuote(sent), isMailConversation(sent, new Set()), isPassageSource(sent)], ["mail", "Email sent", false, true, false], `${send.source} ${none}`);
      }
    }
    assert.equal(isPassageSource(row({ source: "mcp", externalId: "mcp:send:1", aiSummary: "Emailed: Lunch" })), false);
  });

  it("never gives the words of an email to a recruiter", () => {
    for (const externalId of ["email-send:1:2", null]) {
      for (const aiSummary of ["Emailed: SECRET", "Emailed: Re: SECRET", "SECRET", null]) {
        const sent = row({ source: "recruiter_send", externalId, interactionType: "email", aiSummary });
        assert.deepEqual([textClassOf(sent), sharedSummary(sent), mayQuote(sent), isMailConversation(sent, new Set())], ["mail", "Email sent", false, true], String(aiSummary));
      }
    }
  });

  it("gives a sent email's subject only when the owner's words are in it", () => {
    const send = { origin: "compose", subject: "Lunch", inReplyToRfcId: null } as const;
    for (const origin of ["compose", "follow_up", "chat", "agent"] as const) assert.equal(mayShareSubject({ ...send, origin }), true, origin);
    for (const held of [{ origin: "recruiter" }, { subject: "Re: x" }, { subject: "Re[2]: x" }, { inReplyToRfcId: "<1@mail.example>" }] as const) {
      assert.equal(mayShareSubject({ ...send, ...held }), false, JSON.stringify(held));
    }
  });

  it("holds li-event text but keeps job moves", () => {
    assert.equal(sharedSummary(row({ source: "ai_derived", interactionType: "reach_out", aiSummary: "SECRET" })), "Message");
    assert.equal(sharedSummary(row({ source: "ai_derived", interactionType: "job_change", aiSummary: "Joined Figma", rawNotes: "Joined Figma" })), "Joined Figma");
  });

  it("says nothing of a job move whose line is no longer the one Orbit wrote", () => {
    const move = { source: "ai_derived", interactionType: "job_change" };
    for (const [written, reworded] of [
      ["Joined Newco as Lead (from Heldco)", "Joined Newco as Lead from Heldco"],
      ["New role at Newco: Lead (was Analyst)", "New role at Newco: Lead, previously Analyst"],
      ["Left Heldco (Analyst)", "Left Heldco, where they were an Analyst"],
    ]) {
      assert.notEqual(sharedSummary(row({ ...move, aiSummary: written, rawNotes: written })), null, written);
      assert.equal(sharedSummary(row({ ...move, aiSummary: reworded, rawNotes: written })), null, reworded);
      // A reader that forgot to select the notes can't tell, so it says nothing either.
      assert.equal(sharedSummary(row({ ...move, aiSummary: written })), null, `${written}, notes not read`);
      assert.equal(sharedSummary(row({ ...move, aiSummary: written, rawNotes: null })), null, `${written}, no notes`);
    }
  });

  it("tells only the new half of a job move", () => {
    // Every kind, so a new one or a change of wording has to be looked at here.
    const kinds: Record<ContactJobChangeKind, true> = { joined: true, left: true, title_change: true };
    const olds = ["Heldco", "Heldco (UK)", "The Held (from Old) Co", "Held (was Older)", "Held: Co", "Joined Held"];
    const news = ["Newco", "Newco (UK) Ltd", "Newco (EMEA) (Sales)"];
    for (const kind of Object.keys(kinds) as ContactJobChangeKind[])
      for (const fromOrg of kind === "left" ? olds : [null, ...olds])
        for (const fromTitle of [null, "Held Analyst", "Held (Interim)", "Held Lead (was Held Intern)"])
          for (const toOrg of news)
            for (const toTitle of kind === "joined" ? [null, "Lead", "Lead (UK)"] : ["Lead", "Lead (UK)"]) {
              const move = kind === "left" ? { toOrg: null, toTitle: null } : { toOrg, toTitle };
              const full = jobChangeSentence({ kind, fromOrg, fromTitle, ...move });
              const want = kind === "left" ? "Left their last job" : jobChangeSentence({ kind, fromOrg: null, fromTitle: null, ...move });
              assert.equal(sharedJobMove(full), want, full);
              assert.equal(sharedSummary(row({ source: "ai_derived", interactionType: "job_change", aiSummary: full, rawNotes: full })), want);
            }
    // A new employer that reads like an old one loses its end, never the other way round.
    assert.equal(sharedJobMove("Joined Newco (from Labs) (from Heldco)"), "Joined Newco");
    for (const other of ["Moved from Heldco to Newco", "New role at Heldco", "", null]) assert.equal(sharedJobMove(other), null);
  });

  it("names a job signal's company only when the person may be shown there", () => {
    const signal = { title: "2 new roles at Acme, Inc.", body: "Ada works there — Intern, Analyst" };
    const quiet = { title: "New roles at a company linked to Ada", body: null };
    assert.deepEqual(sharedJobSignal(signal, { name: "Ada", company: "Acme" }), signal);
    for (const company of [null, "", "Newco"]) assert.deepEqual(sharedJobSignal(signal, { name: "Ada", company }), quiet);
    assert.deepEqual(sharedJobSignal({ title: "Acme is hiring", body: "x" }, { name: "Ada", company: "Acme" }), quiet);
  });

  it("gives a suggestion's words only for a kind that is known to be safe", () => {
    for (const type of ["dormant_high_value", "post_event", "linkedin_thread_quiet", "awaiting_reply"]) assert.equal(maySaySuggestion(type), true, type);
    // Job news is written again, and anything else waits until someone has decided.
    for (const type of ["job_change_congrats", "job_posting_signal", "score_bump", "a_new_kind", "toString", "", undefined]) assert.equal(maySaySuggestion(type), false, String(type));
  });

  it("quotes only the classes Orbit, the person or a calendar wrote", () => {
    for (const [want, over, quotable] of [
      ["note", { source: "capture" }, true],
      ["orbit", { source: "follow_up" }, true],
      ["calendar", { source: "google_calendar" }, true],
      ["own_send", { source: "email_send", aiSummary: "Emailed: Lunch" }, true],
      ["mail", { source: "gmail_activity" }, false],
      ["message", { source: "whatsapp" }, false],
      ["raw", { source: "made_up_source" }, false],
    ] as const) {
      assert.equal(textClassOf(row(over)), want);
      assert.equal(mayQuote(row(over)), quotable, want);
    }
  });

  it("reads Orbit's sample conversations as ones with no source", () => {
    assert.equal(SAMPLE_SOURCE, DEMO_SOURCE);
    for (const interactionType of ["note", "call", "intro", "event"]) {
      assert.equal(textClassOf(row({ source: SAMPLE_SOURCE, interactionType })), "note", interactionType);
    }
    for (const interactionType of ["email", "message", "linkedin_message"]) {
      assert.equal(textClassOf(row({ source: SAMPLE_SOURCE, interactionType })), "raw", interactionType);
    }
  });

  it("only class note can become a passage", () => {
    assert.equal(isPassageSource(row({ source: null, interactionType: "note" })), true);
    assert.equal(isPassageSource(row({ source: null, interactionType: "linkedin_message" })), false);
    assert.equal(isPassageSource(row({ source: null, interactionType: "email" })), false);
    assert.equal(isPassageSource(row({ source: "mcp", externalId: "email-send:1:2" })), false);
    assert.equal(isPassageSource(row({ source: "google_calendar" })), false);
    assert.equal(isPassageSource(row({ source: null, interactionType: "job_change" })), false);
  });
});

describe("contact fields", () => {
  it("holds signature fields, and the title of someone added from the inbox", () => {
    const p = sharedFields({ source: "email_intel", fieldSources: { phone: { s: "signature", at: "" } }, email: "a@b.co", title: "VP", phone: "1" });
    assert.deepEqual([p.email, p.title, p.phone], ["a@b.co", null, null]);
    assert.equal(sharedFields({ source: "email_intel", fieldSources: { title: { s: "user", at: "" } }, title: "VP" }).title, "VP");
    assert.equal(sharedFields({ source: "inbound_mail", fieldSources: null, company: "Acme" }).company, null);
  });

  it("holds a stamp it does not know", () => {
    const fieldSources = { title: { s: "mail_scan", at: "" } } as unknown as FieldSources;
    assert.equal(sharedFields({ source: "manual", fieldSources, title: "VP" }).title, null);
  });

  it("holds only signature fields for everyone else, and leaves the input alone", () => {
    const person = { source: "manual", fieldSources: { phone: { s: "signature" as const, at: "" } }, title: "VP", phone: "1", name: "A" };
    assert.deepEqual(sharedFields(person), { ...person, phone: null });
    assert.equal(person.phone, "1");
    assert.ok(!("company" in sharedFields(person)));
  });
});

describe("reminders", () => {
  it("a reminder made from an email loses its words", () => {
    const r = sharedReminder({ ...mailReminder, title: "SECRET", description: "SECRET" });
    assert.deepEqual([r.title, r.description], ["A reminder from an email", null]);
    assert.equal(sharedReminder({ ...mailReminder, noteBatchId: "b" }).title, "Send the deck"); // from notes: kept
    assert.equal(sharedReminder({ ...mailReminder, sourceExcerpt: "SECRET" }).sourceExcerpt, null);
  });

  it("needs every mark of the mail writer", () => {
    assert.equal(isMailReminder(mailReminder), true);
    for (const other of [
      { createdBy: "user" }, { reminderType: "extracted_date" }, { origin: null }, { itemHash: null },
      { noteBatchId: "b" }, { sourceInteractionId: "i" }, { importId: "m" },
    ]) assert.equal(isMailReminder({ ...mailReminder, ...other }), false, JSON.stringify(other));
  });
});

describe("events and recruiters", () => {
  it("names an event unless it was found in the mailbox, or nobody has decided on where it came from", () => {
    for (const via of [null, "gcal", "ics", "luma_ics", "partiful_ics"]) assert.equal(mayNameEvent(via), true, String(via));
    for (const via of ["gmail", "outlook_mail", "", "constructor"]) assert.equal(mayNameEvent(via), false, via);
  });

  it("knows an email's report by its own key, or by the source the key was saved under", () => {
    for (const [kind, value, source, want] of [
      ["source_ref", "gmail:m1", "gmail", true],
      ["source_ref", "gmail:m1", "gcal", true], // joined with a calendar's report
      ["url", "luma.com/x", "gmail", true],
      ["source_ref", "gcal:u1", "gcal", false],
      ["url", "gmail:m1", "manual", false],
      ["source_ref", "ics:gmail:m1", "ics", false],
    ] as const) assert.equal(isMailReport({ kind, value, source }), want, `${kind} ${value} ${source}`);
  });

  it("finds the event a conversation was logged from", () => {
    for (const [source, externalId, want] of [
      ["event", "evt:e1:c1", "e1"],
      ["event:luma", "evt:e1:c1", "e1"],
      ["capture", "evt:e1:c1", "e1"],
      ["event", null, ""],
      ["event:luma", "cal:e1", ""],
      ["google_calendar", "cal:e1", null],
      [null, null, null],
    ] as const) assert.equal(loggedEventId({ source, externalId }), want, `${source} ${externalId}`);
  });

  it("counts a conversation as mail by its source, its type or its event, and leaves messages out", () => {
    const nameable = new Set(["ours"]);
    for (const [want, over] of [
      [true, { source: "gmail_activity", interactionType: "email" }],
      [true, { source: "inbound_mail", interactionType: "note" }],
      [true, { source: null, interactionType: "email" }],
      [true, { source: "a_new_sync", interactionType: "email" }],
      [true, { source: "event", interactionType: "meeting", externalId: "evt:theirs:c1" }],
      [true, { source: "capture", externalId: "evt:theirs:c1" }],
      [true, { source: "event", interactionType: "meeting" }],
      [false, { source: "event", interactionType: "meeting", externalId: "evt:ours:c1" }],
      [false, { source: "email_send", interactionType: "email", aiSummary: "Emailed: Lunch" }],
      [false, { source: "gmail_activity", interactionType: "email", externalId: "email-send:1", aiSummary: "Emailed: Lunch" }],
      [false, { source: "a_new_sync", interactionType: "message" }],
      [false, { source: "linkedin_messages", interactionType: "linkedin_message" }],
      [false, { source: "whatsapp", interactionType: "message" }],
      [false, { source: "ai_derived", interactionType: "reach_out" }],
      [false, { source: "google_calendar", interactionType: "meeting" }],
      [false, { source: "capture" }],
      [false, { source: null }],
    ] as const) assert.equal(isMailConversation(row(over), nameable), want, JSON.stringify(over));
    // By its event alone it is held, and says nothing of mail on the account.
    assert.equal(isEmail(row({ source: "event", interactionType: "meeting", externalId: "evt:theirs:c1" })), false);
    assert.equal(isEmail(row({ source: "a_new_sync", interactionType: "email", externalId: "evt:ours:c1" })), true);
  });

  it("knows a person with a held detail, blank or not", () => {
    const at = "2026-12-01T09:00:00.000Z";
    for (const [want, source, fieldSources] of [
      [false, "linkedin", null],
      [false, null, { title: { s: "user", at }, company: { s: "email_domain", at } }],
      [true, "linkedin", { phone: { s: "signature", at } }],
      [true, "linkedin", { title: { s: "a_new_source", at } } as unknown as FieldSources],
      [true, "email_intel", null],
      [true, "inbound_mail", { title: { s: "user", at } }],
    ] as const) assert.equal(hasHeldFields({ source, fieldSources }), want, `${source} ${JSON.stringify(fieldSources)}`);
  });

  it("holds a recruiter unless the person logged them", () => {
    for (const source of ["manual", "chat"]) assert.equal(isMailRecruiter(source), false, source);
    for (const source of ["gmail", "outlook", "a_new_source", "constructor"]) assert.equal(isMailRecruiter(source), true, source);
  });

  it("names a recruiter's firm only when this account wrote it, by hand, with the shared row", () => {
    const at = Date.parse("2026-12-01T09:00:00.000Z");
    const link = {
      source: "manual", createdAt: new Date(at + 400), aiSummary: null, companiesMentioned: [], rolesDiscussed: [],
      emailCount: 0, firstEmailAt: null, lastEmailAt: null, gmailThreadId: null,
    } satisfies RecruiterLinkOrigin;
    const recruiter = { createdByUserId: "me", createdAt: new Date(at) };
    const asked = (over: Partial<RecruiterLinkOrigin>, row: Partial<typeof recruiter> | { createdByUserId: null } = {}) =>
      mayNameFirm({ ...link, ...over }, { ...recruiter, ...row }, "me");

    for (const [what, given] of [
      ["logged by hand", asked({})],
      ["logged in chat", asked({ source: "chat" })],
      ["nothing where lists would be", asked({ companiesMentioned: null, rolesDiscussed: null })],
      ["made in the same moment", asked({ createdAt: new Date(at) })],
      ["two minutes after the row", asked({ createdAt: new Date(at + 120_000) })],
    ] as const) assert.equal(given, true, what);

    for (const [what, given] of [
      ["Gmail's scan logged them", asked({ source: "gmail" })],
      ["Outlook's did", asked({ source: "outlook" })],
      ["an unknown source did", asked({ source: "a_new_source" })],
      ["a scan wrote a summary", asked({ aiSummary: "x" })],
      ["a scan listed companies", asked({ companiesMentioned: ["x"] })],
      ["a scan listed roles", asked({ rolesDiscussed: ["x"] })],
      ["a scan counted emails", asked({ emailCount: 1 })],
      ["a scan dated the first email", asked({ firstEmailAt: new Date(at) })],
      ["a scan dated the last", asked({ lastEmailAt: new Date(at) })],
      ["a scan kept the thread", asked({ gmailThreadId: "x" })],
      ["another account made the row", asked({}, { createdByUserId: "them" })],
      ["nobody knows who did", asked({}, { createdByUserId: null })],
      ["logged after the row was there", asked({ createdAt: new Date(at + 120_001) })],
      ["logged before it was", asked({ createdAt: new Date(at - 1) })],
      ["no usable date", asked({ createdAt: new Date(Number.NaN) })],
    ] as const) assert.equal(given, false, what);
  });
});

describe("Radar cards", () => {
  const card = (proof: unknown, code?: string) =>
    cardTouchesMail({ reasons: [], evidence: [{ label: "", at: null, code, proof: proof as RadarProof } satisfies RadarEvidence] });

  it("a card is mail's if any reason or proof is", () => {
    assert.equal(cardTouchesMail({ reasons: [{ code: "also:email_news", label: "", points: 0 }], evidence: [] }), true);
    assert.equal(card({ type: "record", table: "email_events", id: "x" }), true);
    assert.equal(card({ type: "quote", table: "email_events", id: "x", quote: "q" }), true);
    assert.equal(card(undefined, "email_followup"), true);
  });

  it("counts evidence that points at an email as mail", () => {
    const evidence = [{ label: "", at: null, ref: { emailEventId: "x", onThread: true } }];
    assert.equal(cardTouchesMail({ reasons: [], evidence }), true);
  });

  it("counts a proof it does not know as mail", () => {
    assert.equal(card({ type: "thread", id: "x" }), true);
    assert.equal(card({ type: "record", table: "mail_threads", id: "x" }), true);
  });

  it("leaves a card with no mail in it", () => {
    assert.equal(card({ type: "record", table: "contacts", id: "x" }), false);
    assert.equal(card({ type: "quote", table: "action_items", id: "x", quote: "q" }), false);
    assert.equal(card({ type: "url", url: "https://example.com" }), false);
    assert.equal(card(undefined, "job_change"), false);
  });
});

/**
 * The guard: a new writer of conversation rows must say which class its source is. It reads the
 * syntax tree rather than the text, and fails on any caller whose source it cannot work out.
 */
const SRC = fileURLToPath(new URL("../../", import.meta.url));

/** The writers, and where each takes the object that holds `source`. */
const WRITERS: Record<string, number> = {
  openIngestContext: 1,
  logInteractionForUser: 1,
  logNoteInteractionForUser: 1,
  logInteraction: 0,
  applyNetworkingEvents: 2,
};

/** Callers whose source is computed: the values each can pass. Keyed by file and expression. */
const COMPUTED: Record<string, string[]> = {
  // Hands a client's input on; the clients' own calls to `logInteraction` are read above.
  "actions/contacts.ts | parsed.value": [],
  // Hands its own input on; its callers are read above.
  "lib/contact-writes.ts | input": [],
  "lib/calendar-sync.ts | source": ["calendar_sync"],
  "lib/events/connect.ts | connectSource(event)": ["event", "event:luma"],
  // The other values are `interactionSource` literals, read below.
  'lib/note-batch-save.ts | p.interactionSource ?? input.interactionSource ?? "capture"': ["capture"],
  // Read from HOOKS below.
  "lib/email/outbox.ts | hooks.interactionSource": [],
  "lib/email/origins.ts | source": [],
};

/** Address books and people databases: they add people and never write a conversation row. */
const PEOPLE_ONLY = new Set(["google_contacts", "microsoft_contacts", "notion"]);

/**
 * Callers that give no source, which shares their text as stored. Only for words the person
 * typed themselves.
 */
const UNSOURCED: Record<string, string> = {
  "actions/chat-cards.ts": "the person's notes on a meeting, typed into a chat card",
  "components/chat/cards/contact-quick-actions.tsx": "a note typed on a contact card",
  "components/contacts/log-interaction-sheet.tsx": "a note typed in the log sheet, saved as written",
};

function collectSources() {
  const files = (readdirSync(SRC, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f) && !/\.(test|d)\.tsx?$/.test(f) && !f.startsWith("test-support"))
    .map((f) => {
      const path = join(SRC, f);
      return ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
    });

  const nodes: { file: string; node: ts.Node }[] = [];
  for (const sf of files) {
    const file = relative(SRC, sf.fileName).replaceAll("\\", "/");
    const walk = (node: ts.Node) => {
      nodes.push({ file, node });
      ts.forEachChild(node, walk);
    };
    walk(sf);
  }

  const constants = new Map<string, string>();
  for (const { node } of nodes) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isStringLiteralLike(node.initializer)
      && /^[A-Z_]+$/.test(node.name.text)) constants.set(node.name.text, node.initializer.text);
  }

  const found = new Map<string, string>(); // source → a file that passes it
  const unresolved: string[] = [];
  const used = new Set<string>();
  const unsourced = new Set<string>();

  const take = (file: string, expr: ts.Expression) => {
    if (ts.isStringLiteralLike(expr)) found.set(expr.text, file);
    else if (ts.isIdentifier(expr) && constants.has(expr.text)) found.set(constants.get(expr.text)!, file);
    // `outreach:${channel}`: a family, checked by one member of it.
    else if (ts.isTemplateExpression(expr) && expr.head.text.endsWith(":")) found.set(`${expr.head.text}x`, file);
    else computed(file, expr);
  };
  const computed = (file: string, expr: ts.Node) => {
    const key = `${file} | ${expr.getText()}`;
    const values = COMPUTED[key];
    if (!values) return void unresolved.push(key);
    used.add(key);
    for (const v of values) found.set(v, file);
  };

  for (const { file, node } of nodes) {
    // A writer used as anything but a direct call (aliased, stored, passed on) would be missed.
    if (ts.isIdentifier(node) && Object.hasOwn(WRITERS, node.text)) {
      const p = node.parent;
      const fine =
        (ts.isCallExpression(p) && p.expression === node) ||
        ts.isFunctionDeclaration(p) ||
        ((ts.isImportSpecifier(p) || ts.isExportSpecifier(p)) && !p.propertyName) ||
        (ts.isBindingElement(p) && !p.propertyName);
      if (!fine) unresolved.push(`${file} | ${node.text} used without being called`);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && Object.hasOwn(WRITERS, node.expression.text)) {
      const arg = node.arguments[WRITERS[node.expression.text]];
      if (arg && !ts.isObjectLiteralExpression(arg)) {
        computed(file, arg);
        continue;
      }
      const props = arg && ts.isObjectLiteralExpression(arg) ? [...arg.properties] : [];
      let named = false;
      for (const prop of props) {
        if (prop.name?.getText() !== "source") continue;
        named = true;
        if (ts.isPropertyAssignment(prop)) take(file, prop.initializer);
        else if (ts.isShorthandPropertyAssignment(prop)) take(file, prop.name);
        else computed(file, prop);
      }
      if (named) continue;
      const spreads = props.filter(ts.isSpreadAssignment);
      for (const prop of spreads) computed(file, prop);
      if (spreads.length === 0) {
        if (Object.hasOwn(UNSOURCED, file)) unsourced.add(file);
        else unresolved.push(`${file} | ${node.expression.text} with no source`);
      }
    }
    // A capture's or an email hook's own source, which reaches the writer through a variable.
    if (ts.isPropertyAssignment(node) && node.name.getText() === "interactionSource") take(file, node.initializer);
    if (ts.isShorthandPropertyAssignment(node) && node.name.text === "interactionSource") take(file, node.name);

    if (file === "lib/email/origins.ts" && ts.isVariableDeclaration(node) && node.name.getText() === "HOOKS") {
      assert.ok(node.initializer && ts.isObjectLiteralExpression(node.initializer), "HOOKS is no longer an object literal");
      for (const hook of node.initializer.properties) {
        const value = ts.isPropertyAssignment(hook) ? hook.initializer : null;
        if (value && ts.isCallExpression(value) && value.expression.getText() === "defaults") take(file, value.arguments[0]);
        else unresolved.push(`${file} | HOOKS ${hook.getText()}`);
      }
    }
  }

  const stale = [
    ...Object.keys(COMPUTED).filter((key) => !used.has(key)),
    ...Object.keys(UNSOURCED).filter((file) => !unsourced.has(file)),
  ];
  return { found, unresolved, stale };
}

describe("every source Orbit writes has a class", () => {
  const { found, unresolved, stale } = collectSources();

  it("works out every caller's source", () => {
    assert.deepEqual(unresolved, [], "give these a source, or list them in COMPUTED or UNSOURCED");
    assert.deepEqual(stale, [], "these COMPUTED or UNSOURCED entries match no caller");
  });

  it("lists each one in a class", () => {
    // A scan that finds nothing would pass: these come from each way a source is written.
    for (const known of ["inbound_mail", "gmail_activity", "google_calendar", "mcp", "granola", "email_send", "outreach:x", "api:x"]) {
      assert.ok(found.has(known), `the scan lost ${known}`);
    }
    const unlisted = [...found].filter(
      ([source]) =>
        !source.startsWith("api:") &&
        !PEOPLE_ONLY.has(source) &&
        textClassOf({ source, interactionType: "meeting", direction: null, externalId: null, aiSummary: null }) === "raw",
    );
    assert.deepEqual(unlisted, [], "add these sources to a list in share-rules.ts");
  });
});
