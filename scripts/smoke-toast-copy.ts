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
 *   - No `toast.error(res.error)` where `res` can carry a code. Use `toast.failure(res)`. The same
 *     when the words are wrapped (`reworded(res.error)`), one side of a `?:`, or were given a
 *     name first: `toast.failure({ error: reworded(res.error), ref: res.ref })`.
 *   - `toast` comes from `@/lib/toast`, never straight from sonner, which would show an error
 *     with no button and nothing in the bell.
 *   - An action's own refusal is thrown as a `UserFacingError`. As a plain `Error` the toast
 *     shows the generic line instead, and "Connect Google or Outlook in Settings" is lost.
 *   - An error with something put into its words (`Couldn’t send to ${name}`) has a `record`, the
 *     same words without it. The words are saved for Jason, and a name in no quotes can't be told
 *     from any other word. Only a count, a size or a limit needs none. The same goes for the
 *     `failure` given to `runEdit` and `runToastAction`.
 *   - `friendlyError` holds a thrown error's code under the words it returns. Inside other words
 *     (`${file.name}: ${why}`) the code has to be passed on: `ref: takeRef(why)`. And where errors
 *     are shown without a card, `plainErrorRead` is told of a thrown one too, and of a result that
 *     can carry a code: `setError(res.error)` alone leaves the server thinking nobody read it.
 *
 * And nothing technical in the words. A code, "server" or a setting's name means nothing to
 * the person reading it, so these three also cover the `error:` and `message:` strings the
 * actions in src/actions/ hand back. The rules above are not applied to those yet. Screens only
 * an admin or an API user reads are left alone.
 *
 * Run: npx tsx scripts/smoke-toast-copy.ts
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import ts from "typescript";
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
const importsActionWith = (answer: RegExp) => {
  const files = walk("src/actions").filter((file) => answer.test(readFileSync(file, "utf8"))).map((file) => basename(file, ".ts"));
  // A guard on the guard: with the helpers renamed, no file would be covered and all would pass.
  if (!files.length) throw new Error("no action returns a code — have the helpers been renamed?");
  return new RegExp(`from "@/actions/(?:${files.join("|")})"`);
};
const IMPORTS_CODED_ACTION = importsActionWith(/\b(?:actionFailure|reportedFailure|checkoutFailed)\(/);
/** One hook runs whichever scan it is given, and two of them answer with a code. */
const TAKES_ANY_ACTION = /\bActionResult</;
/** ...and those whose words come from `asActionResult`, with what refused behind them. */
const IMPORTS_REFUSING_ACTION = importsActionWith(/\bcloudReadError\(|new UserFacingError\(.*\{ cause\b/);

/** Words read off a result that no code ever comes with, by file and the expression itself. */
const NEVER_CODED = new Map<string, string>([
  ["src/components/chat/chat-panel.tsx oauth.message", "fixed words for the reason in the address after Gmail’s sign-in"],
  ["src/components/outreach/bulk-action-bar.tsx quality.blocking[0].message", "what is wrong with a draft, for the person to fix"],
  ["src/components/outreach/bulk-action-bar.tsx quality.warnings[0].message", "the same"],
  ["src/components/onboarding/steps/about-step.tsx parsed.message", "an address the browser itself can't read"],
  ["src/components/settings/profile-settings.tsx res.error", "a link the person typed"],
  ["src/components/outreach/campaign-workspace.tsx latest.message", "written by the search itself, which stores no code"],
]);
/** A number put into an error's words, where its own name or shape doesn't say so, by file and expression. */
const ONLY_A_NUMBER = new Map<string, string>([
  ["src/components/layout/offline-sync.tsx changesLabel(dropped)", "“3 changes”"],
  ["src/components/outreach/mail-merge-dialog.tsx res.failed", "how many emails"],
  ["src/components/recruiters/sharing-toggle.tsx minRequired", "how many recruiters the pool asks for"],
  ["src/components/settings/webhook-settings.tsx status", "an HTTP status, three digits"],
]);
const allowed = new Set<string>();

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

/** What a person who isn't an admin should never read. */
const PLAIN_RULES: [string, (text: string) => boolean][] = [
  ["a code in the words", (t) => /\(ref\b|\bReference\b/.test(t)],
  ["a technical word", (t) => /\b(servers?|endpoints?|deployments?|payloads?|hex|invalid)\b/i.test(t)],
  ["a setting name", (t) => /\b[A-Z]{2,}_[A-Z_]+\b/.test(t)],
];

/** Where technical words are right: an admin's screens, and what an API user is told. */
const TECHNICAL_AUDIENCE = /^src\/(components\/admin\/|actions\/admin|lib\/api\/|app\/api\/v1\/)|\.test\.tsx?\b/;
/** Words only an admin can be shown, in files everyone else's words also come from. */
const ADMIN_ONLY_WORDS = [
  // `deleteOwnAccount` says this to an account listed in ADMIN_USER_IDS and no other.
  "remove the id from ADMIN_USER_IDS first",
];
const slashed = (file: string) => file.replaceAll("\\", "/");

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

const problems = new Set<string>();
let toastCalls = 0;
let messagesChecked = 0;

function checkPlain(where: string, text: string) {
  if (!isMessage(text) || TECHNICAL_AUDIENCE.test(slashed(where))) return;
  if (ADMIN_ONLY_WORDS.some((words) => text.includes(words))) return;
  for (const [rule, broken] of PLAIN_RULES) {
    if (broken(text)) problems.add(`${where}  [${rule}]  ${text.slice(0, 90)}`);
  }
}

function checkText(where: string, text: string) {
  if (!isMessage(text)) return;
  messagesChecked++;
  for (const [rule, broken] of RULES) {
    if (broken(text))
      problems.add(`${where}  [${rule}]  ${text.slice(0, 90)}`);
  }
  if (text.trimEnd().endsWith("!"))
    problems.add(`${where}  [trailing "!"]  ${text.slice(0, 90)}`);
  checkPlain(where, text);
}

/**
 * The words an expression can turn into, read from the syntax tree.
 *
 * The patterns above see a literal written where it is used. A sentence also arrives by either
 * side of `?:` or `??`, a constant or a table higher up the file, a helper's `return`, or a
 * parameter filled in by each caller, and this follows all of those within one file. It reads
 * generously on purpose: a string it can't see is worse than a false alarm.
 *
 * `inserted` collects what is put into those words: `${name}`, or either side of a `+`. Not where
 * they are an object's and it has a `record` too.
 */
function stringsIn(node: ts.Node, seen = new Set<ts.Node>(), inserted: ts.Expression[] = []): string[] {
  if (seen.has(node)) return [];
  seen.add(node);
  const read = (next: ts.Node) => stringsIn(next, seen, inserted);

  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
  if (ts.isTemplateExpression(node)) {
    const text = node.head.text + node.templateSpans.map((span) => `{}${span.literal.text}`).join("");
    // Not `https://${host}`, which something was called with.
    if (isMessage(text)) inserted.push(...node.templateSpans.map((span) => span.expression));
    return [text, ...node.templateSpans.flatMap((span) => read(span.expression))];
  }
  if (ts.isConditionalExpression(node)) return [...read(node.whenTrue), ...read(node.whenFalse)];
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.PlusToken) {
      inserted.push(node.left, node.right);
      return [...read(node.left), ...read(node.right)];
    }
    if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
      return [...read(node.left), ...read(node.right)];
    }
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return read(node.right);
    return [];
  }
  if (ts.isIdentifier(node)) return declared(node).flatMap(read);
  // `COPY.notOpen`, `REFUSALS[reason]`: whichever entry it picks, any of them may be read.
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return read(node.expression);
  if (ts.isCallExpression(node)) {
    // It returns a size, however it is worked out.
    if (node.expression.getText() === "formatUploadSize") return [];
    // A helper's own returns, and the words handed to it (`friendlyError(err, "…")`).
    const helper = ts.isIdentifier(node.expression) ? declared(node.expression).flatMap(returned) : [];
    return [...helper, ...node.arguments.filter((a) => !ts.isObjectLiteralExpression(a))].flatMap(read);
  }
  const inside: string[] = [];
  if (ts.isObjectLiteralExpression(node)) {
    const unsaved = hasRecord(node) ? [] : inserted;
    for (const p of node.properties) {
      if (ts.isPropertyAssignment(p)) inside.push(...stringsIn(p.initializer, seen, unsaved));
    }
    return inside;
  }
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return returned(node).flatMap(read);
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAwaitExpression(node) ||
    ts.isSpreadElement(node)
  ) {
    return read(node.expression);
  }
  return inside;
}

/** What a function hands back. */
function returned(node: ts.Node): ts.Expression[] {
  if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) return [node.body];
  if (!ts.isFunctionLike(node)) return [];
  const out: ts.Expression[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isFunctionLike(n)) return;
    if (ts.isReturnStatement(n) && n.expression) out.push(n.expression);
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(node, visit);
  return out;
}

