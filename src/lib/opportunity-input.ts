import { z } from "zod";
import { isUuid } from "@/lib/input/ids";
import { MAX_OPPORTUNITY_LABEL_CHARS } from "@/lib/opportunity-kinds";

/**
 * What the browser may send to the opportunity actions (`src/actions/opportunities.ts`).
 * `kind`, `status` and `direction` stay free strings on purpose: the actions run them through
 * `normalizeOpportunity*`, which turns an unknown value into the default rather than failing
 * the whole save, and a schema stricter than that would start refusing saves that work today.
 */

const optionalText = z.string().nullish();

export const createOpportunitySchema = z.object({
  contactId: z.string(),
  kind: z.string(),
  label: z.string(),
  direction: optionalText,
  dueDateIso: optionalText,
  status: z.string().optional(),
});

export const updateOpportunitySchema = z.object({
  id: z.string(),
  patch: z.object({
    kind: z.string().optional(),
    label: z.string().optional(),
    direction: optionalText,
    dueDateIso: optionalText,
    status: z.string().optional(),
  }),
});

/**
 * `restoreOpportunity`: the Undo snapshot, which is the whole deleted row as `deleteOpportunity`
 * returned it, posted back by the browser. Strict over exactly the row's columns, so a key the
 * row never has is refused (the audit H-01 lesson). Types and sizes are bounded.
 *
 * `id`, `userId` and the timestamps are accepted because the row carries them, but the restore
 * uses none of them: it inserts under a new id, for the signed-in user. It keeps `itemHash` only
 * for a row that names no note or conversation. The values it does keep are still re-checked after
 * this. The kind, status, direction and label go through `normalizeOpportunity*`, and
 * `restoreOpportunityForUser` drops a source interaction or note batch that isn't the user's own.
 *
 * Dates arrive as `Date` (a Server Action round-trips one) or as an ISO string; either must parse.
 */
const uuid = z.string().refine(isUuid, { message: "Not an id" });
const instant = z.union([
  z.date().refine((d) => !Number.isNaN(d.getTime()), { message: "Not a timestamp" }),
  z
    .string()
    .max(64)
    .refine((v) => !Number.isNaN(Date.parse(v)), { message: "Not a timestamp" }),
]);

export const opportunitySnapshotSchema = z.strictObject({
  id: z.string().max(64),
  userId: z.string().max(256),
  contactId: uuid,
  kind: z.string().max(64),
  label: z.string().max(MAX_OPPORTUNITY_LABEL_CHARS * 5),
  status: z.string().max(64),
  direction: z.string().max(64).nullable(),
  sourceInteractionId: uuid.nullable(),
  noteBatchId: uuid.nullable(),
  sourceExcerpt: z.string().max(20_000).nullable(),
  dueDate: instant.nullable(),
  rawDatePhrase: z.string().max(1_000).nullable(),
  confidenceScore: z.number().int().min(0).max(100).nullable(),
  createdBy: z.enum(["ai", "user"]),
  itemHash: z.string().max(256).nullable(),
  createdAt: instant,
  updatedAt: instant,
  closedAt: instant.nullable(),
});

export type OpportunitySnapshot = z.output<typeof opportunitySnapshotSchema>;
