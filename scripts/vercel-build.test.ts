/**
 * scripts/vercel-build.sh is the Vercel build. What must hold: production is always type-checked,
 * and a step that fails stops the ones after it (no migration after a type error, no build on an
 * unmigrated database). Runs the real script with a fake `npm` on PATH.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";

const SCRIPT = resolve("scripts/vercel-build.sh");
const ALL = ["check:env", "typecheck:fast", "db:migrate", "build"];

function build(env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "vercel-build-"));
  writeFileSync(join(dir, "npm"), `#!/bin/bash\necho "$2" >> steps.log\n[ "$2" != "$FAIL_AT" ] || exit 3\n`);
  chmodSync(join(dir, "npm"), 0o755);
  const run = spawnSync("bash", [SCRIPT], {
    cwd: dir,
    env: { PATH: `${dir}:${process.env.PATH}`, ...env } as unknown as NodeJS.ProcessEnv,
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