/**
 * Everything a name could hold, from the nearest scope that declares it: its initializer and
 * later assignments, what is pushed into it, a function by that name, or what callers pass for a
 * parameter.
 */
function declared(name: ts.Identifier): ts.Node[] {
  for (let scope: ts.Node | undefined = name.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope)) {
      const at = scope.parameters.findIndex((p) => ts.isIdentifier(p.name) && p.name.text === name.text);
      if (at >= 0) return argumentsFor(scope, at);
    }
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope) && !ts.isCaseClause(scope)) continue;
    const found: ts.Node[] = [];
    let here = false;
    for (const statement of scope.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === name.text) return [statement];
      if (!ts.isVariableStatement(statement)) continue;
      for (const d of statement.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || d.name.text !== name.text) continue;
        here = true;
        if (d.initializer) found.push(d.initializer);
      }
    }
    if (!here) continue;
    const assignments = (n: ts.Node) => {
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(n.left) &&
        n.left.text === name.text
      ) {
        found.push(n.right);
      }
      if (ts.isCallExpression(n) && n.expression.getText() === `${name.text}.push`) found.push(...n.arguments);
      ts.forEachChild(n, assignments);
    };
    assignments(scope);
    return found;
  }
  return [];
}

/** What this file passes for a helper's parameter: `refuse("…")`. */
function argumentsFor(fn: ts.SignatureDeclaration, at: number): ts.Node[] {
  const holder = ts.isFunctionDeclaration(fn) ? fn : fn.parent;
  const name = (ts.isFunctionDeclaration(holder) || ts.isVariableDeclaration(holder)) && holder.name;
  if (!name || !ts.isIdentifier(name)) return [];
  const out: ts.Node[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name.text) {
      const arg = n.arguments[at];
      if (arg) out.push(arg);
    }
    ts.forEachChild(n, visit);
  };
  visit(fn.getSourceFile());
  return out;
}

