/**
 * What an error may say once it is saved for Jason to read. The privacy page promises that no
 * note is saved with it, and names and addresses are kept out as well.
 *
 * Two layers keep that. This one hides what can be recognised: a failed statement's values,
 * anything in quotes, addresses, numbers that could be a phone's, keys. It can't tell a name in
 * no quotes from any other word, so the other layer is that Orbit's own errors never put a
 * person's content in their message.
 */
import { createHash } from "node:crypto";
import { splitReference } from "@/lib/errors";
import { API_HOST, scrubText } from "@/lib/sentry-scrub";

const CAUSE_MAX = 500;
const WORDS_MAX = 200;
/** Enough to tell which statement it was, and to leave room for the driver's reason. */
const SQL_MAX = 120;
/** How much of a message is read at all. Every pattern here and in `scrubText` runs on this much. */
const READ_MAX = 2_000;
const MAX_CAUSES = 3;
/** Shorter than any cleaned text that was cut, however much `problemKey` takes out of it. */
const KEY_MAX = 250;

const HIDDEN = "“…”";
const FAILED_QUERY = "Failed query: ";

const CLOSES: Record<string, string> = { "“": "”", "‘": "’", "”": "”", "’": "’", '"': '"', "'": "'", "`": "`" };
const WORD = /[\p{L}\p{M}\p{N}_]/u;
const BEFORE_OPENING = /[\s([{<=:,;/|+&—-]/;
const AFTER_CLOSING = /[\s)\]}>,.;:!?…]/;

const isWord = (char: string | undefined) => char !== undefined && WORD.test(char);

/** `isn’t`, and the one after a closed quote: `“Ada”’s`. */
function isApostrophe(text: string, i: number): boolean {
  if (text[i] !== "'" && text[i] !== "’") return false;
  if (isWord(text[i - 1])) return isWord(text[i + 1]);
  return i > 0 && !/\s/.test(text[i - 1]) && text[i + 1] === "s" && !isWord(text[i + 2]);
}

function opensQuote(text: string, i: number): boolean {
  const mark = text[i];
  if (!(mark in CLOSES) || isApostrophe(text, i)) return false;
  // `the users' list`, and a closing mark whose opening one isn't here.
  if (mark === "'" || mark === "’" || mark === "”") return !isWord(text[i - 1]);
  return true;
}

/** Whether a mark that opens and closes alike looks, from what is around it, like it opens. */
function looksOpening(text: string, i: number): boolean {
  const next = text[i + 1];
  if (next === undefined || AFTER_CLOSING.test(next)) return false;
  return i === 0 || BEFORE_OPENING.test(text[i - 1]) || (isWord(next) && !isWord(text[i - 1]));
}

/**
 * Where the quote that opens at `start` ends, or -1. Its own kind of mark may be inside it, in
 * pairs (`"Ada "the great" Lovelace"`) or alone (`'the users' notes'`): of two marks that could
 * both close it the later one does, since a few words too many are better than a name too few.
 * In JSON a mark that is part of the value has a backslash before it.
 */
function endOfQuote(text: string, start: number): number {
  const open = text[start];
  const close = CLOSES[open];
  const isEscaped = (i: number) => text[i - 1] === "\\";
  let depth = 1;
  let end = -1;
  for (let i = start + 1; i < text.length; i++) {
    const char = text[i];
    if ((char !== open && char !== close) || isApostrophe(text, i)) continue;
    if (isEscaped(i) && !isEscaped(start)) continue;
    const opens = open === close ? looksOpening(text, i) : char === open;
    if (end !== -1) {
      if (opens) return end;
      end = i;
    } else if (opens) {
      depth++;
    } else if (--depth === 0) {
      end = i;
    }
  }
  return end;
}

/** `contacts_user_email_uidx` and `c.user_id`, but not `ada_lovelace_cv.pdf`. */
const IDENTIFIER = /^[A-Za-z0-9_.]*_[A-Za-z0-9_]*$/;
const PLAIN_NAME = /^[A-Za-z0-9_.]+$/;
const NAMES_CODE = /\b(?:column|relation|constraint|table|index|property|reading|evaluating|module|function)\s+$/i;

/** Every quoted value as `“…”`. With `keepCode`, one that names a part of the code or the database stays. */
function hideQuoted(text: string, keepCode: boolean): string {
  let out = "";
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (!opensQuote(text, i)) continue;
    const end = endOfQuote(text, i);
    if (end === -1) return out + text.slice(from, i) + HIDDEN;
    const value = text.slice(i + 1, end);
    const isCode =
      keepCode &&
      (IDENTIFIER.test(value) || (PLAIN_NAME.test(value) && NAMES_CODE.test(text.slice(Math.max(0, i - 20), i))));
    out += text.slice(from, i) + (isCode ? text.slice(i, end + 1) : HIDDEN);
    from = end + 1;
    i = end;
  }
  return out + text.slice(from);
}

