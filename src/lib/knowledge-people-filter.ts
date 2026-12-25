import type { KnowledgePersonRow, KnowledgeSearchHit } from "@/lib/knowledge-people-types";

export type IndexedKnowledgePerson = {
  row: KnowledgePersonRow;
  /** Precomputed lowercased text for instant client-side substring matching. */
  haystack: string;
};

export type KnowledgeIndexEntry = {
  row: KnowledgePersonRow;
  snippet: string | null;
  where: string | null;
};

export type KnowledgeSort = "recent" | "fit" | "name";

/** Precompute normalized search strings once per server `rows` payload instead of per keystroke. */
export function indexKnowledgePeople(rows: readonly KnowledgePersonRow[]): IndexedKnowledgePerson[] {
  return rows.map((row) => ({
    row,
    haystack: [row.fullName, row.title, row.company, row.gist].filter(Boolean).join(" ").toLowerCase(),
  }));
}

/** Filter and sort the indexed rows, appending any server content-search hits beyond `rows`. */
export function filterKnowledgePeople(
  indexed: readonly IndexedKnowledgePerson[],
  hits: readonly KnowledgeSearchHit[],
  query: string,
  sort: KnowledgeSort
): KnowledgeIndexEntry[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const byId = new Map(hits.map((h) => [h.id, h]));
  const entries: KnowledgeIndexEntry[] = [];
  const loaded = new Set<string>();

  for (const { row, haystack } of indexed) {
    loaded.add(row.id);
    const hit = byId.get(row.id);
    const local = tokens.length === 0 || tokens.every((t) => haystack.includes(t));
    if (!local && !hit) continue;
    entries.push({ row, snippet: hit?.snippet ?? null, where: hit?.where ?? null });
  }

  // People the content search found who are beyond the loaded rows.
  for (const h of hits) {
    if (loaded.has(h.id)) continue;
    entries.push({
      row: {
        id: h.id,
        fullName: h.fullName,
        firstName: h.firstName,
        title: h.title,
        company: h.company,
        gist: null,
        hasPhoto: h.hasPhoto,
        fitCount: 0,
        lastInteractionAt: h.lastInteractionAt,
      },
      snippet: h.snippet,
      where: h.where,
    });
  }

  if (sort === "recent") return entries;
  const sorted = [...entries];
  if (sort === "name") sorted.sort((a, b) => a.row.fullName.localeCompare(b.row.fullName));
  else sorted.sort((a, b) => b.row.fitCount - a.row.fitCount);
  return sorted;
}
