/**
 * Guards the toast voice, so it cannot drift back one call site at a time.
 *
 * The friendlier-toasts pass (docs/superpowers/specs/2026-09-10-friendlier-toasts-design.md)
 * rewrote ~300 toast messages. Before it, one save failure was worded four ways, "Could
 * not X" competed with "X failed" and "Couldn't X", terminal periods split along a
 * directory line, and apostrophes were a mix of straight and curly. None of that is
 * something a reviewer reliably catches in a diff, so this does.
 *
 * It reads every `toast.*(...)` call in src/, plus `TOAST_COPY` and every
 * `UserFacingError` message (both are shown to people verbatim), and checks the static
 * text — string literals, and the literal parts of template strings.
 *
 * Rules:
 *   - Curly apostrophes. "don't" → "don’t".
 *   - "Couldn’t", never "Could not".
 *   - Never "failed" — say what did not happen: "didn’t save", "didn’t finish".
 *   - No trailing period on a message. " — " joins an outcome to its next step instead.
 *   - No trailing "!".
 *   - No raw `err.message` or `toUserFacingError(...).message` inside a toast. In
 *     production Next.js replaces a thrown Server Action message with a digest, so that
 *     shape shows a paragraph about Server Components; in development it shows raw
 *     provider bodies. Use `friendlyError(err, "<copy>")`.
 *   - No `toast.error(res.error)` where `res` can carry a code. Use `toast.failure(res)`.
 *   - `toast` comes from `@/lib/toast`, never straight from sonner, which would show an error
 *     with no button and nothing in the bell.
 *
 * Run: npx tsx scripts/smoke-toast-copy.ts
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { finishCopy, type FinishSummary } from "../src/lib/imports/import-finish";
import { unfinishedLine, type QueuedImport } from "../src/lib/imports/import-queue";

const ROOT = "src";
const TOAST_CALL = /\btoast\.(error|failure|success|message|warning|info)\(/g;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

/**
 * The action files whose failures come back as words with a code beside them.
 * `toast.error(res.error)` shows the words and drops the code, so a report could no longer be
 * matched to its error; `toast.failure(res)` takes both.
 */
const CODED_ACTIONS = walk("src/actions")
  .filter((file) => /\b(?:actionFailure|reportedFailure)\(/.test(readFileSync(file, "utf8")))
  .map((file) => basename(file, ".ts"));
// A guard on the guard: with the helpers renamed, no file would be covered and all would pass.
if (!CODED_ACTIONS.length) throw new Error("no action returns a code — have the helpers been renamed?");
const IMPORTS_CODED_ACTION = new RegExp(`from "@/actions/(?:${CODED_ACTIONS.join("|")})"`);

/** What a file takes from sonner itself. */
const SONNER_IMPORT = /\b(?:import|export)\s([^;]*?)\sfrom\s+["']sonner["']/g;

/** Index of the paren that closes the call whose argument list starts at `i`. */
function callEnd(src: string, i: number): number {
  let depth = 1;
  let quote: string | null = null;
  let j = i;
  while (j < src.length && depth) {
    const c = src[j];
    if (quote) {
      if (c === "\\") {
        j += 2;
        continue;
      }
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    j++;
  }
  return j - 1;
}

/** The static text of every string and template literal in `code`. */
function staticTexts(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(/"((?:[^"\\]|\\.)*)"/g)) out.push(m[1]);
  for (const m of code.matchAll(/`((?:[^`\\]|\\.)*)`/g)) {
    out.push(m[1].replace(/\$\{[^}]*\}/g, "{}"));
  }
  return out;
}

const RULES: [string, (text: string) => boolean][] = [
  ["straight apostrophe — use ’", (t) => /\w'\w/.test(t)],
  ['"Could not" — use "Couldn’t"', (t) => /\bcould not\b/i.test(t)],
  ['"failed" — say what did not happen', (t) => /\bfailed\b/i.test(t)],
  [
    "trailing period",
    (t) => t.trimEnd().endsWith(".") && !t.trimEnd().endsWith("…"),
  ],
];

// Text that is not a message: object keys, `params.get("reason")`, pluralisation
// fragments, action labels. Only phrases of a few words are checked.
const isMessage = (t: string) => t.length >= 4 && /\s/.test(t.trim());

const problems: string[] = [];
let toastCalls = 0;
let messagesChecked = 0;

function checkText(where: string, text: string) {
  if (!isMessage(text)) return;
  messagesChecked++;
  for (const [rule, broken] of RULES) {
    if (broken(text))
      problems.push(`${where}  [${rule}]  ${text.slice(0, 90)}`);
  }
  if (text.trimEnd().endsWith("!"))
    problems.push(`${where}  [trailing "!"]  ${text.slice(0, 90)}`);
}

for (const file of walk(ROOT)) {
  const src = readFileSync(file, "utf8");
  const line = (at: number) => src.slice(0, at).split("\n").length;
  const coded = IMPORTS_CODED_ACTION.test(src);

  for (const m of src.matchAll(SONNER_IMPORT)) {
    if (file !== join(ROOT, "lib", "toast.tsx") && /\btoast\b|\*/.test(m[1])) {
      problems.push(`${file}:${line(m.index!)}  [toast from sonner — import it from "@/lib/toast"]`);
    }
  }

  for (const m of src.matchAll(TOAST_CALL)) {
    toastCalls++;
    const start = m.index! + m[0].length;
    const arg = src.slice(start, callEnd(src, start));
    const where = `${file}:${line(m.index!)}`;
    for (const text of staticTexts(arg)) checkText(where, text);
    if (/\b(err|e|error)\.message\b|toUserFacingError\(/.test(arg)) {
      problems.push(
        `${where}  [raw error text in a toast — use friendlyError]`,
      );
    }
    if (coded && m[1] === "error" && /^\s*[\w.]+\.error\b/.test(arg)) {
      problems.push(`${where}  [the code is dropped — use toast.failure]`);
    }
  }

  for (const m of src.matchAll(
    /new UserFacingError\(\s*(["`])((?:(?!\1)[^\\]|\\.)*)\1/g,
  )) {
    checkText(
      `${file}:${line(m.index!)} (UserFacingError)`,
      m[2].replace(/\$\{[^}]*\}/g, "{}"),
    );
  }
}

