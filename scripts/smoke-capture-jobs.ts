/**
 * The durable capture job, end to end against PGlite with the model stubbed out:
 * queue → claim → ready → decisions → save → saved, plus the properties that make it safe
 * to re-run from a re-kick, a second tab or the stall sweep.
 *
 * Run: npx tsx scripts/smoke-capture-jobs.ts
 */
import "./smoke/_env";
process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ||= "pk_test_smoke-capture-jobs";
process.env.CLERK_SECRET_KEY ||= "sk_test_smoke-capture-jobs";

import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import { captureJobs, contactOpportunities, contacts, ignoredPeople, interactions, noteBatches, reminders, userSettings } from "../src/db/schema";
import {
  CAPTURE_CLAIM_STALE_MS,
  claimCaptureJob,
  createCaptureJob,
  discardCaptureJobRow,
  findActiveCaptureJob,
  recordCaptureChoicesRow,
  recordCaptureDecisionRow,
  restoreCaptureJobRow,
  queueCaptureJobRow,
  appendIngestedBlocks,
  appendSourceFileHashes,
  createCaptureJobWithId,
  findCapturedFileRows,
  findJobBySourceHash,
  findPriorCapture,
  heartbeatCaptureJob,
  markCaptureJobTranscribed,
  captureJobLooksStuck,
  settleCaptureJob,
  mergeCaptureBatchRows,
  toCaptureJobView,
} from "../src/lib/capture-jobs";
import { listPendingCapturesFor } from "../src/lib/capture-history";
import { loadNotificationPanel } from "../src/lib/notification-panel";
import { AI_INCOMPLETE_MESSAGE, splitReference } from "../src/lib/errors";
import { randomUUID } from "node:crypto";
import { saveNoteBatch, type SaveNoteBatchInput, type SaveNoteBatchOptions } from "../src/lib/note-batch-save";
import { assembleCaptureCorpus, runCaptureJobById, type CaptureRunnerDeps } from "../src/lib/capture-job-runner";
import type { CaptureParseResult } from "../src/lib/capture/types";
import { emptyNoteBatchResult } from "../src/lib/note-batches";
import { splitDecisions } from "../src/lib/capture/combine-results";
import { clearVerdict, firstPendingIndex } from "../src/lib/capture/review-reducer";
import { hashSourceNote } from "../src/lib/suggested-reminder-utils";
import { ensureUserSettings } from "../src/lib/user-settings";

const USER = "smoke-capture-jobs-user";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

function person(name: string, over: Partial<CaptureParseResult["items"][number]["parsed"]> = {}) {
  return {
    name, company: "Acme", role: "Engineer", presence: "participant" as const, location: null, email: null, linkedin_url: null,
    met_at: "Demo day", topics: [], action_items: [], follow_up_recommendation: null, follow_up_days: null,
    relationship_score_suggestion: 3, relevance: null, tags: [], summary: `Met ${name}`, key_facts: [], opportunities: [], implied_next_steps: [],
    shared_interests: [], suggested_next_message: null, confidence: 0.9, interaction_date: "2026-09-01", low_confidence_fields: [],
    ...over,
  };
}

function fakeParse(corpus: string): CaptureParseResult {
  return {
    items: [
      {
        key: "0-Ada Lovelace", notes: "Met Ada", parsed: person("Ada Lovelace"), duplicates: [], suggestedMergeId: null, sharedNoteTexts: [],
        interactionDate: "2026-09-01", interactionType: "meeting_note", impliedSteps: [], cadence: null,
        opportunities: [
          // Filed as an introduction by the extraction. It is a referral, and the review's
          // Select is the only place that can say so.
          { kind: "introduction", label: "forward my resume to the infra team", direction: "they_offer", sourceExcerpt: "She offered to forward my resume to the infra team.", rawDatePhrase: null, confidenceScore: 85, dueDateIso: null },
          { kind: "speaker", label: "a slot at their internal talk series", direction: "they_offer", sourceExcerpt: "Mentioned a slot at their internal talk series.", rawDatePhrase: null, confidenceScore: 70, dueDateIso: null },
        ],
      },
      { key: "1-Grace Hopper", notes: "Met Grace", parsed: person("Grace Hopper", { relationship_score_suggestion: 5 }), duplicates: [], suggestedMergeId: null, sharedNoteTexts: [], interactionDate: "2026-09-01", interactionType: "meeting_note", opportunities: [], impliedSteps: [], cadence: null },
      { key: "2-Alan Turing", notes: "Met Alan", parsed: person("Alan Turing"), duplicates: [], suggestedMergeId: null, sharedNoteTexts: [], interactionDate: "2026-09-01", interactionType: "meeting_note", opportunities: [], impliedSteps: [], cadence: null },
    ],
    sharedNotes: [],
    interactionDate: "2026-09-01",
    interactionType: "meeting_note",
    anchorIso: "2026-09-01",
    anchorBasis: "note",
    hints: {},
    sourceText: corpus,
    sourceHash: hashSourceNote(corpus),
    suggestedReminders: [],
    suggestionsSkipped: { relative: 0, unverifiable: 0, past: 0 },
    mentions: [{ text: "Charles Babbage", context: "her collaborator", nearPerson: "Ada Lovelace", contactId: null, confidence: 0, matchedBy: null }],
    mentionedOnly: [{ name: "Mary Somerville", context: "her tutor", company: null }],
  };
}

let parseCalls = 0;
const deps = {
  parse: async (_userId: string, corpus: string) => {
    parseCalls += 1;
    return fakeParse(corpus);
  },
  enrich: false,
};

