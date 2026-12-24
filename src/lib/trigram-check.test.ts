import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { trigramCheck } from "@/lib/trigram-check";

/** pg_trgm's `similarity`, for ASCII. */
function similarity(a: string, b: string): number {
  const groups = (text: string) =>
    new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).flatMap((word) =>
      Array.from({ length: word.length + 1 }, (_, i) => `  ${word} `.slice(i, i + 3))));
  const [x, y] = [groups(a), groups(b)];
  const shared = [...x].filter((group) => y.has(group)).length;
  return shared / (x.size + y.size - shared || 1);
}

/** Whether the name statement goes on to compare them: a copy, so the statement itself is tried in smoke-hybrid-search. */
function passes(typed: string, name: string): boolean {
  const check = trigramCheck(typed);
  if (!check) return true;
  const text = name.toLowerCase();
  return Buffer.byteLength(name) >= check.minBytes &&
    (/[^a-z0-9 ]/.test(text) || check.oneOf.some((letters) => ` ${text} `.includes(letters)));
}

const NAMES = [
  "Ann Lee", "Bo Li", "Al", "Priya Raman", "Priyanka Das", "Maya Donovan", "Daniel Okafor", "Sarah Chen", "Mary-Jane Watson",
  "O'Neil", "J.R. Smith", "Do Thao", "A B C D", "Law Group", "Lawrence Fox", "Climate Tech Partners", "Stripe", "AT&T", "3M",
  "Software Engineers at Google", "Bank of America", "International Business Machines", "Acme Climate", "Ada Lovelace",
];
const TYPED = [
  ...NAMES, "Ada Lovelase", "priya r", "sarha chen", "do", "a b", "law", "lab", "who do I know in climate tech",
  "software engineers at google", "climate tech", "a a a a", "bank of amercia", "stripe people", "in", "x",
];

describe("trigramCheck", () => {
  it("lets through every name that pg_trgm finds alike", () => {
    let alike = 0;
    for (const typed of TYPED) {
      for (const name of NAMES) {
        if (similarity(typed, name) < 0.3) continue;
        alike++;
        assert.ok(passes(typed, name), `"${name}" for "${typed}"`);
      }
    }
    assert.ok(alike > 30, `only ${alike} pairs are alike`);
  });

  it("holds for texts of a few letters, where nearly everything is shared", () => {
    // A generator of its own, so that a failure comes back.
    let seed = 7;
    const next = (below: number) => (seed = (seed * 16807) % 2147483647) % below;
    const text = () => Array.from({ length: 1 + next(4) }, () => Array.from({ length: 1 + next(6) }, () => "abc"[next(3)]).join("")).join(" ");
    let alike = 0;
    for (let i = 0; i < 20_000; i++) {
      const [typed, name] = [text(), text()];
      if (similarity(typed, name) < 0.3) continue;
      alike++;
      assert.ok(passes(typed, name), `"${name}" for "${typed}"`);
    }
    assert.ok(alike > 1000, `only ${alike} pairs are alike`);
  });

  it("lets through whatever starts with the typed text", () => {
    for (const name of NAMES) {
      for (let length = 3; length <= name.length; length++) {
        const typed = name.slice(0, length);
        assert.ok(passes(typed, `${name}son and many others besides`), `"${typed}"`);
      }
    }
  });

  it("keeps most names out for a sentence", () => {
    const kept = NAMES.filter((name) => passes("who could introduce me to someone in renewable energy", name));
    assert.ok(kept.length < NAMES.length / 2, kept.join(", "));
  });

  it("does not judge letters outside ASCII, nor a text without any", () => {
    assert.equal(trigramCheck("José"), null);
    assert.equal(trigramCheck("???"), null);
    assert.ok(passes("jose", "José"));
  });
});
