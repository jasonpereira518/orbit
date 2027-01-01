/**
 * The save path behind a confirmed note paste, with no AI: participants become contacts +
 * interactions, dated commitments become reminders immediately, a re-paste creates nothing
 * new, and Undo dismisses without deleting (so the re-paste guard survives it).
 *
 * `./smoke/_env` points PGlite at a throwaway directory, so this neither contends with a
 * dev server's `.data/pglite` nor touches the remote database — the header used to say to
 * stop your dev server first, which has not been true since that preamble landed.
 * Run: npx tsx scripts/smoke-note-batch.ts
 */
import "./smoke/_env";
process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ||= "pk_test_smoke-note-batch";
process.env.CLERK_SECRET_KEY ||= "sk_test_smoke-note-batch";

import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "../src/db";
import { actionItems, contacts, interactionMentions, interactions, noteBatches, reminders, userSettings } from "../src/db/schema";
import { dismissNoteReminderForUser, saveNoteBatch as saveOnRealDay, undoNoteBatchForUser, type SaveNoteBatchInput, type SaveNoteBatchOptions } from "../src/lib/note-batch-save";
import { emptyNoteBatchResult, isNearDuplicateReminder, planReminders } from "../src/lib/note-batches";
import { hashSourceNote, isoDay } from "../src/lib/suggested-reminder-utils";
import { ensureUserSettings } from "../src/lib/user-settings";

const isoDayOf = (d: Date | string) => isoDay(new Date(d));

/** The notes here are about Sept 1, 2026, and are saved that day unless a check says otherwise. */
const saveNoteBatch = (userId: string, batch: SaveNoteBatchInput, opts: SaveNoteBatchOptions = {}) =>
  saveOnRealDay(userId, batch, { today: new Date(2026, 8, 1, 12), ...opts });

const USER = "smoke-note-batch-user";
/** Somebody else entirely, whose contacts this user must never be able to link a note to. */
const STRANGER = "smoke-note-batch-stranger";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

async function reset() {
  const db = await getDb();
  await db.delete(reminders).where(eq(reminders.userId, USER));
  await db.delete(noteBatches).where(eq(noteBatches.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER)); // cascades interactions, mentions, action items
  await db.delete(contacts).where(eq(contacts.userId, STRANGER));
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
  await ensureUserSettings(USER);
}

const NOTE = `Coffee with Sarah Chen (Stripe, PM). Kickoff is Sept 20. She'll intro me to Raj in two weeks.
Also met Dev Patel — wants the deck soon.`;

function parsed(name: string, company: string | null, actionItems: string[], followUpDays: number | null) {
  return {
    name, company, role: null, presence: "participant" as const, location: null, email: null, linkedin_url: null, met_at: null,
    topics: ["fundraising"], action_items: actionItems,
    follow_up_recommendation: followUpDays ? `Follow up with ${name}` : null, follow_up_days: followUpDays,
    relationship_score_suggestion: 3, relevance: null, tags: [], summary: `Chat with ${name}`, key_facts: [], opportunities: [], implied_next_steps: [],
    shared_interests: [], suggested_next_message: null, confidence: 0.9, interaction_date: "2026-09-01",
    low_confidence_fields: [],
  };
}

function input(miraId: string): SaveNoteBatchInput {
  return {
    sourceText: NOTE,
    sourceHash: hashSourceNote(NOTE),
    anchorIso: "2026-09-01",
    anchorBasis: "note",
    entryPoint: "capture",
    participants: [
      { notes: NOTE, parsed: parsed("Sarah Chen", "Stripe", ["Send Sarah the deck"], 14), createReminder: true, relationshipScore: 3, tagNames: [] },
      { notes: NOTE, parsed: parsed("Dev Patel", null, [], 7), createReminder: true, relationshipScore: 2, tagNames: [] },
    ],
    commitments: [
      { title: "Kickoff", description: null, rawDatePhrase: "Sept 20", dueDateIso: "2026-09-20", yearInferred: true, personName: "Sarah Chen", actionKind: "meet", confidenceScore: 90, sourceExcerpt: "Kickoff is Sept 20.", dateBasis: "absolute", anchorIso: "2026-09-01" },
      { title: "Intro to Raj", description: null, rawDatePhrase: "in two weeks", dueDateIso: "2026-09-15", yearInferred: false, personName: "Sarah Chen", actionKind: "follow_up", confidenceScore: 80, sourceExcerpt: "She'll intro me to Raj in two weeks.", dateBasis: "relative", anchorIso: "2026-09-01" },
    ],
    mentions: [
      { text: "Raj", context: "she'll intro me to Raj", nearPerson: "Sarah Chen", contactId: null, confidence: 0, matchedBy: null }, // unresolved
      { text: "Mira", context: null, nearPerson: "Sarah Chen", contactId: miraId, confidence: 0.7, matchedBy: "first_name_unique" },
    ],
    skipped: { relative: 0, unverifiable: 0, past: 0 },
  };
}

