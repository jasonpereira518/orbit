/**
 * Statistics for the raw files bench.mjs writes. Nothing is trimmed: errors are counted, not hidden.
 *
 *   node scripts/dev/perf/journeys/report.mjs raw.json                       one target, full spread
 *   node scripts/dev/perf/journeys/report.mjs raw.json --compare=base,opt    before/after table
 *   ... --metric=ms|usable|lcp|...   default: ms for `work`, usable for `loads`
 *   ... --gate=5                     exit 1 if a step's P50 or P95 is more than 5% slower AND the
 *                                    difference is outside noise (95% bootstrap interval of the
 *                                    paired per-run difference excludes zero) AND over 10 ms
 *
 * Pairing: a run visits both targets back to back, so run N of `opt` is compared with run N of
 * `base`. The interval is on the median paired difference; "noise" means it straddles zero.
 */
import { readFileSync } from "node:fs";
import { percentile } from "../../../../latency/lib/stats.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const files = args.filter((a) => !a.startsWith("--"));
const data = files.map((f) => JSON.parse(readFileSync(f, "utf8")));
const metric = opt("metric", data[0].suite === "loads" ? "usable" : "ms");
const digits = metric === "cls" ? 3 : 0;
const f = (x) => (x == null || Number.isNaN(x) ? "–" : x.toFixed(digits));

const groups = new Map();
for (const d of data) for (const s of d.samples) {
  const key = [s.step, s.cache].filter(Boolean).join(" · ");
  const g = groups.get(key) ?? groups.set(key, {}).get(key);
  const t = (g[s.target] ??= { byRun: new Map(), errors: 0 });
  if (s.error) t.errors++;
  else if (s[metric] != null) t.byRun.set(s.run, s[metric]);
}

export function interval(diffs, rounds = 2000) {
  let seed = 42; // fixed, so the same raw file always prints the same verdict
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const meds = Array.from({ length: rounds }, () => percentile(diffs.map(() => diffs[Math.floor(rand() * diffs.length)]), 50));
  return [percentile(meds, 2.5), percentile(meds, 97.5)];
}

const compare = opt("compare")?.split(",");
const gate = Number(opt("gate", "0"));
const failures = [];
console.log(`${data.map((d) => `${d.suite} · ${d.profile} · tier ${d.tier} · ${d.runs} runs · ${d.browser}`).join("; ")} · metric: ${metric}\n`);
if (compare) {
  const [a, b] = compare;
  console.log("| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |\n|---|--:|--:|--:|--:|--:|---|");
  for (const [key, g] of groups) {
    if (!g[a] || !g[b]) continue;
    const A = [...g[a].byRun.values()], B = [...g[b].byRun.values()];
    if (!A.length || !B.length) continue;
    const diffs = [...g[a].byRun].filter(([r]) => g[b].byRun.has(r)).map(([r, v]) => g[b].byRun.get(r) - v);
    const [lo, hi] = interval(diffs);
    const [a50, b50, a95, b95] = [percentile(A, 50), percentile(B, 50), percentile(A, 95), percentile(B, 95)];
    const pct = a50 ? ((b50 - a50) / a50) * 100 : 0;
    const real = lo > 0 || hi < 0;
    const status = !real ? "within noise" : hi < 0 ? "faster" : "SLOWER";
    const slower = Math.max(pct, a95 ? ((b95 - a95) / a95) * 100 : 0);
    if (gate && status === "SLOWER" && slower > gate && b50 - a50 > (metric === "cls" ? 0.01 : 10)) failures.push(key);
    const errs = g[a].errors + g[b].errors;
    console.log(`| ${key} | ${f(a50)} | ${f(b50)} | ${f(a95)} | ${f(b95)} | ${pct <= 0 ? "−" : "+"}${Math.abs(pct).toFixed(0)}% (${f(b50 - a50)}) | ${status}${errs ? `, ${g[a].errors}/${g[b].errors} errors` : ""} |`);
  }
} else {
  console.log("| Workflow | Target | n | Errors | Min | P50 | Mean | P90 | P95 | P99 | Max | SD |\n|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|");
  for (const [key, g] of groups) for (const [name, t] of Object.entries(g)) {
    const xs = [...t.byRun.values()];
    if (!xs.length && !t.errors) continue;
    const mean = xs.reduce((x, y) => x + y, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((x, y) => x + (y - mean) ** 2, 0) / Math.max(1, xs.length - 1));
    console.log(`| ${key} | ${name} | ${xs.length} | ${t.errors} | ${[xs.length ? Math.min(...xs) : null, percentile(xs, 50), mean, percentile(xs, 90), percentile(xs, 95), percentile(xs, 99), xs.length ? Math.max(...xs) : null, sd].map(f).join(" | ")} |`);
  }
}
if (failures.length) { console.error(`\nSlower than the ${gate}% budget: ${failures.join(", ")}`); process.exit(1); }