/** In SQL single quotes hold text, and double quotes a name from the schema. */
function hideSqlText(sql: string): string {
  return sql.replace(/'(?:[^']|'')*(?:'|$)|"([^"]*)(?:"|$)/g, (whole, name?: string) =>
    name !== undefined && PLAIN_NAME.test(name) ? whole : HIDDEN
  );
}

/** JSON.parse quotes the text around the fault, whose own quotes can't be told from its. */
const JSON_EXCERPT = /Unexpected token [\s\S]{1,80}? is not valid JSON/g;
/** `scrubText` knows ASCII addresses only, and leaves the "jos" of one that starts "josé". */
const EMAIL = /[^\s"“”‘’`<>()[\],;:=/]{0,64}(?:\[email\]|(?:@|%40)(?:[\p{L}\p{N}-]{1,63}\.){1,8}\p{L}{2,})/gu;
/** With a scheme, with a path, on a common ending, or where a network's or a certificate's error names its host. */
const ADDRESS =
  /(?:\b[a-z][a-z\d+.-]{1,20}:\/\/|\bwww\.)[^\s"“”<>]*[^\s"“”<>.,;:!?)]|\b(?:[\w-]{1,63}\.){1,8}(?:[a-z]{2,}\/[^\s"“”<>]*[^\s"“”<>.,;:!?)]|(?:com|org|net|edu|gov)\b)|(?<=\b(?:(?:ENOTFOUND|EAI_AGAIN|address:|Host:) |DNS:))[^\s,;)]+/gi;
/** Longer than any id of Orbit's or a provider's that is worth reading. */
const LONG_RUN = /[\w~-]{40,}/g;
/** Seven digits or more, however they are grouped, with an extension. An id and a date, which also look so, stay. */
const NUMBER =
  /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|(?<![\w.])(?:\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d[\d:.]*Z?)?(?![\d-])|([+(]{0,2}\d(?:[\s()./\u2010-\u2015-]{0,3}\d){6,}(?: ?(?:x|ext\.?) ?\d{1,6})?)(?!\w))/gi;

/** What a person could be found by, in no quotes. `scrubText` leaves these to an error that helps. */
function hideBare(text: string): string {
  return text
    .replace(EMAIL, "[email]")
    .replace(ADDRESS, (address) => {
      const host = address.replace(/^[a-z][a-z\d+.-]*:\/\//i, "").replace(/\.?(?:[/:?#][\s\S]*)?$/, "");
      return API_HOST.test(host) ? address : "[address]";
    })
    .replace(LONG_RUN, (run) => (/\d/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run) ? "[token]" : run))
    .replace(NUMBER, (whole, phone?: string) => (phone === undefined ? whole : "[number]"));
}

/**
 * The start of a text, without the half of a word that the cut leaves: it could be half an address.
 * What follows the first quote goes too. The quote may end past the cut, as may the JSON around it,
 * and a mark inside it (`6'2" tall`) would pass for its end. A failed query keeps its quotes: they
 * hold names from the schema, and `redactQueryParams` finds its values.
 */
function shorten(text: string, keepQuery = false): string {
  if (text.length <= READ_MAX) return text;
  let start = text.slice(0, READ_MAX);
  const lastGap = Math.max(start.lastIndexOf(" "), start.lastIndexOf("\n"));
  if (lastGap > 0) start = start.slice(0, lastGap);
  const query = keepQuery ? start.indexOf(FAILED_QUERY) : -1;
  for (let i = 0; i < start.length && i !== query; i++) {
    if (opensQuote(start, i)) return start.slice(0, i) + HIDDEN;
  }
  return start;
}

/** On one line. The database takes no NUL, and no half of an emoji. */
const oneLine = (text: string) => text.replace(/[\s\p{Cc}]+/gu, " ").trim();
const cut = (text: string, max: number) => text.slice(0, max).toWellFormed();

function cleanMessage(message: string): string {
  const text = scrubText(shorten(message, true));
  const at = text.indexOf(FAILED_QUERY);
  const own = hideQuoted((at === -1 ? text : text.slice(0, at)).replace(JSON_EXCERPT, `Unexpected token ${HIDDEN} is not valid JSON`), true);
  if (at === -1) return oneLine(hideBare(own));
  const sql = oneLine(hideBare(hideSqlText(text.slice(at + FAILED_QUERY.length).split(/(?:\n|\\n)params: /)[0])));
  return oneLine(`${hideBare(own)} ${FAILED_QUERY}${sql.length > SQL_MAX ? `${sql.slice(0, SQL_MAX)}…` : sql}`);
}

const SHORT_CODE = /^[\w.-]{1,40}$/;
const shortCode = (value: unknown) => (typeof value === "string" && SHORT_CODE.test(value) ? value : undefined);

