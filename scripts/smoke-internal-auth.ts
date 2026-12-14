/**
 * Asserts the shared-secret gate on Orbit's internal job routes is fail-CLOSED.
 *
 * Four routes are hit by Vercel Cron, by the ops scheduler, and by the app's own
 * self-continuation `fetch` — never by a browser: `/api/imports/process-stalled`,
 * `/api/imports/[id]/continue`, `/api/embeddings/backfill` and
 * `/api/linkedin/timeline-events/backfill`. Each used to carry its own inline check that
 * returned `true` whenever `CRON_SECRET` was unset, so forgetting one env var in production
 * turned all four into anonymous triggers. `isInternalRequest()` in `src/lib/internal-auth.ts`
 * replaces those copies: it opens the door without a secret only in local development.
 *
 * Run: npx tsx scripts/smoke-internal-auth.ts
 */
import "./smoke/_env";

import { INTERNAL_FETCH_TIMEOUT_MS, internalAuthHeaders, internalFetch, isInternalRequest } from "../src/lib/internal-auth";
import { GET as processStalled } from "../src/app/api/imports/process-stalled/route";
import { POST as continueImport } from "../src/app/api/imports/[id]/continue/route";
import { POST as embeddingBackfill } from "../src/app/api/embeddings/backfill/route";
import { POST as workHistoryResearch } from "../src/app/api/work-history/research/route";
import { POST as workHistorySweep } from "../src/app/api/work-history/sweep/route";
import { POST as monthlyUpkeep } from "../src/app/api/contacts/monthly-upkeep/route";
import { POST as nameSweep } from "../src/app/api/contacts/name-sweep/route";
import { POST as closenessRecalibrate } from "../src/app/api/closeness/recalibrate/route";
import { POST as emailIntelSweep } from "../src/app/api/email-intel/sweep/route";
import { POST as timelineBackfill } from "../src/app/api/linkedin/timeline-events/backfill/route";
import { POST as runCaptureJob } from "../src/app/api/capture/jobs/[id]/run/route";
import { POST as radarRun } from "../src/app/api/radar/run/route";
import { POST as radarWeb } from "../src/app/api/radar/web/route";
import { POST as cronTick } from "../src/app/api/cron/tick/route";
import { POST as radarDigest } from "../src/app/api/radar/digest/route";

const SECRET = "smoke-internal-auth-secret";

function check(label: string, cond: boolean, detail?: string) {
  if (!cond) throw new Error(`${label} FAILED${detail ? `: ${detail}` : ""}`);
  console.log("  ok  " + label);
}

function req(authorization?: string, method = "POST") {
  return new Request("http://localhost/internal", {
    method,
    headers: {
      "content-type": "application/json",
      ...(authorization ? { authorization } : {}),
    },
    body: method === "GET" ? undefined : JSON.stringify({ userId: "smoke-internal-auth-user" }),
  });
}

/** Env is read at call time by design, so each block sets exactly the shape it asserts. */
function env(over: { CRON_SECRET?: string; VERCEL?: string; NODE_ENV?: string; APP_BASE_URL?: string }) {
  const bag = process.env as Record<string, string | undefined>;
  for (const key of ["CRON_SECRET", "VERCEL", "NODE_ENV", "APP_BASE_URL"]) delete bag[key];
  Object.assign(process.env, over);
}

