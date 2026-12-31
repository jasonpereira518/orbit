/**
 * Credentials never reach Sentry, in an address, a header or a logged object. See
 * `src/lib/sentry-scrub.ts`. What the SDK really sends is `src/lib/sentry-privacy.test.ts`.
 *
 * Pure tier: string rewriting only.
 */
import { scrubModelText, scrubSentryEvent, scrubText, scrubUrl } from "../src/lib/sentry-scrub";

// Whose addresses are Orbit's own. Read at the first one that is cleaned.
process.env.APP_BASE_URL = "https://orbit.app";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

const cases: Array<[string, string, string]> = [
  ["calendar feed token", "https://orbit.app/api/calendar/AbC-123_x", "https://orbit.app/api/calendar/[redacted]"],
  ["scan page token", "/scan/tok123?x=1", "/scan/[redacted]?x=[redacted]"],
  ["scan API token", "/api/scan/tok123/pages", "/api/scan/[redacted]/pages"],
  ["MCP URL key", "/api/mcp/mcpk_live_abc", "/api/mcp/[redacted]"],
  ["health token query", "/api/health?token=s3cret&as=operator", "/api/health?token=[redacted]&as=operator"],
  ["OAuth code and state", "/api/gmail/callback?code=4/abc&state=xyz", "/api/gmail/callback?code=[redacted]&state=[redacted]"],
  ["OAuth refresh token query", "/api/x?refresh_token=1//abc&id_token=eyJ", "/api/x?refresh_token=[redacted]&id_token=[redacted]"],
  ["credential query params", "/api/x?api_key=k&client_secret=s&password=p", "/api/x?api_key=[redacted]&client_secret=[redacted]&password=[redacted]"],
  ["interest ticket link", "/interest?me=tkt_abc123&ref=x", "/interest?me=[redacted]&ref=[redacted]"],
  ["sign-up ticket", "/sign-up?__clerk_ticket=abc&__clerk_handshake=def", "/sign-up?__clerk_ticket=[redacted]&__clerk_handshake=[redacted]"],
  ["words of a search", "/contacts?q=who+is+divorced&tab=notes", "/contacts?q=[redacted]&tab=notes"],
  ["contact's name, apostrophe and all", "/chat?name=Sean%20O'Brien&mode=voice", "/chat?name=[redacted]&mode=voice"],
  ["value of a parameter nobody listed, in a sentence", "GET /x?later=secret failed (HTTP 500)", "GET /x?later=[redacted] failed (HTTP 500)"],
  ["address inside an address", "/sign-in?redirect_url=https://orbit.app/chat?q=secret#x", "/sign-in?redirect_url=[redacted]#x"],
  ["…percent-encoded", "/sign-in?redirect_url=https%3A%2F%2Forbit.app%2Fchat%3Fq%3Dsecret", "/sign-in?redirect_url=[redacted]"],
  ["…and percent-encoded where no parameter is", "/go/https%3A%2F%2Forbit.app%2Fchat%3Fq%3Dsecret", "/go/https%3A%2F%2Forbit.app%2Fchat%3F[redacted]"],
  ["address given to a parameter that may keep its value", "/contacts?tab=%2Fscan%2Fsecret&page=2", "/contacts?tab=[redacted]&page=2"],
  ["name given to a parameter for an id", "/reminders?contact=Priya&source=manual%2Cai", "/reminders?contact=[redacted]&source=manual%2Cai"],
  ["title of a new reminder, not its day", "/reminders?new=1&title=Call%20Sam&due=2026-12-31", "/reminders?new=1&title=[redacted]&due=2026-12-31"],
  ["word given for a day", "/reminders?new=1&due=friday-with-sam", "/reminders?new=1&due=[redacted]"],
  ["words with no parameter", "/contacts?who%20is%20divorced", "/contacts?[redacted]"],
  ["token in a fragment", "/connected#access_token=secret", "/connected#access_token=[redacted]"],
  ["invitation, which is the front of somebody's email", "https://orbit.app/waitlist/ada.lovelace?me=x", "https://orbit.app/waitlist/[redacted]?me=[redacted]"],
  ["feed after a doubled slash", "/api/calendar//AbC-123_x", "/api/calendar//[redacted]"],
  ["password in an address of Orbit's", "https://me:secret@orbit.app/contacts", "https://orbit.app/contacts"],
  [
    "calendar's address in a sentence",
    "GET https://www.googleapis.com/calendar/v3/calendars/ada%40x.test/events?key=secret failed",
    "GET https://www.googleapis.com/calendar/v3/calendars/[redacted]/events failed",
  ],
  [
    "photo in Blob, in a sentence",
    "Failed to read https://a1b2.public.blob.vercel-storage.com/capture-photos/3f1d-Xy9.jpg (HTTP 500)",
    "Failed to read https://a1b2.public.blob.vercel-storage.com/capture-photos/[redacted] (HTTP 500)",
  ],
  ["Slack webhook", "https://hooks.slack.com/services/T0/B0/abc", "https://hooks.slack.com/services/[redacted]"],
];
for (const [label, input, expected] of cases) {
  const got = scrubUrl(input);
  check(`redacts the ${label}`, got === expected, got);
}
check("leaves the bare MCP endpoint alone", scrubUrl("/api/mcp") === "/api/mcp");
check("leaves a route pattern alone", scrubUrl("/api/calendar/[token]") === "/api/calendar/[token]");
check("leaves a record's id alone", scrubUrl("/knowledge?p=0a1b2c3d-1111-4222-8333-444455556666#top") === "/knowledge?p=0a1b2c3d-1111-4222-8333-444455556666#top");
check("leaves ordinary pages alone", scrubUrl("/contacts/123?tab=notes") === "/contacts/123?tab=notes");