/** `AggregateError (code ECONNREFUSED)`: the only two fields worth having, when they are what they should be. */
function withFacts(name: string, thrown: object): string {
  const facts = ["code", "status"].flatMap((field) => {
    const value: unknown = Reflect.get(thrown, field);
    const fact = typeof value === "number" ? value : shortCode(value);
    return fact === undefined ? [] : [`${field} ${fact}`];
  });
  return facts.length ? `${name} (${facts.join(", ")})` : name;
}

function describeLink(link: unknown): string {
  if (link instanceof Error) {
    const name = shortCode(link.name) ?? "Error";
    const message = typeof link.message === "string" ? cleanMessage(link.message) : "";
    return message ? `${name}: ${message}` : withFacts(name, link);
  }
  if (typeof link === "function" || (typeof link === "object" && link !== null)) {
    return withFacts(shortCode(Object.getPrototypeOf(link)?.constructor?.name) ?? "Object", link);
  }
  return cleanMessage(String(link)) || typeof link;
}

/** What is thrown can be anything: a getter that throws, a proxy that was revoked. */
function readable<T>(read: () => T, otherwise: T): T {
  try {
    return read();
  } catch {
    return otherwise;
  }
}

/**
 * `Name: message`, then ` ← Name: message` for each of three causes. Of an error only the name and
 * the message are read, so what a driver puts in its other fields (`redactDbError`) stays behind.
 */
export function cleanCause(err: unknown): string {
  const links: unknown[] = [err];
  while (links.length <= MAX_CAUSES) {
    const last = links[links.length - 1];
    const cause = readable(() => (last instanceof Error ? last.cause : undefined), undefined);
    if (cause === undefined || cause === null || links.includes(cause)) break;
    links.push(cause);
  }
  return cut(links.map((link) => readable(() => describeLink(link), "Unreadable error")).join(" ← "), CAUSE_MAX);
}

/** The words a person read. They never quote a part of the code, so everything in quotes goes. */
export function plainWords(words: string): string {
  const { message } = splitReference(oneLine(scrubText(shorten(words))));
  return cut(oneLine(hideBare(hideQuoted(message, false))), WORDS_MAX);
}

/** What a number between 400 and 599 may count, in Orbit's messages and in those of what it uses. */
const COUNTED = [
  "[kKMG]i?B|bytes?|px|characters?|chars?|tokens?|words?|lines?",
  "ms|milliseconds?|s|secs?|seconds?|mins?|minutes?|h|hours?|days?|weeks?|months?|years?",
  "times?|tries|attempts?|retries|calls?|requests?|steps?|credits?|of|more",
  "people|contacts?|guests?|attendees?|members?|recruiters?|users?|accounts?|connections?|companies",
  "messages?|emails?|notes?|events?|calendars?|reminders?|files?|folders?|docs?|documents?|photos?|images?|screenshots?|pages?",
  "rows?|records?|items?|things?|entries|results?|columns?|parameters?",
].join("|");

const LABELLED = /(?<=\b(?:HTTP|[Ss]tatus(?: ?[Cc]ode)?|[Cc]ode)[ :=]{1,2}-?|\b[Ee]rror #)\d+(?![\w-])/;
const IN_FRONT = /(?<=(?:^|← )(?:[\w.-]+: )?)[45]\d\d(?![\w-]|[.,:/]\d)/;
const FURTHER_ON = new RegExp(`(?<!\\w|\\d[-.,:/]|\\b(?:line|column|position) )[45]\\d\\d(?![\\w-]|[.,:/]\\d| (?:${COUNTED})\\b)`);
const ANY_OTHER =
  /\[number\]|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|(?<![A-Za-z\d])(?:[a-z]+_)+(?=[a-z]*[A-Z\d])[A-Za-z\d]{12,}|(?<![A-Za-z\d])[\dA-Fa-f]{8,}(?![A-Za-z\d])|\d+/;

/**
 * The group takes a number that says what went wrong, and hands it back: `HTTP 502`,
 * `code -32602`, `error #418`, or a bare 400 to 599. In front of a message that is a status
 * whatever follows, as in the AI providers' `500 status code (no body)`. Further on, as in `Google
 * Calendar 403`, it isn't one when it counts something (`412 people`, `412ms`), says where
 * (`line 412`) or is part of a longer number.
 */
const IDS_AND_NUMBERS = new RegExp(`(${LABELLED.source}|${IN_FRONT.source}|${FURTHER_ON.source})|${ANY_OTHER.source}`, "g");

/**
 * The same for every time one problem happens. `cause` comes from `cleanCause`. One that filled its
 * space was cut where the length of its ids and numbers put the end, so only its start counts.
 */
export function problemKey(place: string, cause: string): string {
  const shape = cause.slice(0, CAUSE_MAX).replace(IDS_AND_NUMBERS, (_whole, said?: string) => said ?? "#");
  return createHash("sha256")
    .update(JSON.stringify([place, cause.length < CAUSE_MAX ? shape : shape.slice(0, KEY_MAX)]))
    .digest("hex")
    .slice(0, 16);
}
