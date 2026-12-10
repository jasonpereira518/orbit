/**
 * Meeting capture's server half against a real (throwaway) database, with transcription
 * stubbed: chunks are idempotent by seq and assemble in order whatever order they arrive,
 * only the live recorder may write, a saved meeting stores its summary on the note batch
 * and turns ticked items into reminders exactly once, and discard leaves nothing behind.
 * Run: npx tsx scripts/smoke-meeting-sessions.ts
 */
import "./smoke/_env";
import { SPEECH_LIMITS } from "../src/lib/speech-limits";
import { setDeepgramEnabledForSmoke } from "./smoke/_env";
// The meeting cap is only enforced while Orbit is the one paying, and `_env` strips the key
// from every smoke — so the checks below that expect a 402 need the switch back on.
setDeepgramEnabledForSmoke(true);
process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ||= "pk_test_smoke-meeting-sessions";
process.env.CLERK_SECRET_KEY ||= "sk_test_smoke-meeting-sessions";

import { and, eq } from "drizzle-orm";
import { getDb } from "../src/db";
import {
  contacts,
  gateEvents,
  meetingSessions,
  meetingTranscriptSegments,
  noteBatches,
  reminders,
  speechUsage,
  userSettings,
  type MeetingDigest,
} from "../src/db/schema";
import type { TranscribeOptions } from "../src/lib/ai";
import {
  assembleTranscriptText,
  createMeetingSessionRow,
  discardMeetingSessionRow,
  endMeetingSessionRow,
  getMeetingTranscript,
  getResumableMeeting,
  ingestMeetingChunk,
  markMeetingSessionSaved,
  missingSeqs,
  recordLiveSegments,
  relabelSpeaker,
  validYouClaim,
  type LiveSegmentInput,
  resumeMeetingSessionRow,
  storeMeetingDigest,
  toNoteBatchMeeting,
  type Transcriber,
} from "../src/lib/meeting-sessions";
import { saveNoteBatch, undoNoteBatchForUser, type SaveNoteBatchInput } from "../src/lib/note-batch-save";
import { hashSourceNote } from "../src/lib/suggested-reminder-utils";
import { ensureUserSettings } from "../src/lib/user-settings";
import { encodeWav16 } from "../src/lib/voice-recording";

/** More meeting seconds than any plan allows in a month, whatever the allowances are set to. */
const SPENT_MONTH_SECONDS = Math.max(...Object.values(SPEECH_LIMITS.meeting)) + 60;

const USER = "smoke-meeting-sessions-user";
const OTHER = "smoke-meeting-sessions-other";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

async function reset() {
  const db = await getDb();
  for (const user of [USER, OTHER]) {
    await db.delete(meetingTranscriptSegments).where(eq(meetingTranscriptSegments.userId, user));
    await db.delete(speechUsage).where(eq(speechUsage.userId, user));
    await db.delete(meetingSessions).where(eq(meetingSessions.userId, user));
    await db.delete(reminders).where(eq(reminders.userId, user));
    await db.delete(noteBatches).where(eq(noteBatches.userId, user));
    await db.delete(contacts).where(eq(contacts.userId, user));
    await db.delete(userSettings).where(eq(userSettings.userId, user));
    await ensureUserSettings(user);
    // Pro, because meetings are a paid feature and — since the meter fix — chunk recovery
    // asks `speechAllowance(userId, "meeting")` before it spends Orbit's key. A free account
    // has a meeting limit of 0, i.e. permanently exhausted, so every chunk below would be a
    // 402. The route these functions sit behind already refuses a free account outright
    // (`requireMeetingsUser`), so a paid plan is also the only state they are ever reached in.
    await db
      .update(userSettings)
      .set({ subscriptionStatus: "active", subscriptionPlan: "orbit" })
      .where(eq(userSettings.userId, user));
  }
}

/**
 * A stub transcriber that records every call and returns a line per chunk.
 *
 * `engine` matters: the meeting meter counts ORBIT's Deepgram spend, so `ingestMeetingChunk`
 * books seconds only when Deepgram actually ran. The default stays "whisper" (the user's own
 * key — Orbit paid nothing) so the bulk of the checks below exercise the storage rules without
 * touching usage; the metering section passes "deepgram".
 */
function stubTranscriber(engine: "whisper" | "deepgram" = "whisper") {
  const calls: { filename?: string; opts?: TranscribeOptions; bytes: number }[] = [];
  const fn: Transcriber = async (_userId, input, opts) => {
    calls.push({ filename: input.filename, opts, bytes: Buffer.from(input.base64, "base64").length });
    const seq = Number(input.filename?.match(/meeting-(\d+)/)?.[1] ?? -1);
    return { text: `line ${seq}`, engine };
  };
  return { fn, calls };
}

const WAV = encodeWav16(new Int16Array(16_000)); // one second of silence, as real WAV bytes
const meta = (seq: number, recorderId: string | null) => ({
  seq,
  startMs: seq * 60_000,
  endMs: (seq + 1) * 60_000,
  recorderId,
});

