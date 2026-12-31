/**
 * The persisted half of citations: `persistAssistantTurn` stores exactly the cited evidence,
 * `getChatThread` returns it, and `getEvidenceSnippet` re-reads the LIVE source — scoped to
 * the user, and reporting "removed" for a source that no longer exists — rather than a copy
 * frozen at answer time. See `@/lib/chat-evidence`.
 *
 * Then the exact words, end to end: the notes are indexed and searched, the prompt is built, the
 * answer is saved, and a chip opens the passage that answer was shown, also after the note is
 * edited around it, and says so when the passage itself is gone. See `@/lib/chat-passages`.
 *
 * Local PGlite. Run: npx tsx scripts/smoke-chat-citations.ts
 */
import "./smoke/_env";
// These actions go through `requireUserId()`. With no Clerk keys AND NODE_ENV=development,
// that resolves to demo mode's `demo-user` — the identity seeded below.
delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
delete process.env.CLERK_SECRET_KEY;
(process.env as Record<string, string>).NODE_ENV = "development";

import { and, eq, inArray } from "drizzle-orm";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getDb } from "../src/db";
import {
  chatMessages,
  chatThreads,
  contacts,
  interactions,
  meetingSessions,
  meetingTranscriptSegments,
  memoryChunks,
} from "../src/db/schema";
import { getChatThread, getEvidenceSnippet } from "../src/actions/chat";
import { EvidenceSnippetBody } from "../src/components/chat/source-chip";
import type { ToolDriver } from "../src/lib/ai-tools";
import { answerWithLookups } from "../src/lib/chat-agent-loop";
import { prepareChatContext } from "../src/lib/chat-context";
import type { EvidenceSource } from "../src/lib/chat-evidence";
import { pinCitations } from "../src/lib/chat-evidence-snippet";
import { factLane } from "../src/lib/chat-lanes";
import { persistAssistantTurn } from "../src/lib/chat-persist";
import { sanitizeParsedQuery } from "../src/lib/chat-retrieval";
import { NULL_STEPS } from "../src/lib/chat-steps";
import { backfillMemoryChunks } from "../src/lib/memory-backfill";

/** Object-key order is not part of the contract — jsonb round-trips reorder them. */
function sameJson(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): unknown =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([x], [y]) => x.localeCompare(y)).map(([k, vv]) => [k, norm(vv)]))
      : Array.isArray(v)
        ? v.map(norm)
        : v;
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

const USER = "demo-user";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}

const weather = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => `Line ${from + i} is only about the weather that week.`).join(" ");
const OFFER = "She offered to introduce me to Priya at Stripe once the demo is ready.";
const ADVICE = "He told me to price the pilot at four thousand dollars.";

/** One whole answer over a seeded network: search, prompt, scripted reply, pin, save. */
async function answerCiting(threadId: string, question: string, pick: (s: EvidenceSource) => boolean, sentence: string) {
  const ctx = await prepareChatContext(USER, question, {});
  const { passages } = await factLane(USER, question, sanitizeParsedQuery({ shape: "fact" }, question), { embedding: null, person: null }, NULL_STEPS);
  let id = "";
  const result = await answerWithLookups(USER, ctx, {
    onDelta: () => {},
    requestStartedAt: Date.now(),
    notePassages: passages,
    onEvidence: (all) => {
      id = Object.entries(all).find(([, source]) => pick(source))?.[0] ?? "";
    },
    driver: (onText): ToolDriver => ({
      async step() {
        const text = `${sentence} [${id}]`;
        onText(text);
        return { calls: [], text };
      },
      addResults() {},
      addUserText() {},
    }),
  });
  if (!id) return { messageId: "", id, evidence: {} as Record<string, EvidenceSource> };
  const evidence = await pinCitations(USER, result.answer, { [id]: result.evidence[id] }, result.shown);
  const saved = await persistAssistantTurn(USER, threadId, "Thread", question, { answer: result.answer, recommendations: [], evidence });
  return { messageId: saved.messageId!, id, evidence, shown: result.shown[id] };
}

