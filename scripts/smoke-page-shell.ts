/**
 * A ratchet on design drift in the signed-in app (docs/brand.md has the decisions it protects).
 *
 * Five things are counted per file, and none of the counts may go up:
 *   palette — a colour class that names a stock Tailwind hue and a numeric step, instead of
 *             a token (`primary`, `warning`, `muted-foreground`, …).
 *   hex     — a colour class with a hex value in square brackets.
 *   font    — the long arbitrary-value spelling of the display font (`font-heading` is the
 *             short one).
 *   dashed  — a dashed border. An empty list is drawn by `EmptyState`, not a hand-made
 *             dashed box; what is left on record is drop zones and placeholders.
 *   h1      — a hand-written <h1>. A page's title is drawn by `PageHeader`; what is left on
 *             record is heroes, whole-page states and the two titles kept out on purpose.
 *
 * The counts as of the day this landed are in smoke-page-shell.baseline.json. A file fails
 * when any count is above its baseline; a file that is not in the baseline starts at zero.
 * Going down always passes: run with `--update` to lock the lower number in.
 *
 * Counted over the syntax tree, string literals only, so a class in a comment does not count.
 * The patterns below are assembled from fragments because Tailwind scans this folder for
 * class names and would otherwise emit CSS for the very classes this script looks for.
 *
 * Out of scope: the always-dark marketing surfaces (landing, interest, marketing, pricing)
 * and files that hold other companies' brand colours.
 *
 * Pure: parses source with the TypeScript compiler, touches no database.
 * Run:    npx tsx scripts/smoke-page-shell.ts
 * Update: npx tsx scripts/smoke-page-shell.ts --update
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const ROOTS = ["src/app/(clerk)/(app)", "src/components"];
const SKIP = [
  /^src\/components\/(landing|interest|marketing|pricing)\//,
  /brand-colors\.tsx?$/, // other companies' colours, kept as data
];
const BASELINE = "scripts/smoke-page-shell.baseline.json";

// Dates (docs/brand.md): a date becomes words in src/lib/dates.ts, never inline. None are
// allowed, so this needs no baseline. Admin keeps its own look; Outreach is swept later.
{
  const DATE_SKIP = [...SKIP, /\/admin\//, /^src\/components\/outreach\//];
  let inline = 0;
  for (const root of ROOTS) {
    for (const file of walk(root)) {
      if (DATE_SKIP.some((re) => re.test(file))) continue;
      const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node) => {
        if (ts.isPropertyAccessExpression(node) && /^toLocale(Date|Time)String$/.test(node.name.text)) {
          inline += 1;
          console.error(`  FAIL ${file}: ${node.name.text} (use formatDay, formatDayTime or formatTime from src/lib/dates.ts)`);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
  }
  if (inline > 0) process.exit(1);
}

// Panels (docs/brand.md, "Panels"): a box on a page is the `panel` utility or `Card`, not its
// three classes spelled out. One ceiling for the whole app: 25 were left on the day this landed
// (a brand-coloured edge, or a file another PR was rewriting) and #782 brings one more. Lower it as they go; never raise it.
{
  const MAX = 26;
  const CLASSES = [["rounded", "2xl"], ["border"], ["bg", "card"]].map((parts) => parts.join("-"));
  const found: string[] = [];
  for (const root of ROOTS) {
    for (const file of walk(root)) {
      if (SKIP.some((re) => re.test(file))) continue;
      const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node) => {
        if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
          const classes = node.text.split(/\s+/);
          if (CLASSES.every((c) => classes.includes(c))) found.push(file);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
  }
  if (found.length > MAX) {
    console.error(`  FAIL ${found.length} hand-written panels, at most ${MAX} (use the panel utility):\n    ${found.join("\n    ")}`);
    process.exit(1);
  }
}

// Tabs (docs/brand.md): a row of tabs is SegmentedTabs. None are hand-made elsewhere, so this
// needs no baseline. Left on record: the Contacts/Recruiters switch (the same look, drawn with
// links), the integrations dialog's vertical list, and the Outreach hub (consistency PR 12b).
{
  const TAB_ALLOW = new Set([
    "src/components/ui/segmented-control.tsx",
    "src/components/contacts/people-list-shell.tsx",
    "src/components/settings/integrations-dialog.tsx",
    "src/components/outreach/unified-outreach-hub.tsx",
  ]);
  let handMade = 0;
  for (const root of ROOTS) {
    for (const file of walk(root)) {
      if (SKIP.some((re) => re.test(file)) || /\/admin\//.test(file) || TAB_ALLOW.has(file)) continue;
      const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (node: ts.Node) => {
        if (
          ts.isJsxAttribute(node) && node.name.getText(sf) === "role" &&
          node.initializer && ts.isStringLiteral(node.initializer) && node.initializer.text === "tablist"
        ) {
          handMade += 1;
          console.error(`  FAIL ${file}: hand-made tab list (use SegmentedTabs)`);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
  }
  if (handMade > 0) process.exit(1);
}

const HUES = [
  "slate", "gray", "zinc", "neutral", "stone", "red", "orange", "amber", "yellow", "lime", "green",
  "emerald", "teal", "cyan", "sky", "blue", "indigo", "violet", "purple", "fuchsia", "pink", "rose",
];
const PALETTE = new RegExp(`-(?:${HUES.join("|")})-(?:50|[1-9]00|950)(?![\\w-])`, "g");
const HEX = new RegExp(["-", "\\[", "#", "[0-9a-fA-F]{3,8}", "\\]"].join(""), "g");
const FONT = new RegExp(["font-", "\\[", "family-name:", "var\\(--font-display\\)", "\\]"].join(""), "g");
const DASHED = new RegExp(["border", "dashed"].join("-") + "(?![\\w-])", "g");

type Counts = { palette: number; hex: number; font: number; dashed: number; h1: number };
const KINDS = ["palette", "hex", "font", "dashed", "h1"] as const;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name).replaceAll("\\", "/");
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

function count(file: string, text: string): Counts {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const counts: Counts = { palette: 0, hex: 0, font: 0, dashed: 0, h1: 0 };
  const add = (s: string) => {
    counts.palette += s.match(PALETTE)?.length ?? 0;
    counts.hex += s.match(HEX)?.length ?? 0;
    counts.font += s.match(FONT)?.length ?? 0;
    counts.dashed += s.match(DASHED)?.length ?? 0;
  };
  const visit = (node: ts.Node) => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && /^(motion\.)?h1$/.test(node.tagName.getText(sf))) {
      counts.h1 += 1;
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) add(node.text);
    else if (ts.isTemplateExpression(node)) {
      add(node.head.text);
      for (const span of node.templateSpans) add(span.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return counts;
}

// The guard guards itself: one of each, a comment that must not count, a token that must not.
{
  const hue = ["bg", "amber", "500"].join("-");
  const hex = ["text-", "[", "#0a0b0c", "]"].join("");
  const font = ["font-", "[", "family-name:var(--font-display)", "]"].join("");
  const dashed = ["border", "dashed"].join("-");
  const got = count(
    "fixture.tsx",
    `// ${hue} <h1>\nexport default () => <h1 className={cn("${hue}/20 hover:${hue} ${hex} ${dashed}", on && \`${font} \${x}\`)}>bg-primary</h1>;`
  );
  if (got.palette !== 2 || got.hex !== 1 || got.font !== 1 || got.dashed !== 1 || got.h1 !== 1) {
    console.error(`FAIL self-check: expected 2/1/1/1/1, counted ${got.palette}/${got.hex}/${got.font}/${got.dashed}/${got.h1}`);
    process.exit(1);
  }
}

// Form controls (docs/brand.md, "Forms"): a date is picked with DatePickerButton and a choice
// with the shared Select (`SimpleSelect`), never the browser's own. None are allowed, so this
// needs no baseline. On record: the event editor's date-and-time fields (the picker has no
// time yet) and the feedback panel's category box (moves once #880/#881 land).
{
  const NATIVE_ALLOW = new Set([
    "src/components/events/edit-event-dialog.tsx",
    "src/components/feedback/feedback-panel.tsx",
  ]);
  let native = 0;
  for (const root of ROOTS) {
    for (const file of walk(root)) {
      if (SKIP.some((re) => re.test(file)) || /\/admin\//.test(file) || NATIVE_ALLOW.has(file)) continue;
      const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (node: ts.Node) => {
        const tag = ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node) ? node.tagName.getText(sf) : null;
        const dateType =
          ts.isJsxAttribute(node) && node.name.getText(sf) === "type" &&
          node.initializer && ts.isStringLiteral(node.initializer) && /^(date|datetime-local)$/.test(node.initializer.text);
        if (tag === "select" || dateType) {
          native += 1;
          console.error(`  FAIL ${file}: native ${tag === "select" ? "<select>" : "date input"} (use SimpleSelect or DatePickerButton)`);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
  }
  if (native > 0) process.exit(1);
}

const current: Record<string, Counts> = {};
for (const root of ROOTS) {
  for (const file of walk(root).sort()) {
    if (SKIP.some((re) => re.test(file))) continue;
    const counts = count(file, readFileSync(file, "utf8"));
    if (KINDS.some((kind) => counts[kind] > 0)) current[file] = counts;
  }
}

const total = (kind: (typeof KINDS)[number]) => Object.values(current).reduce((n, c) => n + c[kind], 0);
const summary = `${Object.keys(current).length} files — ${KINDS.map((k) => `${total(k)} ${k}`).join(", ")}`;

if (process.argv.includes("--update")) {
  // One file per line: later PRs rewrite many entries, and a line each keeps the diff readable.
  const lines = Object.entries(current).map(([file, c]) => `  ${JSON.stringify(file)}: ${JSON.stringify(c)}`);
  writeFileSync(BASELINE, `{\n${lines.join(",\n")}\n}\n`);
  console.log(`page shell — baseline written: ${summary}`);
  process.exit(0);
}

// An entry written before a kind existed has no number for it: that reads as zero.
const baseline: Record<string, Partial<Counts>> = JSON.parse(readFileSync(BASELINE, "utf8"));
const zero: Counts = { palette: 0, hex: 0, font: 0, dashed: 0, h1: 0 };
let failures = 0;
let improved = 0;
for (const [file, counts] of Object.entries(current)) {
  const was = baseline[file] ?? zero;
  for (const kind of KINDS) {
    if (counts[kind] > (was[kind] ?? 0)) {
      failures += 1;
      console.error(`  FAIL ${file}: ${kind} ${was[kind] ?? 0} → ${counts[kind]}`);
    }
  }
}
for (const [file, was] of Object.entries(baseline)) {
  const now = current[file] ?? zero;
  if (KINDS.some((kind) => now[kind] < (was[kind] ?? 0))) improved += 1;
}

// Loading (docs/brand.md): a panel waiting for its rows shows ListSkeleton and a long wait
// shows OrbitLoader, never the word "Loading…" on its own. Counted as JSX text, so a button's
// pending label held in an expression ({pending ? "Loading…" : "Load more"}) is not counted.
// None are allowed, so this needs no baseline. Admin keeps its own look.
{
  const LOADING_SKIP = [...SKIP, /\/admin\//];
  // Chat source chips wait for the open chat-card PRs, which rewrite this file.
  const LOADING_ALLOW = new Set(["src/components/chat/source-chip.tsx"]);
  for (const root of ROOTS) {
    for (const file of walk(root)) {
      if (LOADING_SKIP.some((re) => re.test(file)) || LOADING_ALLOW.has(file)) continue;
      const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (node: ts.Node) => {
        if (ts.isJsxText(node) && /^Loading(…|\.\.\.)$/.test(node.text.trim())) {
          failures += 1;
          console.error(`  FAIL ${file}: bare "Loading…" (use ListSkeleton or OrbitLoader)`);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
  }
}

// The delete rule (docs/brand.md): a question is asked in ConfirmDialog, never in the
// browser's own confirm box. None are allowed, so this needs no baseline.
for (const root of ROOTS) {
  for (const file of walk(root)) {
    const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    // The dialog's own `sm:max-w-sm` beats a bare `max-w-2xl` from 640px up, so the dialog
    // stays 384px wide on a desktop. The width class needs its `sm:`. #775 still has two.
    if (
      !/\/outreach\/(brightdata-integration-guide|linkedin-browser-use-dialog)\.tsx$/.test(file) &&
      [...sf.text.matchAll(/<DialogContent\b(?:=>|[^>])*/g)].some(
        ([tag]) => /["'`\s]max-w-/.test(tag) && !tag.includes("sm:max-w-")
      )
    ) {
      failures += 1;
      console.error(`  FAIL ${file}: dialog width without sm: (write sm:max-w-…)`);
    }
    // A bare confirm() is the browser's unless the file has its own `confirm`. Judged per
    // file, not per scope: enough to tell a local helper from the global.
    let own = false;
    let bare = 0;
    let onWindow = 0;
    const visit = (node: ts.Node) => {
      if (
        (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node) || ts.isParameter(node) ||
          ts.isBindingElement(node) || ts.isImportSpecifier(node)) &&
        node.name && ts.isIdentifier(node.name) && node.name.text === "confirm"
      ) own = true;
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(sf);
        if (callee === "confirm") bare += 1;
        else if (callee === "window.confirm" || callee === "globalThis.confirm") onWindow += 1;
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    if (onWindow + (own ? 0 : bare) > 0) {
      failures += 1;
      console.error(`  FAIL ${file}: browser confirm box (use ConfirmDialog)`);
    }
  }
}

console.log(`page shell — ${summary}`);
if (failures > 0) {
  console.error(
    `\n${failures} count(s) went up. Use a token or the shared component instead (see docs/brand.md). If the new class is` +
      ` deliberate, run: npx tsx scripts/smoke-page-shell.ts --update`
  );
  process.exit(1);
}
if (improved > 0) {
  console.log(`${improved} file(s) are below baseline — lock that in: npx tsx scripts/smoke-page-shell.ts --update`);
}
console.log("no count went up");
process.exit(0);
