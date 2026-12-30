// Must stay first: strips DATABASE_URL / provider keys before the DB-importing module loads.
import "../../../scripts/smoke/_env";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { EMAIL_REASON_CODES } from "@/lib/radar/email-text";
import { CONTEXT_CODES, JOB_LEFT_CODE, JOB_MOVE_CODE } from "@/lib/radar/types";
import { CARD_LINES } from "./share-cards";

const SCORER = join(fileURLToPath(new URL(".", import.meta.url)), "../radar/score.ts");

const CONSTANTS: Record<string, string> = { JOB_LEFT_CODE, JOB_MOVE_CODE };
/** Codes `score.ts` works out rather than writes: the values each can take. */
const COMPUTED: Record<string, string[]> = {
  "`connect_${s.connectType}`": ["connect_introduce", "connect_ask", "connect_share"],
  // `emailCard`, whose own codes are read here as literals.
  "card.code": [],
  // Repeats a code already on the card, behind `also:`.
  "`also:${also.code}`": [],
  "reason.code": [],
};

/** Every `code` the scorer puts on a card. */
function scorerCodes() {
  const source = ts.createSourceFile(SCORER, readFileSync(SCORER, "utf8"), ts.ScriptTarget.Latest, true);
  const codes = new Set<string>();
  const unresolved: string[] = [];
  const take = (expr: ts.Expression) => {
    if (ts.isStringLiteralLike(expr)) codes.add(expr.text);
    else if (ts.isConditionalExpression(expr)) [expr.whenTrue, expr.whenFalse].forEach(take);
    else if (Object.hasOwn(CONSTANTS, expr.getText())) codes.add(CONSTANTS[expr.getText()]);
    else if (Object.hasOwn(COMPUTED, expr.getText())) COMPUTED[expr.getText()].forEach((c) => codes.add(c));
    else unresolved.push(expr.getText());
  };
  const walk = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && node.name.getText() === "code") take(node.initializer);
    if (ts.isVariableDeclaration(node) && node.name.getText() === "code" && node.initializer) take(node.initializer);
    ts.forEachChild(node, walk);
  };
  walk(source);
  return { codes: [...codes], unresolved };
}

describe("what each line of a card rests on", () => {
  const { codes, unresolved } = scorerCodes();
  const plain = (code: string) => code.replace(/^also:/, "");

  it("reads every code the scorer writes", () => {
    assert.deepEqual(unresolved, [], "a code this test can't read: add it to COMPUTED");
    assert.ok(codes.length >= 40, `only ${codes.length} codes found`);
  });

  it("has a decision for each of them, and none left over", () => {
    assert.deepEqual([...new Set([...codes, ...CONTEXT_CODES, ...EMAIL_REASON_CODES].map(plain))].sort(), Object.keys(CARD_LINES).sort());
  });

  // Both ways: `also:` on a code only this list called mail would be left out, not hold its card.
  it("calls mail exactly what the mailbox writes", () => {
    assert.deepEqual(Object.keys(CARD_LINES).filter((code) => CARD_LINES[code] === "mail").sort(), [...EMAIL_REASON_CODES].sort());
  });
});
