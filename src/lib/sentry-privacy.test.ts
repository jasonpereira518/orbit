/**
 * What Orbit's servers tell Sentry must hold no credential and nothing a person wrote, and must
 * still say enough to find the bug.
 *
 * Runs the real Sentry configs against a stand-in on this machine and reads the bytes that
 * arrive. Every secret is a marker of its own, so a failure names what got out, wherever in the
 * event it was. A rule in `sentry-scrub.ts` has its pure cases in `scripts/smoke-sentry-scrub.ts`.
 */
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import dns from "node:dns";
import { createServer, get, type IncomingHttpHeaders, type RequestListener } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { after, before, beforeEach, it } from "node:test";
import { setTimeout } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import type { ErrorEvent, Event } from "@sentry/nextjs";
import { AppRouteRouteHandlersSpan, BaseServerSpan } from "next/dist/server/lib/trace/constants";
import { getTracer, SpanKind } from "next/dist/server/lib/trace/tracer";

type Sdk = typeof import("@sentry/nextjs");
type Attributes = Record<string, string>;
type TransactionEvent = Event & { type: "transaction" };
type Sent = { errors: ErrorEvent[]; traces: TransactionEvent[] };

// Every host name is this machine, so the real addresses of Slack, Blob and the rest can be
// used below and nothing can leave.
const lookup = ((_host: string, options: unknown, callback?: unknown) => {
  const done = (callback ?? options) as (err: null, address: unknown, family?: number) => void;
  if ((options as { all?: boolean }).all) done(null, [{ address: "127.0.0.1", family: 4 }]);
  else done(null, "127.0.0.1", 4);
}) as typeof dns.lookup;
dns.lookup = lookup;

const closers: Array<() => void> = [];
after(() => closers.forEach((close) => close()));

async function listen(handler: RequestListener): Promise<number> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

/**
 * Secrets are made up here at run time, never written out: Sentry also sends the lines of source
 * around an error, and this file would be among them.
 */
const secrets = new Map<string, string>();
function secret(name: string): string {
  const value = secrets.get(name) ?? randomUUID();
  secrets.set(name, value);
  return value;
}

const received: string[] = [];
beforeEach(() => {
  received.length = 0;
  toldOthers.length = 0;
  secrets.clear();
});

let Sentry: Sdk;
let app = "";
let outside = 0;
/** The headers of every request Orbit made to somebody else. */
const toldOthers: string[] = [];

const unwrap = <T extends object>(mod: T, key: keyof T): T => (key in mod ? mod : (mod as { default?: T }).default!);

/** What the app does while it serves a request, by the path it was asked for. */
const work = new Map<string, () => Promise<void>>();

/** As Next serves one, with Next's tracer: the raw address is an attribute, and the route comes later if at all. */
async function serve(method: string, target: string, headers: IncomingHttpHeaders) {
  const tracer = getTracer();
  await tracer.withPropagatedContext(headers, () =>
    tracer.trace(
      BaseServerSpan.handleRequest,
      { spanName: method, kind: SpanKind.SERVER, attributes: { "http.method": method, "http.target": target } },
      async () => {
        const handle = async () => {
          await work.get(target.split("?")[0])?.();
          if (headers["x-test-fails"]) Sentry.captureException(new Error("a capture went wrong"));
        };
        const route = headers["x-test-route"] as string | undefined;
        if (route) await tracer.trace(AppRouteRouteHandlersSpan.runHandler, { attributes: { "next.route": route } }, handle);
        else await handle();
      }
    )
  );
}

before(async () => {
  const sentryPort = await listen((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      received.push((req.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body).toString("utf8"));
      res.end("{}");
    });
  });
  outside = await listen((req, res) => {
    req.resume();
    toldOthers.push(JSON.stringify(req.headers));
    res.end("ok");
  });
  const appPort = await listen((req, res) => {
    // `data` listeners, as Next reads a body, and then on in the same async context.
    void new Promise<void>((resolve) => {
      req.on("data", () => {});
      req.on("end", () => resolve());
    })
      .then(() => serve(req.method!, req.url!, req.headers))
      .finally(() => res.end());
  });
  app = `http://orbit.test:${appPort}`;
  process.env.APP_BASE_URL = app;
  process.env.SENTRY_DSN = `http://public@127.0.0.1:${sentryPort}/1`;
  await import("../../sentry.server.config");
  Sentry = unwrap(await import("@sentry/nextjs"), "captureException");
});

