import { z } from "zod";

/**
 * What the browser may send to the meeting actions (`src/actions/meetings.ts`). Mirrors the
 * parameter types the actions declared. Before this, `recorderId: 5` or `attendees: "everyone"`
 * created a session row with those values in it.
 */

const optionalText = z.string().nullish();

export const createMeetingSessionSchema = z.object({
  title: optionalText,
  attendees: z.array(z.object({ name: z.string(), email: optionalText })).optional(),
  includesMic: z.boolean(),
  captureSurface: optionalText,
  recorderId: z.string(),
  calendarEventKey: optionalText,
  calendarSeriesId: optionalText,
  calendarAgenda: optionalText,
});

export const analyzeMeetingSessionSchema = z.object({
  id: z.string(),
  opts: z
    .object({
      force: z.boolean().optional(),
      localDateIso: z.string().optional(),
      notes: z.string().optional(),
    })
    .default({}),
});

export const relabelMeetingSpeakerSchema = z.object({
  id: z.string().max(64),
  from: z.string().min(1).max(80),
  to: z.string().min(1).max(200),
  /** Undo: exactly the lines the rename changed. */
  seqs: z.array(z.number().int().min(0).max(10_000)).max(10_000).optional(),
});

/**
 * `saveMeetingDetails`: a rename and the attendee list. Strict (a key the action never reads is
 * refused) and bounded well past what `updateMeetingDetails` keeps, which still trims a title to
 * 200 characters, a name to 120, an email to 254 and the list to 50 people.
 */
export const meetingDetailsSchema = z.strictObject({
  title: z.string().max(2_000).nullish(),
  attendees: z
    .array(z.strictObject({ name: z.string().max(1_000), email: z.string().max(1_000).nullish() }))
    .max(500)
    .optional(),
});