/** The first parameter of an `onError` handler: a stream's words, whose code is the second. */
function handedToOnError(name: ts.Identifier): boolean {
  for (let scope: ts.Node | undefined = name.parent; scope; scope = scope.parent) {
    if (!ts.isFunctionLike(scope)) continue;
    const at = scope.parameters.findIndex((p) => p.name.getText() === name.text);
    if (at >= 0) return at === 0 && ts.isPropertyAssignment(scope.parent) && scope.parent.name.getText() === "onError";
  }
  return false;
}

/**
 * Every `x.error` or `x.message` whose words this expression can show, a name followed one step
 * back to what it was given. What `friendlyError` is handed is left out: it keeps the code itself.
 */
function resultWords(node: ts.Node, followed = false): (ts.PropertyAccessExpression | ts.Identifier)[] {
  const read = (next: ts.Node) => resultWords(next, followed);
  if (ts.isPropertyAccessExpression(node)) return /^(error|message)$/.test(node.name.text) ? [node] : [];
  if (ts.isIdentifier(node)) {
    if (handedToOnError(node)) return [node];
    return followed ? [] : declared(node).flatMap((from) => resultWords(from, true));
  }
  if (ts.isConditionalExpression(node)) return [...read(node.whenTrue), ...read(node.whenFalse)];
  if (ts.isBinaryExpression(node)) {
    // The left of `&&` only decides; every other operator can show either side.
    const decides = node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
    return decides ? read(node.right) : [...read(node.left), ...read(node.right)];
  }
  if (ts.isCallExpression(node)) {
    return node.expression.getText() === "friendlyError" ? [] : node.arguments.flatMap(read);
  }
  if (ts.isFunctionLike(node)) return [];
  const inside: ReturnType<typeof resultWords> = [];
  ts.forEachChild(node, (child) => void inside.push(...read(child)));
  return inside;
}

