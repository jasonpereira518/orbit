/**
 * Pins the chat streaming protocol in `src/lib/chat-stream-protocol.ts`.
 *
 * A streamed answer cannot be JSON — the model's prose has to reach the browser as it is
 * produced. So the model writes prose, then a marker line, then the recommendations as
 * JSON. The splitter forwards prose deltas as they arrive, holds back only what might be
 * the start of the marker, and parses whatever follows the marker once the stream ends.
 * The SSE helpers frame events for the route and re-assemble them in the browser across
 * arbitrary chunk boundaries.
 *
 * Pure: no network, no database. Run: npx tsx scripts/smoke-chat-stream.ts
 */
import { CHAT_SIGNED_OUT_MESSAGE, classifyChatResponse, streamChat } from "../src/lib/chat-stream-client";
import { API_SIGNED_OUT_BODY, API_SIGNED_OUT_STATUS, isApiPath } from "../src/lib/api-signed-out";
import {
  RECOMMENDATIONS_MARKER,
  createAnswerSplitter,
  formatSse,
  parseSseChunk,
  type ChatStreamEvent,
} from "../src/lib/chat-stream-protocol";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}

/** Feed chunks through a splitter; return emitted deltas and the final result. */
function run(chunks: string[]) {
  const s = createAnswerSplitter();
  const emitted: string[] = [];
  for (const c of chunks) {
    const d = s.push(c);
    if (d) emitted.push(d);
  }
  return { emitted, result: s.finish() };
}

const RECS = JSON.stringify([
  { contact_id: "c1", recruiter_id: null, name: "Ada", reason: "she ships", suggested_action: "email", draft_message: null },
]);

