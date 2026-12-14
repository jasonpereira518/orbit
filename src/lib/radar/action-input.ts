import { z } from "zod";
import { isUuid } from "@/lib/input/ids";
import { parseClientDate } from "@/lib/input/dates";
import { TEXT_LIMITS } from "@/lib/input/text";
import { SCHEDULE_DAYS, SNOOZE_DAYS, type SnoozeLength } from "@/lib/radar/actions-core";
import { RECOMMENDATION_KINDS } from "@/lib/radar/types";

/**
 * The shapes `/radar`'s Server Actions accept (`src/actions/radar.ts`), checked before any of
 * it runs: a Server Action is a public POST endpoint, and its parameter types are not enforced.
 * Objects are `.strict()`, so a key the page never sends is refused. Value-level rules stay in
 * the lib (`parsePushSubscription` still refuses a private-network push endpoint).
 */

/** A `recommendations` row id. A malformed one would reach a `uuid` column and 500. */
const recommendationId = z.string().refine(isUuid, { message: "Not a recommendation id" });

export const scheduleFromRecommendationSchema = z
  .object({ id: recommendationId, days: z.literal(SCHEDULE_DAYS) })
  .strict();

export const snoozeRecommendationSchema = z
  .object({
    id: recommendationId,
    length: z.enum(Object.keys(SNOOZE_DAYS) as [SnoozeLength, ...SnoozeLength[]]),
  })
  .strict();

/** Any card kind; `setRadarAutopilot` still answers in words for a kind autopilot skips. */
export const setRadarAutopilotSchema = z
  .object({ kind: z.enum(RECOMMENDATION_KINDS), on: z.boolean() })
  .strict();

/** What `PushSubscription.toJSON()` gives. `parsePushSubscription` then checks the endpoint. */
export const pushSubscriptionSchema = z
  .object({
    endpoint: z.string().max(1_000),
    expirationTime: z.number().nullish(),
    keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }).strict(),
  })
  .strict();

/** Overrides for a suggested invite. Blank means "use the card's own". */
export const calendarInviteOverridesSchema = z
  .object({
    startTime: z
      .string()
      .max(64)
      .refine((v) => v === "" || parseClientDate(v) !== null, { message: "Not a date" })
      .optional(),
    title: z.string().max(TEXT_LIMITS.title).optional(),
    agenda: z.string().max(TEXT_LIMITS.description).optional(),
  })
  .strict()
  .optional();

export const confirmCalendarInviteSchema = z
  .object({ recommendationId, overrides: calendarInviteOverridesSchema })
  .strict();
