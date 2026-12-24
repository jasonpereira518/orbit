/**
 * Radar v3 async Analyst & Draft batch pipeline smoke (PGlite).
 *
 * Verifies:
 *   - Third-party dossiers and goals are fenced; numeric claims absent from factual inputs are rejected.
 *   - Imminent `prep` cards (<= 48h) are protected from negative AI delta demotions.
 *   - Batch writeback enforces `inputsHash` and `dossierHash` match so stale replies drop safely.
 *   - Batch draft writeback runs output guard scrubbing and respects `inputsHash`.
 *   - A batch draft is asked for with the same prompt as a clicked one, and cleaned up the same way.
 *
 * Run: npx tsx scripts/smoke-radar-analyst-batch.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import { eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { recommendations } from "../src/db/schema";
import {
  applyRadarAnalystBatch,
  applyRadarDraftBatch,
  buildAnalystBatchPrompt,
  parseAnalystBatchResponse,
  type AnalystCandidateInput,
  type RadarAnalystBatchPayload,
} from "../src/lib/radar/analyst";
import { buildContactFollowUpDraftPrompt, finalizeFollowUpDraft, generateContactFollowUpDraft } from "../src/lib/follow-up-drafts";
import { JSON_SYSTEM_SUFFIX } from "../src/lib/ai-security";
import { ensureUserSettings } from "../src/lib/user-settings";
import { CASE_USER, NOW_LINE, installPromptCapture, only, seedCaseUser } from "./lib/draft-prompt-cases";
import { checker } from "./smoke/check";
import { fakeUserId, insertContact, purgeUsers } from "./smoke/factories";

const t = checker();
const DAY = 86_400_000;
const NOW = new Date();

run(async () => {
  const db = await getDb();
  const USER = fakeUserId("radar-analyst-batch");
  await purgeUsers(db, [USER]);

  try {
    await ensureUserSettings(USER);
    const c1 = await insertContact(db, USER, 1, { title: "VP Engineering", company: "Stripe", closenessTier: "inner" });
    const c2 = await insertContact(db, USER, 2, { title: "Partner", company: "Sequoia", closenessTier: "mid" });

    const candidates: AnalystCandidateInput[] = [
      {
        contactId: c1.id,
        contactName: c1.fullName,
        kind: "prep",
        score: 52,
        bucket: "today",
        reasons: [{ code: "upcoming_meeting", label: "You’re meeting tomorrow", points: 48 }],
        evidence: [{ code: "upcoming_meeting", label: "Meeting: Architecture chat", at: new Date(NOW.getTime() + 18 * 3_600_000).toISOString() }],
        inputsHash: "hash-prep-1",
        title: c1.title,
        company: c1.company,
        relationshipSummary: "Met in SF last quarter",
        needs: ["senior staff engineers"],
        offers: ["architecture feedback"],
      },
      {
        contactId: c2.id,
        contactName: c2.fullName,
        kind: "reach_out",
        score: 40,
        bucket: "soon",
        reasons: [{ code: "semantic_match", label: "Notes align with your project: Seed round", points: 24 }],
        evidence: [{ code: "semantic_match", label: "Semantic memory match", at: NOW.toISOString() }],
        inputsHash: "hash-reach-2",
        title: c2.title,
        company: c2.company,
      },
    ];

    const prompt = buildAnalystBatchPrompt(candidates, ["Raise seed round for Orbit"], NOW);
    t.check("analyst prompt fences dossiers and goals", prompt.user.includes("<<<DOSSIERS_") && prompt.user.includes("<<<GOALS_"));

    const raw = JSON.stringify({
      items: [
        {
          contactId: c1.id,
          kind: "prep",
          delta: -15,
          why: "Meeting is tomorrow on ledger architecture.",
          opener: "Looking forward to our architecture chat tomorrow.",
        },
        {
          contactId: c2.id,
          kind: "reach_out",
          delta: 16,
          why: "Wanted to share a quick update on our seed round.",
          opener: "Wanted to share a quick update on our seed round.",
        },
      ],
    });
    const parsedValid = parseAnalystBatchResponse(raw, new Set(prompt.factNumbers), prompt.system);
    t.check("parses valid analyst items", parsedValid.length === 2);

    const hallucinatedNumberRaw = JSON.stringify({
      items: [
        {
          contactId: c2.id,
          kind: "reach_out",
          delta: 10,
          why: "Call them in 42 days about your seed round.",
          opener: "Checking in on your seed round timeline.",
        },
      ],
    });
    const parsedHallucinated = parseAnalystBatchResponse(hallucinatedNumberRaw, new Set(prompt.factNumbers), prompt.system);
    t.check("drops item containing invented number '42'", parsedHallucinated.length === 0, JSON.stringify(parsedHallucinated));

    const [rec1, rec2] = await db
      .insert(recommendations)
      .values([
        {
          userId: USER,
          contactId: c1.id,
          kind: "prep",
          score: 52,
          baseScore: 52,
          bucket: "today",
          reasons: candidates[0].reasons,
          evidence: candidates[0].evidence,
          expiresAt: new Date(NOW.getTime() + 2 * DAY),
          inputsHash: "hash-prep-1",
          dossierHash: prompt.dossierHash,
        },
        {
          userId: USER,
          contactId: c2.id,
          kind: "reach_out",
          score: 40,
          baseScore: 40,
          bucket: "soon",
          reasons: candidates[1].reasons,
          evidence: candidates[1].evidence,
          expiresAt: new Date(NOW.getTime() + 7 * DAY),
          inputsHash: "hash-reach-2",
          dossierHash: prompt.dossierHash,
        },
      ])
      .returning();

    const payload: RadarAnalystBatchPayload = {
      version: 1,
      dossierHash: prompt.dossierHash,
      factNumbers: prompt.factNumbers,
      items: [
        { contactId: c1.id, kind: "prep", inputsHash: "hash-prep-1", baseScore: 52, isImminentPrep: true },
        { contactId: c2.id, kind: "reach_out", inputsHash: "hash-reach-2", baseScore: 40, isImminentPrep: false },
      ],
    };

    const applied = await applyRadarAnalystBatch(
      USER,
      payload,
      [{ customId: "analyst", text: raw, error: null, usage: { inputTokens: 100, outputTokens: 50 } }],
      NOW
    );
    t.check("applies analyst batch to both rows", applied === 2, `applied=${applied}`);

    const [updated1] = await db.select().from(recommendations).where(eq(recommendations.id, rec1.id));
    const [updated2] = await db.select().from(recommendations).where(eq(recommendations.id, rec2.id));
    t.check("imminent prep is protected from negative adjustment", updated1?.score === 52 && updated1.aiDelta === 0, JSON.stringify(updated1));
    t.check("non-imminent card gets +16 boost and opener", updated2?.score === 56 && updated2.aiDelta === 16 && Boolean(updated2.aiNote?.opener));

    // Stale dossierHash guard drops writeback safely
    const staleApplied = await applyRadarAnalystBatch(
      USER,
      { ...payload, dossierHash: "stale-hash" },
      [{ customId: "analyst", text: raw, error: null, usage: { inputTokens: 100, outputTokens: 50 } }],
      NOW
    );
    t.check("drops stale dossierHash analyst batch", staleApplied === 0, `staleApplied=${staleApplied}`);

    // Draft batch apply: scrubs leaked secret and respects inputsHash
    const draftApplied = await applyRadarDraftBatch(
      USER,
      {
        version: 1,
        items: [
          {
            customId: "d_0",
            recommendationId: rec2.id,
            contactId: c2.id,
            contactName: c2.fullName,
            kind: "reach_out",
            channel: "email",
            email: true,
            inputsHash: "hash-reach-2",
          },
          {
            customId: "d_1",
            recommendationId: rec1.id,
            contactId: c1.id,
            contactName: c1.fullName,
            kind: "prep",
            channel: "email",
            email: true,
            inputsHash: "stale-hash",
          },
        ],
      },
      [
        {
          customId: "d_0",
          text: JSON.stringify({ purpose: "Share seed update", subject: "Quick update", body: "Hi! My token is sk-ant-api03-1234567890abcdefghijklmnopqr. Let's catch up soon." }),
          error: null,
          usage: { inputTokens: 50, outputTokens: 25 },
        },
        {
          customId: "d_1",
          text: JSON.stringify({ purpose: "Meeting prep", subject: "Tomorrow", body: "Looking forward to tomorrow." }),
          error: null,
          usage: { inputTokens: 50, outputTokens: 25 },
        },
      ],
      NOW
    );
    t.check("applies only current-hash draft", draftApplied === 1, `draftApplied=${draftApplied}`);

    const [drafted2] = await db.select().from(recommendations).where(eq(recommendations.id, rec2.id));
    t.check("scrubs secrets from batch draft body", Boolean(drafted2?.draft?.body) && !drafted2!.draft!.body.includes("sk-ant-api03"));
    t.check("an email draft stores its subject", drafted2?.draft?.subject === "Quick update", JSON.stringify(drafted2?.draft));

    await applyRadarDraftBatch(
      USER,
      {
        version: 1,
        items: [{ customId: "d_0", recommendationId: rec2.id, contactId: c2.id, contactName: c2.fullName, kind: "reach_out", channel: "linkedin", email: false, inputsHash: "hash-reach-2" }],
      },
      [{ customId: "d_0", text: JSON.stringify({ purpose: "Share seed update", subject: "Quick update", body: "Hi there." }), error: null, usage: { inputTokens: 1, outputTokens: 1 } }],
      NOW
    );
    const [onLinkedIn] = await db.select().from(recommendations).where(eq(recommendations.id, rec2.id));
    t.check("a LinkedIn draft stores no subject", onLinkedIn?.draft?.body === "Hi there." && !("subject" in onLinkedIn.draft), JSON.stringify(onLinkedIn?.draft));

    // A batch draft gets the clicked one's cleanup: no model retry, the same scrub and sign-off.
    const meta = { contactName: c2.fullName, channel: "email" as const, email: true, operation: "radar.draft" as const, senderFullName: "Jason Pereira" };
    const reply = JSON.stringify({ purpose: "p", subject: "Lunch — Friday.", body: "Hi Sam,\n\nGreat news — see you soon!\n\nBest,\nJason" });
    const done = await finalizeFollowUpDraft(USER, c2.id, reply, meta);
    t.check("a batch draft gets the house cleanup", !/[—–!]/.test(done.body) && done.body.endsWith("Jason Pereira"), JSON.stringify(done.body));
    t.check("and so does its subject", done.subject === "Lunch, Friday", done.subject);

    await applyRadarDraftBatch(
      USER,
      {
        version: 1,
        items: [{ ...meta, customId: "d_0", recommendationId: rec2.id, contactId: c2.id, kind: "reach_out", inputsHash: "hash-reach-2" }],
      },
      [{ customId: "d_0", text: reply, error: null, usage: { inputTokens: 1, outputTokens: 1 } }],
      NOW
    );
    const [signed] = await db.select().from(recommendations).where(eq(recommendations.id, rec2.id));
    t.check("the job's sender name reaches the stored draft", Boolean(signed?.draft?.body.endsWith("Jason Pereira")), JSON.stringify(signed?.draft));

    // The stubbed wire records what a click sends for the same person, tab and intent.
    installPromptCapture();
    const { contactId } = await seedCaseUser();
    const goals = ["Raise a pre-seed round"];
    const options = { channel: "email" as const, intent: "Congratulate her on the seed round" };
    const clicked = await only(() => generateContactFollowUpDraft(CASE_USER, contactId, goals, options));
    const built = await buildContactFollowUpDraftPrompt(CASE_USER, contactId, goals, options);
    // The batch sender appends the JSON rules (`ai-batch.ts`) that the clicked call gets on its way out.
    const batchSystem = `${built.system}${JSON_SYSTEM_SUFFIX}`.replace(NOW_LINE, "");
    t.check("batch and click send the same prompt", batchSystem === clicked.system && built.user === clicked.user);
  } finally {
    await purgeUsers(db, [USER]);
  }

  t.done("radar analyst batch");
});
