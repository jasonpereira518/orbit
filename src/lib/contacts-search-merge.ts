/**
 * Folding a search's background enrichment into the list already on screen. Pure and
 * DOM-free, so `scripts/smoke-contacts-search-enrichment.ts` can hold it to the one-shot
 * result without a browser. Client-safe: types only from `contacts-page`.
 *
 * The enrichment carries the FINAL first page (`order`). Applying it replaces the list with
 * that page, with one exception that exists so nothing moves under a hand: the first
 * `frozen` rows of what is on screen (through the row being hovered or focused) keep their
 * places, and the rest follow in final order. `frozen = 0` is the exact one-shot result.
 */
import type { ContactsSearchEnrichment } from "@/lib/contacts-page";

export function mergeSearchEnrichment<T extends { id: string; matchReason?: string | null }>(
  current: readonly T[],
  enrichment: Pick<ContactsSearchEnrichment, "order" | "rows" | "matchReasons">,
  frozen = 0,
  /**
   * The lexical page this enrichment was computed against, when it is not what is on screen
   * (a refresh of the same search keeps the previous final list up until this lands). Its rows
   * are fresher than `current`'s, and `enrichment.rows` leaves them out.
   */
  lexicalRows: readonly T[] = []
): T[] {
  // Freshest copy of each row wins: the enrichment's own, then the lexical page's, then ours.
  const byId = new Map<string, T>(current.map((c) => [c.id, c]));
  for (const row of lexicalRows) byId.set(row.id, row);
  for (const row of enrichment.rows as unknown as T[]) byId.set(row.id, row);

  const withReason = (c: T): T => {
    const reason = enrichment.matchReasons[c.id] ?? null;
    return (c.matchReason ?? null) === reason ? c : { ...c, matchReason: reason };
  };

  // Nothing widened the page and nothing moved: the lexical page is the final one.
  if (!enrichment.order) {
    const base = lexicalRows.length ? lexicalRows : current;
    return base.map((c) => withReason(byId.get(c.id) ?? c));
  }

  // A held row stays only while this search has it, in its first list or its final order (a refresh
  // may have dropped it). The first list can hold ranked people whom the final order leaves out.
  const stillHere = lexicalRows.length ? new Set([...lexicalRows.map((r) => r.id), ...enrichment.order]) : null;
  const keep = current.slice(0, Math.max(0, frozen)).filter((c) => !stillHere || stillHere.has(c.id));
  const seen = new Set(keep.map((c) => c.id));
  const out = keep.map((c) => withReason(byId.get(c.id)!));
  for (const id of enrichment.order) {
    if (seen.has(id)) continue;
    const row = byId.get(id);
    // An id the server ranked but no row was sent for cannot be drawn; skipping it keeps the
    // list consistent rather than throwing.
    if (!row) continue;
    seen.add(id);
    out.push(withReason(row));
  }
  return out;
}
