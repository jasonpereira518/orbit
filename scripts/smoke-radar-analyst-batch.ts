/**
 * Radar v3 async Analyst & Draft batch pipeline smoke (PGlite).
 *
 * Verifies:
 *   - Third-party dossiers and goals are fenced; numeric claims absent from factual inputs are rejected.
 *   - Imminent `prep` cards (<= 48h) are protected from negative AI delta demotions.
 *   - Batch writeback enforces `inputsHash` and `dossierHash` match so stale replies drop safely.
 *   - Batch draft writeback runs output guard scrubbing and respects `inputsHash`.
 *   - A batch draft is asked for with the same prompt as a clicked one, and cleaned up the same way.
 *   - One that copies a past message never reaches its card; one that only breaks the format does,
 *     cleaned up. What is dropped is counted once per batch, without a word of it.
 *   - Once a job is over, the hashes its drafts were held against are gone.
 *
 * Run: npx tsx scripts/smoke-radar-analyst-batch.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import { inspect, isDeepStrictEqual } from "node:util";
import { eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { aiBatchJobs, appSurfaceFlags, interactions, recommendations, userSettings } from "../src/db/schema";
import { resolveAiAccess } from "../src/lib/ai-access";
import { settleBatchJob } from "../src/lib/ai-batch";
import type { VoiceUsed } from "../src/lib/compose-text";
import { encrypt } from "../src/lib/crypto";
import { EXAMPLES_RULE } from "../src/lib/draft-examples";
import {
  applyRadarAnalystBatch,
  applyRadarDraftBatch,
  buildAnalystBatchPrompt,
  parseAnalystBatchResponse,
  submitRadarDraftBatch,
  type AnalystCandidateInput,
  type RadarAnalystBatchPayload,
  type RadarDraftBatchPayload,
} from "../src/lib/radar/analyst";
import { draftTodayForRun } from "../src/lib/radar/drafts";
import { buildContactFollowUpDraftPrompt, finalizeFollowUpDraft, generateContactFollowUpDraft } from "../src/lib/follow-up-drafts";
import { JSON_SYSTEM_SUFFIX } from "../src/lib/ai-security";
import { invalidateHiddenSurfaceKeys } from "../src/lib/surface-visibility";
import { VOICE_EXAMPLES_SURFACE_KEY } from "../src/lib/surfaces";
import { ensureUserSettings } from "../src/lib/user-settings";
import { withStyleProfile } from "../src/lib/writing-instructions";
import { CASE_USER, NOW_LINE, installPromptCapture, only, seedCaseUser } from "./lib/draft-prompt-cases";
import { checker } from "./smoke/check";
import { fakeUserId, insertContact, insertInteraction, purgeUsers } from "./smoke/factories";

const t = checker();
const DAY = 86_400_000;
const NOW = new Date();
/** The operator's row that hides the feature. It is released in the code, so no row means on. */
const FLAG = VOICE_EXAMPLES_SURFACE_KEY;

/** What the provider was sent as a batch. Everything else goes on to the stub before this one. */
let batched = "";
function installBatchStub() {
  const next = globalThis.fetch;
  let seq = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!/:batchGenerateContent/.test(url)) return next(input, init);
    batched = String(init?.body);
    return Response.json({ name: `batches/radar-draft-${process.pid}-${++seq}`, metadata: { state: "BATCH_STATE_PENDING" } });
  }) as typeof fetch;
}

/** What a call reports, two minutes on: a repeated warning is held back for one. */
async function warnings(call: () => Promise<unknown>): Promise<unknown[][]> {
  const { warn } = console;
  const { now } = Date;
  const seen: unknown[][] = [];
  console.warn = (...args: unknown[]) => void seen.push(args);
  Date.now = () => now() + 120_000;
  try {
    await call();
  } finally {
    console.warn = warn;
    Date.now = now;
  }
  return seen;
}

