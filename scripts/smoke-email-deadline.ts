/**
 * A deadline on every Resend call, so a hung email API cannot hold a shared function until the
 * platform kills it. Ported from claude/youthful-johnson-s3u52r (a8b6d6db1); the .docx half of
 * that commit is covered on main by its own cap in `cloud-files.ts`.
 *
 * The helper itself, then a source check that every Resend call in `src/` goes through it, so
 * a new call site cannot quietly go without one.
 *
 * Run: npx tsx scripts/smoke-email-deadline.ts
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { EmailDeadlineError, withEmailDeadline } from "../src/lib/email-deadline";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

async function main() {
  process.on("unhandledRejection", (reason) => {
    console.log("  reason:", String(reason));
    failures++;
    console.log("  FAIL  an abandoned call became an unhandled rejection");
  });

  console.log("The helper");
  check("a prompt answer passes through", (await withEmailDeadline(Promise.resolve("ok"), 200)) === "ok");
  const started = Date.now();
  const hung = await withEmailDeadline(new Promise<string>(() => {}), 150).catch((e) => e);
  check("a call that never answers is abandoned at the deadline",
    hung instanceof EmailDeadlineError && Date.now() - started >= 140 && Date.now() - started < 1000);
  const late = await withEmailDeadline(new Promise<string>((_, rej) => setTimeout(() => rej(new Error("boom")), 20)), 200).catch((e) => e);
  check("the call's own error is not masked", late instanceof Error && late.message === "boom");
  await withEmailDeadline(new Promise<string>((_, rej) => setTimeout(() => rej(new Error("late")), 120)), 30).catch(() => {});
  await new Promise((r) => setTimeout(r, 200));

  console.log("\nEvery Resend call has one");
  const CALL = /\.(?:emails\.send|emails\.get|batch\.send|domains\.list)\(/g;
  const bare: string[] = [];
  let calls = 0;
  for (const file of walk("src")) {
    const text = readFileSync(file, "utf8");
    if (!/from "resend"|import\("resend"\)/.test(text)) continue;
    for (const m of text.matchAll(CALL)) {
      calls++;
      const lineStart = text.lastIndexOf("\n", m.index) + 1;
      const line = text.slice(lineStart, text.indexOf("\n", m.index));
      if (!line.includes("withEmailDeadline(")) bare.push(`${file}: ${line.trim()}`);
    }
  }
  check("Resend calls were found (the scan is real)", calls >= 9, String(calls));
  check("each is wrapped in withEmailDeadline", bare.length === 0, bare.join(" | "));

  console.log(failures === 0 ? "\nAll email-deadline checks passed." : `\n${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}
main();
