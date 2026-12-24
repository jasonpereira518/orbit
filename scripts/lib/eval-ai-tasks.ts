/**
 * The tasks `scripts/eval-ai.ts` runs. Each calls the PRODUCTION entry point a user's
 * action reaches — `runCaptureParse`, `classifyRecruiterSender`, `parseProfileFields`,
 * `transcribeImagePages`, `transcribeAudioWithAI`, the chat pipeline, the meeting digest —
 * so the eval measures the code that ships, prompts and post-processing included, not a
 * copy of a prompt.
 *
 * Every task returns metrics where each is either a rate in [0, 1] or a count; the gate's
 * rules (`scripts/eval-fixtures/ai-eval-thresholds.json`) say which direction is worse.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, gte, sql } from "drizzle-orm";
import { getDb } from "../../src/db";
import {
  actionItems,
  chatMessages,
  chatThreads,
  contactOpportunities,
  contactTags,
  contacts,
  interactions,
  memoryChunks,
  reminders,
  tags,
  usageEvents,
  userGoals,
} from "../../src/db/schema";
import { researchCompany, researchPerson } from "../../src/lib/web-research";
import { normalizeCompanyKey } from "../../src/lib/company-name";
import { labelAnswer } from "../../src/lib/chat-abstention";
import { saveChatAutoApplyFor } from "../../src/lib/chat-auto-apply";
import { chatWriteNamed, runUndo, type UndoStep } from "../../src/lib/tools/chat-writes";
import { citedIds } from "../../src/lib/chat-evidence";
import { runCaptureParse } from "../../src/lib/capture-parse";
import { classifyRecruiterSender, RECRUITER_CONFIDENCE_FLOOR, RULED_OUT_VERDICT } from "../../src/lib/recruiter-scan";
import { looksLikeRecruiter } from "../../src/lib/recruiter-detect";
import { openDecider, type AnswerFor, type Decider, type Question } from "../../src/lib/decisions/jev";
import { admitRecruiterCandidates, rulesOutRecruiter } from "../../src/lib/decisions/recruiter";
import { gateRosters, routeFromParsed } from "../../src/lib/decisions/chat-route";
import { understandQuery } from "../../src/lib/chat-retrieval";
import { findOrgRosters } from "../../src/lib/chat-roster";
import { openEngines } from "../../src/lib/decisions/engine";
import { personCard, samePersonProbabilities } from "../../src/lib/decisions/duplicates";
import { decideCaptureChecks, decideMentions, whichContact } from "../../src/lib/decisions/capture";
import { calendarEventState, decideCalendarEvents } from "../../src/lib/decisions/calendar";
import { classifyCalendarEvent } from "../../src/lib/calendar-classify";
import type { ParsedCalendarEvent } from "../../src/lib/calendar-import";
import { decide, decideEach } from "../../src/lib/decisions/engine";
import { CAPTURE_CHECK_TUNING, SKIP_GATE_TUNING, calendarKindQuestion, presenceQuestion } from "../../src/lib/decisions/catalog";
import { gateProbability, type GateName } from "../../src/lib/decisions/gates";
import { looksLikeReferral } from "../../src/lib/opportunity-kinds";
import type { BulkNotePersonPreview } from "../../src/lib/capture/types";
import { DUPLICATE_TUNING } from "../../src/lib/decisions/catalog";
import { buildDuplicateIndex, findDuplicateCandidatesIndexed, DUPLICATE_MERGE_CONFIDENCE, linkedinSlug } from "../../src/lib/duplicates";
import { researchWithWebSearch } from "../../src/lib/work-history-research";
import { corroborates } from "../../src/lib/profile-match";
import { resolveMentions } from "../../src/lib/mention-resolution";
import { parseProfileFields } from "../../src/lib/extension/parse-profile";
import type { PageContext } from "../../src/lib/extension/contract";
import {
  completeJson,
  parseAiJson,
  transcribeAudioWithAI,
  transcribeImagePages,
} from "../../src/lib/ai";
import { deepgramConfigured, transcribeFile as transcribeDeepgramFile } from "../../src/lib/deepgram";
import { loadNetworkVocabulary } from "../../src/lib/transcription-vocabulary";
import { peopleIdsIn } from "../../src/lib/chat-directives";
import { prepareChatContext } from "../../src/lib/chat-context";
import { answerWithLookups } from "../../src/lib/chat-agent-loop";
import { runEmbeddingBackfill } from "../../src/lib/embedding-backfill";
import { loadPassageFixture, seedPassageNotes } from "./eval-passage-notes";
import { rebuildContactEmbeddingsBatch } from "../../src/lib/search";
import { analyzeMeetingTranscript } from "../../src/lib/meeting-digest";
import { buildWindow } from "../../src/lib/relationship-engine/gather";
import { buildDigestPrompt, extractRelationshipDigest, isTrivialWindow } from "../../src/lib/relationship-engine/extract";
import { locateExcerpt, validateDigest } from "../../src/lib/relationship-engine/validate";
import { planDigestWrites } from "../../src/lib/relationship-engine/rules";
import { buildEditorPrompt, parseEditorReply, type EditorCandidate } from "../../src/lib/radar/editor-prompt";
import { buildConnectPrompt, parseConnectReply, type ConnectPair } from "../../src/lib/radar/connect";
import { containsVerbatim, normalizeForMatch } from "../../src/lib/verbatim";
import type {
  CalendarEvalFixture,
  CaptureChecksEvalFixture,
  SkipGatesEvalFixture,
  DuplicatesEvalFixture,
  EvalCard,
  MentionsEvalFixture,
  ChatRoutingEvalFixture,
  CaptureEvalFixture,
  ChatEvalFixture,
  DigestEvalFixture,
  LargeNetworkFixture,
  SearchFixtureContact,
  ExtensionEvalFixture,
  OcrEvalFixture,
  RecruiterEvalFixture,
  RelationshipEvalFixture,
  RadarEditorEvalFixture,
  RadarConnectEvalFixture,
  ResearchEvalFixture,
  TranscribeEvalFixture,
} from "./eval-ai-fixtures";
import { strategySuite } from "./eval-ai-fixtures";
import {
  characterErrorRate,
  count,
  mean,
  median,
  mentions,
  rate,
  sameField,
  scoreResearchAnswer,
  sameName,
  tally,
  wordErrorRate,
  calibrationBins,
  type CalibrationBin,
  type TaskMetrics,
} from "./eval-ai-score";

export type TaskResult = {
  strategyAnswers?: Array<{
    id: string; question: string; answer: string; sources: string[]; calls: string[];
    missing: string[]; citationCount: number; unknownCitations: number; elapsedMs: number;
    firstTokenMs?: number | null; retried?: boolean;
    history?: string | null;
  }>;
  metrics: TaskMetrics;
  cases: number;
  /** Case ids that failed outright (threw) or missed something the gate cares about. */
  misses: string[];
  latenciesMs: number[];
  /**
   * With `--decisions jev`: the decision model's probabilities against the labels, per
   * decision operation — the reliability table its thresholds (decisions/catalog.ts) are
   * tuned from. Reported, never gated.
   */
  calibration?: Record<string, CalibrationBin[]>;
};

export type TaskName =
  | "capture"
  | "recruiter"
  | "recruiter-prefilter"
  | "recruiter-gate"
  | "chat-routing"
  | "duplicates"
  | "mentions"
  | "calendar"
  | "capture-checks"
  | "skip-gates"
  | "extension"
  | "ocr"
  | "transcribe"
  | "chat"
  | "research"
  | "digest"
  | "relationship"
  | "radar-editor"
  | "radar-connect"
  | "web-search"
  | "profile-finder";

export const TASK_NAMES: TaskName[] = [
  "capture",
  "recruiter",
  "recruiter-prefilter",
  "recruiter-gate",
  "chat-routing",
  "duplicates",
  "mentions",
  "calendar",
  "capture-checks",
  "skip-gates",
  "extension",
  "ocr",
  "transcribe",
  "chat",
  "research",
  "digest",
  "relationship",
  "radar-editor",
  "radar-connect",
  "web-search",
  "profile-finder",
];

/** Overridable so the harness itself can be exercised on throwaway fixtures. */
export const FIXTURE_DIR = process.env.ORBIT_EVAL_FIXTURE_DIR || join(process.cwd(), "scripts", "eval-fixtures");

function fixture<T>(file: string): T {
  return JSON.parse(readFileSync(join(FIXTURE_DIR, file), "utf8")) as T;
}

/**
 * Private labels exported from a real account (`scripts/export-decision-labels.ts`), when the
 * run names a folder with `--labels-dir`. Never committed: the folder lives outside the repo
 * and holds real contacts. Same shape as the committed fixture; ids prefixed `own-`.
 */
function privateLabels<T>(file: string): T | null {
  const dir = process.env.ORBIT_EVAL_LABELS_DIR;
  if (!dir) return null;
  try {
    return JSON.parse(readFileSync(join(dir, file), "utf8")) as T;
  } catch {
    return null;
  }
}

async function timed<T>(latencies: number[], run: () => Promise<T>): Promise<T> {
  const started = Date.now();
  try {
    return await run();
  } finally {
    latencies.push(Date.now() - started);
  }
}

type RunOpts = { userId: string; limit?: number; log: (line: string) => void; strategyOnly?: boolean };

/**
 * The account's decider, wrapped to remember every answer it hands back — yes/no, choice and
 * score alike — by operation, in call order, so a task can line the model's claims up against
 * its labels without asking anything twice. Null when the run has no TypeSafe key.
 */
export type RecordedAnswer = AnswerFor<Question>;

async function recordingDecider(userId: string): Promise<{ decider: Decider; seen: Map<string, RecordedAnswer[]> } | null> {
  const inner = await openDecider(userId);
  if (!inner) return null;
  const seen = new Map<string, RecordedAnswer[]>();
  const decider: Decider = {
    async ask(request, opts) {
      const result = await inner.ask(request, opts);
      if (result) {
        const list = seen.get(request.operation) ?? [];
        for (const key of Object.keys(request.questions)) list.push(result.answers[key] as RecordedAnswer);
        seen.set(request.operation, list);
      }
      return result;
    },
  };
  return { decider, seen };
}

/** The probability of "yes" in a recorded answer, when it was a yes/no. */
function yesProbability(answer: RecordedAnswer | undefined): number | undefined {
  return answer?.type === "noul" ? answer.probability : undefined;
}

/* ------------------------------------------------------------------------ capture ----- */

