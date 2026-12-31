/**
 * A failed database statement must not carry the values it was writing into any place errors
 * go: the log, Sentry, `error_events`, or Slack.
 *
 * Drizzle's `DrizzleQueryError` message ends with `params: <values>`, and those values are
 * often a note about a named person. A write grouped with others skips Drizzle's wrapper and
 * throws the driver's own error, which has the row in its fields.
 *
 * (The feedback Slack DM is not covered here: main deliberately sends the feedback text to
 * the operator, and the privacy page discloses it.)
 *
 * Every assertion below uses the real modules; Slack is caught at `fetch`, the console by
 * replacing `console.error`.
 *
 * Run: npx tsx scripts/smoke-error-redaction.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

import { inspect } from "node:util";
import * as Sentry from "@sentry/nextjs";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { desc } from "drizzle-orm";
import { getDb } from "../src/db";
import { errorEvents } from "../src/db/schema";
import { redactDbError, redactQueryParams } from "../src/lib/db-error-redact";
import { recordErrorEvent } from "../src/lib/error-events";
import { reportError } from "../src/lib/report-error";
import { reportRequestError } from "../src/lib/request-errors";
import { scrubSentryEvent } from "../src/lib/sentry-scrub";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

const NOTE = "Coffee with Priya Raman (priya.raman@example.test, +1 415 555 0134) — she is interviewing at Stripe and asked me not to tell her manager";
const SENSITIVE = ["Priya Raman", "415 555 0134", "interviewing at Stripe", "priya.raman@example.test"];
const leaks = (text: string) => SENSITIVE.filter((s) => text.includes(s));

/** Every line after the first is one that Sentry's parser takes for a call in the stack. */
const LONG_NOTE = `Lunch with Priya Raman
She told me what the offer from Stripe was (more than here)
------
    at Priya's desk (/home/priya/salary.js:3:14)
and that her manager must not hear of it`;
const longLeaks = (text: string) => ["Priya", "the offer", "more than here", "------", "salary", "her manager"].filter((s) => text.includes(s));

function failedInsert(note = NOTE) {
  // What the driver throws for a unique violation: the offending value sits in `detail`.
  const pg = Object.assign(new Error('duplicate key value violates unique constraint "memory_chunks_pkey"'), {
    code: "23505",
    detail: `Key (content)=(${note}) already exists.`,
  });
  return new DrizzleQueryError('insert into "memory_chunks" ("user_id", "content") values ($1, $2)', ["user_2smoke", note], pg);
}

/** What Neon's driver throws. Every field that Postgres can quote the row in does. */
function driverError(note = NOTE) {
  return Object.assign(new Error('duplicate key value violates unique constraint "memory_chunks_pkey"'), {
    name: "NeonDbError",
    severity: "ERROR",
    code: "23505",
    detail: `Key (content)=(${note}) already exists.`,
    hint: `Change "${note}".`,
    internalQuery: `select check_note('${note}')`,
    where: `SQL statement "select check_note('${note}')"`,
    schema: "public",
    table: "memory_chunks",
    column: "content",
    constraint: "memory_chunks_pkey",
  });
}

/** All an error holds, down every cause: more than a console prints. */
const everything = (value: unknown) => inspect(value, { depth: 20, showHidden: true, maxStringLength: null });

/** `inner` as the cause of the cause of … an ordinary error, `levels` down. */
function wrapped(inner: unknown, levels: number): Error {
  let err = inner;
  for (let level = levels; level > 0; level--) err = new Error(`step ${level} did not finish`, { cause: err });
  return err as Error;
}

