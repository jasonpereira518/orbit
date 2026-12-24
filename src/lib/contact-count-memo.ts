/**
 * How many contacts each account has, kept for a minute.
 *
 * A people search weighs every word by the share of the network that has it, so it needs the
 * size of the network, and counting meant reading every row of the account again on each search.
 * The count only sets what a word weighs and how the search goes about it, never who is looked
 * at: with one that is a minute old, somebody just added is found all the same. Leaf module, as
 * `duplicate-count-memo.ts` is, and kept the same way.
 */
const TTL_MS = 60_000;
const MAX_ENTRIES = 500;
const memo = new Map<string, { at: number; count: number }>();

export function rememberedContactCount(userId: string): number | undefined {
  const hit = memo.get(userId);
  return hit && Date.now() - hit.at < TTL_MS ? hit.count : undefined;
}

export function rememberContactCount(userId: string, count: number): void {
  // Taken out first, so that an account counted again is the newest and not the next to go.
  memo.delete(userId);
  if (memo.size >= MAX_ENTRIES) memo.delete(memo.keys().next().value!);
  memo.set(userId, { at: Date.now(), count });
}

/** Drop the count of one account, or everyone's. For tests. */
export function forgetContactCount(userId?: string): void {
  if (userId) memo.delete(userId);
  else memo.clear();
}