const event = scrubSentryEvent({
  request: { url: "https://orbit.app/api/calendar/secret", query_string: "token=secret" },
  transaction: "GET /scan/secret",
  breadcrumbs: [{ data: { url: "/api/mcp/secret", from: "/scan/secret", to: "/dashboard" } }],
});
check("scrubs the whole event", !JSON.stringify(event).includes("secret"), JSON.stringify(event));

// Only what is listed passes: a header, cookie or field nobody has heard of stays out.
const request = scrubSentryEvent({
  request: {
    method: "POST",
    url: "/dashboard",
    headers: { "User-Agent": "Firefox", "Next-Action": "7f3a", Referer: "/scan/secret", Authorization: "Bearer secret", "x-new": "secret" },
    cookies: { theme: "secret" },
    data: "secret",
    env: { REMOTE_ADDR: "secret" },
    added_later: "secret",
  },
}).request;
check(
  "a request keeps its method, address and listed headers, in any case",
  JSON.stringify(request) === '{"method":"POST","url":"/dashboard","headers":{"User-Agent":"Firefox","Next-Action":"7f3a","Referer":"/scan/[redacted]"}}',
  JSON.stringify(request)
);

// The SDK's frames, oldest first. The last one here was read out of the message.
const framesOf = (value: string) =>
  scrubSentryEvent({ exception: { values: [{ value, stacktrace: { frames: ["oldest", "newest", "message"] } }] } }).exception.values[0].stacktrace.frames.join();
for (const line of ["what she said", "-----", "wha(error: t she said)"]) {
  check(`a frame read out of a message goes with what was cut from it: ${line}`, framesOf(`Failed query: x\nparams: a note\n${line}`) === "oldest,newest");
}
check("a cut message with no such line keeps its frames", framesOf("Failed query: x\nparams: a note\nof two lines") === "oldest,newest,message");
check("so does a message with nothing to cut", framesOf("two lines\nof what happened") === "oldest,newest,message");

