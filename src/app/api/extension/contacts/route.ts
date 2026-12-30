import { after } from "next/server";
import type {
  ContactSearchResponse,
  SaveContactRequest,
  SaveContactResponse,
} from "@/lib/extension/contract";
import { saveContactRequestSchema } from "@/lib/extension/contract.schema";
import { extensionRoute, preflight } from "@/lib/extension/http";
import { keywordSearch } from "@/lib/extension/search";
import { saveContactFromExtension } from "@/lib/extension/writes";

export const dynamic = "force-dynamic";

/** Create a contact, or merge the page's fields into an existing one. */
export const POST = extensionRoute<SaveContactRequest, SaveContactResponse>({
  schema: saveContactRequestSchema,
  action: "save_person",
  siteOf: (input) => input.page.site,
  handler: ({ userId, input }) => saveContactFromExtension(userId, input, after),
});

/**
 * Keyword lookup, so the user can link a page to someone Orbit stored under a
 * different name. Without this, a `none` result is a dead end whenever the
 * stored record doesn't match what the page says.
 */
export const GET = extensionRoute<undefined, ContactSearchResponse>({
  handler: async ({ userId, req }) => {
    const q = new URL(req.url).searchParams.get("q")?.trim() ?? "";
    return { results: q ? await keywordSearch(userId, q) : [] };
  },
});

export const OPTIONS = preflight;
