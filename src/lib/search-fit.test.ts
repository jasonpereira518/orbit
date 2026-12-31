import assert from "node:assert/strict";
import { test } from "node:test";
import {
  contenders, contextCap, fitOf, goalMatcher, LOOKS_ALIKE, nameLikeness, nameRestMatcher, ONLY_LOOKS_ALIKE, orderCandidates, WEAKEST_PLACE, wholeNameMatcher,
  type Candidate, type PersonText,
} from "@/lib/search-fit";
import { parseSearchRequest, type SearchRequest } from "@/lib/search-request";

const w = [4, 2, 1];
const person = (over: Partial<Candidate>): Candidate =>
  ({ id: "x", places: [0, 0, 0], extra: 0, likeness: 0, similarity: null, closeness: null, goalMatch: 0, tieRank: 0, ...over });
const ids = (cs: Candidate[], weights = w, useContext = true) => orderCandidates(cs, weights, useContext).map((r) => r.id);

test("a rarer word counts for more", () =>
  assert.ok(fitOf(person({ places: [1, 0, 0] }), w) > fitOf(person({ places: [0, 1, 1] }), w)));

test("full context never beats one more matched word", () => {
  const close = person({ id: "close", places: [1, 1, 0], closeness: 100, goalMatch: 1 });
  const better = person({ id: "better", places: [1, 1, 0.6] });
  assert.equal(ids([close, better])[0], "better");
});

test("full context never beats one more matched word when meaning is at its strongest", () => {
  const close = person({ id: "close", places: [1, 1, 0], similarity: 1, closeness: 100, goalMatch: 1 });
  const better = person({ id: "better", places: [1, 1, 0.6], similarity: 1 });
  assert.equal(ids([close, better])[0], "better");
});

/** Requests of two, three and eight words that weigh the same, and of two that do not. */
const SEVERAL = [[1, 1], [1, 1, 1], Array.from({ length: 8 }, () => 1), [7, 3], [3, 7]];

test("closeness never puts a look-alike beside other words ahead of the word itself, nor behind nothing", () => {
  for (const weights of SEVERAL) {
    for (const word of weights.keys()) {
      const places = (place: number) => weights.map((_, i) => (i === word ? place : 1));
      const alike = (closeness: number) => person({ id: "alike", places: places(LOOKS_ALIKE), closeness });
      const mention = person({ id: "mention", places: places(WEAKEST_PLACE), closeness: 5 });
      const nothing = person({ id: "nothing", places: places(0), closeness: 90 });
      assert.equal(ids([alike(90), mention], weights)[0], "mention", `${weights} at ${word}`);
      assert.equal(ids([nothing, alike(5)], weights)[0], "alike", `${weights} at ${word}`);
    }
  }
});

test("neither closeness nor a goal puts whoever only sees to a word ahead of whoever has it", () => {
  for (const weights of [[1], ...SEVERAL]) {
    for (const word of weights.keys()) {
      const places = (place: number) => weights.map((_, i) => (i === word ? place : 0.7));
      const vet = (over: Partial<Candidate>) => person({ places: places(WEAKEST_PLACE), seesTo: true, ...over });
      const close = vet({ id: "close", closeness: 100, goalMatch: 1 });
      const owner = person({ id: "owner", places: places(0.7), tieRank: 1 });
      assert.equal(ids([close, owner], weights)[0], "owner", `${weights} at ${word}`);
      // Nor where both fit equally.
      assert.equal(ids([close, { ...owner, places: places(WEAKEST_PLACE) }], weights)[0], "owner", `${weights} at ${word}`);
      // It settles who comes first among themselves, and only where they are equal.
      assert.equal(ids([vet({ id: "far" }), { ...close, tieRank: 1 }], weights)[0], "close", `${weights} at ${word}`);
      assert.equal(ids([{ ...close, tieRank: 1 }, vet({ id: "far" })], weights, false)[0], "far", `${weights} at ${word}`);
    }
  }
});

