/**
 * What one press of Tell Jason sends, and the piece of feedback it becomes.
 *
 * Server side: it reaches zod. The browser half, `tell-jason.ts`, takes only the type.
 */
import { z } from "zod";
import { splitWords } from "@/lib/errors";
import { MAX_FEEDBACK_SUBJECT, MAX_PATH, MAX_PROBLEM_WORDS } from "@/lib/feedback-report";
import type { FeedbackSubmissionInput } from "@/lib/feedback-submission";

/** Strict, so nothing beyond these three is ever taken from the browser. */
export const problemReportSchema = z
  .object({
    /** The error as the person read it. */
    words: z.string().trim().min(1).max(MAX_PROBLEM_WORDS),
    page: z.string().max(MAX_PATH),
    /** The hidden code that finds the fault in the logs. */
    ref: z.string().max(64).optional(),
  })
  .strict();

export type ProblemReport = z.infer<typeof problemReportSchema>;

/**
 * `ref` is left out on purpose: the sender can read this thread later, so the code travels
 * beside the submission, in the context only admins see.
 */
export function problemSubmission(report: ProblemReport): FeedbackSubmissionInput & { subject: string } {
  return {
    subject: splitWords(report.words).title.slice(0, MAX_FEEDBACK_SUBJECT),
    text: `Pressed Tell Jason on this error: “${report.words}”`,
    category: "bug",
    path: report.page,
  };
}