/** Captures what `fn` sends to Slack (both the webhook and the bot DM go through fetch). */
async function slackBodies(fn: () => Promise<void>): Promise<string[]> {
  const bodies: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(String(init?.body ?? ""));
    return new Response(JSON.stringify({ ok: true, channel: { id: "D1" } }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = real;
  }
  return bodies;
}

async function main() {
  console.log("The redaction itself");
  const err = failedInsert();
  const safe = redactDbError(err) as Error;
  check("the SQL is kept", safe.message.includes('insert into "memory_chunks"'));
  check("the values are gone from the message", leaks(safe.message).length === 0, safe.message);
  check("...and from the stack", leaks(safe.stack ?? "").length === 0);
  check("...and from the cause, whose `detail` echoed the row", leaks(JSON.stringify(safe.cause) + String((safe.cause as Error).message)).length === 0 && !("detail" in (safe.cause as object)));
  check("the cause keeps its Postgres code", (safe.cause as { code?: string }).code === "23505");
  check("the caught error itself is not mutated", err.message.includes("Priya Raman"));
  check("an error that is not a failed query passes through untouched", redactDbError(new Error("boom")) instanceof Error && (redactDbError(new Error("boom")) as Error).message === "boom");
  check("a failed-query message wrapped in other text is redacted too", leaks(redactQueryParams(`Import failed: ${err.message}`)).length === 0);

  console.log("\nA failed query that is the cause of another error");
  const query = failedInsert();
  const outer = Object.assign(new TypeError("Could not save the note", { cause: query }), { code: "SAVE", status: 500, digest: "2718281828" });
  const outerSafe = redactDbError(outer) as typeof outer;
  check("the values are gone from every level", leaks(everything(outerSafe)).length === 0, everything(outerSafe).slice(0, 400));
  check("the query's SQL and the driver's code are kept", everything(outerSafe).includes('insert into "memory_chunks"') && everything(outerSafe).includes("23505"));
  check(
    "the outer error keeps its name, message, stack, code, status and digest",
    outerSafe !== outer && (["name", "message", "stack", "code", "status", "digest"] as const).every((key) => outerSafe[key] === outer[key])
  );
  check("the query keeps the frames of its stack", /\n\s+at .*failedInsert/.test((outerSafe.cause as Error).stack ?? ""));
  check("the original keeps its cause, untouched", outer.cause === query && query.message.includes("Priya Raman") && query.params[1] === NOTE);
  for (const levels of [2, 3, 4, 5]) {
    check(`the values are gone ${levels} causes down`, leaks(everything(redactDbError(wrapped(failedInsert(), levels)))).length === 0);
  }
  const deep = redactDbError(wrapped(new DrizzleQueryError("select 1", [NOTE], wrapped(failedInsert(), 5)), 2));
  check("what lies under the fifth cause does not come along", leaks(everything(deep)).length === 0);
  check("a cause that is a failed query's text is redacted", leaks(everything(redactDbError(wrapped(query.message, 1)))).length === 0);
  const oddDriver = new DrizzleQueryError("select 1", [NOTE], { code: "23505", detail: NOTE } as unknown as Error);
  check("a driver's cause that is no Error leaves its fields behind", leaks(everything(redactDbError(oddDriver))).length === 0);
  const looped = failedInsert();
  looped.cause = wrapped(looped, 1);
  check("a query that is its own cause's cause ends, without values", leaks(everything(redactDbError(looped))).length === 0);
  const pattern = new DrizzleQueryError("select '$&', '$`' where note = $1", [NOTE]);
  check("SQL that reads like a replacement pattern brings no values back", leaks(everything(redactDbError(pattern))).length === 0);

  console.log("\nThe driver's own error, with no failed query around it");
  const driver = driverError();
  const { message, stack } = driver;
  const grouped = wrapped(driver, 1);
  for (const [label, safe] of [
    ["thrown raw", redactDbError(driver)],
    ["under another error", (redactDbError(grouped) as Error).cause],
  ] as const) {
    check(`${label}, it loses the row`, leaks(everything(safe)).length === 0, everything(safe).slice(0, 400));
    check(
      `${label}, it keeps its name, message, stack, code and the names from the schema`,
      safe !== driver && (["name", "message", "stack", "code", "table", "column", "constraint"] as const).every((key) => (safe as typeof driver)[key] === driver[key])
    );
  }
  check("the original keeps its fields", driver.detail.includes("Priya Raman") && driver.message === message && driver.stack === stack && grouped.cause === driver);
  for (const field of ["detail", "where", "internalQuery"]) {
    const only = Object.assign(new Error("refused"), { [field]: NOTE });
    check(`\`${field}\` alone is enough`, leaks(everything(redactDbError(only))).length === 0);
  }

  const plain = wrapped({ status: 503 }, 3);
  const selfCaused = new Error("round and round");
  selfCaused.cause = selfCaused;
  for (const [label, value] of [
    ["an error with causes", plain],
    ["an error that is its own cause", selfCaused],
    ["an error already redacted", outerSafe],
    ["a driver's error with no row in it", Object.assign(new Error("Server error (HTTP status 402): {}"), { name: "NeonDbError", code: undefined, detail: undefined })],
    ["a thrown string", "boom"],
    ["nothing", undefined],
  ] as const) {
    check(`with nothing to redact, ${label} comes back as the same object`, redactDbError(value) === value);
  }

  console.log("\nSentry");
  const event = scrubSentryEvent({
    message: err.message,
    exception: { values: [{ value: err.message }] },
    extra: { params: err.params, nested: { note: `params were: ${NOTE}`, list: [err.message] } },
    spans: [{ description: `GET https://api.example.test/lookup?me=${encodeURIComponent("secret-ticket")}` }],
  });
  check("the exception value carries no values", leaks(event.exception!.values![0].value!).length === 0, event.exception!.values![0].value);
  // Only failed-query text is recognisable; prose a caller puts in `extra` itself is that
  // caller's to leave out (ReportContext says: ids, counts, a provider, a status).
  const nested = event.extra?.nested as { list: string[] };
  check("a failed-query message nested inside an extra is redacted", leaks(nested.list[0]).length === 0, nested.list[0]);
  check("span descriptions are scrubbed", !event.spans![0].description!.includes("secret-ticket"));

  console.log("\nThe log (reportError)");
  const logged: string[] = [];
  // What Sentry is handed, and the event it makes of that before any scrubbing. Without the lines
  // of source around an error, and without what was printed: this file has the note in both.
  // Nothing is sent.
  const handed: string[] = [];
  /** The same events as they would leave, scrubbed. */
  const sent: Sentry.ErrorEvent[] = [];
  const arrived = async (count: number) => {
    for (let tries = 0; sent.length < count && tries < 100; tries++) await new Promise((resolve) => setTimeout(resolve, 50));
  };
  process.env.SENTRY_DSN = "https://public@sentry.invalid/0";
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    integrations: (defaults) => defaults.filter((integration) => !["ContextLines", "Console"].includes(integration.name)),
    beforeSend: (made, hint) => {
      handed.push(everything([hint.originalException, made]));
      sent.push(scrubSentryEvent(made));
      return null;
    },
  });
  const realError = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args.map((a) => (typeof a === "string" ? a : everything(a))).join(" "));
  };
  try {
    reportError(err, { where: "smoke.error-redaction", extra: { lastError: err.message } });
    reportError(outer, { where: "smoke.error-redaction", extra: { attempts: [{ error: err.message }], at: new Date(0) } });
    reportError(driver, { where: "smoke.error-redaction" });
    reportError(grouped, { where: "smoke.error-redaction" });
    // Sentry is imported on the first report.
    await arrived(4);
  } finally {
    console.error = realError;
  }
  check("the log line names the call site", logged.some((l) => l.includes("[orbit:smoke.error-redaction]")));
  check("the log line carries no values", leaks(logged[0]).length === 0, logged[0].slice(0, 400));
  check("...nor does one whose cause and nested extra held them", leaks(logged[1]).length === 0, logged[1].slice(0, 400));
  check("...and an extra that is a date is still one", logged[1].includes("1970-01-01T00:00:00.000Z"));
  check("...nor do the driver's own error and one caused by it", logged.length === 4 && leaks(logged.join("\n")).length === 0, logged.slice(2).join("\n").slice(0, 400));
  check("...which still say what was refused", logged.slice(2).every((l) => ["23505", "memory_chunks_pkey"].every((name) => l.includes(name))));
  check("Sentry is handed all four", handed.length === 4, `${handed.length}`);
  check("...without the values", leaks(handed.join("\n")).length === 0, leaks(handed.join("\n")).join(", "));

  console.log("\nUncaught, in Sentry (reportRequestError)");
  const request = { path: "/api/calendar/feedtokensecret123", method: "GET", headers: {} };
  const route = { routerKind: "App Router", routePath: "/api/calendar/[token]", routeType: "route", revalidateReason: undefined, renderSource: undefined, renderType: undefined } as never;
  for (const [label, uncaught] of [
    ["a failed query", failedInsert(LONG_NOTE)],
    ["the driver's own error", driverError(LONG_NOTE)],
  ] as const) {
    const n = sent.length;
    await reportRequestError(Object.assign(uncaught, { digest: "2718281828" }), request, route);
    await arrived(n + 1);
    check(`${label}: nothing of the note is in the event`, sent.length === n + 1 && longLeaks(everything(sent[n])).length === 0, longLeaks(everything(sent[n])).join(", "));
    check("...or in what Sentry was handed", longLeaks(handed[n] ?? "Priya").length === 0);
    check("...the digest and the route are still tags", sent[n]?.tags?.digest === "2718281828" && sent[n]?.tags?.where === "route:/api/calendar/[token]");
  }

  // The SDK listens for these itself, so nothing of Orbit's sees the error before it does.
  console.log("\nA rejection nobody handled, in Sentry");
  for (const [label, rejected] of [
    ["a failed query", failedInsert(LONG_NOTE)],
    ["one that caused another error", wrapped(failedInsert(LONG_NOTE), 1)],
  ] as const) {
    const n = sent.length;
    void Promise.reject(rejected);
    await arrived(n + 1);
    const values = sent[n]?.exception?.values ?? [];
    const failed = values.find((value) => value.value?.startsWith("Failed query: "));
    check(`${label} arrives by the SDK's own listener`, sent[n]?.extra?.unhandledPromiseRejection === true && Boolean(failed));
    check("...with nothing of the note", longLeaks(everything(sent[n])).length === 0, longLeaks(everything(sent[n])).join(", "));
    check("...and with its real frames, down to the newest", failed?.stacktrace?.frames?.at(-1)?.function === "failedInsert", failed?.stacktrace?.frames?.at(-1)?.function);
  }

  console.log("\nerror_events");
  await recordErrorEvent({ source: "smoke", kind: "smoke.redaction", message: err.message });
  const db = await getDb();
  const [row] = await db.select().from(errorEvents).orderBy(desc(errorEvents.createdAt)).limit(1);
  check("the stored message keeps the SQL and drops the values", Boolean(row?.message?.includes("memory_chunks")) && leaks(row?.message ?? "").length === 0, row?.message ?? "");

  console.log("\nSlack");
  process.env.SLACK_OPS_WEBHOOK_URL = "https://hooks.slack.invalid/smoke";
  delete process.env.SENTRY_DSN;
  const unhandled = await slackBodies(() => reportRequestError(err, request, route));
  check("the unhandled-error post went out", unhandled.length === 1);
  check("...without the statement's values", leaks(unhandled.join("")).length === 0, unhandled.join("").slice(0, 300));
  check("...or the calendar-feed token in the path", !unhandled.join("").includes("feedtokensecret123"));

  if (failures > 0) throw new Error(`${failures} error-redaction check(s) failed`);
  console.log("\nAll error-redaction checks passed.");
}

run(main);
