/**
 * Makes a PRODUCTION build that can run without Clerk, for the journey benchmarks.
 *
 *   node scripts/dev/perf/journeys/build.mjs <name>      -> .data/perf-build/<name>
 *
 * A Clerk-less production build answers 503 on purpose (src/proxy.ts), so three edits are
 * applied for the length of the build and always put back, even when the build fails:
 *   - `isLocalhost()` is also true under ORBIT_MEASURE=1 (every visitor is demo-user)
 *   - the proxy's production 503 is skipped under ORBIT_MEASURE=1
 *   - `distDir` is this build's own folder, so two builds can be served side by side
 * The edits are the same for every build, so they cancel out of a before/after comparison.
 * Nothing here can reach a deployment: the edited files are never left on disk or committed.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const name = process.argv[2];
if (!/^[a-z0-9-]+$/.test(name ?? "")) {
  console.error("usage: node scripts/dev/perf/journeys/build.mjs <name>");
  process.exit(1);
}
const root = resolve(import.meta.dirname, "../../../..");
const dist = `.data/perf-build/${name}`;
mkdirSync(join(root, ".data/perf-build"), { recursive: true });

const EDITS = [
  ["src/lib/demo-account.ts", 'return process.env.NODE_ENV === "development";', 'return process.env.NODE_ENV === "development" || process.env.ORBIT_MEASURE === "1";'],
  ["src/proxy.ts", 'if (process.env.NODE_ENV === "production") {\n        return new NextResponse("Authentication is not configured"', 'if (process.env.NODE_ENV === "production" && process.env.ORBIT_MEASURE !== "1") {\n        return new NextResponse("Authentication is not configured"'],
  ["next.config.ts", "typescript: { ignoreBuildErrors: Boolean(process.env.VERCEL) },", `distDir: ${JSON.stringify(dist)},\n  typescript: { ignoreBuildErrors: true },`],
];
// `next build` rewrites these two for a custom distDir.
const originals = new Map(["tsconfig.json", "AGENTS.md"].map((f) => [f, readFileSync(join(root, f))]));
let status = 1;
try {
  for (const [file, from, to] of EDITS) {
    const path = join(root, file);
    const raw = readFileSync(path);
    originals.set(file, raw);
    const crlf = raw.includes("\r\n");
    const text = raw.toString("utf8").replaceAll("\r\n", "\n");
    if (text.split(from).length !== 2) throw new Error(`${file}: the text to edit was not found exactly once`);
    const next = text.replace(from, () => to);
    writeFileSync(path, crlf ? next.replaceAll("\n", "\r\n") : next);
  }
  const blank = Object.fromEntries(["DATABASE_URL", "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY", "SENTRY_AUTH_TOKEN"].map((k) => [k, ""]));
  const t0 = Date.now();
  const res = spawnSync(process.execPath, [join(root, "node_modules/next/dist/bin/next"), "build"], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...blank, ORBIT_MEASURE: "1", NEXT_TELEMETRY_DISABLED: "1" },
  });
  status = res.status ?? 1;
  console.log(`build ${name}: exit ${status} in ${((Date.now() - t0) / 1000).toFixed(0)} s -> ${dist}`);
} finally {
  for (const [file, raw] of originals) writeFileSync(join(root, file), raw);
}
process.exit(status);