test("whoever has only look-alikes comes after everyone found by meaning, and before whoever has nothing", () => {
  for (const weights of [[1], ...SEVERAL]) {
    const alike = person({ id: "alike", places: weights.map(() => ONLY_LOOKS_ALIKE), closeness: 90 });
    for (const similarity of [0.35, 0.45, 0.6]) {
      const meant = person({ id: "meant", similarity, closeness: 5 });
      assert.equal(ids([alike, meant], weights)[0], "meant", `${weights} at ${similarity}`);
    }
    const nothing = person({ id: "nothing", closeness: 90 });
    assert.equal(ids([nothing, { ...alike, tieRank: 1 }], weights)[0], "alike", String(weights));
    // And goals as well as closeness leave them behind a mention of any word.
    const mention = person({ id: "mention", places: weights.map((_, i) => (i ? 0 : WEAKEST_PLACE)), closeness: 5 });
    if (weights[0] === Math.min(...weights)) assert.equal(ids([{ ...alike, goalMatch: 1 }, mention], weights)[0], "mention", String(weights));
  }
});

test("context never exceeds 0.12", () => assert.equal(contextCap([1]), 0.12));

test("context is two parts goals to one part closeness", () => {
  const [close] = orderCandidates([person({ closeness: 100 })], [1], true);
  assert.ok(Math.abs(close.score - 0.12 / 3) < 1e-9);
  const [useful] = orderCandidates([person({ goalMatch: 1 })], [1], true);
  assert.ok(Math.abs(useful.score - (0.12 * 2) / 3) < 1e-9);
});

test("meaning only raises fit, and alone stays below a full match", () => {
  const full = person({ places: [0.6, 0.6, 0.6] });
  assert.ok(fitOf({ ...full, similarity: 0.1 }, w) === fitOf(full, w));
  assert.ok(fitOf(person({ similarity: 1 }), w) < fitOf(full, w));
});

test("an extra term stands in for one word and adds nothing to a full match", () => {
  assert.ok(Math.abs(fitOf(person({ places: [0, 1, 1], extra: 0.85 }), w) - (0.85 * 4 + 3) / 7) < 1e-9);
  assert.equal(fitOf(person({ places: [1, 1, 1], extra: 0.85 }), w), 1);
});

test("an extra term never puts someone who has the word behind someone who lacks it", () => {
  const has = fitOf(person({ places: [0.6, 0], extra: 0.85 }), [10, 1]);
  const lacks = fitOf(person({ places: [0, 0], extra: 0.85 }), [10, 1]);
  assert.ok(has >= lacks, `${has} < ${lacks}`);
});

test("an extra term raises the word where that helps most", () =>
  assert.ok(Math.abs(fitOf(person({ places: [0.7, 0], extra: 0.85 }), [10, 4]) - (7 + 0.85 * 4) / 14) < 1e-9));

test("raising a place never lowers the fit, even by rounding", () => {
  const random = seeded(7);
  for (let run = 0; run < 2000; run++) {
    const weights = [0.5 + random() * 7.5, 0.5 + random() * 7.5];
    const first = 0.6 + random() * 0.4;
    const has = fitOf(person({ places: [first, 0.7], extra: 0.85 }), weights);
    const lacks = fitOf(person({ places: [first, 0], extra: 0.85 }), weights);
    assert.ok(has >= lacks, JSON.stringify({ weights, first, has, lacks }));
  }
});

test("a likely name lifts fit and an unlikely one does not", () => {
  assert.equal(fitOf(person({ likeness: 1 }), w), 0.98);
  assert.equal(fitOf(person({ likeness: 0.601 }), w), 0.98 * 0.601);
  assert.equal(fitOf(person({ likeness: 0.599 }), w), 0);
});

