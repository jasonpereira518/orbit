/**
 * The route behind "Tell Jason": one press files an ordinary piece of feedback. The code from
 * the error goes where only admins look, the account comes from the session, and pressing it
 * has a limit of its own, so it never uses up the messages someone can write in the panel.
 *
 * Runs as `demo-user` against a throwaway PGlite. Run: npx tsx scripts/smoke-problem-report-route.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

import { createRequire } from "node:module";
import { eq, like } from "drizzle-orm";
import { submitFeedback } from "../src/actions/feedback";
import { POST } from "../src/app/api/feedback/problem/route";
import { getDb } from "../src/db";
import { feedback, rateLimitBuckets } from "../src/db/schema";

// `after()` and `headers()` only work inside a request. The real module objects (not ESM
// namespaces): the app reads these properties at call time.
const req = createRequire(__filename);
const pending: Promise<unknown>[] = [];
(req("next/server") as { after: (fn: () => unknown) => void }).after = (fn) => {
  pending.push(Promise.resolve(fn()).catch(() => {}));
};
(req("next/headers") as { headers: () => Promise<Headers> }).headers = async () =>
  new Headers({ "user-agent": "smoke" });
globalThis.fetch = (async () => {
  throw new Error("smoke: no network");
}) as typeof fetch;

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${ok || detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
}

const post = async (body: unknown, origin = "https://orbit.test") => {
  const res = await POST(
    new Request("https://orbit.test/api/feedback/problem", {
      method: "POST",
      headers: { "content-type": "application/json", host: "orbit.test", origin },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );
  return { status: res.status, body: (await res.json()) as { ok?: boolean; message?: string; error?: string } };
};

const report = { words: "Couldn’t save that — try again?", page: "/contacts/42", ref: "a1b2c3d4" };

run(async () => {
  const env = process.env as Record<string, string | undefined>;
  const db = await getDb();
  // The runner shares one PGlite per shard, so start and finish with an empty bucket.
  const cleanup = async () => {
    await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.bucket, "feedback%"));
    await db.delete(feedback).where(eq(feedback.subject, "Couldn’t save that"));
  };
  env.NODE_ENV = "development";
  env.ORBIT_DEMO_DATA = "off";
  await cleanup();

  const foreign = await post(report, "https://evil.example");
  check("a cross-site call is refused", foreign.status === 403, foreign);

  env.NODE_ENV = "test";
  const signedOut = await post(report);
  check("a signed-out call is refused", signedOut.status === 401, signedOut);
  env.NODE_ENV = "development";

  for (const [label, body] of [
    ["not JSON", "{"],
    ["no words", { page: "/" }],
    ["a named account", { ...report, userId: "someone-else" }],
  ] as const) {
    const res = await post(body);
    check(`a bad body answers 400 (${label})`, res.status === 400, res);
  }
  const before = await db.select().from(feedback).where(eq(feedback.subject, "Couldn’t save that"));
  check("nothing refused was stored", before.length === 0, before.length);

  const good = await post(report);
  check("a good report answers 200", good.status === 200 && good.body.ok === true, good);
  const rows = await db.select().from(feedback).where(eq(feedback.subject, "Couldn’t save that"));
  check("it is stored once, under the signed-in account", rows.length === 1 && rows[0].userId === "demo-user");
  check("the code is in the context", rows[0]?.context.errorRef === "a1b2c3d4", rows[0]?.context);
  check("the page is the route", rows[0]?.context.route === "/contacts/42", rows[0]?.context);
  check(
    "the sender’s own thread never shows the code",
    !`${rows[0]?.subject}${rows[0]?.text}`.includes("a1b2c3d4")
  );

  // The bad bodies above spent nothing, so four more are allowed and the sixth is not.
  for (let i = 2; i <= 5; i += 1) {
    const res = await post(report);
    check(`quick one number ${i} answers 200`, res.status === 200, res);
  }
  const sixth = await post(report);
  check(
    "a sixth answers 429, and says when in words for a card",
    sixth.status === 429 && /^You’ve told Jason a few times just now — try again in \d+ minutes?$/.test(sixth.body.message ?? ""),
    sixth
  );
  const written = await submitFeedback({ subject: "Couldn’t save that", text: "It happens every time", path: "/contacts/42" });
  check("someone at that limit can still write to him", written.ok, written);

  await Promise.all(pending);
  await cleanup();
  if (failures) throw new Error(`${failures} check(s) failed`);
  console.log("\nProblem report route checks passed.");
});
