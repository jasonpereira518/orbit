/**
 * The input boundary of `src/actions/earth.ts`. A Server Action is a public POST endpoint, so
 * these hold the shape and the size before anything runs. Pure (zod only), for the smoke tests.
 */
import { z } from "zod";
import { MOST_FLYERS } from "@/lib/earth/flight";

/** The people whose stars fly to their cities. */
export const earthFlyersInputSchema = z.array(z.uuid()).max(MOST_FLYERS);
export const earthPeopleInputSchema = z.strictObject({
  /** Below zero is a town inside an area: `group-places.ts`. */
  place: z.number().int().min(-1_000_000).max(1_000_000).nullable(),
  page: z.number().int().min(0).max(5_000),
});
export const earthSearchInputSchema = z.string().max(120);