/**
 * The flat copy tables, read out of source.
 *
 * `IMPORT_COPY` and `IMPORT_FAILURE_COPY` are not toasts and are not in `toast-copy.ts`, so
 * without naming them here the guard would not see a single line of the import surface's
 * copy — which is most of what a person reads when an import goes wrong.
 */
const COPY_TABLES: { file: string; symbol: string }[] = [
  { file: "src/lib/toast-copy.ts", symbol: "TOAST_COPY" },
  { file: "src/lib/imports/import-copy.ts", symbol: "IMPORT_COPY" },
  { file: "src/lib/import-errors.ts", symbol: "IMPORT_FAILURE_COPY" },
];
for (const table of COPY_TABLES) {
  const tableSrc = readFileSync(table.file, "utf8");
  const start = tableSrc.indexOf(`export const ${table.symbol}`);
  if (start < 0) throw new Error(`${table.symbol} not found in ${table.file}`);
  const block = tableSrc.slice(start);
  let found = 0;
  for (const m of block.matchAll(
    /^\s+(\w+):\s*$|^\s+(\w+):\s*"((?:[^"\\]|\\.)*)"/gm,
  )) {
    if (m[3] === undefined) continue;
    found++;
    checkText(`${table.file} (${table.symbol}.${m[2]})`, m[3]);
  }
  // A guard on the guard: a renamed field or a reformatted table would otherwise pass here
  // without a single string being checked.
  if (found < 5) {
    throw new Error(
      `only ${found} strings read from ${table.symbol} — has its shape changed?`,
    );
  }
}

/**
 * The done card's words, which no amount of source reading would find.
 *
 * `finishCopy` builds every line it returns at runtime, out of counts — so the headline, the
 * detail and the button label are three strings a person reads that this guard had no way to
 * see. The table above covers `IMPORT_COPY`, including the undo's lines; this covers the
 * other half of the finish by running the function over the shapes it is actually given: a
 * plain import, one person, nobody new, a calendar file, several files at once, and a step
 * that didn't land.
 */
/**
 * The lead line a done card shows when a step didn't land, built by `unfinishedLine` from the
 * queue: a step that broke, a run the person stopped, and both at once.
 */
const step = (over: Partial<QueuedImport>): QueuedImport => ({
  id: "q",
  target: "linkedin_messages",
  label: "LinkedIn messages",
  fileName: "messages.csv",
  status: "done",
  ...over,
});
const UNFINISHED_LINES = [
  unfinishedLine([step({ status: "failed", error: "x" })]),
  unfinishedLine([
    step({ status: "done", importId: "a", target: "linkedin_connections" }),
    step({ id: "q2", status: "skipped", stopped: true }),
    step({ id: "q3", status: "skipped", stopped: true, target: "calendar_ics" }),
  ]),
  unfinishedLine([
    step({ status: "failed", error: "x", target: "contacts_file" }),
    step({ id: "q2", status: "skipped", stopped: true }),
  ]),
].filter((line): line is string => Boolean(line));
if (UNFINISHED_LINES.length !== 3) {
  throw new Error("unfinishedLine returned nothing for a run that didn’t finish");
}

