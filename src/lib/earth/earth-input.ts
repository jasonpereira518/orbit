/**
 * The input boundary of `src/actions/earth.ts`. A Server Action is a public POST endpoint, so
 * these hold the shape and the size before anything runs. Pure (zod only), for the smoke tests.
 */
import { z } from "zod";

export const earthPeopleInputSchema = z.strictObject({
  place: z.number().int().min(0).max(1_000_000).nullable(),
  page: z.number().int().min(0).max(5_000),
});
export const earthSearchInputSchema = z.string().max(120);
