/**
 * Guards the job-progress vocabulary (src/lib/jobs/job-copy.ts) at its call sites.
 *
 * Reads the job-facing source files as text and fails on wording the vocabulary
 * retired: "X failed", "— done", "Failed", "Didn’t finish", "Parsing…", and the
 * "Reading …" busy hints. Comment lines are skipped.
 *
 * Run: npx tsx scripts/smoke-job-copy.ts
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) {
    console.log(`  ok   ${label}`);
  } else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

const DIRS = [
  "src/components/capture",
  "src/components/imports",
  "src/components/jobs",
  "src/lib/capture",
];
const FILES = [
  "src/components/notifications/notifications-panel-body.tsx",
  "src/components/chat/bulk-notes-panel.tsx",
  "src/components/contacts/refresh-contacts-button.tsx",
  "src/components/graph/network-graph.tsx",
  "src/components/settings/use-recruiter-scan.ts",
  "src/components/settings/import-history-row.tsx",
  "src/lib/import-job-runner.ts",
];

const FORBIDDEN: { name: string; re: RegExp }[] = [
  { name: "“X failed”", re: /\$\{[^}]+\} failed/ },
  { name: "a string ending “ failed”", re: /["'`][^"'`\n]* failed["'`]/ },
  { name: "“— done”", re: /— done/ },
  { name: "“Failed”", re: /["'`]Failed["'`]/ },
  { name: "“Didn’t finish”", re: /Didn’t finish/ },
  { name: "“Parsing…”", re: /Parsing…/ },
  { name: "“Reading file/contacts/…”", re: /Reading (file|contacts|messages|chats|that folder)/ },
  { name: "Drive “Reading 3/5” counter", re: /Reading \$\{[^}]*\.done\}\// },
  { name: "uploading: “Reading…”", re: /uploading:\s*["']Reading/ },
];

const ALLOW = [
  '"Reading imported messages with AI"',
  "`Reading ${status.emailAddress}`",
  // A console line for developers, never shown to the person.
  'console.error("Exit fullscreen failed"',
];

const files = [...DIRS.flatMap(walk), ...FILES].map((f) => f.replace(/\\/g, "/"));

for (const file of files) {
  if (!existsSync(file)) {
    check(`${file} exists`, false, "listed in the smoke but missing");
    continue;
  }
  const offenders: string[] = [];
  readFileSync(file, "utf8")
    .split(/\r?\n/)
    .forEach((line, i) => {
      const t = line.trim();
      if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) return;
      if (ALLOW.some((a) => line.includes(a))) return;
      for (const f of FORBIDDEN) {
        if (f.re.test(line)) offenders.push(`${file}:${i + 1} ${f.name}: ${t}`);
      }
    });
  check(file, offenders.length === 0, offenders.join("\n       "));
}

const ingest = readFileSync("src/lib/capture/use-capture-ingest.ts", "utf8");
check(
  "use-capture-ingest.ts: a stop is not a failure",
  !/status:\s*"failed"[^}]*Stopped/.test(ingest),
  'a "Stopped" job must finish as status: "cancelled"',
);

// A scan is transcribed (spec §3: "Reading" is only notes or docs read for people), and its
// card goes once the transcript is in the box: the box is the result.
const bulk = readFileSync("src/components/chat/bulk-notes-panel.tsx", "utf8");
for (const [name, src, cardId] of [
  ["use-capture-ingest.ts", ingest, "bgId"],
  ["bulk-notes-panel.tsx", bulk, "jobId"],
] as const) {
  check(
    `${name}: a scan is Transcribing, not Reading`,
    /Transcribing your page/.test(src) &&
      /Transcribing \$\{pages\.length\} pages/.test(src) &&
      !/"Reading your page"|Reading \$\{pages\.length\} pages/.test(src),
  );
  check(
    `${name}: a finished scan says Transcribed N pages`,
    /Transcribed 1 page/.test(src) && /Transcribed \$\{pages\.length\} pages/.test(src) && !/"Read 1 page"/.test(src),
  );
  check(`${name}: the scan card goes once the transcript lands`, src.includes(`dismissBackgroundJob(${cardId})`));
}

// Hashing and checking a file is not transcribing it: the busy hint says which it is.
const messy = readFileSync("src/components/capture/messy-notes-capture.tsx", "utf8");
check(
  "messy-notes-capture.tsx: checking a file reads Checking, transcribing reads Transcribing",
  /Checking your file/.test(messy) && /Transcribing…/.test(messy),
);

const copy = existsSync("src/lib/jobs/job-copy.ts") ? readFileSync("src/lib/jobs/job-copy.ts", "utf8") : "";
check("job-copy.ts exports jobHeadline", /export function jobHeadline\b/.test(copy));

const launch = readFileSync("src/components/onboarding/steps/launch-step.tsx", "utf8");
check("launch step has no paced fill", !launch.includes('"92%"') && !launch.includes("BUBBLES"));
const browserUse = readFileSync("src/components/outreach/linkedin-browser-use-dialog.tsx", "utf8");
check(
  "browser-use dialog has no timer",
  !browserUse.includes("setInterval(") && !/simulation complete/i.test(browserUse),
);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\njob copy ok");
