/**
 * A stand-in for the managed provider's API during Playwright runs. The dev server reaches
 * it via ANTHROPIC_BASE_URL (read by @anthropic-ai/sdk), so the app's real provider code
 * runs and only the network answer is canned. It still answers the Gemini `/generateContent`
 * shape too, for a run pointed back at GEMINI_API_KEY. Dependency-free on purpose.
 */
import { createServer } from "node:http";

const port = Number(process.env.AI_STUB_PORT ?? 3999);

/** The first "First Last" pair in the note: the person the flow under test wrote about. */
const personNameIn = (text) => text.match(/\b([A-Z][a-z]+ [A-Z][a-z]+)\b/)?.[1] ?? "Ada Lovelace";

const textOf = (value) => {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join("\n");
  if (value && typeof value === "object" && typeof value.text === "string") return value.text;
  return "";
};

const userTextOf = (body) => {
  const gemini = (Array.isArray(body?.contents) ? body.contents : [])
    .flatMap((c) => (Array.isArray(c?.parts) ? c.parts : []))
    .map((p) => (typeof p?.text === "string" ? p.text : ""));
  const anthropic = (Array.isArray(body?.messages) ? body.messages : []).map((m) => textOf(m?.content));
  return [...gemini, ...anthropic].filter(Boolean).join("\n");
};

/** Follow-up drafts written so far (GET /calls): how a spec proves a press bought just one. */
let drafts = 0;
/** Set by POST /next, spent on the next draft: `{ "fail": true }` refuses it, `{ "delay": ms }` holds it. */
let next = {};
const isDraft = (body) => JSON.stringify(body?.system ?? "").includes("You draft warm, specific follow-up messages");

function answerFor(body) {
  if (isDraft(body)) {
    const asked = userTextOf(body);
    const text = asked.includes("noticeably shorter")
      ? "Hi, short one."
      : asked.includes("warmer")
        ? "Hi, so good to hear from you."
        : `Hi, stub draft ${drafts}. How is the new role going so far?`;
    return { purpose: "Ask how the new role is going", subject: "Your new role", body: text };
  }
  // Everything but the conversation text, wherever the SDK put the system instruction.
  const rest = JSON.stringify({ ...body, contents: undefined, messages: undefined });
  const user = userTextOf(body);
  if (rest.includes("You extract structured contact data")) {
    const name = personNameIn(user);
    return {
      shared_notes: [], interaction_date: null, mentions: [],
      people: [{
        name, company: null, role: null, presence: "participant", location: null, email: null,
        linkedin_url: null, met_at: null, topics: [], action_items: [], follow_up_recommendation: null,
        follow_up_days: null, relationship_score_suggestion: 3, relevance: null, tags: [],
        summary: `${name} came up in these notes.`, key_facts: [], opportunities: [], shared_interests: [],
        suggested_next_message: null, confidence: 0.9, interaction_date: null, low_confidence_fields: [],
        source_excerpt: user.slice(0, 280),
      }],
    };
  }
  if (rest.includes("You extract dated commitments")) return { commitments: [] };
  if (rest.includes("You rewrite a short message")) return { draft: "Hi, a shorter stub draft." };
  // A chat thread's name: the first words of the question, so two threads read differently.
  if (rest.includes("You name a conversation")) {
    const first = user.replace(/^First message:\s*/, "").split(/\s+/).slice(0, 4).join(" ");
    return { title: first || "Stub chat" };
  }
  return {};
}

/** What chat answers about one person: `chat-draft-block.ts` and `chat-directives.ts` hold the formats. */
const ANSWERS = {
  "Draft an email to": (id, first) => [
    "Here is a draft you can change.\n\n",
    `\`\`\`draft email to=${id}\nSubject: Coffee in May\n\nHi ${first},\n\nAre you free for a coffee in May?\n\nBest,\nQuill\n\`\`\``,
  ],
  "Draft a LinkedIn note to": (id, first) => [
    "Here is a note you can change.\n\n",
    `\`\`\`draft linkedin to=${id}\nHi ${first}, I run a small print shop and liked your talk on paper. May I ask you about it?\n\`\`\``,
  ],
  "Who is": (id) => ["Here is who that is.\n\n", `::people[${id}]`],
  // A call to one of chat's writes, and words once its result is back.
  "Propose an email to": (id, first, called) =>
    called
      ? ["Here is an email ", "for you to check."]
      : { name: "draft_email", input: { contactId: id, subject: "Coffee in May", body: `Hi ${first},\n\nAre you free for a coffee — any day in May?\n\nBest,\nQuill` } },
  // One proposed, one drafted, and the person's card.
  "Write two emails to": (id, first, called) =>
    called
      ? [`::people[${id}]\n\n`, `\`\`\`draft email to=${id}\nSubject: Tea in June\n\nHi ${first}, or tea in June?\n\`\`\``]
      : { name: "draft_email", input: { contactId: id, subject: "Coffee in May", body: `Hi ${first}, are you free for a coffee?` } },
};

