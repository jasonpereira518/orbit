import { z } from "zod";
import { LOCAL_TIME_RULE, promptNow } from "@/lib/user-clock";
import { viewerTimeZone } from "@/lib/viewer-time-zone";
import { completeJson, parseAiJson } from "@/lib/ai";
import { cleanSingleLine, fenceUntrusted } from "@/lib/ai-security";
import { guardDraftOutput } from "@/lib/draft-output";
import { RATE_LIMITS, consumeBucket } from "@/lib/rate-limit";
import { theirRefusal } from "@/lib/report-error";
import { renderWritingPreferences } from "@/lib/writing-instructions";
import { FALLBACK_VOICE, draftWithFormat, formatRules } from "@/lib/message-format";
import { freeWindows } from "@/lib/calendar-free-windows";

/**
 * Intent-shaped email drafting for recruiters.
 *
 * Structurally the same as `outreach-drafts.ts` — `completeJson`, placeholder scrubbing,
 * a bounded worker pool — but the context is different: an outreach prospect is a cold
 * stranger, whereas a recruiter here usually has a real history with the user that the
 * Gmail scan already summarized. Drafts should read as continuations, not cold opens.
 *
 * The `guidance` strings below are the tuning surface. They are intentionally the only
 * thing in this file that encodes tone or strategy, so they can be rewritten without
 * touching generation, batching, or sending.
 */

export const RECRUITER_INTENTS = {
  set_up_chat: {
    label: "Set up a chat",
    guidance:
      "Ask for a short call. Propose a concrete, low-friction next step (a 15-minute call this week or next) and make saying yes easy. Do not restate a full résumé.",
  },
  route_to_person: {
    label: "Route me to the right person",
    guidance:
      "Ask to be pointed to whoever owns the roles the user actually wants. Be explicit that you are asking for a redirect or introduction, not for this recruiter's own pipeline. Make it easy to forward.",
  },
  upcoming_drops: {
    label: "Upcoming job/internship drops",
    guidance:
      "Ask what is opening soon and when. Reference the timing of any role previously discussed. Ask to be told when reqs post rather than asking them to create an opening.",
  },
  interview_resources: {
    label: "Interview resources",
    guidance:
      "Ask what the interview process looks like and what preparation material they recommend. Assume the user is already in or near a process; do not ask to start one.",
  },
} as const;

export type RecruiterIntent = keyof typeof RECRUITER_INTENTS;

export function isRecruiterIntent(value: string): value is RecruiterIntent {
  return Object.prototype.hasOwnProperty.call(RECRUITER_INTENTS, value);
}

const recruiterDraftWire = z.object({ subject: z.string(), body: z.string() });

export type RecruiterDraftInput = {
  /** Real free times for a meeting ask; see `DraftInput.timeWindows` in outreach-drafts. */
  timeWindows?: string[] | null;
  intent: RecruiterIntent;
  recruiter: {
    fullName: string;
    firm: string | null;
    specialty: string[];
  };
  /** The scan's private summary — the single most useful piece of context available. */
  history: string | null;
  companiesMentioned: string[];
  rolesDiscussed: string[];
  lastEmailAt: Date | null;
  userGoals: string[];
  senderName: string | null;
  /** Distinguishes drafts within a batch so a run of emails doesn't read as a mail merge. */
  variationHint?: string;
  /** The sender's style notes, loaded once per batch by the caller. */
  writingInstructions?: string | null;
};

export type GeneratedRecruiterDraft = { subject: string; body: string };

