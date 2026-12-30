"use server";

import { requireUserId } from "@/lib/auth";
import { rankContacts } from "@/lib/contact-ranking";
import { toKeywordHits } from "@/lib/search-adapter";
import type { KeywordSearchHit } from "@/lib/keyword-search";
import { parseInput } from "@/lib/action";
import { UserFacingError } from "@/lib/errors";
import { dashboardSearchInputSchema } from "@/lib/dashboard-search-input";

export async function searchDashboardContacts(
  query: string,
  options?: { limit?: number }
): Promise<KeywordSearchHit[]> {
  const parsed = parseInput(dashboardSearchInputSchema, { query, options }, "search.searchDashboardContacts");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const q = parsed.value.query.trim();
  if (!q) return [];

  const limit = Math.min(Math.max(parsed.value.options?.limit ?? 12, 1), 80);
  const userId = await requireUserId();
  const ranked = await rankContacts(userId, q, limit);
  return toKeywordHits(ranked, q);
}