async function main() {
  await reset();
  const db = await getDb();

  // Seed a contact who will be resolved as a mention (not a participant of this note).
  const [mira] = await db.insert(contacts).values({ userId: USER, fullName: "Mira Okafor" }).returning();
  const miraId = mira.id;

  // 1. First save: two contacts, two interactions, reminders auto-created.
  const first = await saveNoteBatch(USER, input(miraId));
  check("two contacts created", first.created === 2 && first.updated === 0, JSON.stringify({ c: first.created, u: first.updated }));
  const rows = await db.query.interactions.findMany({ where: eq(interactions.userId, USER) });
  check("two interactions", rows.length === 2, String(rows.length));
  check("interactions dated from the note", rows.every((r) => new Date(r.interactionDate).getMonth() === 8 && new Date(r.interactionDate).getDate() === 1));
  check("interactions carry the batch id", rows.every((r) => r.noteBatchId === first.batchId));
  check("externalId is notes:<hash>:<contactId>", rows.every((r) => r.externalId?.startsWith(`notes:${hashSourceNote(NOTE)}:`)));

  // Spec §3: a capture that asked for a reminder also moves the contact's own follow-up
  // stamp. This is the column the profile and the follow-up queue read, and nothing else
  // in the note path writes it.
  const savedPeople = await db.query.contacts.findMany({ where: and(eq(contacts.userId, USER), inArray(contacts.id, first.contactIds)) });
  check("both participants got a nextFollowUpAt", savedPeople.length === 2 && savedPeople.every((c) => c.nextFollowUpAt !== null), JSON.stringify(savedPeople.map((c) => [c.fullName, c.nextFollowUpAt])));
  const devContact = savedPeople.find((c) => c.fullName === "Dev Patel")!;
  check("  Dev's is anchor + 7d (his follow_up_days)", isoDayOf(devContact.nextFollowUpAt!) === "2026-09-08", isoDayOf(devContact.nextFollowUpAt!));
  const sarahContact = savedPeople.find((c) => c.fullName === "Sarah Chen")!;
  check("  Sarah's is anchor + 14d", isoDayOf(sarahContact.nextFollowUpAt!) === "2026-09-15", isoDayOf(sarahContact.nextFollowUpAt!));

  const rems = await db.query.reminders.findMany({ where: and(eq(reminders.userId, USER), eq(reminders.status, "pending")) });
  const titles = rems.map((r) => r.title).sort();
  // Sarah: Kickoff (absolute) + Intro to Raj (relative) + "Send Sarah the deck" (her action
  // item, window). Dev: no commitments → fallback "Follow up with Dev Patel".
  // Sarah's fallback follow-up is suppressed because she already has reminders from the note.
  check("four pending reminders", rems.length === 4, titles.join(" | "));
  check("  Sarah has no generic follow-up", !titles.includes("Follow up with Sarah Chen"), titles.join(" | "));
  check("  Dev got the fallback follow-up", titles.includes("Follow up with Dev Patel"));
  const kickoff = rems.find((r) => r.title === "Kickoff")!;
  check("  provenance recorded", kickoff.noteBatchId === first.batchId && kickoff.rawDatePhrase === "Sept 20" && kickoff.dateBasis === "absolute" && Boolean(kickoff.itemHash) && Boolean(kickoff.sourceInteractionId) && kickoff.sourceExcerpt === "Kickoff is Sept 20.");
  check("  reminderType extracted_date for dated", kickoff.reminderType === "extracted_date");
  const sarahId = first.contactIds[0];
  check("  linked to Sarah", kickoff.contactId === sarahId);
  check("  due at local noon", new Date(kickoff.dueDate!).getHours() === 12);
  check("result snapshot lists reminders", first.result.reminders.length === 4 && first.result.participants.length === 2);

  const deck = rems.find((r) => r.title === "Send Sarah the deck")!;
  check("action item became a window reminder", Boolean(deck) && deck.dateBasis === "window" && deck.reminderType === "ai_suggested");
  check("  due anchor + 14d", isoDayOf(deck.dueDate!) === "2026-09-15");
  const items = await db.query.actionItems.findMany({ where: eq(actionItems.userId, USER) });
  check("action item row linked to its reminder", items.length === 1 && items[0].reminderId === deck.id && deck.actionItemId === items[0].id);
  check("result lists the action item", first.result.actionItems.length === 1 && first.result.actionItems[0].reminderId === deck.id);

  const mentionRows = await db.query.interactionMentions.findMany({ where: eq(interactionMentions.userId, USER) });
  check("one mention link written", mentionRows.length === 1 && mentionRows[0].contactId === miraId && mentionRows[0].matchedBy === "first_name_unique");
  check("  hangs on Sarah's interaction", mentionRows[0].interactionId === rows.find((r) => r.contactId === sarahId)!.id);
  check("unresolved mention recorded in result", first.result.unresolvedMentions.length === 1 && first.result.unresolvedMentions[0].text === "Raj");

  const touched = await db.query.contacts.findMany({ where: and(eq(contacts.userId, USER), inArray(contacts.id, first.contactIds)) });
  check("touched contacts stamped embeddingStaleAt (no inline embedding call)", touched.every((c) => c.embeddingStaleAt !== null));

  const batch = await db.query.noteBatches.findFirst({ where: eq(noteBatches.id, first.batchId) });
  check("batch row saved", batch?.status === "saved" && batch.anchorBasis === "note");

  // 1b. dismissNoteReminderForUser: dismisses one reminder, leaves the others alone, and is
  // user-scoped (a no-op for anyone but the owner). Flip it back so downstream counts hold.
  await dismissNoteReminderForUser(USER, kickoff.id);
  const afterDismiss = await db.query.reminders.findMany({ where: eq(reminders.userId, USER) });
  const kickoffAfterDismiss = afterDismiss.find((r) => r.id === kickoff.id)!;
  check("dismissNoteReminderForUser dismisses the target reminder", kickoffAfterDismiss.status === "dismissed");
  check("  other reminders stay pending", afterDismiss.filter((r) => r.id !== kickoff.id).every((r) => r.status === "pending"));
  await db.update(reminders).set({ status: "pending" }).where(eq(reminders.id, kickoff.id));
  await dismissNoteReminderForUser("someone-else", kickoff.id);
  const afterWrongUser = await db.query.reminders.findFirst({ where: eq(reminders.id, kickoff.id) });
  check("  dismissNoteReminderForUser is user-scoped (no-op for another user)", afterWrongUser?.status === "pending");

  // Re-baseline embeddingStaleAt so the merge path below (which never runs createContactForUser,
  // the only place that stamps it on create) is the thing proving the batch-level UPDATE fires.
  await db.update(contacts).set({ embeddingStaleAt: null }).where(eq(contacts.userId, USER));

  // 2. Re-paste with merge into the existing contacts: nothing new is created.
  const again = input(miraId);
  again.participants[0].mergeContactId = first.contactIds[0];
  again.participants[1].mergeContactId = first.contactIds[1];
  // A mention that resolved to somebody already IN this batch: dropped silently, never
  // offered as "unresolved" (the results page would invite you to create a duplicate of a
  // participant standing right above it).
  again.mentions = [...(again.mentions ?? []), { text: "Sarah", context: "we spoke", nearPerson: "Dev Patel", contactId: first.contactIds[0], confidence: 0.7, matchedBy: "first_name_unique" }];
  const second = await saveNoteBatch(USER, again);
  const rows2 = await db.query.interactions.findMany({ where: eq(interactions.userId, USER) });
  const rems2 = await db.query.reminders.findMany({ where: eq(reminders.userId, USER) });
  check("re-paste: still two interactions", rows2.length === 2, String(rows2.length));
  check("re-paste: still four reminders", rems2.length === 4, String(rems2.length));
  check("re-paste: reported as duplicates", second.result.skipped.duplicate === 2 && second.result.participants.every((p) => p.duplicate), JSON.stringify(second.result.skipped));
  check("re-paste: updated, not created", second.updated === 2 && second.created === 0);
  check("merge path re-stamps embeddingStaleAt", (await db.query.contacts.findMany({ where: and(eq(contacts.userId, USER), inArray(contacts.id, second.contactIds)) })).every((c) => c.embeddingStaleAt !== null));
  check("re-paste: mention count still 1 (unique index)", (await db.query.interactionMentions.findMany({ where: eq(interactionMentions.userId, USER) })).length === 1);
  check("re-paste: a participant-targeted mention is dropped, not unresolved", second.result.unresolvedMentions.length === 1 && second.result.unresolvedMentions[0].text === "Raj", JSON.stringify(second.result.unresolvedMentions));
  check("  and never becomes a mention link", !second.result.mentions.some((m) => m.contactId === first.contactIds[0]));

  // 2b. A mention naming a contact that belongs to SOMEBODY ELSE.
  //
  //     `confirmBulkCapture` takes `mentions` straight off the request and hands them here,
  //     so a forged `contactId` would otherwise write a row into `interaction_mentions`
  //     pointing at another account's contact — visible on that contact through every
  //     reader that joins the table. The same check covers the honest version: a contact
  //     deleted between the parse and the save, which is exactly a name that no longer
  //     links to anyone.
  const [strangerContact] = await db.insert(contacts).values({ userId: STRANGER, fullName: "Nadia Rahman" }).returning();
  const forged = input(miraId);
  forged.participants[0].mergeContactId = first.contactIds[0];
  forged.participants[1].mergeContactId = first.contactIds[1];
  forged.mentions = [
    { text: "Nadia", context: "came up", nearPerson: "Sarah Chen", contactId: strangerContact.id, confidence: 0.9, matchedBy: "exact_name" },
  ];
  const forgedOut = await saveNoteBatch(USER, forged);
  const strangerLinks = await db.query.interactionMentions.findMany({ where: eq(interactionMentions.contactId, strangerContact.id) });
  check("a mention for another account's contact writes no link", strangerLinks.length === 0, JSON.stringify(strangerLinks));
  check("  and is reported as unresolved, not silently swallowed", forgedOut.result.unresolvedMentions.some((m) => m.text === "Nadia"), JSON.stringify(forgedOut.result.unresolvedMentions));
  check("  and never reaches the batch result", !forgedOut.result.mentions.some((m) => m.contactId === strangerContact.id));

  // 3. Undo the first batch: reminders dismissed (not deleted), interactions untouched.
  //    A mention link that this batch did NOT write — seeded by hand on the same
  //    interaction — must survive: undo owns its own rows and nothing else.
  const sarahInteractionId = rows.find((r) => r.contactId === sarahId)!.id;
  const [zed] = await db.insert(contacts).values({ userId: USER, fullName: "Zed Quin" }).returning();
  await db.insert(interactionMentions).values({ userId: USER, interactionId: sarahInteractionId, contactId: zed.id, mentionText: "Zed", confidence: 0.7, matchedBy: "first_name_unique" });
  const undo = await undoNoteBatchForUser(USER, first.batchId);
  check("undo dismissed four reminders", undo.remindersDismissed === 4, String(undo.remindersDismissed));
  check("undo removed mention links", undo.mentionsRemoved === 1);
  const survivors = await db.query.interactionMentions.findMany({ where: eq(interactionMentions.userId, USER) });
  check("  a foreign mention on the same interaction survives undo", survivors.length === 1 && survivors[0].contactId === zed.id, JSON.stringify(survivors.map((m) => m.mentionText)));
  const afterUndo = await db.query.reminders.findMany({ where: eq(reminders.userId, USER) });
  check("  rows still exist", afterUndo.length === 4);
  check("  all dismissed", afterUndo.every((r) => r.status === "dismissed"));
  check("  interactions survive", (await db.query.interactions.findMany({ where: eq(interactions.userId, USER) })).length === 2);
  const undone = await db.query.noteBatches.findFirst({ where: eq(noteBatches.id, first.batchId) });
  check("  batch marked undone", undone?.status === "undone" && undone.undoneAt !== null);

  // 4. Paste a third time after undo: the dismissed rows block re-creation.
  const third = await saveNoteBatch(USER, again);
  const rems3 = await db.query.reminders.findMany({ where: eq(reminders.userId, USER) });
  check("post-undo re-paste creates no reminders", rems3.length === 4 && third.remindersCreated === 0, String(rems3.length));

  // 5. Undo of another user's batch is refused.
  let refused = false;
  try { await undoNoteBatchForUser("someone-else", first.batchId); } catch { refused = true; }
  check("undo is user-scoped", refused);

  // 6. Honesty under failure (audit H-05). Three properties:
  //    (a) a participant with no name and no merge target is refused BEFORE anything is
  //        written — the common failure never leaves a half-saved batch;
  //    (b) a throw mid-loop (a merge target deleted between parse and save) persists the
  //        partial result for undo and the results page, and marks the batch `failed`, never
  //        `saved`;
  //    (c) the failed batch can be resumed: the people that landed are skipped, the rest are
  //        written, and the batch row is reused, so one capture is one history entry.
  const priorBatchIds = new Set((await db.query.noteBatches.findMany({ where: eq(noteBatches.userId, USER) })).map((b) => b.id));
  const nameless = input(miraId);
  nameless.participants[1] = { ...nameless.participants[1], parsed: { ...nameless.participants[1].parsed, name: null }, mergeContactId: null };
  let threw = false;
  try {
    await saveNoteBatch(USER, nameless);
  } catch {
    threw = true;
  }
  check("a nameless participant with no merge target is refused", threw);
  check(
    "  before any batch row is written",
    (await db.query.noteBatches.findMany({ where: eq(noteBatches.userId, USER) })).every((b) => priorBatchIds.has(b.id))
  );

  const contactsBeforePartial = (await db.query.contacts.findMany({ where: eq(contacts.userId, USER) })).length;
  const partial = input(miraId);
  partial.sourceText = "Partial note: Sarah, Dev and Mira.";
  partial.sourceHash = hashSourceNote(partial.sourceText);
  // Participant 2 merges into a contact that no longer exists: the write throws mid-loop.
  partial.participants[1] = { ...partial.participants[1], mergeContactId: "00000000-0000-4000-8000-000000000000" };
  threw = false;
  try {
    await saveNoteBatch(USER, partial);
  } catch {
    threw = true;
  }
  check("partial batch: throws when a merge target is gone", threw);
  const partialBatch = (await db.query.noteBatches.findMany({ where: eq(noteBatches.userId, USER) })).find((b) => !priorBatchIds.has(b.id));
  check("  the batch is marked failed, never saved", partialBatch?.status === "failed", partialBatch?.status);
  check(
    "  and persists the partial result (first participant only)",
    partialBatch !== undefined && partialBatch.result.participants.length === 1,
    JSON.stringify(partialBatch?.result.participants)
  );

  // (c) The person fixes the card (the merge target is dropped) and the save resumes.
  const fixed = input(miraId);
  fixed.sourceText = partial.sourceText;
  fixed.sourceHash = partial.sourceHash;
  const resumed = await saveNoteBatch(USER, fixed, { resumeBatchId: partialBatch!.id });
  const resumedRow = await db.query.noteBatches.findFirst({ where: eq(noteBatches.id, partialBatch!.id) });
  check("resume reuses the failed batch's row", resumed.batchId === partialBatch!.id);
  check("  and the batch ends up saved", resumedRow?.status === "saved", resumedRow?.status);
  check("  with every participant in the result", resumed.result.participants.length === fixed.participants.length, String(resumed.result.participants.length));
  check(
    "  the person saved by the first attempt is not created twice",
    (await db.query.contacts.findMany({ where: eq(contacts.userId, USER) })).length === contactsBeforePartial + fixed.participants.length,
    String((await db.query.contacts.findMany({ where: eq(contacts.userId, USER) })).length)
  );
  check(
    "  and keeps the first attempt's contact id for them",
    resumed.result.participants[0]?.contactId === partialBatch!.result.participants[0]?.contactId
  );
  check("a resume of a batch that is not failed is refused", await saveNoteBatch(USER, fixed, { resumeBatchId: partialBatch!.id }).then(() => false, () => true));

  // (d) A writer that died kept nothing of what it got to: the notes are there, maybe the
  //     reminders, and its batch says neither. Once marked `failed` it is resumed too, and what
  //     is there is the batch's own.
  {
    const text = "Sarah and Dev, about the budget.";
    const about = (i: number, name: string, actions: string[]) => ({
      notes: text, parsed: { ...parsed(name, null, actions, 14), follow_up_recommendation: `Ask ${name} about the budget` },
      mergeContactId: resumed.contactIds[i], createReminder: true, relationshipScore: 3, tagNames: [],
    });
    const both: SaveNoteBatchInput = {
      ...input(miraId), sourceText: text, sourceHash: hashSourceNote(text), commitments: [], mentions: [],
      // Sarah has two cards, so the second finds the note the first one saved.
      participants: [about(0, "Sarah Chen", ["Send the budget", "Book a room"]), about(1, "Dev Patel", []), about(0, "Sarah Chen", ["Send the budget", "Book a room"])],
    };
    const { batchId, result: clean } = await saveNoteBatch(USER, both);
    const notes = (r: typeof clean) => JSON.stringify([r.participants.map((p) => [p.name, p.duplicate]), r.skipped.duplicate, r.actionItems.map((a) => a.text).sort()]);
    const titles = async () => (await db.query.reminders.findMany({ where: and(eq(reminders.userId, USER), eq(reminders.noteBatchId, batchId)) })).map((r) => r.title).sort().join(" | ");
    const whole = "Ask Dev Patel about the budget | Book a room | Send the budget";
    check("a batch about two people sets three reminders", (await titles()) === whole, await titles());
    for (const landed of [true, false]) {
      if (!landed) await db.delete(reminders).where(eq(reminders.noteBatchId, batchId));
      await db.update(noteBatches).set({ status: "failed", result: emptyNoteBatchResult() }).where(eq(noteBatches.id, batchId));
      const again = await saveNoteBatch(USER, both, { resumeBatchId: batchId });
      const when = landed ? "after its reminders" : "before its reminders";
      check(`a writer that died ${when}: a resume leaves the same three`, (await titles()) === whole, await titles());
      check("  and answers with them", again.remindersCreated === 3 && again.result.reminders.length === 3, `${again.remindersCreated}, ${again.result.reminders.length}`);
      check("  its notes are kept as its own, like the first time", notes(again.result) === notes(clean) && clean.skipped.duplicate === 1, `${notes(again.result)} vs ${notes(clean)}`);
    }

    // Pasted again a week later, and stopped after Sarah: her note is the first paste's, and what
    // it asked for was done. A resume doesn't ask again.
    await db.update(reminders).set({ status: "completed" }).where(eq(reminders.noteBatchId, batchId));
    const later: SaveNoteBatchInput = { ...both, anchorIso: "2026-09-08", participants: both.participants.map((p) => ({ ...p, createReminder: false })) };
    const gone = { ...later, participants: [later.participants[0], { ...later.participants[1], mergeContactId: "00000000-0000-4000-8000-000000000000" }] };
    await saveNoteBatch(USER, gone).then(() => null, () => null);
    const pasted = (await db.query.noteBatches.findMany({ where: and(eq(noteBatches.userId, USER), eq(noteBatches.sourceText, text)) })).find((b) => b.id !== batchId)!;
    check("a second paste that stopped knows the note was there", pasted.status === "failed" && pasted.result.participants.length === 1 && pasted.result.participants[0].duplicate, JSON.stringify(pasted.result.participants));
    const asked = await saveNoteBatch(USER, later, { resumeBatchId: pasted.id });
    check("  and its resume sets no reminder for what the first paste asked", asked.remindersCreated === 0, asked.result.reminders.map((r) => r.title).join(" | "));
  }

  // 6b. Two people who share a name, in one note.
  {
    const card = (company: string, email: string, days: number) => ({ notes: `Met Alex from ${company}`, parsed: { ...parsed("Alex", company, [], days), email }, createReminder: true, relationshipScore: 3, tagNames: [] });
    const alexes = await saveNoteBatch(USER, {
      ...input(""),
      sourceText: "Met two Alexes", sourceHash: hashSourceNote("Met two Alexes"),
      participants: [card("Stripe", "alex@stripe.com", 14), card("Figma", "alex@figma.com", 14)],
      commitments: [{ ...input("").commitments[0]!, title: "Send Alex the deck", personName: "Alex" }],
      mentions: [],
    });
    check("two people who share a name are two contacts", alexes.created === 2 && alexes.contactIds[0] !== alexes.contactIds[1]);
    const due = await db.query.reminders.findMany({ where: and(eq(reminders.userId, USER), eq(reminders.noteBatchId, alexes.batchId)) });
    const deck = due.find((r) => r.title === "Send Alex the deck");
    check("  each gets their own follow-up", alexes.contactIds.every((id) => due.filter((r) => r.contactId === id && r !== deck).length === 1), JSON.stringify(due.map((r) => [r.title, r.contactId])));
    check("  and a promise that could be either's is kept, pinned on neither", deck?.contactId === null, JSON.stringify(deck?.contactId));
    const planned = planReminders({
      anchorIso: "2026-09-01",
      participants: [1, 2].map(() => ({ name: "Alex", actionItems: [], createReminder: true, followUpDays: 14, followUpTitle: null })),
      commitments: [{ title: "Send Alex the deck", dueDateIso: isoDay(deck!.dueDate!), dateBasis: input("").commitments[0]!.dateBasis, personName: "Alex" }],
    });
    check("  and the Save button counts what the save writes", planned.length === due.length, `${planned.length} planned, ${due.length} saved`);
  }

  // 7. Collision: an action item whose title collides with a dated commitment for the same
  //    contact (due dates within the collision window) must not also get its own window
  //    reminder — the item row stays with no reminder link, and since the commitment draft
  //    already covers this contact, the fallback follow-up is suppressed too.
  const devId = first.contactIds[1];
  const collisionNote = "Dev Patel — let's get the kickoff going.";
  const collisionInput: SaveNoteBatchInput = {
    sourceText: collisionNote,
    sourceHash: hashSourceNote(collisionNote),
    anchorIso: "2026-09-01",
    anchorBasis: "note",
    entryPoint: "capture",
    participants: [
      { notes: collisionNote, parsed: parsed("Dev Patel", null, ["Book kickoff"], null), mergeContactId: devId, createReminder: true, relationshipScore: 2, tagNames: [] },
    ],
    commitments: [
      { title: "Kickoff", description: null, rawDatePhrase: "Sept 16", dueDateIso: "2026-09-16", yearInferred: true, personName: "Dev Patel", actionKind: "meet", confidenceScore: 90, sourceExcerpt: "Sept 16 kickoff.", dateBasis: "absolute", anchorIso: "2026-09-01" },
    ],
    skipped: { relative: 0, unverifiable: 0, past: 0 },
  };
  const collision = await saveNoteBatch(USER, collisionInput);
  const devReminders = await db.query.reminders.findMany({ where: and(eq(reminders.userId, USER), eq(reminders.contactId, devId), eq(reminders.noteBatchId, collision.batchId)) });
  check("collision: no window reminder titled Book kickoff", !devReminders.some((r) => r.title === "Book kickoff"), devReminders.map((r) => r.title).join(" | "));
  check("collision: Dev's Kickoff commitment reminder created", devReminders.some((r) => r.title === "Kickoff" && r.dateBasis === "absolute"));
  check("collision: Dev has no fallback follow-up from this batch", !devReminders.some((r) => r.title === "Follow up with Dev Patel"));
  const devActionItem = await db.query.actionItems.findFirst({ where: and(eq(actionItems.userId, USER), eq(actionItems.contactId, devId), eq(actionItems.text, "Book kickoff")) });
  check("collision: action item row still exists with no reminder link", devActionItem !== undefined && devActionItem.reminderId === null);

  // 8. Two different contacts in one batch with the identical action-item text and the
  //    same window due date must not collide on itemHash (which used to hash the title,
  //    not the item id) — each gets its own reminder.
  const sharedTextNote = "Caught up with Amy Liu and Ben Cho separately — both want the deck.";
  const sharedTextInput: SaveNoteBatchInput = {
    sourceText: sharedTextNote,
    sourceHash: hashSourceNote(sharedTextNote),
    anchorIso: "2026-09-01",
    anchorBasis: "note",
    entryPoint: "capture",
    participants: [
      { notes: sharedTextNote, parsed: parsed("Amy Liu", null, ["Send the deck"], null), createReminder: false, relationshipScore: 2, tagNames: [] },
      { notes: sharedTextNote, parsed: parsed("Ben Cho", null, ["Send the deck"], null), createReminder: false, relationshipScore: 2, tagNames: [] },
    ],
    commitments: [],
    skipped: { relative: 0, unverifiable: 0, past: 0 },
  };
  const sharedText = await saveNoteBatch(USER, sharedTextInput);
  const sharedTextReminders = await db.query.reminders.findMany({ where: and(eq(reminders.userId, USER), eq(reminders.noteBatchId, sharedText.batchId), eq(reminders.title, "Send the deck")) });
  check("shared action-item text: two reminders created, not one", sharedTextReminders.length === 2, String(sharedTextReminders.length));
  const sharedTextItems = await db.query.actionItems.findMany({ where: and(eq(actionItems.userId, USER), eq(actionItems.text, "Send the deck"), inArray(actionItems.contactId, sharedText.contactIds)) });
  check("shared action-item text: one action item row per contact", sharedTextItems.length === 2, String(sharedTextItems.length));
  check(
    "shared action-item text: each item links to a reminder scoped to its own contact",
    sharedTextItems.every((item) => {
      const rem = sharedTextReminders.find((r) => r.id === item.reminderId);
      return Boolean(rem) && rem!.actionItemId === item.id && rem!.contactId === item.contactId;
    })
  );

  // Enrichment: takeaways become the summary, handles fill gaps and never overwrite, and key
  // facts accumulate across notes instead of the newest list replacing the rest.
  {
    const enrichNote = "Lunch with Nia Park. She's at nia.dev, runs the ML team, and is training for a marathon.";
    const [nia] = await db
      .insert(contacts)
      .values({ userId: USER, fullName: "Nia Park", phone: "+1 415 555 0100", keyFacts: ["Personal: two kids"] })
      .returning();
    const enrichInput: SaveNoteBatchInput = {
      sourceText: enrichNote,
      sourceHash: hashSourceNote(enrichNote),
      anchorIso: "2026-09-01",
      anchorBasis: "note",
      entryPoint: "capture",
      participants: [
        {
          notes: enrichNote,
          parsed: {
            ...parsed("Nia Park", null, [], null),
            takeaways: ["Runs the ML team", "Training for a marathon"],
            personal_details: ["Training for a marathon", "Two kids"],
            work: { team: "ML", building: null, priorities: [], hiring: null, looking_for: null },
            phone: "+1 212 555 0199",
            website: "https://nia.dev",
            x_handle: null,
            school: null,
            industry: null,
          },
          mergeContactId: nia.id,
          createReminder: false,
          relationshipScore: 3,
          tagNames: [],
        },
      ],
      commitments: [],
      skipped: { relative: 0, unverifiable: 0, past: 0 },
    };
    await saveNoteBatch(USER, enrichInput);
    const after = await db.query.contacts.findFirst({ where: eq(contacts.id, nia.id) });
    check("enrich: takeaways become the contact's summary", after?.aiSummary === "• Runs the ML team\n• Training for a marathon", after?.aiSummary ?? "");
    check("enrich: a phone already on the contact is not overwritten", after?.phone === "+1 415 555 0100", after?.phone ?? "");
    check("enrich: an empty website is filled", after?.website === "https://nia.dev", after?.website ?? "");
    check(
      "enrich: key facts accumulate, labelled, without repeats",
      JSON.stringify(after?.keyFacts) === JSON.stringify(["Personal: two kids", "Personal: Training for a marathon", "Team: ML"]),
      JSON.stringify(after?.keyFacts)
    );
  }

  // 9. Near-duplicate reminders across notes: a person with a pending "Check in with Wes: chat"
  //    does not get "chat" or the same line again from a later note; a different task stays.
  {
    check("near-dup: bare title matches the prefixed one", isNearDuplicateReminder("Check in with Wes: chat", "chat"));
    check("near-dup: case, punctuation and the prefix are ignored", isNearDuplicateReminder("Check in with Wes: Chat!", "Check in with Wes: chat"));
    check("near-dup: a different task is not a duplicate", !isNearDuplicateReminder("Check in with Wes: chat", "Send contact info"));
    check("near-dup: an empty title never matches", !isNearDuplicateReminder("Check in with Wes:", "Check in with Wes:"));
    await db.insert(reminders).values({ userId: USER, contactId: devId, title: "Check in with Wes: chat", dueDate: new Date("2026-09-20T12:00:00Z"), status: "pending", reminderType: "manual" });
    const dupNote = "Spoke with Dev Patel again — Wes stuff.";
    const dup = await saveNoteBatch(USER, {
      sourceText: dupNote,
      sourceHash: hashSourceNote(dupNote),
      anchorIso: "2026-09-01",
      anchorBasis: "note",
      entryPoint: "capture",
      participants: [
        { notes: dupNote, parsed: parsed("Dev Patel", null, ["chat", "Check in with Wes: chat", "Send contact info"], null), mergeContactId: devId, createReminder: false, relationshipScore: 2, tagNames: [] },
      ],
      commitments: [],
      skipped: { relative: 0, unverifiable: 0, past: 0 },
    });
    const dupRems = await db.query.reminders.findMany({ where: and(eq(reminders.userId, USER), eq(reminders.noteBatchId, dup.batchId)) });
    check("near-dup: only the new task is created", dupRems.length === 1 && dupRems[0].title === "Send contact info", dupRems.map((r) => r.title).join(" | "));
    // A draft whose date the note stated is not a near-duplicate: it is kept.
    const datedNote = "Dev Patel — chat on Sept 24.";
    const dated = await saveNoteBatch(USER, {
      sourceText: datedNote,
      sourceHash: hashSourceNote(datedNote),
      anchorIso: "2026-09-01",
      anchorBasis: "note",
      entryPoint: "capture",
      participants: [
        { notes: datedNote, parsed: parsed("Dev Patel", null, [], null), mergeContactId: devId, createReminder: false, relationshipScore: 2, tagNames: [] },
      ],
      commitments: [
        { title: "chat", description: null, rawDatePhrase: "Sept 24", dueDateIso: "2026-09-24", yearInferred: true, personName: "Dev Patel", actionKind: "meet", confidenceScore: 90, sourceExcerpt: "chat on Sept 24.", dateBasis: "absolute", anchorIso: "2026-09-01" },
      ],
      skipped: { relative: 0, unverifiable: 0, past: 0 },
    });
    const datedRems = await db.query.reminders.findMany({ where: and(eq(reminders.userId, USER), eq(reminders.noteBatchId, dated.batchId)) });
    check("near-dup: a dated draft is kept even beside an old one", datedRems.some((r) => r.title === "chat"), datedRems.map((r) => r.title).join(" | "));
  }

  // 10. A note about an older meeting. The follow-ups Orbit dates itself were counted from that
  //     meeting, so they arrived already overdue, and moved a follow-up set for next month there too.
  {
    const oldNote = "August 30: coffee with Ben Ortiz and Lena Voss about the pilot.";
    const nextMonth = new Date(2026, 9, 20, 12);
    const [ben] = await db.insert(contacts).values({ userId: USER, fullName: "Ben Ortiz", nextFollowUpAt: nextMonth, followUpStatus: "pending" }).returning();
    const save = (over: Partial<SaveNoteBatchInput["participants"][number]> = {}, source = oldNote) =>
      saveNoteBatch(
        USER,
        {
          sourceText: source,
          sourceHash: hashSourceNote(source),
          anchorIso: "2026-06-30",
          anchorBasis: "note",
          entryPoint: "capture",
          participants: [
            { notes: source, parsed: parsed("Ben Ortiz", null, [], 14), mergeContactId: ben.id, createReminder: true, relationshipScore: 3, tagNames: [], ...over },
            { notes: source, parsed: parsed("Lena Voss", null, ["Send Lena the plan"], 30), createReminder: true, relationshipScore: 3, tagNames: [], ...over, mergeContactId: null },
          ],
          commitments: [],
          skipped: { relative: 0, unverifiable: 0, past: 0 },
        }
      );
    const out = await save();
    const made = await db.query.reminders.findMany({ where: and(eq(reminders.userId, USER), eq(reminders.noteBatchId, out.batchId)) });
    const due = (title: string) => { const r = made.find((m) => m.title === title); return r ? isoDayOf(r.dueDate!) : "none"; };
    check("old note: the generic follow-up counts from today", due("Follow up with Ben Ortiz") === "2026-09-15", due("Follow up with Ben Ortiz"));
    check("old note: so does an undated action item", due("Send Lena the plan") === "2026-09-15", due("Send Lena the plan"));
    const review = planReminders({
      anchorIso: "2026-06-30",
      today: new Date(2026, 8, 1, 12),
      participants: [
        { name: "Ben Ortiz", actionItems: [], createReminder: true, followUpDays: 14, followUpTitle: null },
        { name: "Lena Voss", actionItems: ["Send Lena the plan"], createReminder: true, followUpDays: 30, followUpTitle: null },
      ],
      commitments: [],
    });
    const days = (rows: Array<{ title: string; dueDate: Date | string | null }>) => rows.map((r) => `${r.title} ${isoDayOf(r.dueDate!)}`).sort().join(" | ");
    check("old note: the review shows the dates the save writes", days(review) === days(made), `${days(review)} vs ${days(made)}`);
    const benAfter = await db.query.contacts.findFirst({ where: eq(contacts.id, ben.id) });
    check("old note: a follow-up already set for later is kept", isoDayOf(benAfter!.nextFollowUpAt!) === "2026-10-20", isoDayOf(benAfter!.nextFollowUpAt!));
    const lena = await db.query.contacts.findFirst({ where: and(eq(contacts.userId, USER), eq(contacts.fullName, "Lena Voss")) });
    check("old note: a new person's follow-up is ahead of today", isoDayOf(lena!.nextFollowUpAt!) === "2026-10-01", isoDayOf(lena!.nextFollowUpAt!));
    // Saved again on another day, the same note still adds nothing.
    await db.update(reminders).set({ status: "dismissed" }).where(eq(reminders.noteBatchId, out.batchId));
    const again = await saveNoteBatch(
      USER,
      {
        sourceText: oldNote, sourceHash: hashSourceNote(oldNote), anchorIso: "2026-06-30", anchorBasis: "note", entryPoint: "capture",
        participants: [{ notes: oldNote, parsed: parsed("Ben Ortiz", null, [], 14), mergeContactId: ben.id, createReminder: true, relationshipScore: 3, tagNames: [] }],
        commitments: [], skipped: { relative: 0, unverifiable: 0, past: 0 },
      },
      { today: new Date(2026, 8, 5, 12) }
    );
    check("old note: a re-paste on a later day creates no second reminder", again.remindersCreated === 0, String(again.remindersCreated));
    // So does an undated promise, whose day the review counted from the day it was read.
    const promised = (dueDateIso: string, today: Date) =>
      saveNoteBatch(
        USER,
        {
          sourceText: oldNote, sourceHash: hashSourceNote(oldNote), anchorIso: "2026-06-30", anchorBasis: "note", entryPoint: "capture", participants: [],
          commitments: [{ title: "Send Ben the pilot proposal", description: null, rawDatePhrase: null, dueDateIso, yearInferred: false, personName: null, contactId: ben.id, actionKind: "task", confidenceScore: 75, sourceExcerpt: oldNote, dateBasis: "vague", anchorIso: "2026-06-30" }],
          skipped: { relative: 0, unverifiable: 0, past: 0 },
        } as SaveNoteBatchInput,
        { today }
      );
    const first = await promised("2026-09-03", new Date(2026, 8, 1, 12));
    const second = await promised("2026-09-07", new Date(2026, 8, 5, 12));
    check("old note: nor does an undated promise, saved again", first.remindersCreated === 1 && second.remindersCreated === 0, `${first.remindersCreated}, ${second.remindersCreated}`);
    // A follow-up due now, or late, is still the thing to do. An old note is no reason to put it off.
    for (const set of [new Date(2026, 8, 1, 12), new Date(2026, 7, 20, 12)]) {
      await db.update(contacts).set({ nextFollowUpAt: set }).where(eq(contacts.id, ben.id));
      await save({}, `August 30: coffee with Ben Ortiz, ${set.getMonth()}.`);
      const now = await db.query.contacts.findFirst({ where: eq(contacts.id, ben.id) });
      check(`old note: a follow-up due ${isoDayOf(set)} is not put off`, isoDayOf(now!.nextFollowUpAt!) === isoDayOf(set), isoDayOf(now!.nextFollowUpAt!));
    }
    // Unattended (a Drive doc): nobody reviews it, so an old doc's undated tasks make no reminders.
    const doc = await save({ fillOnly: true, createReminder: false }, "Old doc about the pilot.");
    check("old note: an unattended import makes no reminder from it", doc.remindersCreated === 0, String(doc.remindersCreated));
  }

  await reset();
  console.log("\nsmoke-note-batch: all checks passed");
  process.exit(0);
}

main().catch((err) => { console.error(err); process.exit(1); });
