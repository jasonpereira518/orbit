/**
 * The input boundary of `searchDashboardContacts` (`src/actions/search.ts`), the people search
 * behind the floating ask bar and the constellation's search box (including its "Not on the
 * chart" list). The query is a plain string, bounded here because it is ranked against every
 * contact. The ask bar runs this search on what is typed into the chat box, which takes up to
 * `CHAT_QUESTION_MAX_CHARS`, so the ceiling sits above that and a long question keeps working.
 * The options object is strict (the audit H-01 lesson). The action still clamps the
 * limit to 1–80, and a blank query still returns nothing.
 *
 * Pure (zod only), so smoke tests can import it without a database.
 */
import { z } from "zod";
import { CHAT_QUESTION_MAX_CHARS } from "@/lib/chat-question";

export const dashboardSearchInputSchema = z.strictObject({
  query: z.string().max(CHAT_QUESTION_MAX_CHARS * 2),
  options: z.strictObject({ limit: z.number().optional() }).optional(),
});