/** Everything Sentry was told while `run` ran. */
async function during(run: () => Promise<unknown>): Promise<Sent> {
  const from = received.length;
  await run();
  await Sentry.flush(5_000);
  const events = received
    .slice(from)
    .flatMap((envelope) => envelope.split("\n"))
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as ErrorEvent | TransactionEvent);
  return {
    errors: events.filter((event): event is ErrorEvent => event.type === undefined && "exception" in event),
    traces: events.filter((event): event is TransactionEvent => event.type === "transaction" && "spans" in event),
  };
}

const SAMPLED = "0123456789abcdef0123456789abcdef-0123456789abcdef-1";
/** A request to the app that Sentry traces for certain, whatever the sample rate is. */
const ask = (path: string, init: RequestInit = {}, fails = true) =>
  during(() =>
    fetch(`${app}${path}`, {
      ...init,
      signal: AbortSignal.timeout(10_000),
      headers: { ...(init.headers as Attributes), "sentry-trace": SAMPLED, ...(fails ? { "x-test-fails": "1" } : {}) },
    })
  );

/** The names of this test's secrets that are anywhere in what was sent. */
function leaked(sent = received): string[] {
  const bytes = sent.join("\n");
  return [...secrets].filter(([, value]) => bytes.includes(value)).map(([name]) => name);
}

/** The outside world's address for a host, on the port of the stand-in. */
const out = (host: string, path: string) => `http://${host}:${outside}${path}`;

const USER_AGENT = "OrbitTest/1.0 (Windows NT 10.0)";

it("a request's headers, cookies and body stay out, and what names the request stays in", async () => {
  const sent = await ask(`/api/capture/jobs?q=${secret("search text")}&tab=notes`, {
    method: "POST",
    body: secret("request body"),
    headers: {
      authorization: `Bearer ${secret("cron secret")}`,
      cookie: `__session=${secret("session cookie")}; theme=${secret("ordinary cookie")}`,
      "x-api-key": secret("API key header"),
      "x-forwarded-for": secret("visitor address"),
      "x-vercel-ip-city": secret("visitor city"),
      "x-added-by-a-later-version": secret("unknown header"),
      referer: `${app}/scan/${secret("scan token in the referer")}`,
      "user-agent": USER_AGENT,
      "content-type": "text/plain",
    },
  });
  assert.deepEqual(leaked(), []);

  const [error] = sent.errors;
  const [trace] = sent.traces;
  assert.equal(error?.exception?.values?.[0]?.value, "a capture went wrong");
  assert.ok(error.exception.values[0].stacktrace?.frames?.length, "the stack is what the report is for");
  for (const request of [error.request, trace?.request]) {
    assert.equal(request?.method, "POST");
    assert.match(request.url ?? "", /^http:\/\/orbit\.test:\d+\/api\/capture\/jobs\?.*tab=notes$/);
    assert.equal(request.headers?.["user-agent"], USER_AGENT);
    assert.equal(request.headers["content-type"], "text/plain");
    assert.match(request.headers.referer ?? "", /\/scan\/\[redacted\]$/);
  }
  // The same facts are attributes of the trace.
  assert.equal(trace?.contexts?.trace?.data?.["http.request.header.user_agent"], USER_AGENT);
  assert.equal(trace?.contexts?.trace?.op, "http.server");
});

it("an address that is itself a credential is cut on errors and on traces", async () => {
  const cases: Array<[path: string, route: string]> = [
    [`/api/mcp/${secret("MCP key")}`, "/api/mcp/[redacted]"],
    [`/api/calendar/${secret("calendar feed")}`, "/api/calendar/[redacted]"],
    [`/api/scan/${secret("scan token")}/pages`, "/api/scan/[redacted]/pages"],
    [`/scan/${secret("scan page")}`, "/scan/[redacted]"],
    [`/api/health?token=${secret("health token")}`, "/api/health?token=[redacted]"],
    [`/api/gmail/callback?code=${secret("OAuth code")}&state=${secret("OAuth state")}`, "/api/gmail/callback?code=[redacted]&state=[redacted]"],
    [`/sign-up?__clerk_ticket=${secret("sign-up ticket")}`, "/sign-up?__clerk_ticket=[redacted]"],
  ];
  for (const [path, cleaned] of cases) {
    // The SDK also puts the trace's name on the requests made while serving this one.
    work.set(path.split("?")[0], async () => void (await (await fetch(out("api.example.com", "/v1/ping"), { signal: AbortSignal.timeout(10_000) })).text()));
    const { errors, traces } = await ask(path);
    assert.equal(errors[0]?.request?.url, `${app}${cleaned}`);
    assert.equal(traces[0]?.contexts?.trace?.data?.["http.target"], cleaned);
    assert.equal(traces[0]?.transaction, `GET ${cleaned.split("?")[0]}`);
  }
  assert.deepEqual(leaked(), []);
  assert.equal(toldOthers.length, cases.length);
  assert.deepEqual(leaked(toldOthers), [], "nor in what other services were told");
});

