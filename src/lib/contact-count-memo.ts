/**
 * How many contacts each account had when a search last counted them.
 *
 * A people search weighs every word by the share of the network that has it, so it needs the
 * size of the network, and counting meant reading every row of the account again on each search.
 * For that a count is good for a minute, or until contacts are added or removed: whatever does
 * either calls `contactCountChanged` when it is done. Another server process is not told, and may
 * weigh the words of a search by the old count for the rest of that minute.
 *
 * How a search is best gone about depends on the size as well, and there an older count will do.
 * Neither says who is looked at, so somebody just added is found all the same. Leaf module, as
 * `duplicate-count-memo.ts` is.
 */
const TTL_MS = 60_000;
const MAX_ENTRIES = 500;

type Entry = {
  count?: number;
  /** When it was counted, as long as nothing has changed since. */
  at?: number;
  /** The last change to the account's contacts, as `changes` numbers them. */
  changed: number;
};

type Memo = {
  accounts: Map<string, Entry>;
  /** How many changes there were, to any account. */
  changes: number;
  /** The last change to any account that is no longer kept. */
  changedUnkept: number;
};

// On `globalThis`, since pages and routes have a copy each of this module: what one of them adds
// changes the count of the other.
const memo = ((globalThis as unknown as { orbitContactCounts?: Memo }).orbitContactCounts ??= {
  accounts: new Map(),
  changes: 0,
  changedUnkept: 0,
});

/** The count, if it was made in the last minute and holds. */
export function rememberedContactCount(userId: string): number | undefined {
  const entry = memo.accounts.get(userId);
  return entry?.at !== undefined && Date.now() - entry.at < TTL_MS ? entry.count : undefined;
}

/** The last count, however long ago it was made and whatever has changed since. */
export function lastContactCount(userId: string): number | undefined {
  return memo.accounts.get(userId)?.count;
}

/** To be asked before the database is asked for a count, and handed in with it. */
export function contactChanges(): number {
  return memo.changes;
}

/** Keeps a count, unless the account's contacts have changed after `changes`: it may be from before. */
export function rememberContactCount(userId: string, count: number, changes: number): void {
  const changed = lastChange(userId);
  if (changed <= changes) keep(userId, { count, at: Date.now(), changed });
}

/** There are at least so many. That is no count, but enough to go by in how to search. */
export function rememberAtLeast(userId: string, count: number): void {
  keep(userId, { count, changed: lastChange(userId) });
}

/** For whatever adds or removes contacts, once it is done: a count made meanwhile may lack them. */
export function contactCountChanged(userId: string): void {
  keep(userId, { count: lastContactCount(userId), changed: ++memo.changes });
}

function lastChange(userId: string): number {
  return memo.accounts.get(userId)?.changed ?? memo.changedUnkept;
}

function keep(userId: string, entry: Entry): void {
  const { accounts } = memo;
  // Taken out first, so that an account heard of again is the newest and not the next to go.
  accounts.delete(userId);
  if (accounts.size >= MAX_ENTRIES) {
    const [oldest, { changed }] = accounts.entries().next().value!;
    memo.changedUnkept = Math.max(memo.changedUnkept, changed);
    accounts.delete(oldest);
  }
  accounts.set(userId, entry);
}

/** Drops every account's count. For tests. */
export function forgetContactCount(): void {
  memo.accounts.clear();
  memo.changedUnkept = memo.changes;
}