test("meaning makes up half of what is lacking, in proportion to the similarity", () =>
  assert.ok(Math.abs(fitOf(person({ places: [1, 0], similarity: 0.475 }), [1, 1]) - 0.625) < 1e-9));

test("a long request leaves context less than one word", () =>
  assert.ok(Math.abs(contextCap(Array.from({ length: 8 }, () => 1)) - (0.99 * 0.6) / 8) < 1e-12));

test("context never puts a near name ahead of the full one", () => {
  const exact = person({ id: "exact", tieRank: 1, places: [1, 1], likeness: nameLikeness("Tomas Rivera", "Tomas Rivera") });
  const near = person({
    id: "near", places: [1, 0], likeness: nameLikeness("Tomas Rivera", "Tomas Rivero"), closeness: 100, goalMatch: 1,
  });
  assert.deepEqual(ids([near, exact], [1, 1]), ["exact", "near"]);
});

test("context never puts a longer name ahead of the word itself", () => {
  const ana = person({ id: "ana", tieRank: 1, places: [1], likeness: nameLikeness("ana", "Ana Silva") });
  const anabel = person({ id: "anabel", places: [0], likeness: nameLikeness("ana", "Anabel Cruz"), goalMatch: 1 });
  assert.deepEqual(ids([anabel, ana], [1]), ["ana", "anabel"]);
});

test("equal scores fall back to tieRank, then id", () => {
  const cs = [person({ id: "c", tieRank: 2 }), person({ id: "b", tieRank: 1 }), person({ id: "a", tieRank: 2 })];
  const before = structuredClone(cs);
  assert.deepEqual(ids(cs), ["b", "a", "c"]);
  assert.deepEqual(cs, before);
});

test("without context, closeness and goals change nothing", () => {
  const cs = [person({ id: "a", tieRank: 0 }), person({ id: "b", tieRank: 1, closeness: 100, goalMatch: 1 })];
  const result = orderCandidates(cs, w, false);
  assert.deepEqual(result.map((r) => r.id), ["a", "b"]);
  assert.ok(result.every((r) => r.score === r.fit));
});

test("no words and no meaning gives fit 0", () => {
  assert.equal(fitOf(person({ places: [] }), []), 0);
  assert.equal(contextCap([]), 0.12);
  assert.deepEqual(orderCandidates([], [], true), []);
});

test("nothing comes out as NaN, whatever goes in", () => {
  const bad = person({
    places: [NaN], extra: NaN, likeness: NaN, similarity: NaN, closeness: NaN, goalMatch: NaN, tieRank: NaN,
  });
  for (const weights of [[], [0, 0, 0], [NaN, 1], [-1, 1]]) {
    for (const similarity of [NaN, Infinity, null]) {
      const [result] = orderCandidates([{ ...bad, similarity }], weights, true);
      assert.ok(Number.isFinite(result.fit) && Number.isFinite(result.score), JSON.stringify({ weights, result }));
    }
    assert.ok(Number.isFinite(contextCap(weights)));
  }
});

test("closeness stays within 0 and 100", () => {
  const score = (closeness: number) => orderCandidates([person({ closeness })], [1], true)[0].score;
  assert.equal(score(500), score(100));
  assert.equal(score(-500), 0);
});