it("what somebody typed stays out of every address, and a record's id stays in", async () => {
  const contact = randomUUID();
  const ask1 = `/chat?contact=${contact}&name=${secret("contact's name")}`;
  const cleaned = `/chat?contact=${contact}&name=[redacted]`;
  const cases: Array<[path: string, cleaned: string]> = [
    [ask1, cleaned],
    // Clerk's, when somebody signed out opens a page: the address in it is percent-encoded.
    [`/sign-in?redirect_url=${encodeURIComponent(`${app}/chat?q=${secret("question in a nested address")}`)}`, "/sign-in?redirect_url=[redacted]"],
    [`/sign-in?redirect_url=/scan/${secret("scan token in a nested address")}`, "/sign-in?redirect_url=[redacted]"],
    [`/admin/users/user_2a?contactsQ=${secret("an admin's search")}&contactsPage=2`, "/admin/users/user_2a?contactsQ=[redacted]&contactsPage=2"],
    [`/contacts?company=${secret("company")}&school=${secret("school")}&sort=recent`, "/contacts?company=[redacted]&school=[redacted]&sort=recent"],
    // A name that may keep its value keeps one of the kind it is there for.
    [`/reminders?contact=Priya-${secret("a name for an id")}&view=today`, "/reminders?contact=[redacted]&view=today"],
    [`/waitlist/ada.${secret("front of an email address")}`, "/waitlist/[redacted]"],
    [`/api/logos/${secret("company somebody met")}.example`, "/api/logos/[redacted]"],
    [`/api/calendar//${secret("calendar feed, two slashes")}`, "/api/calendar//[redacted]"],
  ];
  for (const [path, want] of cases) {
    const { errors, traces } = await ask(path, { headers: { referer: `${app}${ask1}` } });
    assert.equal(errors[0]?.request?.url, `${app}${want}`);
    assert.equal(errors[0]?.request?.headers?.referer, `${app}${cleaned}`);
    assert.equal(traces[0]?.contexts?.trace?.data?.["http.target"], want);
    assert.equal(traces[0]?.transaction, `GET ${want.split("?")[0]}`);
  }

  const { reportRequestError } = await import("./request-errors");
  const { errors } = await during(() =>
    reportRequestError(
      new Error(`could not open ${app}${ask1} (HTTP 500)`),
      { method: "GET", path: ask1, headers: {} },
      { routerKind: "App Router", routePath: "/chat", routeType: "render", renderSource: undefined, revalidateReason: undefined }
    )
  );
  assert.equal(errors[0]?.contexts?.nextjs?.request_path, cleaned);
  assert.ok(errors[0]?.breadcrumbs?.some((crumb) => crumb.data?.url === `${app}/api/logos/[redacted]`));
  assert.equal(errors[0]?.exception?.values?.[0]?.value, `could not open ${app}${cleaned} (HTTP 500)`);
  assert.deepEqual(leaked(), []);
});

it("an MCP call and a server action report which one failed, not what was in them", async () => {
  const mcp = await ask("/api/mcp", {
    method: "POST",
    body: JSON.stringify({ method: "tools/call", params: { note: secret("MCP arguments") } }),
    headers: { authorization: `Bearer ${secret("Orbit API key")}`, "content-type": "application/json", accept: "text/event-stream" },
  });
  assert.equal(mcp.traces[0]?.transaction, "POST /api/mcp");
  assert.equal(mcp.errors[0]?.request?.headers?.accept, "text/event-stream");

  const ACTION = "7f3a9c0b1d";
  const action = await ask("/contacts/123", {
    method: "POST",
    body: JSON.stringify([{ apiKey: secret("AI key being saved") }]),
    headers: { "next-action": ACTION, cookie: `__client=${secret("client cookie")}`, "next-router-state-tree": secret("router state") },
  });
  assert.equal(action.errors[0]?.request?.headers?.["next-action"], ACTION);
  assert.deepEqual(leaked(), []);
});

