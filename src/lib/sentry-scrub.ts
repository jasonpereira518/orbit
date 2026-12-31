/**
 * What may leave for Sentry. Runs last, on every error, sampled trace and breadcrumb.
 *
 * `sendDefaultPii: false` sounds like it covers this and does not: the SDK still copies every
 * request header and cookie onto the event, and the full address of every request Orbit makes.
 * So the parts it fills in by itself are held to a list of what may pass (`KEPT_REQUEST`,
 * `KEPT_HEADERS`, `KEPT_PARAMS`, `API_HOST`), and a header, field or parameter added later stays
 * out until someone lets it in. `sentry-privacy.test.ts` reads what really arrives.
 *
 * Several of Orbit's URLs ARE the credential: the calendar feed (`/api/calendar/<token>`),
 * the phone scan handoff (`/scan/<token>`, `/api/scan/<token>/…`), the MCP URL key
 * (`/api/mcp/<key>`), the deep health view (`?token=`), and OAuth callbacks (`?code=`,
 * `?state=`). `sendDefaultPii: false` does not touch URLs, so without this an error on one
 * of those routes stored a working credential in a third-party dashboard — in the request
 * URL, the transaction name and every navigation/fetch breadcrumb.
 *
 * Error text gets the same treatment plus two more: email addresses (an error thrown over a
 * contact or a send names one) and key-shaped strings (`SECRET_PATTERNS`, the set the chat
 * output guard uses). `sendDefaultPii: false` covers neither.
 *
 * And the values of a failed database statement (`redactQueryParams`): a Drizzle error's
 * message ends with the bound parameters, which are often a note or a transcript about a
 * named person (privacy audit F-06). Names and prose cannot be pattern-matched, so they are
 * cut at the source.
 *
 * Only relative, import-free imports: loaded by the server, edge and browser Sentry configs alike.
 */
import { redactQueryParams } from "./db-error-redact";
import { SECRET_PATTERNS } from "./secret-patterns";

