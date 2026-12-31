/**
 * Keep the VALUES of a failed database statement out of every place an error is written.
 *
 * Drizzle wraps each failed statement in `DrizzleQueryError("Failed query: <sql>\nparams:
 * <values>")`, and the values are whatever the statement was writing: a note about a named
 * person, a transcript passage, a phone number. That message went verbatim to Vercel's logs,
 * to Sentry (whose scrubber only removed email addresses), into `error_events.message`, and
 * — for an uncaught error with no Sentry DSN — into a Slack message.
 *
 * The SQL text itself is kept: it names the table and columns, which is what debugging
 * needs. Everything after `params:` goes. Every error around and under the failed query is
 * rebuilt from a few known fields, because Postgres puts the offending values in `detail`
 * ("Key (email)=(…) already exists") and the driver copies them onto the error object. In
 * production a grouped write (`runAtomicWrite`) throws that object by itself, with no failed
 * query around it, so those fields are looked for too.
 *
 * Import-free on purpose: the server, edge and browser Sentry configs all load
 * `sentry-scrub.ts`, which uses this.
 */

const PARAMS_TAIL = /(Failed query: [\s\S]*?)\nparams: [\s\S]*$/;

/** The text with any `params:` tail of a failed-query message replaced. */
export function redactQueryParams(text: string): string {
  return text.replace(PARAMS_TAIL, "$1\nparams: [redacted]");
}

/** As many causes as Sentry follows. */
const MAX_CAUSES = 5;
/** Where Postgres quotes the row, or a statement that has it. */
const VALUE_FIELDS = ["detail", "where", "internalQuery"];
/** The last three are names from the schema. */
const KEPT_FIELDS = ["code", "status", "digest", "constraint", "table", "column"];

function holdsValues(link: unknown): boolean {
  if (typeof link === "string") return redactQueryParams(link) !== link;
  if (typeof link !== "object" || link === null) return false;
  if (VALUE_FIELDS.some((field) => typeof Reflect.get(link, field) === "string")) return true;
  return link instanceof Error && holdsValues(String(link.message));
}

/** One link of a chain again, with `cause` under it and none of its fields but the known ones. */
function withoutValues(link: unknown, cause: unknown): unknown {
  if (typeof link === "string") return redactQueryParams(link);
  // Whatever a driver threw that is no Error: its fields can be the row.
  if (!(link instanceof Error)) return typeof link === "object" && link !== null ? "[redacted]" : link;
  const text = String(link.message);
  const message = redactQueryParams(text);
  const copy = cause === undefined ? new Error(message) : new Error(message, { cause });
  copy.name = link.name;
  // Not a replacement string: SQL can hold `$&`, which would put the values back.
  copy.stack = link.stack?.replace(text, () => message);
  for (const field of KEPT_FIELDS) {
    const value: unknown = Reflect.get(link, field);
    if (typeof value === "string" || typeof value === "number") Reflect.set(copy, field, value);
  }
  return copy;
}

/**
 * The error to hand to a logger or Sentry in place of `err`. When it, or one of its first five
 * causes, holds a failed statement's values, all of them come back as copies without, and any
 * cause after those is dropped unread. Anything else is returned untouched. Never mutates
 * `err`: the caller may still be reading its message.
 */
export function redactDbError(err: unknown): unknown {
  const chain: unknown[] = [];
  let next = err;
  while (next !== undefined && chain.length <= MAX_CAUSES && !chain.includes(next)) {
    chain.push(next);
    next = next instanceof Error ? next.cause : undefined;
  }
  if (!chain.some(holdsValues)) return err;
  return chain.reduceRight<unknown>((cause, link) => withoutValues(link, cause), undefined);
}
