import "../../scripts/smoke/_env";
/**
 * Which stage a move between two onboarding steps finishes. `onboarding_step_completed` used to
 * compare raw step ids, and the steps where people are actually added (capture, manual, import,
 * triage) are not on a path's main line, so "Your people" was recorded only for people who
 * skipped it.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { completedStage } from "@/lib/onboarding-events";

const CASES: [what: string, path: string | null, previous: string | null, next: string, stage: string | null][] = [
  ["opening the notes box is still Your people", "quick", "people", "capture", null],
  ["leaving it for the accounts finishes Your people", "quick", "capture", "connect", "people"],
  ["going on to sort the new people does not", "quick", "capture", "triage", null],
  ["leaving that does", "quick", "triage", "connect", "people"],
  ["adding by hand, then the overview", "quick", "manual", "overview", "people"],
  ["skipping it finishes it too", "quick", "people", "connect", "people"],
  ["back from the import is not forward", "quick", "import", "people", null],
  ["going back a stage finishes nothing", "quick", "connect", "people", null],
  ["a main-line step is unchanged", "quick", "about", "people", "about"],
  ["a retired step finishes nothing", "quick", "linkedin", "about", null],
  ["nor does arriving at one", "quick", "welcome", "ai-key", null],
  ["nor does a step nobody knows", "quick", "people", "not-a-step", null],
  ["staying put finishes nothing", "quick", "people", "people", null],
  ["the first step ever saved finishes nothing", "quick", null, "about", null],
  ["the tour's line", "tour", "connect", "launch", "connect"],
  ["a stage the tour does not have", "tour", "people", "connect", null],
  ["no path chosen", null, "people", "connect", null],
];

describe("completedStage", () => {
  for (const [what, path, previous, next, stage] of CASES) {
    it(`${what}: ${path} ${previous} -> ${next} = ${stage}`, () => {
      assert.equal(completedStage(path, previous, next), stage);
    });
  }
});
