/**
 * The whole benchmark in one command, so "before" and "after" run exactly the same stages.
 *
 *   node scripts/dev/perf/journeys/suite.mjs --builds=base,opt --out=.data/raw/final [--only=work-desktop-500,newuser]
 *
 * Each stage starts one fresh server per build (4101, 4102, …) on its own copy of the account,
 * runs the bench against all of them alternately, and stops them. One stage at a time.
 */
import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { flag, sleep } from "../../../../latency/lib/stats.mjs";

const HERE = "scripts/dev/perf/journeys";
const BUILDS = flag("builds", "base").split(",");
const OUT = flag("out", ".data/raw/suite");
const ONLY = (flag("only", "") || "").split(",").filter(Boolean);
const MAIN = "/dashboard,/contacts,/contacts/[id],/reminders,/chat,/graph";

// [suite, profile, tier, runs, only]
const STAGES = [
  ["work", "desktop", "500", 30],
  ["loads", "desktop", "500", 30],
  ["loads", "mobile", "500", 10, `/,${MAIN}`],
  ["work", "slowdesktop", "500", 6],
  ["loads", "desktop", "100", 5, MAIN],
  ["loads", "desktop", "2000", 5, MAIN],
  ["work", "desktop", "2000", 5],
  ["loads", "desktop", "5000", 5, MAIN],
  ["loads", "desktop", "10000", 5, MAIN],
  ["work", "desktop", "10000", 5],
].map(([suite, profile, tier, runs, only]) => ({ name: `${suite}-${profile}-${tier}`, suite, profile, tier, runs, only }));

const node = (args) => spawnSync(process.execPath, args, { stdio: "inherit" }).status;

for (const s of STAGES.filter((x) => !ONLY.length || ONLY.includes(x.name))) {
  const t = Date.now();
  const servers = BUILDS.map((build, i) => ({ build, port: 4101 + i }));
  const children = servers.map(({ build, port }) => spawn(process.execPath, [`${HERE}/serve.mjs`, `--build=${build}`, `--tier=${s.tier}`, `--port=${port}`], { stdio: ["ignore", "ignore", "inherit"] }));
  try {
    const status = node([`${HERE}/bench.mjs`, `--suite=${s.suite}`, `--profile=${s.profile}`, `--tier=${s.tier}`, `--runs=${s.runs}`, "--warmup=1",
      `--targets=${servers.map((x) => `${x.build}=${x.port}`).join(",")}`, `--out=${OUT}/${s.name}.json`, ...(s.only ? [`--only=${s.only}`] : [])]);
    console.log(`# ${s.name}: exit ${status}, ${((Date.now() - t) / 60000).toFixed(1)} min`);
  } finally {
    for (const c of children) c.kill();
    await sleep(1500);
    for (const { port } of servers) rmSync(`.data/perf-run/${port}`, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}
if (!ONLY.length || ONLY.includes("newuser")) node([`${HERE}/newuser.mjs`, `--builds=${BUILDS.join(",")}`, "--runs=10", `--out=${OUT}/newuser.json`]);
