/**
 * The input boundary of the ICS calendar-subscription Server Actions (`src/actions/calendar.ts`).
 *
 * A Server Action is a public POST endpoint, so its arguments are whatever got posted. These
 * schemas are the SHAPE gate `parseInput(schema, …)` runs first: the right keys (`.strict()`, so
 * a key the subscribe panel never sends is refused, the audit H-01 lesson), the right types and
 * bounded strings.
 *
 * The feed URL is only type- and length-checked here. Everything that decides whether a link is
 * acceptable stays where it was and still runs after this: `normalizeIcsUrl` (https only, the
 * Google "public address" hint) and, on every fetch, the SSRF guard in `guardedFetchText`.
 *
 * Pure (zod only), so smoke tests can import it without a database.
 */
import { z } from "zod";

const icsUrl = z.string().max(2_048);
const label = z.string().max(500);
/** RFC 5321's longest address. */
const selfEmail = z.string().max(320);

export const addCalendarSubscriptionInputSchema = z
  .object({ icsUrl, label: label.optional(), selfEmail: selfEmail.optional() })
  .strict();

export const updateCalendarSubscriptionInputSchema = z
  .object({
    label: label.optional(),
    icsUrl: icsUrl.optional(),
    selfEmail: selfEmail.nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .strict();