function scrubPlaceholders(text: string) {
  return text
    .replace(/\[Your Name\]/gi, "")
    .replace(/\[My Name\]/gi, "")
    .replace(/\[Name\]/gi, "")
    .replace(/\[Company\]/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function describeGap(lastEmailAt: Date | null) {
  if (!lastEmailAt) return "You have no recorded email history with them.";
  const days = Math.floor((Date.now() - lastEmailAt.getTime()) / 86_400_000);
  if (days <= 14) return `You last emailed about ${days} day(s) ago.`;
  if (days <= 60) return `You last emailed about ${Math.round(days / 7)} weeks ago.`;
  return `You last emailed about ${Math.round(days / 30)} months ago — acknowledge the gap without apologizing for it.`;
}

export async function generateRecruiterDraft(
  userId: string,
  input: RecruiterDraftInput
): Promise<GeneratedRecruiterDraft> {
  // One model call, one unit of `draft` (audit M-07). In a batch, a draft past the limit
  // comes back as that draft's own error and the rest of the batch is kept.
  await consumeBucket("draft", userId, RATE_LIMITS.draft);
  const intent = RECRUITER_INTENTS[input.intent];

  // The recruiter row is shared across accounts and its fields, like the companies and roles,
  // came out of other people's emails: one fenced block of data, each value folded onto one
  // line so a newline cannot open a row of its own (audit M-11 / M-16).
  const line = (v: string) => cleanSingleLine(v, 200) ?? "";
  const list = (vs: string[]) => vs.map(line).filter(Boolean).join(", ");
  const recruiterBlock = [
    `Recruiter: ${line(input.recruiter.fullName)}`,
    `Firm: ${(input.recruiter.firm && line(input.recruiter.firm)) || "unknown"}`,
    input.recruiter.specialty.length ? `Specialties: ${list(input.recruiter.specialty)}` : null,
    input.companiesMentioned.length ? `Companies previously discussed: ${list(input.companiesMentioned)}` : null,
    input.rolesDiscussed.length ? `Roles previously discussed: ${list(input.rolesDiscussed)}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const context = [
    fenceUntrusted("RECRUITER", recruiterBlock),
    describeGap(input.lastEmailAt),
    input.history ? `History with them:\n${fenceUntrusted("HISTORY", input.history)}` : "No prior history recorded.",
    input.userGoals.length
      ? `What the sender is looking for: ${input.userGoals.join("; ")}`
      : null,
    input.senderName ? `Sender's name: ${input.senderName}` : null,
    renderWritingPreferences(input.writingInstructions) || null,
  ]
    .filter(Boolean)
    .join("\n");

  const windows = input.timeWindows !== undefined ? input.timeWindows : await freeWindows(userId);
  const system = `You write short emails from a candidate to a recruiter they already know.

Goal for this message: ${intent.guidance}

House rules for the message (strict):
${formatRules("email_warm", { senderFullName: input.senderName, windows })}
- ${FALLBACK_VOICE}

Rules:
- Ground the opener in the actual history when there is any. Never invent a meeting, referral, interview, or outcome that is not in the context.
- If the history records a rejection or a frozen role, acknowledge it plainly and move forward. Do not pretend it went well.
- Never leave placeholders like [Your Name] or [Company].

Return JSON: {"subject": string, "body": string}`;

  const dated = `${promptNow(await viewerTimeZone(userId))} ${LOCAL_TIME_RULE}\n\n${system}`;
  const user = `${context}

${input.variationHint ? `Vary phrasing from other drafts in this batch: ${input.variationHint}` : ""}`;

  // Dashes and "!" are scrubbed in code; a hype word buys one retry.
  const { subject, body } = await draftWithFormat("email_warm", async (retry) => {
    const content = await completeJson(userId, {
      operation: "recruiter.draft",
      // The shape is enforced by the provider, not only asked for: without it the reply was
      // now and then another shape and the draft failed as malformed.
      schema: { name: "recruiter_draft", zod: recruiterDraftWire },
      temperature: 0.55,
      maxOutputTokens: 600,
      system: dated,
      user: retry ? `${user}\n\n${retry}` : user,
    });
    // Schema-checked and scrubbed before anyone can send it (audit M-11).
    const draft = guardDraftOutput(parseAiJson(content), { userId, surface: "recruiter.draft", system });
    return { subject: scrubPlaceholders(draft.subject?.trim() || ""), body: scrubPlaceholders(draft.body.trim()) };
  }, { senderFullName: input.senderName });
  if (!body) throw new Error("The model returned an empty draft");
  return { subject: subject || `Note for ${input.recruiter.fullName}`, body };
}

/** `refusal`: what their AI provider refused with, when they can fix it; else null, and `fault` is what was thrown. */
export type FailedRecruiterDraft = { error: string; refusal: unknown; fault?: unknown };

/**
 * Draft for many recruiters at once with bounded concurrency.
 *
 * Each input gets a distinct `variationHint`: bulk-sending near-identical AI text from
 * one address is exactly what gets a sending address flagged, so divergence is a
 * deliverability requirement, not a stylistic nicety.
 */
export async function generateRecruiterDraftsBatch(
  userId: string,
  inputs: RecruiterDraftInput[],
  concurrency = 4
): Promise<Array<GeneratedRecruiterDraft | FailedRecruiterDraft>> {
  const results: Array<GeneratedRecruiterDraft | FailedRecruiterDraft> = new Array(
    inputs.length
  );
  // One calendar read for the whole batch, not one per recruiter.
  const timeWindows = inputs.length ? await freeWindows(userId) : null;
  let index = 0;

  async function worker() {
    while (index < inputs.length) {
      const current = index++;
      const input = {
        timeWindows,
        ...inputs[current],
        variationHint:
          inputs[current].variationHint ||
          `draft ${current + 1} of ${inputs.length} — use a different opening move than the others`,
      };
      try {
        results[current] = await generateRecruiterDraft(userId, input);
      } catch (err) {
        // One bad draft must not lose the rest of the batch.
        const error = err instanceof Error ? err.message : "Draft failed";
        const refusal = theirRefusal(err, error);
        results[current] = { error, refusal, fault: refusal ? undefined : err };
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, inputs.length) }, () => worker())
  );
  return results;
}
