/**
 * Runs one smoke script to completion, for `scripts/run-smoke.ts` (and for
 * `smoke-test-harness`, which checks the timeout verdicts below for real).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

// The CLI entry point rather than the `.bin` shim.
//
// On Windows the shim comes in three flavours and none of them spawns: `.bin/tsx` is a shell
// script for Git Bash, which `spawnSync` cannot execute, and `.bin/tsx.cmd` is refused with
// EINVAL because Node stopped spawning batch files without an explicit shell. Both fail with
// `status: null` and no error text, which the runner's summary rendered as every script
// failing in 0.0s — so the whole suite looked broken on Windows while each script passed
// when run by hand.
//
// Running the CLI's own JS under `process.execPath` sidesteps the shims entirely and needs
// no shell (which would bring quoting problems of its own), and it is what the shims do.
export const TSX_CLI = join("node_modules", "tsx", "dist", "cli.mjs");

export type ScriptResult = {
  /**
   * The script's own exit code; null when a signal ended it or it never finished in time.
   * Set even when `timedOut`, if the script had finished and only its process would not exit
   * (the EXIT section of hermetic.mjs says why that happens).
   */
  status: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
  timedOut: boolean;
};

export function runScript(file: string, env: NodeJS.ProcessEnv, timeout: number): ScriptResult {
  const noteDir = mkdtempSync(join(tmpdir(), "orbit-smoke-exit-"));
  const note = join(noteDir, basename(file));
  const deadline = Date.now() + timeout;
  // stdout stays INHERITED so a long or hanging script prints as it goes — piping it
  // meant nothing appeared until the child exited, which for a hang is not until the
  // timeout fires. Only stderr is piped, and only because the PENDING marker is written
  // there (see run-smoke.ts); it is replayed the instant the child exits, so a failing
  // script's stack trace is still shown, just after its stdout rather than interleaved with it.
  const r = spawnSync(process.execPath, [TSX_CLI, file], {
    env: { ...env, ORBIT_SMOKE_EXIT_NOTE: note },
    stdio: ["inherit", "inherit", "pipe"],
    timeout,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  // On a timeout r.status is what killing the process produced, never the script's verdict. The
  // same goes for a note written after the deadline: that is a SIGTERM handler calling exit().
  let status = r.status;
  if (timedOut) {
    const exited = existsSync(note) ? (JSON.parse(readFileSync(note, "utf8")) as { code: number; at: number }) : null;
    status = exited && exited.at < deadline ? exited.code : null;
  }
  rmSync(noteDir, { recursive: true, force: true });
  return { status, signal: r.signal, stderr: r.stderr ?? "", timedOut };
}
