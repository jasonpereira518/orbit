/**
 * scripts/vercel-install.sh decides whether a Vercel build may reuse the node_modules its build
 * cache restored. The failure that matters is reusing a tree that does not match the lockfile, so
 * every doubtful case must install. Runs the real script with a fake `npm` and `node` on PATH.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";

const SCRIPT = resolve("scripts/vercel-install.sh");
const ROOT_INSTALL = "ci --no-audit --no-fund";
const TS7_INSTALL = "ci --prefix scripts/ts7 --no-audit --no-fund";

function project() {
  const dir = mkdtempSync(join(tmpdir(), "vercel-install-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  // Like the real one, a root `npm ci` deletes node_modules before it installs.
  writeFileSync(
    join(bin, "npm"),
    `#!/bin/bash
if [ "$1" = "-v" ]; then echo "\${FAKE_NPM:-12.0.0}"; exit 0; fi
echo "$*" >> npm.log
if [ "$2" != "--prefix" ]; then rm -rf node_modules; mkdir node_modules; exit "\${FAKE_ROOT_EXIT:-0}"; fi
exit "\${FAKE_TS7_EXIT:-0}"
`
  );
  writeFileSync(join(bin, "node"), `#!/bin/bash\necho "\${FAKE_NODE:-v24.0.0}"\n`);
  chmodSync(join(bin, "npm"), 0o755);
  chmodSync(join(bin, "node"), 0o755);
  writeFileSync(join(dir, "package-lock.json"), "lock one");
  writeFileSync(join(dir, ".npmrc"), "engine-strict=true");

  return {
    dir,
    /** Runs the script and returns only the npm commands that this run made. */
    install(env: Record<string, string> = {}) {
      writeFileSync(join(dir, "npm.log"), "");
      const run = spawnSync("bash", [SCRIPT], {
        cwd: dir,
        env: { PATH: `${bin}:${process.env.PATH}`, ...env } as unknown as NodeJS.ProcessEnv,
        encoding: "utf8",
      });
      const calls = readFileSync(join(dir, "npm.log"), "utf8").trim().split("\n").filter(Boolean);
      return { status: run.status, calls };
    },
  };
}

describe("scripts/vercel-install.sh", () => {
  it("installs everything when there is no earlier install", () => {
    assert.deepEqual(project().install(), { status: 0, calls: [ROOT_INSTALL, TS7_INSTALL] });
  });

  it("reuses node_modules when nothing changed, and still installs TypeScript 7", () => {
    const p = project();
    p.install();
    assert.deepEqual(p.install(), { status: 0, calls: [TS7_INSTALL] });
  });

  it("installs when node_modules was restored without a key", () => {
    const p = project();
    mkdirSync(join(p.dir, "node_modules"));
    assert.deepEqual(p.install().calls, [ROOT_INSTALL, TS7_INSTALL]);
  });

  for (const file of ["package-lock.json", ".npmrc"]) {
    it(`installs when ${file} changed`, () => {
      const p = project();
      p.install();
      writeFileSync(join(p.dir, file), "changed");
      assert.deepEqual(p.install().calls, [ROOT_INSTALL, TS7_INSTALL]);
    });
  }

  for (const [name, env] of [
    ["the Node version changed", { FAKE_NODE: "v26.0.0" }],
    ["the npm version changed", { FAKE_NPM: "13.0.0" }],
    ["ORBIT_FULL_INSTALL=1", { ORBIT_FULL_INSTALL: "1" }],
  ] as const) {
    it(`installs when ${name}`, () => {
      const p = project();
      p.install();
      assert.deepEqual(p.install(env).calls, [ROOT_INSTALL, TS7_INSTALL]);
    });
  }

  it("fails the build and leaves no key when the install fails", () => {
    const p = project();
    assert.equal(p.install({ FAKE_ROOT_EXIT: "7" }).status, 7);
    assert.equal(existsSync(join(p.dir, "node_modules/.orbit-install-key")), false);
    assert.deepEqual(p.install().calls, [ROOT_INSTALL, TS7_INSTALL]);
  });

  it("fails the build when the TypeScript 7 install fails", () => {
    assert.equal(project().install({ FAKE_TS7_EXIT: "5" }).status, 5);
  });

  it("is what vercel.json runs", () => {
    const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as { installCommand?: string };
    assert.equal(vercel.installCommand, "bash scripts/vercel-install.sh");
  });
});
