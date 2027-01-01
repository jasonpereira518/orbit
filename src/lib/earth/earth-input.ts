/**
 * The input boundary of `src/actions/earth.ts`. A Server Action is a public POST endpoint, so
 * these hold the shape and the size before anything runs. Pure (zod only), for the smoke tests.
 */
import { z } from "zod";
import { FIELD_SOURCE_TIER, type FieldSource } from "@/lib/contact-fields";
import { MOST_FLYERS } from "@/lib/earth/flight";
import { TEXT_LIMITS } from "@/lib/input/text";

/** The people whose stars fly to their cities. */
export const earthFlyersInputSchema = z.array(z.uuid()).max(MOST_FLYERS);
export const earthPeopleInputSchema = z.strictObject({
  /** Below zero is a town inside an area: `group-places.ts`. */
  place: z.number().int().min(-1_000_000).max(1_000_000).nullable(),
  page: z.number().int().min(0).max(5_000),
});
export const earthSearchInputSchema = z.string().max(120);
/** What is typed, or picked, as someone's city. */
const city = z.string().max(120);
export const earthCityInputSchema = z.strictObject({ contactId: z.uuid(), text: city });
export const earthCityUndoInputSchema = z.strictObject({
  contactId: z.uuid(),
  text: city,
  before: z.strictObject({
    // As long as an import may make it, which is longer than the form allows.
    location: z.string().max(TEXT_LIMITS.shortParagraph).nullable(),
    stamp: z
      .strictObject({ s: z.enum(Object.keys(FIELD_SOURCE_TIER) as [FieldSource, ...FieldSource[]]), at: z.iso.datetime() })
      .nullable(),
  }),
});
