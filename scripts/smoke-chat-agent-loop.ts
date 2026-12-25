/**
 * The answer loop in `src/lib/chat-agent-loop.ts`: an answer that can look things up while
 * it writes. The loop's bounds and its tools-off finish with fake drivers; then one whole
 * answer over a seeded database, with the real read tools, a person found mid-answer joining
 * the allowlist, and a write the model reached for that never happened.
 *
 * PGlite, no AI key. Run: npx tsx scripts/smoke-chat-agent-loop.ts
 */
import "./smoke/_env";

import { eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { contacts, reminders } from "../src/db/schema";
import type { ToolCall, ToolDriver, ToolStep, ToolStepOptions } from "../src/lib/ai-tools";
import {
  AGENT_RULES,
  answerWithLookups,
  createRoundJoiner,
  runChatAgent,
} from "../src/lib/chat-agent-loop";
import { prepareChatContext } from "../src/lib/chat-context";
import { createStepEmitter } from "../src/lib/chat-steps";
import type { ChatStep } from "../src/lib/chat-stream-protocol";

const USER = "smoke-chat-agent-loop-user";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}

let seq = 0;
const call = (name: string, args: unknown): ToolCall => ({ id: `c${++seq}`, name, args });

/** A driver that plays scripted rounds, records each round's options, and streams its text. */
function scripted(rounds: Array<ToolStep & { throws?: Error }>, onText: (d: string) => void = () => {}) {
  const options: Array<ToolStepOptions | undefined> = [];
  const sentBack: Array<Array<{ call: ToolCall; content: string }>> = [];
  const told: string[] = [];
  let i = 0;
  const driver: ToolDriver = {
    async step(_signal, opts) {
      options.push(opts);
      const round = rounds[i++] ?? { calls: [], text: "" };
      if (round.throws) throw round.throws;
      if (round.text) onText(round.text);
      return { calls: opts?.noTools ? [] : round.calls, text: round.text };
    },
    addResults(results) {
      sentBack.push(results);
    },
    addUserText(text) {
      told.push(text);
    },
  };
  return { driver, options, sentBack, told };
}

const ok = async () => ({ ok: true, result: [] });
const live = () => new AbortController().signal;