async function exactWords() {
  const db = await getDb();
  const [thread] = await db.insert(chatThreads).values({ userId: USER }).returning();
  const [grace] = await db
    .insert(contacts)
    .values({ userId: USER, fullName: "Grace Hopper", aiSummary: "Runs a compiler team.", notes: `${weather(0, 40)} ${ADVICE} ${weather(40, 80)}` })
    .returning();
  const original = `${weather(0, 30)}\n\n${OFFER}\n\n${weather(30, 60)}`;
  const [note] = await db
    .insert(interactions)
    .values({ userId: USER, contactId: grace!.id, interactionType: "coffee", interactionDate: new Date("2026-08-15T12:00:00Z"), rawNotes: original, aiSummary: "A long catch-up." })
    .returning();
  await backfillMemoryChunks(USER);
  const setNote = (rawNotes: string) => db.update(interactions).set({ rawNotes }).where(eq(interactions.id, note!.id));

  console.log("\nthe exact words of a long note");
  const cited = await answerCiting(thread!.id, "Who offered to introduce me to Priya at Stripe?", (s) => s.kind === "interaction" && s.sourceId === note!.id, "Grace offered to introduce you to Priya at Stripe.");
  check("the note was shown and cited", cited.id !== "");
  check("the chosen excerpt includes the actual offer before pinning",
    cited.shown?.some((cut) => cut.text.includes(OFFER)) === true);
  check("what is stored holds none of the note's words", !/Priya|Stripe|introduce|weather/.test(JSON.stringify(cited.evidence)), JSON.stringify(cited.evidence));
  const open = async () => {
    const snippet = await getEvidenceSnippet(cited.messageId, cited.id);
    return snippet.found && snippet.kind !== "email_event" ? snippet : null;
  };
  let snip = await open();
  check("the chip opens the sentence the answer used, not the start of the note", snip?.snippet.includes(OFFER) === true && !snip.snippet.includes("Line 0 "), JSON.stringify(snip));
  check("and says nothing about a change", snip?.change === null, JSON.stringify(snip?.change));

  await setNote(`UPDATE: spoke again in September.\n${original}`);
  snip = await open();
  check("edited around it, the same sentence opens", snip?.snippet.includes(OFFER) === true, JSON.stringify(snip));
  check("and the chip says the note was edited", snip?.change === "edited", JSON.stringify(snip?.change));
  const html = snip ? renderToStaticMarkup(React.createElement(EvidenceSnippetBody, { snippet: snip })) : "";
  check("in words", html.includes("This note has changed since this answer. It still says:"), html);

  await setNote(original.replace("Line 29 is only about the weather", "Line 29 is about the harbour"));
  snip = await open();
  check("with a sentence beside it rewritten, the sentence it used still opens", snip?.snippet.includes(OFFER) === true && !snip.snippet.includes("harbour"), JSON.stringify(snip));
  const partlyHtml = snip ? renderToStaticMarkup(React.createElement(EvidenceSnippetBody, { snippet: snip })) : "";
  check("and the chip says not all of it is left", partlyHtml.includes("Some of what this answer read in this note is no longer there. It still says:"), partlyHtml);

  await setNote("Grace said Priya has left Stripe.");
  snip = await open();
  check("rewritten, it shows what the note says now", snip?.snippet === "Grace said Priya has left Stripe.", JSON.stringify(snip));
  check("and says the words are gone", snip?.change === "gone", JSON.stringify(snip?.change));
  const goneHtml = snip ? renderToStaticMarkup(React.createElement(EvidenceSnippetBody, { snippet: snip })) : "";
  check("before the new words, so they are not taken for the source", goneHtml.indexOf("The words behind this answer are no longer in this note.") >= 0 && goneHtml.indexOf("no longer in this note") < goneHtml.indexOf("Priya has left"), goneHtml);

  console.log("\nthe exact words of a person's own notes");
  const profile = await answerCiting(thread!.id, "What did Grace Hopper say about how to price the pilot?", (s) => s.kind === "contact" && s.contactId === grace!.id, "Grace told you to price the pilot at four thousand dollars.");
  const profileSnip = await getEvidenceSnippet(profile.messageId, profile.id);
  check("the chip opens the part of the notes that matches, not the summary", profileSnip.found && profileSnip.snippet.includes(ADVICE) && !profileSnip.snippet.includes("Runs a compiler team"), JSON.stringify(profileSnip));
  await db.update(contacts).set({ notes: null }).where(eq(contacts.id, grace!.id));
  const cleared = await getEvidenceSnippet(profile.messageId, profile.id);
  check("notes cleared since read as gone", cleared.found && cleared.kind === "contact" && cleared.change === "gone" && cleared.snippet === "Runs a compiler team.", JSON.stringify(cleared));

  await db.update(contacts).set({ aiSummary: null, keyFacts: ["Wants to invest in climate", "Has two dogs"] }).where(eq(contacts.id, grace!.id));
  const facts = await pinCitations(USER, "Grace wants to invest in climate. [e1]", { e1: { kind: "contact", contactId: grace!.id } }, { e1: [{ text: "Wants to invest in climate; Has two dogs" }] });
  const factsRow = await persistAssistantTurn(USER, thread!.id, "Thread", "What does Grace want?", { answer: "Grace wants to invest in climate. [e1]", recommendations: [], evidence: facts });
  await db.update(contacts).set({ keyFacts: ["Wants to invest in climate", "Married"] }).where(eq(contacts.id, grace!.id));
  const factsSnip = await getEvidenceSnippet(factsRow.messageId!, "e1");
  check("a key fact still stands when the one beside it is replaced", factsSnip.found && factsSnip.kind === "contact" && factsSnip.change === "partly" && factsSnip.snippet.includes("Wants to invest in climate") && !factsSnip.snippet.includes("Married"), JSON.stringify(factsSnip));

  console.log("\nthe exact line of a meeting");
  const [meeting] = await db
    .insert(meetingSessions)
    .values({ userId: USER, title: "Pilot review", status: "saved", startedAt: new Date("2026-09-01T10:00:00Z") })
    .returning();
  await db.insert(meetingTranscriptSegments).values(
    ["The launch budget is still open for the quarter.", "We agreed the launch budget is nine thousand."].map((text, seq) => ({
      userId: USER, sessionId: meeting!.id, seq, startMs: seq * 60_000, endMs: seq * 60_000 + 5_000, text, engine: "deepgram" as const,
    }))
  );
  const said = await answerCiting(thread!.id, "What launch budget did we agree?", (s) => s.kind === "meeting", "You agreed a launch budget of nine thousand.");
  const saidSnip = await getEvidenceSnippet(said.messageId, said.id);
  check("both lines the answer was shown open, not just the first", saidSnip.found && saidSnip.snippet.includes("nine thousand") && saidSnip.snippet.includes("still open"), JSON.stringify(saidSnip));

  console.log("\nwhat pinning must not do");
  const [theirs] = await db
    .insert(interactions)
    .values({ userId: "someone-else", contactId: (await db.query.contacts.findFirst({ where: eq(contacts.userId, "someone-else") }))!.id, rawNotes: OFFER })
    .returning();
  const foreign: EvidenceSource = { kind: "interaction", sourceId: theirs!.id, contactId: null, date: null };
  const unpinned = await pinCitations(USER, "x [e1]", { e1: foreign }, { e1: [{ text: OFFER }] });
  check("another account's note is never read: the citation is saved without a passage", sameJson(unpinned, { e1: foreign }), JSON.stringify(unpinned));
  const broken: EvidenceSource = { ...foreign, sourceId: "not-a-uuid" };
  check("an id that cannot be read leaves the citation as it was", sameJson(await pinCitations(USER, "x [e1]", { e1: broken }, { e1: [{ text: OFFER }] }), { e1: broken }));
}

