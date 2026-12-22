/**
 * What may leave for Sentry. Runs last, on every error, sampled trace and breadcrumb.
 *
 * `sendDefaultPii: false` sounds like it covers this and does not: the SDK still copies every
 * request header and cookie onto the event, and the full address of every request Orbit makes.
 * So the parts it fills in by itself are held to a list of what may pass (`KEPT_REQUEST`,
 * `KEPT_HEADERS`, `API_HOST`), and a header or field a later SDK adds stays out until someone
 * lets it in. `sentry-privacy.test.ts` reads what really arrives.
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
 * Only relative, import-free imports: loaded by the server, edge and browser Sentry configs alike.
 */
import { SECRET_PATTERNS } from "./secret-patterns";

const TOKEN_PATH = /(\/(?:api\/)?(?:calendar|scan|mcp)\/)(?!\[)[^/?#]+/gi;
// `me` is the interest list's personal ticket link, `__clerk_*` sign-in tickets, and `q` and its
// kin what someone typed into a search. The rest are the OAuth and API parameters that show up
// on the callbacks and on pasted curl commands.
const TOKEN_QUERY =
  /([?&](?:token|code|state|key|access_token|refresh_token|id_token|api_key|secret|password|client_secret|me|__clerk_\w+|q|query|search|keywords)=)[^&#]*/gi;
// Two addresses whose last part is the only thing protecting them: a file in public Blob (a
// photo of someone's notes, a screenshot, a contact's photo) and a Slack webhook.
const SECRET_ADDRESS =
  /(https?:\/\/(?:[\w-]+\.)*(?:blob\.vercel-storage|hooks\.slack)\.com(?::\d+)?\/[\w-]+\/)[^\s"'<>]+/gi;
// `password=hunter2` in a message or an extra, not a URL parameter. Bounded by a word
// boundary and requiring a value of some length so prose ("secret: none") stays readable.
const KEY_VALUE =
  /\b(password|passwd|secret|client_secret|api[-_]?key|access_?token|refresh_?token|authorization)(\s*[:=]\s*)("[^"]{4,}"|'[^']{4,}'|[^\s,;]{4,})/gi;
const COOKIE = /\b(cookie\s*[:=]\s*)[^\r\n"']{4,}/gi;
const BEARER = /\bbearer\s+[\w.~+/=-]{16,}/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export function scrubUrl(url: string): string {
  return url
    .replace(SECRET_ADDRESS, "$1[redacted]")
    .replace(TOKEN_PATH, "$1[redacted]")
    .replace(TOKEN_QUERY, "$1[redacted]");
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
const JSON_BODY = /\{[\s\S]*"[\s\S]*\}/g;

export function scrubModelText(text: string): string {
  return text.replace(MODEL_EXCERPT, "$1 [model output omitted]").replace(JSON_BODY, "{…}");
}

/**
 * For free text — messages, exception values, extras: model excerpts and provider bodies,
 * URLs, then addresses and keys.
 */
export function scrubText(text: string): string {
  let out = scrubUrl(scrubModelText(text)).replace(EMAIL, "[email]");
  out = out.replace(BEARER, "Bearer [redacted]").replace(COOKIE, "$1[redacted]").replace(KEY_VALUE, "$1$2[redacted]");
  for (const [, re] of SECRET_PATTERNS) out = out.replace(re, "[redacted]");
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
/** Services whose paths name an operation. An id in one ends the part that is kept. */
const API_HOST =
  /^(?:api\.(?:anthropic|apollo|brightdata|clerk|deepgram|elevenlabs|notion|openai|resend|stripe)\.(?:com|dev|io|ai)|[a-z]+\d?\.googleapis\.com|graph\.microsoft\.com|login\.microsoftonline\.com|openrouter\.ai|slack\.com|(?:[\w-]+\.)+neon\.tech)$/i;
const PLAIN_SEGMENT = /^(?:v\d[\w.]*|[a-z][a-z._-]{0,30}\d?)$/i;
const ADDRESS = /(https?:\/\/)(?:[^\s/?#@"'<>]*@)?([^\s/?#"'<>]+)([^\s?#"'<>]*)(?:[?#][^\s"'<>]*)?/gi;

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

/**
 * An address in a field the SDK fills in: a span, a breadcrumb, the referer. One that Orbit
 * called keeps its host and first folder. More would be a list of what to hide, and that list has
 * no end: a person's webhook or private calendar is a secret address on a host of their choosing.
 */
function scrubAddress(text: string): string {
  // Most of what comes through here is a word: a method, an operation, a runtime.
  if (!/[/?&]/.test(text)) return text;
  const cleaned = scrubUrl(text);
  if (!cleaned.includes("://")) return cleaned;
  return cleaned.replace(ADDRESS, (whole: string, scheme: string, host: string, path: string) => {
    if (isOwnHost(host)) return whole;
    const segments = path.split("/").slice(1);
    const limit = API_HOST.test(host.replace(/:\d+$/, "")) ? segments.length : Math.min(1, segments.length - 1);
    let kept = 0;
    while (kept < limit && PLAIN_SEGMENT.test(segments[kept])) kept++;
    const rest = segments.slice(kept).join("/") ? ["[redacted]"] : segments.slice(kept);
    return [scheme + host, ...segments.slice(0, kept), ...rest].join("/");
  });
}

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
  exception?: { values?: Array<{ value?: string }> };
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
    if (KEPT_HEADERS.has(name.toLowerCase())) request.headers![name] = scrubAddress(value);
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

/** For `beforeSend` and `beforeSendTransaction`. Mutates and returns the event. */
export function scrubSentryEvent<T extends Scrubbable>(event: T): T {
  if (event.request) scrubRequest(event.request);
  for (const context of Object.values(event.contexts ?? {})) {
    if (context) scrubFields(context);
  }
  const traceData = event.contexts?.trace?.data;
  if (traceData) scrubFields(traceData as Record<string, unknown>);
  if (event.transaction) event.transaction = scrubAddress(event.transaction);
  if (event.message) event.message = scrubText(event.message);
  for (const ex of event.exception?.values ?? []) {
    if (ex.value) ex.value = scrubText(ex.value);
  }
  for (const [key, value] of Object.entries(event.extra ?? {})) {
    if (typeof value === "string") event.extra![key] = scrubText(value);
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