async function main() {
  console.log("Answer splitter...");
  let r = run([`Ada is your best bet.\n${RECOMMENDATIONS_MARKER}\n${RECS}`]);
  check("prose before the marker is emitted", r.emitted.join("") === "Ada is your best bet.\n", JSON.stringify(r.emitted));
  check("recommendations after the marker are parsed", r.result.recommendations.length === 1 && r.result.recommendations[0].contact_id === "c1");
  check("the finished answer is trimmed prose only", r.result.answer === "Ada is your best bet.");

  r = run(["Ada is your best bet.\n--", "-RECOMMEN", "DATIONS---\n", RECS.slice(0, 20), RECS.slice(20)]);
  check("a marker split across chunks never leaks into the prose", r.emitted.join("") === "Ada is your best bet.\n", JSON.stringify(r.emitted));
  check("JSON split across chunks still parses", r.result.recommendations.length === 1);

  r = run(["Nobody in your ", "orbit matches that."]);
  check("no marker: everything is prose", r.emitted.join("") === "Nobody in your orbit matches that." && r.result.answer === "Nobody in your orbit matches that.");
  check("no marker: no recommendations, no error", r.result.recommendations.length === 0 && !r.result.parseError);

  r = run(["Try Ada. A plain dash - or two -- in prose is fine.", ` ${RECOMMENDATIONS_MARKER}\n[]`]);
  check("dashes in prose are not held back forever", r.emitted.join("") === "Try Ada. A plain dash - or two -- in prose is fine. ");
  check("an empty array parses", r.result.recommendations.length === 0 && !r.result.parseError);

  r = run([`Ada.\n${RECOMMENDATIONS_MARKER}\n{not json`]);
  check("bad JSON after the marker keeps the prose and reports a parse error", r.result.answer === "Ada." && r.result.recommendations.length === 0 && Boolean(r.result.parseError));

  r = run([`Ada.\n${RECOMMENDATIONS_MARKER}\n{"proposed_actions":[{"kind":"create_reminder"}]}`]);
  check(
    "a stray proposed_actions tail (the old format) parses as no recommendations, without an error, and proposes nothing",
    r.result.recommendations.length === 0 && !r.result.parseError && !("proposedActions" in r.result),
    JSON.stringify(r.result)
  );
  r = run([`Ada.\n${RECOMMENDATIONS_MARKER}\n{"recommendations":"nope"}`]);
  check("a recommendations field of the wrong type is still an error", Boolean(r.result.parseError));

  r = run([`Ada.\n${RECOMMENDATIONS_MARKER}\n\`\`\`json\n${RECS}\n\`\`\``]);
  check("a fenced JSON block is tolerated", r.result.recommendations.length === 1);

  r = run([`Ada.\n${RECOMMENDATIONS_MARKER}\n{"recommendations": ${RECS}}`]);
  check("an object wrapping the array is tolerated", r.result.recommendations.length === 1);

  // The model sometimes drops the marker's leading dashes; the tail must still never reach the prose.
  const ACTION = `{"recommendations":[${RECS.slice(1, -1)}]}`;
  r = run([`Ask about NVIDIA.\n\nRECOMMENDATIONS--- ${ACTION}`]);
  check("a marker without leading dashes, JSON on the same line, is split", r.emitted.join("") === "Ask about NVIDIA.\n\n", JSON.stringify(r.emitted));
  check("its recommendation is parsed", r.result.recommendations.length === 1 && !r.result.parseError, JSON.stringify(r.result));
  check("the finished answer carries no marker or JSON", r.result.answer === "Ask about NVIDIA.");

  r = run(["Ask about NVIDIA.\nRECOMM", "ENDATIONS--", "-\n", ACTION.slice(0, 30), ACTION.slice(30)]);
  check("a dash-less marker split across chunks never leaks", r.emitted.join("") === "Ask about NVIDIA.\n", JSON.stringify(r.emitted));
  check("and the JSON after it has no stray dash", r.result.recommendations.length === 1 && !r.result.parseError, JSON.stringify(r.result));

  r = run(["Ask about NVIDIA.\n", RECOMMENDATIONS_MARKER]);
  check("a stream that ends on the marker drops it from the prose", r.result.answer === "Ask about NVIDIA." && r.emitted.join("") === "Ask about NVIDIA.\n", JSON.stringify(r));

  r = run(["My recommendations --- are simple: ask about RECOMMENDATIONS in lowercase terms."]);
  check("lowercase 'recommendations' in prose is not a marker", r.result.answer.includes("recommendations --- are simple"), JSON.stringify(r.result.answer));

  console.log("\nSSE framing...");
  const events: ChatStreamEvent[] = [
    { type: "answer", delta: "Hello\n\nworld" },
    { type: "recommendations", items: [] },
    { type: "done", messageId: "m1", userMessageId: "u1", threadId: "t1", title: "Hi", retrieved: [] },
  ];
  const wire = events.map(formatSse).join("");
  check("each event is one data: line ending in a blank line", wire.split("\n\n").filter(Boolean).length === 3, JSON.stringify(wire));
  const all: ChatStreamEvent[] = [];
  let carry = "";
  for (const piece of [wire.slice(0, 7), wire.slice(7, 40), wire.slice(40)]) {
    const parsed = parseSseChunk(piece, carry);
    carry = parsed.carry;
    all.push(...parsed.events);
  }
  check("events re-assemble across arbitrary chunk boundaries", all.length === 3 && all[0].type === "answer" && all[2].type === "done", JSON.stringify(all));
  check("a delta containing a blank line survives framing", all[0].type === "answer" && all[0].delta === "Hello\n\nworld");
  check("nothing is left over after the last event", carry === "");

  console.log("\nStep events ride the same framing...");
  // Steps are emitted while retrieval runs, interleaved with nothing else, so they have to
  // survive the same arbitrary chunk boundaries the prose does.
  const stepWire = formatSse({
    type: "step",
    step: {
      id: "search",
      kind: "search",
      label: "Searched 412 contacts",
      detail: "name and notes, meaning",
      status: "done",
      ms: 143,
      refs: [{ id: "c1", name: "Ada Lovelace", kind: "contact" }],
    },
  });
  check("a step is one data: line", stepWire.split("\n\n").filter(Boolean).length === 1);
  const stepBack: ChatStreamEvent[] = [];
  let stepCarry = "";
  for (const piece of [stepWire.slice(0, 11), stepWire.slice(11, 33), stepWire.slice(33)]) {
    const parsed = parseSseChunk(piece, stepCarry);
    stepCarry = parsed.carry;
    stepBack.push(...parsed.events);
  }
  check("a step survives chunk boundaries", stepBack.length === 1 && stepBack[0].type === "step");
  check(
    "the step keeps its counts, duration and refs",
    stepBack[0].type === "step" &&
      stepBack[0].step.label === "Searched 412 contacts" &&
      stepBack[0].step.ms === 143 &&
      stepBack[0].step.refs?.[0]?.name === "Ada Lovelace"
  );

  const withFollowUps = parseSseChunk(
    formatSse({
      type: "done",
      messageId: "m1",
      userMessageId: "u1",
      threadId: "t1",
      title: "Hi",
      retrieved: [],
      followUps: ["Who else do I know at Ramp?"],
    }),
    ""
  );
  check(
    "done carries follow-ups",
    withFollowUps.events[0]?.type === "done" &&
      withFollowUps.events[0].followUps?.[0] === "Who else do I know at Ramp?"
  );
  check(
    "done without follow-ups still parses",
    parseSseChunk(formatSse({ type: "done", messageId: null, userMessageId: null, threadId: null, title: null, retrieved: [] }), "")
      .events[0]?.type === "done"
  );

  console.log("\nA signed-out chat request is named, not parsed as SSE");
  check("the stream itself is a stream",
    classifyChatResponse({ status: 200, ok: true, contentType: "text/event-stream; charset=utf-8" }) === "stream");
  check("a 401 is signed out", classifyChatResponse({ status: 401, ok: false, contentType: "application/json" }) === "signed_out");
  check("a followed redirect to the sign-in page (200 text/html) is signed out",
    classifyChatResponse({ status: 200, ok: true, contentType: "text/html; charset=utf-8" }) === "signed_out");
  check("a 200 with no content type is signed out, not an empty stream",
    classifyChatResponse({ status: 200, ok: true, contentType: null }) === "signed_out");
  check("a paywall 403 keeps its own JSON error", classifyChatResponse({ status: 403, ok: false, contentType: "application/json" }) === "error");
  check("a rate limit 429 keeps its own JSON error", classifyChatResponse({ status: 429, ok: false, contentType: "application/json" }) === "error");
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ error: "That answer couldn’t be found", ref: "a1b2c3d4" }, { status: 404 })) as typeof fetch;
  let heard: unknown[] = [];
  await streamChat({ question: "hi" }, { onAnswer() {}, onRecommendations() {}, onDone() {}, onError: (...said) => { heard = said; } });
  globalThis.fetch = realFetch;
  check("a refusal's words come with the code of its report", heard.join() === "That answer couldn’t be found,a1b2c3d4", JSON.stringify(heard));
  check("the signed-out copy follows the house voice",
    CHAT_SIGNED_OUT_MESSAGE === "You’re signed out — sign in again to keep chatting");

  console.log("\nWhich paths the proxy answers with JSON");
  check("/api/chat is an API path", isApiPath("/api/chat"));
  check("/api itself is", isApiPath("/api"));
  check("/apiary is not", !isApiPath("/apiary"));
  check("/dashboard is not", !isApiPath("/dashboard"));
  check("the body is a 401 with a readable error and a machine code",
    API_SIGNED_OUT_STATUS === 401 && API_SIGNED_OUT_BODY.code === "signed_out" && !API_SIGNED_OUT_BODY.error.includes("'"));

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll chat-stream checks passed.");
}

void main();
