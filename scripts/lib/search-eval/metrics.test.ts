import assert from "node:assert/strict";
import { test } from "node:test";
import { bestFirst, foundIn, ndcg, percentile, summarise } from "./metrics";
import { KINDS, type Grades } from "./questions";

test("best first means any person with the highest grade", () => {
  assert.equal(bestFirst(["b", "a"], { a: 3, b: 3, c: 2 }), 1);
  assert.equal(bestFirst(["c", "a"], { a: 3, c: 2 }), 0);
  assert.equal(bestFirst([], { a: 3 }), 0);
});

test("nDCG uses gain 2^grade - 1 and discount log2(rank + 1)", () => {
  assert.equal(ndcg(["a", "b"], { a: 3, b: 2 }), 1);
  assert.ok(Math.abs(ndcg(["b", "a"], { a: 3, b: 2 }) - 0.834) < 0.001);
});

test("nDCG only counts the first k places", () => {
  assert.equal(ndcg(["x", "a"], { a: 3 }, 1), 0);
});

test("nDCG is 0 when nobody is graded", () => {
  assert.equal(ndcg(["a"], {}), 0);
});

test("found in 12 divides by what could fit", () => {
  const grades = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`p${i}`, 2])) as Grades;
  assert.equal(foundIn(Object.keys(grades).slice(0, 12), grades), 1);
  assert.equal(foundIn(["p0", "x"], { p0: 3, p1: 3 }), 0.5);
  assert.equal(foundIn(["x", "p0"], { p0: 3 }, 1), 0);
  assert.equal(foundIn(["a"], {}), 0);
});

test("found in 12 ignores people who only partly fit", () => {
  const grades: Grades = { a: 3, b: 2, c: 1, d: 1 };
  assert.equal(foundIn(["a", "b"], grades), 1);
  assert.equal(foundIn(["c", "a", "d", "b"], grades), 1);
  assert.equal(foundIn(["a", "c", "d"], grades), 0.5);
  assert.equal(foundIn(["c"], { c: 1 }), 0);
});

test("a repeated email counts once, at its first position", () => {
  const grades: Grades = { a: 3, b: 2 };
  assert.equal(ndcg(["a", "a"], grades), ndcg(["a", "x"], grades));
  assert.equal(ndcg(["a", "a", "b"], grades), ndcg(["a", "x", "b"], grades));
  assert.equal(foundIn(["a", "a"], grades), 0.5);
  assert.equal(foundIn(["a", "a", "b"], grades, 2), 0.5);
});

test("percentile takes the nearest rank", () => {
  assert.equal(percentile([5, 1, 4, 2, 3], 95), 5);
  assert.equal(percentile([4, 1, 3, 2], 50), 2);
  assert.equal(percentile([7, 3], 0), 3);
  assert.equal(percentile([], 95), 0);
});

test("summarise averages overall and by kind", () => {
  const { overall, kinds } = summarise([
    { kind: "name", bestFirst: 1, ndcg10: 1, found12: 1 },
    { kind: "name", bestFirst: 0, ndcg10: 0.5, found12: 0 },
    { kind: "org", bestFirst: 1, ndcg10: 0, found12: 0.5 },
  ]);
  assert.deepEqual(kinds.name, { bestFirst: 0.5, ndcg10: 0.75, found12: 0.5, questions: 2 });
  assert.deepEqual(kinds.org, { bestFirst: 1, ndcg10: 0, found12: 0.5, questions: 1 });
  assert.deepEqual(overall, { bestFirst: 2 / 3, ndcg10: 0.5, found12: 0.5, questions: 3 });
});

test("summarise gives zeros, not NaN, for a kind with no rows", () => {
  const empty = { bestFirst: 0, ndcg10: 0, found12: 0, questions: 0 };
  const { overall, kinds } = summarise([]);
  assert.deepEqual(overall, empty);
  assert.deepEqual(Object.keys(kinds), [...KINDS]);
  for (const kind of KINDS) assert.deepEqual(kinds[kind], empty);
});
