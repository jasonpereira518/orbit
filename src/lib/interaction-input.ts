import { z } from "zod";
import { boundaryId, boundaryText, boundaryTextList } from "@/lib/contact-input";

/**
 * The action boundary for interactions (`logInteraction`, `updateInteraction` in
 * `@/actions/contacts`). Same contract as the contact boundary in `@/lib/contact-input`:
 * known keys, the right types and a ceiling on size. `logInteractionForUser` and
 * `updateInteraction` still clean, cap and date-check every value they store.
 */

const interactionType = z.string().max(100);
/** A Date (server callers) or an ISO / date-only string (the sheets' date inputs). */
const interactionDate = z.union([z.date(), z.string().max(64)]);

/**
 * `logInteraction`. `source`, `direction` and `aiSummary` are here because Orbit's own
 * follow-up and outreach paths log through this action (`completeFollowUpWithTouch`,
 * outreach's message log). `externalId` and `noteBatchId` are not: only importers and the
 * capture save set them, and they call `logInteractionForUser` directly.
 */
export const logInteractionInputSchema = z
  .object({
    contactId: boundaryId,
    rawNotes: boundaryText.optional(),
    aiSummary: boundaryText.optional(),
    topics: boundaryTextList.optional(),
    actionItems: boundaryTextList.optional(),
    interactionType: interactionType.optional(),
    source: z.string().max(200).optional(),
    interactionDate: interactionDate.optional(),
    parseDateFromNotes: z.boolean().optional(),
    direction: z.enum(["in", "out"]).nullable().optional(),
  })
  .strict();

/** `updateInteraction`: the interaction detail sheet's edit form. */
export const interactionEditSchema = z
  .object({
    rawNotes: boundaryText.optional(),
    aiSummary: boundaryText.optional(),
    actionItems: boundaryTextList.optional(),
    interactionType: interactionType.optional(),
    interactionDate: interactionDate.optional(),
    parseDateFromNotes: z.boolean().optional(),
  })
  .strict();