/** Whether what is put into an error's words can only be a number, a size, a limit or Orbit's own text. */
function isHarmless(node: ts.Expression, isKnown: (node: ts.Expression) => boolean, seen = new Set<ts.Node>()): boolean {
  if (seen.has(node)) return true;
  seen.add(node);
  const harmless = (next: ts.Expression) => isHarmless(next, isKnown, seen);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isNumericLiteral(node)) return true;
  if (ts.isParenthesizedExpression(node)) return harmless(node.expression);
  if (ts.isTemplateExpression(node)) return node.templateSpans.every((span) => harmless(span.expression));
  if (ts.isConditionalExpression(node)) return harmless(node.whenTrue) && harmless(node.whenFalse);
  if (ts.isBinaryExpression(node)) {
    // Only numbers can be taken from one another; `+` also joins words.
    return node.operatorToken.kind === ts.SyntaxKind.MinusToken || (harmless(node.left) && harmless(node.right));
  }
  if (ts.isPropertyAccessExpression(node) && node.name.text === "length") return true;
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.every((p) => ts.isPropertyAssignment(p) && harmless(p.initializer));
  }
  const all = (values: ts.Node[]) => values.length > 0 && values.every((value) => harmless(value as ts.Expression));
  if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && all(declared(node.expression))) return true;
  if (ts.isCallExpression(node)) {
    if (node.expression.getText() === "formatUploadSize") return true;
    if (ts.isIdentifier(node.expression) && all(declared(node.expression).flatMap(returned))) return true;
  }
  if (ts.isIdentifier(node) && (/^MAX_[A-Z_]+$/.test(node.text) || all(declared(node)))) return true;
  return isKnown(node);
}

/** `{ record: … }`: the words that are saved in place of the ones shown. */
const hasRecord = (node: ts.Node) =>
  ts.isObjectLiteralExpression(node) && node.properties.some((p) => p.name?.getText() === "record");

/** What an object literal has under this name. */
function property(node: ts.Node, name: string): ts.Node | undefined {
  if (!ts.isObjectLiteralExpression(node)) return undefined;
  const found = node.properties.find((p) => p.name?.getText() === name);
  return found && ts.isPropertyAssignment(found) ? found.initializer : found?.name;
}

const parse = (file: string, src: string) =>
  ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

let returnedStrings = 0;
/** The `failure` of a `runEdit` or `runToastAction`. */
let failuresRead = 0;

