/**
 * What a signed-in person meets when Neon refuses every query (Sentry ORBIT-1B, Dec 2026: the
 * free plan's quota ran out and each statement answered HTTP 402).
 *
 * The real driver runs here, against a stubbed `fetch`, so the error has the shape production
 * throws rather than one this file made up.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it, mock } from "node:test";
import { DrizzleQueryError } from "drizzle-orm/errors";
import {
  DATABASE_OUTAGE_DIGEST,
  DATABASE_OUTAGE_MESSAGE,
  friendlyError,
  isDatabaseOutage,
} from "@/lib/errors";
import { markDatabaseOutage } from "@/lib/report-error";

const FALLBACK = "That didn’t save — try again?";
const QUOTA_BODY = JSON.stringify({
  message: "Your account or project has exceeded the quota. Upgrade your plan to increase limits.",
});

const realFetch = globalThis.fetch;
let queries = 0;

before(() => {
  // Demo mode (no Clerk keys, `next dev`) counts as signed in, which is the branch that reads
  // the database. The host is reserved, and `fetch` never leaves the process.
  delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  delete process.env.SENTRY_DSN;
  Object.assign(process.env, {
    NODE_ENV: "development",
    DATABASE_URL: "postgresql://user:pass@db.invalid/orbit",
  });
  globalThis.fetch = async () => {
    queries++;
    return new Response(QUOTA_BODY, { status: 402 });
  };
  mock.method(console, "warn", () => {});
  mock.method(console, "error", () => {});
});

beforeEach(() => {
  queries = 0;
});

after(() => {
  globalThis.fetch = realFetch;
  mock.restoreAll();
});

async function thrownBy(fn: () => Promise<unknown>): Promise<Error & { digest?: string }> {
  try {
    await fn();
  } catch (err) {
    return err as Error & { digest?: string };
  }
  throw new Error("expected a throw");
}

describe("while the database refuses every query", () => {
  it("sign-in still sends a signed-in visitor into the app", async () => {
    const { redirectIfAuthenticated } = await import("@/lib/auth");
    const err = await thrownBy(redirectIfAuthenticated);
    assert.ok(queries > 0, "the stubbed database was never asked");
    assert.match(err.digest ?? String(err), /^NEXT_REDIRECT;[a-z]+;\/dashboard;/);
  });

  it("the account gate throws the driver's own error, marked with the outage digest", async () => {
    const { requireUserId } = await import("@/lib/auth");
    const err = await thrownBy(requireUserId);
    assert.ok(queries > 0, "the stubbed database was never asked");
    assert.equal(err.digest, DATABASE_OUTAGE_DIGEST);
    assert.match(`${err.message} ${(err.cause as Error | undefined)?.message ?? ""}`, /HTTP status 402/);
  });
});

describe("marking an outage", () => {
  const marked = (err: unknown) => isDatabaseOutage(markDatabaseOutage(err));
  const neon = (message: string) => Object.assign(new Error(message), { name: "NeonDbError" });
  const refused = neon(`Server error (HTTP status 402): ${QUOTA_BODY}`);

  it("knows Neon's 402, bare or wrapped by drizzle", () => {
    assert.equal(marked(refused), true);
    assert.equal(marked(new DrizzleQueryError("select 1", [], refused)), true);
  });

  it("knows the digest, which is all production sends the browser", () => {
    const digested = Object.assign(
      new Error("An error occurred in the Server Components render. The specific message is omitted in production builds"),
      { digest: DATABASE_OUTAGE_DIGEST }
    );
    assert.equal(isDatabaseOutage(digested), true);
    assert.equal(friendlyError(digested, FALLBACK), DATABASE_OUTAGE_MESSAGE);
  });

  it("leaves every other failure alone", () => {
    const others = [
      neon('column "x" does not exist'),
      neon("Server error (HTTP status 500): {}"),
      // Someone else's 402: an AI provider out of credit is not Orbit being down.
      new Error("402 Payment Required: insufficient credits"),
      new Error("Server error (HTTP status 402): not the database"),
      null,
      "402",
    ];
    for (const err of others) assert.equal(marked(err), false, String(err));
  });

  it("survives an error that is its own cause", () => {
    const loop = new Error("loop");
    loop.cause = loop;
    assert.equal(marked(loop), false);
  });
});

describe("friendlyError during an outage", () => {
  it("says Orbit is unavailable instead of blaming the thing the person was doing", () => {
    const err = Object.assign(new Error("Server error (HTTP status 402): {}"), { name: "NeonDbError" });
    assert.equal(friendlyError(markDatabaseOutage(err), FALLBACK), DATABASE_OUTAGE_MESSAGE);
    assert.equal(friendlyError(DATABASE_OUTAGE_MESSAGE, FALLBACK), DATABASE_OUTAGE_MESSAGE);
  });
});
