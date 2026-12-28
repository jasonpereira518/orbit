/**
 * Whether one chat question gets Deep research — pure, so the route, the composer and the
 * smoke share one rule. The shape is `chat-web-decision`'s: the person holds auto / on / off,
 * an explicit choice always wins, and auto is the question's call.
 *
 * Deep takes minutes and spends several times a quick answer's AI credits, so auto is stricter
 * here than for the web. It turns on in two cases only:
 *   - "asked": the question says so ("do a deep dive on Stripe");
 *   - "both": it can only be answered by looking up a SET of companies on the web AND checking
 *     them against the person's own people ("which startups hired a founding engineer this
 *     year, and who do I know there?"). One web lookup, a quick answer's limit, cannot.
 * Anything else is a quick answer: a miss costs one tap on the telescope.
 */
import type { WebChoice } from "@/lib/chat-web-decision";

export type DeepChoice = WebChoice;
export type DeepReason = "asked" | "both";

/** What the request's `mode` said. Absent stays quick, so the ask bar and old tabs never go deep. */
export function parseDeepChoice(mode: unknown): DeepChoice {
  return mode === "deep" ? "on" : mode === "auto" ? "auto" : "off";
}

/** The same choice on its way out. */
export function deepMode(choice: DeepChoice): "deep" | "auto" | undefined {
  return choice === "on" ? "deep" : choice === "auto" ? "auto" : undefined;
}

export const normalizeQuestion = (question: string) =>
  question.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();

const ASKED = [
  /^(please )?deep[- ]?(research|dive)\b/,
  /\b(do|run|use|start|try|need|want|give me) (an? |some )?(deep|thorough|in[- ]depth|comprehensive)[- ]?(\w+ )?(research|dive|answer|analysis|comparison|overview|search|look)\b/,
];

/** Companies picked out by something that happened to them, which only the web would know. */
const COMPANIES_BY_EVENT =
  /\b(which|what|find|list)\b[^.?!]{0,50}\b(companies|startups|firms|funds|investors|agencies|labs)\b[^.?!]{0,50}\b(hired|hiring|raised|raising|launched|launching|funded|acquired|announced|expanding|opened|opening)\b/;
const OWN_PEOPLE = /\bwho (do |did )?(i|we) (already )?know\b|\b(my|our) (network|contacts|connections)\b/;
/** Writing to someone, or a reminder: about them and the user, not the web. */
const NOT_RESEARCH = /\b(draft|write|compose|rewrite|reply|remind|reminders?)\b/;

/** Needs the web and the person's own people together. Takes a normalized question. */
export function needsWebAndPeople(q: string): boolean {
  return COMPANIES_BY_EVENT.test(q) && OWN_PEOPLE.test(q) && !NOT_RESEARCH.test(q);
}

export function classifyDeepNeed(question: string): DeepReason | null {
  const q = normalizeQuestion(question);
  if (ASKED.some((p) => p.test(q))) return "asked";
  return needsWebAndPeople(q) ? "both" : null;
}

/** `auto` is why it turned itself on, and null when the person chose or it stayed quick. */
export type DeepTurn = { on: boolean; auto: DeepReason | null };

/** `web` is whether this answer may search the web: without it, "both" has nothing to go deep on. */
export function decideDeepForTurn(input: { choice: DeepChoice; question: string; web: boolean }): DeepTurn {
  if (input.choice !== "auto") return { on: input.choice === "on", auto: null };
  const reason = classifyDeepNeed(input.question);
  if (!reason || (reason === "both" && !input.web)) return { on: false, auto: null };
  return { on: true, auto: reason };
}

/** The trail step that says Deep turned itself on. The page draws its own block from this id. */
export const DEEP_AUTO_STEP = "deep:auto";

export function deepStep(turn: DeepTurn): { id: string; label: string; detail: string } | null {
  if (!turn.auto) return null;
  return turn.auto === "asked"
    ? {
        id: DEEP_AUTO_STEP,
        label: "Deep research turned on",
        detail: "You asked for a thorough answer, so it can take a few minutes and uses more AI credits.",
      }
    : {
        id: DEEP_AUTO_STEP,
        label: "Deep research turned on by itself",
        detail: "This needs your contacts and several web pages, so it can take a few minutes and uses more AI credits.",
      };
}

/**
 * "Answer quickly instead", sent to the running turn as a steer (`steerChatTurn`). The turn
 * knows these exact words: it starts no more lookups and writes the answer from what it has,
 * so nothing already paid for is thrown away.
 */
export const ANSWER_NOW = "Answer quickly instead, from what you have found so far.";