/** The plain-words rules over every shape a toast, a `UserFacingError` or an action can take. */
function checkPlainWords(file: string, src: string) {
  const tree = parse(file, src);
  const fromAction = /^src\/actions\/(?!admin)(?!.*\.test\.ts$)/.test(slashed(file));
  const coded = IMPORTS_CODED_ACTION.test(src) || TAKES_ANY_ACTION.test(src);
  const refusing = coded || IMPORTS_REFUSING_ACTION.test(src);
  const complain = (placed: ts.Node, what: string) => {
    const at = tree.getLineAndCharacterOfPosition(placed.getStart()).line + 1;
    problems.add(`${file}:${at}  ${what}`);
  };
  /** An error's words, where nothing says how to save them without what is put into them. */
  const checkInserted = (words: ts.Node, placed: ts.Node) => {
    const inserted: ts.Expression[] = [];
    stringsIn(words, new Set(), inserted);
    const isNumber = (value: ts.Expression) => {
      const known = `${slashed(file)} ${value.getText()}`;
      if (ONLY_A_NUMBER.has(known)) allowed.add(known);
      return ONLY_A_NUMBER.has(known);
    };
    for (const value of inserted.filter((v) => !isHarmless(v, isNumber))) {
      complain(placed, `[the words are saved with this in them — pass a record]  ${value.getText().slice(0, 80)}`);
    }
  };
  const isThrown = (node: ts.Node) => ts.isCallExpression(node) && node.expression.getText() === "friendlyError";
  const check = (node: ts.Node, label: string, placed: ts.Node = node): number => {
    const at = tree.getLineAndCharacterOfPosition(placed.getStart()).line + 1;
    const texts = stringsIn(node).filter(isMessage);
    for (const text of texts) checkPlain(`${file}:${at}${label}`, text);
    return texts.length;
  };
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText();
      if (/^toast\.(error|failure|success|message|warning|info)$/.test(callee)) {
        for (const arg of node.arguments) check(arg, "");
      }
      // The panel is already the way to tell him, and its own trouble may be that it can't send.
      if (/components\/feedback\//.test(slashed(file)) && /^toast\.(error|failure)$/.test(callee) && !/\breport: false\b/.test(node.getText())) {
        const at = tree.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        problems.add(`${file}:${at}  [the feedback panel offers Tell Jason — pass report: false]`);
      }
      if (/^toast\.(error|failure)$/.test(callee) && node.arguments[0] && !node.arguments.some(hasRecord)) {
        checkInserted(node.arguments[0], node);
      }
      if (/^(runEdit|runToastAction)$/.test(callee) && node.arguments[0] && !hasRecord(node.arguments[0])) {
        const failure = property(node.arguments[0], "failure");
        if (failure) {
          failuresRead++;
          checkInserted(failure, failure);
        }
      }
      if (/^set[A-Z]\w*$/.test(callee) && node.arguments[0] && isThrown(node.arguments[0])) {
        complain(node, "[the server isn’t told that this was read — use plainErrorRead]");
      }
      if (refusing && slashed(file).startsWith("src/components/") && /^set[A-Z]\w*$/.test(callee) && node.arguments[0]) {
        for (const words of resultWords(node.arguments[0]).filter(ts.isPropertyAccessExpression)) {
          const known = `${slashed(file)} ${words.getText()}`;
          const result = words.expression.getText();
          const around = ts.findAncestor(node, ts.isFunctionLike)?.getText() ?? "";
          if (NEVER_CODED.has(known)) allowed.add(known);
          else if (!around.includes(`plainErrorRead(${result})`) && !around.includes(`ref: ${result}.ref`)) {
            complain(node, `[the code is dropped — use plainErrorRead]  ${words.getText()}`);
          }
        }
      }
      if (coded && callee === "toast.error" && node.arguments[0]) {
        for (const words of resultWords(node.arguments[0])) {
          const known = `${slashed(file)} ${words.getText()}`;
          if (NEVER_CODED.has(known)) {
            allowed.add(known);
            continue;
          }
          const at = tree.getLineAndCharacterOfPosition(node.getStart()).line + 1;
          problems.add(`${file}:${at}  [the code is dropped — use toast.failure]  ${words.getText()}`);
        }
      }
      // The words an action shows when it catches something: they become its `error`.
      if (fromAction && /^(actionFailure|reportedFailure)$/.test(callee) && node.arguments[1]) {
        returnedStrings += check(node.arguments[1], " (returned)");
      }
    }
    const words = property(node, "error");
    if (words && ts.isTemplateExpression(words) && !property(node, "ref")) {
      const parts = words.templateSpans.map((span) => span.expression);
      if (parts.some((part) => isThrown(part) || (ts.isIdentifier(part) && declared(part).some(isThrown)))) {
        complain(node, "[the code of a thrown error is dropped — pass ref: takeRef(…)]");
      }
    }
    // Words kept in a constant are shown by files that only import it.
    if (ts.isVariableDeclaration(node) && /_MESSAGE$/.test(node.name.getText()) && node.initializer) {
      check(node.initializer, " (a message)");
    }
    if (ts.isNewExpression(node) && node.expression.getText() === "UserFacingError" && node.arguments?.[0]) {
      // Placed at the `new`, so the pattern above and this one report a string once.
      check(node.arguments[0], " (UserFacingError)", node);
    }
    if (fromAction && (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node))) {
      if (/^(error|message)$/.test(node.name.getText())) {
        const value = ts.isPropertyAssignment(node) ? node.initializer : node.name;
        returnedStrings += check(value, " (returned)");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
}

for (const file of walk(ROOT)) {
  const src = readFileSync(file, "utf8");
  checkPlainWords(file, src);
  const line = (at: number) => src.slice(0, at).split("\n").length;

  for (const m of src.matchAll(SONNER_IMPORT)) {
    if (file !== join(ROOT, "lib", "toast.tsx") && /\btoast\b|\*/.test(m[1])) {
      problems.add(`${file}:${line(m.index!)}  [toast from sonner — import it from "@/lib/toast"]`);
    }
  }

  for (const m of src.matchAll(TOAST_CALL)) {
    toastCalls++;
    const start = m.index! + m[0].length;
    const arg = src.slice(start, callEnd(src, start));
    const where = `${file}:${line(m.index!)}`;
    for (const text of staticTexts(arg)) checkText(where, text);
    if (/\b(err|e|error)\.message\b|toUserFacingError\(/.test(arg)) {
      problems.add(
        `${where}  [raw error text in a toast — use friendlyError]`,
      );
    }
  }

  if (file.startsWith("src/components/")) {
    for (const m of src.matchAll(/throw new Error\(\w+\.message\b/g)) {
      problems.add(`${file}:${line(m.index!)}  [a refusal the toast will hide — throw a UserFacingError]`);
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
  // The pattern above reads one double-quoted line each; a template or a function would slip by.
  const tree = parse(table.file, tableSrc);
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText() === table.symbol && node.initializer) {
      for (const text of stringsIn(node.initializer)) checkPlain(`${table.file} (${table.symbol})`, text);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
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
      problems.add(`${where}  [two — connectors in one line]  ${line.slice(0, 90)}`);
    }
    // Also the finish's own: a count of one takes a singular verb. `people(n)` pluralises the
    // noun, and the verb after it was once written for the plural only.
    if (/\b1 (person|row|meeting) (were|are|have)\b/.test(line)) {
      problems.add(`${where}  [one takes a singular verb]  ${line.slice(0, 90)}`);
    }
    // And a list of three reads "A, B and C".
    if (/ and [^,]+ and /.test(line)) {
      problems.add(`${where}  [a list joined with “and” twice]  ${line.slice(0, 90)}`);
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
  `  ${toastCalls} toast calls, ${messagesChecked} messages checked (${finishLines} from the import finish), ${returnedStrings} strings returned by actions`,
);
if (toastCalls < 250) {
  // A guard on the guard: if the call pattern stopped matching, this would pass vacuously.
  throw new Error(
    `only ${toastCalls} toast calls found — has the call shape changed?`,
  );
}
if (returnedStrings < 150) {
  // A guard on the guard: the tree reader finding nothing would pass every action.
  throw new Error(`only ${returnedStrings} strings read from the actions — has their shape changed?`);
}
if (failuresRead < 25) {
  throw new Error(`only ${failuresRead} failures read from runEdit and runToastAction — has their shape changed?`);
}
// A guard on the guard: an entry nothing uses any more would let the next dropped code through.
for (const [list, name] of [[NEVER_CODED, "NEVER_CODED"], [ONLY_A_NUMBER, "ONLY_A_NUMBER"]] as const) {
  for (const known of list.keys()) {
    if (!allowed.has(known)) problems.add(`${known}  [no longer used — take it off ${name}]`);
  }
}
if (problems.size) {
  console.error(`\n${problems.size} message(s) break the house voice:\n`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log("  ok  every message follows the house voice");
process.exit(0);