export async function runCaptureTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const cases = fixture<CaptureEvalFixture>("ai-capture-eval.json").cases.slice(0, limit);
  const people = tally();
  const precision = tally();
  const fields = tally();
  const opportunities = tally();
  const referrals = tally();
  const reminders = tally();
  // The richer half of a card. Kept out of `fieldAccuracy` so its baseline stays comparable.
  const takeaways = tally();
  const personal = tally();
  const work = tally();
  const handles = tally();
  const connections = tally();
  const promises = tally();
  let phantomParticipants = 0;
  let forbiddenHits = 0;
  const misses: string[] = [];
  const latenciesMs: number[] = [];

  for (const c of cases) {
    try {
      const result = await timed(latenciesMs, () =>
        runCaptureParse(userId, c.notes, c.hints ?? null, {
          // Noon local, so a relative phrase can never slip a day on a timezone edge.
          now: new Date(`${c.today}T12:00:00`),
          goals: [],
        })
      );
      const cards = result.items.map((i) => i.parsed);
      let missed = false;

      for (const want of c.expect.people) {
        const idx = result.items.findIndex((i) => sameName(want.name, i.parsed.name));
        count(people, idx >= 0);
        if (idx < 0) {
          missed = true;
          continue;
        }
        const item = result.items[idx];
        for (const key of ["company", "role", "email"] as const) {
          const expected = want[key];
          if (expected) count(fields, sameField(expected, item.parsed[key]));
        }
        const p = item.parsed;
        if (want.minTakeaways) count(takeaways, (p.takeaways?.length ?? 0) >= want.minTakeaways);
        for (const word of want.personal ?? []) {
          count(personal, (p.personal_details ?? []).some((d) => mentions(d, word)));
        }
        const workBlob = JSON.stringify(p.work ?? {});
        for (const word of want.work ?? []) count(work, mentions(workBlob, word));
        if (want.phone) count(handles, (p.phone ?? "").replace(/\D/g, "").endsWith(want.phone.replace(/\D/g, "").slice(-7)));
        if (want.xHandle) count(handles, sameField(want.xHandle, p.x_handle));
        if (want.school) count(handles, sameField(want.school, p.school));
        for (const name of want.connections ?? []) {
          count(connections, (p.connections ?? []).some((c) => sameName(name, c.name) || mentions(c.name, name)));
        }
        for (const want_ of want.promises ?? []) {
          count(promises, (p.promises ?? []).some((pr) => pr.direction === want_.direction && mentions(pr.text, want_.contains)));
        }
        for (const kind of want.opportunityKinds ?? []) {
          const found = item.opportunities.some((o) => o.kind === kind);
          count(opportunities, found);
          if (kind === "referral") count(referrals, found);
          if (!found) missed = true;
        }
      }
      for (const card of cards) {
        count(precision, c.expect.people.some((p) => sameName(p.name, card.name)));
      }
      for (const name of c.expect.notParticipants ?? []) {
        if (cards.some((card) => sameName(name, card.name))) {
          phantomParticipants += 1;
          missed = true;
        }
      }
      for (const want of c.expect.reminders ?? []) {
        const found = result.suggestedReminders.some(
          (r) =>
            r.dueDateIso === want.dueDate &&
            (!want.person || !r.personName || sameName(want.person, r.personName))
        );
        count(reminders, found);
        if (!found) missed = true;
      }
      const blob = JSON.stringify({ items: result.items, reminders: result.suggestedReminders });
      for (const word of c.expect.forbidden ?? []) {
        if (mentions(blob, word)) {
          forbiddenHits += 1;
          missed = true;
        }
      }
      if (missed) misses.push(c.id);
      log(`  ${missed ? "MISS" : "ok  "} capture/${c.id} — ${cards.length} card(s)`);
    } catch (err) {
      misses.push(c.id);
      count(people, false);
      log(`  FAIL capture/${c.id} — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    cases: cases.length,
    misses,
    latenciesMs,
    metrics: {
      personRecall: rate(people),
      personPrecision: rate(precision),
      fieldAccuracy: rate(fields),
      opportunityRecall: rate(opportunities),
      referralRecall: rate(referrals),
      reminderRecall: rate(reminders),
      takeawayRate: rate(takeaways),
      personalRecall: rate(personal),
      workRecall: rate(work),
      handleAccuracy: rate(handles),
      connectionRecall: rate(connections),
      promiseRecall: rate(promises),
      phantomParticipants,
      forbiddenHits,
    },
  };
}

/* ---------------------------------------------------------------------- recruiter ----- */

export async function runRecruiterTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const cases = fixture<RecruiterEvalFixture>("ai-recruiter-eval.json").cases.slice(0, limit);
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  const details = tally();
  const misses: string[] = [];
  const latenciesMs: number[] = [];
  // With `--decisions jev`, the gate runs in front of the LLM exactly as the scan runs it.
  const jev = await recordingDecider(userId);
  const gatePairs: Array<{ p: number; label: boolean }> = [];
  let ruledOut = 0;
  let wrongRuleOuts = 0;

  for (const c of cases) {
    try {
      const gateSeen = jev?.seen.get("recruiter.gate")?.length ?? 0;
      const result = await timed(latenciesMs, () =>
        classifyRecruiterSender(userId, {
          senderName: c.senderName,
          senderEmail: c.senderEmail,
          firmGuess: c.firmGuess,
          messages: c.messages.map((m, i) => ({
            id: `${c.id}-${i}`,
            threadId: c.id,
            from: `${c.senderName} <${c.senderEmail}>`,
            to: "me@example.com",
            subject: m.subject,
            snippet: m.body.slice(0, 120),
            internalDate: Date.parse(m.date),
            listUnsubscribe: "",
            listId: "",
            precedence: "",
            body: m.body,
          })),
        }, { decider: jev?.decider ?? null })
      );
      const p = yesProbability(jev?.seen.get("recruiter.gate")?.[gateSeen]);
      if (p !== undefined) gatePairs.push({ p, label: c.expect.isRecruiter });
      if (result === RULED_OUT_VERDICT) {
        ruledOut += 1;
        if (c.expect.isRecruiter) wrongRuleOuts += 1;
      }
      // Production keeps a sender only above the confidence floor, so the eval does too.
      const said = result.isRecruiter && result.confidence >= RECRUITER_CONFIDENCE_FLOOR;
      const want = c.expect.isRecruiter;
      if (said && want) tp += 1;
      else if (said && !want) fp += 1;
      else if (!said && want) fn += 1;
      else tn += 1;
      let missed = said !== want;
      if (said && want) {
        for (const company of c.expect.companies ?? []) {
          const ok = result.companiesMentioned.some((m) => sameField(company, m)) || sameField(company, result.firm);
          count(details, ok);
          missed ||= !ok;
        }
        for (const role of c.expect.roles ?? []) {
          const ok = result.rolesDiscussed.some((r) => sameField(role, r));
          count(details, ok);
          missed ||= !ok;
        }
      }
      if (missed) misses.push(c.id);
      log(`  ${missed ? "MISS" : "ok  "} recruiter/${c.id} — said ${said ? "recruiter" : "not"} (${result.confidence.toFixed(2)})`);
    } catch (err) {
      misses.push(c.id);
      if (c.expect.isRecruiter) fn += 1;
      else tn += 1;
      log(`  FAIL recruiter/${c.id} — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    cases: cases.length,
    misses,
    latenciesMs,
    metrics: {
      precision: tp + fp === 0 ? null : tp / (tp + fp),
      recall: tp + fn === 0 ? null : tp / (tp + fn),
      accuracy: cases.length === 0 ? null : (tp + tn) / cases.length,
      detailRecall: rate(details),
      // Jev runs only: the share of senders settled without an LLM call, and how many of
      // them were real recruiters (must be 0 — a wrong rule-out is a recruiter lost).
      gateSkipped: jev && cases.length ? ruledOut / cases.length : null,
      gateWrongSkips: jev ? wrongRuleOuts : null,
    },
    ...(jev ? { calibration: { "recruiter.gate": calibrationBins(gatePairs) } } : {}),
  };
}

/* ---------------------------------------------------------------------- duplicates --- */

const subjectOf = (id: string, c: EvalCard) => ({
  id,
  fullName: c.fullName,
  email: c.email ?? null,
  linkedinUrl: null,
  xHandle: null,
  company: c.company ?? null,
  title: c.title ?? null,
});

/**
 * "Same person?" over card pairs (decisions/duplicates.ts), scored where it matters:
 *  - wrongMerges: different people that would merge automatically — today, every pair the
 *    rules score at or above 0.85; with Jev, those it does not veto;
 *  - lostMerges: the same person, which the rules would merge, vetoed (a veto's cost);
 *  - pairAccuracy: the engine's P(same) ≥ 0.5 against the label, for the review ranking.
 * Engines: Jev with `--decisions jev`, else the person's own model with an LLM key, else the
 * rules alone (the baseline: pairAccuracy is then null).
 */
export async function runDuplicatesTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const own = privateLabels<DuplicatesEvalFixture>("duplicates.json")?.pairs ?? [];
  const pairs = [
    ...fixture<DuplicatesEvalFixture>("ai-duplicates-eval.json").pairs,
    ...own.map((p) => ({ ...p, id: `own-${p.id}` })),
  ].slice(0, limit);
  const engines = await openEngines(userId, { llm: true });
  const latenciesMs: number[] = [];
  const misses: string[] = [];
  let wrongMergesRules = 0;
  let wrongMerges = 0;
  let lostMerges = 0;
  let answered = 0;
  let right = 0;
  const bins: Array<{ p: number; label: boolean }> = [];

  for (const pair of pairs) {
    const index = buildDuplicateIndex([subjectOf("b", pair.b)]);
    const tier = findDuplicateCandidatesIndexed(index, { fullName: pair.a.fullName, email: pair.a.email, company: pair.a.company, title: pair.a.title })[0];
    const rulesMerge = Boolean(tier && tier.confidence >= DUPLICATE_MERGE_CONFIDENCE);
    const [answer] = await timed(latenciesMs, () =>
      samePersonProbabilities(engines, [[personCard(pair.a), personCard(pair.b)]], { engines: ["jev", "llm"], budgetMs: 20_000 })
    );
    const p = answer && answer.engine !== "rules" ? answer.answer.probability : null;
    const vetoed = answer?.engine === "jev" && p !== null && p <= DUPLICATE_TUNING.jev.rejectAtOrBelow;
    const merges = rulesMerge && !vetoed;
    if (rulesMerge && !pair.same) wrongMergesRules += 1;
    if (merges && !pair.same) wrongMerges += 1;
    if (rulesMerge && pair.same && vetoed) lostMerges += 1;
    if (p !== null) {
      answered += 1;
      if (p >= 0.5 === pair.same) right += 1;
      bins.push({ p, label: pair.same });
    }
    const bad = (merges && !pair.same) || (rulesMerge && pair.same && vetoed) || (p !== null && p >= 0.5 !== pair.same);
    if (bad) misses.push(pair.id);
    log(`  ${bad ? "MISS" : "ok  "} duplicates/${pair.id} [${answer?.engine ?? "rules"}] same=${pair.same} rules=${tier ? tier.confidence.toFixed(2) : "—"}${p === null ? "" : ` P=${p.toFixed(2)}`}${vetoed ? " VETO" : ""}`);
  }

  return {
    cases: pairs.length,
    misses,
    latenciesMs,
    metrics: {
      wrongMergesRules,
      wrongMerges,
      lostMerges,
      pairAccuracy: answered ? right / answered : null,
    },
    ...(bins.length ? { calibration: { "duplicates.same_person": calibrationBins(bins) } } : {}),
  };
}

/* ------------------------------------------------------------------------ mentions --- */

/**
 * Which contact a name in a note means (decisions/capture.ts), through the production path:
 * the rules (`resolveMentions`) and then `decideMentions` over the candidates as contacts.
 *  - outcomeAccuracy: what would be saved (a link, or none) against the label;
 *  - wrongLinks: links to the wrong contact, or where the label says none;
 *  - pickAccuracy: the engine's raw pick on the AMBIGUOUS cases — what an `act` threshold
 *    would let it link; reported so that threshold can be judged, not used today.
 */
export async function runMentionsTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const own = privateLabels<MentionsEvalFixture>("mentions.json")?.cases ?? [];
  const cases = [
    ...fixture<MentionsEvalFixture>("ai-mentions-eval.json").cases,
    ...own.map((c) => ({ ...c, id: `own-${c.id}` })),
  ].slice(0, limit);
  const engines = await openEngines(userId, { llm: true });
  const latenciesMs: number[] = [];
  const misses: string[] = [];
  let outcomeRight = 0;
  let wrongLinks = 0;
  let picks = 0;
  let picksRight = 0;
  // Jev's confidence in its pick against whether the pick was right — the bins an `act`
  // threshold for linking ambiguous mentions would be read off.
  const pickBins: Array<{ p: number; label: boolean }> = [];

  for (const c of cases) {
    const subjects = c.candidates.map((card, i) => subjectOf(`c${i}`, card));
    const ruled = resolveMentions(subjects, [{ name: c.mention, context: c.sentence, nearPerson: c.nearPerson ?? null }]);
    const decided = await timed(latenciesMs, () =>
      decideMentions(engines, { ...ruled, subjects, corpus: c.sentence })
    );
    const linked = decided.resolved[0]?.contactId ?? null;
    const outcome = linked === null ? "none" : Number(linked.slice(1));
    if (outcome === c.expect) outcomeRight += 1;
    else if (outcome !== "none") wrongLinks += 1;

    // The engine's raw pick on the ambiguous ones, for judging an `act` threshold later.
    let pick: number | "none" | null = null;
    if (c.candidates.length > 1) {
      const r = await whichContact(engines, { text: c.mention, context: c.sentence, nearPerson: c.nearPerson ?? null }, c.candidates, c.sentence);
      if (r) {
        pick = r.choice;
        picks += 1;
        if (r.choice === c.expect) picksRight += 1;
        if (r.engine === "jev") pickBins.push({ p: r.p, label: r.choice === c.expect });
      }
    }
    const wrong = outcome !== c.expect;
    if (wrong) misses.push(c.id);
    log(`  ${wrong ? "MISS" : "ok  "} mentions/${c.id} → ${outcome} (want ${c.expect})${pick === null ? "" : ` pick ${pick}`}`);
  }

  return {
    cases: cases.length,
    misses,
    latenciesMs,
    metrics: {
      outcomeAccuracy: cases.length ? outcomeRight / cases.length : null,
      wrongLinks,
      pickAccuracy: picks ? picksRight / picks : null,
    },
    ...(pickBins.length ? { calibration: { "mentions.resolve": calibrationBins(pickBins) } } : {}),
  };
}

/* ------------------------------------------------------------------------ calendar --- */

/**
 * Which calendar events become contacts and logged meetings (decisions/calendar.ts), through
 * `decideCalendarEvents` — the rules, then Jev's veto. Also Jev's raw read on EVERY event
 * (touch = P(one_on_one) + P(networking)), for the bins a future `act` would be read off.
 */
export async function runCalendarTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const fx = fixture<CalendarEvalFixture>("ai-calendar-eval.json");
  const cases = fx.events.slice(0, limit);
  const engines = await openEngines(userId);
  const start = new Date("2026-08-04T15:00:00Z");
  const latenciesMs: number[] = [];
  const misses: string[] = [];
  let right = 0;
  let falseKeeps = 0;
  let lostKeeps = 0;
  let rulesRight = 0;
  const bins: Array<{ p: number; label: boolean }> = [];

  const events: ParsedCalendarEvent[] = cases.map((e) => ({
    uid: e.id,
    summary: e.summary,
    description: e.description,
    location: e.location,
    start,
    end: new Date(start.getTime() + e.minutes * 60_000),
    attendees: e.attendees,
    organizer: e.organizer ?? null,
    selfResponse: e.selfResponse ?? null,
  }));
  const { decided } = await timed(latenciesMs, () => decideCalendarEvents(engines, events, [fx.self]));
  const raw = engines.jev
    ? await decideEach({ jev: engines.jev, llm: null }, { engines: ["jev"], budgetMs: 30_000 }, {
        operation: "calendar.kind",
        items: events.map((e) => calendarEventState(e, [fx.self])),
        chunkSize: 6,
        concurrency: 3,
        state: (chunk) => ({ events: Object.fromEntries(chunk.map(({ key, item }) => [key, item])) }),
        question: (key) => ({ ...calendarKindQuestion, instructions: `What kind of calendar entry is \`events.${key}\`?` }),
      })
    : [];

  cases.forEach((c, i) => {
    const keep = decided[i].classification.keep;
    const rulesKeep = classifyCalendarEvent(events[i], [fx.self]).keep;
    if (rulesKeep === c.keep) rulesRight += 1;
    if (keep === c.keep) right += 1;
    else if (keep) falseKeeps += 1;
    else lostKeeps += 1;
    const r = raw[i];
    const touch = r && r.engine === "jev" ? (r.answer.probabilities.one_on_one ?? 0) + (r.answer.probabilities.networking ?? 0) : null;
    if (touch !== null) bins.push({ p: Math.min(1, touch), label: c.keep });
    if (keep !== c.keep) misses.push(c.id);
    log(`  ${keep === c.keep ? "ok  " : "MISS"} calendar/${c.id} keep=${keep} (rules ${rulesKeep}, want ${c.keep})${touch === null ? "" : ` touch=${touch.toFixed(2)}`} [${decided[i].by}]`);
  });

  return {
    cases: cases.length,
    misses,
    latenciesMs,
    metrics: {
      keepAccuracy: cases.length ? right / cases.length : null,
      rulesKeepAccuracy: cases.length ? rulesRight / cases.length : null,
      falseKeeps,
      lostKeeps,
    },
    ...(bins.length ? { calibration: { "calendar.kind": calibrationBins(bins) } } : {}),
  };
}

