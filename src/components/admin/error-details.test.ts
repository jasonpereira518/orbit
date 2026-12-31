import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { whoAndHowOften } from "@/components/admin/error-details";

describe("who had an error, and how often", () => {
  for (const [people, yours, times, says] of [
    [1, 1, 1, "Only you, once"],
    [1, 2, 2, "Only you, twice in 30 days"],
    [1, 3, 3, "Only you, 3 times in 30 days"],
    [1, 0, 1, "1 other person, once"],
    [1, 0, 2, "1 other person, twice in 30 days"],
    [3, 0, 12, "3 other people, 12 times in 30 days"],
    [2, 1, 2, "You and 1 other person, twice in 30 days"],
    [4, 2, 12, "You and 3 other people, 12 times in 30 days"],
    // Some of them were nobody's: the server didn't know who had them.
    [1, 1, 5, "You and maybe others, 5 times in 30 days"],
    [0, 0, 1, "Not known who, once"],
    [0, 0, 5, "Not known who, 5 times in 30 days"],
  ] as const) {
    it(says, () => assert.equal(whoAndHowOften({ people, yours, times }), says));
  }
});