async function main() {
  const db = await getDb();
  await db.delete(memoryChunks).where(inArray(memoryChunks.userId, [USER, "someone-else"]));
  await db.delete(meetingSessions).where(eq(meetingSessions.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, "someone-else"));
  await db.delete(chatThreads).where(eq(chatThreads.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));

  const [contact] = await db
    .insert(contacts)
    .values({ userId: USER, fullName: "Ada Lovelace", aiSummary: "Founder, ex-NASA." })
    .returning();
  const [foreignContact] = await db
    .insert(contacts)
    .values({ userId: "someone-else", fullName: "Not Yours" })
    .returning();
  const [interaction] = await db
    .insert(interactions)
    .values({
      userId: USER,
      contactId: contact!.id,
      interactionType: "coffee",
      interactionDate: new Date("2026-08-15T12:00:00Z"),
      rawNotes: "Talked about the Series A.",
    })
    .returning();
  const [thread] = await db.insert(chatThreads).values({ userId: USER }).returning();

  console.log("persisting");
  const evidence = {
    e1: { kind: "interaction" as const, sourceId: interaction!.id, contactId: contact!.id, date: "2026-08-15" },
    e2: { kind: "contact" as const, contactId: contact!.id },
  };
  // Persisted evidence includes the exact source spans in the answer below.
  const expected = {
    e1: { ...evidence.e1, uses: [{ start: 0, marker: 20, end: 24 }] },
    e2: { ...evidence.e2, uses: [{ start: 25, marker: 57, end: 61 }] },
  };
  const saved = await persistAssistantTurn(USER, thread!.id, null, "who do I know at Ramp?", {
    answer: "Ada joined in March [e1] and is a strong contact overall [e2].",
    recommendations: [],
    evidence,
  });
  check("a real message id came back", typeof saved.messageId === "string");

  const stored = await db.query.chatMessages.findFirst({ where: eq(chatMessages.id, saved.messageId!) });
  check("stored sources and citation spans match", sameJson(stored?.evidence, expected), JSON.stringify(stored?.evidence));

  console.log("reading through getChatThread");
  const loaded = (await getChatThread(thread!.id))!;
  const row = loaded.messages.find((m) => m.id === saved.messageId);
  check("the thread returns the evidence column", sameJson(row?.evidence, expected), JSON.stringify(row?.evidence));

  console.log("getEvidenceSnippet: interaction");
  const snip = await getEvidenceSnippet(saved.messageId!, "e1");
  check("finds it", snip.found === true);
  if (snip.found && snip.kind === "interaction") {
    check("carries the interaction id, for the profile deep-link", snip.interactionId === interaction!.id);
    check("names the contact", snip.contactName === "Ada Lovelace");
    check("carries the date", snip.date === "2026-08-15");
    check("re-reads the LIVE note text, not a stored copy", snip.snippet === "Talked about the Series A.");
    check("an answer saved before passages were pinned claims no change", snip.change === null);
  }

  console.log("getEvidenceSnippet: contact-level");
  const contactSnip = await getEvidenceSnippet(saved.messageId!, "e2");
  check("finds it", contactSnip.found === true);
  if (contactSnip.found && contactSnip.kind === "contact") {
    check("names the contact", contactSnip.contactName === "Ada Lovelace");
    check("reads the live summary", contactSnip.snippet === "Founder, ex-NASA.");
  }

  console.log("what must fail");
  const missingId = await getEvidenceSnippet(saved.messageId!, "e99");
  check("an id never minted for this message is not found", missingId.found === false);

  const foreignMsg = await db
    .insert(chatMessages)
    .values({
      threadId: thread!.id,
      userId: "someone-else",
      role: "assistant",
      content: "x",
      evidence: { e1: { kind: "contact", contactId: foreignContact!.id } },
    })
    .returning();
  const forbidden = await getEvidenceSnippet(foreignMsg[0]!.id, "e1");
  check("a message that isn't this user's is refused, not just its contact", forbidden.found === false);

  console.log("a deleted source reads as removed, not as a stale echo");
  await db.delete(interactions).where(and(eq(interactions.id, interaction!.id), eq(interactions.userId, USER)));
  const afterDelete = await getEvidenceSnippet(saved.messageId!, "e1");
  check("the interaction citation is now not-found", afterDelete.found === false);
  const stillContact = await getEvidenceSnippet(saved.messageId!, "e2");
  check("the contact-level citation is unaffected — it never depended on the deleted row", stillContact.found === true);

  console.log("empty evidence (no citations survived) is the default, not a crash");
  const bare = await persistAssistantTurn(USER, thread!.id, "Thread", "a plain question", {
    answer: "A plain answer with no citations.",
    recommendations: [],
  });
  const bareRow = await db.query.chatMessages.findFirst({ where: eq(chatMessages.id, bare.messageId!) });
  check("evidence defaults to an empty object, not null", JSON.stringify(bareRow?.evidence) === "{}");

  await exactWords();

  if (failures) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll chat citation checks passed");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
