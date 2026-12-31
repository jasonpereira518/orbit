/**
 * The whole benchmark in one command, so "before" and "after" run exactly the same stages.
 *
 *   node scripts/dev/perf/journeys/suite.mjs --builds=base,opt --out=.data/raw/final [--only=work-desktop-500,newuser] [--runs=24] [--pages=/graph]
 *
 * Each stage starts one fresh server per build (4101, 4102, …) on its own copy of the account,
 * runs the bench against all of them alternately, and stops them; the second half of the runs
 * uses fresh servers with the builds in each other's place. One stage at a time.
 */
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { flag, sleep } from "../../../../latency/lib/stats.mjs";

const HERE = "scripts/dev/perf/journeys";
const BUILDS = flag("builds", "base").split(",");
const OUT = flag("out", ".data/raw/suite");
const ONLY = (flag("only", "") || "").split(",").filter(Boolean);
// To look closer at a stage that raised a question: more runs, or fewer pages/steps.
const MORE = Number(flag("runs", "0"));
const PAGES = flag("pages", "");
const MAIN = "/dashboard,/contacts,/contacts/[id],/reminders,/chat,/graph";

// [suite, profile, tier, runs, only]
const STAGES = [
  ["work", "desktop", "500", 30],
  ["loads", "desktop", "500", 30],
  ["loads", "mobile", "500", 10, `/,${MAIN}`],
  ["work", "slowdesktop", "500", 6],
  ["loads", "desktop", "100", 6, MAIN],
  ["loads", "desktop", "2000", 6, MAIN],
  ["work", "desktop", "2000", 6],
  ["loads", "desktop", "5000", 6, MAIN],
  ["loads", "desktop", "10000", 6, MAIN],
  ["work", "desktop", "10000", 6],
].map(([suite, profile, tier, runs, only]) => ({ name: `${suite}-${profile}-${tier}`, suite, profile, tier, runs: MORE || runs, only: PAGES || only }));

const node = (args) => spawnSync(process.execPath, args, { stdio: "inherit" }).status;

/** One fresh server per build, in the order given, then the bench against all of them. */
async function round(s, builds, runs, out) {
  const servers = builds.map((build, i) => ({ build, port: 4101 + i }));
  const children = servers.map(({ build, port }) => spawn(process.execPath, [`${HERE}/serve.mjs`, `--build=${build}`, `--tier=${s.tier}`, `--port=${port}`], { stdio: ["ignore", "ignore", "inherit"] }));
  try {
    return node([`${HERE}/bench.mjs`, `--suite=${s.suite}`, `--profile=${s.profile}`, `--tier=${s.tier}`, `--runs=${runs}`, "--warmup=1",
      `--targets=${servers.map((x) => `${x.build}=${x.port}`).join(",")}`, `--out=${out}`, ...(s.only ? [`--only=${s.only}`] : [])]);
  } finally {
    for (const c of children) c.kill();
    await sleep(1500);
    for (const { port } of servers) rmSync(`.data/perf-run/${port}`, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}

for (const s of STAGES.filter((x) => !ONLY.length || ONLY.includes(x.name))) {
  const t = Date.now();
  const out = `${OUT}/${s.name}.json`;
  // Two halves with the builds swapped between the server slots, so that nothing about being
  // started first or second can look like a difference between them.
  const half = Math.ceil(s.runs / 2);
  const parts = [`${OUT}/${s.name}.a.json`, `${OUT}/${s.name}.b.json`];
  const status = [await round(s, BUILDS, half, parts[0]), await round(s, [...BUILDS].reverse(), s.runs - half, parts[1])];
  const [a, b] = parts.map((p) => JSON.parse(readFileSync(p, "utf8")));
  writeFileSync(out, JSON.stringify({ ...a, runs: s.runs, samples: [...a.samples, ...b.samples.map((x) => ({ ...x, run: x.run + half }))] }));
  for (const p of parts) rmSync(p);
  console.log(`# ${s.name}: exit ${status.join("/")}, ${((Date.now() - t) / 60000).toFixed(1)} min`);
}
if (!ONLY.length || ONLY.includes("newuser")) node([`${HERE}/newuser.mjs`, `--builds=${BUILDS.join(",")}`, "--runs=10", `--out=${OUT}/newuser.json`]);
