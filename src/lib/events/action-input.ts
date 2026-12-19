import { z } from "zod";
import { TEXT_LIMITS } from "@/lib/input/text";
import type { AttendeeRole } from "@/lib/events/types";
import type { RecommendedEvent } from "@/lib/events/recommendations";

/**
 * The shapes the events surface's Server Actions accept (`src/actions/events.ts`).
 *
 * A Server Action is a public POST endpoint, so its TypeScript parameter types are only a
 * promise the browser is trusted to keep. These are the runtime gate: every object is
 * `.strict()`, so a key the form never sends (`userId`, `options`, …) is refused before any
 * of it runs. Value-level rules stay where they were — `optionalClientDate` still names a bad
 * date, `canonicalizeEventUrl` still cleans a link, `pickEventEdits` still copies field by field.
 */

/** Longest free text an event field keeps (`pickEventEdits` truncates to the same). */
export const EVENT_TEXT_MAX = 10_000;
export const EVENT_ATTENDANCE_MODES = ["offline", "online", "mixed"] as const;
export const EVENT_ROLES = ["attended", "hosted"] as const;
export const ATTENDEE_ROLES = ["attendee", "host", "speaker"] as const satisfies readonly AttendeeRole[];
const RECOMMENDED_PLATFORMS = ["luma", "eventbrite", "partiful", "web"] as const satisfies readonly RecommendedEvent["platform"][];

/** An ISO instant or date from the browser. Only its type and size are checked here. */
const clientDate = z.string().max(64);
const eventText = z.string().max(EVENT_TEXT_MAX);
const link = z.string().max(2_048);

export const createEventInputSchema = z
  .object({
    title: eventText,
    startsAt: clientDate.nullish(),
    venue: eventText.nullish(),
    city: eventText.nullish(),
    url: link.nullish(),
    role: z.enum(EVENT_ROLES).optional(),
    notes: eventText.nullish(),
  })
  .strict();

export const updateEventPatchSchema = z
  .object({
    title: eventText.optional(),
    startsAt: clientDate.nullish(),
    endsAt: clientDate.nullish(),
    venue: eventText.nullish(),
    city: eventText.nullish(),
    url: link.nullish(),
    description: eventText.nullish(),
    organizerName: eventText.nullish(),
    organizerUrl: link.nullish(),
    attendanceMode: z.enum(EVENT_ATTENDANCE_MODES).nullish(),
    notes: eventText.nullish(),
    role: z.enum(EVENT_ROLES).optional(),
  })
  .strict();

/** The edit-attendee dialog sends every field, `null` for a blank one. */
export const updateAttendeePatchSchema = z
  .object({
    fullName: z.string().max(TEXT_LIMITS.title).nullable(),
    email: z.string().max(320).nullable(),
    company: z.string().max(TEXT_LIMITS.title).nullable(),
    title: z.string().max(TEXT_LIMITS.title).nullable(),
    linkedinUrl: link.nullable(),
    xHandle: z.string().max(100).nullable(),
    attendeeRole: z.enum(ATTENDEE_ROLES).nullable(),
  })
  .strict();

export const repeatCoAttendeesOptionsSchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional(),
    includeWeak: z.boolean().optional(),
  })
  .strict()
  .optional();

/** A card from the Recommended tab, sent back whole (`listRecommendedEvents` builds it). */
export const recommendedEventSchema = z
  .object({
    id: z.string().max(100),
    title: eventText,
    description: eventText,
    startsAt: clientDate,
    endsAt: clientDate.nullish(),
    venue: eventText.nullable(),
    city: eventText.nullable(),
    attendanceMode: z.enum(EVENT_ATTENDANCE_MODES),
    url: link,
    coverImageUrl: link.nullish(),
    themeColor: z.string().max(64),
    organizerName: eventText.nullable(),
    platform: z.enum(RECOMMENDED_PLATFORMS),
    matchScore: z.number().finite(),
    matchReasons: z.array(eventText).max(100),
    topics: z.array(z.string().max(TEXT_LIMITS.listItem)).max(100),
    alreadyAdded: z.boolean(),
  })
  .strict();
