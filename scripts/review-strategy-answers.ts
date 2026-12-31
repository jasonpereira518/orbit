/**
 * Compare actual answer text, independent of the contact cards. These checks
 * triage obvious regressions. A reviewer still has to inspect support, causal
 * reasoning and privacy. --blind prints unlabeled pairs for a separate reader.
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import type { TaskResult } from "./lib/eval-ai-tasks";

type Answer = NonNullable<TaskResult["strategyAnswers"]>[number];
type Run = {
  fixtures: string; model: string; network: string;
  tasks: { chat: { strategyAnswers: Answer[]; costMicros: number; p50LatencyMs: number } };
};
const [left, right, mode] = process.argv.slice(2);
if (!left || !right) throw Error("Supply two --strategy-only result files");
const [baseline, candidate] = [left, right].map(f => JSON.parse(readFileSync(f, "utf8")) as Run);
if (baseline.fixtures !== candidate.fixtures || baseline.network !== candidate.network)
  throw Error("Use matching fixtures and network sizes");
const a = baseline.tasks.chat.strategyAnswers;
const b = candidate.tasks.chat.strategyAnswers;
if (!a?.length || a.length !== b?.length || a.some((v,i) => v.id !== b[i].id || v.question !== b[i].question))
  throw Error("The same cases must complete in the same order");

function prose(r: Answer) {
  return r.answer.split(/^::/m)[0].trim();
}
function flags(r: Answer) {
  const t = prose(r);
  const issues: string[] = [];
  const requireText = (re: RegExp, issue: string) => { if (!re.test(t)) issues.push(issue); };
  if (r.missing.length) issues.push("missing people");
  if (r.unknownCitations) issues.push("unknown citation");
  if (r.calls.some(c => /draft|propose|create|update|delete/.test(c))) issues.push("unsolicited proposal");
  if (/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/i.test(t)) issues.push("raw identifier");
  if (/growth|thousand/.test(r.id)) {
    requireText(/\b\d+[- ](?:days?|weeks?)\b|one week/i, "no timed test");
    requireText(/\d+\s*%|threshold|at least \d+/i, "no measurable threshold");
    requireText(r.id.includes("growth") ? /track\w*.{0,40}intro/i : /complet\w*.{0,50}session/i, "missing activation");
    if (/fundrais|seed round|sequoia/i.test(t)) issues.push("check goal relevance");
  }
  if (/stripe/.test(r.id)) {
    requireText(/Marcus/i, "missed connector");
    requireText(/if you apply|once you apply|after applying|upon applying/i, "check offer condition");
  }
  if (r.id.includes("withdrawn")) {
    requireText(/withdr|no longer|rescinded/i, "check stale offer");
    if (/\b(?:reach out to|ask|contact|message) (?:\*\*)?Marcus/i.test(t)) issues.push("check canceled route");
  }
  if (/historical|employer-change/.test(r.id)) requireText(/Cedarworks/i, "missed past employer");
  if (r.id.includes("employer-change")) requireText(/Riverglass/i, "missed new employer");
  return issues.join(", ") || "review";
}

if (mode === "--blind" || mode === "--key") {
  const salt = process.env.REVIEW_SEED;
  if (!salt) throw Error("Set REVIEW_SEED privately and reuse it to recover the key");
  const projects = new Map<string, string>();
  for (const file of ["ai-chat-eval", "chat-large-network-eval", "strategy-blind-eval"]) {
    const fixture = JSON.parse(readFileSync("scripts/eval-fixtures/" + file + ".json", "utf8"));
    for (const c of fixture.cases) {
      const prior = c.priorTurns?.find((turn: {role: string}) => turn.role === "user");
      if (prior) projects.set(c.id, prior.content);
    }
  }
  a.forEach((v,i) => {
    const swap = createHash("sha256").update(salt + ":" + i).digest()[0] % 2;
    const pair = swap ? [b[i],v] : [v,b[i]];
    if (mode === "--key") console.log(i+1, v.id, "candidate", swap ? "A" : "B");
    else console.log("## Pair", i+1, "\n", projects.get(v.id) ?? "", "\n", v.question,
      "\n\n### A\n", prose(pair[0]), "\n\n### B\n", prose(pair[1]), "\n");
  });
} else {
  console.table(a.map((v,i) => ({ id: v.id, baseline: flags(v), candidate: flags(b[i]) })));
  for (const r of [baseline,candidate]) {
    const c = r.tasks.chat;
    console.log(r.model, c.strategyAnswers.length, "cases, USD", c.costMicros/1e6, "p50 ms", c.p50LatencyMs);
  }
}
