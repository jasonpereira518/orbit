/**
 * Time to an AI answer, through production servers and a stand-in provider with fixed delays
 * (`latency/mock-providers.mjs`). What differs between two builds is therefore Orbit's own time:
 * the database work and the order of the model calls. It says nothing about answer quality.
 *
 *   node scripts/dev/perf/journeys/ai.mjs --builds=base,opt --runs=30 --out=ai.json [--tier=500]
 *
 * Steps: `first word` and `whole answer` of a chat question of each kind.
 */
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { flag, writeJson } from "../../../../latency/lib/stats.mjs";

const HERE = "scripts/dev/perf/journeys";
const BUILDS = flag("builds", "base,opt").split(",");
const RUNS = Number(flag("runs", "30"));
const TIER = flag("tier", "500");
const OUT = flag("out", ".data/tmp/ai.json");
const QUESTIONS = {
  lookup: "Who do I know at Acme?",
  open: "Who should I talk to about hiring a staff engineer in Toronto?",
  person: "What did I last discuss with Grace?",
};

async function ask(port, question) {
  const t = performance.now();
  const res = await fetch(`http://localhost:${port}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: `http://localhost:${port}` },
    body: JSON.stringify({ question }),
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 120)}`);
  let first = null, chars = 0, buffer = "", failed = null;
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const e = JSON.parse(line.slice(5));
      if (e.type === "answer") { first ??= performance.now() - t; chars += e.delta.length; }
      if (e.type === "error") failed = e.message ?? "error event";
    }
  }
  if (failed || !chars) throw new Error(failed ?? "no answer text");
  return { first, whole: performance.now() - t, chars };
}

const samples = [];
const mock = spawn(process.execPath, ["latency/mock-providers.mjs"], { stdio: "ignore" });
const servers = BUILDS.map((build, i) => ({ build, port: 4101 + i }));
const children = servers.map(({ build, port }) => spawn(process.execPath, [`${HERE}/serve.mjs`, `--build=${build}`, `--tier=${TIER}`, `--port=${port}`, "--ai=1"], { stdio: "ignore" }));
try {
  for (const { port } of servers) {
    const until = Date.now() + 120_000;
    while (!(await fetch(`http://localhost:${port + 1000}/api/health`).then((r) => r.ok, () => false))) {
      if (Date.now() > until) throw new Error(`no server on ${port}`);
      await sleep(500);
    }
  }
  for (let run = -1; run < RUNS; run++) for (const [kind, question] of Object.entries(QUESTIONS)) for (const s of run % 2 ? [...servers].reverse() : servers) {
    const row = { target: s.build, run };
    try {
      const r = await ask(s.port + 1000, question);
      if (run >= 0) samples.push({ ...row, step: `${kind}: first word`, ms: r.first, chars: r.chars }, { ...row, step: `${kind}: whole answer`, ms: r.whole });
    } catch (e) { samples.push({ ...row, step: `${kind}: first word`, error: String(e.message).slice(0, 160) }); }
  }
} finally {
  for (const c of [...children, mock]) c.kill();
  await sleep(1500);
  for (const { port } of servers) rmSync(`.data/perf-run/${port}`, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  writeJson(OUT, { suite: "ai", tier: TIER, profile: "server", runs: RUNS, browser: "none", node: process.version, at: new Date().toISOString(), samples });
}
const errors = samples.filter((s) => s.error);
console.log(`${samples.length} samples, ${errors.length} errors`, errors.slice(0, 3));
