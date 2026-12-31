/**
 * Serves one build made by `build.mjs` on a throwaway copy of one seeded account.
 *
 *   node scripts/dev/perf/journeys/serve.mjs --build=base --tier=500 --port=4101 [--latency=20] [--ai=1] [--trace=file.jsonl]
 *
 * --latency is the wait added to every database statement (ORBIT_SIM_DB_LATENCY_MS), standing
 * in for one Neon HTTPS round trip. --ai=1 points the app at latency/mock-providers.mjs on
 * :3999. No real key, database or account is reachable: every credential is blanked here.
 * https://localhost:<port> is the address to test (HTTP/2, like production); Next itself is on
 * http://localhost:<port + 1000>. The copy lives in .data/perf-run/<port> and is replaced on each start.
 */
import { cpSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { flag } from "../../../../latency/lib/stats.mjs";

const root = resolve(import.meta.dirname, "../../../..");
const build = flag("build", "base");
const tier = flag("tier", "500");
const port = Number(flag("port", "4101"));
const dist = join(root, ".data/perf-build", build);
const run = join(root, ".data/perf-run", String(port));

rmSync(run, { recursive: true, force: true });
cpSync(join(root, ".data/perf-tiers", tier), run, { recursive: true });

// Nothing from the shell or a .env file may leak in: `next` never overrides a variable that is
// already set, so a blank one also wins over .env.local.
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|DATABASE|_URL$|DSN|WEBHOOK/i.test(k)) delete process.env[k];
Object.assign(process.env, {
  NODE_ENV: "production",
  ORBIT_MEASURE: "1",
  ORBIT_DEMO_DATA: "off",
  NEXT_TELEMETRY_DISABLED: "1",
  DATABASE_URL: "",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "",
  CLERK_SECRET_KEY: "",
  ORBIT_PGLITE_DIR: run.replaceAll("\\", "/"),
  ORBIT_SIM_DB_LATENCY_MS: flag("latency", "20"),
  ORBIT_JEV: "off",
});
if (flag("ai", "0") === "1") {
  const mock = "http://127.0.0.1:3999";
  Object.assign(process.env, {
    ORBIT_AI_RESULT_CACHE: "off",
    ORBIT_MANAGED_ANTHROPIC_API_KEY: "mock",
    ORBIT_MANAGED_OPENAI_API_KEY: "mock",
    GOOGLE_GEMINI_BASE_URL: mock,
    OPENAI_BASE_URL: `${mock}/v1`,
    ANTHROPIC_BASE_URL: mock,
  });
}

// Third parties (photo lookups, mostly) answer "not found" after a fixed wait: no benchmark
// traffic leaves the machine, and a slow outside service cannot pose as a slow Orbit.
const EXTERNAL_MS = Number(flag("external", "400"));
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (["localhost", "127.0.0.1"].includes(url.hostname)) return realFetch(input, init);
  await new Promise((r) => setTimeout(r, EXTERNAL_MS));
  return new Response("not found", { status: 404 });
};

// --trace=file.jsonl: every statement with its start and end, for finding what a slow page
// waited for. PGlite runs one statement at a time, so background work can delay a page here
// in a way Neon would not; the trace is how to tell the two apart. Never on in a benchmark.
if (flag("trace")) {
  const { appendFileSync, writeFileSync } = await import("node:fs");
  const file = join(root, flag("trace"));
  writeFileSync(file, "");
  const { PGlite } = await import("@electric-sql/pglite");
  const query = PGlite.prototype.query ?? Object.getPrototypeOf(PGlite.prototype).query;
  PGlite.prototype.query = async function (sql, ...rest) {
    const start = Date.now();
    try { return await query.call(this, sql, ...rest); } finally {
      appendFileSync(file, JSON.stringify({ start, end: Date.now(), sql: String(sql).replace(/\s+/g, " ").slice(0, 220) }) + "\n");
    }
  };
}

/**
 * HTTPS + HTTP/2 on `port`, passed on to Next's plain HTTP/1.1 on `to`. Production is served
 * over HTTP/2. Straight to Next, Chrome allows six requests at a time, and a contacts list
 * looking up photos filled all six, so the next page's request queued for over a second in
 * the browser: a delay no real visitor has.
 */
async function http2Front(port, to) {
  const { createSecureServer } = await import("node:http2");
  const { Agent, request } = await import("node:http");
  const { spawnSync } = await import("node:child_process");
  const { existsSync, mkdirSync } = await import("node:fs");
  const dir = join(root, ".data/perf-cert");
  if (!existsSync(join(dir, "cert.pem"))) {
    mkdirSync(dir, { recursive: true });
    const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "30", "-subj", "/CN=localhost", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { encoding: "utf8" });
    if (made.status !== 0) throw new Error(`openssl is needed for the local certificate: ${made.error ?? made.stderr}`);
  }
  // Next closes an idle connection after 5 s. Dropping ours first means a request is never sent
  // down one that is closing, which would come back as a 502 that Orbit never answered.
  const agent = new Agent({ keepAlive: true, maxSockets: Infinity, timeout: 3_000 });
  const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "http2-settings"]);
  const front = createSecureServer({ key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")), allowHTTP1: true }, (req, res) => {
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !k.startsWith(":")));
    headers.host = req.headers[":authority"] ?? req.headers.host;
    headers["x-forwarded-proto"] = "https";
    const up = request({ host: "localhost", port: to, method: req.method, path: req.url, headers, agent }, (r) => {
      res.writeHead(r.statusCode, Object.fromEntries(Object.entries(r.headers).filter(([k]) => !HOP.has(k))));
      r.pipe(res);
    });
    // An idle connection timing out must not cut a slow answer short, only free the socket.
    up.on("timeout", () => {});
    up.on("error", (e) => {
      console.error(`front: ${req.method} ${req.url.slice(0, 120)}: ${e.message}`);
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    res.on("close", () => { if (!res.writableFinished) up.destroy(); });
    req.pipe(up);
  });
  await new Promise((resolve, reject) => front.once("error", reject).listen(port, "localhost", resolve));
}

const { config } = JSON.parse(readFileSync(join(dist, "required-server-files.json"), "utf8"));
// The same way Next's own standalone server starts: the config the build was made with.
process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(config);
process.chdir(root);
const require = createRequire(import.meta.url);
const { startServer } = require("next/dist/server/lib/start-server.js");
await startServer({ dir: root, isDev: false, config, hostname: "localhost", port: port + 1000, allowRetry: false });
await http2Front(port, port + 1000);
console.log(`ready build=${build} tier=${tier} port=${port} pid=${process.pid}`);
