import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";

/**
 * Runs `eval:search` with its temporary folders going somewhere only this run uses.
 * `preload` is code loaded ahead of the command, to break or interrupt it: ahead of the first
 * process only, or with `everywhere` ahead of the one that does the work too.
 */
function runCommand(t: TestContext, args: string[], preload?: string, everywhere = false) {
  const temp = mkdtempSync(path.join(tmpdir(), "orbit-search-command-"));
  t.after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const env: NodeJS.ProcessEnv = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp };
  delete env.DATABASE_URL;
  const hooks: string[] = [];
  if (preload) {
    const file = path.join(temp, "preload.mjs");
    writeFileSync(file, preload);
    if (everywhere) env.NODE_OPTIONS = `--import=${pathToFileURL(file).href}`;
    else hooks.push("--import", pathToFileURL(file).href);
  }
  const done = spawnSync(process.execPath, ["--import", "tsx", ...hooks, "scripts/eval-search.ts", ...args], {
    env,
    encoding: "utf8",
    timeout: 400_000,
  });
  const left = readdirSync(temp).filter((name) => name.startsWith("orbit-eval-search-"));
  return { status: done.status, output: done.stdout + done.stderr, left };
}

// An odd number of rounds above 1 lets one side go first more often than the other.
test("an odd number of rounds above 1 is refused", (t) => {
  const { status, output } = runCommand(t, ["--rounds", "3"]);
  assert.equal(status, 1, output);
  assert.match(output, /--rounds must be 1 or an even number/);
});

test("the database folder goes when the database code fails to load", (t) => {
  const { status, output, left } = runCommand(
    t,
    [],
    `import { registerHooks } from "node:module";
    registerHooks({
      resolve(specifier, context, next) {
        if (specifier.endsWith("src/db")) throw new Error("database code broken on purpose");
        return next(specifier, context);
      },
    });`,
    true
  );
  assert.equal(status, 1, output);
  assert.match(output, /broken on purpose/);
  assert.deepEqual(left, []);
});

// Emitted from inside, since Windows cannot send another process a catchable Ctrl+C.
test("the database folder goes when the command is interrupted", (t) => {
  const { status, output, left } = runCommand(
    t,
    [],
    `import { existsSync, readdirSync } from "node:fs";
    import { tmpdir } from "node:os";
    import path from "node:path";
    const timer = setInterval(() => {
      // Once the database has files in it, so there are open ones to remove.
      const started = readdirSync(tmpdir()).some(
        (name) => name.startsWith("orbit-eval-search-") && existsSync(path.join(tmpdir(), name, "PG_VERSION"))
      );
      if (!started) return;
      clearInterval(timer);
      console.log("interrupting");
      process.emit("SIGINT", "SIGINT");
    }, 20);
    timer.unref();`
  );
  assert.match(output, /interrupting/);
  assert.equal(status, 130, output);
  assert.deepEqual(left, []);
});