type Span = { description: string; data?: Record<string, unknown> };
const traced = scrubSentryEvent({
  contexts: {
    nextjs: { request_path: "/api/mcp/secret", router_kind: "App Router" },
    trace: {
      op: "http.server",
      data: {
        "http.target": "/api/scan/secret/pages?q=secret",
        "http.query": "?q=secret",
        "http.request.header.user_agent": "Firefox",
        "http.request.header.x_api_key": "secret",
        "http.request.header.cookie.theme": "secret",
        "http.request.body.data": "secret",
        "http.response.status_code": 200,
      },
    },
  },
  spans: [
    {
      description: "POST https://hooks.example.com/catch/99/secret?k=secret",
      data: { "url.full": "https://hooks.example.com/catch/99/secret?k=secret", "url.path": "/catch/99/secret", "url.query": "?k=secret", "server.address": "hooks.example.com" },
    },
    { description: "GET https://me:secret@feeds.example.com/secret", data: { "http.url": "https://feeds.example.com/secret", "http.target": "/secret" } },
    { description: "POST https://api.stripe.com/v1/checkout/sessions", data: { "url.full": "https://api.stripe.com/v1/checkout/sessions", "url.path": "/v1/checkout/sessions" } },
    { description: "GET https://gmail.googleapis.com/gmail/v1/users/secret%40x.test/messages", data: {} },
    { description: "resolve page components" },
    ...[
      "http://127.0.0.1:3000/api/x",
      "http://localhost:3000/api/x",
      "http://[::1]:3000/api/x",
      "https://secret.hooks.example.co.uk:8443/api/x",
      "https://secret.fly.dev/api/x",
      "https://api.stripe.com/v1/customers/cus_1secret/subscriptions",
      "https://www.googleapis.com/calendar/v3/calendars/primary/events",
      "https://www.googleapis.com/calendar/v3/calendars/secret%40x.test/events/1secret",
      // Not the host Orbit calls: smoke-ai-access keeps that one in ai.ts.
      "https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent",
    ].map((address): Span => ({ description: `GET ${address}`, data: { "server.address": new URL(address).hostname, "http.host": new URL(address).host } })),
  ] as Span[],
});
const tracedJson = JSON.stringify(traced);
check("a trace carries no secret in its attributes or its spans", !tracedJson.includes("secret"), tracedJson);
const descriptions = traced.spans?.map((span) => span.description);
check(
  "an outgoing address keeps the end of its host and its folder, and a known API its operation",
  JSON.stringify(descriptions) ===
    JSON.stringify([
      "POST https://[redacted].example.com/catch/[redacted]",
      "GET https://[redacted].example.com/[redacted]",
      "POST https://api.stripe.com/v1/checkout/sessions",
      "GET https://gmail.googleapis.com/gmail/v1/users/[redacted]/messages",
      "resolve page components",
      "GET http://127.0.0.1:3000/api/[redacted]",
      "GET http://localhost:3000/api/[redacted]",
      "GET http://[::1]:3000/api/[redacted]",
      "GET https://[redacted].example.co.uk:8443/api/[redacted]",
      "GET https://[redacted].fly.dev/api/[redacted]",
      "GET https://api.stripe.com/v1/customers/[redacted]/subscriptions",
      "GET https://www.googleapis.com/calendar/v3/calendars/primary/events",
      "GET https://www.googleapis.com/calendar/v3/calendars/[redacted]/events/[redacted]",
      "GET https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent",
    ]),
  JSON.stringify(descriptions)
);
const traceData = traced.contexts?.trace?.data as Record<string, unknown> | undefined;
check(
  "…and what helps is still there",
  traceData?.["http.request.header.user_agent"] === "Firefox" &&
    traceData["http.response.status_code"] === 200 &&
    traced.spans?.[0]?.data?.["url.path"] === "/catch/[redacted]" &&
    traced.spans[2]?.data?.["url.path"] === "/v1/checkout/sessions",
  tracedJson
);
const own = scrubSentryEvent({ spans: [{ description: "POST https://orbit.app/api/imports/process-stalled", data: {} }, { description: "GET https://orbit.app/api/calendar/secret", data: {} }] });
check(
  "a call to Orbit itself keeps its whole route",
  own.spans[0]?.description === "POST https://orbit.app/api/imports/process-stalled" && own.spans[1]?.description === "GET https://orbit.app/api/calendar/[redacted]",
  JSON.stringify(own)
);
const once = JSON.stringify(scrubSentryEvent(structuredClone(traced)));
check("cleaning twice changes nothing (a breadcrumb is cleaned when made and when sent)", once === tracedJson, once);

const logged = scrubSentryEvent({ breadcrumbs: [{ message: "refused, x-api-key: secret-value", data: { logger: "console", arguments: ["refused, x-api-key: secret-value"] } }] });
check("what was logged is kept once, as the cleaned message", JSON.stringify(logged) === JSON.stringify({ breadcrumbs: [{ message: "refused, x-api-key: [redacted]", data: { logger: "console" } }] }), JSON.stringify(logged));