const FINISH_SUMMARIES: FinishSummary[] = [
  { importIds: ["i1"], added: 19, existing: 6, meetingsLogged: 0, sources: ["Connections.csv"] },
  // One person already here: the verb has to agree ("1 person was", never "1 person were").
  { importIds: ["i1b"], added: 4, existing: 1, meetingsLogged: 0, sources: ["Connections.csv"] },
  { importIds: ["i2"], added: 1, existing: 0, meetingsLogged: 0, sources: ["Contacts.vcf"] },
  { importIds: ["i3"], added: 0, existing: 25, meetingsLogged: 0, sources: ["Connections.csv"] },
  { importIds: ["i4"], added: 0, existing: 0, meetingsLogged: 38, sources: ["work.ics"] },
  // A chat import: conversation sessions, never meetings.
  { importIds: ["i4c"], added: 0, existing: 2, meetingsLogged: 0, chatSessionsLogged: 14, sources: ["WhatsApp Chat with Maya.zip"] },
  {
    importIds: ["i5"],
    added: 12,
    existing: 3,
    meetingsLogged: 0,
    sources: ["Connections.csv", "messages.csv"],
  },
  {
    importIds: ["i6"],
    added: 12,
    existing: 0,
    meetingsLogged: 0,
    sources: ["Connections.csv"],
    unfinished: "Your LinkedIn messages didn’t finish",
  },
  // Three files: a list, not "a.csv and b.csv and c.csv".
  {
    importIds: ["i7"],
    added: 30,
    existing: 2,
    meetingsLogged: 0,
    sources: ["Connections.csv", "messages.csv", "contacts.vcf"],
  },
  // What the run could not bring in: the plan cap and the rows the database refused.
  {
    importIds: ["i8"],
    added: 60,
    existing: 0,
    meetingsLogged: 0,
    sources: ["Connections.csv"],
    blockedByPlan: 40,
    failedRows: 3,
  },
  ...UNFINISHED_LINES.map((unfinished, i) => ({
    importIds: [`u${i}`],
    added: 5,
    existing: 0,
    meetingsLogged: 0,
    sources: ["Connections.csv"],
    unfinished,
  })),
];
let finishLines = 0;
for (const summary of FINISH_SUMMARIES) {
  const copy = finishCopy(summary);
  const where = `src/lib/imports/import-finish.ts (finishCopy ${summary.importIds.join("+")})`;
  const lines = [
    copy.headline,
    copy.detail ?? "",
    copy.action.label,
    ...copy.notices.map((n) => n.text),
  ];
  for (const line of lines) {
    if (!line) continue;
    finishLines++;
    checkText(where, line);
    // Not one of the shared RULES: this one is about the finish's own connector budget, and
    // `checkText` skips short fragments that a chip is allowed to be.
    if ((line.match(/ — /g) ?? []).length > 1) {
      problems.push(`${where}  [two — connectors in one line]  ${line.slice(0, 90)}`);
    }
    // Also the finish's own: a count of one takes a singular verb. `people(n)` pluralises the
    // noun, and the verb after it was once written for the plural only.
    if (/\b1 (person|row|meeting) (were|are|have)\b/.test(line)) {
      problems.push(`${where}  [one takes a singular verb]  ${line.slice(0, 90)}`);
    }
    // And a list of three reads "A, B and C".
    if (/ and [^,]+ and /.test(line)) {
      problems.push(`${where}  [a list joined with “and” twice]  ${line.slice(0, 90)}`);
    }
  }
}
// A guard on the guard: a `finishCopy` that started returning empty strings would otherwise
// sail through with nothing checked.
if (finishLines < 12) {
  throw new Error(
    `only ${finishLines} finish lines read — has finishCopy's shape changed?`,
  );
}

console.log("Toast copy");
console.log(
  `  ${toastCalls} toast calls, ${messagesChecked} messages checked (${finishLines} from the import finish)`,
);
if (toastCalls < 250) {
  // A guard on the guard: if the call pattern stopped matching, this would pass vacuously.
  throw new Error(
    `only ${toastCalls} toast calls found — has the call shape changed?`,
  );
}
if (problems.length) {
  console.error(`\n${problems.length} message(s) break the house voice:\n`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log("  ok  every message follows the house voice");
process.exit(0);
