/**
 * Chat Deep research: quick by default, on by itself only when the question asks for it or needs
 * the web and the person's own people together (`src/lib/chat-deep-decision.ts`). It costs more
 * AI credits, so most of this file is questions that must NOT turn it on.
 *
 * Pure: no network, no database. Run: npx tsx scripts/smoke-chat-deep-decision.ts
 */
import { readFileSync } from "node:fs";
import { classifyDeepNeed, decideDeepForTurn, deepMode, deepStep, parseDeepChoice, type DeepChoice } from "../src/lib/chat-deep-decision";
import { GENERIC_SUGGESTIONS } from "../src/lib/chat-suggestions";
import { classifyWebNeed } from "../src/lib/chat-web-decision";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : ` (${detail})`}`);
  if (!ok) failures++;
}

const BOTH = [
  "Which Triangle startups hired a founding engineer this year, and who do I know there?",
  "What funds raised a new fund this year and who in my network knows them?",
  "Which of my contacts work at companies that raised money this year?",
  "Find climate startups that are hiring and tell me who I know there",
];
const ASKED = [
  "Do a deep dive on Stripe before my call",
  "Deep research: who can help me break into biotech?",
  "Give me a thorough analysis of my fintech contacts",
  "I need an in-depth comparison of these two firms",
];
const QUICK = [
  ...GENERIC_SUGGESTIONS,
  "Who do I know at Stripe?",
  "Who do I know at companies hiring PMs?",
  "Which of my contacts are hiring?",
  "Which companies am I tracking that are hiring?",
  "What companies in my notes are hiring?",
  "Which companies have I talked to this year?",
  "Search the web for Stripe's latest funding round",
  "What's the latest news about Ramp?",
  "Who do I know doing deep research?",
  "What did Priya say about deep research?",
  "What did Priya say in the comprehensive report?",
  "Draft a thorough email to Priya",
  "Write to my network about the startups that are hiring",
  "Remind me which startups raised so I can tell my contacts",
  "",
];

console.log("Turns itself on");
for (const q of BOTH) check(q, classifyDeepNeed(q) === "both", String(classifyDeepNeed(q)));
for (const q of ASKED) check(q, classifyDeepNeed(q) === "asked", String(classifyDeepNeed(q)));
console.log("\nStays quick");
for (const q of QUICK) check(JSON.stringify(q), classifyDeepNeed(q) === null, String(classifyDeepNeed(q)));

console.log("\nChoice meets question");
const turn = (choice: DeepChoice, question: string, web = true) => decideDeepForTurn({ choice, question, web });
check("off beats any question", [...BOTH, ...ASKED].every((q) => !turn("off", q).on));
check("on is deep for any question, and says nothing about itself", QUICK.every((q) => turn("on", q).on && deepStep(turn("on", q)) === null));
check("auto + web and people: on", turn("auto", BOTH[0]).on);
check("auto + web and people, with no web to search: quick", !turn("auto", BOTH[0], false).on);
check("auto + asked for: on, web or not", turn("auto", ASKED[0], false).on);
check("a question that needs both turns the web on too", BOTH.every((q) => classifyWebNeed(q).needs));
check("both lines say it takes minutes and costs more credits", [BOTH[0], ASKED[0]].every((q) => /few minutes and uses more AI credits/.test(deepStep(turn("auto", q))!.detail)));

console.log("\nOn the wire");
check("the choice survives the trip", (["auto", "on", "off"] as const).every((c) => parseDeepChoice(deepMode(c)) === c));
check("no mode at all is quick: the ask bar and old tabs", parseDeepChoice(undefined) === "off" && parseDeepChoice("anything") === "off");
const route = readFileSync("src/app/api/chat/route.ts", "utf8");
check("the route decides from the choice, the question and the web", /decideDeepForTurn\(\{ choice: parseDeepChoice\(body\?\.mode\), question, web: webTurn\.on \}\)/.test(route));
check("and says so before it starts retrieving", route.indexOf('steps.done("deep"') > 0 && route.indexOf('steps.done("deep"') < route.indexOf("prepareChatContext(userId"));

console.log(failures === 0 ? "\nsmoke-chat-deep-decision: all checks passed" : `\nsmoke-chat-deep-decision: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