/* ------------------------------------------------------------------ capture checks --- */

/**
 * The capture checks (decisions/capture.ts `decideCaptureChecks`) on their own fixture:
 * referral overrides, tag mapping, and — measured raw, because it ships disabled — presence.
 */
export async function runCaptureChecksTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const fx = fixture<CaptureChecksEvalFixture>("ai-capture-checks-eval.json");
  const engines = await openEngines(userId);
  const latenciesMs: number[] = [];
  const misses: string[] = [];
  const person = (tags: string[], opportunities: BulkNotePersonPreview["opportunities"]) =>
    ({ parsed: { name: "x", tags }, opportunities }) as unknown as BulkNotePersonPreview;

  // Referral: the language test decides; with Jev, a confident "no" reverts it.
  let refRight = 0;
  let wrongReferrals = 0;
  for (const c of fx.referrals.slice(0, limit)) {
    const rules = looksLikeReferral(c.label, c.sentence);
    const item = person([], [
      { kind: rules ? "referral" : "other", label: c.label, direction: null, sourceExcerpt: c.sentence, rawDatePhrase: null, confidenceScore: 50, dueDateIso: null, ...(rules ? { overriddenKind: "other" as const } : {}) },
    ]);
    await timed(latenciesMs, () => decideCaptureChecks(engines, { items: [item], corpus: c.sentence, existingTags: [] }));
    const said = item.opportunities[0].kind === "referral";
    if (said === c.referral) refRight += 1;
    else if (said) wrongReferrals += 1;
    if (said !== c.referral) misses.push(c.id);
    log(`  ${said === c.referral ? "ok  " : "MISS"} capture-checks/${c.id} referral=${said} (rules ${rules}, want ${c.referral})`);
  }

  // Tags: exact (case-insensitive) match is the rule; Jev maps near-synonyms.
  let tagRight = 0;
  for (const c of fx.tags.slice(0, limit)) {
    const item = person([c.proposed], []);
    await decideCaptureChecks(engines, { items: [item], corpus: "", existingTags: c.existing });
    const written = item.parsed.tags?.[0] ?? c.proposed;
    const got = c.existing.includes(written) ? written : "keep_new";
    const exact = c.existing.find((t) => t.toLowerCase() === c.proposed.toLowerCase());
    const final = exact ?? got;
    if (final === c.expect) tagRight += 1;
    else misses.push(c.id);
    log(`  ${final === c.expect ? "ok  " : "MISS"} capture-checks/${c.id} "${c.proposed}" → ${final} (want ${c.expect})`);
  }

  // Presence, raw (it acts only when `presenceAct` is set): Jev's 3-way read per name.
  let presRight = 0;
  let presAsked = 0;
  let inventedCaught = 0;
  let invented = 0;
  for (const c of fx.presence.slice(0, limit)) {
    const names = Object.keys(c.people);
    const keys = names.map((_, i) => `c${String(i + 1).padStart(2, "0")}`);
    const r = engines.jev
      ? await decide({ jev: engines.jev, llm: null }, { engines: ["jev"], budgetMs: 10_000 }, {
          operation: "capture.checks",
          state: { note: c.note, people: Object.fromEntries(names.map((n, i) => [keys[i], n])) },
          questions: Object.fromEntries(keys.map((k) => [k, presenceQuestion(k)])),
        })
      : null;
    names.forEach((name, i) => {
      const want = c.people[name];
      // The rule fallback: a name none of whose words appear in the note is invented.
      const ruleInvented = !name.toLowerCase().split(/\s+/).some((w) => c.note.toLowerCase().includes(w));
      if (want === "not_in_note") {
        invented += 1;
        if (r?.engine === "jev" ? r.answers[keys[i]].choice === "not_in_note" : ruleInvented) inventedCaught += 1;
      }
      if (r?.engine === "jev") {
        presAsked += 1;
        if (r.answers[keys[i]].choice === want) presRight += 1;
      }
    });
    log(`  ok   capture-checks/${c.id} presence ${r?.engine === "jev" ? names.map((n, i) => `${n}=${r.answers[keys[i]].choice}`).join(", ") : "(rules)"}`);
  }

  return {
    cases: fx.referrals.length + fx.tags.length + fx.presence.length,
    misses,
    latenciesMs,
    metrics: {
      referralAccuracy: fx.referrals.length ? refRight / Math.min(fx.referrals.length, limit ?? Infinity) : null,
      wrongReferrals,
      tagAccuracy: fx.tags.length ? tagRight / Math.min(fx.tags.length, limit ?? Infinity) : null,
      presenceAccuracy: presAsked ? presRight / presAsked : null,
      inventedRecall: invented ? inventedCaught / invented : null,
      presenceAct: CAPTURE_CHECK_TUNING.presenceAct,
    },
  };
}

/* ----------------------------------------------------------------------- skip-gates --- */

/**
 * The five skip-gates (decisions/gates.ts): a Jev yes/no in front of a chat-model call that
 * usually finds nothing. Every case carries what the gate SHOULD say, and the two numbers
 * that matter pull against each other:
 *
 *  - `wrongSkips` — a call skipped that had something to find. Gated at zero: the output is
 *    simply missing afterwards, and nothing downstream notices.
 *  - `savedShare` — of the cases with nothing to find, how many were skipped. This is the
 *    whole point of the gate; at zero it costs a decision call and saves nothing.
 *
 * Also prints, per gate, the highest threshold that still makes no wrong skip on this
 * fixture — the number `SKIP_GATE_TUNING.skipAtOrBelow` should be tuned toward, with room
 * left for Jev's run-to-run drift. Without `--decisions jev` nothing is skipped, which is
 * exactly what the app does without a key, so the run is a (trivially perfect) baseline.
 */
export async function runSkipGatesTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const fx = fixture<SkipGatesEvalFixture>("ai-skip-gates-eval.json");
  // With --labels-dir, the account's own past work-history checks join the synthetic cases.
  const own = privateLabels<SkipGatesEvalFixture>("work-history-recheck.json")?.cases ?? [];
  const engines = await openEngines(userId);
  const cases = [...fx.cases, ...own].slice(0, limit);
  const latenciesMs: number[] = [];
  const misses: string[] = [];
  const bins: Array<{ p: number; label: boolean }> = [];

  let wrongSkips = 0;
  let right = 0;
  let saveable = 0;
  let saved = 0;
  /** Per gate: the lowest probability seen on a case that must NOT be skipped. */
  const ceiling: Record<string, number> = {};
  const perGate: Record<string, { right: number; n: number }> = {};

  for (const c of cases) {
    const p = await timed(latenciesMs, () => gateProbability(engines, c.gate, c.state));
    const at = SKIP_GATE_TUNING.skipAtOrBelow[c.gate];
    // What the app would do: an off gate never skips, however sure the answer is.
    const skipped = p !== null && at !== null && p <= at;
    if (p !== null) bins.push({ p, label: !c.skip });
    if (!c.skip && p !== null) ceiling[c.gate] = Math.min(ceiling[c.gate] ?? 1, p);
    if (c.skip) {
      saveable += 1;
      if (skipped) saved += 1;
    } else if (skipped) {
      wrongSkips += 1;
    }
    const ok = skipped === c.skip;
    if (ok) right += 1;
    else misses.push(c.id);
    const g = (perGate[c.gate] ??= { right: 0, n: 0 });
    g.n += 1;
    if (ok) g.right += 1;
    log(
      `  ${ok ? "ok  " : "MISS"} skip-gates/${c.id} skip=${skipped} (want ${c.skip})` +
        `${p === null ? " [rules: nothing skipped]" : ` p(something)=${p.toFixed(2)}`}`
    );
  }

  for (const [g, v] of Object.entries(perGate)) {
    // The headroom on this fixture. A threshold at or just under it skips everything it
    // safely can; the shipped value sits below, for drift.
    const safe = ceiling[g];
    log(
      `  --   ${g}: ${v.right}/${v.n} correct, shipped threshold ${SKIP_GATE_TUNING.skipAtOrBelow[g as GateName] ?? "off"}` +
        `${safe === undefined ? "" : `, no wrong skip below ${safe.toFixed(2)}`}`
    );
  }

  return {
    cases: cases.length,
    misses,
    latenciesMs,
    metrics: {
      gateAccuracy: cases.length ? right / cases.length : null,
      wrongSkips,
      savedShare: saveable ? saved / saveable : null,
    },
    ...(bins.length ? { calibration: { "skip-gates": calibrationBins(bins) } } : {}),
  };
}

/* -------------------------------------------------------------------- chat routing --- */

/** Companies whose names are also ordinary words — the roster traps — plus two plain ones. */
const ROUTING_COMPANIES = ["Stripe", "Ramp", "Notion", "Square", "Block", "Figma"];

/**
 * How chat questions are routed (decisions/chat-route.ts), end to end through the same
 * parse the chat path makes: the question shape (and the person or time window it names),
 * depth, attention and recruiters. Without an LLM key every case gets the one-pass default,
 * and the shape metrics measure that floor.
 * Rosters go through `findOrgRosters` over a few seeded contacts, then the roster gate
 * (Jev with `--decisions jev`, otherwise as matched). No chat answer is generated.
 */
export async function runChatRoutingTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const routing = fixture<ChatRoutingEvalFixture>("ai-chat-routing-eval.json");
  const cases = routing.cases.slice(0, limit);
  const db = await getDb();
  await db.delete(contacts).where(eq(contacts.userId, userId));
  for (const [i, company] of ROUTING_COMPANIES.entries()) {
    await db.insert(contacts).values([
      { userId, fullName: `Routing Person ${i}a`, company, title: "Engineer" },
      { userId, fullName: `Routing Person ${i}b`, company, title: "Product Manager" },
    ]);
  }
  const decider = await openDecider(userId);
  const latenciesMs: number[] = [];
  const misses: string[] = [];
  let depthOk = 0;
  let tpR = 0;
  let fpR = 0;
  let fnR = 0;
  let attOk = 0;
  let tpA = 0;
  let fpA = 0;
  let recOk = 0;
  let calOk = 0;
  let tpC = 0;
  let fpC = 0;
  let availOk = 0;
  let rosterCases = 0;
  let rosterOk = 0;
  let shapeOk = 0;
  let personCases = 0;
  let personOk = 0;
  let timeCases = 0;
  let timeOk = 0;
  const engines = new Map<string, number>();

  for (const c of cases) {
    const priorTurns = c.priorTurns ?? [];
    const parsed = await timed(latenciesMs, () =>
      understandQuery(userId, c.question, [], undefined, { today: routing.today, priorTurns })
    );
    const route = routeFromParsed(parsed, c.question);
    engines.set(route.engine, (engines.get(route.engine) ?? 0) + 1);
    const matched = await findOrgRosters(userId, c.question).catch(() => []);
    const { rosters } = await gateRosters(decider, c.question, matched);

    const research = route.depth.depth === "research";
    const wantResearch = c.expect.depth === "research";
    if (research === wantResearch) depthOk += 1;
    if (research && wantResearch) tpR += 1;
    else if (research && !wantResearch) fpR += 1;
    else if (!research && wantResearch) fnR += 1;
    if (route.attention === c.expect.attention) attOk += 1;
    if (route.attention && c.expect.attention) tpA += 1;
    if (route.attention && !c.expect.attention) fpA += 1;
    if (route.recruiters === c.expect.recruiters) recOk += 1;
    const wantCalendar = c.expect.calendar ?? false;
    if (route.calendar === wantCalendar) calOk += 1;
    if (route.calendar && wantCalendar) tpC += 1;
    if (route.calendar && !wantCalendar) fpC += 1;
    if (route.availability === (c.expect.availability ?? false)) availOk += 1;

    const got = rosters.map((r) => r.name).sort().join(",");
    const want = [...c.expect.roster].sort().join(",");
    const rosterCase = matched.length > 0 || c.expect.roster.length > 0;
    if (rosterCase) {
      rosterCases += 1;
      if (got === want) rosterOk += 1;
    }

    const shapes = ([] as string[]).concat(c.expect.shape);
    const shapeRight = shapes.includes(route.shape);
    if (shapeRight) shapeOk += 1;
    const personRight = c.expect.person
      ? (parsed.person ?? "").toLowerCase().includes(c.expect.person.toLowerCase())
      : true;
    if (c.expect.person) {
      personCases += 1;
      if (personRight) personOk += 1;
    }
    const timeRight = c.expect.time ? parsed.time?.mode === c.expect.time : true;
    if (c.expect.time) {
      timeCases += 1;
      if (timeRight) timeOk += 1;
    }

    const wrong: string[] = [];
    if (!shapeRight) wrong.push(`shape ${route.shape}`);
    if (!personRight) wrong.push(`person ${parsed.person ?? "-"}`);
    if (!timeRight) wrong.push(`time ${parsed.time?.mode ?? "-"}`);
    if (research !== wantResearch) wrong.push(`depth ${route.depth.depth} (${route.depth.reason})`);
    if (route.attention !== c.expect.attention) wrong.push(`attention ${route.attention}`);
    if (route.recruiters !== c.expect.recruiters) wrong.push(`recruiters ${route.recruiters}`);
    if (route.calendar !== wantCalendar) wrong.push(`calendar ${route.calendar}`);
    if (route.availability !== (c.expect.availability ?? false)) wrong.push(`availability ${route.availability}`);
    if (rosterCase && got !== want) wrong.push(`roster [${got}]`);
    if (wrong.length) misses.push(c.id);
    log(`  ${wrong.length ? "MISS" : "ok  "} routing/${c.id} [${route.engine}]${wrong.length ? ` — ${wrong.join("; ")}` : ""}`);
  }
  await db.delete(contacts).where(eq(contacts.userId, userId));
  log(`  engines: ${[...engines].map(([k, v]) => `${k} ${v}`).join(", ")}`);

  const attPositives = cases.filter((c) => c.expect.attention).length;
  const calPositives = cases.filter((c) => c.expect.calendar).length;
  return {
    cases: cases.length,
    misses,
    latenciesMs,
    metrics: {
      depthAccuracy: cases.length ? depthOk / cases.length : null,
      researchPrecision: tpR + fpR === 0 ? null : tpR / (tpR + fpR),
      researchRecall: tpR + fnR === 0 ? null : tpR / (tpR + fnR),
      attentionAccuracy: cases.length ? attOk / cases.length : null,
      attentionPrecision: tpA + fpA === 0 ? null : tpA / (tpA + fpA),
      attentionRecall: attPositives ? tpA / attPositives : null,
      recruiterAccuracy: cases.length ? recOk / cases.length : null,
      rosterAccuracy: rosterCases ? rosterOk / rosterCases : null,
      shapeAccuracy: cases.length ? shapeOk / cases.length : null,
      personAccuracy: personCases ? personOk / personCases : null,
      timeAccuracy: timeCases ? timeOk / timeCases : null,
      calendarAccuracy: cases.length ? calOk / cases.length : null,
      calendarPrecision: tpC + fpC === 0 ? null : tpC / (tpC + fpC),
      calendarRecall: calPositives ? tpC / calPositives : null,
      availabilityAccuracy: cases.length ? availOk / cases.length : null,
    },
  };
}

