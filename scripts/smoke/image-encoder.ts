/**
 * Vercel's side of picture handling, for smokes: `sharp` ships only with
 * `/api/avatars/encode`, and every other function reaches it over HTTP.
 *
 * Off Vercel the whole of node_modules is in reach, so code that loads `sharp` where a deploy
 * has none passes every test and then fails in production without a word. `setSharp` takes it
 * away; `withEncoder` puts the real route behind `fetch`, so no server is needed.
 *
 * Do the `setSharp("nowhere")` checks first: once the encoder has loaded `sharp`, it stays loaded.
 */
import { registerHooks } from "node:module";
import { POST } from "../../src/app/api/avatars/encode/route";

export const ENCODER_SECRET = "smoke-cron-secret";
export const ENCODER_URL = "http://encoder.test/api/avatars/encode";

/** The environment of a deployed function, with no Blob store: photos are stored inline. */
export const ON_VERCEL = {
  VERCEL: "1",
  CRON_SECRET: ENCODER_SECRET,
  APP_BASE_URL: "http://encoder.test",
  BLOB_READ_WRITE_TOKEN: undefined,
  BLOB_STORE_ID: undefined,
};

export async function withEnv(patch: Record<string, string | undefined>, fn: () => Promise<void>) {
  const previous: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(patch)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    await fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/**
 * Who can load `sharp`: everyone (a laptop), the encoder alone (Vercel), or nobody (a deploy
 * that shipped without all of it). The smokes themselves always can, to make their fixtures.
 */
type SharpReach = "everywhere" | "encoder" | "nowhere";
let reach: SharpReach = "everywhere";
export function setSharp(next: SharpReach) {
  reach = next;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (reach !== "everywhere" && specifier.split("?")[0] === "sharp") {
      const from = context.parentURL ?? "";
      const allowed = from.includes("/scripts/") || (reach === "encoder" && from.includes("/src/lib/avatar-encode."));
      if (!allowed) {
        const missing = reach === "encoder" ? "sharp" : "detect-libc";
        throw Object.assign(new Error(`Cannot find package '${missing}'`), { code: "ERR_MODULE_NOT_FOUND" });
      }
    }
    return nextResolve(specifier, context);
  },
});

/** Every request the encoder saw, and what to answer it with ("route" is the real handler). */
export type EncoderStub = {
  calls: Request[];
  mode: "route" | "500" | "422" | "network" | "html" | ((call: number) => "route" | "500");
};

export async function withEncoderStub(stub: EncoderStub, fn: () => Promise<void>) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input as RequestInfo, init);
    if (!request.url.startsWith(ENCODER_URL)) return realFetch(input as RequestInfo, init);
    stub.calls.push(request.clone());
    const mode = typeof stub.mode === "function" ? stub.mode(stub.calls.length) : stub.mode;
    if (mode === "network") throw new TypeError("fetch failed");
    if (mode === "500") return new Response(null, { status: 500 });
    if (mode === "422") return new Response(null, { status: 422 });
    if (mode === "html") return new Response("<html>Sign in</html>", { headers: { "content-type": "text/html" } });
    return POST(request);
  }) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = realFetch;
  }
}

/** The reports `fn` made, one string each. The clock jumps a minute: warnings are throttled to one. */
let clockSkew = 0;
const realNow = Date.now;
Date.now = () => realNow() + clockSkew;
export async function reportsFrom(fn: () => Promise<void>): Promise<string[]> {
  const reports: string[] = [];
  const real = { warn: console.warn, error: console.error };
  clockSkew += 61_000;
  const listen =
    (level: "warn" | "error") =>
    (...args: unknown[]) => {
      const text = args
        .map((a) =>
          a instanceof Error ? `${a.message} (cause: ${String(a.cause)})` : typeof a === "string" ? a : JSON.stringify(a)
        )
        .join(" ");
      if (text.startsWith("[orbit:")) reports.push(text);
      else real[level](...args);
    };
  console.warn = listen("warn");
  console.error = listen("error");
  try {
    await fn();
  } finally {
    console.warn = real.warn;
    console.error = real.error;
  }
  return reports;
}
