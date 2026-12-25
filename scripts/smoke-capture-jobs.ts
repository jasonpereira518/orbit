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

import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "../src/db";
import { actionItems, captureJobs, contactIdentities, contactOpportunities, contacts, contactTags, eventAttendees, events, ignoredPeople, interactionMentions, interactions, noteBatches, reminders, tags, userSettings } from "../src/db/schema";
import {
  CAPTURE_CLAIM_STALE_MS,
  claimCaptureJob,
  createCaptureJob,
  discardCaptureJobRow,
  findActiveCaptureJob,
  recordCaptureChoicesRow,
  recordCaptureDecisionRow,
  restoreCaptureJobRow,
  resumeStalledCaptureJobs,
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
  startCaptureSaveRow,
  mergeCaptureBatchRows,
} from "../src/lib/capture-jobs";
import { randomUUID } from "node:crypto";
import { saveNoteBatch, type SaveNoteBatchInput, type SaveNoteBatchOptions } from "../src/lib/note-batch-save";
import { assembleCaptureCorpus, runCaptureJobById, saveCheckedPeople, undoSavedPerson, type CaptureRunnerDeps } from "../src/lib/capture-job-runner";
import { insertOpportunities, updateOpportunityForUser } from "../src/lib/contact-opportunities";
import { createContactForUser, logInteractionForUser, updateContactForUser } from "../src/lib/contact-writes";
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
  const adaDays = Math.round((new Date(ada.nextFollowUpAt!).getTime() - new Date("2026-09-01T12:00:00").getTime()) / 86_400_000);
  check("…on the closeness cadence (4 → 30 days)", adaDays === 30, `${adaDays}`);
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

  console.log("\nEach person is saved as they are checked…");
  {
    // Alan is already in Orbit, with things of his own a save could write over.
    const seedAlan = () =>
      createContactForUser(
        USER,
        { fullName: "Alan Turing", company: "Bletchley", title: "Codebreaker", email: "alan@old.example", keyFacts: ["Runs marathons"], tagNames: ["mathematics"], relationshipScore: 5, source: "manual" },
        { skipRevalidate: true, skipEmbedding: true, skipSummary: true }
      );
    const dated = (key: string, title: string, dueDateIso: string, personName: string | null) => ({
      key, title, description: null, rawDatePhrase: "then", dueDateIso, yearInferred: false, personName, actionKind: "follow_up" as const,
      confidenceScore: 80, sourceExcerpt: title, dateBasis: "absolute" as const, anchorIso: "2026-09-01", origin: "explicit" as const, rationale: null,
    });
    const rich = (corpus: string): CaptureParseResult => {
      const base = fakeParse(corpus);
      const [adaCard, graceCard, alanCard] = base.items;
      return {
        ...base,
        items: [
          // Her action item says what a dated reminder already says, so only the dated one is made.
          { ...adaCard!, parsed: person("Ada Lovelace", { action_items: ["Send Ada the engine notes"], tags: ["engines"] }) },
          { ...graceCard!, parsed: person("Grace Hopper", { relationship_score_suggestion: 5, action_items: ["Ask Grace about compilers"] }) },
          { ...alanCard!, parsed: person("Alan Turing", { company: "Manchester", role: "Professor", email: "alan@new.example", key_facts: ["Building a chess program"], tags: ["computing"] }) },
        ],
        suggestedReminders: [
          dated("r-ada", "Send Ada the engine notes", "2026-09-10", "Ada Lovelace"),
          dated("r-alan", "Lunch with Alan", "2026-09-12", "Alan Turing"),
          dated("r-none", "Demo day applications close", "2026-09-20", null),
        ],
        mentions: [{ text: "Charles Babbage", context: "her collaborator", nearPerson: "Ada Lovelace", contactId: null, confidence: 0, matchedBy: null }],
      };
    };
    const richDeps: CaptureRunnerDeps = { parse: async (_u, corpus) => rich(corpus), enrich: false };
    const KEYS = { ada: "0-Ada Lovelace", grace: "1-Grace Hopper", alan: "2-Alan Turing" };
    let tick = 0;
    /** One card, decided the way the page does it. A later decision always carries a later stamp. */
    const verdict = (decision: "accept" | "skip", over: Record<string, unknown> = {}) => ({
      decision, index: 0, mergeContactId: null as string | null, relationshipScore: 3, tagNames: [] as string[], decidedAt: new Date(Date.UTC(2026, 8, 1) + 1000 * ++tick).toISOString(), ...over,
    });
    const jobRow = async (id: string) => (await db.query.captureJobs.findFirst({ where: eq(captureJobs.id, id) }))!;
    const batchesNow = () => db.query.noteBatches.findMany({ where: eq(noteBatches.userId, USER) });
    const peopleNow = async () => (await db.query.contacts.findMany({ where: eq(contacts.userId, USER) })).sort((x, y) => x.fullName.localeCompare(y.fullName));
    const namesNow = async () => (await peopleNow()).map((p) => p.fullName).join();
    const begin = async () => {
      await reset();
      const alan = await seedAlan();
      const job = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: "Demo day with Ada, Grace and Alan." });
      await runCaptureJobById(job.id, richDeps);
      return { id: job.id, alan };
    };
    const check1 = async (id: string, key: string, decision: "accept" | "skip" | "back", over: Record<string, unknown> = {}, deps1 = richDeps) => {
      const card = (await jobRow(id)).decisions.people?.[key];
      await recordCaptureDecisionRow(USER, id, key, decision === "back" ? clearVerdict(card!) : verdict(decision, over));
      await saveCheckedPeople(id, deps1);
    };
    const finish = async (id: string, deps1 = richDeps) => {
      await startCaptureSaveRow(USER, id);
      await runCaptureJobById(id, deps1);
      return jobRow(id);
    };
    /** Everything the save wrote, by name instead of by id, so two runs can be compared. */
    const written = async (job: Awaited<ReturnType<typeof jobRow>>) => {
      const people = await peopleNow();
      const nameOf = (id: string | null) => people.find((p) => p.id === id)?.fullName ?? null;
      const batch = (await batchesNow())[0]!;
      const sorted = <T,>(rows: T[]) => rows.map((r) => JSON.stringify(r)).sort();
      return {
        people: people.map((p) => [p.fullName, p.company, p.title, p.email, p.keyFacts, p.sharedInterests, p.relationshipScore, p.statedCloseness, p.opportunities, p.nextFollowUpAt?.toISOString().slice(0, 10), p.lastInteractionAt?.toISOString().slice(0, 10)]),
        tags: sorted((await db.select({ c: contactTags.contactId, t: tags.name }).from(contactTags).innerJoin(tags, eq(tags.id, contactTags.tagId)).where(eq(tags.userId, USER))).map((r) => [nameOf(r.c), r.t])),
        identities: sorted((await db.select().from(contactIdentities).where(eq(contactIdentities.userId, USER))).map((r) => [nameOf(r.contactId), r.kind, r.value])),
        conversations: sorted((await db.query.interactions.findMany({ where: eq(interactions.userId, USER) })).map((r) => [nameOf(r.contactId), r.rawNotes, r.noteBatchId === batch.id])),
        reminders: sorted((await db.query.reminders.findMany({ where: eq(reminders.userId, USER) })).map((r) => [nameOf(r.contactId), r.title, r.dueDate?.toISOString().slice(0, 10), r.status])),
        opportunities: sorted((await db.query.contactOpportunities.findMany({ where: eq(contactOpportunities.userId, USER) })).map((r) => [nameOf(r.contactId), r.label, r.kind, r.status])),
        mentions: (await db.select().from(interactionMentions).where(eq(interactionMentions.userId, USER))).length,
        ignored: sorted((await db.query.ignoredPeople.findMany({ where: eq(ignoredPeople.userId, USER) })).map((r) => [r.displayName, r.reason])),
        batch: [batch.status, sorted(batch.result.participants.map((p) => [p.name, p.created])), sorted(batch.result.reminders.map((r) => r.title)), sorted(batch.result.actionItems.map((a) => [a.text, Boolean(a.reminderId)])), batch.result.unresolvedMentions],
        saved: [job.status, job.noteBatchId === batch.id, job.result?.saved?.created, job.result?.saved?.updated, job.result?.saved?.remindersCreated, sorted((job.result?.saved?.reminders ?? []).map((r) => r.title)), sorted(Object.entries(job.result?.saved?.contactIdByKey ?? {}).map(([k, id]) => [k, nameOf(id)]))],
      };
    };

    // All at once, the way it was: the answer the new way has to match.
    const whole = await begin();
    const toAlan = { mergeContactId: whole.alan.id, relationshipScore: 4, closenessChosen: true };
    await recordCaptureDecisionRow(USER, whole.id, KEYS.ada, verdict("accept"));
    await recordCaptureDecisionRow(USER, whole.id, KEYS.grace, verdict("skip"));
    await recordCaptureDecisionRow(USER, whole.id, KEYS.alan, verdict("accept", toAlan));
    const atOnce = await written(await finish(whole.id));
    check("control: the fixture saves two people and leaves one", atOnce.people.length === 2 && atOnce.reminders.length === 3, JSON.stringify(atOnce.reminders));

    const one = await begin();
    const alanBefore = (await peopleNow())[0]!;
    await check1(one.id, KEYS.ada, "accept");
    check("checking a person puts them in contacts at once", (await namesNow()) === "Ada Lovelace,Alan Turing", await namesNow());
    const midway = await jobRow(one.id);
    check("  while the capture is still being checked", midway.status === "reviewing" && midway.claimToken === null && Boolean(midway.noteBatchId), `${midway.status} ${midway.claimToken}`);
    check("  with only their own reminder", (await db.query.reminders.findMany({ where: eq(reminders.userId, USER) })).map((r) => r.title).join() === "Send Ada the engine notes");
    check("  and the capture not yet in the history", (await batchesNow()).map((b) => b.status).join() === "saving");
    check("  nor closed for the people left", firstPendingIndex(midway.result!.items, midway.decisions) === 1);
    await saveCheckedPeople(one.id, richDeps);
    check("running it again writes nobody twice", (await namesNow()) === "Ada Lovelace,Alan Turing" && (await batchesNow()).length === 1);
    await check1(one.id, KEYS.grace, "skip");
    await check1(one.id, KEYS.alan, "accept", { ...toAlan, mergeContactId: one.alan.id });
    const oneByOne = await written(await finish(one.id));
    for (const part of Object.keys(atOnce) as (keyof typeof atOnce)[]) {
      check(`one by one ends the same as all at once: ${part}`, JSON.stringify(oneByOne[part]) === JSON.stringify(atOnce[part]), `\n${JSON.stringify(oneByOne[part])}\n${JSON.stringify(atOnce[part])}`);
    }

    console.log("\nTaking one person back…");
    const doneJob = await jobRow(one.id);
    const adaId = doneJob.result!.saved!.contactIdByKey[KEYS.ada]!;
    check("another account cannot take them back", (await undoSavedPerson("someone-else", one.id, adaId)) === null);
    const undoneAlan = await undoSavedPerson(USER, one.id, one.alan.id);
    const alanAfter = (await peopleNow()).find((p) => p.id === one.alan.id)!;
    check("someone who was already here stays", undoneAlan?.kept === false && Boolean(alanAfter));
    for (const field of ["company", "title", "email", "keyFacts", "relationshipScore", "statedCloseness", "nextFollowUpAt", "lastInteractionAt", "fieldSources", "howMet", "aiSummary"] as const) {
      check(`  with their ${field} as it was`, JSON.stringify(alanAfter[field]) === JSON.stringify(alanBefore[field]), `${JSON.stringify(alanAfter[field])} / ${JSON.stringify(alanBefore[field])}`);
    }
    const afterAlan = await written(await jobRow(one.id));
    check("  their own tags and address only", afterAlan.tags.join() === '["Ada Lovelace","engines"],["Alan Turing","mathematics"]' && afterAlan.identities.join().includes("alan@old.example") && !afterAlan.identities.join().includes("alan@new.example"), `${afterAlan.tags.join()} ${afterAlan.identities.join()}`);
    check("  and none of this capture's reminders or conversation", !afterAlan.reminders.join().includes("Lunch with Alan") && afterAlan.conversations.length === 1);
    check("  the saved page and the history both say so", afterAlan.saved[2] === 1 && afterAlan.saved[3] === 0 && afterAlan.batch[1]!.length === 1, JSON.stringify([afterAlan.saved, afterAlan.batch]));
    const undoneAda = await undoSavedPerson(USER, one.id, adaId);
    check("someone this capture added is removed", undoneAda?.kept === false && (await namesNow()) === "Alan Turing", await namesNow());
    check("  the reminder about nobody stays", (await db.query.reminders.findMany({ where: eq(reminders.userId, USER) })).map((r) => r.title).join() === "Demo day applications close");
    check("taking them back twice does nothing", (await undoSavedPerson(USER, one.id, adaId)) === null);

    const touched = await begin();
    await check1(touched.id, KEYS.ada, "accept");
    await check1(touched.id, KEYS.grace, "accept");
    await check1(touched.id, KEYS.alan, "skip");
    const touchedJob = await finish(touched.id);
    const touchedAda = touchedJob.result!.saved!.contactIdByKey[KEYS.ada]!;
    await updateContactForUser(USER, touchedAda, { company: "Royal Society" }, { by: "user", skipRevalidate: true, skipEmbedding: true, skipSummary: true });
    const keptAda = await undoSavedPerson(USER, touched.id, touchedAda);
    check("someone added here but edited since is kept", keptAda?.kept === true && (await namesNow()) === "Ada Lovelace,Alan Turing,Grace Hopper", await namesNow());
    check("  without this capture's conversation or reminders", !(await db.query.interactions.findMany({ where: eq(interactions.contactId, touchedAda) })).length && !(await db.query.reminders.findMany({ where: eq(reminders.contactId, touchedAda) })).length);

    console.log("\nWhat a person did since is never taken back…");
    const QUIETLY = { skipRevalidate: true, skipEmbedding: true, skipSummary: true };
    /** A finished capture of all three, with one opportunity on Ada. */
    const saveAll = async () => {
      const b = await begin();
      await check1(b.id, KEYS.ada, "accept");
      await check1(b.id, KEYS.grace, "accept");
      await check1(b.id, KEYS.alan, "accept", { ...toAlan, mergeContactId: b.alan.id });
      const byKey = (await finish(b.id)).result!.saved!.contactIdByKey;
      return { id: b.id, ada: byKey[KEYS.ada]!, grace: byKey[KEYS.grace]!, alan: b.alan.id };
    };
    const notesOf = (contactId: string) => db.query.interactions.findMany({ where: eq(interactions.contactId, contactId) });
    const remindersOf = (contactId: string) => db.query.reminders.findMany({ where: eq(reminders.contactId, contactId) });

    const edited = await saveAll();
    await db.update(interactions).set({ rawNotes: "A page of my own about Ada." }).where(eq(interactions.contactId, edited.ada));
    const [graceReminder] = await remindersOf(edited.grace);
    await db.update(reminders).set({ dueDate: new Date("2027-03-01T12:00:00Z") }).where(eq(reminders.id, graceReminder!.id));
    await db.update(interactions).set({ aiSummary: "My own words about Alan." }).where(eq(interactions.contactId, edited.alan));
    const [adaOut, graceOut, alanOut] = [await undoSavedPerson(USER, edited.id, edited.ada), await undoSavedPerson(USER, edited.id, edited.grace), await undoSavedPerson(USER, edited.id, edited.alan)];
    check("a conversation edited since stays, and so do they", adaOut?.kept === true && (await notesOf(edited.ada))[0]?.rawNotes === "A page of my own about Ada." && (await namesNow()).includes("Ada Lovelace"), await namesNow());
    check("  the untouched reminder still goes", (await remindersOf(edited.ada)).length === 0);
    check("a reminder moved since stays, and so do they", graceOut?.kept === true && (await remindersOf(edited.grace)).map((r) => r.id).join() === graceReminder!.id && (await namesNow()).includes("Grace Hopper"), await namesNow());
    check("  the untouched conversation still goes", (await notesOf(edited.grace)).length === 0);
    check("someone already here goes back, keeping the conversation edited since", alanOut?.kept === true && (await notesOf(edited.alan)).length === 1 && (await peopleNow()).find((p) => p.id === edited.alan)!.company === "Bletchley");
    check("  and none of it belongs to the capture any more", (await notesOf(edited.alan))[0]!.noteBatchId === null && (await remindersOf(edited.grace))[0]!.noteBatchId === null);

    const used = await saveAll();
    await db.update(contacts).set({ cadenceDays: 90, cadenceSource: "user", cadenceSetAt: new Date() }).where(eq(contacts.id, used.ada));
    const later = await logInteractionForUser(USER, { contactId: used.alan, rawNotes: "Alan says Grace is moving.", interactionType: "note" }, QUIETLY);
    await db.insert(interactionMentions).values({ userId: USER, interactionId: later.id, contactId: used.grace, mentionText: "Grace", confidence: 1, matchedBy: "user_pick" });
    await db.update(contacts).set({ aiSummary: "Newer than the capture." }).where(eq(contacts.id, used.alan));
    check("a rhythm chosen since keeps them", (await undoSavedPerson(USER, used.id, used.ada))?.kept === true && (await namesNow()).includes("Ada Lovelace"));
    check("a later note that names them keeps them", (await undoSavedPerson(USER, used.id, used.grace))?.kept === true && (await db.query.interactionMentions.findMany({ where: eq(interactionMentions.contactId, used.grace) })).length === 1);
    await undoSavedPerson(USER, used.id, used.alan);
    check("a summary written from a later note stays", (await peopleNow()).find((p) => p.id === used.alan)!.aiSummary === "Newer than the capture.");

    const ticked = await saveAll();
    await db.update(actionItems).set({ status: "done", completedAt: new Date() }).where(eq(actionItems.contactId, ticked.ada));
    check("an action item ticked off since keeps its conversation", (await undoSavedPerson(USER, ticked.id, ticked.ada))?.kept === true && (await notesOf(ticked.ada)).length === 1);
    const [chance] = await insertOpportunities(USER, [{ contactId: ticked.grace, kind: "referral", label: "Compiler team", direction: "they_offer", sourceInteractionId: null, noteBatchId: (await batchesNow())[0]!.id, sourceExcerpt: null, dueDate: null, rawDatePhrase: null, confidenceScore: 80, createdBy: "ai", itemHash: "smoke-chance" }]);
    await updateOpportunityForUser(USER, chance!.id, { status: "in_progress" });
    check("an opportunity being pursued stays, and so do they", (await undoSavedPerson(USER, ticked.id, ticked.grace))?.kept === true && (await db.query.contactOpportunities.findMany({ where: eq(contactOpportunities.contactId, ticked.grace) })).length === 1);

    // The next card's save rewrites the list of reminders: an edit before it is still an edit.
    const partly = await begin();
    await check1(partly.id, KEYS.ada, "accept");
    const [adaNow] = (await peopleNow()).filter((p) => p.fullName === "Ada Lovelace");
    await db.update(reminders).set({ title: "Send Ada the engine notes and the drawings" }).where(eq(reminders.contactId, adaNow!.id));
    await check1(partly.id, KEYS.grace, "accept");
    await check1(partly.id, KEYS.grace, "back");
    await check1(partly.id, KEYS.ada, "back");
    check("Back keeps a reminder reworded before the next card was saved", (await remindersOf(adaNow!.id)).map((r) => `${r.title}:${r.status}`).join() === "Send Ada the engine notes and the drawings:pending", (await remindersOf(adaNow!.id)).map((r) => `${r.title}:${r.status}`).join());
    check("  and leaves no empty capture behind", (await batchesNow()).length === 0);
    await check1(partly.id, KEYS.ada, "accept", { mergeContactId: adaNow!.id });
    await check1(partly.id, KEYS.ada, "back");
    check("  even when they are saved and taken back again", (await remindersOf(adaNow!.id)).length === 1 && (await namesNow()) === "Ada Lovelace,Alan Turing", await namesNow());

    // They were on an event's list before the capture: that row is the event's, not the capture's.
    const [event] = await db.insert(events).values({ userId: USER, title: "Demo day", startsAt: new Date("2026-09-01T09:00:00Z") }).returning();
    await db.insert(eventAttendees).values({ userId: USER, eventId: event!.id, fullName: "Ada Lovelace", identityKey: "name:ada lovelace", createdAt: new Date("2026-08-01T00:00:00Z") });
    const atEvent = await begin();
    await db.update(captureJobs).set({ eventId: event!.id }).where(eq(captureJobs.id, atEvent.id));
    await check1(atEvent.id, KEYS.ada, "accept");
    await check1(atEvent.id, KEYS.grace, "accept");
    await check1(atEvent.id, KEYS.alan, "skip");
    const metThere = (await finish(atEvent.id)).result!.saved!.contactIdByKey;
    const rosterNow = async () => (await db.query.eventAttendees.findMany({ where: eq(eventAttendees.eventId, event!.id) })).map((a) => `${a.fullName}:${a.contactId ? "met" : "listed"}`).sort().join();
    check("control: the capture marks both as met there", (await rosterNow()) === "Ada Lovelace:met,Grace Hopper:met", await rosterNow());
    await undoSavedPerson(USER, atEvent.id, metThere[KEYS.ada]!);
    await undoSavedPerson(USER, atEvent.id, metThere[KEYS.grace]!);
    check("undoing them leaves the event's own list as it was", (await rosterNow()) === "Ada Lovelace:listed" && (await namesNow()) === "Alan Turing", await rosterNow());
    await db.delete(events).where(eq(events.id, event!.id));

    // A function can be killed between two people. Whoever is in is on the record by then.
    const killed = await begin();
    await recordCaptureDecisionRow(USER, killed.id, KEYS.ada, verdict("accept"));
    await recordCaptureDecisionRow(USER, killed.id, KEYS.grace, verdict("accept"));
    const onRecord: Promise<string>[] = [];
    await saveCheckedPeople(killed.id, {
      ...richDeps,
      save: (userId, input, opts) => {
        const second = input.participants[1]!;
        const { parsed } = second;
        Object.defineProperty(second, "parsed", { get: () => { onRecord.push(batchesNow().then((b) => b.flatMap((x) => x.result.participants).map((p) => p.name).join())); return parsed; } });
        return saveNoteBatch(userId, input, opts);
      },
    });
    check("each person is on the capture's record before the next is written", (await Promise.all(onRecord)).includes("Ada Lovelace"), (await Promise.all(onRecord)).join(" | "));

    // Start over, and the runner that was still writing died before it could close the capture.
    await discardCaptureJobRow(USER, killed.id);
    await db.update(noteBatches).set({ status: "saving" }).where(eq(noteBatches.userId, USER));
    await resumeStalledCaptureJobs({ runner: async () => {} });
    check("the hourly sweep closes a discarded capture left open", (await batchesNow()).map((b) => b.status).join() === "saved");

    console.log("\nBack, after they were saved…");
    const again = await begin();
    await check1(again.id, KEYS.alan, "accept", { ...toAlan, mergeContactId: again.alan.id });
    check("control: the save changed Alan", (await peopleNow())[0]!.company === "Manchester");
    await check1(again.id, KEYS.alan, "back");
    check("Back takes that save back", (await peopleNow())[0]!.company === "Bletchley" && !(await db.query.interactions.findMany({ where: eq(interactions.userId, USER) })).length);
    check("  leaving no empty capture behind", (await batchesNow()).length === 0);
    await check1(again.id, KEYS.alan, "accept", { ...toAlan, mergeContactId: again.alan.id, edits: { company: "NPL" } });
    check("and saving again writes what is on the card now", (await peopleNow())[0]!.company === "NPL" && (await db.query.reminders.findMany({ where: eq(reminders.userId, USER) })).map((r) => r.title).join() === "Lunch with Alan");
    // Back and Save again before the first save's follow-up ran: only the stamp tells them apart.
    await recordCaptureDecisionRow(USER, again.id, KEYS.alan, verdict("accept", { ...toAlan, mergeContactId: again.alan.id, edits: { company: "King's College" } }));
    await recordCaptureDecisionRow(USER, again.id, KEYS.ada, verdict("skip"));
    await recordCaptureDecisionRow(USER, again.id, KEYS.grace, verdict("skip"));
    const changedMind = await finish(again.id);
    check("a changed card is saved as changed, once", changedMind.status === "saved" && (await peopleNow())[0]!.company === "King's College" && (await db.query.interactions.findMany({ where: eq(interactions.userId, USER) })).length === 1, `${changedMind.status} ${changedMind.error}`);

    const nobody = await begin();
    await check1(nobody.id, KEYS.ada, "accept");
    await check1(nobody.id, KEYS.ada, "back");
    await check1(nobody.id, KEYS.ada, "skip");
    await check1(nobody.id, KEYS.grace, "skip");
    await check1(nobody.id, KEYS.alan, "skip");
    const datesOnly = await finish(nobody.id);
    check("skipping someone after Back leaves nobody, and the dates still save", datesOnly.status === "saved" && (await namesNow()) === "Alan Turing" && datesOnly.result?.saved?.contactIds.length === 0 && (await batchesNow()).length === 1, `${datesOnly.status} ${datesOnly.error} ${await namesNow()}`);

    console.log("\nTwo at once, and a save that fails…");
    const race = await begin();
    await recordCaptureDecisionRow(USER, race.id, KEYS.ada, verdict("accept"));
    await recordCaptureDecisionRow(USER, race.id, KEYS.grace, verdict("accept"));
    await Promise.all([saveCheckedPeople(race.id, richDeps), saveCheckedPeople(race.id, richDeps), saveCheckedPeople(race.id, richDeps)]);
    check("three runners save each person once", (await namesNow()) === "Ada Lovelace,Alan Turing,Grace Hopper" && (await batchesNow()).length === 1, await namesNow());

    // Save is pressed while the last person is still being written.
    let entered!: () => void;
    let release!: () => void;
    const inside = new Promise<void>((r) => (entered = r));
    const gate = new Promise<void>((r) => (release = r));
    const slowDeps: CaptureRunnerDeps = {
      ...richDeps,
      save: async (userId, input, opts) => {
        entered();
        await gate;
        return saveNoteBatch(userId, input, opts);
      },
    };
    await recordCaptureDecisionRow(USER, race.id, KEYS.alan, verdict("accept", { ...toAlan, mergeContactId: race.alan.id }));
    const slow = saveCheckedPeople(race.id, slowDeps);
    await inside;
    await startCaptureSaveRow(USER, race.id);
    await runCaptureJobById(race.id, richDeps);
    check("the final save waits for a person still being written", (await jobRow(race.id)).status === "saving");
    release();
    await slow;
    const raced = await jobRow(race.id);
    check("  and then finishes by itself", raced.status === "saved" && raced.result?.saved?.contactIds.length === 3 && (await batchesNow()).length === 1, `${raced.status} ${raced.error}`);
    check("  each person once", (await namesNow()) === "Ada Lovelace,Alan Turing,Grace Hopper" && (await db.query.interactions.findMany({ where: eq(interactions.userId, USER) })).length === 3);

    const flaky = await begin();
    const brokenDeps: CaptureRunnerDeps = { ...richDeps, save: async () => { throw new Error("neon went away"); } };
    await check1(flaky.id, KEYS.ada, "accept", {}, brokenDeps);
    check("a person who could not be saved does not stop the review", (await jobRow(flaky.id)).status === "reviewing" && (await jobRow(flaky.id)).claimToken === null);
    await check1(flaky.id, KEYS.grace, "accept");
    check("  the next one brings them along", (await namesNow()) === "Ada Lovelace,Alan Turing,Grace Hopper", await namesNow());

    console.log("\nStart over, after some are saved…");
    await discardCaptureJobRow(USER, flaky.id);
    const [closed] = await batchesNow();
    check("the people already saved stay, as a finished capture", closed?.status === "saved" && closed.result.participants.length === 2 && (await namesNow()).includes("Grace Hopper"), closed?.status);
    const back = await restoreCaptureJobRow(USER, flaky.id);
    check("bringing the capture back opens it again", back?.status === "reviewing" && (await batchesNow())[0]!.status === "saving");
    await check1(flaky.id, KEYS.alan, "accept", { ...toAlan, mergeContactId: flaky.alan.id });
    const resumed = await finish(flaky.id);
    check("  and finishing it is still one capture", resumed.status === "saved" && resumed.result?.saved?.contactIds.length === 3 && (await batchesNow()).length === 1, `${resumed.status} ${resumed.error}`);

    // Start over while a person is mid-write: they land, and the capture is still closed.
    const cut = await begin();
    let inCut!: () => void;
    let letCut!: () => void;
    const insideCut = new Promise<void>((r) => (inCut = r));
    const gateCut = new Promise<void>((r) => (letCut = r));
    await recordCaptureDecisionRow(USER, cut.id, KEYS.ada, verdict("accept"));
    const cutting = saveCheckedPeople(cut.id, { ...richDeps, save: async (u, i, o) => { inCut(); await gateCut; return saveNoteBatch(u, i, o); } });
    await insideCut;
    await discardCaptureJobRow(USER, cut.id);
    letCut();
    await cutting;
    check("Start over during a save still closes the capture", (await jobRow(cut.id)).status === "discarded" && (await batchesNow()).map((b) => b.status).join() === "saved");

    console.log("\nSeveral files, checked in one go…");
    await reset();
    const drop = randomUUID();
    const fileDeps: CaptureRunnerDeps = {
      parse: async (_u, corpus) => {
        const base = fakeParse(corpus);
        const card = (key: string, name: string) => ({ ...base.items[1]!, key, notes: `${name}: ${corpus}`, parsed: person(name) });
        return { ...base, items: corpus.includes("Leo") ? [card("0-Maya Chen", "Maya Chen"), card("1-Leo Park", "Leo Park")] : [card("0-Maya Chen", "Maya Chen")], suggestedReminders: [], mentions: [], mentionedOnly: [] };
      },
      enrich: false,
    };
    for (const text of ["Met Maya at the summit.", "Coffee with Maya and Leo."]) {
      const file = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: text, batchGroupId: drop, sourceLabel: text });
      await runCaptureJobById(file.id, fileDeps);
    }
    const folder = (await mergeCaptureBatchRows(USER, drop))!;
    const [mayaOne, mayaTwo, leo] = folder.result!.items.map((i) => i.key) as [string, string, string];
    await check1(folder.id, mayaOne, "accept", {}, fileDeps);
    check("a card from one file is saved into that file's capture", (await namesNow()) === "Maya Chen" && (await batchesNow()).length === 1);
    await check1(folder.id, mayaTwo, "accept", {}, fileDeps);
    check("the same person from another file joins them", (await namesNow()) === "Maya Chen" && (await batchesNow()).length === 2, await namesNow());
    await check1(folder.id, leo, "accept", {}, fileDeps);
    await check1(folder.id, leo, "back", {}, fileDeps);
    check("Back reaches the right file", (await namesNow()) === "Maya Chen" && (await batchesNow()).map((b) => b.result.participants.length).join() === "1,1");
    await check1(folder.id, leo, "accept", {}, fileDeps);
    const folderSaved = await finish(folder.id, fileDeps);
    check("the files finish as two captures", folderSaved.status === "saved" && (await batchesNow()).map((b) => b.status).join() === "saved,saved" && folderSaved.result?.saved?.contactIds.length === 2, `${folderSaved.status} ${folderSaved.error}`);
    const mayaId = folderSaved.result!.saved!.contactIdByKey[mayaOne]!;
    const undoneMaya = await undoSavedPerson(USER, folder.id, mayaId);
    check("taking back someone two files named takes back both", undoneMaya?.kept === false && (await namesNow()) === "Leo Park" && (await jobRow(folder.id)).result?.saved?.contactIds.length === 1, await namesNow());
    check("  and the file with nobody left reads as undone", (await batchesNow()).map((b) => b.status).sort().join() === "saved,undone");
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
  }

  await db.delete(captureJobs).where(and(eq(captureJobs.userId, USER), eq(captureJobs.status, "discarded")));
  await reset();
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
