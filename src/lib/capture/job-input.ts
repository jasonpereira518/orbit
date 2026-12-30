import { z } from "zod";
import { OPPORTUNITY_KINDS, type OpportunityKind } from "@/lib/opportunity-kinds";

/**
 * What the browser may send to the /capture job actions (`src/actions/capture-jobs.ts`).
 *
 * These mirror the TypeScript parameter types the actions already declared, so a well-formed
 * call parses to the same value. The point is the call that is not well formed: a wrong-typed
 * field used to reach the row writers (`sourceKind: "carrier-pigeon"` queued a job whose
 * source no code path handles) or a `.trim()` on a number.
 */

export const CAPTURE_JOB_SOURCES = ["messy", "voice", "meeting", "scan", "phone", "api"] as const;

const optionalText = z.string().nullish();

const seedPersonSchema = z.object({
  name: optionalText,
  email: optionalText,
  linkedinUrl: optionalText,
  title: optionalText,
  company: optionalText,
});

export const captureParseHintsSchema = z.object({
  eventDate: optionalText,
  seedPeople: z.array(seedPersonSchema).optional(),
  interactionType: optionalText,
  goals: z.array(z.string()).optional(),
});

export const queueCaptureJobSchema = z.object({
  jobId: optionalText,
  text: z.string(),
  hints: captureParseHintsSchema.nullish(),
  sourceKind: z.enum(CAPTURE_JOB_SOURCES),
  entryPoint: z.enum(["capture", "profile"]).optional(),
  seedContactId: optionalText,
  meetingSessionId: optionalText,
  batchGroupId: optionalText,
  sourceLabel: optionalText,
  mentionPicks: z.array(z.object({ id: z.string(), name: z.string() })).nullish(),
  force: z.boolean().optional(),
});

const opportunityKind = z.enum(OPPORTUNITY_KINDS.map((k) => k.value) as [OpportunityKind, ...OpportunityKind[]]);

const captureChoicesSchema = z.object({
  reminders: z
    .object({
      checked: z.array(z.string()),
      overrides: z.record(
        z.string(),
        z.object({
          personName: optionalText,
          dueDateIso: z.string().optional(),
          title: z.string().optional(),
        })
      ),
    })
    .optional(),
  meeting: z
    .object({
      extraReminderKeys: z.array(z.string()),
      titles: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
  opportunities: z
    .object({
      checked: z.array(z.string()),
      kinds: z.record(z.string(), opportunityKind).optional(),
    })
    .optional(),
});

export const recordCaptureChoicesSchema = z.object({ jobId: z.string(), choices: captureChoicesSchema });

export const captureDecisionSchema = z.object({
  decision: z.enum(["accept", "reject", "skip"]),
  index: z.number(),
  mergeContactId: z.string().nullable(),
  relationshipScore: z.number(),
  closenessChosen: z.boolean().optional(),
  tagNames: z.array(z.string()),
  edits: z.record(z.string(), z.unknown()).optional(),
  decidedAt: z.string(),
});

/** One card's edits, as JSON. The edit form's fields are short; this only stops a blob. */
const DECISION_EDITS_JSON_CEILING = 100_000;

/**
 * `recordCaptureDecision`: one card decided, or (`decision: null` inside the card) stored with
 * no verdict, or `null` to forget the card. Strict, unlike the bulk schema above: the card is
 * written into the job's jsonb as posted, so a key the app never sends would be stored.
 */
const singleDecisionShape = {
  index: z.number(),
  mergeContactId: z.string().max(64).nullable(),
  relationshipScore: z.number(),
  closenessChosen: z.boolean().optional(),
  tagNames: z.array(z.string().max(1_000)).max(200),
  edits: z
    .record(z.string().max(64), z.unknown())
    .refine((v) => JSON.stringify(v).length <= DECISION_EDITS_JSON_CEILING, { message: "Too large" })
    .optional(),
  decidedAt: z.string().max(64),
};

export const recordCaptureDecisionSchema = z.strictObject({
  jobId: z.string().max(64),
  personKey: z.string().max(300),
  decision: z
    .union([
      z.strictObject({ ...singleDecisionShape, decision: z.enum(["accept", "reject", "skip"]) }),
      z.strictObject({ ...singleDecisionShape, decision: z.null() }),
    ])
    .nullable(),
});

export const recordCaptureDecisionsBulkSchema = z.object({
  jobId: z.string(),
  decisions: z.record(z.string(), captureDecisionSchema),
});

export const discardCaptureJobSchema = z.object({
  jobId: z.string(),
  opts: z.object({ stopping: z.boolean().optional() }).optional(),
});
