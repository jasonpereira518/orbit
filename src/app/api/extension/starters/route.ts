import { after } from "next/server";
import type {
  StartersRequest,
  StartersResponse,
} from "@/lib/extension/contract";
import { startersRequestSchema } from "@/lib/extension/contract.schema";
import { extensionRoute, preflight } from "@/lib/extension/http";
import { buildStarterContext } from "@/lib/extension/resolve";
import { generateConversationStarters } from "@/lib/conversation-starters";
import { keepFingerprint } from "@/lib/own-words-store";
import { reportError } from "@/lib/report-error";
import { loadWritingInstructions } from "@/lib/writing-instructions-store";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Upgrade the heuristic seed from /resolve with AI-written suggestions.
 *
 * This route never returns 5xx for an AI failure. No provider key, a rate
 * limit, a timeout, malformed output — all of it degrades to the heuristics
 * with `degraded: true` and a 200, because having no key is a normal state for
 * a fraction of users rather than an error worth showing them.
 */
export const POST = extensionRoute<StartersRequest, StartersResponse>({
  schema: startersRequestSchema,
  cost: "ai",
  action: "starters",
  siteOf: (input) => input.page.site,
  handler: async ({ userId, input }) => {
    const [ctx, writingInstructions] = await Promise.all([
      buildStarterContext(userId, input.page, input.contactId),
      // From the signed-in user's own row, never from the request: the extension client has
      // no field for it, so a page cannot supply one. The starters cache keys on the whole
      // prompt, so a change to the notes refreshes the starters on its own.
      loadWritingInstructions(userId).catch(() => null),
    ]);
    const result = await generateConversationStarters(userId, { ...ctx, writingInstructions }, input.limit ?? 3);
    // Copied from the panel and sent on LinkedIn, nothing else would say these were Orbit's when
    // they come back in an import. The heuristic ones are the same few sentences for everybody.
    const written = result.starters.filter((starter) => starter.source === "ai");
    if (written.length) {
      after(() =>
        Promise.all(written.map((starter) => keepFingerprint(userId, starter.text))).catch((err) =>
          reportError(err, { where: "extension.starters.keep-fingerprint", userId, level: "warning" })
        )
      );
    }
    return result;
  },
});

export const OPTIONS = preflight;