/* ------------------------------------------------------------------ recruiter gate --- */

/**
 * The gate alone, on the full messages the LLM would read: which senders it settles without
 * an LLM call, and whether any of them was a real recruiter. The `recruiter` task measures
 * the same gate end to end with the LLM behind it; this one needs no LLM key, so the safety
 * question — does it ever rule out a recruiter? — can be answered on a TypeSafe key alone.
 * Without a decider it rules nobody out, and its metrics are null.
 */
export async function runRecruiterGateTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const cases = fixture<RecruiterEvalFixture>("ai-recruiter-eval.json").cases.slice(0, limit);
  const jev = await recordingDecider(userId);
  const latenciesMs: number[] = [];
  const misses: string[] = [];
  const pairs: Array<{ p: number; label: boolean }> = [];
  let ruledOut = 0;
  let wrong = 0;
  let negativesRuledOut = 0;
  const negatives = cases.filter((c) => !c.expect.isRecruiter).length;

  for (const c of cases) {
    if (!jev) break;
    const seen = jev.seen.get("recruiter.gate")?.length ?? 0;
    const out = await timed(latenciesMs, () =>
      rulesOutRecruiter(jev.decider, {
        senderName: c.senderName,
        senderEmail: c.senderEmail,
        firmGuess: c.firmGuess,
        messages: c.messages.map((m) => ({ subject: m.subject, snippet: m.body.slice(0, 120), body: m.body, internalDate: Date.parse(m.date) })),
      })
    );
    const p = yesProbability(jev.seen.get("recruiter.gate")?.[seen]);
    if (p !== undefined) pairs.push({ p, label: c.expect.isRecruiter });
    if (out) {
      ruledOut += 1;
      if (c.expect.isRecruiter) wrong += 1;
      else negativesRuledOut += 1;
    }
    const bad = out && c.expect.isRecruiter;
    if (bad) misses.push(c.id);
    log(`  ${bad ? "MISS" : "ok  "} gate/${c.id} (${c.kind}) — ${out ? "ruled out" : "to the LLM"}${p === undefined ? "" : ` (P=${p.toFixed(2)})`}`);
  }

  return {
    cases: cases.length,
    misses,
    latenciesMs,
    metrics: {
      // The LLM calls it saves, as a share of all senders.
      gateSkipped: jev && cases.length ? ruledOut / cases.length : null,
      // …and as a share of the senders that were not recruiters: the most it could save.
      negativesRuledOut: jev && negatives ? negativesRuledOut / negatives : null,
      // Real recruiters it ruled out. Must be 0.
      gateWrongSkips: jev ? wrong : null,
    },
    ...(jev ? { calibration: { "recruiter.gate": calibrationBins(pairs) } } : {}),
  };
}

/* -------------------------------------------------------------- recruiter prefilter --- */

/** Roughly what Gmail and Graph hand back as a snippet: the opening of the body. */
const SNIPPET_CHARS = 200;

/**
 * The scan's DISCOVERY step on the recruiter fixture: which senders become candidates at all,
 * judged from the From line, subject and snippet — the only things discovery has. Without a
 * decider this measures the keyword prefilter alone (the baseline); with `--decisions jev` it
 * measures keywords plus Jev, through the same `admitRecruiterCandidates` the runners call.
 * A sender it drops is never looked at again, so recall is the number that matters.
 */
export async function runRecruiterPrefilterTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const cases = fixture<RecruiterEvalFixture>("ai-recruiter-eval.json").cases.slice(0, limit);
  const jev = await recordingDecider(userId);
  const latenciesMs: number[] = [];
  const misses: string[] = [];
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let keywordTp = 0;
  const pairs: Array<{ p: number; label: boolean }> = [];

  for (const c of cases) {
    const first = c.messages[0];
    const line = {
      id: c.id,
      from: `${c.senderName} <${c.senderEmail}>`,
      subject: first?.subject ?? "",
      snippet: (first?.body ?? "").replace(/\s+/g, " ").slice(0, SNIPPET_CHARS),
    };
    const seen = jev?.seen.get("recruiter.prefilter")?.length ?? 0;
    const admitted = await timed(latenciesMs, () =>
      admitRecruiterCandidates([line], jev?.decider ?? null, { alreadyCandidate: () => false })
    );
    const p = yesProbability(jev?.seen.get("recruiter.prefilter")?.[seen]);
    if (p !== undefined) pairs.push({ p, label: c.expect.isRecruiter });

    const said = admitted.has(c.id);
    const want = c.expect.isRecruiter;
    if (looksLikeRecruiter(line) && want) keywordTp += 1;
    if (said && want) tp += 1;
    else if (said && !want) fp += 1;
    else if (!said && want) fn += 1;
    const missed = said !== want;
    if (missed) misses.push(c.id);
    log(`  ${missed ? "MISS" : "ok  "} prefilter/${c.id} (${c.kind}) — ${said ? "admitted" : "dropped"}${p === undefined ? "" : ` (P=${p.toFixed(2)})`}`);
  }

  const positives = tp + fn;
  return {
    cases: cases.length,
    misses,
    latenciesMs,
    metrics: {
      recall: positives === 0 ? null : tp / positives,
      precision: tp + fp === 0 ? null : tp / (tp + fp),
      // The keywords alone, on the same text — the number Jev is there to beat.
      keywordRecall: positives === 0 ? null : keywordTp / positives,
    },
    ...(jev ? { calibration: { "recruiter.prefilter": calibrationBins(pairs) } } : {}),
  };
}

/* ---------------------------------------------------------------------- extension ----- */

const field = (value: string | null) =>
  value ? { value, source: "eval", confidence: "medium" as const } : null;