// A credential. Under `/waitlist/`, the front of somebody's email address; under `/logos/`, a company's domain.
const TOKEN_PATH = /(\/(?:calendar|scan|mcp|waitlist|logos)\/+)(?!\[)[^/?#]+/gi;
/**
 * The address parameters whose value may stay. Every other one keeps its name only.
 *
 * A list of what may stay and not of what to hide, because a parameter holds whatever the next
 * page needs: a contact's name (`/chat?name=`), a search, an OAuth code, a whole address with
 * all of these inside it (`redirect_url`). A list of what to hide misses the one somebody adds
 * tomorrow. Put a name on it only when its values are a fixed set, a number or a hash.
 */
const KEPT_PARAMS = new Set(
  (
    "_rsc as area category contactsPage credits dataset dir download dry endMs filter followUp format grain kind limit " +
    "minScore mode new page plan planet quiet range seq silent sort source startMs tab template tier upgraded v view window " +
    // What came of connecting an account: "connected", "error" or "pick".
    "eventbrite gmail google granola notion openrouter outlook"
  ).split(" ")
);
/** These name a record. The same names can carry a word, so only an id stays. */
const ID_PARAMS = new Set("contact contactId eventId focus id importId job p target thread".split(" "));
const PLAIN_VALUE = /^(?:[\w.,-]|%2C){0,40}$/i;
const RECORD_ID = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|user_\w+)$/i;
/** For `due`, a new reminder's day. The page reads nothing else there. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// Not up to an apostrophe: `encodeURIComponent` leaves it in a value ("O'Brien").
const PARAM = /([?&#])([^\s"<>?&#=]*)(?:=([^\s"<>&#]*))?/g;
/** The parameters of an address that was itself encoded. */
const ENCODED_PARAMS = /(%(?:25)*3F)[^\s"<>?&#]+/gi;
// Two addresses whose last part is the only thing protecting them: a file in public Blob (a
// photo of someone's notes, a screenshot, a contact's photo) and a Slack webhook.
const SECRET_ADDRESS =
  /(https?:\/\/(?:[\w-]+\.)*(?:blob\.vercel-storage|hooks\.slack)\.com(?::\d+)?\/[\w-]+\/)[^\s"<>]+/gi;
// `password=hunter2` in a message or an extra, not a URL parameter. Bounded by a word
// boundary and requiring a value of some length so prose ("secret: none") stays readable.
const KEY_VALUE =
  /\b(password|passwd|secret|client_secret|api[-_]?key|access_?token|refresh_?token|authorization)(\s*[:=]\s*)("[^"]{4,}"|'[^']{4,}'|(?:(?:basic|bearer|digest)\s+)?[^\s,;]{4,})/gi;
const COOKIE = /\b(cookie\s*[:=]\s*)[^\r\n"']{4,}/gi;
const BEARER = /\bbearer\s+[\w.~+/=-]{16,}/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

function scrubParam(_whole: string, start: string, name: string, value: string | undefined): string {
  // Words where a name should be: `/contacts?who%20is%20divorced`.
  const label = start + (/[%+]/.test(name) ? "[redacted]" : name);
  if (value === undefined) return label;
  const shape = KEPT_PARAMS.has(name) ? PLAIN_VALUE : ID_PARAMS.has(name) ? RECORD_ID : name === "due" ? DAY : undefined;
  return `${label}=${shape?.test(value) ? value : "[redacted]"}`;
}

/** An address, or free text with addresses in it. */
export function scrubUrl(text: string): string {
  return scrubAddresses(text, false);
}

/**
 * Model and provider text inside an error message (audit L-14). `parseAiJson` throws
 * "Failed to parse AI JSON: <200 characters of the model's answer>", the chat route reports
 * "chat answer JSON did not parse: <excerpt>", and a provider SDK's message carries the raw
 * JSON error body. All three can quote a person's own notes back (the model was answering
 * about them), so the excerpt is cut at the colon and a JSON body is replaced whole. What is
 * left — which call, which status — is what a diagnosis needs.
 */
const MODEL_EXCERPT = /((?:Failed to parse AI JSON|did not parse|model output)\s*:)\s*[\s\S]*$/i;

export function scrubModelText(text: string): string {
  const out = text.replace(MODEL_EXCERPT, "$1 [model output omitted]");
  // From the first `{` to the last `}`, with a `"` between them. Not a pattern: one took seconds
  // over a few thousand characters of JSON that was cut off before its end.
  const start = out.indexOf("{");
  const end = out.lastIndexOf("}");
  const quote = start < 0 ? -1 : out.indexOf('"', start);
  return quote >= 0 && quote < end ? `${out.slice(0, start)}{…}${out.slice(end + 1)}` : out;
}

/**
 * For free text — messages, exception values, extras: a failed statement's values, model
 * excerpts and provider bodies, URLs, then addresses and keys.
 */
export function scrubText(text: string): string {
  let out = scrubUrl(scrubModelText(redactQueryParams(text))).replace(EMAIL, "[email]");
  out = out.replace(BEARER, "Bearer [redacted]").replace(COOKIE, "$1[redacted]").replace(KEY_VALUE, "$1$2[redacted]");
  for (const [, re] of SECRET_PATTERNS) out = out.replace(re, "[redacted]");
  return out;
}

/** Strings anywhere inside arrays and plain objects, to a bounded depth. */
export function scrubDeep(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return scrubText(value);
  if (depth >= 6 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, depth + 1));
  // A date has no fields to copy.
  if (Object.prototype.toString.call(value) !== "[object Object]") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = scrubDeep(v, depth + 1);
  return out;
}

const KEPT_REQUEST = new Set(["method", "url", "query_string", "headers"]);
/** In lower case. Add one only for what it tells about a bug. `next-action` names the server action. */
const KEPT_HEADERS = new Set([
  "accept",
  "content-length",
  "content-type",
  "next-action",
  "next-router-prefetch",
  "referer",
  "rsc",
  "sec-fetch-dest",
  "sec-fetch-mode",
  "sec-fetch-site",
  "user-agent",
  "x-vercel-id",
]);
/** Services whose paths name an operation. What is not a plain word in one is cut. */
const API_HOST =
  /^(?:api\.(?:anthropic|apollo|brightdata|clerk|deepgram|elevenlabs|notion|openai|resend|stripe)\.(?:com|dev|io|ai)|[a-z]+\d?\.googleapis\.com|graph\.microsoft\.com|login\.microsoftonline\.com|openrouter\.ai|slack\.com|(?:[\w-]+\.)+neon\.tech)$/i;
const PLAIN_SEGMENT = /^(?:v\d[\w.]*|[a-z][a-z._-]{0,30}\d?)$/i;
/** After `models/`, in Google's AI service: `gemini-2.5-flash:generateContent`. */
const MODEL_OPERATION = /^[\w.-]{1,60}:[a-z]{1,40}$/i;
const ADDRESS = /(https?:\/\/)(?:[^\s/?#@"<>]*@)?([^\s/?#"<>]+)([^\s?#"<>]*)([?#][^\s"<>]*)?/gi;
const WHOLE_HOST = /^(?:[\d.]+|\[[\da-f:.]+\])$/i;
/** Where the name somebody registered has three parts: `example.co.uk`. */
const COUNTRY_SUFFIX = /\.(?:ac|co|com|edu|go|gov|ne|net|or|org)\.[a-z]{2}$/i;
/** The host again, in a field of its own. */
const HOST_FIELD = /^(?:server\.address|net\.(?:peer|host)\.name|http\.host|url\.domain)$/;

let ownHosts: Set<string | undefined> | undefined;
/** Orbit's own paths are its routes, which `scrubUrl` knows how to cut. */
function isOwnHost(host: string): boolean {
  if (typeof location === "object") return location.host === host;
  // Read once: reading the environment costs more than all the rest here.
  ownHosts ??= new Set(
    // eslint-disable-next-line no-restricted-syntax -- also in every browser bundle, where env.ts must not go
    [process.env.APP_BASE_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL, process.env.VERCEL_URL, process.env.WAITLIST_HOST].map(
      (address) => address?.replace(/^https?:\/\//, "").replace(/\/.*$/, "")
    )
  );
  return ownHosts.has(host);
}

/** The end of a host's name: `eo1abc.m.pipedream.net` is a whole webhook address by itself. */
function cutHost(host: string): string {
  const port = /:\d+$/.exec(host)?.[0] ?? "";
  const name = host.slice(0, host.length - port.length);
  if (isOwnHost(host) || API_HOST.test(name) || WHOLE_HOST.test(name)) return host;
  const parts = name.split(".");
  const kept = COUNTRY_SUFFIX.test(name) ? 3 : 2;
  return parts.length > kept ? `[redacted].${parts.slice(-kept).join(".")}${port}` : host;
}

/** On a known API the words of the path stay. Anywhere else its first folder does. */
function cutPath(path: string, api: boolean): string {
  const segments = path.split("/").slice(1);
  if (api) {
    const plain = (segment: string, i: number) =>
      !segment || PLAIN_SEGMENT.test(segment) || (segments[i - 1] === "models" && MODEL_OPERATION.test(segment));
    return segments.map((segment, i) => `/${plain(segment, i) ? segment : "[redacted]"}`).join("");
  }
  const folder = segments.length > 1 && PLAIN_SEGMENT.test(segments[0]) ? `/${segments[0]}` : "";
  const rest = path.slice(folder.length);
  return folder + (rest.length > 1 ? "/[redacted]" : rest);
}

/**
 * The addresses in a text. One that Orbit called keeps the end of its host and its first folder
 * when `cutOutgoing`, for the fields the SDK fills in. More would be a list of what to hide, and
 * that list has no end: a person's webhook or private calendar is a secret address on a host of
 * their choosing. Free text keeps the rest of it, since an error may name an address to help.
 */
function scrubAddresses(text: string, cutOutgoing: boolean): string {
  // Most of what comes through here is a word: a method, an operation, a runtime.
  if (!/[/?&#%]/.test(text)) return text;
  const cleaned = text
    .replace(PARAM, scrubParam)
    .replace(ENCODED_PARAMS, "$1[redacted]")
    .replace(SECRET_ADDRESS, "$1[redacted]");
  let out = "";
  let end = 0;
  for (const match of cleaned.matchAll(ADDRESS)) {
    const [whole, scheme, host, path, params = ""] = match;
    out += cleaned.slice(end, match.index).replace(TOKEN_PATH, "$1[redacted]");
    end = match.index + whole.length;
    const api = API_HOST.test(host.replace(/:\d+$/, ""));
    // `TOKEN_PATH` is for Orbit's routes. Google's calendar is at `/calendar/v3`.
    if (api || (cutOutgoing && !isOwnHost(host))) out += scheme + cutHost(host) + cutPath(path, api);
    else out += scheme + host + path.replace(TOKEN_PATH, "$1[redacted]") + params;
  }
  return out + cleaned.slice(end).replace(TOKEN_PATH, "$1[redacted]");
}

/** For a field that the SDK fills in: a span, a breadcrumb, the referer. */
const scrubAddress = (text: string) => scrubAddresses(text, true);

/** The SDK's own notes on a request: attributes of a trace or span, a context, a breadcrumb's data. */
function scrubFields(fields: Record<string, unknown>): void {
  const address = fields["url.full"] ?? fields["http.url"];
  for (const [key, value] of Object.entries(fields)) {
    const header = /^http\.(?:request|response)\.header\.(.+)$/.exec(key)?.[1];
    if (header ? !KEPT_HEADERS.has(header.toLowerCase().replace(/_/g, "-")) : /cookie|\.body\b/.test(key)) {
      delete fields[key];
    } else if (key === "arguments") {
      // What was logged, untouched. The breadcrumb's message has the text of it, cleaned; an
      // object in it reads "[object Object]" there, which is the price.
      delete fields[key];
    } else if (/(?:^|\.)(?:query|fragment)$/.test(key) && value) {
      fields[key] = "[redacted]";
    } else if (HOST_FIELD.test(key) && typeof value === "string") {
      fields[key] = cutHost(value);
    } else if ((key === "url.path" || key === "http.target") && typeof address === "string") {
      // The path again, without the host that says what kind of address it is.
      fields[key] = scrubAddress(address).replace(/^https?:\/\/[^/]*/, "") || "/";
    } else if (typeof value === "string") {
      fields[key] = scrubAddress(value);
    } else if (Array.isArray(value)) {
      fields[key] = value.map((item: unknown) => (typeof item === "string" ? scrubAddress(item) : item));
    }
  }
}

type Scrubbable = {
  request?: { url?: string; query_string?: unknown; headers?: Record<string, string> };
  contexts?: Record<string, Record<string, unknown> | undefined>;
  transaction?: string;
  message?: string;
  exception?: { values?: Array<{ value?: string; stacktrace?: { frames?: unknown[] } }> };
  extra?: Record<string, unknown>;
  breadcrumbs?: Array<{ data?: Record<string, unknown> | undefined; message?: string }>;
  spans?: Array<{ description?: string; data?: Record<string, unknown> }>;
};

function scrubRequest(request: NonNullable<Scrubbable["request"]>): void {
  for (const key of Object.keys(request)) {
    if (!KEPT_REQUEST.has(key)) delete (request as Record<string, unknown>)[key];
  }
  if (request.url) request.url = scrubUrl(request.url);
  // The query string is also sent on its own, as a string or as pairs.
  if (request.query_string !== undefined) request.query_string = "[redacted]";
  for (const [name, value] of Object.entries(request.headers ?? {})) {
    // One that throws here would cost the whole report: the SDK drops it.
    if (KEPT_HEADERS.has(name.toLowerCase()) && typeof value === "string") request.headers![name] = scrubAddress(value);
    else delete request.headers![name];
  }
}

/**
 * For the client's `createDsc`. A trace's name, which is the raw address until Next knows the
 * route, also goes ahead of its events and, as `baggage`, with every request made during it to
 * whoever that is for. Neither passes `scrubSentryEvent`.
 */
export function scrubTraceName(trace: { transaction?: string }): void {
  if (trace.transaction) trace.transaction = scrubAddress(trace.transaction);
}

/**
 * A stack starts with the message, and the server SDK takes a line of that for a call when it has
 * "at " in it, as in "what she said". Those are the newest frames, so they come last. The pattern
 * finds every line that the SDK would (a rule of dashes, one it takes webpack's "(error: " out of)
 * and some that it would not: better to lose a real frame than to keep one of these.
 */
function dropMessageFrames(frames: unknown[], message: string): void {
  const lines = message.split("\n").slice(1).filter((line) => /at |\(error: |^\s*-{4}/.test(line));
  if (lines.length) frames.splice(-lines.length);
}

/** For `beforeSend` and `beforeSendTransaction`. Mutates and returns the event. */
export function scrubSentryEvent<T extends Scrubbable>(event: T): T {
  if (event.request) scrubRequest(event.request);
  // Something thrown that is no Error, copied whole. The message names its fields.
  delete event.extra?.__serialized__;
  for (const [name, context] of Object.entries(event.contexts ?? {})) {
    if (context && typeof context === "object") scrubFields(context);
    else delete event.contexts![name];
  }
  const traceData = event.contexts?.trace?.data;
  if (traceData) scrubFields(traceData as Record<string, unknown>);
  if (event.transaction) event.transaction = scrubAddress(event.transaction);
  if (event.message) event.message = scrubText(event.message);
  for (const ex of event.exception?.values ?? []) {
    if (!ex.value) continue;
    const value = scrubText(ex.value);
    // What had to go from the message is in its frames as well.
    if (value !== ex.value && ex.stacktrace?.frames) dropMessageFrames(ex.stacktrace.frames, ex.value);
    ex.value = value;
  }
  for (const [key, value] of Object.entries(event.extra ?? {})) {
    event.extra![key] = scrubDeep(value);
  }
  for (const crumb of event.breadcrumbs ?? []) {
    if (crumb.message) crumb.message = scrubText(crumb.message);
    if (crumb.data) scrubFields(crumb.data);
  }
  for (const span of event.spans ?? []) {
    if (span.description) span.description = scrubAddress(span.description);
    if (span.data) scrubFields(span.data);
  }
  return event;
}
