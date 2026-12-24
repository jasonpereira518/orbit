/**
 * How many contacts each account had when a search last counted them.
 *
 * A people search weighs every word by the share of the network that has it, so it needs the
 * size of the network, and counting meant reading every row of the account again on each search.
 * For that a count is good for a minute. How a search is best gone about depends on the size as
 * well, and there an older one will do. Neither says who is looked at, so somebody just added is
 * found all the same. Leaf module, as `duplicate-count-memo.ts` is, and kept the same way.
 */
const TTL_MS = 60_000;
const MAX_ENTRIES = 500;
const memo = new Map<string, { at: number; count: number }>();

/** The count, if it was made in the last minute. */
export function rememberedContactCount(userId: string): number | undefined {
  const hit = memo.get(userId);
  return hit && Date.now() - hit.at < TTL_MS ? hit.count : undefined;
}

/** The count, however long ago it was made. */
export function lastContactCount(userId: string): number | undefined {
  return memo.get(userId)?.count;
}

export function rememberContactCount(userId: string, count: number): void {
  // Taken out first, so that an account counted again is the newest and not the next to go.
  memo.delete(userId);
  if (memo.size >= MAX_ENTRIES) memo.delete(memo.keys().next().value!);
  memo.set(userId, { at: Date.now(), count });
}

/** Drop the count of one account, or everyone's. */
export function forgetContactCount(userId?: string): void {
  if (userId) memo.delete(userId);
  else memo.clear();
}