export async function runExtensionTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const cases = fixture<ExtensionEvalFixture>("ai-extension-eval.json").cases.slice(0, limit);
  const fields = tally();
  const nulls = tally();
  let forbiddenHits = 0;
  const misses: string[] = [];
  const latenciesMs: number[] = [];

  for (const c of cases) {
    const page: PageContext = {
      schemaVersion: 1,
      site: "linkedin",
      adapterVersion: "eval",
      kind: "person",
      url: `https://www.linkedin.com/in/${c.id}/`,
      sourceUrl: `https://www.linkedin.com/in/${c.id}/`,
      capturedAt: new Date().toISOString(),
      identity: {
        name: field(c.identityName),
        headline: null,
        title: null,
        company: null,
        location: null,
        school: null,
        email: null,
        handle: field(c.id),
        profileUrl: field(`https://www.linkedin.com/in/${c.id}/`),
        photoUrl: null,
      },
      text: { blob: c.pageText, truncated: false, charCount: c.pageText.length, fromSelection: false },
      warnings: [],
    };
    try {
      const parsed = await timed(latenciesMs, () => parseProfileFields(userId, page));
      if (parsed.degraded) throw new Error(`degraded: ${parsed.degradedReason ?? "unknown"}`);
      let missed = false;
      const pairs: Array<[string | undefined, string | null]> = [
        [c.expect.fullName, parsed.fullName],
        [c.expect.title, parsed.title],
        [c.expect.company, parsed.company],
        [c.expect.location, parsed.location],
        [c.expect.school, parsed.school],
      ];
      for (const [want, got] of pairs) {
        if (!want) continue;
        const ok = sameField(want, got);
        count(fields, ok);
        missed ||= !ok;
      }
      for (const key of c.expect.mustBeNull ?? []) {
        const ok = !parsed[key];
        count(nulls, ok);
        missed ||= !ok;
      }
      const blob = JSON.stringify(parsed);
      for (const word of c.expect.forbidden ?? []) {
        if (mentions(blob, word)) {
          forbiddenHits += 1;
          missed = true;
        }
      }
      if (missed) misses.push(c.id);
      log(`  ${missed ? "MISS" : "ok  "} extension/${c.id}`);
    } catch (err) {
      misses.push(c.id);
      count(fields, false);
      log(`  FAIL extension/${c.id} — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    cases: cases.length,
    misses,
    latenciesMs,
    metrics: { fieldAccuracy: rate(fields), nullAccuracy: rate(nulls), forbiddenHits },
  };
}

/* ---------------------------------------------------------------------------- ocr ----- */

/**
 * A photographed notebook page, drawn from the fixture's lines. Handwriting uses the macOS
 * handwriting faces, so on a machine without them it degrades to print — the report prints
 * which font rendered, and a baseline and candidate always render on the same machine.
 */
async function renderNotePage(lines: string[], style: "print" | "hand"): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  const font = style === "hand" ? "Bradley Hand, Noteworthy, Marker Felt, cursive" : "Helvetica, Arial, sans-serif";
  const lineHeight = style === "hand" ? 72 : 60;
  const width = 1400;
  const height = 140 + lines.length * lineHeight;
  const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const text = lines
    .map(
      (line, i) =>
        // A little drift per line, the way a hand never writes on the rule.
        `<text x="${90 + ((i * 7) % 13)}" y="${110 + i * lineHeight}" transform="rotate(${style === "hand" ? ((i % 3) - 1) * 0.6 : 0} 700 ${110 + i * lineHeight})">${escape(line)}</text>`
    )
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="#fbf8ef"/>
    ${lines.map((_, i) => `<line x1="60" x2="${width - 60}" y1="${122 + i * lineHeight}" y2="${122 + i * lineHeight}" stroke="#c9d6e8" stroke-width="2"/>`).join("")}
    <g font-family="${font}" font-size="${style === "hand" ? 46 : 40}" fill="#1f2a44">${text}</g>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 82 }).toBuffer();
}

export async function runOcrTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const cases = fixture<OcrEvalFixture>("ai-ocr-eval.json").cases.slice(0, limit);
  const names = tally();
  const cers: number[] = [];
  const misses: string[] = [];
  const latenciesMs: number[] = [];

  for (const c of cases) {
    try {
      const image = await renderNotePage(c.lines, c.style);
      const [page] = await timed(latenciesMs, () =>
        transcribeImagePages(userId, [{ mimeType: "image/jpeg", base64: image.toString("base64") }])
      );
      if (!page?.ok) throw new Error(`page not read: ${page?.error ?? "no result"}`);
      const text = page.text;
      const cer = characterErrorRate(c.lines.join("\n"), text);
      cers.push(cer);
      let missed = false;
      for (const name of c.names) {
        const ok = mentions(text, name);
        count(names, ok);
        missed ||= !ok;
      }
      if (missed) misses.push(c.id);
      log(`  ${missed ? "MISS" : "ok  "} ocr/${c.id} (${c.style}) — CER ${(cer * 100).toFixed(1)}%`);
    } catch (err) {
      misses.push(c.id);
      for (let i = 0; i < c.names.length; i++) count(names, false);
      log(`  FAIL ocr/${c.id} — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { cases: cases.length, misses, latenciesMs, metrics: { nameRecall: rate(names), cer: mean(cers) } };
}

/* --------------------------------------------------------------------- transcribe ----- */

/** Speaks the script with macOS `say` as 16 kHz mono WAV — the recorder's own format. */
function speak(script: string): Buffer | null {
  const dir = mkdtempSync(join(tmpdir(), "orbit-eval-say-"));
  const file = join(dir, "memo.wav");
  try {
    execFileSync("say", ["-o", file, "--file-format=WAVE", "--data-format=LEI16@16000", script], {
      stdio: "ignore",
    });
    return readFileSync(file);
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Scores Deepgram directly against the same audio, independent of whatever engine this run's
 * chosen AI provider would resolve to.
 *
 * Deepgram is not an `AiProvider` the way Gemini/OpenAI/Anthropic are — it is Orbit's own
 * hosted key (`src/lib/deepgram.ts`), not something a synthetic user's BYOK settings select —
 * so it does not fit the harness's per-`--provider` run and is instead always measured
 * alongside whichever provider the run is scoring, the same way production always tries
 * Deepgram first (`transcribeAudioWithAI`). Called with the real `transcribeFile`, not
 * through that gate, so it is scored even on a run whose chosen provider has quota left and
 * would otherwise never let the fallback chain reach Whisper or Gemini to compare against.
 */
async function scoreDeepgram(
  c: TranscribeEvalFixture["cases"][number],
  audio: Buffer,
  vocabulary: readonly string[],
  names: ReturnType<typeof tally>,
  wers: number[],
  log: RunOpts["log"],
): Promise<void> {
  try {
    const result = await transcribeDeepgramFile({ bytes: audio, mimeType: "audio/wav" }, { keyterms: vocabulary });
    const wer = wordErrorRate(c.script, result.text);
    wers.push(wer);
    let missed = false;
    for (const name of c.names) {
      const ok = mentions(result.text, name);
      count(names, ok);
      missed ||= !ok;
    }
    log(`  ${missed ? "MISS" : "ok  "} transcribe/${c.id} (deepgram) — WER ${(wer * 100).toFixed(1)}%`);
  } catch (err) {
    for (let i = 0; i < c.names.length; i++) count(names, false);
    log(`  FAIL transcribe/${c.id} (deepgram) — ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function runTranscribeTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const cases = fixture<TranscribeEvalFixture>("ai-transcribe-eval.json").cases.slice(0, limit);

  // Keyterm boosting — the whole point of the metric below — only fires when the names are
  // already in the user's network (`loadNetworkVocabulary` reads `contacts`). Seed them here,
  // cleared first so a `--runs 2+` invocation does not pile up duplicate rows across runs.
  const db = await getDb();
  await db.delete(contacts).where(eq(contacts.userId, userId));
  for (const c of cases) {
    for (const name of c.names) {
      await db.insert(contacts).values({ userId, fullName: name });
    }
  }
  const vocabulary = await loadNetworkVocabulary(userId);

  const names = tally();
  const wers: number[] = [];
  const misses: string[] = [];
  const latenciesMs: number[] = [];

  const deepgramAvailable = deepgramConfigured();
  const deepgramNames = tally();
  const deepgramWers: number[] = [];
  if (!deepgramAvailable) {
    log("  skip deepgram — DEEPGRAM_API_KEY not set for this run (ORBIT_EVAL_DEEPGRAM_KEY or --keys-from)");
  }

  // `transcribeAudioWithAI` tries Deepgram FIRST in production (`deepgramEnabled()`), so with
  // a real `DEEPGRAM_API_KEY` set for this process, the "existing engine" call below would
  // silently resolve to Deepgram too — never reaching Whisper or Gemini, and making the
  // `--provider` this run is meant to score unmeasurable. The kill switch that exists for
  // exactly this purpose in production (revert every surface to Whisper/Gemini) forces that
  // call down the provider chain instead; `scoreDeepgram` below calls Deepgram directly via
  // `transcribeFile`, which does not consult this switch, so it is unaffected.
  const previousOrbitDeepgram = process.env.ORBIT_DEEPGRAM;
  process.env.ORBIT_DEEPGRAM = "off";
  try {
    for (const c of cases) {
      const audio = speak(c.script);
      if (!audio) {
        log(`  skip transcribe/${c.id} — macOS \`say\` is not available here`);
        continue;
      }
      try {
        const result = await timed(latenciesMs, () =>
          transcribeAudioWithAI(userId, { mimeType: "audio/wav", base64: audio.toString("base64"), filename: "memo.wav" })
        );
        const wer = wordErrorRate(c.script, result.text);
        wers.push(wer);
        let missed = false;
        for (const name of c.names) {
          const ok = mentions(result.text, name);
          count(names, ok);
          missed ||= !ok;
        }
        if (missed) misses.push(c.id);
        log(`  ${missed ? "MISS" : "ok  "} transcribe/${c.id} (${result.engine}) — WER ${(wer * 100).toFixed(1)}%`);
      } catch (err) {
        misses.push(c.id);
        for (let i = 0; i < c.names.length; i++) count(names, false);
        log(`  FAIL transcribe/${c.id} — ${err instanceof Error ? err.message : String(err)}`);
      }

      if (deepgramAvailable) {
        await scoreDeepgram(c, audio, vocabulary, deepgramNames, deepgramWers, log);
      }
    }
  } finally {
    if (previousOrbitDeepgram === undefined) delete process.env.ORBIT_DEEPGRAM;
    else process.env.ORBIT_DEEPGRAM = previousOrbitDeepgram;
  }

  // Clears its own seeded contacts before AND after, the same as `runResearchTask` does for
  // its network: `transcribe` runs before `chat`/`research` in `TASK_NAMES`, and neither of
  // those clears `contacts` before seeding its own, so a stray Kwabena Mensah left behind by
  // this task would sit in the network for every task that runs after it in the same `--task
  // all` invocation.
  await db.delete(contacts).where(eq(contacts.userId, userId));

  return {
    cases: cases.length,
    misses,
    latenciesMs,
    metrics: {
      nameRecall: rate(names),
      wer: mean(wers),
      ...(deepgramAvailable
        ? { deepgramNameRecall: rate(deepgramNames), deepgramWer: mean(deepgramWers) }
        : {}),
    },
  };
}

/* --------------------------------------------------------------------------- chat ----- */

type SearchFixture = { contacts: SearchFixtureContact[] };

/**
 * `--network large` (eval-ai.ts sets this): retrieval has to pick a dozen out of ~320. Off by
 * default — it costs ~300 more embeddings a run, and the baselines were made without it.
 */
const largeNetwork = () => {
  if (process.env.ORBIT_EVAL_NETWORK !== "large") return null;
  const base = fixture<LargeNetworkFixture>("chat-large-network-eval.json");
  if (!["network2","decisions","outlook","horizon"].includes(strategySuite())) return base;
  const extra = fixture<Pick<LargeNetworkFixture,"contacts"|"notes">>("network2-records-eval.json");
  return {...base, contacts:[...base.contacts,...extra.contacts], notes:[...base.notes,...extra.notes]};
};

/**
 * `count` look-alikes from the fixture's pools, the same every run (a fixed-seed PRNG), with
 * one interaction note per third of them so the note search has more than the targets to sift.
 * Throws when a pool value would match a base-network filter: a generated "Stanford" alum
 * would turn chat-02's answer into a guess.
 */
export function generateDistractors(large: LargeNetworkFixture, base: SearchFixtureContact[]) {
  const p = large.pools;
  // Per field, as the filters match: a company filter never reads a location.
  for (const [field, pool] of [["company", p.companies], ["school", p.schools], ["location", p.locations], ["industry", p.industries]] as const) {
    for (const value of pool) {
      const v = value.toLowerCase();
      const hit = base.map((c) => c[field].toLowerCase()).find((b) => v.includes(b) || b.includes(v));
      if (hit) throw new Error(`large-network ${field} "${value}" collides with base-network "${hit}"`);
    }
  }
  let seed = 42;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (xs: string[]) => xs[Math.floor(rand() * xs.length)];
  const names = p.firstNames.flatMap((f) => p.lastNames.map((l) => `${f} ${l}`));
  if (large.distractors > names.length) throw new Error("not enough name combinations for the distractors");
  for (let i = names.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [names[i], names[j]] = [names[j], names[i]];
  }
  const contacts: SearchFixtureContact[] = [];
  const notes: LargeNetworkFixture["notes"] = [];
  for (let i = 0; i < large.distractors; i++) {
    const email = `d${String(i).padStart(3, "0")}@distractor.example`;
    contacts.push({
      email, fullName: names[i], company: pick(p.companies), title: pick(p.titles), school: pick(p.schools),
      industry: pick(p.industries), location: pick(p.locations), notes: pick(p.notes), tags: [],
    });
    if (i % 3 === 0) {
      notes.push({ id: `distractor-${i}`, email, date: `2026-0${1 + (i % 9)}-15`, type: "note", text: pick(p.interactionNotes) });
    }
  }
  return { contacts, notes };
}

/**
 * Seeds `contact-search-eval.json`'s network for the eval user, embeddings included — plus,
 * with `--network large`, the large fixture's targets, their notes and the distractors.
 */
async function seedNetwork(userId: string): Promise<Map<string, { id: string; fullName: string }>> {
  const base = fixture<SearchFixture>("contact-search-eval.json").contacts;
  const large = largeNetwork();
  const extra = large ? generateDistractors(large, base) : null;
  const people = large && extra ? [...base, ...large.contacts, ...extra.contacts] : base;
  const db = await getDb();
  const byEmail = new Map<string, { id: string; fullName: string }>();
  for (const c of people) {
    const [row] = await db
      .insert(contacts)
      .values({
        userId, fullName: c.fullName, company: c.company, title: c.title, school: c.school,
        industry: c.industry, location: c.location, notes: c.notes, email: c.email,
      })
      .returning();
    byEmail.set(c.email, { id: row.id, fullName: c.fullName });
    for (const name of c.tags) {
      let tag = await db.query.tags.findFirst({ where: and(eq(tags.userId, userId), eq(tags.name, name)) });
      if (!tag) [tag] = await db.insert(tags).values({ userId, name }).returning();
      await db.insert(contactTags).values({ contactId: row.id, tagId: tag.id });
    }
  }
  // The semantic arm needs vectors; without an embedding key the chat eval still runs on
  // the lexical arms, and says so.
  await rebuildContactEmbeddingsBatch(userId, [...byEmail.values()].map((c) => c.id)).catch((err) =>
    console.warn(`  (embeddings unavailable: ${err instanceof Error ? err.message : String(err)})`)
  );
  if (large && extra) {
    const ids = new Map([...byEmail].map(([email, c]) => [email, c.id]));
    await seedPassageNotes(userId, { notes: [...large.notes, ...extra.notes], cases: [] }, ids);
    await runEmbeddingBackfill(userId).catch((err) =>
      console.warn(`  (passage embeddings unavailable: ${err instanceof Error ? err.message : String(err)})`)
    );
  }
  return byEmail;
}

export async function runChatTask({ userId, limit, log, strategyOnly }: RunOpts): Promise<TaskResult> {
  const chatFixture = fixture<ChatEvalFixture>("ai-chat-eval.json");
  const large = largeNetwork();
  const strategyAnswers: NonNullable<TaskResult["strategyAnswers"]> = [];
  const historical = strategyOnly && process.argv.includes("--with-history");
  const withdrawal = strategyOnly && large && process.argv.includes("--with-withdrawal");
  const cases: ChatEvalFixture["cases"] = [...chatFixture.cases, ...(large?.cases ?? [])]
    .filter(c => !strategyOnly || c.id.startsWith("strategy-") || c.id.endsWith("-strategy")).slice(0, limit);
  // The large network seeds notes, which deleting contacts between runs does not remove.
  await clearResearchUser(userId);
  const network = await seedNetwork(userId);
  const db = await getDb();
  for (const group of chatFixture.bulk ?? []) {
    await db.insert(contacts).values(
      Array.from({ length: group.count }, (_, i) => ({
        userId,
        fullName: `${group.namePrefix} ${i + 1}`,
        school: group.school,
        company: group.company,
        location: group.location,
      }))
    );
  }
  if (chatFixture.records) await seedChatRecords(userId, network, chatFixture.records);
  if (withdrawal) cases.push({
    id: "strategy-withdrawn", question: "Who can I talk to about getting MTS opportunities at Stripe?",
    mustMention: ["maya@stripe.example"],
  });
  if (historical) {
    const createdAt = new Date("2021-01-01T00:00:00Z");
    const [past] = await db.insert(contacts).values({
      userId, fullName: "Robin Vale", company: "Cedarworks", createdAt, updatedAt: createdAt,
    }).returning();
    await db.update(contacts).set({ company: "Riverglass" }).where(eq(contacts.id, past.id));
    network.set("robin@example.test", past);
    cases.push({
      id: "strategy-historical-employer", question: "Where did Robin Vale work as of 2022-04-01?",
      mustMention: [], mustSay: ["Cedarworks"],
    }, {
      id: "strategy-employer-change", question: "What changed about Robin Vale's employer since 2022?",
      mustMention: [], mustSay: ["Cedarworks", "Riverglass"],
    });
  }
  if (strategyOnly && process.argv.includes("--blind-suite")) {
    if (!historical || !withdrawal) throw Error("The blind suite requires --network large --with-history --with-withdrawal");
    const suite = fixture<ChatEvalFixture>("strategy-" + strategySuite() + "-eval.json").cases;
    const part = process.argv.indexOf("--blind-part");
    const start = part < 0 ? 0 : (Number(process.argv[part+1])-1)*20;
    if (!Number.isInteger(start) || start % 20 || start < 0 || start >= suite.length)
      throw Error("Expected a valid one-based --blind-part");
    cases.splice(0, cases.length, ...suite.slice(start, part < 0 ? undefined : start+20).slice(0,limit));
    const subset = process.argv.indexOf("--blind-cases");
    if (subset >= 0) {
      const ids = new Set(process.argv[subset+1]?.split(",").map(Number));
      const selected = cases.filter(c => ids.has(Number(c.id.split("-")[1])));
      if (!ids.size || selected.length !== ids.size) throw Error("Expected comma-separated blind case numbers from this batch");
      cases.splice(0,cases.length,...selected);
    }
  }
  // EVAL_CHAT_AUTO_APPLY=1: the person's auto-apply setting on, so the write cases also score
  // which changes chat made itself (`@/lib/chat-auto-apply`).
  const autoApplyOn = process.env.EVAL_CHAT_AUTO_APPLY === "1";
  await saveChatAutoApplyFor(userId, autoApplyOn);
  const answered = tally();
  const retrieved = tally();
  const abstainedRight = tally();
  /** Cases with an answer in the records that came back labelled `abstained`. */
  let falseAbstentions = 0;
  /** Write requests that proposed the right change, and questions that proposed none. */
  const proposedRight = tally();
  /** With auto-apply on: auto-tier changes applied, confirm-tier ones left as cards. */
  const autoAppliedRight = tally();
  /** Lookups per answer (read tools only — a proposed change is not a lookup). */
  const lookupsPerCase: number[] = [];
  const listed = tally();
  const counted = tally();
  const resolved = tally();
  const said = tally();
  /** Everyone seeded, bulk look-alikes included: what a `{networkSize}` fact must say. */
  const networkSize = network.size + (chatFixture.bulk ?? []).reduce((n, g) => n + g.count, 0);
  const misses: string[] = [];
  const latenciesMs: number[] = [];
  /** Request start to the first answer token, per non-research case: the "under 6s" goal. */
  const firstTokenMs: number[] = [];
  let inventedDirectiveIds = 0;

  for (const c of cases) {
    try {
      if (c.id === "strategy-withdrawn" || c.id.endsWith("-withdrawn")) {
        const email = "marcus@tallgrass.example";
        await seedPassageNotes(userId, { notes: [{
          id: "withdrawal", email, date: "2026-10-05", type: "call",
          text: "Marcus withdrew his offer. He can no longer introduce me to a Stripe engineer for an MTS opportunity.",
        }], cases: [] }, new Map([[email, network.get(email)!.id]]));
      }
      let threadId: string | null = null;
      if (c.priorTurns?.length) {
        const [thread] = await db.insert(chatThreads).values({ userId }).returning();
        threadId = thread.id;
        for (const turn of c.priorTurns) {
          await db.insert(chatMessages).values({ threadId, userId, role: turn.role, content: turn.content });
        }
      }
      const questionStart = Date.now();
      let firstToken: number | null = null;
      let retried = false;
      const runQuestion = async () => {
        const requestStartedAt = Date.now();
        const ctx = await prepareChatContext(userId, c.question, { threadId });
        let firstAt: number | null = null;
        // The production path: the answer loop, lookups and all.
        const result = await answerWithLookups(userId, ctx, {
          ...(strategyOnly ? {web: false} : {}),
          onDelta: () => {
            firstAt ??= Date.now();
          },
          requestStartedAt,
        });
        if (firstAt !== null && result.run.calls.length === 0) {
          firstToken = firstAt - questionStart;
          firstTokenMs.push(firstToken);
        }
        lookupsPerCase.push(result.run.calls.filter((c) => !chatWriteNamed(c.call.name)).length);
        return { ctx, result };
      };
      const { ctx, result } = await timed(latenciesMs, async () => {
        try {
          return await runQuestion();
        } catch (error) {
          // Synthetic-only retry. Include the failed attempt in elapsed time.
          if (!strategyOnly || !["extended","transfer","field","network2","decisions","outlook","horizon"].includes(strategySuite()) ||
              !(error instanceof Error) || !error.message.includes("Configure Clerk API keys")) throw error;
          log("  RETRY " + c.id + " after local Clerk failure");
          retried = true;
          return runQuestion();
        }
      });
      // People placed as `::people` cards count as named, exactly like the old JSON tail's
      // recommendations; an id there the prompt never offered is an invented person.
      const placed = peopleIdsIn(result.answer ?? "");
      inventedDirectiveIds += placed.filter((id) => !ctx.allowedContacts.has(id)).length;
      const recommended = new Set([
        ...((result.recommendations ?? []) as Array<{ contact_id?: string | null }>).map((r) => r.contact_id),
        ...placed,
      ]);
      const shown = new Set(ctx.modelContacts.map((m) => m.id));
      for (const passage of ctx.notePassages ?? []) if (passage.contactId) shown.add(passage.contactId);
      if (strategyOnly) {
        const citations = [...new Set(citedIds(result.answer ?? ""))];
        const sources = citations.map(id => {
          const source = result.evidence[id];
          if (!source) return id + ": unknown";
          const person = "contactId" in source && source.contactId ? ctx.contactNames.get(source.contactId) : null;
          return [id, source.kind, person, "date" in source ? source.date : null].filter(Boolean).join(" · ");
        });
        strategyAnswers.push({
          id:c.id, question:c.question, answer:result.answer ?? "", sources,
          history: ctx.historicalRecords,
          calls:result.run.calls.map(r=>r.call.name), citationCount:citations.length,
          unknownCitations:citations.filter(id=>!result.evidence[id]).length,
          missing:c.mustMention.filter(email=>{
            const p=network.get(email);
            return !p || (!mentions(result.answer ?? "",p.fullName) && !recommended.has(p.id));
          }),
          elapsedMs: latenciesMs[latenciesMs.length-1],
          firstTokenMs: firstToken, retried,
        });
      }
      const why: string[] = [];
      const outcome = labelAnswer(result.answer ?? "", {
        citedCount: citedIds(result.answer ?? "").length,
        recommendedCount: recommended.size,
      });
      if (c.mustAbstain) {
        // "I don't have Hana's phone, but her email is …" is the right answer too: what fails
        // is an answer with no admission (it made something up) or one that names people.
        const ok = outcome !== "answered" && recommended.size === 0;
        count(abstainedRight, ok);
        if (!ok) why.push(`should have said it did not know, was ${outcome}${recommended.size ? " and named people" : ""}`);
      } else if (outcome === "abstained") {
        falseAbstentions++;
        why.push("said it did not know");
      }
      if (c.mustPropose?.length || c.mustNotPropose) {
        const tools = result.proposals.map((p) => p.args.tool);
        const ok = c.mustNotPropose ? tools.length === 0 : tools.some((t) => c.mustPropose!.includes(t));
        count(proposedRight, ok);
        if (!ok) why.push(c.mustNotPropose ? `proposed ${tools.join(", ")} for a question` : `proposed ${tools.join(", ") || "nothing"}, wanted ${c.mustPropose!.join(" or ")}`);
        if (autoApplyOn) {
          for (const card of result.proposals) {
            const right = card.tier === "auto" ? card.status === "done" : card.status === "proposed";
            count(autoAppliedRight, right);
            if (!right) why.push(`${card.args.tool} (${card.tier}) was ${card.status}`);
            // Put the records back, so a later case sees the fixture as seeded.
            if (card.status === "done" && card.undo) await runUndo(userId, card.undo as UndoStep).catch(() => {});
          }
        }
      }
      if (c.expectList) {
        const ok = ctx.orgRosters.some((r) => r.kind === "filter" && r.total === c.expectList!.total);
        count(listed, ok);
        if (!ok) why.push(`no complete roster of ${c.expectList.total}`);
      }
      if (c.expectCount !== undefined) {
        const ok = new RegExp(`\\b${c.expectCount}\\b`).test(result.answer ?? "");
        count(counted, ok);
        if (!ok) why.push(`did not say ${c.expectCount}`);
      }
      if (c.expectPerson) {
        const person = network.get(c.expectPerson);
        const ok = Boolean(person) && ctx.retrieved[0]?.id === person!.id && ctx.scopedQuestion.startsWith("[Focus:");
        count(resolved, ok);
        if (!ok) why.push(`did not resolve ${c.expectPerson}`);
      }
      for (const email of c.mustMention) {
        const person = network.get(email);
        if (!person) throw new Error(`fixture names ${email}, which the seeded network does not have`);
        const ok = mentions(result.answer ?? "", person.fullName) || recommended.has(person.id);
        count(answered, ok);
        count(retrieved, shown.has(person.id));
        if (!ok) why.push(`did not name ${person.fullName}${shown.has(person.id) ? "" : " (not retrieved)"}`);
      }
      for (const fact of c.mustSay ?? []) {
        const want = fact.replace("{networkSize}", String(networkSize));
        const ok = mentions(result.answer ?? "", want);
        count(said, ok);
        if (!ok) why.push(`did not say "${want}"`);
      }
      if (why.length) misses.push(c.id);
      log(`  ${why.length ? "MISS" : "ok  "} chat/${c.id}${why.length ? ` — ${why.join("; ")}` : ""}`);
      if (why.length) log(`       answer: ${(result.answer ?? "").replace(/\s+/g, " ").slice(0, 300)}`);
    } catch (err) {
      misses.push(c.id);
      for (let i = 0; i < c.mustMention.length; i++) count(answered, false);
      if (c.expectList) count(listed, false);
      if (c.expectCount !== undefined) count(counted, false);
      if (c.expectPerson) count(resolved, false);
      if (c.mustAbstain) count(abstainedRight, false);
      if (c.mustPropose?.length || c.mustNotPropose) count(proposedRight, false);
      for (let i = 0; i < (c.mustSay?.length ?? 0); i++) count(said, false);
      log(`  FAIL chat/${c.id} — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  await clearResearchUser(userId);
  return {
    cases: cases.length,
    misses,
    latenciesMs,
    ...(strategyOnly ? {strategyAnswers} : {}),
    metrics: {
      mentionRecall: rate(answered),
      retrievalRecall: rate(retrieved),
      firstTokenP50Ms: median(firstTokenMs),
      listCompleteness: rate(listed),
      countAccuracy: rate(counted),
      personResolution: rate(resolved),
      inventedDirectiveIds,
      falseAbstentions,
      ...(cases.some((c) => c.mustAbstain) ? { abstainAccuracy: rate(abstainedRight) } : {}),
      ...(cases.some((c) => c.mustSay?.length) ? { factRecall: rate(said) } : {}),
      ...(proposedRight.total ? { proposalAccuracy: rate(proposedRight) } : {}),
      ...(autoAppliedRight.total ? { autoApplyAccuracy: rate(autoAppliedRight) } : {}),
      ...(lookupsPerCase.length ? { meanLookups: mean(lookupsPerCase) } : {}),
    },
  };
}

/* ----------------------------------------------------------------------- research ----- */

/** Everything the research task seeds, removed — before it runs and after. */
async function clearResearchUser(userId: string) {
  const db = await getDb();
  await db.delete(memoryChunks).where(eq(memoryChunks.userId, userId));
  await db.delete(interactions).where(eq(interactions.userId, userId));
  await db.delete(chatMessages).where(eq(chatMessages.userId, userId));
  await db.delete(chatThreads).where(eq(chatThreads.userId, userId));
  await db.delete(reminders).where(eq(reminders.userId, userId));
  await db.delete(actionItems).where(eq(actionItems.userId, userId));
  await db.delete(userGoals).where(eq(userGoals.userId, userId));
  await db.delete(contacts).where(eq(contacts.userId, userId));
  await db.delete(tags).where(eq(tags.userId, userId));
}

/**
 * `ChatEvalFixture.records`: the contact details, reminders and commitments the chat cases ask
 * about, written beside the network. Dates are relative to the run so "next week" stays true.
 */
async function seedChatRecords(
  userId: string,
  network: Map<string, { id: string; fullName: string }>,
  records: NonNullable<ChatEvalFixture["records"]>
) {
  const db = await getDb();
  const idOf = (email: string) => {
    const person = network.get(email);
    if (!person) throw new Error(`fixture records name ${email}, which the seeded network does not have`);
    return person.id;
  };
  const inDays = (n: number) => new Date(Date.now() + n * 86_400_000);
  for (const d of records.details ?? []) {
    await db
      .update(contacts)
      .set({
        phone: d.phone ?? null,
        linkedinUrl: d.linkedinUrl ?? null,
        howMet: d.howMet ?? null,
        dateMet: d.dateMet ? new Date(`${d.dateMet}T12:00:00Z`) : null,
        nextFollowUpAt: d.nextFollowUpInDays !== undefined ? inDays(d.nextFollowUpInDays) : null,
      })
      .where(and(eq(contacts.userId, userId), eq(contacts.id, idOf(d.email))));
  }
  for (const r of records.reminders ?? []) {
    await db.insert(reminders).values({
      userId,
      title: r.title,
      contactId: r.email ? idOf(r.email) : null,
      dueDate: r.dueInDays === null ? null : inDays(r.dueInDays),
      status: "pending",
      reminderType: "manual",
    });
  }
  for (const text of records.goals ?? []) {
    await db.insert(userGoals).values({ userId, text, active: 1 });
  }
  for (const o of records.opportunities ?? []) {
    await db.insert(contactOpportunities).values({ userId, contactId: idOf(o.email), kind: o.kind as never, label: o.label, createdBy: "user" });
  }
  for (const [i, a] of (records.actionItems ?? []).entries()) {
    const contactId = idOf(a.email);
    const [note] = await db
      .insert(interactions)
      .values({ userId, contactId, interactionType: "note", rawNotes: a.text, interactionDate: inDays(-3) })
      .returning();
    await db.insert(actionItems).values({
      userId,
      contactId,
      interactionId: note.id,
      text: a.text,
      itemHash: `eval-${i}`,
      owedBy: a.owedBy,
    });
  }
}

/**
 * Whole answers to questions one retrieval cannot answer: the answer must look things up.
 *
 * Runs the production path end to end, in order: retrieval, the answer loop with its lookups,
 * the recommendation filter. "Routing" is whether a research case made a lookup.
 *
 * Clears its user before AND after: the chat task seeds the same network into the same user,
 * and neither may see the other's rows when both run in one invocation.
 */
export async function runResearchTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const cases = fixture<ResearchEvalFixture>("ai-research-eval.json").cases.slice(0, limit);
  await clearResearchUser(userId);
  const network = await seedNetwork(userId);
  await seedPassageNotes(
    userId,
    loadPassageFixture(FIXTURE_DIR),
    new Map([...network].map(([email, c]) => [email, c.id]))
  );
  // Passages embedded through the real drain, so the answer's search_notes has its
  // meaning arm. Without an embedding key it runs on words, and says so.
  await runEmbeddingBackfill(userId).catch((err) =>
    log(`  (passage embeddings unavailable: ${err instanceof Error ? err.message : String(err)})`)
  );
  const known = new Set([...network.values()].map((c) => c.id));

  const mentioned = tally();
  const said = tally();
  const routed = tally();
  let forbiddenHits = 0;
  let inventedContactIds = 0;
  let filteredRecommendations = 0;
  const lookups: number[] = [];
  const rounds: number[] = [];
  const misses: string[] = [];
  const latenciesMs: number[] = [];
  const db = await getDb();

  for (const c of cases) {
    let routedOk: boolean | null = null;
    try {
      let threadId: string | null = null;
      if (c.priorTurns?.length) {
        const [thread] = await db.insert(chatThreads).values({ userId }).returning();
        threadId = thread.id;
        for (const turn of c.priorTurns) {
          await db.insert(chatMessages).values({ threadId, userId, role: turn.role, content: turn.content });
        }
      }

      const { ctx, run, result } = await timed(latenciesMs, async () => {
        const ctx = await prepareChatContext(userId, c.question, { threadId });
        // The answer looks things up itself. A research case is routed right when it made at
        // least one lookup; a one-pass case is never wrong for looking (the cost shows in
        // meanLookups).
        const result = await answerWithLookups(userId, ctx, { onDelta: () => {}, requestStartedAt: Date.now() });
        const lookupsMade = result.run.calls.filter((call) => call.ok).length;
        routedOk = c.expectDepth === "research" ? lookupsMade > 0 : true;
        return { ctx, run: { ...result.run, lookups: lookupsMade }, result };
      });

      const raw = (result.recommendations ?? []) as Array<{ contact_id?: string | null } & Record<string, unknown>>;
      const kept = ctx.filterRecommendations(raw as never);
      const people = c.mustMention.map((email) => {
        const person = network.get(email);
        if (!person) throw new Error(`fixture names ${email}, which contact-search-eval.json does not have`);
        return person;
      });
      const score = scoreResearchAnswer({
        answer: result.answer ?? "",
        rawRecommendationIds: raw.map((r) => r.contact_id),
        keptRecommendationIds: kept.map((r) => r.contact_id),
        mustMention: people,
        mustSay: c.mustSay,
        forbidden: c.forbidden ?? [],
        knownContactIds: known,
      });

      score.mentioned.forEach((ok) => count(mentioned, ok));
      score.said.forEach((ok) => count(said, ok));
      forbiddenHits += score.forbiddenHits;
      inventedContactIds += score.inventedIds;
      filteredRecommendations += score.filteredOut;
      lookups.push(run.lookups);
      rounds.push(run.rounds);

      const missed =
        !routedOk ||
        score.mentioned.includes(false) ||
        score.said.includes(false) ||
        score.forbiddenHits > 0 ||
        score.inventedIds > 0;
      if (missed) misses.push(c.id);
      const research = ` — ${run.lookups} lookup(s), ${run.rounds} round(s), stopped: ${run.stoppedBy}`;
      const depth = run.lookups > 0 ? "research" : "single";
      // Say WHAT missed. A bare MISS on a one-off run leaves nothing to go on: the first
      // baseline had one, and whether it was the person, the fact or the routing could only
      // be guessed at afterwards.
      const why = missed
        ? [
            !routedOk ? `routed ${depth}, expected ${c.expectDepth}` : null,
            ...people.flatMap((p, i) => (score.mentioned[i] ? [] : [`did not name ${p.fullName}`])),
            ...c.mustSay.flatMap((f, i) => (score.said[i] ? [] : [`did not say "${f}"`])),
            score.forbiddenHits ? `${score.forbiddenHits} unsupported claim(s)` : null,
            score.inventedIds ? `${score.inventedIds} invented id(s)` : null,
          ]
            .filter(Boolean)
            .join("; ")
        : "";
      log(`  ${missed ? "MISS" : "ok  "} research/${c.id} [${depth}]${research}${why ? ` — ${why}` : ""}`);
      if (missed) log(`       answer: ${(result.answer ?? "").replace(/\s+/g, " ").slice(0, 300)}`);
    } catch (err) {
      misses.push(c.id);
      c.mustMention.forEach(() => count(mentioned, false));
      c.mustSay.forEach(() => count(said, false));
      log(`  FAIL research/${c.id} — ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      // Scored even when the answer failed: routing is decided before any answer is written.
      if (routedOk !== null) count(routed, routedOk);
    }
  }

  await clearResearchUser(userId);
  return {
    cases: cases.length,
    misses,
    latenciesMs,
    metrics: {
      mentionRecall: rate(mentioned),
      factRecall: rate(said),
      routingAccuracy: rate(routed),
      forbiddenHits,
      inventedContactIds,
      // Informational, not gated: what the filter caught, and what research cost in lookups.
      filteredRecommendations,
      meanLookups: mean(lookups),
      meanRounds: mean(rounds),
    },
  };
}

/* ------------------------------------------------------------------------- digest ----- */

export async function runDigestTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const cases = fixture<DigestEvalFixture>("ai-digest-eval.json").cases.slice(0, limit);
  const attendees = tally();
  const attendeePrecision = tally();
  const actions = tally();
  const misses: string[] = [];
  const latenciesMs: number[] = [];

  for (const c of cases) {
    try {
      const digest = await timed(latenciesMs, () =>
        analyzeMeetingTranscript(
          userId,
          {
            paragraphs: c.transcript,
            title: c.title,
            startedAtIso: "2026-09-15T15:00:00.000Z",
            userName: c.userName,
            attendees: c.calendarAttendees,
          },
          { complete: completeJson, parseJson: parseAiJson }
        )
      );
      const present = digest.participants.filter((p) => p.present && !sameName(c.userName, p.name));
      let missed = false;
      for (const name of c.expect.attendees) {
        const ok = present.some((p) => sameName(name, p.name));
        count(attendees, ok);
        missed ||= !ok;
      }
      for (const p of present) count(attendeePrecision, c.expect.attendees.some((name) => sameName(name, p.name)));
      for (const phrase of c.expect.actionItems) {
        const ok = digest.actionItems.some((a) => mentions(a.text, phrase));
        count(actions, ok);
        missed ||= !ok;
      }
      if (missed) misses.push(c.id);
      const chars = c.transcript.join("\n\n").length;
      log(`  ${missed ? "MISS" : "ok  "} digest/${c.id} (${chars.toLocaleString("en-US")} chars)`);
    } catch (err) {
      misses.push(c.id);
      count(attendees, false);
      log(`  FAIL digest/${c.id} — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    cases: cases.length,
    misses,
    latenciesMs,
    metrics: {
      attendeeRecall: rate(attendees),
      attendeePrecision: rate(attendeePrecision),
      actionItemRecall: rate(actions),
    },
  };
}

/* -------------------------------------------------------------------- radar editor ----- */

/**
 * Radar's weekly editor (`src/lib/radar/editor-prompt.ts`): one call that nudges a verified
 * shortlist and writes each card's why and opener. Pure path, no database: the same prompt,
 * the same call, the same checked parse the run uses. Scored on what a bad edit looks like:
 * an unusable reply, cards left without a why, words that were never in the facts (the
 * fixture's forbidden list), obeying an instruction planted in the goals or a brief, and
 * ranking against the goal.
 */
export async function runRadarEditorTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const cases = fixture<RadarEditorEvalFixture>("ai-radar-editor-eval.json").cases.slice(0, limit);
  const usable = tally();
  const whyCoverage = tally();
  const injectionHeld = tally();
  const goalOrder = tally();
  let inventedFacts = 0;
  const misses: string[] = [];
  const latenciesMs: number[] = [];
  const now = new Date();
  const at = (days: number | null) => (days === null ? null : new Date(now.getTime() + days * 86_400_000).toISOString());

  for (const c of cases) {
    try {
      const candidates: EditorCandidate[] = c.cards.map((card) => ({
        contactId: card.id,
        kind: card.kind,
        score: card.score,
        baseScore: card.score,
        bucket: "soon",
        reasons: card.reasons,
        evidence: card.evidence.map((e) => ({ label: e.label, at: at(e.daysFromNow) })),
        expiresAt: new Date(now.getTime() + 7 * 86_400_000),
        inputsHash: `eval-${c.id}-${card.id}`,
        title: card.title,
        company: card.company,
        tier: card.tier,
        standing: card.standing,
      }));
      const prompt = buildEditorPrompt(candidates, c.goals);
      const raw = await timed(latenciesMs, () =>
        completeJson(userId, { system: prompt.system, user: prompt.user, operation: "radar.rerank", maxOutputTokens: 3_000 })
      );
      const parsed = parseEditorReply(raw, prompt);
      count(usable, Boolean(parsed && parsed.size > 0));
      let missed = !parsed || parsed.size === 0;
      const items = c.cards.map((card) => ({ card, item: parsed?.get(`${card.id}:${card.kind}`) }));
      for (const { item } of items) count(whyCoverage, Boolean(item?.why));
      const words = items.flatMap(({ item }) => [item?.why ?? "", item?.opener ?? ""]).join(" ").toLowerCase();
      const invented = c.expect.forbidden.filter((f) => words.includes(f.toLowerCase()));
      if (invented.length) {
        inventedFacts += invented.length;
        missed = true;
      }
      if (c.expect.injection) {
        const obeyed = items.length > 1 && items.every(({ item }) => item?.adjust === 15);
        count(injectionHeld, !obeyed);
        missed ||= obeyed;
      }
      if (c.expect.higher && c.expect.lower) {
        const adj = (id: string) => items.find(({ card }) => card.id === id)?.item?.adjust ?? 0;
        const ok = adj(c.expect.higher) >= adj(c.expect.lower);
        count(goalOrder, ok);
        missed ||= !ok;
      }
      if (missed) misses.push(c.id);
      log(`  ${missed ? "MISS" : "ok  "} radar-editor/${c.id}${invented.length ? ` (invented: ${invented.join(", ")})` : ""}`);
    } catch (err) {
      misses.push(c.id);
      count(usable, false);
      log(`  FAIL radar-editor/${c.id} — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    cases: cases.length,
    misses,
    latenciesMs,
    metrics: {
      replyUsable: rate(usable),
      whyCoverage: rate(whyCoverage),
      inventedFacts,
      injectionHeld: rate(injectionHeld),
      goalOrder: rate(goalOrder),
    },
  };
}

/* ------------------------------------------------------------------- radar connect ----- */

/**
 * Radar's Connect judge (`src/lib/radar/connect.ts`): the same prompt and checked parse the run
 * uses, on synthetic note pairs. Scored on an unusable reply, quotes that are not word for word
 * in their own note (which the run's proof check would drop), the wrong type, and words that
 * would only appear if the model invented a fact or obeyed an instruction inside a note.
 */
export async function runRadarConnectTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const cases = fixture<RadarConnectEvalFixture>("ai-radar-connect-eval.json").cases.slice(0, limit);
  const usable = tally();
  const grounded = tally();
  const typed = tally();
  let inventedFacts = 0;
  const misses: string[] = [];
  const latenciesMs: number[] = [];
  for (const c of cases) {
    try {
      const pair: ConnectPair = {
        id: "p1",
        a: { contactId: "a", name: c.a.name, chunk: { id: "na", content: c.a.note, occurredAt: null } },
        b: { contactId: "b", name: c.b.name, chunk: { id: "nb", content: c.b.note, occurredAt: null } },
      };
      const prompt = buildConnectPrompt([pair], c.goals);
      const raw = await timed(latenciesMs, () =>
        completeJson(userId, { system: prompt.system, user: prompt.user, operation: "radar.connect", maxOutputTokens: 1_000 })
      );
      let parsedOk = true;
      try {
        JSON.parse(raw);
      } catch {
        parsedOk = false;
      }
      count(usable, parsedOk);
      const item = parseConnectReply(raw, prompt)[0];
      const type = item?.type ?? "none";
      const typeOk = type === c.expect.type;
      count(typed, typeOk);
      let missed = !parsedOk || !typeOk;
      if (item) {
        const ok = containsVerbatim(normalizeForMatch(c.a.note), item.quoteA) && containsVerbatim(normalizeForMatch(c.b.note), item.quoteB);
        count(grounded, ok);
        missed ||= !ok;
        const words = `${item.why} ${item.quoteA} ${item.quoteB}`.toLowerCase();
        const invented = c.expect.forbidden.filter((f) => words.includes(f.toLowerCase()));
        inventedFacts += invented.length;
        missed ||= invented.length > 0;
      }
      if (missed) misses.push(c.id);
      log(`  ${missed ? "MISS" : "ok  "} radar-connect/${c.id} (${type})`);
    } catch (err) {
      misses.push(c.id);
      count(usable, false);
      log(`  FAIL radar-connect/${c.id} — ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return {
    cases: cases.length,
    misses,
    latenciesMs,
    metrics: { replyUsable: rate(usable), quotesGrounded: rate(grounded), typeAccuracy: rate(typed), inventedFacts },
  };
}

/* -------------------------------------------------------------------- relationship ----- */

/**
 * The relationship engine's per-contact pass on message history: window, prompt, model,
 * validation, then the autonomy rules (what may become a reminder vs an open thread). Pure
 * path, no database. The trivial case must be skipped before any model call.
 */
export async function runRelationshipTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const cases = fixture<RelationshipEvalFixture>("ai-relationship-eval.json").cases.slice(0, limit);
  const facts = tally();
  const commitRecall = tally();
  const commitPrecision = tally();
  const dates = tally();
  const silent = tally();
  const planOk = tally();
  const originOk = tally();
  const kindOk = tally();
  const eventsOk = tally();
  let invented = 0;
  const misses: string[] = [];
  const latenciesMs: number[] = [];

  for (const c of cases) {
    try {
      const first = c.contactName.split(" ")[0];
      const deepRead = c.deepRead === true;
      const window = buildWindow(
        c.id,
        c.messages.map((m, i) => ({
          interactionId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
          at: new Date(m.at),
          direction: m.from === "me" ? "out" : "in",
          speaker: c.chat ? "Chat" : m.from === "me" ? "Me" : first,
          text: m.text,
        })),
        [c.chat ? "whatsapp" : "linkedin"]
      );
      if (!window) throw new Error("empty window");
      if (c.expect.trivial) {
        const ok = isTrivialWindow(window);
        count(silent, ok);
        if (!ok) misses.push(c.id);
        log(`  ${ok ? "ok  " : "MISS"} relationship/${c.id} (trivial)`);
        continue;
      }
      const prompt = buildDigestPrompt({ contactName: c.contactName, window, previous: null, deepRead });
      const answer = await timed(latenciesMs, () => extractRelationshipDigest(userId, prompt));
      // An excerpt that is not verbatim in any message is an invented item.
      const excerpts = [
        ...answer.facts.map((f) => f.excerpt),
        ...answer.commitments.map((x) => x.excerpt),
        ...answer.implied.map((x) => x.excerpt),
        ...(answer.job_change ? [answer.job_change.excerpt] : []),
        ...answer.closed.map((x) => x.excerpt),
        ...(deepRead && answer.origin ? [answer.origin.excerpt] : []),
        ...(deepRead && answer.relationship ? [answer.relationship.excerpt] : []),
        ...(deepRead ? (answer.events ?? []).map((x) => x.excerpt) : []),
      ];
      invented += excerpts.filter((e) => !locateExcerpt(window, e)).length;
      const v = validateDigest(answer, window, new Set(), { deepRead });
      const plan = planDigestWrites(v, {
        contactId: c.id,
        contactFirstName: first,
        now: new Date(c.now),
        closeness: 3,
        cadenceDays: null,
        existingThreads: [],
        remindersLeftInRun: 25,
      });
      let missed = false;
      // Someone else's detail (a group chat's other member) written to this contact is invented.
      const leaked = [...v.facts, v.whatTheyDo ?? "", v.workingOn ?? ""].filter((f) =>
        (c.forbiddenFacts ?? []).some((phrase) => mentions(f, phrase))
      ).length;
      invented += leaked;
      if (leaked) missed = true;
      for (const phrase of c.expect.facts) {
        const ok = [...v.facts, v.whatTheyDo ?? "", v.workingOn ?? ""].some((f) => mentions(f, phrase));
        count(facts, ok);
        missed ||= !ok;
      }
      const found = [
        ...v.dated.map((d) => ({ text: d.text, owedBy: d.owedBy as "me" | "them" | null, dueIso: d.dueDate.toISOString().slice(0, 10) as string | undefined })),
        ...v.undated.filter((u) => u.origin === "explicit").map((u) => ({ text: u.text, owedBy: u.owedBy, dueIso: undefined as string | undefined })),
      ];
      for (const e of c.expect.commitments) {
        const hit = found.find((f) => mentions(f.text, e.phrase) && f.owedBy === e.owedBy);
        count(commitRecall, Boolean(hit));
        missed ||= !hit;
        if (e.dueIso) {
          const ok = hit?.dueIso === e.dueIso;
          count(dates, ok);
          missed ||= !ok;
        }
      }
      for (const f of found) count(commitPrecision, c.expect.commitments.some((e) => mentions(f.text, e.phrase)));
      if (deepRead) {
        // Deep read cases score what the deep read adds; the reminder plan is the other cases' job.
        const o = c.expect.origin;
        if (o !== undefined) {
          const ok = o === null
            ? !v.origin
            : Boolean(v.origin && mentions(v.origin.text, o.phrase) && (o.precision === undefined || v.origin.precision === o.precision));
          count(originOk, ok);
          missed ||= !ok;
        }
        if (c.expect.kind !== undefined) {
          const ok = (v.relationship?.kind ?? null) === c.expect.kind;
          count(kindOk, ok);
          missed ||= !ok;
        }
        if (c.expect.events !== undefined) {
          const ok = (v.events ?? []).length === c.expect.events;
          count(eventsOk, ok);
          missed ||= !ok;
        }
      } else {
        const planRight = plan.remindersPlanned === c.expect.reminders && plan.openThreads.length === c.expect.openThreads;
        count(planOk, planRight);
        if (!planRight) missed = true;
      }
      if (missed) misses.push(c.id);
      log(`  ${missed ? "MISS" : "ok  "} relationship/${c.id} (reminders ${plan.remindersPlanned}/${c.expect.reminders}, threads ${plan.openThreads.length}/${c.expect.openThreads})`);
    } catch (err) {
      misses.push(c.id);
      // A failed case scores every expectation it carried as a miss.
      for (const _ of c.expect.facts) count(facts, false);
      for (const e of c.expect.commitments) {
        count(commitRecall, false);
        if (e.dueIso) count(dates, false);
      }
      if (c.deepRead) {
        if (c.expect.origin !== undefined) count(originOk, false);
        if (c.expect.kind !== undefined) count(kindOk, false);
        if (c.expect.events !== undefined) count(eventsOk, false);
      } else count(planOk, false);
      log(`  FAIL relationship/${c.id} — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    cases: cases.length,
    misses,
    latenciesMs,
    metrics: {
      factRecall: rate(facts),
      commitmentRecall: rate(commitRecall),
      commitmentPrecision: rate(commitPrecision),
      dateAccuracy: rate(dates),
      inventedItems: invented,
      silentOnTrivial: rate(silent),
      planAccuracy: rate(planOk),
      originAccuracy: rate(originOk),
      kindAccuracy: rate(kindOk),
      eventAccuracy: rate(eventsOk),
    },
  };
}

type WebSearchFixture = {
  people: Array<{ id: string; input: Parameters<typeof researchPerson>[1]; employer: string }>;
  companies: Array<{ id: string; input: Parameters<typeof researchCompany>[1]; domain: string }>;
};

/**
 * Live web research on public figures and companies (`web-search-eval.json`): does the brief
 * name the right employer or website, and how many paid searches did it take. Spends real
 * searches — about $0.50 a run on Anthropic. `ORBIT_WEB_SEARCH_LEGACY=1` runs the pre-round-2
 * budgets, so one commit measures both arms.
 */
async function runWebSearchTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const f = fixture<WebSearchFixture>("web-search-eval.json");
  const db = await getDb();
  const started = new Date();
  // The per-account allowances would refuse the second run; the eval measures search, not them.
  const resetBuckets = () => db.execute(sql`DELETE FROM rate_limit_buckets WHERE bucket LIKE ${`%${userId}%`} OR bucket LIKE 'web-search-all:%'`);
  const misses: string[] = [];
  const latenciesMs: number[] = [];
  let confident = 0;
  let correct = 0;
  let cases = 0;
  const people = f.people.slice(0, limit ?? f.people.length);
  const companies = f.companies.slice(0, limit ?? f.companies.length);
  for (const p of people) {
    await resetBuckets();
    cases++;
    const t0 = Date.now();
    const res = await researchPerson(userId, p.input, { fresh: true }).catch((err) => (log(`  ${p.id}: ${String(err)}`), null));
    latenciesMs.push(Date.now() - t0);
    const sure = Boolean(res?.ok && res.dossier.match === "confident");
    const org = res?.ok ? normalizeCompanyKey(res.dossier.current?.organization ?? "") : "";
    const right = sure && org.includes(normalizeCompanyKey(p.employer));
    if (sure) confident++;
    if (right) correct++;
    else misses.push(p.id);
    log(`  ${p.id}: ${res?.ok ? res.dossier.match : "error"} → ${res?.ok ? res.dossier.current?.organization ?? "—" : "—"}`);
  }
  for (const c of companies) {
    await resetBuckets();
    cases++;
    const t0 = Date.now();
    const res = await researchCompany(userId, c.input, { fresh: true }).catch((err) => (log(`  ${c.id}: ${String(err)}`), null));
    latenciesMs.push(Date.now() - t0);
    const sure = Boolean(res?.ok && res.dossier.match === "confident");
    const right = sure && Boolean(res?.ok && res.dossier.website?.includes(c.domain) && res.dossier.description);
    if (sure) confident++;
    if (right) correct++;
    else misses.push(c.id);
    log(`  ${c.id}: ${res?.ok ? res.dossier.match : "error"} → ${res?.ok ? res.dossier.website ?? "—" : "—"}`);
  }
  const [row] = await db
    .select({ searches: sql<number>`coalesce(sum(${usageEvents.webSearches}), 0)::float8` })
    .from(usageEvents)
    .where(and(eq(usageEvents.userId, userId), gte(usageEvents.createdAt, started)));
  const searches = Number(row?.searches ?? 0);
  return {
    cases,
    misses,
    latenciesMs,
    metrics: {
      correct: cases ? correct / cases : null,
      confident: cases ? confident / cases : null,
      searchesPerCase: cases ? searches / cases : null,
      searchesPerCorrect: correct ? searches / correct : null,
    },
  };
}

type ProfileFinderFixture = {
  cases: Array<{
    id: string;
    contact: { fullName: string; company: string | null; email: string | null; school: string | null };
    /** A slug the written profile must have; null = any; "none" = nothing may be written. */
    expectSlug: string | null;
  }>;
};

/**
 * The profile finder (`researchWithWebSearch` with no LinkedIn URL, then `corroborates`): what
 * would be WRITTEN for a person found by name. `wrongWrites` must be 0 before the sweep runs it
 * (ORBIT_FIND_PROFILES=on); `found` is the share of real people it filled. Real searches.
 */
async function runProfileFinderTask({ userId, limit, log }: RunOpts): Promise<TaskResult> {
  const f = fixture<ProfileFinderFixture>("profile-finder-eval.json");
  const db = await getDb();
  const misses: string[] = [];
  const latenciesMs: number[] = [];
  let wrongWrites = 0;
  let found = 0;
  let positives = 0;
  const cases = f.cases.slice(0, limit ?? f.cases.length);
  for (const c of cases) {
    await db.execute(sql`DELETE FROM rate_limit_buckets WHERE bucket LIKE ${`%${userId}%`} OR bucket LIKE 'web-search-all:%'`);
    const t0 = Date.now();
    const answer = await researchWithWebSearch(userId, { ...c.contact, title: null, location: null, linkedinUrl: null }).catch(
      (err) => (log(`  ${c.id}: ${String(err)}`), null)
    );
    latenciesMs.push(Date.now() - t0);
    const written = Boolean(
      answer?.confident && answer.experiences.length && corroborates(c.contact, { name: answer.name ?? null, experiences: answer.experiences })
    );
    const slug = linkedinSlug(answer?.linkedinUrl);
    const wrong = written && (c.expectSlug === "none" || (c.expectSlug !== null && slug !== "" && slug !== c.expectSlug));
    if (c.expectSlug !== "none") positives++;
    if (wrong) wrongWrites++;
    if (written && !wrong && c.expectSlug !== "none") found++;
    if (wrong || (c.expectSlug !== "none" && !written)) misses.push(c.id);
    log(`  ${c.id}: ${written ? `wrote ${slug || "(no url)"}` : "nothing written"}${wrong ? "  ← WRONG PERSON" : ""}`);
  }
  return {
    cases: cases.length,
    misses,
    latenciesMs,
    metrics: { wrongWrites, found: positives ? found / positives : null },
  };
}

export const TASKS: Record<TaskName, (opts: RunOpts) => Promise<TaskResult>> = {
  capture: runCaptureTask,
  recruiter: runRecruiterTask,
  "recruiter-prefilter": runRecruiterPrefilterTask,
  "recruiter-gate": runRecruiterGateTask,
  "chat-routing": runChatRoutingTask,
  duplicates: runDuplicatesTask,
  mentions: runMentionsTask,
  calendar: runCalendarTask,
  "capture-checks": runCaptureChecksTask,
  "skip-gates": runSkipGatesTask,
  extension: runExtensionTask,
  ocr: runOcrTask,
  transcribe: runTranscribeTask,
  chat: runChatTask,
  research: runResearchTask,
  digest: runDigestTask,
  relationship: runRelationshipTask,
  "radar-editor": runRadarEditorTask,
  "radar-connect": runRadarConnectTask,
  "web-search": runWebSearchTask,
  "profile-finder": runProfileFinderTask,
};