it("an uncaught error keeps its route and loses the address, in Sentry and in Slack", async () => {
  const { reportRequestError } = await import("./request-errors");
  const told: string[] = [];
  const slackPort = await listen((req, res) => {
    req.on("data", (chunk: Buffer) => told.push(chunk.toString("utf8")));
    req.on("end", () => res.end("ok"));
  });
  process.env.SLACK_OPS_WEBHOOK_URL = `http://hooks.slack.com:${slackPort}/services/T0/B0/${secret("Slack webhook, uncaught")}`;
  const { errors } = await during(() =>
    reportRequestError(
      new Error("the feed broke"),
      { method: "GET", path: `/api/calendar/${secret("calendar feed, uncaught")}`, headers: { authorization: secret("bearer, uncaught"), "user-agent": USER_AGENT } },
      { routerKind: "App Router", routePath: "/api/calendar/[token]", routeType: "route", renderSource: undefined, revalidateReason: undefined }
    )
  );
  delete process.env.SLACK_OPS_WEBHOOK_URL;
  assert.deepEqual(leaked(), []);
  assert.equal(errors[0]?.transaction, "GET /api/calendar/[token]");
  assert.equal(errors[0]?.tags?.where, "route:/api/calendar/[token]");
  assert.equal(errors[0]?.contexts?.nextjs?.request_path, "/api/calendar/[redacted]");
  assert.equal(errors[0]?.request?.headers?.["user-agent"], USER_AGENT);
  assert.match(told.join(""), /the feed broke/);
  assert.ok(!told.join("").includes(secret("calendar feed, uncaught")), "Slack was sent a working calendar address");
});

it("the addresses Orbit calls keep the host and folder, on spans and breadcrumbs", async () => {
  const blob = "abc123.public.blob.vercel-storage.com";
  const BLOB = "[redacted].vercel-storage.com";
  const google = "www.googleapis.com";
  const vertex = "aiplatform.googleapis.com"; // not the host Orbit calls: smoke-ai-access keeps that one in ai.ts
  const calls: Array<[url: string, cleaned: string]> = [
    [out(blob, `/capture-photos/${secret("capture photo")}.jpg`), out(BLOB, "/capture-photos/[redacted]")],
    [out(blob, `/feedback/12/${secret("feedback screenshot")}.png`), out(BLOB, "/feedback/[redacted]")],
    [out(blob, `/avatars/${secret("contact photo")}.jpg`), out(BLOB, "/avatars/[redacted]")],
    [out(blob, `/avatars-shared/${secret("shared photo")}.jpg`), out(BLOB, "/avatars-shared/[redacted]")],
    [out("hooks.slack.com", `/services/T0/B0/${secret("Slack webhook")}`), out("[redacted].slack.com", "/services/[redacted]")],
    [out("hooks.example.com", `/catch/99/${secret("a person's webhook")}`), out("[redacted].example.com", "/catch/[redacted]")],
    [out("hook.example.org", `/${secret("a webhook with no folder")}`), out("[redacted].example.org", "/[redacted]")],
    [out("calendar.google.com", `/calendar/ical/me%40x.test/private-${secret("a person's calendar")}/basic.ics`), out("[redacted].google.com", "/calendar/[redacted]")],
    [out("gmail.googleapis.com", `/gmail/v1/users/me/messages?q=${secret("mail search")}`), out("gmail.googleapis.com", "/gmail/v1/users/me/messages")],
    // Nothing in the path: the name of the host is the secret.
    [out(`${secret("a webhook that is a host")}.m.pipedream.net`, "/"), out("[redacted].pipedream.net", "/")],
    [out(google, "/calendar/v3/calendars/primary/events?q=x"), out(google, "/calendar/v3/calendars/primary/events")],
    [
      out(google, `/calendar/v3/calendars/${encodeURIComponent(`${secret("a calendar's address")}@x.test`)}/events`),
      out(google, "/calendar/v3/calendars/[redacted]/events"),
    ],
    [out(vertex, "/v1/publishers/google/models/gemini-2.5-flash:generateContent"), out(vertex, "/v1/publishers/google/models/gemini-2.5-flash:generateContent")],
    [out("api.stripe.com", "/v1/checkout/sessions"), out("api.stripe.com", "/v1/checkout/sessions")],
    [`${app}/api/imports/process-stalled`, `${app}/api/imports/process-stalled`],
  ];
  work.set("/api/ops/sweep", async () => {
    for (const [url] of calls) await (await fetch(url, { method: "POST", signal: AbortSignal.timeout(10_000) })).text();
    // The other way out: the SDKs that use node's own client.
    await new Promise((resolve) => get(out(`${secret("a host over node:http")}.example.com`, `/catch/99/${secret("a webhook over node:http")}?k=${secret("its query")}`), (res) => res.resume().on("end", resolve)));
  });
  const { errors, traces } = await ask("/api/ops/sweep");
  assert.deepEqual(leaked(), []);

  // The last ones: the tests' own requests to the app are breadcrumbs too.
  const crumbs = errors[0]?.breadcrumbs?.filter((crumb) => crumb.category === "http").slice(-calls.length - 1) ?? [];
  const spans = traces.find((trace) => trace.transaction === "GET /api/ops/sweep")?.spans?.filter((span) => span.op === "http.client") ?? [];
  assert.equal(crumbs.length, calls.length + 1);
  assert.equal(spans.length, calls.length + 1);
  calls.forEach(([, cleaned], i) => {
    assert.equal(crumbs[i].data?.url, cleaned);
    assert.equal(crumbs[i].data?.status_code, 200);
    assert.equal(spans[i].description, `POST ${cleaned}`);
    assert.ok(spans[i].timestamp! >= spans[i].start_timestamp, "a span is there for its timing");
    assert.equal(spans[i].data["http.response.status_code"], 200);
  });
});