async function reset() {
  const db = await getDb();
  await db.delete(captureJobs).where(eq(captureJobs.userId, USER));
  await db.delete(ignoredPeople).where(eq(ignoredPeople.userId, USER));
  await db.delete(reminders).where(eq(reminders.userId, USER));
  await db.delete(noteBatches).where(eq(noteBatches.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
  await ensureUserSettings(USER);
}

async function main() {
  await reset();
  const db = await getDb();

  console.log("Extraction…");
  const job = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: "Met Ada, Grace and Alan at demo day." });
  check("a queued job is the active one", (await findActiveCaptureJob(USER))?.id === job.id);

  const [a, b] = await Promise.all([runCaptureJobById(job.id, deps), runCaptureJobById(job.id, deps)]);
  check("two concurrent runners parse once", parseCalls === 1, `parseCalls=${parseCalls}`);
  check("the loser returns without touching the row", [a?.status, b?.status].includes("extracting") || [a?.status, b?.status].every((s) => s === "ready"), `${a?.status}/${b?.status}`);
  const ready = (await findActiveCaptureJob(USER))!;
  check("and the row ends up ready", ready.status === "ready", ready.status);
  check("the corpus and its hash are stored server-side", ready.sourceText === "Met Ada, Grace and Alan at demo day." && ready.sourceHash === hashSourceNote(ready.sourceText!));
  check("three people extracted", ready.result?.items.length === 3);
  check("a ready job is not stuck", !captureJobLooksStuck(ready));

  console.log("\nClaims…");
  check("a ready job cannot be claimed for extraction", (await claimCaptureJob(job.id, "extracting")) === null);
  await db.update(captureJobs).set({ status: "extracting", updatedAt: new Date(Date.now() - CAPTURE_CLAIM_STALE_MS - 1000) }).where(eq(captureJobs.id, job.id));
  check("a stale extracting claim looks stuck", captureJobLooksStuck((await findActiveCaptureJob(USER))!));
  const reclaimed = await claimCaptureJob(job.id, "extracting");
  check("a stale extracting claim can be taken over", reclaimed !== null);
  check("a fresh extracting claim cannot", (await claimCaptureJob(job.id, "extracting")) === null);
  await runCaptureJobById(job.id, deps).catch(() => null);
  await db.update(captureJobs).set({ status: "queued", claimToken: null }).where(eq(captureJobs.id, job.id));
  await runCaptureJobById(job.id, deps);
  check("re-running from queued lands ready again", (await findActiveCaptureJob(USER))?.status === "ready");

  console.log("\nDecisions…");
  const other = "someone-else";
  check("another user cannot decide this job", (await recordCaptureDecisionRow(other, job.id, "0-Ada Lovelace", { decision: "accept", index: 0, mergeContactId: null, relationshipScore: 4, tagNames: ["founder"], decidedAt: new Date().toISOString() })) === null);
  const d1 = await recordCaptureDecisionRow(USER, job.id, "0-Ada Lovelace", { decision: "accept", index: 0, mergeContactId: null, relationshipScore: 4, tagNames: ["founder"], edits: { company: "Analytical Engines" }, decidedAt: new Date().toISOString() });
  check("the first decision moves the job to reviewing", d1?.status === "reviewing");
  const d2 = await recordCaptureDecisionRow(USER, job.id, "1-Grace Hopper", { decision: "skip", index: 1, mergeContactId: null, relationshipScore: 5, tagNames: [], decidedAt: new Date().toISOString() });
  check("decisions merge, they do not replace", Object.keys(d2?.decisions.people ?? {}).length === 2, JSON.stringify(d2?.decisions));
  const back = await recordCaptureDecisionRow(USER, job.id, "1-Grace Hopper", null);
  check("Back removes one key and keeps the rest", Object.keys(back?.decisions.people ?? {}).join() === "0-Ada Lovelace");
  // Back as the page does it now: the card stays on the job with no verdict, edits intact.
  const adaKept = back!.decisions.people!["0-Ada Lovelace"];
  const reopened = await recordCaptureDecisionRow(USER, job.id, "0-Ada Lovelace", clearVerdict(adaKept));
  check(
    "a reopened card keeps its edits and is pending again",
    reopened?.decisions.people?.["0-Ada Lovelace"]?.edits?.company === "Analytical Engines" && firstPendingIndex(reopened!.result!.items, reopened!.decisions) === 0,
    JSON.stringify(reopened?.decisions)
  );
  await recordCaptureDecisionRow(USER, job.id, "0-Ada Lovelace", adaKept);
  await recordCaptureDecisionRow(USER, job.id, "1-Grace Hopper", { decision: "reject", index: 1, mergeContactId: null, relationshipScore: 5, tagNames: [], decidedAt: new Date().toISOString() });
  await recordCaptureDecisionRow(USER, job.id, "2-Alan Turing", { decision: "accept", index: 2, mergeContactId: null, relationshipScore: 2, tagNames: [], decidedAt: new Date().toISOString() });

  console.log("\nOpportunity ticks…");
  // One untick and one kind correction, written the way the summary writes them. Both have
  // to survive into `contact_opportunities` or the controls were decorative — and the kind
  // in particular is what a later search for "referral" matches on.
  const withChoices = await recordCaptureChoicesRow(USER, job.id, {
    opportunities: { checked: ["0-Ada Lovelace:0"], kinds: { "0-Ada Lovelace:0": "referral" } },
  });
  check("choices land in their own section", withChoices?.decisions.opportunities?.checked.join() === "0-Ada Lovelace:0", JSON.stringify(withChoices?.decisions.opportunities));
  check("  without disturbing the people section", Object.keys(withChoices?.decisions.people ?? {}).length === 3, JSON.stringify(Object.keys(withChoices?.decisions.people ?? {})));

  console.log("\nSaving…");
  // The action moves the row to `saving` before kicking; mirror that here.
  await db.update(captureJobs).set({ status: "saving", claimToken: null }).where(eq(captureJobs.id, job.id));
  const savedRow = await runCaptureJobById(job.id, deps);
  check("the save lands", savedRow?.status === "saved" && Boolean(savedRow?.noteBatchId), `${savedRow?.status} ${savedRow?.error}`);
  const people = await db.query.contacts.findMany({ where: eq(contacts.userId, USER) });
  check("only the accepted people became contacts", people.map((p) => p.fullName).sort().join() === "Ada Lovelace,Alan Turing", people.map((p) => p.fullName).join());
  const ada = people.find((p) => p.fullName === "Ada Lovelace")!;
  check("the card's edits reach the contact", ada.company === "Analytical Engines", ada.company ?? "null");
  check("closeness comes from the card, not the model", ada.statedCloseness === 4 && ada.relationshipScore === 4);
  const alan = people.find((p) => p.fullName === "Alan Turing")!;
  check("a 'met once' person with no goals gets no automatic follow-up", alan.nextFollowUpAt == null);
  check("a 'strong' person does", ada.nextFollowUpAt != null);
  // The note is from 2026-09-01, so its own 30 days are long gone: they are counted from today.
  const adaDays = Math.round((new Date(ada.nextFollowUpAt!).getTime() - new Date().setUTCHours(12, 0, 0, 0)) / 86_400_000);
  check("…on the closeness cadence (4 → 30 days), from today for an old note", adaDays === 30, `${adaDays}`);
  check("the saved summary maps cards to contacts", savedRow?.result?.saved?.contactIdByKey["0-Ada Lovelace"] === ada.id, JSON.stringify(savedRow?.result?.saved));

  const opps = await db.query.contactOpportunities.findMany({ where: eq(contactOpportunities.userId, USER) });
  check("only the ticked opportunity is written", opps.length === 1, JSON.stringify(opps.map((o) => o.label)));
  check("  with the kind the review corrected it to", opps[0]?.kind === "referral", opps[0]?.kind);
  check("  on the person whose card produced it", opps[0]?.contactId === ada.id);
  check("  keeping the note's own words", opps[0]?.label === "forward my resume to the infra team", opps[0]?.label);

  const ignored = await db.query.ignoredPeople.findMany({ where: eq(ignoredPeople.userId, USER) });
  const byName = Object.fromEntries(ignored.map((r) => [r.displayName, r.reason]));
  check("the rejected card is on the ignored list", byName["Grace Hopper"] === "rejected", JSON.stringify(byName));
  check("the mentioned-only person is too", byName["Mary Somerville"] === "mentioned");
  check("and the unresolved mention", byName["Charles Babbage"] === "mentioned");
  check("accepted people never are", !("Ada Lovelace" in byName));

  console.log("\nIdempotent save…");
  const batchesBefore = await db.query.noteBatches.findMany({ where: eq(noteBatches.userId, USER) });
  // Pretend the first attempt crashed after the batch insert but before the stamp.
  await db.update(captureJobs).set({ status: "saving", noteBatchId: null, claimToken: null, updatedAt: new Date(Date.now() - CAPTURE_CLAIM_STALE_MS - 1000) }).where(eq(captureJobs.id, job.id));
  const again = await runCaptureJobById(job.id, deps);
  const batchesAfter = await db.query.noteBatches.findMany({ where: eq(noteBatches.userId, USER) });
  check("a resumed save adopts the existing batch", again?.status === "saved" && again.noteBatchId === batchesBefore[0]!.id, `${again?.status} ${again?.noteBatchId}`);
  check("and writes no second batch", batchesAfter.length === batchesBefore.length && batchesAfter.length === 1);
  check("and no second contact", (await db.query.contacts.findMany({ where: eq(contacts.userId, USER) })).length === 2);

  console.log("\nA save that throws part-way (audit H-05)…");
  {
    // A second capture of the same people. Its save throws on the second participant (the
    // merge target vanished between parse and save); the job must say so — never "saved" with
    // one person — and the retry must finish the SAME batch without a duplicate.
    const broken = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: "Met Ada, Grace and Alan again." });
    await runCaptureJobById(broken.id, deps);
    for (const [key, index, decision] of [["0-Ada Lovelace", 0, "accept"], ["1-Grace Hopper", 1, "reject"], ["2-Alan Turing", 2, "accept"]] as const) {
      await recordCaptureDecisionRow(USER, broken.id, key, { decision, index, mergeContactId: null, relationshipScore: 3, tagNames: [], decidedAt: new Date().toISOString() });
    }
    // Her card moved to "Analytical Engines" above. This case is about the retry, so put her back
    // where the note finds her: at another company she would rightly be a new contact to review.
    await db.update(contacts).set({ company: "Acme" }).where(and(eq(contacts.userId, USER), eq(contacts.fullName, "Ada Lovelace")));
    const batchesBeforeBroken = (await db.query.noteBatches.findMany({ where: eq(noteBatches.userId, USER) })).length;
    let sabotaged = false;
    const sabotage: CaptureRunnerDeps = {
      ...deps,
      save: async (userId: string, input: SaveNoteBatchInput, opts?: SaveNoteBatchOptions) => {
        if (!sabotaged) {
          sabotaged = true;
          input.participants[1] = { ...input.participants[1]!, mergeContactId: "00000000-0000-4000-8000-000000000000" };
        }
        return saveNoteBatch(userId, input, opts);
      },
    };
    await db.update(captureJobs).set({ status: "saving", claimToken: null }).where(eq(captureJobs.id, broken.id));
    const afterThrow = await runCaptureJobById(broken.id, sabotage);
    check("the job reports the failure, not a partial success", afterThrow?.status === "failed", `${afterThrow?.status} ${afterThrow?.error}`);
    const failedBatch = (await db.query.noteBatches.findMany({ where: eq(noteBatches.userId, USER) })).find((b) => b.sourceText === "Met Ada, Grace and Alan again.");
    check("  the batch is marked failed with what landed", failedBatch?.status === "failed" && failedBatch.result.participants.length === 1, `${failedBatch?.status} ${failedBatch?.result.participants.length}`);

    await db.update(captureJobs).set({ status: "saving", claimToken: null }).where(eq(captureJobs.id, broken.id));
    const retried = await runCaptureJobById(broken.id, deps);
    check("the retry finishes the save", retried?.status === "saved" && retried.noteBatchId === failedBatch?.id, `${retried?.status} ${retried?.noteBatchId}`);
    const batchesAfterRetry = await db.query.noteBatches.findMany({ where: eq(noteBatches.userId, USER) });
    check("  on the same batch row", batchesAfterRetry.length === batchesBeforeBroken + 1);
    check("  which is now saved with both people", batchesAfterRetry.find((b) => b.id === failedBatch?.id)?.status === "saved" && retried?.result?.saved?.contactIds?.length === 2, JSON.stringify(retried?.result?.saved));
    check("  and nobody was created twice", (await db.query.contacts.findMany({ where: eq(contacts.userId, USER) })).length === 2);
  }

  console.log("\nA save whose writer died at the end…");
  {
    // Everything is written but the batch's own last word, so it is still `saving` and keeps nothing.
    const ada = (await db.query.contacts.findFirst({ where: and(eq(contacts.userId, USER), eq(contacts.fullName, "Ada Lovelace")) }))!;
    const died = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: "Met Ada about the demo." });
    await runCaptureJobById(died.id, {
      parse: async (_u, corpus) => {
        const read = fakeParse(corpus);
        return { ...read, items: [{ ...read.items[0]!, parsed: person("Ada Lovelace", { action_items: ["Send the deck", "Book the room"], follow_up_recommendation: "Check in about the demo" }) }] };
      },
      enrich: false,
    });
    await recordCaptureDecisionRow(USER, died.id, "0-Ada Lovelace", { decision: "accept", index: 0, mergeContactId: ada.id, relationshipScore: 4, tagNames: [], decidedAt: new Date().toISOString() });
    await db.update(captureJobs).set({ status: "saving", claimToken: null }).where(eq(captureJobs.id, died.id));
    const once = await runCaptureJobById(died.id, deps);
    const titles = async () => (await db.query.reminders.findMany({ where: and(eq(reminders.userId, USER), eq(reminders.noteBatchId, once!.noteBatchId!)) })).map((r) => r.title).sort().join(" | ");
    check("the note's things to do are its reminders", (await titles()) === "Book the room | Send the deck", await titles());
    await db.update(noteBatches).set({ status: "saving", result: emptyNoteBatchResult() }).where(eq(noteBatches.id, once!.noteBatchId!));
    await db.update(captureJobs).set({ status: "saving", noteBatchId: null, claimToken: null }).where(eq(captureJobs.id, died.id));
    const twice = await runCaptureJobById(died.id, deps);
    const batch = await db.query.noteBatches.findFirst({ where: eq(noteBatches.id, once!.noteBatchId!) });
    check("the next run carries on with the same batch", twice?.status === "saved" && twice.noteBatchId === once!.noteBatchId && batch?.status === "saved", `${twice?.status} ${twice?.error}`);
    check("  and sets no reminder the first didn't", (await titles()) === "Book the room | Send the deck", await titles());
    check("  which are the ones it reports", twice?.result?.saved?.remindersCreated === 2, JSON.stringify(twice?.result?.saved));
  }
  check("a saved job is no longer active", (await findActiveCaptureJob(USER)) === null);

  console.log("\nMedia jobs…");
  const media = await createCaptureJob(USER, { sourceKind: "voice", status: "ingesting" });
  await appendIngestedBlocks(media.id, [{ text: "First block.", source: "audio:a.wav" }], { sources: ["audio:a.wav"], transcriptionEngine: "whisper" });
  await appendIngestedBlocks(media.id, [{ text: "Second block.", source: "photos:1/1" }], { sources: ["photos:1/1"] });
  await markCaptureJobTranscribed(media.id);
  const transcribed = (await findActiveCaptureJob(USER))!;
  check("blocks append in order", transcribed.ingestedBlocks.map((b) => b.text).join(" ") === "First block. Second block.");
  check("a transcribed job is the active one, waiting on Extract", transcribed.status === "transcribed" && transcribed.id === media.id);
  check("the corpus is typed text then blocks", assembleCaptureCorpus({ inputText: "Typed.", ingestedBlocks: transcribed.ingestedBlocks }) === "Typed.\n\n---\n\nFirst block.\n\n---\n\nSecond block.");
  const queued = await queueCaptureJobRow(USER, media.id, { inputText: "Edited transcript." });
  check("Extract on a transcribed job queues it with the edited text", queued?.status === "queued" && queued.inputText === "Edited transcript.");
  check("a wrong user cannot queue it", (await queueCaptureJobRow("nope", media.id, {})) === null);

  console.log("\nHeartbeat…");
  {
    // Four minutes of silence pass in the middle of a long parse: back-date the claim, then
    // ask whether a stall sweep could take it over.
    const backdate = (id: string) =>
      db.update(captureJobs).set({ updatedAt: new Date(Date.now() - CAPTURE_CLAIM_STALE_MS - 1000) }).where(eq(captureJobs.id, id));

    const silent = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: "A long note, no heartbeat." });
    let stolenWithout: unknown = null;
    await runCaptureJobById(silent.id, {
      parse: async (_u, corpus) => {
        await backdate(silent.id);
        stolenWithout = await claimCaptureJob(silent.id, "extracting");
        return fakeParse(corpus);
      },
      enrich: false,
    });
    check("control: a silent long parse CAN be re-claimed mid-flight", stolenWithout !== null);

    const beating = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: "A long note that reports progress." });
    let stolenWith: unknown = "not tried";
    await runCaptureJobById(beating.id, {
      parse: async (_u, corpus, _h, opts) => {
        await backdate(beating.id);
        await opts?.onProgress?.(); // one of the parse's model calls just finished
        stolenWith = await claimCaptureJob(beating.id, "extracting");
        return fakeParse(corpus);
      },
      enrich: false,
    });
    check("a heartbeat between model calls keeps the claim, so the parse is never paid for twice", stolenWith === null);
    check("and the parse still lands", (await db.query.captureJobs.findFirst({ where: eq(captureJobs.id, beating.id) }))?.status === "ready");
    await db.delete(captureJobs).where(inArray(captureJobs.id, [silent.id, beating.id]));
  }

  console.log("\nFailure and discard…");
  const broken = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: "x" });
  const failed = await runCaptureJobById(broken.id, { parse: async () => { throw new Error("model exploded"); }, enrich: false });
  check("a parse failure is recorded as failed with a message", failed?.status === "failed" && Boolean(failed.error), failed?.error ?? "");
  check("a recently failed job is still surfaced to the page", (await findActiveCaptureJob(USER))?.id === broken.id);
  check("an extraction failure keeps the notes on the row and has no result", failed?.inputText === "x" && failed?.result === null);
  const retried = await queueCaptureJobRow(USER, broken.id, { inputText: "x" });
  check("Try again re-queues the same failed row, error cleared", retried?.id === broken.id && retried.status === "queued" && retried.error === null && retried.inputText === "x");
  check("discarding it works", await discardCaptureJobRow(USER, broken.id));
  check("a discarded job cannot be discarded twice", !(await discardCaptureJobRow(USER, broken.id)));
  await discardCaptureJobRow(USER, media.id);
  check("nothing active remains", (await findActiveCaptureJob(USER)) === null);

  console.log("\nUndo on Start over…");
  {
    check("a discarded job that was never read stays discarded", (await restoreCaptureJobRow(USER, broken.id)) === null);
    const read = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: "Met Ada, Grace and Alan at the fair." });
    await runCaptureJobById(read.id, deps);
    await recordCaptureDecisionRow(USER, read.id, "0-Ada Lovelace", { decision: "accept", index: 0, mergeContactId: null, relationshipScore: 4, tagNames: [], edits: { role: "Senior engineer" }, decidedAt: new Date().toISOString() });
    await discardCaptureJobRow(USER, read.id);
    check("another user cannot restore it", (await restoreCaptureJobRow("someone-else", read.id)) === null);
    const restored = await restoreCaptureJobRow(USER, read.id);
    check(
      "Undo brings a read capture back for review, decisions and edits as they were",
      restored?.status === "reviewing" && restored.decisions.people?.["0-Ada Lovelace"]?.edits?.role === "Senior engineer",
      `${restored?.status} ${JSON.stringify(restored?.decisions)}`
    );
    check("and it is the page's job again", (await findActiveCaptureJob(USER))?.id === read.id);
    check("a job that is not discarded is left alone", (await restoreCaptureJobRow(USER, read.id)) === null);
    await discardCaptureJobRow(USER, read.id);
  }

  console.log("\nStop: a discarded job stays discarded…");
  {
    // Stop mid-parse. The runner's next heartbeat finds the claim gone and it stops there:
    // no second model pass, no outcome written.
    const stopped = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: "A note stopped mid-read." });
    let passes = 0;
    const settledRow = await runCaptureJobById(stopped.id, {
      parse: async (_u, corpus, _h, opts) => {
        passes += 1; // pass one
        await discardCaptureJobRow(USER, stopped.id); // the person presses Stop
        await opts?.onProgress?.(); // the heartbeat after pass one — parks from here
        passes += 1; // pass two: must never run
        return fakeParse(corpus);
      },
      enrich: false,
    });
    check("the runner returns as soon as the claim is gone", settledRow?.status === "discarded", settledRow?.status);
    check("  without starting the next model pass", passes === 1, `passes=${passes}`);
    const after = (await db.query.captureJobs.findFirst({ where: eq(captureJobs.id, stopped.id) }))!;
    check("  and without writing a result", after.result === null && after.sourceHash === null);
    check("discarding clears the claim token", after.claimToken === null);

    // The writes a late runner or a late upload would make, each refused on a discarded row.
    const claimed = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: "Claimed, then stopped." });
    const claim = (await claimCaptureJob(claimed.id, "extracting"))!;
    check("a live claim heartbeats", await heartbeatCaptureJob(claimed.id, claim.token));
    await discardCaptureJobRow(USER, claimed.id);
    check("a heartbeat after discard reports the claim lost", !(await heartbeatCaptureJob(claimed.id, claim.token)));
    // Put the token back by hand: the status check alone must still refuse the outcome.
    await db.update(captureJobs).set({ claimToken: claim.token }).where(eq(captureJobs.id, claimed.id));
    check("an outcome never lands on a discarded row", !(await settleCaptureJob(claimed.id, claim.token, { status: "ready" })));
    check("  nor does a heartbeat keep it alive", !(await heartbeatCaptureJob(claimed.id, claim.token)));

    const ingesting = await createCaptureJob(USER, { sourceKind: "messy", status: "ingesting" });
    await discardCaptureJobRow(USER, ingesting.id);
    await appendIngestedBlocks(ingesting.id, [{ text: "Late transcription.", source: "photos:1/1" }]);
    await markCaptureJobTranscribed(ingesting.id);
    const late = (await db.query.captureJobs.findFirst({ where: eq(captureJobs.id, ingesting.id) }))!;
    check("a transcription landing after Stop adds nothing", late.ingestedBlocks.length === 0);
    check("  and cannot mark it transcribed", late.status === "discarded", late.status);
    check("  and autoQueue cannot queue it", (await queueCaptureJobRow(USER, ingesting.id, {})) === null);

    // Stop before the upload's INSERT: the browser minted the id; Stop leaves a tombstone.
    const early = randomUUID();
    check("a Stop that beats the insert finds nothing to discard", !(await discardCaptureJobRow(USER, early, { tombstone: true })));
    check("  so the late insert under that id gives up", (await createCaptureJobWithId(USER, early, { sourceKind: "messy", status: "ingesting" })) === null);
    check("  and the tombstone is not an active job", (await findActiveCaptureJob(USER)) === null);
    const fresh = randomUUID();
    check("an unused client id creates the job", (await createCaptureJobWithId(USER, fresh, { sourceKind: "messy", status: "ingesting" }))?.id === fresh);
    check("  and another user cannot claim that id", (await createCaptureJobWithId("someone-else", fresh, { sourceKind: "messy", status: "ingesting" })) === null);
    await discardCaptureJobRow(USER, fresh);
  }

  console.log("\nAlready captured…");
  {
    const h = (c: string) => c.repeat(64);
    const first = await createCaptureJob(USER, {
      sourceKind: "messy",
      status: "ingesting",
      sourceLabel: "whiteboard",
      sourceFileHashes: [h("a"), h("b"), "not-a-hash", h("a")],
    });
    check("only well-formed hashes are stored, once each", JSON.stringify(first.sourceFileHashes) === JSON.stringify([h("a"), h("b")]), JSON.stringify(first.sourceFileHashes));
    await appendSourceFileHashes(first.id, [h("c")]);
    const found = await findCapturedFileRows(USER, [h("a"), h("c"), h("d")]);
    const byHash = Object.fromEntries(found.map((m) => [m.hash, m]));
    check("a hash stored at create is found", byHash[h("a")]?.jobId === first.id && byHash[h("a")]?.label === "whiteboard");
    check("a hash appended by a later part is found", byHash[h("c")]?.jobId === first.id);
    check("an unseen hash is simply absent", !byHash[h("d")] && found.length === 2, String(found.length));
    check("another user's files are never reported", (await findCapturedFileRows("someone-else", [h("a")])).length === 0);
    check("garbage in asks nothing", (await findCapturedFileRows(USER, ["nope", 42])).length === 0);
    await discardCaptureJobRow(USER, first.id);
    check("a discarded capture no longer counts", (await findCapturedFileRows(USER, [h("a")])).length === 0);

    // Pasted text: the runner stamps `hashSourceNote(corpus)` on every job it reads.
    const text = "Met Ada at the demo day.";
    const read = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: text });
    await runCaptureJobById(read.id, deps);
    const dup = await findJobBySourceHash(USER, hashSourceNote("  met ada at the DEMO day. "));
    check("the same notes, differently spaced and cased, are the same notes", dup?.id === read.id);
    check("a job is never its own duplicate", (await findJobBySourceHash(USER, hashSourceNote(text), read.id)) === null);
    await discardCaptureJobRow(USER, read.id);
    check("a discarded extraction no longer counts", (await findJobBySourceHash(USER, hashSourceNote(text))) === null);
  }

  console.log("\nHas this user already captured these notes? (a duplicate upload is not read again)");
  {
    await reset();
    const db = await getDb();
    const text = "Coffee with Priya about the pilot pricing.";
    const hash = hashSourceNote(text);
    check("nothing yet", (await findPriorCapture(USER, hash)) === null);

    const job = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: text });
    check("a job still being read has no hash, so it is not a prior capture", (await findPriorCapture(USER, hash)) === null);
    await runCaptureJobById(job.id, deps);
    const viaJob = await findPriorCapture(USER, hashSourceNote("  coffee WITH priya about the pilot pricing.  "));
    check("an extracted job is a prior capture, however the text is spaced or cased", viaJob?.jobId === job.id);
    check("a job is never its own prior capture", (await findPriorCapture(USER, hash, job.id)) === null);
    check("another user never sees it", (await findPriorCapture("someone-else", hash)) === null);

    await discardCaptureJobRow(USER, job.id);
    check("a discarded job is not a prior capture", (await findPriorCapture(USER, hash)) === null);

    // Saved from somewhere with no job behind it (the chat sheet, the API): the batch knows.
    const [batch] = await db
      .insert(noteBatches)
      .values({
        userId: USER,
        sourceHash: hash,
        sourceText: text,
        anchorDate: new Date(),
        result: emptyNoteBatchResult(),
      })
      .returning();
    const viaBatch = await findPriorCapture(USER, hash);
    check("a saved batch is a prior capture even with no job", viaBatch !== null && viaBatch.jobId === null);
    check("and says when", viaBatch?.capturedAt.getTime() === batch!.createdAt.getTime());
    await db.update(noteBatches).set({ status: "undone" }).where(eq(noteBatches.id, batch!.id));
    check("an undone batch is not: the person took that capture back", (await findPriorCapture(USER, hash)) === null);
  }

  console.log("\nAn upload is reviewed together…");
  {
    await reset();
    // Two notes both about Maya, one also about Leo — each read as its own job.
    const byNote = (corpus: string): CaptureParseResult => {
      const base = fakeParse(corpus);
      const card = (key: string, name: string) => ({ ...base.items[1]!, key, notes: `${name}: ${corpus}`, parsed: person(name) });
      return {
        ...base,
        items: corpus.includes("Leo") ? [card("0-Maya Chen", "Maya Chen"), card("1-Leo Park", "Leo Park")] : [card("0-Maya Chen", "Maya Chen")],
        suggestedReminders: [],
        mentions: [],
        mentionedOnly: [],
      };
    };
    const batchDeps = { parse: async (_u: string, corpus: string) => byNote(corpus), enrich: false };
    const batch = randomUUID();
    const one = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: "Met Maya at the summit.", batchGroupId: batch, sourceLabel: "summit.txt" });
    const two = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: "Coffee with Maya and Leo.", batchGroupId: batch, sourceLabel: "coffee.txt" });
    // PGlite's clock stops at the millisecond, so two rows made back to back can tie exactly.
    await db.update(captureJobs).set({ createdAt: new Date(two.createdAt.getTime() - 1000) }).where(eq(captureJobs.id, one.id));
    const summitHash = "a".repeat(64);
    await appendSourceFileHashes(one.id, [summitHash]);
    await runCaptureJobById(one.id, batchDeps);

    check("a file of an upload is never resumed on its own", (await findActiveCaptureJob(USER)) === null);
    check("nothing folds while a file is still being read", (await mergeCaptureBatchRows(USER, batch)) === null);
    await runCaptureJobById(two.id, batchDeps);

    const combined = await mergeCaptureBatchRows(USER, batch);
    check("once every file is read, the upload folds into one job", combined?.status === "ready" && combined.batchGroupId === null, `${combined?.status}`);
    check("  a card per person per note, the same person twice", combined?.result?.items.map((i) => i.parsed.name).join() === "Maya Chen,Maya Chen,Leo Park", combined?.result?.items.map((i) => i.parsed.name).join());
    check("  with keys unique across notes", new Set(combined?.result?.items.map((i) => i.key)).size === 3);
    check("  each card naming its note", combined?.result?.items.map((i) => i.noteLabel).join() === "summit.txt,coffee.txt,coffee.txt");
    check("  and carrying its note's hash", combined?.result?.items[0]?.noteHash === hashSourceNote("Met Maya at the summit."));
    check("  the files' hashes move with it", combined?.sourceFileHashes.includes(summitHash) ?? false);
    const sources = await db.query.captureJobs.findMany({ where: inArray(captureJobs.id, [one.id, two.id]) });
    check("the files are kept as merged, not discarded", sources.every((r) => r.status === "merged"));
    check("a second fold finds nothing left to claim", (await mergeCaptureBatchRows(USER, batch)) === null);
    check("the combined job is the one the page resumes", (await findActiveCaptureJob(USER))?.id === combined!.id);
    await discardCaptureJobRow(USER, combined!.id);
    check("Start over frees every file of the upload", (await findCapturedFileRows(USER, [summitHash])).length === 0, JSON.stringify(await findCapturedFileRows(USER, [summitHash])));
    check("  and its text can be pasted again", !(await findJobBySourceHash(USER, hashSourceNote("Met Maya at the summit."))));
    check("Undo brings the upload back", (await restoreCaptureJobRow(USER, combined!.id))?.status === "reviewing");
    check(
      "  with its files, ready to save",
      (await findCapturedFileRows(USER, [summitHash])).length === 1 &&
        (await db.query.captureJobs.findMany({ where: inArray(captureJobs.id, [one.id, two.id]) })).every((r) => r.status === "merged")
    );

    for (const [index, item] of combined!.result!.items.entries()) {
      await recordCaptureDecisionRow(USER, combined!.id, item.key, {
        decision: "accept", index, mergeContactId: null, relationshipScore: 3, tagNames: [], decidedAt: new Date().toISOString(),
      });
    }
    await db.update(captureJobs).set({ status: "saving", claimToken: null }).where(eq(captureJobs.id, combined!.id));
    const saved = await runCaptureJobById(combined!.id, batchDeps);
    check("the combined review saves", saved?.status === "saved", `${saved?.status} ${saved?.error}`);
    const people = await db.query.contacts.findMany({ where: eq(contacts.userId, USER) });
    check("the same new person from two notes is one contact", people.map((p) => p.fullName).sort().join() === "Leo Park,Maya Chen", people.map((p) => p.fullName).join());
    const maya = people.find((p) => p.fullName === "Maya Chen")!;
    const mayaNotes = await db.query.interactions.findMany({ where: eq(interactions.contactId, maya.id) });
    check("  with both conversations on their timeline", mayaNotes.length === 2, String(mayaNotes.length));

    // Reviewed together, saved apart: each file is its own capture with its own notes.
    const batches = await db.query.noteBatches.findMany({ where: eq(noteBatches.userId, USER) });
    check("each file is saved as its own capture", batches.length === 2, String(batches.length));
    check(
      "  each holding only its own file's text",
      batches.map((b) => b.sourceText).sort().join("|") === "Coffee with Maya and Leo.|Met Maya at the summit.",
      batches.map((b) => b.sourceText).join("|")
    );
    const coffeeBatch = batches.find((b) => b.sourceText.includes("Leo"))!;
    check("  and only its own people", coffeeBatch.result.participants.map((p) => p.name).sort().join() === "Leo Park,Maya Chen");
    const partsAfter = await db.query.captureJobs.findMany({ where: inArray(captureJobs.id, [one.id, two.id]) });
    check(
      "  each file's job is saved and points at its capture",
      partsAfter.every((r) => r.status === "saved" && batches.some((b) => b.id === r.noteBatchId)),
      partsAfter.map((r) => `${r.status}:${r.noteBatchId}`).join()
    );
    check("  its source label stays its own", partsAfter.find((r) => r.id === one.id)?.sourceLabel === "summit.txt");
    check(
      "the combined job is saved with the totals and no capture of its own",
      saved?.noteBatchId === null && saved.result?.saved?.created === 2 && saved.result.saved.contactIdByKey[combined!.result!.items[2]!.key] !== undefined,
      JSON.stringify(saved?.result?.saved)
    );
    await db.update(captureJobs).set({ status: "saving", claimToken: null }).where(eq(captureJobs.id, combined!.id));
    await runCaptureJobById(combined!.id, batchDeps);
    check("saving it again writes nothing new", (await db.query.noteBatches.findMany({ where: eq(noteBatches.userId, USER) })).length === 2);

    // A file whose every card was set aside writes no capture at all.
    const drop2 = randomUUID();
    const keep = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: "Lunch with Maya.", batchGroupId: drop2, sourceLabel: "lunch.txt" });
    const toss = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: "Drinks with Leo.", batchGroupId: drop2, sourceLabel: "drinks.txt" });
    await runCaptureJobById(keep.id, batchDeps);
    await runCaptureJobById(toss.id, batchDeps);
    const folded = await mergeCaptureBatchRows(USER, drop2);
    for (const [index, item] of folded!.result!.items.entries()) {
      await recordCaptureDecisionRow(USER, folded!.id, item.key, {
        decision: item.noteLabel === "lunch.txt" ? "accept" : "reject", index, mergeContactId: null, relationshipScore: 3, tagNames: [], decidedAt: new Date().toISOString(),
      });
    }
    await db.update(captureJobs).set({ status: "saving", claimToken: null }).where(eq(captureJobs.id, folded!.id));
    const foldedSaved = await runCaptureJobById(folded!.id, batchDeps);
    const tossRow = await db.query.captureJobs.findFirst({ where: eq(captureJobs.id, toss.id) });
    const after2 = await db.query.noteBatches.findMany({ where: eq(noteBatches.userId, USER) });
    check(
      "a file with every card set aside writes no capture",
      foldedSaved?.status === "saved" && after2.length === 3 && tossRow?.status === "merged" && !tossRow.noteBatchId,
      `${foldedSaved?.status} ${after2.length} ${tossRow?.status}`
    );

    const split = splitDecisions(
      {
        people: {
          "n0:0-A": { decision: "accept", index: 0, mergeContactId: null, relationshipScore: 3, tagNames: [], decidedAt: "x" },
          "n1:0-B": { decision: "reject", index: 1, mergeContactId: null, relationshipScore: 3, tagNames: [], decidedAt: "x" },
          "n1:1-C": { decision: "accept", index: 2, mergeContactId: null, relationshipScore: 3, tagNames: [], decidedAt: "x" },
        },
        reminders: { checked: ["n0:r0", "n1:r0"], overrides: { "n1:r0": { title: "Call C" } } },
        opportunities: { checked: ["n1:1-C:0"], kinds: { "n1:1-C:0": "referral" } },
      },
      1,
      [{ key: "0-B" }, { key: "1-C" }]
    );
    check(
      "splitDecisions hands a part back its own keys and positions",
      JSON.stringify(Object.keys(split.people!)) === '["0-B","1-C"]' &&
        split.people!["1-C"]!.index === 1 &&
        split.reminders?.checked.join() === "r0" &&
        split.reminders.overrides.r0?.title === "Call C" &&
        split.opportunities?.checked.join() === "1-C:0" &&
        split.opportunities.kinds?.["1-C:0"] === "referral",
      JSON.stringify(split)
    );

    const lone = randomUUID();
    const solo = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: "Met Maya at the summit again.", batchGroupId: lone });
    await runCaptureJobById(solo.id, batchDeps);
    const unbatched = await mergeCaptureBatchRows(USER, lone);
    check("one ready file just leaves the batch", unbatched?.id === solo.id && unbatched.batchGroupId === null && unbatched.status === "ready");

    // Microseconds apart, which a Date cannot tell. Both ways round, so the order the rows
    // happen to come back in can only be right once.
    const orders: string[] = [];
    for (const first of ["a.txt", "b.txt"]) {
      const tied = randomUUID();
      for (const name of ["a.txt", "b.txt"]) {
        const job = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: `Met Maya: ${name}, ${first} first.`, batchGroupId: tied, sourceLabel: name });
        await runCaptureJobById(job.id, batchDeps);
        const at = `2026-01-01T00:00:00.000${name === first ? 1 : 9}00Z`;
        await db.update(captureJobs).set({ createdAt: sql`${at}::timestamptz` }).where(eq(captureJobs.id, job.id));
      }
      orders.push((await mergeCaptureBatchRows(USER, tied))?.result?.items.map((i) => i.noteLabel).join() ?? "none");
    }
    check("files that arrived in one millisecond keep their order", orders.join("|") === "a.txt,b.txt|b.txt,a.txt", orders.join("|"));
  }

  await db.delete(captureJobs).where(and(eq(captureJobs.userId, USER), eq(captureJobs.status, "discarded")));
  await reset();
  console.log("\nA row stored with a code reads clean…");
  {
    await reset();
    const words = "Couldn’t read that file";
    const stored = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: "Met Ada." });
    await db.update(captureJobs).set({ status: "failed", error: `${words} (ref a1b2c3d4)` }).where(eq(captureJobs.id, stored.id));

    const view = toCaptureJobView((await db.query.captureJobs.findFirst({ where: eq(captureJobs.id, stored.id) }))!);
    check("the job the page reads", view.error === words, String(view.error));
    check("  with the code beside the words, for Tell Jason", view.ref === "a1b2c3d4", String(view.ref));
    const [pending] = await listPendingCapturesFor(USER);
    const listed = pending?.kind === "job" ? pending.error : undefined;
    check("the pending list in the history", listed === words, JSON.stringify(pending));
    const panel = await loadNotificationPanel(USER, new Date(), { withAlerts: false });
    const bell = panel.items.find((i) => i.id === `capture:${stored.id}`);
    check("the bell", bell?.body === words, String(bell?.body));
  }

  console.log("\nA combined save keeps Orbit’s own words about the file that broke…");
  {
    await reset();
    const drop = randomUUID();
    const parse = async (_u: string, corpus: string) => fakeParse(corpus);
    const ids: string[] = [];
    for (const inputText of ["Lunch with Ada.", "Drinks with Grace."]) {
      const part = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText, batchGroupId: drop });
      await runCaptureJobById(part.id, { parse, enrich: false });
      ids.push(part.id);
    }
    const combined = (await mergeCaptureBatchRows(USER, drop))!;
    for (const [index, item] of combined.result!.items.entries()) {
      await recordCaptureDecisionRow(USER, combined.id, item.key, {
        decision: "accept", index, mergeContactId: null, relationshipScore: 3, tagNames: [], decidedAt: new Date().toISOString(),
      });
    }
    await db.update(captureJobs).set({ status: "saving", claimToken: null }).where(eq(captureJobs.id, combined.id));
    const after = await runCaptureJobById(combined.id, {
      enrich: false,
      save: async () => {
        throw new Error(AI_INCOMPLETE_MESSAGE);
      },
    });
    const view = toCaptureJobView(after!);
    check("the review says what the file said", view.status === "failed" && view.error === AI_INCOMPLETE_MESSAGE, String(view.error));
    const part = await db.query.captureJobs.findFirst({ where: eq(captureJobs.id, ids[0]!) });
    check(
      "  and each row holds one code, after the words",
      [after!.error, part!.error].every((e) => splitReference(e).message === AI_INCOMPLETE_MESSAGE && splitReference(e).ref !== null),
      `${after!.error} | ${part!.error}`
    );
  }

  console.log("\nOne paste, several meetings…");
  {
    await reset();
    const seen: Array<{ corpus: string; eventDate: string | null | undefined }> = [];
    const week = "Nov 3 — Coffee with Ada\nAda is moving to the infra team next month.\n\nNov 5 — Call with Grace\nGrace is hiring two engineers this quarter.";
    const multi = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: week });
    const done = await runCaptureJobById(multi.id, {
      enrich: false,
      now: new Date("2026-11-09T15:00:00Z"),
      parse: async (_u, corpus, hints) => {
        seen.push({ corpus, eventDate: hints?.eventDate });
        return fakeParse(corpus);
      },
    });
    check("each meeting is read on its own", seen.length === 2, String(seen.length));
    check("with its own date", seen.map((s) => s.eventDate).join() === "2026-11-03,2026-11-05", seen.map((s) => s.eventDate).join());
    check("and only its own notes", seen[0]!.corpus.includes("Ada") && !seen[0]!.corpus.includes("Grace") && seen[1]!.corpus.includes("Grace"));
    const labels = [...new Set((done?.result?.items ?? []).map((i) => i.noteLabel))];
    check("one review, cards labelled by meeting", done?.status === "ready" && labels.join("|") === "Nov 3 — Coffee with Ada|Nov 5 — Call with Grace", labels.join("|"));
    check("and keyed apart", new Set((done?.result?.items ?? []).map((i) => i.key)).size === (done?.result?.items.length ?? -1));
  }

  console.log("\nsmoke-capture-jobs: all checks passed");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