check("error text: email addresses go", scrubText("send to ada@analytical.example failed") === "send to [email] failed");
// Key-shaped fixtures are assembled at runtime so secret scanners never see a literal.
const FAKE_ANTHROPIC = ["sk", "ant", "api03", "A".repeat(24)].join("-");
const FAKE_STRIPE = ["sk", "live", "A".repeat(24)].join("_");
const FAKE_WEBHOOK = ["whsec", "B".repeat(24)].join("_");
const FAKE_REFRESH = ["1//", "C".repeat(40)].join("");
check("error text: key shapes go", !scrubText(`bad key ${FAKE_ANTHROPIC}`).includes("sk-ant"));
check("error text: webhook signing secrets go", !scrubText(`endpoint ${FAKE_WEBHOOK}`).includes("whsec_"));
check("error text: Google refresh tokens go", !scrubText(`grant ${FAKE_REFRESH}`).includes("1//"));
check("error text: key/value credentials go", scrubText("password=hunter2 client_secret: abc123") === "password=[redacted] client_secret: [redacted]");
check("error text: a bearer goes, scheme and all", scrubText("sent authorization: Bearer abcdef0123456789abcdef") === "sent authorization: [redacted]");
check("error text: so does any other scheme's value", scrubText("sent authorization: Basic YWRhOnNlY3JldA== twice") === "sent authorization: [redacted] twice", scrubText("sent authorization: Basic YWRhOnNlY3JldA== twice"));
check("error text: ordinary words stay", scrubText("Gmail returned 429") === "Gmail returned 429");
check("error text: every cookie goes, not the first", scrubText("refused cookie: __session=abcdef; __client=ghijkl\nat proxy") === "refused cookie: [redacted]\nat proxy", scrubText("refused cookie: __session=abcdef; __client=ghijkl\nat proxy"));
check("error text: a sentence about a bearer stays", scrubText("the bearer token was refused") === "the bearer token was refused");
const thrown = scrubSentryEvent({
  message: "Couldn't email grace@compiler.example",
  exception: { values: [{ value: `Invalid To: mallory@evil.example (${FAKE_STRIPE})` }] },
  extra: { recipient: "alan@turing.example", count: 3 },
  breadcrumbs: [{ message: "fetch /api/scan/secret for ada@analytical.example" }],
});
const thrownJson = JSON.stringify(thrown);
check("scrubs addresses and keys across message, exception, extra and breadcrumbs", !/@|sk_live|secret/.test(thrownJson), thrownJson);
check("leaves non-string extras alone", (thrown.extra as { count: number }).count === 3);

// The SDK drops a report when its cleaning throws, so an odd one has to get through.
const odd = scrubSentryEvent({
  request: { url: "/dashboard", headers: { referer: ["/scan/secret"] as unknown as string, accept: "*/*" } },
  contexts: { plain: "text" as unknown as Record<string, unknown> },
  message: "still here",
});
check("a report with fields of the wrong kind still goes, without them", odd.message === "still here" && JSON.stringify([odd.request?.headers, odd.contexts]) === '[{"accept":"*/*"},{}]', JSON.stringify(odd));

// A JSON body used to be found with this pattern. Every text of up to six of the characters it
// looks at has to come out the same.
const JSON_BODY = /\{[\s\S]*"[\s\S]*\}/g;
let texts = [""];
let different = "";
for (let length = 1; length <= 6; length++) {
  texts = texts.flatMap((text) => ["{", "}", '"', "a", "\n"].map((char) => text + char));
  different ||= texts.find((text) => scrubModelText(text) !== text.replace(JSON_BODY, "{…}")) ?? "";
}
check("a JSON body is cut as the pattern cut it", !different, JSON.stringify(different));

// Growth, not a time limit, so a slow machine changes nothing: eight times the text took the
// pattern over 500 times as long. Below 0.05 ms the clock says little, so that counts as 0.05.
const best = (text: string) =>
  Math.min(
    ...Array.from({ length: 5 }, () => {
      const start = performance.now();
      scrubModelText(text);
      return performance.now() - start;
    })
  );
for (const [what, piece, times] of [["half-open JSON", '{"', 125], ["JSON cut off before its end", '{"a":"b",', 110]] as const) {
  const growth = best(piece.repeat(8 * times)) / Math.max(best(piece.repeat(times)), 0.05);
  check(`the time for ${what} grows with its length`, growth < 100, `${growth.toFixed(1)} times for 8 times the text`);
}

if (failures) {
  console.error(`\n${failures} scrub check(s) failed.`);
  process.exit(1);
}
console.log("\nAll Sentry scrub checks passed.");