it("what was logged arrives as cleaned text, without the objects", async () => {
  work.set("/api/credits/notices", async () => {
    const refused = Object.assign(new Error(`402 for authorization: Bearer ${secret("bearer in an error")}`), { apiKey: secret("field of an error") });
    console.error("[credits] provider refused", refused, { token: secret("logged token"), note: secret("logged note") });
  });
  const { errors } = await ask("/api/credits/notices");
  assert.deepEqual(leaked(), []);
  const crumb = errors[0]?.breadcrumbs?.find((c) => c.category === "console");
  assert.match(crumb?.message ?? "", /^\[credits\] provider refused Error: 402 for /);
  assert.equal(crumb?.level, "error");
});

it("a thrown object is named by its fields, not sent with them", async () => {
  work.set("/api/ops/sweep", async () => {
    Sentry.captureException({ status: 500, token: secret("token in a thrown object"), nested: { note: secret("note in a thrown object") } });
  });
  const { errors } = await ask("/api/ops/sweep", {}, false);
  assert.match(errors[0]?.exception?.values?.[0]?.value ?? "", /keys: nested, status, token/);
  assert.deepEqual(leaked(), []);
});

it("the edge config sends no more than the server's", async () => {
  // The edge build of the SDK, as far as Node can run it: it looks for its async context here.
  (globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
  const require = createRequire(import.meta.url);
  const serverEntry = require.resolve("@sentry/nextjs");
  const edgeEntry = join(dirname(serverEntry), "edge", "index.js");
  const Edge = require(edgeEntry) as Sdk;
  const serverClient = Sentry.getClient();
  // The config asks for "@sentry/nextjs", which in Node is the server build. Lend it the other.
  const serverModule = require.cache[serverEntry];
  require.cache[serverEntry] = require.cache[edgeEntry];
  await import("../../sentry.edge.config");
  require.cache[serverEntry] = serverModule;
  assert.ok(Edge.getClient() !== serverClient, "the edge config started a client of its own");

  const path = `/api/calendar/${secret("calendar feed, edge")}`;
  const { errors, traces } = await during(async () => {
    Edge.continueTrace({ sentryTrace: SAMPLED, baggage: undefined }, () =>
      Edge.startSpan({ name: `GET ${path}`, op: "http.server" }, () =>
        Edge.captureRequestError(
          new Error("the edge broke"),
          {
            method: "GET",
            path,
            headers: { authorization: secret("bearer, edge"), cookie: `__session=${secret("session, edge")}`, "user-agent": USER_AGENT },
          },
          { routerKind: "App Router", routePath: "/api/calendar/[token]", routeType: "route" }
        )
      )
    );
    // The error and its trace. The SDK starts a flush of its own, which a second one does not wait for.
    for (let tries = 0; received.length < 2 && tries < 100; tries++) await setTimeout(50);
  });
  assert.deepEqual(leaked(), []);
  assert.equal(errors[0]?.exception?.values?.[0]?.value, "the edge broke");
  assert.equal(traces[0]?.transaction, "GET /api/calendar/[redacted]");
  assert.equal(errors[0]?.request?.headers?.["user-agent"], USER_AGENT);
});
