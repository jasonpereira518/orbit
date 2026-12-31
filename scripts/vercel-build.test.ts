/**
 * scripts/vercel-build.sh is the Vercel build. What must hold: production is always type-checked,
 * and a step that fails stops the ones after it (no migration after a type error, no build on an
 * unmigrated database). It also pins which builds may use Turbopack's restored cache. Runs the real script with a fake `npm` on PATH.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";

const SCRIPT = resolve("scripts/vercel-build.sh");
/** The files whose content decides whether production may reuse its compile cache. */
const CONFIG = ["next.config.ts", "package-lock.json", "tsconfig.json", "postcss.config.mjs"];
const ALL = ["check:env", "typecheck:fast", "db:migrate", "build"];

// Git Bash prepends its own coreutils at startup. Put the fixture directory
// first inside the shell so both npm and timeout are always the test doubles.
const shellArgs = ["-c", 'export PATH="$PWD:$PATH"; source "$1"', "bash", SCRIPT];

function build(env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "vercel-build-"));
  writeFileSync(join(dir, "npm"), `#!/bin/bash\necho "$2" >> steps.log\n[ "$2" != "$FAIL_AT" ] || exit 3\n`);
  chmodSync(join(dir, "npm"), 0o755);
  for (const file of CONFIG) writeFileSync(join(dir, file), "one");
  const run = spawnSync("bash", shellArgs, {
    cwd: dir,
    env: { PATH: process.env.PATH, ...env } as unknown as NodeJS.ProcessEnv,
    encoding: "utf8",
  });
  const log = join(dir, "steps.log");
  return { status: run.status, steps: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [] };
}

describe("scripts/vercel-build.sh", () => {
  it("type-checks production before migrating and building", () => {
    assert.deepEqual(build({ VERCEL_ENV: "production" }), { status: 0, steps: ALL });
  });

  it("type-checks when the environment is unknown", () => {
    assert.deepEqual(build({}), { status: 0, steps: ALL });
  });

  it("leaves a preview's type-check to CI", () => {
    assert.deepEqual(build({ VERCEL_ENV: "preview" }), { status: 0, steps: ["check:env", "db:migrate", "build"] });
  });

  for (const [i, step] of ALL.entries()) {
    it(`stops when ${step} fails`, () => {
      assert.deepEqual(build({ VERCEL_ENV: "production", FAIL_AT: step }), { status: 3, steps: ALL.slice(0, i + 1) });
    });
  }

  it("is what vercel.json runs", () => {
    const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as { buildCommand?: string };
    assert.equal(vercel.buildCommand, "bash scripts/vercel-build.sh");
  });
});

/**
 * A checkout Vercel builds again and again, restoring `.next/cache` each time. The fake `next build`
 * records whether it started with a compile cache, then writes one, as Turbopack does.
 */
describe("Turbopack's cache in scripts/vercel-build.sh", () => {
  function project() {
    const dir = mkdtempSync(join(tmpdir(), "vercel-build-cache-"));
    const cache = join(dir, ".next/cache/turbopack");
    const bin = (name: string, body: string) => {
      writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`);
      chmodSync(join(dir, name), 0o755);
    };
    bin("npm", `[ "$2" = build ] || exit 0
[ -e .next/cache/turbopack/entry ] && echo warm >> builds.log || echo cold >> builds.log
mkdir -p .next/cache/turbopack && touch .next/cache/turbopack/entry
exit "\${BUILD_EXIT:-0}"`);
    // Stands in for coreutils' `timeout <seconds> <command>`, which exits 124 when time runs out.
    bin("timeout", `shift; "$@"; status=$?; [ -z "$TOO_SLOW" ] || exit 124; exit $status`);
    for (const file of CONFIG) writeFileSync(join(dir, file), "one");
    return {
      dir,
      /** What a branch that still uses Next's default cache folder would restore. */
      defaultCache: () => existsSync(cache),
      restoreDefaultCache() {
        mkdirSync(cache, { recursive: true });
        writeFileSync(join(cache, "entry"), "");
      },
      run(env: Record<string, string>) {
        writeFileSync(join(dir, "builds.log"), "");
        const { status } = spawnSync("bash", shellArgs, {
          cwd: dir,
          env: { PATH: process.env.PATH, ...env } as unknown as NodeJS.ProcessEnv,
          encoding: "utf8",
        });
        return { status, builds: readFileSync(join(dir, "builds.log"), "utf8").trim().split("\n") };
      },
    };
  }
  const production = { VERCEL_ENV: "production" };
  const preview = { VERCEL_ENV: "preview" };

  it("is reused by production when nothing compile-wide changed", () => {
    const p = project();
    assert.deepEqual(p.run(production), { status: 0, builds: ["cold"] });
    assert.deepEqual(p.run(production), { status: 0, builds: ["warm"] });
    assert.deepEqual(p.run(production), { status: 0, builds: ["warm"] });
  });

  for (const file of CONFIG) {
    it(`is cleared when ${file} changed`, () => {
      const p = project();
      p.run(production);
      writeFileSync(join(p.dir, file), "two");
      assert.deepEqual(p.run(production), { status: 0, builds: ["cold"] });
    });
  }

  it("is never taken from Next's default folder, which has no key", () => {
    const p = project();
    p.restoreDefaultCache();
    assert.deepEqual(p.run(production), { status: 0, builds: ["cold"] });
  });

  it("is kept where branches without this script do not look", () => {
    const p = project();
    p.run(production);
    assert.equal(p.defaultCache(), false);
  });

  it("is not used by previews, and theirs drops production's copy", () => {
    const p = project();
    p.run(production);
    p.restoreDefaultCache();
    assert.deepEqual(p.run(preview), { status: 0, builds: ["cold"] });
    assert.equal(existsSync(join(p.dir, ".next/cache/turbopack-production")), false);
  });

  it("is dropped for a clean rebuild when a build using it runs too long", () => {
    const p = project();
    p.run(production);
    assert.deepEqual(p.run({ ...production, TOO_SLOW: "1" }), { status: 0, builds: ["warm", "cold"] });
  });

  it("does not hide a build that fails", () => {
    const p = project();
    p.run(production);
    assert.deepEqual(p.run({ ...production, BUILD_EXIT: "3" }), { status: 3, builds: ["warm"] });
  });
});