async function main() {
  console.log("Internal-route auth (isInternalRequest)...");

  env({ CRON_SECRET: SECRET });
  check("correct bearer is accepted", isInternalRequest(req(`Bearer ${SECRET}`)));
  check("wrong bearer is rejected", !isInternalRequest(req("Bearer nope")));
  check(
    "bearer of a different length is rejected, not thrown",
    !isInternalRequest(req(`Bearer ${SECRET}-and-more`))
  );
  check("missing header is rejected", !isInternalRequest(req()));
  check(
    "internalAuthHeaders() carries the bearer",
    internalAuthHeaders().Authorization === `Bearer ${SECRET}`
  );

  env({ CRON_SECRET: SECRET, APP_BASE_URL: "http://orbit.test" });
  let seen: { url: string; auth: string | null } | null = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen = { url: String(input), auth: new Headers(init?.headers).get("authorization") };
    return new Response("{}");
  }) as typeof fetch;
  try {
    await internalFetch("/api/imports/imp_x/continue", { method: "POST" });
  } finally {
    globalThis.fetch = realFetch;
  }
  check(
    "internalFetch targets the app base URL with the bearer",
    seen !== null &&
      (seen as { url: string; auth: string | null }).url === "http://orbit.test/api/imports/imp_x/continue" &&
      (seen as { url: string; auth: string | null }).auth === `Bearer ${SECRET}`,
    JSON.stringify(seen)
  );

  let seenSignal: AbortSignal | null | undefined;
  const realFetch2 = globalThis.fetch;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    seenSignal = init?.signal;
    return new Response("{}");
  }) as typeof fetch;
  const own = new AbortController();
  let ownSeen: AbortSignal | null | undefined;
  try {
    await internalFetch("/api/embeddings/backfill", { method: "POST" });
    const defaulted = seenSignal;
    await internalFetch("/api/embeddings/backfill", { method: "POST", signal: own.signal });
    ownSeen = seenSignal;
    check("internalFetch always carries an abort signal", defaulted instanceof AbortSignal && !defaulted.aborted);
  } finally {
    globalThis.fetch = realFetch2;
  }
  check("a caller's own signal wins", ownSeen === own.signal);
  check("the default timeout is ten seconds", INTERNAL_FETCH_TIMEOUT_MS === 10_000);

  env({ VERCEL: "1", NODE_ENV: "production" });
  check("no secret on Vercel → closed", !isInternalRequest(req()));
  check("internalAuthHeaders() is empty without a secret", Object.keys(internalAuthHeaders()).length === 0);

  env({ NODE_ENV: "production" });
  check("no secret in production off Vercel → closed", !isInternalRequest(req()));

  env({ NODE_ENV: "development" });
  check("no secret in local development → open", isInternalRequest(req()));

  env({ NODE_ENV: "development", VERCEL: "1" });
  check("no secret in a Vercel dev build → closed", !isInternalRequest(req()));

  console.log("\nRoutes reject unauthenticated calls when no secret is configured on Vercel...");
  env({ VERCEL: "1", NODE_ENV: "production" });
  const stalled = await processStalled(req(undefined, "GET"));
  check("process-stalled → 401", stalled.status === 401, `got ${stalled.status}`);
  const cont = await continueImport(req(), { params: Promise.resolve({ id: "smoke-import" }) });
  check("imports/[id]/continue → 401", cont.status === 401, `got ${cont.status}`);
  const emb = await embeddingBackfill(req());
  check("embeddings/backfill → 401", emb.status === 401, `got ${emb.status}`);
  const wh = await workHistoryResearch(req());
  check("work-history/research → 401", wh.status === 401, `got ${wh.status}`);
  const whs = await workHistorySweep(req());
  check("work-history/sweep → 401", whs.status === 401, `got ${whs.status}`);
  const monthly = await monthlyUpkeep(req());
  check("contacts/monthly-upkeep → 401", monthly.status === 401, `got ${monthly.status}`);
  const names = await nameSweep(req());
  check("contacts/name-sweep → 401", names.status === 401, `got ${names.status}`);
  const recal = await closenessRecalibrate(req());
  check("closeness/recalibrate → 401", recal.status === 401, `got ${recal.status}`);
  const emailIntel = await emailIntelSweep(req());
  check("email-intel/sweep → 401", emailIntel.status === 401, `got ${emailIntel.status}`);
  const tl = await timelineBackfill(req());
  check("linkedin/timeline-events/backfill → 401", tl.status === 401, `got ${tl.status}`);
  const cap = await runCaptureJob(req(), { params: Promise.resolve({ id: "smoke-capture" }) });
  check("capture/jobs/[id]/run → 401", cap.status === 401, `got ${cap.status}`);
  const radar = await radarRun(req());
  check("radar/run → 401", radar.status === 401, `got ${radar.status}`);
  const web = await radarWeb(req());
  check("radar/web → 401", web.status === 401, `got ${web.status}`);
  const digest = await radarDigest(req());
  check("radar/digest → 401", digest.status === 401, `got ${digest.status}`);
  const tick = await cronTick(req());
  check("cron/tick → 401", tick.status === 401, `got ${tick.status}`);

  console.log("\nRoutes reject a wrong bearer when a secret is configured...");
  env({ CRON_SECRET: SECRET, VERCEL: "1", NODE_ENV: "production" });
  const wrong = await Promise.all([
    processStalled(req("Bearer nope", "GET")),
    continueImport(req("Bearer nope"), { params: Promise.resolve({ id: "smoke-import" }) }),
    embeddingBackfill(req("Bearer nope")),
    timelineBackfill(req("Bearer nope")),
    runCaptureJob(req("Bearer nope"), { params: Promise.resolve({ id: "smoke-capture" }) }),
    radarRun(req("Bearer nope")),
    radarWeb(req("Bearer nope")),
    radarDigest(req("Bearer nope")),
  ]);
  check(
    "all eight → 401",
    wrong.every((r) => r.status === 401),
    wrong.map((r) => r.status).join(",")
  );

  console.log("\nAll internal-auth checks passed.");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