const DIGEST: MeetingDigest = {
  title: "Pilot review",
  summary: "We reviewed the pilot and agreed next steps.",
  keyPoints: ["Pilot is live with three customers"],
  decisions: ["Price per workspace"],
  actionItems: [
    { text: "Send Priya the deck", owner: "me", duePhrase: null, sourceExcerpt: null },
    { text: "Chase legal", owner: "Marcus Lee", duePhrase: "by Friday", sourceExcerpt: null },
  ],
  blockers: [{ text: "Legal sign-off from Acme's counsel", owner: null, sourceExcerpt: null }],
  openQuestions: [{ text: "Seat or workspace pricing for the enterprise tier?", askedBy: "Priya Raman", sourceExcerpt: null }],
  participants: [{ name: "Priya Raman", present: true, context: "Runs the pilot" }],
  datedQuotes: [],
  notes: "Met with Priya about the pilot.",
};

async function main() {
  await reset();
  const db = await getDb();

  // ── Sessions ────────────────────────────────────────────────────────────────────────
  const first = await createMeetingSessionRow(USER, {
    title: "  Pilot   review  ",
    attendees: [{ name: "Priya Raman" }, { name: "priya raman" }, { name: " " }],
    includesMic: true,
    captureSurface: "browser",
    recorderId: "rec-A",
  });
  check("a session starts recording", first.status === "recording" && first.recorderId === "rec-A");
  check("…with a cleaned title", first.title === "Pilot review");
  check("…and deduplicated attendees", first.attendees.length === 1 && first.attendees[0]!.name === "Priya Raman");

  const second = await createMeetingSessionRow(USER, { includesMic: false, recorderId: "rec-B" });
  const firstAfter = await db.query.meetingSessions.findFirst({ where: eq(meetingSessions.id, first.id) });
  check("starting a new meeting ends the one still marked recording", firstAfter?.status === "ended" && firstAfter.recorderId === null);
  await discardMeetingSessionRow(USER, second.id);

  // ── Chunks ──────────────────────────────────────────────────────────────────────────
  // Resume the first so rec-C owns it, then send chunks out of order.
  const resumed = await resumeMeetingSessionRow(USER, first.id, "rec-C");
  check("resume hands the session to a new recorder", resumed.ok && resumed.session.recorderId === "rec-C" && resumed.session.status === "recording");

  const t = stubTranscriber();
  const c1 = await ingestMeetingChunk(USER, first.id, meta(1, "rec-C"), WAV, t.fn);
  check("a chunk is transcribed and stored", c1.ok && c1.text === "line 1" && !c1.duplicate);
  check("…as WAV bytes, base64'd for the engine", t.calls[0]?.bytes === WAV.byteLength);
  check("…with no context when nothing came before", t.calls[0]?.opts?.contextText == null);
  check("…counted under its own usage operation", t.calls[0]?.opts?.operation === "meeting.transcribe" && t.calls[0]?.opts?.allowEmpty === true);

  const c0 = await ingestMeetingChunk(USER, first.id, meta(0, "rec-C"), WAV, t.fn);
  check("an earlier seq arriving late is stored", c0.ok && c0.text === "line 0");

  const c2 = await ingestMeetingChunk(USER, first.id, meta(2, "rec-C"), WAV, t.fn);
  check("the previous chunk's text is sent as context", c2.ok && t.calls.at(-1)?.opts?.contextText === "line 1");

  const callsBefore = t.calls.length;
  const again = await ingestMeetingChunk(USER, first.id, meta(0, "rec-C"), WAV, t.fn);
  check("a repeated seq is acknowledged as a duplicate", again.ok && again.duplicate && again.text === "line 0");
  check("…without transcribing it twice", t.calls.length === callsBefore);

  const silent = await ingestMeetingChunk(USER, first.id, meta(3, "rec-C"), null, t.fn);
  check("a silent chunk is stored as silence", silent.ok && silent.engine === "silent" && silent.text === "");
  check("…at no transcription cost", t.calls.length === callsBefore);

  const hijack = await ingestMeetingChunk(USER, first.id, meta(4, "rec-OLD"), WAV, t.fn);
  check("another recorder is refused while this one records", !hijack.ok && hijack.status === 409);

  const stranger = await ingestMeetingChunk(OTHER, first.id, meta(4, "rec-C"), WAV, t.fn);
  check("another user's meeting is not found", !stranger.ok && stranger.status === 404);

  const badId = await ingestMeetingChunk(USER, "not-a-uuid", meta(0, "rec-C"), WAV, t.fn);
  check("a malformed id is a 404, not a database error", !badId.ok && badId.status === 404);

  const badMeta = await ingestMeetingChunk(USER, first.id, { seq: -1, startMs: 0, endMs: 1, recorderId: "rec-C" }, WAV, t.fn);
  check("a bad seq is refused", !badMeta.ok && badMeta.status === 400);

  await endMeetingSessionRow(USER, first.id, { durationMs: 250_000 });
  const late = await ingestMeetingChunk(USER, first.id, meta(5, "rec-anyone"), WAV, t.fn);
  check("after Stop, an outbox straggler from any tab is accepted", late.ok && late.text === "line 5");

  const transcript = (await getMeetingTranscript(USER, first.id))!;
  check("segments come back in seq order", transcript.segments.map((s) => s.seq).join() === "0,1,2,3,5");
  check("the text skips silence and keeps order", transcript.text === "line 0\n\nline 1\n\nline 2\n\nline 5");

  // ── One chunk, one bill ──────────────────────────────────────────────────────────────
  // Two uploads of the same seq at once (a retry racing a slow first attempt) used to both
  // reach the transcriber. The claim makes the second wait for the first.
  const racing = await createMeetingSessionRow(USER, { includesMic: false, recorderId: "rec-R" });
  let slowCalls = 0;
  const slow: Transcriber = async () => {
    slowCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { text: "once", engine: "deepgram" };
  };
  const [ra, rb] = await Promise.all([
    ingestMeetingChunk(USER, racing.id, meta(0, "rec-R"), WAV, slow),
    ingestMeetingChunk(USER, racing.id, meta(0, "rec-R"), WAV, slow),
  ]);
  check("two concurrent uploads of one chunk transcribe it once", slowCalls === 1, `calls=${slowCalls}`);
  const loser = [ra, rb].find((r) => !r.ok);
  check("…the second is told to retry later", loser !== undefined && !loser.ok && loser.status === 429 && "retryAfterSec" in loser && loser.retryAfterSec > 0, JSON.stringify([ra, rb]));
  const raceRetry = await ingestMeetingChunk(USER, racing.id, meta(0, "rec-R"), WAV, slow);
  check("…and its retry gets the stored segment back", raceRetry.ok && raceRetry.duplicate && raceRetry.text === "once" && slowCalls === 1);

  const failing: Transcriber = async () => { throw new Error("provider down"); };
  const failed = await ingestMeetingChunk(USER, racing.id, meta(1, "rec-R"), WAV, failing).then(() => null, (err: Error) => err);
  check("a failed transcription still throws to the route", failed instanceof Error);
  const retry = await ingestMeetingChunk(USER, racing.id, meta(1, "rec-R"), WAV, slow);
  check("…and releases its claim, so the retry runs at once", retry.ok && retry.text === "once" && !retry.duplicate, JSON.stringify(retry));
  await discardMeetingSessionRow(USER, racing.id);

  // ── "You" is known late; the sentences before it are relabelled ─────────────────────
  {
    const talk = await createMeetingSessionRow(USER, { includesMic: true, recorderId: "rec-Y" });
    const seg = (seq: number, speaker: string) => ({ seq, startMs: seq * 5_000, endMs: seq * 5_000 + 4_000, speaker, text: `line ${seq}` });
    await recordLiveSegments(USER, talk.id, { recorderId: "rec-Y", segments: [seg(0, "speaker-1"), seg(1, "speaker-2"), seg(2, "speaker-1")] });
    // A reconnect's connection began at seq 3 and numbered on; its first voice was the user too.
    await recordLiveSegments(USER, talk.id, {
      recorderId: "rec-Y",
      segments: [seg(3, "speaker-3"), seg(4, "speaker-1")],
      you: { label: "speaker-3", fromSeq: 3 },
    });
    let speakers = (await getMeetingTranscript(USER, talk.id))!.segments.map((s) => s.speaker).join(",");
    check("a claim relabels only its own connection's sentences", speakers === "speaker-1,speaker-2,speaker-1,you,speaker-1", speakers);
    const late = await recordLiveSegments(USER, talk.id, { recorderId: "rec-Y", segments: [], you: { label: "speaker-1", fromSeq: 0 } });
    speakers = (await getMeetingTranscript(USER, talk.id))!.segments.map((s) => s.speaker).join(",");
    check("a claim on an empty batch (the last flush at Stop) still lands", late.ok && speakers === "you,speaker-2,you,you,you", speakers);
    check("a malformed claim is refused by the validator", validYouClaim({ label: "you", fromSeq: 0 }) === null && validYouClaim({ label: "speaker-1", fromSeq: -1 }) === null);
    await discardMeetingSessionRow(USER, talk.id);
  }
  // ── The person names a voice; Undo reverses exactly what it changed ─────────────────
  {
    const talk = await createMeetingSessionRow(USER, { includesMic: true, recorderId: "rec-N" });
    const seg = (seq: number, speaker: string | null) => ({ seq, startMs: seq * 5_000, endMs: seq * 5_000 + 4_000, speaker, text: `line ${seq}` });
    await recordLiveSegments(USER, talk.id, {
      recorderId: "rec-N",
      segments: [seg(0, "speaker-1"), seg(1, "speaker-2"), seg(2, "speaker-1"), seg(3, "speaker-4")],
    });
    const labels = async () => (await getMeetingTranscript(USER, talk.id))!.segments.map((s) => s.speaker).join(",");
    check("a resumed recording numbers on from the highest voice stored", (await getResumableMeeting(USER))?.speakerOffset === 4);
    const named = await relabelSpeaker(USER, talk.id, { from: "speaker-1", to: "Priya" });
    check("naming a voice renames its lines and says which", named?.join() === "0,2" && (await labels()) === "Priya,speaker-2,Priya,speaker-4", await labels());
    // A later line from the same voice, sent with its name (the live path's rename map).
    const later = await recordLiveSegments(USER, talk.id, { recorderId: "rec-N", segments: [seg(4, "Priya")] });
    check("a named line is accepted from the live path", later.ok, JSON.stringify(later));
    await relabelSpeaker(USER, talk.id, { from: "speaker-2", to: "you" });
    check("Me is the user's own label", (await labels()) === "Priya,you,Priya,speaker-4,Priya", await labels());
    await relabelSpeaker(USER, talk.id, { from: "Priya", to: "speaker-1", seqs: named! });
    check("Undo reverses exactly the lines it named", (await labels()) === "speaker-1,you,speaker-1,speaker-4,Priya", await labels());
    check("an empty Undo changes nothing", (await relabelSpeaker(USER, talk.id, { from: "Priya", to: "speaker-1", seqs: [] }))?.length === 0);
    check("another account can't rename it", (await relabelSpeaker(OTHER, talk.id, { from: "speaker-4", to: "Mallory" })) === null);
    const junk = await recordLiveSegments(USER, talk.id, { recorderId: "rec-N", segments: [seg(5, "x".repeat(500))] });
    check("a live label that is no name is refused", !junk.ok, JSON.stringify(junk));
    await discardMeetingSessionRow(USER, talk.id);
  }

  check("a seq that never arrived is reported missing", transcript.missingSeqs.join() === "4");
  check("lastSeq tracks the highest stored", transcript.session.lastSeq === 5);
  check("duration tracks the furthest chunk end", transcript.session.durationMs === 360_000);

  check("assembleTranscriptText sorts whatever it is given", assembleTranscriptText([{ seq: 2, text: "c" }, { seq: 0, text: "a" }, { seq: 1, text: " " }]) === "a\n\nc");
  check("missingSeqs on a dense run is empty", missingSeqs([0, 1, 2], 2).length === 0);

  const resumable = await getResumableMeeting(USER);
  check("the unfinished meeting is offered for resuming", resumable?.id === first.id && resumable.segmentCount === 5 && resumable.lastSeq === 5);

  // ── Analysis stored ─────────────────────────────────────────────────────────────────
  await storeMeetingDigest(USER, first.id, { digest: DIGEST });
  const analyzed = await db.query.meetingSessions.findFirst({ where: eq(meetingSessions.id, first.id) });
  check("a stored digest marks the meeting analyzed", analyzed?.status === "analyzed" && analyzed.digest?.title === "Pilot review");
  const summary = toNoteBatchMeeting(analyzed!);
  check("the results snapshot keeps the session's own title", summary.title === "Pilot review" && summary.sessionId === first.id);

  // ── Save: a meeting with no people and no dates is still a save ─────────────────────
  const corpus = "Video call — Pilot review. These are my notes.";
  const saveInput: SaveNoteBatchInput = {
    sourceText: corpus,
    sourceHash: hashSourceNote(corpus),
    anchorIso: "2026-09-11",
    anchorBasis: "hint",
    entryPoint: "capture",
    participants: [],
    commitments: [],
    skipped: { relative: 0, unverifiable: 0, past: 0 },
    meeting: {
      summary,
      extraReminders: [
        { kind: "action", title: "Send Priya the deck", ownerName: null, sourceExcerpt: null },
        { kind: "blocker", title: "Legal sign-off from Acme's counsel", ownerName: null, sourceExcerpt: "waiting on counsel" },
        { kind: "question", title: "Seat or workspace pricing for the enterprise tier?", ownerName: "Priya Raman", sourceExcerpt: null },
        { kind: "action", title: "   ", ownerName: null, sourceExcerpt: null },
      ],
    },
  };
  const saved = await saveNoteBatch(USER, saveInput);
  check("a meeting-only batch saves", Boolean(saved.batchId) && saved.created === 0);
  check("…with the meeting on the result", saved.result.meeting?.sessionId === first.id && saved.result.meeting.decisions[0] === "Price per workspace");
  const batchRow = await db.query.noteBatches.findFirst({ where: eq(noteBatches.id, saved.batchId) });
  check("…persisted on the batch row", batchRow?.result.meeting?.title === "Pilot review");

  const rems = await db.query.reminders.findMany({ where: and(eq(reminders.userId, USER), eq(reminders.noteBatchId, saved.batchId)) });
  const titles = rems.map((r) => r.title).sort();
  check("each ticked item became one reminder (blank titles skipped)", rems.length === 3, titles.join(" | "));
  check("blockers read as something to unblock", titles.includes("Unblock: Legal sign-off from Acme's counsel"));
  check("questions read as something to answer", titles.includes("Answer: Seat or workspace pricing for the enterprise tier?"));
  check("they carry the meeting's name", rems.every((r) => r.description === 'From the meeting "Pilot review"'));
  check("…and are due on the follow-up window", rems.every((r) => r.dateBasis === "window" && r.reminderType === "ai_suggested"));
  check("an owner not in the batch leaves the reminder unassigned", rems.every((r) => r.contactId === null));

  const resaved = await saveNoteBatch(USER, saveInput);
  const after = await db.query.reminders.findMany({ where: eq(reminders.userId, USER) });
  check("saving the same meeting again creates no duplicate reminders", resaved.remindersCreated === 0 && after.length === 3, String(after.length));

  await markMeetingSessionSaved(USER, first.id, saved.batchId);
  const savedSession = await db.query.meetingSessions.findFirst({ where: eq(meetingSessions.id, first.id) });
  check("the session records its batch", savedSession?.status === "saved" && savedSession.noteBatchId === saved.batchId);
  const afterSave = await ingestMeetingChunk(USER, first.id, meta(6, null), WAV, t.fn);
  check("a new chunk for a saved meeting is refused", !afterSave.ok && afterSave.status === 410);
  const ackAfterSave = await ingestMeetingChunk(USER, first.id, meta(5, null), WAV, t.fn);
  check("…but a stored one is still acknowledged, so the outbox can clear", ackAfterSave.ok && ackAfterSave.duplicate);
  check("a saved meeting is not offered for resuming", (await getResumableMeeting(USER)) === null);

  const undone = await undoNoteBatchForUser(USER, saved.batchId);
  check("undo dismisses the meeting's reminders", undone.remindersDismissed === 3, String(undone.remindersDismissed));

  // ── Save with a participant: digest items that repeat a card's action item are skipped ─
  {
    const other = await createMeetingSessionRow(USER, { includesMic: true, recorderId: "rec-D" });
    await storeMeetingDigest(USER, other.id, { digest: DIGEST });
    const row = await db.query.meetingSessions.findFirst({ where: eq(meetingSessions.id, other.id) });
    const text = "Second meeting notes with Marcus.";
    const out = await saveNoteBatch(USER, {
      sourceText: text,
      sourceHash: hashSourceNote(text),
      anchorIso: "2026-09-11",
      anchorBasis: "hint",
      entryPoint: "capture",
      participants: [
        {
          notes: text,
          parsed: {
            name: "Marcus Lee", company: null, role: null, presence: "participant", location: null, email: null,
            linkedin_url: null, met_at: null, topics: [], action_items: ["Chase legal"], follow_up_recommendation: null,
            follow_up_days: null, relationship_score_suggestion: 2, relevance: null, tags: [], summary: null, key_facts: [],
            opportunities: [], implied_next_steps: [], shared_interests: [], suggested_next_message: null, confidence: 0.9,
            interaction_date: null, low_confidence_fields: [],
          },
          createReminder: false,
          relationshipScore: 2,
          tagNames: [],
          interactionType: "call",
        },
      ],
      commitments: [],
      skipped: { relative: 0, unverifiable: 0, past: 0 },
      meeting: {
        summary: toNoteBatchMeeting(row!),
        extraReminders: [
          { kind: "action", title: "Chase legal", ownerName: "Marcus Lee", sourceExcerpt: null },
          { kind: "blocker", title: "Waiting on the security review", ownerName: "Marcus Lee", sourceExcerpt: null },
        ],
      },
    });
    const r = await db.query.reminders.findMany({ where: and(eq(reminders.userId, USER), eq(reminders.noteBatchId, out.batchId)) });
    const chase = r.filter((x) => x.title.toLowerCase().includes("chase legal"));
    check("a digest item repeating a person's action item is not doubled", chase.length === 1, r.map((x) => x.title).join(" | "));
    const unblock = r.find((x) => x.title.startsWith("Unblock:"));
    check("an owner who is in the batch gets the reminder", Boolean(unblock) && unblock!.contactId === out.contactIds[0]);
    await discardMeetingSessionRow(USER, other.id);
  }

  // ── Discard ────────────────────────────────────────────────────────────────────────
  {
    const doomed = await createMeetingSessionRow(USER, { includesMic: true, recorderId: "rec-E" });
    await ingestMeetingChunk(USER, doomed.id, meta(0, "rec-E"), WAV, stubTranscriber().fn);
    check("another user cannot discard it", !(await discardMeetingSessionRow(OTHER, doomed.id)));
    check("the owner can", await discardMeetingSessionRow(USER, doomed.id));
    const s = await db.query.meetingSessions.findFirst({ where: eq(meetingSessions.id, doomed.id) });
    const segs = await db.query.meetingTranscriptSegments.findMany({ where: eq(meetingTranscriptSegments.sessionId, doomed.id) });
    check("discard deletes the session and every line of it", !s && segs.length === 0);
  }

  // ── Live segments ──────────────────────────────────────────────────────────────────
  console.log("\nlive segments");
  {
    const session = await createMeetingSessionRow(USER, { includesMic: true, recorderId: "rec-1" });
    const first = await recordLiveSegments(USER, session.id, {
      recorderId: "rec-1",
      segments: [
        { seq: 0, startMs: 0, endMs: 4_000, speaker: "you", text: "Met Priya from Stripe." },
        { seq: 1, startMs: 4_000, endMs: 9_000, speaker: "speaker-1", text: "We talked about pricing." },
      ],
    });
    check("both segments are written", first.ok && first.written === 2);
    check("duration follows the last segment", first.ok && first.durationMs === 9_000);

    const again = await recordLiveSegments(USER, session.id, {
      recorderId: "rec-1",
      segments: [{ seq: 1, startMs: 4_000, endMs: 9_000, speaker: "speaker-1", text: "We talked about pricing." }],
    });
    check("a retried batch writes nothing new", again.ok && again.written === 0);

    const stolen = await recordLiveSegments(USER, session.id, {
      recorderId: "rec-2",
      segments: [{ seq: 2, startMs: 9_000, endMs: 12_000, speaker: null, text: "Later." }],
    });
    check("another recorder is refused", !stolen.ok && stolen.status === 409);

    const rows = await db.select().from(meetingTranscriptSegments).where(eq(meetingTranscriptSegments.sessionId, session.id));
    check("speakers are stored", rows.find((r) => r.seq === 0)?.speaker === "you");
    check("the engine is deepgram", rows.every((r) => r.engine === "deepgram"));

    const usage = await db.select().from(speechUsage).where(eq(speechUsage.sessionId, session.id));
    check("usage is metered once, in seconds", usage.length === 1 && usage[0]?.seconds === 9);

    const empty = await recordLiveSegments(USER, session.id, { recorderId: "rec-1", segments: [] });
    check("an empty batch is a no-op success, not an error", empty.ok && empty.written === 0 && empty.durationMs === 9_000);

    // A route parses JSON and casts it — nothing upstream guarantees a segment actually has
    // the shape it claims to, so a missing `text` must come back as this function's own 400
    // rather than throwing a TypeError out of `.length` that the route's catch turns into a 502.
    const malformed = await recordLiveSegments(USER, session.id, {
      recorderId: "rec-1",
      segments: [{ seq: 3, startMs: 12_000, endMs: 13_000, speaker: "you" } as unknown as LiveSegmentInput],
    });
    check("a segment missing text is a 400, not a thrown error", !malformed.ok && malformed.status === 400);

    await discardMeetingSessionRow(USER, session.id);
  }

  // ── Chunk recovery spends the MEETING meter ─────────────────────────────────────────
  // The firewall case: `wss://` is blocked, the live socket never opens, and every minute of
  // the meeting comes up the chunk route instead. That is Orbit's Deepgram key either way, so
  // it must check and spend the `meeting` cap — it used to check and spend `shortform`, which
  // left the 5 h meeting cap reading zero for a three-hour meeting and quietly drained the
  // user's voice-note allowance until voice notes stopped working.
  console.log("\nchunk recovery spends the meeting meter");
  {
    await reset();
    const session = await createMeetingSessionRow(USER, { includesMic: true, recorderId: "rec-M" });
    const dg = stubTranscriber("deepgram");

    const one = await ingestMeetingChunk(USER, session.id, meta(0, "rec-M"), WAV, dg.fn);
    check("a recovered chunk is stored", one.ok && one.engine === "deepgram");
    check("…and carries its session id, so the Deepgram request can be tagged", dg.calls[0]?.opts?.sessionId === session.id);

    let usage = await db.select().from(speechUsage).where(eq(speechUsage.userId, USER));
    check("it spends the meeting meter", usage.length === 1 && usage[0]?.kind === "meeting", JSON.stringify(usage));
    check("…and not a second of short-form", usage.every((u) => u.kind !== "shortform"));
    check("…metered as a position on the meeting's clock", usage[0]?.seconds === 60, String(usage[0]?.seconds));
    check("…on the session's own row", usage[0]?.sessionId === session.id);

    // A chunk transcribed on the USER's key is not Orbit's spend, so the meter must not move.
    const byok = stubTranscriber("whisper");
    await ingestMeetingChunk(USER, session.id, meta(1, "rec-M"), WAV, byok.fn);
    usage = await db.select().from(speechUsage).where(eq(speechUsage.userId, USER));
    check("a chunk on the user's own key never moves it", usage.length === 1 && usage[0]?.seconds === 60);

    // Live and chunk recovery meter the SAME number into the SAME row — the session's
    // high-water mark — so a recovery chunk during a healthy live stretch is not a second
    // charge for audio the live path already booked. The number is the clock MINUS the
    // minute the user's own key carried: three minutes have elapsed, Orbit paid for two.
    await recordLiveSegments(USER, session.id, {
      recorderId: "rec-M",
      segments: [{ seq: 10, startMs: 120_000, endMs: 180_000, speaker: "you", text: "Live." }],
    });
    usage = await db.select().from(speechUsage).where(eq(speechUsage.userId, USER));
    check("live segments raise the same row, not a new one", usage.length === 1, `${usage.length} rows`);
    check(
      "…to the clock minus the stretch Orbit never paid for",
      usage[0]?.seconds === 120,
      String(usage[0]?.seconds)
    );

    const overlap = await ingestMeetingChunk(USER, session.id, { seq: 11, startMs: 120_000, endMs: 180_000, recorderId: "rec-M" }, WAV, dg.fn);
    check("a recovery chunk under live-covered audio still stores", overlap.ok);
    usage = await db.select().from(speechUsage).where(eq(speechUsage.userId, USER));
    check("…but is not charged twice", usage.length === 1 && usage[0]?.seconds === 120, String(usage[0]?.seconds));

    // LENIENT: the cap stops a NEW meeting, never one already recording. This session has
    // audio on Deepgram, so a spent month lets it finish (`meetingSecondsAllowed`).
    await db.insert(speechUsage).values({
      userId: USER,
      kind: "meeting",
      seconds: SPENT_MONTH_SECONDS,
      source: "stream",
      sessionId: "22222222-2222-4222-8222-222222222222",
    });
    const callsBefore = dg.calls.length;
    const pastCap = await ingestMeetingChunk(USER, session.id, meta(12, "rec-M"), WAV, dg.fn);
    check("a meeting already recording finishes past a spent cap", pastCap.ok && pastCap.engine === "deepgram", JSON.stringify(pastCap));
    check("…transcribing the chunk once", dg.calls.length === callsBefore + 1);

    const stillSilent = await ingestMeetingChunk(USER, session.id, meta(13, "rec-M"), null, dg.fn);
    check("…while a silent chunk, which costs nothing, still records", stillSilent.ok && stillSilent.engine === "silent");

    // The kill switch, with that same spent cap still in place. `ORBIT_DEEPGRAM=off` sends
    // this chunk to the user's own OpenAI/Gemini key, which costs Orbit nothing — so the cap
    // has nothing to protect and must not refuse. Before this, pulling the incident lever
    // also stopped every paying account whose month was spent from recording at all.
    setDeepgramEnabledForSmoke(false);
    const byokUnderSpentCap = await ingestMeetingChunk(USER, session.id, meta(14, "rec-M"), WAV, byok.fn);
    check(
      "with Deepgram off, a spent cap does not refuse the chunk",
      byokUnderSpentCap.ok && byokUnderSpentCap.engine === "whisper",
      JSON.stringify(byokUnderSpentCap)
    );
    setDeepgramEnabledForSmoke(true);

    // And the cap still bites where it should: a meeting with nothing recorded yet.
    const fresh = await createMeetingSessionRow(USER, { includesMic: false, recorderId: "rec-F" });
    const freshBefore = dg.calls.length;
    const refused = await ingestMeetingChunk(USER, fresh.id, meta(0, "rec-F"), WAV, dg.fn);
    check("a meeting with nothing recorded yet is refused once the month is spent", !refused.ok && refused.status === 402, JSON.stringify(refused));
    check("…before spending anything on it", dg.calls.length === freshBefore);
    // Audit D1: a speech-cap 402 used to leave no gate row; the refusal is unchanged.
    const capRows = await db.select().from(gateEvents).where(and(eq(gateEvents.userId, USER), eq(gateEvents.feature, "speechMeeting")));
    check("the spent-cap refusal is recorded as a speechMeeting gate hit, on the account's plan, with its route",
      capRows.length === 1 && capRows[0]!.plan === "orbit" && (capRows[0]!.context as { route?: string }).route === "meeting.chunk", JSON.stringify(capRows));
    const refusedAgain = await ingestMeetingChunk(USER, fresh.id, meta(1, "rec-F"), WAV, dg.fn);
    check("…refused again with the same 402, and still one row (throttled)",
      !refusedAgain.ok && refusedAgain.status === 402 && (await db.select().from(gateEvents).where(and(eq(gateEvents.userId, USER), eq(gateEvents.feature, "speechMeeting")))).length === 1);
    await discardMeetingSessionRow(USER, fresh.id);
  }

  // ── What the meter books is the audio ORBIT paid for ────────────────────────────────
  // The reviewed bug: a recovery chunk booked `ceil(durationMs / 1000)` — the whole elapsed
  // clock — whenever THAT chunk ran on Deepgram, however many earlier ones had fallen through
  // to the user's own key. Deepgram erroring for a minute mid-meeting therefore charged the
  // user's meeting cap for a minute Orbit never bought.
  console.log("\nthe meeting meter books only the audio Orbit paid Deepgram for");
  {
    await reset();
    const dg = stubTranscriber("deepgram");
    const byok = stubTranscriber("whisper");

    // A meeting Deepgram carried end to end: the meter is the whole clock.
    const whole = await createMeetingSessionRow(USER, { includesMic: true, recorderId: "rec-W" });
    for (const seq of [0, 1, 2, 3]) {
      await ingestMeetingChunk(USER, whole.id, meta(seq, "rec-W"), WAV, dg.fn);
    }
    let usage = await db.select().from(speechUsage).where(eq(speechUsage.sessionId, whole.id));
    check("Deepgram carried all four minutes, so all four are metered", usage[0]?.seconds === 240, String(usage[0]?.seconds));

    // The same meeting with Deepgram dropping out for one minute in the middle. One minute
    // less metered — the clock still ran, Orbit's key did not.
    const dropped = await createMeetingSessionRow(USER, { includesMic: true, recorderId: "rec-D" });
    await ingestMeetingChunk(USER, dropped.id, meta(0, "rec-D"), WAV, dg.fn);
    await ingestMeetingChunk(USER, dropped.id, meta(1, "rec-D"), WAV, byok.fn);
    await ingestMeetingChunk(USER, dropped.id, meta(2, "rec-D"), WAV, dg.fn);
    await ingestMeetingChunk(USER, dropped.id, meta(3, "rec-D"), WAV, dg.fn);
    usage = await db.select().from(speechUsage).where(eq(speechUsage.sessionId, dropped.id));
    check(
      "a minute on the user's own key is metered as LESS than the clock, by that minute",
      usage[0]?.seconds === 180,
      String(usage[0]?.seconds)
    );
    const droppedRow = await db.query.meetingSessions.findFirst({ where: eq(meetingSessions.id, dropped.id) });
    check("the clock itself still ran for the full four minutes", droppedRow?.durationMs === 240_000, String(droppedRow?.durationMs));
    check("…and the session remembers the minute it spent elsewhere", droppedRow?.offDeepgramMs === 60_000, String(droppedRow?.offDeepgramMs));

    // Silence is the same story: nothing is sent to Deepgram, so nothing is charged, even
    // though a later Deepgram chunk carries the clock past it.
    const quiet = await createMeetingSessionRow(USER, { includesMic: true, recorderId: "rec-Q" });
    await ingestMeetingChunk(USER, quiet.id, meta(0, "rec-Q"), WAV, dg.fn);
    await ingestMeetingChunk(USER, quiet.id, meta(1, "rec-Q"), null, dg.fn);
    await ingestMeetingChunk(USER, quiet.id, meta(2, "rec-Q"), WAV, dg.fn);
    usage = await db.select().from(speechUsage).where(eq(speechUsage.sessionId, quiet.id));
    check("a silent minute is not charged either", usage[0]?.seconds === 120, String(usage[0]?.seconds));

    // And the property the whole design rests on: live and recovery book the SAME number
    // into the SAME row, so replaying either path cannot charge the meeting twice.
    const mixed = await createMeetingSessionRow(USER, { includesMic: true, recorderId: "rec-X" });
    await recordLiveSegments(USER, mixed.id, {
      recorderId: "rec-X",
      segments: [{ seq: 0, startMs: 0, endMs: 60_000, speaker: "you", text: "Live." }],
    });
    await ingestMeetingChunk(USER, mixed.id, { seq: 1, startMs: 60_000, endMs: 120_000, recorderId: "rec-X" }, WAV, dg.fn);
    await recordLiveSegments(USER, mixed.id, {
      recorderId: "rec-X",
      segments: [{ seq: 2, startMs: 120_000, endMs: 180_000, speaker: "you", text: "Live again." }],
    });
    // Both paths report their totals a second time, the way a retried batch or a redelivered
    // chunk would.
    await recordLiveSegments(USER, mixed.id, {
      recorderId: "rec-X",
      segments: [{ seq: 2, startMs: 120_000, endMs: 180_000, speaker: "you", text: "Live again." }],
    });
    await ingestMeetingChunk(USER, mixed.id, { seq: 1, startMs: 60_000, endMs: 120_000, recorderId: "rec-X" }, WAV, dg.fn);
    usage = await db.select().from(speechUsage).where(eq(speechUsage.sessionId, mixed.id));
    check("live plus recovery is one row", usage.length === 1, `${usage.length} rows`);
    check("…metered once, at the session's clock", usage[0]?.seconds === 180, String(usage[0]?.seconds));
  }

  await reset();
  console.log("\nsmoke-meeting-sessions: all checks passed");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