/** Drafts written overnight for somebody whose past messages may be used. */
async function overnight(user: string) {
  const db = await getDb();
  const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
  await db.insert(userSettings).values({
    userId: user,
    createdAt: ago(357),
    ownWordsSince: ago(23),
    firstName: "Jason",
    lastName: "Pereira",
    aiProvider: "gemini",
    aiModel: "gemini-3.5-flash",
    geminiApiKeyEncrypted: encrypt("fake-gemini"),
  });
  const texts = [
    "the demo at Lark went better than I hoped. Marcus wants to run it again in Boston. Lunch soon?",
    "finally finished the shed roof, it only leaks in two places now. Come see it before it snows.",
  ];
  const sent: string[] = [];
  for (const [i, text] of texts.entries()) {
    const friend = await insertContact(db, user, i + 1, { closenessTier: "inner" });
    const row = await insertInteraction(db, user, friend.id, { interactionType: "email", source: "compose", direction: "out", ownWords: true, interactionDate: ago(i + 2), rawNotes: text });
    sent.push(row!.id);
  }
  const to = await insertContact(db, user, 5, { closenessTier: "inner", company: "Finch" });
  const [card] = await db
    .insert(recommendations)
    .values({ userId: user, contactId: to.id, kind: "reach_out", score: 40, baseScore: 40, bucket: "today", reasons: [], evidence: [], expiresAt: ago(-7), inputsHash: "hash-night" })
    .returning();
  const cardDraft = async () => (await db.select().from(recommendations).where(eq(recommendations.id, card!.id)))[0]!.draft;
  const empty = () => db.update(recommendations).set({ draft: null }).where(eq(recommendations.id, card!.id));
  /** The payload the job for this card was stored with. */
  const submit = async () => {
    await empty();
    const id = await submitRadarDraftBatch(user);
    const [job] = id ? await db.select().from(aiBatchJobs).where(eq(aiBatchJobs.id, id)) : [];
    return job!.payload as unknown as RadarDraftBatchPayload;
  };
  const apply = async (payload: RadarDraftBatchPayload, body: string, more: { subject?: string; purpose?: string } = {}) => {
    await empty();
    const text = JSON.stringify({ purpose: "Hear how Finch is doing", subject: "Finch this spring", body, ...more });
    return applyRadarDraftBatch(user, payload, [{ customId: "d_0", text, error: null, usage: { inputTokens: 1, outputTokens: 1 } }], NOW);
  };
  const CLEAN = "Hi there,\n\nHow is the spring hiring at Finch coming along?";
  const COPIED = "Hi there,\n\nThe demo at Lark went better than I hoped. How is Finch?";

  await db.insert(appSurfaceFlags).values({ surfaceKey: FLAG, hiddenBy: "smoke" }).onConflictDoNothing();
  invalidateHiddenSurfaceKeys();
  console.log("\novernight, switch off");
  const off = await submit();
  t.check("the job stores the sender's name", off.items[0]?.senderFullName === "Jason Pereira");
  t.check("no examples are asked with, and none are said to be", !batched.includes("EXAMPLE") && !off.items[0]?.voice);
  t.check("a clean draft reaches the card", (await apply(off, CLEAN)) === 1 && (await cardDraft())?.body === CLEAN && !(await cardDraft())?.voice);
  const TO_NOBODY = CLEAN.replace("there", "{name}");
  t.check("...and one with a {name}, which no example gave it", (await apply(off, TO_NOBODY)) === 1 && (await cardDraft())?.body === TO_NOBODY);
  for (const [label, body, kept] of [
    ["flattery", "Hi there,\n\nWhat an amazing year — for Finch!\n\nBest,\nJason", "Hi there,\n\nWhat an amazing year, for Finch.\n\nBest,\nJason Pereira"],
    ["a false claim that something is attached", "Hi there,\n\nI've attached my notes on Finch!", "Hi there,\n\nI've attached my notes on Finch."],
  ] as const) {
    t.check(`a click would ask again for ${label}, a batch can't: kept, cleaned up`, (await apply(off, body)) === 1 && (await cardDraft())?.body === kept, JSON.stringify((await cardDraft())?.body));
  }
  const onLinkedIn = { ...off, items: off.items.map((item) => ({ ...item, channel: "linkedin" as const, email: false })) };
  t.check("...and so is a LinkedIn message over its limit", (await apply(onLinkedIn, "How is Finch? ".repeat(60))) === 1 && Boolean((await cardDraft())?.body.startsWith("How is Finch? How is Finch?")));

  console.log("\novernight, switch on");
  await db.delete(appSurfaceFlags).where(eq(appSurfaceFlags.surfaceKey, FLAG));
  invalidateHiddenSurfaceKeys();
  const payload = await submit();
  const [item] = payload.items;
  t.check("asked with the examples and their rule", (batched.match(/<<<EXAMPLE_/g) ?? []).length === 2 && batched.includes(JSON.stringify(EXAMPLES_RULE).slice(1, -1)));
  const fromBoth = (voice: VoiceUsed | undefined) => voice?.kind === "examples" && voice.close && voice.ids.join() === sent.join();
  t.check("the job says what was used", fromBoth(item?.voice));
  t.check("...and keeps hashes, never a message", Boolean(item?.avoid?.runs.length && item.avoid.names.length) && [...item!.avoid!.runs, ...item!.avoid!.names].every((h) => /^[0-9a-f]{16}$/.test(h)) && !/demo at|Lark|Marcus|shed roof/i.test(JSON.stringify(payload)));
  t.check("a copied draft is dropped", (await apply(payload, COPIED)) === 0 && (await cardDraft()) === null);
  t.check("...for its subject alone too", (await apply(payload, CLEAN, { subject: "Marcus and Finch" })) === 0 && (await cardDraft()) === null);
  t.check("...and for the examples' {name}", (await apply(payload, TO_NOBODY)) === 0 && (await cardDraft()) === null);
  t.check("a clean one keeps its voice", (await apply(payload, CLEAN)) === 1 && fromBoth((await cardDraft())?.voice));
  t.check("one with flattery is kept with its voice", (await apply(payload, CLEAN.replace("How is", "Amazing! How is"))) === 1 && fromBoth((await cardDraft())?.voice));

  /** One batch with these replies, all for the same card. Null: none came. */
  const applyAll = async (bodies: (string | null)[]) => {
    await empty();
    const items = bodies.map((_, i) => ({ ...item!, customId: `d_${i}` }));
    let applied = 0;
    const warned = await warnings(async () => {
      applied = await applyRadarDraftBatch(user, { version: 1, items }, bodies.map((text, i) => ({ customId: `d_${i}`, text, error: null, usage: {} })), NOW);
    });
    return { applied, warned };
  };
  const reply = (body: string) => JSON.stringify({ purpose: "Hear how Finch is doing", subject: "Finch this spring", body });
  const mixed = await applyAll([reply(COPIED), "I can’t help with the shed roof", reply("  "), reply(CLEAN), null, reply(COPIED), reply("What an amazing year.")]);
  const said = inspect(mixed.warned, { depth: 9 });
  t.check("what is dropped is reported once per batch, copies and unreadable replies apart", mixed.applied === 2 && mixed.warned.length === 1 && /copied: 2, unreadable: 2\b/.test(said), said);
  t.check("...without a word of a message, a name or who it was for", !/lark|shed|help|finch|marcus/i.test(said) && !said.includes(to.id) && !said.includes(to.fullName) && !said.includes(card!.id), said);
  t.check("a batch that loses nothing reports nothing", (await applyAll([reply(CLEAN), null])).warned.length === 0);
  const old = { ...payload, items: payload.items.map(({ avoid: _avoid, voice: _voice, ...rest }) => rest) };
  const [job] = (await db.select().from(aiBatchJobs).where(eq(aiBatchJobs.userId, user))).filter((one) => isDeepStrictEqual((one.payload as unknown as RadarDraftBatchPayload).items, payload.items));
  const kept = { ...job!.payload, items: payload.items.map(({ avoid: _avoid, ...rest }) => rest) };
  for (const status of ["applied", "failed", "cancelled"] as const) {
    await db.update(aiBatchJobs).set({ payload: job!.payload }).where(eq(aiBatchJobs.id, job!.id));
    await settleBatchJob(job!, status, null);
    const [over] = await db.select().from(aiBatchJobs).where(eq(aiBatchJobs.id, job!.id));
    t.check(`${status}: the job keeps everything but the hashes`, over!.status === status && isDeepStrictEqual(over!.payload, kept), JSON.stringify(over!.payload));
  }
  t.check("a job queued before this still applies", (await apply(old, CLEAN)) === 1 && (await cardDraft())?.body === CLEAN);

  for (const [i, id] of sent.entries()) await db.update(interactions).set({ rawNotes: `${texts[i]}\n\nCheers,\nJason` }).where(eq(interactions.id, id));
  const signed = await submit();
  t.check("with a sign-off of their own, the job stores no name to put back", signed.items[0]?.senderFullName === null && (await apply(signed, `${CLEAN}\n\nCheers,\nJason`)) === 1 && Boolean((await cardDraft())?.body.endsWith("Cheers,\nJason")));

  await db.update(userSettings).set({ writingStyleProfile: 'Opens with "Hey {name},"' }).where(eq(userSettings.userId, user));
  const described = await submit();
  t.check("a description with a {name} in it excuses none", batched.includes("Hey {name},") && batched.includes("<<<EXAMPLE_") && (await apply(described, TO_NOBODY)) === 0 && (await cardDraft()) === null);

  await empty();
  const written = await draftTodayForRun(user, await resolveAiAccess(user), { deadline: Date.now() + 60_000 });
  t.check("a draft written in the run itself keeps its voice too", written === 1 && fromBoth((await cardDraft())?.voice));
}

run(async () => {
  const db = await getDb();
  const USER = fakeUserId("radar-analyst-batch");
  const NIGHT = fakeUserId("radar-draft-night");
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
    const options = { channel: "email" as const, intent: "Congratulate her on the seed round", writingInstructions: withStyleProfile("No small talk", "- Short") };
    const clicked = await only(() => generateContactFollowUpDraft(CASE_USER, contactId, goals, options));
    const built = await buildContactFollowUpDraftPrompt(CASE_USER, contactId, goals, options);
    // The batch sender appends the JSON rules (`ai-batch.ts`) that the clicked call gets on its way out.
    const batchSystem = `${built.system}${JSON_SYSTEM_SUFFIX}`.replace(NOW_LINE, "");
    t.check("batch and click send the same prompt", batchSystem === clicked.system && built.user === clicked.user && built.user.includes("| No small talk"));

    installBatchStub();
    await overnight(NIGHT);
  } finally {
    await purgeUsers(db, [USER, NIGHT]);
    await db.delete(appSurfaceFlags).where(eq(appSurfaceFlags.surfaceKey, FLAG));
    invalidateHiddenSurfaceKeys();
  }

  t.done("radar analyst batch");
});