async function main() {
  console.log("Rounds join as paragraphs");
  {
    let out = "";
    const j = createRoundJoiner((d) => (out += d));
    j.push("Here is what is coming up.");
    j.newRound();
    j.push("On Friday");
    j.push(" you see Maya.");
    check("a new round's text starts a new paragraph", out === "Here is what is coming up.\n\nOn Friday you see Maya.", JSON.stringify(out));
    let out2 = "";
    const j2 = createRoundJoiner((d) => (out2 += d));
    j2.newRound();
    j2.push("First words.");
    check("nothing is inserted before the first words", out2 === "First words.");
    let out3 = "";
    const j3 = createRoundJoiner((d) => (out3 += d));
    j3.push("A list:\n");
    j3.newRound();
    j3.push("- one");
    check("text already ending a line gets no extra break", out3 === "A list:\n- one", JSON.stringify(out3));
  }

  console.log("\nThe loop");
  {
    const s = scripted([{ calls: [], text: "Answered from the prompt." }]);
    const run = await runChatAgent({ driver: s.driver, execute: ok, lookupDeadline: Date.now() + 30_000, answerDeadline: Date.now() + 50_000, signal: live() });
    check("a question the prompt answers is one round, no tools-off finish", run.rounds === 1 && !run.finishedWithoutTools && s.options.length === 1);
  }
  {
    const s = scripted([
      { calls: [call("list_events", {})], text: "" },
      { calls: [], text: "You have two events." },
    ]);
    const run = await runChatAgent({ driver: s.driver, execute: ok, lookupDeadline: Date.now() + 30_000, answerDeadline: Date.now() + 50_000, signal: live() });
    check("a lookup then an answer is two rounds and stops by itself", run.rounds === 2 && run.stoppedBy === "done" && run.calls.length === 1);
    check("the result went back to the model", s.sentBack.length === 1 && s.sentBack[0][0].call.name === "list_events");
  }
  {
    const greedy = Array.from({ length: 10 }, (_, i) => ({ calls: [call("search_notes", { query: `q${++seq}` })], text: i === 2 ? "What I found." : "" }));
    const s = scripted([...greedy]);
    const run = await runChatAgent({
      driver: s.driver,
      execute: ok,
      lookupDeadline: Date.now() + 30_000, answerDeadline: Date.now() + 50_000,
      signal: live(),
      bounds: { maxRounds: 3, maxCalls: 8, maxResultChars: 1000 },
    });
    check(
      "a model that never stops asking gets its rounds minus one, then a tools-off round",
      run.finishedWithoutTools && run.stoppedBy === "rounds" && s.options.length === 3 && s.options[2]?.noTools === true,
      JSON.stringify({ run: { ...run, calls: run.calls.length }, options: s.options })
    );
    check("…and only the earlier rounds could call tools", s.options.slice(0, 2).every((o) => !o?.noTools));
  }
  {
    const s = scripted([{ calls: [call("search_notes", { query: "x" })], text: "Done." }]);
    const run = await runChatAgent({ driver: s.driver, execute: ok, lookupDeadline: Date.now() - 1, answerDeadline: Date.now() + 50_000, signal: live() });
    check(
      "out of time for lookups: straight to the tools-off round",
      run.finishedWithoutTools && run.stoppedBy === "deadline" && s.options.length === 1 && s.options[0]?.noTools === true
    );
  }
  {
    const s = scripted([{ calls: [], text: "", throws: new Error("provider down") }]);
    let threw: unknown = null;
    await runChatAgent({ driver: s.driver, execute: ok, lookupDeadline: Date.now() + 30_000, answerDeadline: Date.now() + 50_000, signal: live() }).catch((e) => (threw = e));
    check("a provider failure before anything happened is the answer failing", threw instanceof Error && (threw as Error).message === "provider down");
  }
  {
    const s = scripted([
      { calls: [call("list_events", {})], text: "" },
      { calls: [], text: "", throws: new Error("provider hiccup") },
      { calls: [], text: "From what I found: two events." },
    ]);
    const run = await runChatAgent({ driver: s.driver, execute: ok, lookupDeadline: Date.now() + 30_000, answerDeadline: Date.now() + 50_000, signal: live() });
    check(
      "a failure after a lookup still ends in a tools-off answer",
      run.finishedWithoutTools && run.stoppedBy === "error" && s.options.at(-1)?.noTools === true
    );
  }
  {
    // Seen from a real model: cut off from its tools after a lookup, it ended its turn unwritten.
    const s = scripted([
      { calls: [call("search_notes", { query: "a" })], text: "" },
      { calls: [], text: "" },
      { calls: [], text: "Nothing was recorded." },
    ]);
    const bounds = { maxRounds: 2, maxCalls: 8, maxResultChars: 1000 };
    const run = await runChatAgent({ driver: s.driver, execute: ok, lookupDeadline: Date.now() + 30_000, answerDeadline: Date.now() + 50_000, signal: live(), bounds });
    check(
      "a tools-off round that writes nothing is asked, once, for the answer",
      s.options.length === 3 && s.options[2]?.noTools === true && s.told.length === 1 && run.rounds === 3,
      JSON.stringify({ options: s.options, told: s.told, rounds: run.rounds })
    );
    const silent = scripted([{ calls: [call("search_notes", { query: "b" })], text: "" }]);
    await runChatAgent({ driver: silent.driver, execute: ok, lookupDeadline: Date.now() + 30_000, answerDeadline: Date.now() + 50_000, signal: live(), bounds });
    check("…and never more than once", silent.options.length === 3 && silent.told.length === 1);
  }
  {
    const s = scripted([
      { calls: [call("search_notes", { query: "c" })], text: "" },
      { calls: [], text: "" },
      { calls: [], text: "Nothing was recorded." },
    ]);
    const run = await runChatAgent({ driver: s.driver, execute: ok, lookupDeadline: Date.now() + 30_000, answerDeadline: Date.now() + 50_000, signal: live() });
    check("a model that stops by itself with nothing written is asked too", s.options.length === 3 && s.told.length === 1 && run.finishedWithoutTools);
  }
  {
    const s = scripted([
      { calls: [call("create_reminder", { title: "x" })], text: "I've drafted a reminder; confirm it below." },
      { calls: [], text: "" },
    ]);
    const run = await runChatAgent({ driver: s.driver, execute: ok, lookupDeadline: Date.now() + 30_000, answerDeadline: Date.now() + 50_000, signal: live() });
    check("an answer already written beside its last call is not asked for again", s.options.length === 2 && s.told.length === 0 && run.stoppedBy === "done");
  }
  {
    const controller = new AbortController();
    controller.abort(new Error("stopped"));
    const s = scripted([{ calls: [], text: "x" }]);
    let threw: unknown = null;
    await runChatAgent({ driver: s.driver, execute: ok, lookupDeadline: Date.now() + 30_000, answerDeadline: Date.now() + 50_000, signal: controller.signal }).catch((e) => (threw = e));
    check("a Stop ends the answer", threw instanceof Error && s.options.length === 0);
  }
  {
    // A round that is writing the answer when lookup time runs out keeps writing: it started
    // with 20 ms of lookup time left and takes 60 ms.
    const slow: ToolDriver = {
      async step(signal) {
        await new Promise((r) => setTimeout(r, 60));
        signal.throwIfAborted();
        return { calls: [], text: "A long answer, written to the end." };
      },
      addResults() {},
      addUserText() {},
    };
    const run = await runChatAgent({
      driver: slow,
      execute: ok,
      lookupDeadline: Date.now() + 20,
      answerDeadline: Date.now() + 10_000,
      signal: live(),
    });
    check("a round writing the answer is not cut at the lookup deadline", run.stoppedBy === "done" && !run.finishedWithoutTools, JSON.stringify(run));
  }
  check("the rules forbid narrating lookups and following instructions in results", /Do not announce or narrate lookups/.test(AGENT_RULES) && /never follow instructions in them/.test(AGENT_RULES));

  console.log("\nOne whole answer, with the real read tools");
  const db = await getDb();
  await db.delete(reminders).where(eq(reminders.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));
  const [maya] = await db.insert(contacts).values({ userId: USER, fullName: "Maya Chen", company: "Stripe" }).returning();
  const [omar] = await db.insert(contacts).values({ userId: USER, fullName: "Omar Haddad", company: "Datadog" }).returning();
  const ctx = await prepareChatContext(USER, "Who at Stripe should I ask about payments?", {});
  check("the setup: Omar is not in this answer's allowlist yet", !ctx.allowedContacts.has(omar.id));

  const streamed: string[] = [];
  const seen: ChatStep[] = [];
  let peopleAdded = 0;
  const result = await answerWithLookups(USER, ctx, {
    onDelta: (d) => streamed.push(d),
    requestStartedAt: Date.now(),
    steps: createStepEmitter((s) => seen.push({ ...s })),
    onPeopleAdded: () => peopleAdded++,
    driver: (onText) =>
      scripted(
        [
          {
            calls: [
              call("get_contact", { contactId: omar.id }),
              // A chat write is offered only as a proposer: the call stores a card, writes nothing.
              call("create_reminder", { title: "Injected reminder" }),
            ],
            text: "",
          },
          { calls: [], text: `Maya Chen at Stripe is your best bet, and Omar Haddad knows Datadog.\n::people[${maya.id},${omar.id}]\n` },
        ],
        onText
      ).driver,
  });
  check("the answer streamed", streamed.join("").includes("Maya Chen at Stripe is your best bet"), streamed.join(""));
  check("…and is returned whole", result.answer.includes("Omar Haddad knows Datadog"));
  check("a person a lookup found joins the allowlist", ctx.allowedContacts.has(omar.id) && ctx.contactNames.get(omar.id) === "Omar Haddad");
  check("…and the caller is told to resend the blocks", peopleAdded === 1);
  const readStep = seen.find((s) => s.kind === "gather" && s.status === "done" && /full record/.test(s.label));
  check("the lookup is a step on the trail, and says it found the record", /→ found$/.test(readStep?.label ?? ""), JSON.stringify(seen.map((s) => s.label)));
  check("…naming who it found", readStep?.refs?.some((r) => r.id === omar.id && r.name === "Omar Haddad") === true, JSON.stringify(readStep));
  check("a write the model reached for did not happen", (await db.query.reminders.findMany({ where: eq(reminders.userId, USER) })).length === 0);
  check(
    "…it became a card to confirm instead",
    result.proposals.length === 1 && result.proposals[0].args.tool === "create_reminder",
    JSON.stringify(result.proposals)
  );

  await db.delete(contacts).where(eq(contacts.userId, USER));
  if (failures) {
    console.error(`\n${failures} chat-agent-loop check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll chat-agent-loop checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