/** The streamed chat answer: two chunks, one of `ANSWERS` or prose quoting the question so turns can be told apart. */
function chatAnswerFor(body) {
  const user = userTextOf(body);
  // The last one, because earlier turns come before the question.
  const [, what, name] = [...user.matchAll(/(Draft an email to|Draft a LinkedIn note to|Who is|Propose an email to|Write two emails to) ([A-Z][a-z]+ [A-Z][a-z]+)/g)].at(-1) ?? [];
  const id = name && user.match(new RegExp(`\\[id=([0-9a-f-]{36})\\] ${name}`))?.[1];
  const called = [body?.messages?.at(-1)?.content].flat().some((block) => block?.type === "tool_result");
  if (id) return ANSWERS[what](id, name.split(" ")[0], called);
  const asked = user.match(/(?:Question|User question|question):\s*(.+)/)?.[1]?.trim().slice(0, 80) ?? "";
  return ["Stub answer: your network ", `has people worth a note. (re: ${asked})`];
}

/**
 * An Anthropic Messages stream (server-sent events) carrying `answer`: chunks of one text block,
 * or a tool call. A question with the word "slowly" in it pauses between chunks, long enough for a test to leave
 * the chat while its answer is still being written.
 */
async function streamAnthropic(res, body, answer) {
  const call = Array.isArray(answer) ? null : answer;
  const slow = /\bslowly\b/i.test(JSON.stringify(body?.messages ?? []));
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  res.writeHead(200, { "content-type": "text/event-stream" });
  send("message_start", {
    message: {
      id: "msg_e2e_stub", type: "message", role: "assistant", content: [], stop_reason: null, stop_sequence: null,
      model: typeof body?.model === "string" ? body.model : "claude-3-5-haiku-latest",
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  send("content_block_start", {
    index: 0,
    content_block: call ? { type: "tool_use", id: "toolu_e2e_stub", name: call.name, input: {} } : { type: "text", text: "" },
  });
  if (call) send("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) } });
  for (const [i, text] of (call ? [] : answer).entries()) {
    if (slow && i > 0) await new Promise((resolve) => setTimeout(resolve, 8_000));
    send("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
  }
  send("content_block_stop", { index: 0 });
  send("message_delta", { delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
  send("message_stop", {});
  res.end();
}

function reply(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

// Never closes an idle connection: a test's next call could go out just as it does, and get ECONNRESET.
createServer({ keepAliveTimeout: 0 }, (req, res) => {
  if (req.method === "GET" && req.url === "/health") return reply(res, 200, { ok: true });
  if (req.method === "GET" && req.url === "/calls") return reply(res, 200, { drafts });
  let raw = "";
  req.setEncoding("utf8");
  req.on("data", (chunk) => { raw += chunk; });
  req.on("end", async () => {
    let body = {};
    try { body = JSON.parse(raw); } catch { /* an unreadable body gets the empty answer */ }
    if (req.method === "POST" && req.url === "/next") {
      next = body;
      return reply(res, 200, next);
    }
    if (isDraft(body)) {
      const { fail, delay } = next;
      next = {};
      drafts += 1;
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      // A 400, because the SDK would quietly try a 5xx again.
      if (fail) return reply(res, 400, { type: "error", error: { type: "invalid_request_error", message: "Stubbed refusal" } });
    }
    if (req.method === "POST" && /\/v1\/messages(?:\?|$)/.test(req.url ?? "")) {
      if (body?.stream === true) return streamAnthropic(res, body, chatAnswerFor(body));
      return reply(res, 200, {
        id: "msg_e2e_stub",
        type: "message",
        role: "assistant",
        model: typeof body?.model === "string" ? body.model : "claude-3-5-haiku-latest",
        content: [{ type: "text", text: JSON.stringify(answerFor(body)) }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    }
    if (req.method === "POST" && /:generateContent(?:\?|$)/.test(req.url ?? "")) {
      const answer = answerFor(body);
      return reply(res, 200, {
        candidates: [{ index: 0, finishReason: "STOP",
          content: { role: "model", parts: [{ text: JSON.stringify(answer) }] } }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
      });
    }
    return reply(res, 404, { error: { code: 404, message: `Not stubbed: ${req.method} ${req.url}`, status: "NOT_FOUND" } });
  });
}).listen(port, "127.0.0.1", () => console.log(`[ai-stub] listening on http://127.0.0.1:${port}`));
