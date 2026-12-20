/**
 * The input boundary of `refreshConstellationBatch` (`src/actions/graph.ts`): the cursor the
 * previous tick returned. A Server Action is a public POST endpoint, so this is the SHAPE gate
 * `parseInput` runs first: the four keys the refresh loop sends and nothing else (strict, the
 * audit H-01 lesson), with the right types.
 *
 * The action keeps its own value checks after this: the cursor must be a contact uuid ("Invalid
 * refresh cursor"), counts that aren't non-negative whole numbers are ignored, and the page size
 * is clamped to 1–20.
 *
 * Pure (zod only), so smoke tests can import it without a database.
 */
import { z } from "zod";

export const constellationRefreshInputSchema = z
  .strictObject({
    after: z.string().max(64).nullish(),
    processed: z.number().optional(),
    total: z.number().optional(),
    limit: z.number().optional(),
  })
  .optional();

/**
 * The input boundary of `refreshGraphData`: the version token the chart's payload carries
 * (`constellation-version.ts`), or null for a payload that has none. Short and of a fixed
 * alphabet, since it is only ever compared.
 */
export const graphVersionInputSchema = z
  .string()
  .max(80)
  .regex(/^[0-9.]+$/)
  .nullable();