/** Small seeded generator (mulberry32), so a failure can be run again. */
function seeded(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("one more matched word always beats full context", () => {
  const random = seeded(20261222);
  const between = (low: number, high: number) => low + random() * (high - low);
  for (let run = 0; run < 2000; run++) {
    const weights = Array.from({ length: 1 + Math.floor(random() * 8) }, () => between(0.5, 8));
    const places = weights.map(() => (random() < 0.5 ? 0 : between(0.6, 1)));
    const added = Math.floor(random() * weights.length);
    places[added] = 0;
    const similarity = random() < 0.25 ? 1 : random();
    const more = person({
      id: "more", tieRank: 1, similarity, places: places.map((p, i) => (i === added ? between(0.6, 1) : p)),
    });
    const close = person({ id: "close", similarity, places, closeness: 100, goalMatch: 1 });
    assert.equal(ids([close, more], weights)[0], "more", JSON.stringify({ run, weights, more, close }));
  }
});

const raises: Record<string, (c: Candidate, by: (value: number, max: number) => number) => Candidate> = {
  similarity: (c, by) => ({ ...c, similarity: by(c.similarity ?? 0, 1) }),
  closeness: (c, by) => ({ ...c, closeness: by(c.closeness ?? 0, 100) }),
  goalMatch: (c, by) => ({ ...c, goalMatch: by(c.goalMatch, 1) }),
  likeness: (c, by) => ({ ...c, likeness: by(c.likeness, 1) }),
  extra: (c, by) => ({ ...c, extra: by(c.extra, 0.85) }),
  places: (c, by) => ({ ...c, places: c.places.map((p) => by(p, 1)) }),
};

for (const [input, raise] of Object.entries(raises)) {
  test(`raising ${input} never lowers the score`, () => {
    const random = seeded(11);
    /** Often one of the ends, where the sums run out of room. */
    const upTo = (max: number) => (random() < 0.3 ? max : random() * max);
    for (let run = 0; run < 2000; run++) {
      const weights = Array.from({ length: 1 + Math.floor(random() * 4) }, () => 0.5 + random() * 7.5);
      const before = person({
        places: weights.map(() => (random() < 0.3 ? 0 : 0.6 + upTo(0.4))), extra: upTo(0.85), likeness: upTo(1),
        similarity: upTo(1), closeness: upTo(100), goalMatch: upTo(1),
      });
      const after = raise(before, (value, max) => value + upTo(max - value));
      const score = (c: Candidate) => orderCandidates([c], weights, true)[0].score;
      assert.ok(score(after) >= score(before), JSON.stringify({ run, weights, before, after }));
    }
  });
}

test("a name with a typo in every word still finds its person", () => {
  assert.ok(nameLikeness("Tomaz Riviera", "Tomás Rivera") >= 0.6);
  assert.ok(nameLikeness("Ada Lovelase", "Ada Smith") < 0.6);
  assert.equal(nameLikeness("ad", "Ada Lovelace"), 0.95);
});

test("names compare without accents, case or punctuation", () => {
  assert.equal(nameLikeness("jose nunez", "José Núñez"), 1);
  assert.equal(nameLikeness("Jean Luc", "Jean-Luc"), 1);
  assert.equal(nameLikeness("luc", "Jean-Luc Picard"), 0.95);
});

test("names in other scripts, and of one character", () => {
  assert.equal(nameLikeness("李伟", "李伟"), 1);
  assert.equal(nameLikeness("李", "李"), 1);
  assert.equal(nameLikeness("伟 李", "李 伟"), 1);
  assert.equal(nameLikeness("李", "王 伟"), 0);
});

/** What the people search asks of a name, for a query as typed. */
const fitsRest = (query: string, name: string) =>
  nameRestMatcher(query, parseSearchRequest(query).words)?.(name) ?? false;

test("a word of asking in a name still has to be in the name", () => {
  const rows: [query: string, name: string, fits: boolean][] = [
    ["Mark Best", "Mark Best", true],
    ["mark best", "Mark Smith", false],
    ["Courtney Love", "Courtney Lovell", true],
    ["Jason Good", "Good Mason", false],
    // Every word of this one is already looked for.
    ["Mark Smith", "Mark Smith", false],
  ];
  for (const [query, name, fits] of rows) assert.equal(fitsRest(query, name), fits, `${query} / ${name}`);
});

test("a lone letter is the start of another part of the name", () => {
  const rows: [query: string, name: string, fits: boolean][] = [
    ["priya r", "Priya Raman", true],
    ["r priya", "Priya Raman", true],
    ["J. Tolliver", "Jade Tolliver", true],
    ["john f kennedy", "John Fitzgerald Kennedy", true],
    ["Zoë Å", "Zoe Angstrom", true],
    ["priya r", "Priya Das", false],
    // The one word it could start is the one already typed.
    ["priya p", "Priya Das", false],
    ["ada l", "Ada", false],
    // Someone who only shares the letter is not who was meant.
    ["series b", "Bob Marsh", false],
    ["plan b", "Priya Bose", false],
    // Without a letter there is nothing to fit, and letters alone are not a name.
    ["priya raman", "Priya Raman", false],
    ["j r", "Jade Raman", false],
  ];
  for (const [query, name, fits] of rows) assert.equal(fitsRest(query, name), fits, `${query} / ${name}`);
});

test("a name typed with an initial is more like the name it fits", () => {
  assert.ok(nameLikeness("pria r", "Priya Raman") > 0.6);
  assert.ok(nameLikeness("pria r", "Priya Das") < 0.6);
  assert.equal(nameLikeness("r priya", "Priya Raman"), 0.95);
  assert.equal(nameLikeness("priya r", "Priya R"), 1);
});

test("of two people with every word typed, the one with no other name comes first, by a hair", () => {
  const named = (id: string, name: string, over: Partial<Candidate> = {}) =>
    person({ id, places: [1, 1], likeness: nameLikeness("John Smith", name), ...over });
  const longer = named("longer", "John Michael Smith");
  const exact = named("exact", "John Smith", { tieRank: 1 });
  assert.ok(longer.likeness < 1 && longer.likeness > 0.95);
  assert.deepEqual(ids([longer, exact], [1, 1]), ["exact", "longer"]);
  // Only a hair: whoever the user is close to is still the likelier one to be meant.
  assert.deepEqual(ids([exact, { ...longer, closeness: 80 }], [1, 1]), ["longer", "exact"]);
});

test("a whole name is all that was typed and nothing else, in any order", () => {
  const isIt = (query: string, name: string) => wholeNameMatcher(query)(name);
  assert.ok(isIt("thao do", "Thao Do"));
  assert.ok(isIt("Do Thao", "Thao Do"));
  assert.ok(!isIt("thao do", "Thao Doyle"));
  assert.ok(!isIt("thao do", "Thao Van Do"));
  assert.ok(!isIt("do I know Thao", "Thao Do"));
});

test("an empty query or name is like nothing", () => {
  assert.equal(nameLikeness("", "Ada"), 0);
  assert.equal(nameLikeness("Ada", ""), 0);
  assert.equal(nameLikeness("-", "-"), 0);
});

const goals = (...texts: string[]) => texts.map(parseSearchRequest);
const nothing = parseSearchRequest("");
const goalMatch = (someone: PersonText, asked: SearchRequest[], request: SearchRequest, inNotes = "") =>
  goalMatcher(asked, request).match(someone, inNotes);
const matched = (text: string, goal: string) => goalMatch({ aiSummary: text }, goals(goal), nothing);

test("goals match words, never letters inside a word", () => {
  assert.equal(matched("Brandless", "rand"), 0);
  assert.equal(matched("Startup", "art"), 0);
  assert.equal(matched("Art dealer", "art"), 1);
  assert.equal(matched("Modern arts", "art"), 1);
  assert.equal(matched("Artisan", "art"), 0);
});

test("a long enough word matches from the start of one", () => {
  assert.equal(matched("Robotics lab", "robot"), 1);
  assert.equal(matched("Microrobot lab", "robot"), 0);
});

test("a short form matches as whole words next to each other", () => {
  assert.equal(matched("A venture capital firm", "vc"), 1);
  assert.equal(matched("Capital venture", "vc"), 0);
  assert.equal(matched("Joint venture, capital markets", "vc"), 1);
  assert.equal(goalMatch({ title: "Head of Venture", company: "Capital One" }, goals("vc"), nothing), 0);
  assert.equal(goalMatch({ tags: ["venture", "capital"] }, goals("vc"), nothing), 0);
});

test("goals fold accents on both sides", () => {
  assert.equal(matched("Montréal office", "montreal"), 1);
  assert.equal(matched("Montreal office", "Montréal"), 1);
});

test("whoever sees to what a goal is about is known by their title, field or tags alone", () => {
  const met = (goal: string, someone: PersonText) => goalMatch(someone, goals(goal), nothing);
  assert.equal(met("a wardrobe", { title: "Carpenter" }), 1);
  assert.equal(met("a wardrobe", { industry: "Joinery" }), 1);
  assert.equal(met("a wardrobe", { tags: ["carpenter"] }), 1);
  assert.equal(met("a wardrobe", { company: "Carpenter & Sons", howMet: "Through my carpenter", aiSummary: "His father is a carpenter." }), 0);
  // The people of a place are those who live there.
  assert.equal(met("Dutch", { location: "Utrecht, Netherlands" }), 1);
  assert.equal(met("Dutch", { howMet: "On a trip to the Netherlands", company: "Netherlands Dairy", title: "Head of Netherlands" }), 0);
});

test("whoever has somebody else's job sees to nothing for a word of it", () => {
  const rows: [goal: string, theirs: string[], others: string[]][] = [
    ["Raise money", ["Investor", "Early-Stage Investor"], ["Investor Relations Manager"]],
    ["Treat my anxiety", ["Therapist", "Child Therapist"], ["Massage Therapist", "Speech-Language Therapist"]],
    ["Fix my bad back", ["Physical Therapist"], ["Massage Therapist"]],
    ["Learn about leadership", ["Sales Director", "Chief Operating Officer"], ["Film Director", "Fire Chief"]],
  ];
  for (const [goal, theirs, others] of rows) {
    for (const title of theirs) assert.ok(goalMatch({ title }, goals(goal), nothing) > 0, `${goal}: ${title}`);
    for (const title of others) assert.equal(goalMatch({ title }, goals(goal), nothing), 0, `${goal}: ${title}`);
  }
  // What one field or tag says is not taken back by another.
  assert.ok(goalMatch({ title: "Investor Relations Manager", tags: ["investor"] }, goals("Raise money"), nothing) > 0);
  assert.equal(goalMatch({ title: "Clerk", tags: ["investor relations"] }, goals("Raise money"), nothing), 0);
});

test("a goal word found in any field counts the same", () => {
  const fields = ["title", "company", "school", "industry", "location", "howMet", "aiSummary"] as const;
  for (const field of fields) assert.equal(goalMatch({ [field]: "robotics" }, goals("robotics"), nothing), 1, field);
  assert.equal(goalMatch({ tags: ["robotics"] }, goals("robotics"), nothing), 1);
});

test("goalMatch is the share of up to three words, and the best goal counts", () => {
  const someone = { aiSummary: "robotics lisbon" };
  assert.equal(goalMatch(someone, goals("robotics hiring"), nothing), 0.5);
  assert.equal(goalMatch(someone, goals("robotics lisbon fintech climate"), nothing), 2 / 3);
  assert.equal(goalMatch(someone, goals("robotics hiring", "fintech"), nothing), 0.5);
  assert.equal(goalMatch({ aiSummary: "seed robotics lisbon berlin" }, goals("seed robotics lisbon berlin"), nothing), 1);
});

test("goalMatch ignores a word the request already has", () => {
  const request = parseSearchRequest("robotics");
  assert.equal(goalMatch({ title: "robotics" }, goals("robotics hiring"), request), 0);
  assert.equal(goalMatch({ title: "robotics" }, goals("robotics"), request), 0);
  assert.equal(goalMatch({ title: "robotics" }, goals(""), nothing), 0);
  assert.equal(goalMatch({ title: "robotics" }, [], nothing), 0);
});

test("goalMatch ignores a word that says what the request already says", () => {
  const dropped = (request: string, goal: string, text: string) =>
    assert.equal(goalMatch({ aiSummary: text }, goals(goal), parseSearchRequest(request)), 0, `${request} / ${goal}`);
  dropped("vc", "venture capital", "venture capital");
  dropped("venture capital", "vc", "a vc");
  dropped("engineering", "engineer", "engineer");
  dropped("engineer", "engineering", "engineering");
});

test("a goal word that only the notes have counts for less than one anywhere else", () => {
  const asked = goals("robotics lisbon");
  const [none, inNotes, inTitle] = [
    goalMatch({}, asked, nothing, "00"),
    goalMatch({}, asked, nothing, "10"),
    goalMatch({ title: "Robotics Engineer" }, asked, nothing, "00"),
  ];
  assert.ok(none < inNotes && inNotes < inTitle, `${none} < ${inNotes} < ${inTitle}`);
  assert.equal(goalMatch({ title: "Robotics Engineer" }, asked, nothing, "10"), inTitle, "the same word twice is one word");
  assert.ok(goalMatch({}, asked, nothing, "11") < goalMatch({ title: "Robotics, Lisbon" }, asked, nothing));
});

test("the words to look for in the notes are those of the goals, in one order", () => {
  const { words, match } = goalMatcher(goals("robotics lisbon", "bakery"), parseSearchRequest("lisbon"));
  assert.deepEqual(words.map((word) => word.text), ["robotics", "bakery"]);
  assert.ok(match({}, "01") > match({}, "00"));
  assert.deepEqual(goalMatcher([], nothing).words, []);
});

test("the notes are not asked for the small words of a goal, which are in anybody's", () => {
  // "Got a new dog. Good job on the slides."
  const asked = (goal: string) => goalMatcher(goals(goal), nothing).words.map((word) => word.text);
  assert.deepEqual(asked("Find a new job"), []);
  assert.deepEqual(asked("Get more clients"), ["clients"]);
  assert.deepEqual(asked("Start a new bakery"), ["bakery"]);
  // Titles and the other fields still are.
  assert.equal(goalMatch({ title: "New Job Coach" }, goals("Find a new job"), nothing), 1);
});

test("goalMatch ignores a goal's stopwords", () => {
  assert.equal(matched("We had a chat and it went well", "IT"), 0);
  assert.equal(matched("robotics", "IT robotics"), 1);
});

test("whoever is left out before their goals are read would not have made the page", () => {
  // A generator of its own, so that a failure comes back.
  let seed = 11;
  const next = (below: number) => (seed = (seed * 16807) % 2147483647) % below;
  let left = 0;
  for (let round = 0; round < 400; round++) {
    const goalOf = new Map<string, number>();
    const most = next(3) ? 1 : 0;
    const people = Array.from({ length: 30 }, (_, i) => {
      const id = `p${i}`;
      goalOf.set(id, most * [0, 0.33, 0.5, 1][next(4)]);
      const places = w.map(() => [0, 0, 0.6, 0.85, 1][next(5)]);
      return person({ id, places, closeness: next(4) ? next(5) * 20 : null, likeness: next(5) ? 0 : 0.7, seesTo: next(6) === 0, tieRank: i });
    });
    const known = (c: Candidate) => ({ ...c, goalMatch: goalOf.get(c.id)! });
    const pageOf = (some: Candidate[]) => orderCandidates(some.map(known), w, true, 1).slice(0, 10);
    const read = contenders(people, 10, (c) => ({ ...c, goalMatch: most }), w, true, 1);
    left += people.length - read.length;
    if (!most) assert.equal(read.length, 10, "with nothing to find out, only the page is read");
    assert.deepEqual(pageOf(read), pageOf(people));
  }
  assert.ok(left > 400 * 10, `only ${left} left out`);
});
