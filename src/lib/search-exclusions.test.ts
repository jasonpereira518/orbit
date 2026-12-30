import assert from "node:assert/strict";
import { test } from "node:test";
import { splitExclusions } from "@/lib/search-exclusions";

const read = (query: string) => {
  const { query: rest, without } = splitExclusions(query);
  return [rest, ...without.map((words) => words.map((word) => word.text).join(" "))];
};

test("what a search leaves out is taken off it", () => {
  const rows: [query: string, rest: string, ...without: string[]][] = [
    ["engineers not at Stripe", "engineers", "stripe"],
    ["investors, not recruiters", "investors", "recruiters"],
    ["investors but not recruiters", "investors", "recruiters"],
    ["recruiters except Google", "recruiters", "google"],
    ["recruiters excluding Google, Meta and Apple", "recruiters", "google", "meta", "apple"],
    ["engineers not at Google or Meta", "engineers", "google", "meta"],
    ["people outside New York", "people", "new york"],
    ["designers outside of tech", "designers", "tech"],
    ["designers not in New York", "designers", "new york"],
    ["designers not working at Goldman Sachs in London", "designers in London", "goldman sachs"],
    ["founders who aren't in Boston", "founders", "boston"],
    ["engineers who don’t work at Google", "engineers", "google"],
    ["investors not in New York who like jazz", "investors who like jazz", "new york"],
    ["engineers NOT recruiters", "engineers", "recruiters"],
    ["engineers not at Google, Meta, or Apple", "engineers", "google", "meta", "apple"],
    ["engineers not in New York, London or Paris", "engineers", "new york", "london", "paris"],
    ["designers not at Google or at Meta", "designers", "google", "meta"],
    ["people not in Boston, MA", "people", "boston"],
    ["designers outside Austin, TX or Boston, MA", "designers", "austin", "boston"],
    ["engineers except the ones at Google", "engineers", "google"],
    ["everyone except people at Google", "everyone", "google"],
    ["people not at Bed Bath & Beyond", "people", "bed bath beyond"],
    ["engineers who do not work at Google anymore", "engineers", "google"],
    ["do I know any engineers not at Google?", "do I know any engineers", "google"],
  ];
  for (const [query, ...expected] of rows) assert.deepEqual(read(query), expected, query);
});

test("what the rest asks for is not left out with it", () => {
  const [[vcs]] = splitExclusions("investors excluding VCs").without;
  assert.deepEqual(vcs.alts, ["venture capital", "venture capitalist"]);
});

test("everybody else is meant where the rest names nobody", () => {
  for (const query of ["people not at Google", "everyone except Google", "all my contacts except Google", "friends not at Google", "everyone I know outside of tech"])
    assert.equal(splitExclusions(query).everyoneElse, true, query);
  for (const query of ["engineers not at Google", "engineers", "everyone"]) assert.equal(splitExclusions(query).everyoneElse, false, query);
});

test("and nothing is where it leaves nobody out", () => {
  for (const query of [
    "Not Boring Capital", "who works at Not Boring", "Doctors Without Borders", "doctors without borders", "not for profit directors",
    "not only engineers but designers", "people I have not talked to since June", "people I don't know at Google", "outside counsel",
    "why isn't Ana Diaz replying", "I'm not sure what Ana Diaz does", "is Ben Chen not at Google",
    "people I don't work with at Google", "people I do not work with at Google", "friends outside of work in Boston", "people I don't live near in Boston",
    "I want not only founders but investors", "people who are not just engineers", "investors except those who invest in crypto",
    "packy mccormick not boring", "founder of not boring", "nick life without limits", "editors at Outside in Boulder",
    "outside sales reps", "non-technical founders", "Life Without Limits", "engineers at Stripe", "not", "founders without", "engineers, not",
  ]) assert.deepEqual(read(query), [query], query);
});
