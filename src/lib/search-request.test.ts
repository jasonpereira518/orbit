import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { parseSearchRequest, REQUEST_FILLER, SHORT_FORMS } from "@/lib/search-request";

const words = (query: string) => parseSearchRequest(query).words;
const texts = (query: string) => words(query).map((w) => w.text);

test("keeps the meaningful words, with stems, prefixes and short forms", () => {
  const got = words("VCs investing in healthcare AI");
  assert.deepEqual(got.map((w) => w.text), ["vcs", "investing", "healthcare", "ai"]);
  assert.deepEqual(got.map((w) => w.stem), ["vc", "invest", "healthcare", "ai"]);
  assert.deepEqual(got.map((w) => w.prefix), [false, true, true, false]);
  assert.deepEqual(got[0].alts, ["venture capital"]);
});

test("drops the words of asking", () => {
  assert.deepEqual(texts("can you recommend someone for advice on crypto security?"), ["crypto", "security"]);
  assert.deepEqual(texts("so is it up to us or not, if at all, as by no"), ["not", "all"]);
  for (const filler of REQUEST_FILLER) assert.deepEqual(texts(`${filler} gardening`), ["gardening"], filler);
});

test("a query with nothing left is one word, the whole phrase", () => {
  assert.deepEqual(words("AT&T"), [
    { text: "at t", stem: "at t", prefix: false, alts: [], orgStem: "at t" },
  ]);
  assert.deepEqual(words("who can help me?"), [
    { text: "who can help me", stem: "who can help me", prefix: false, alts: [], orgStem: "who can help me" },
  ]);
});

test("legal suffixes are never matched against company names", () => {
  assert.equal(words("Widgets Inc")[1].orgStem, null);
  assert.equal(words("Widgets Limited")[1].orgStem, null);
  assert.equal(words("inc")[0].orgStem, null);
});

test("accented words are kept, and company stems use the stored form", () => {
  const got = words("L'Oréal");
  assert.deepEqual(got.map((w) => w.text), ["oréal"]);
  assert.equal(got[0].orgStem, "or al");
});

test("a combining mark reads the same as the composed letter", () => {
  assert.deepEqual(words("Zoe\u0308"), words("Zo\u00eb"));
  assert.deepEqual(texts("Zoe\u0308"), ["zo\u00eb"]);
});

test("scripts without spaces keep single letters", () => {
  assert.deepEqual(words("李伟"), [{ text: "李伟", stem: "李伟", prefix: false, alts: [], orgStem: null }]);
  assert.deepEqual(texts("李 gardening"), ["李", "gardening"]);
  assert.deepEqual(texts("q gardening"), ["gardening"]);
});

test("looksLikeName: up to four words and nothing dropped", () => {
  assert.equal(parseSearchRequest("Tomas Riviera").looksLikeName, true);
  assert.equal(parseSearchRequest("Ana Maria Lopez Garcia").looksLikeName, true);
  assert.equal(parseSearchRequest("Ana Maria Lopez Garcia Ruiz").looksLikeName, false);
  assert.equal(parseSearchRequest("Tomas J Riviera").looksLikeName, false);
  assert.equal(parseSearchRequest("Riviera Riviera").looksLikeName, false);
  const asked = parseSearchRequest("who do I know at Stripe?");
  assert.deepEqual(asked.words.map((w) => w.text), ["stripe"]);
  assert.equal(asked.looksLikeName, false);
});

test("empty input has no words", () => {
  for (const query of ["", "???", "   ", "❤️"]) {
    assert.deepEqual(parseSearchRequest(query), { words: [], looksLikeName: false }, query);
  }
});

test("keeps the first eight words in order, one per stem", () => {
  assert.deepEqual(texts("designers design designing zebra apple"), ["designers", "zebra", "apple"]);
  const paste = Array.from({ length: 40 }, (_, i) => `topic${i}`).join(" ");
  assert.deepEqual(texts(paste), Array.from({ length: 8 }, (_, i) => `topic${i}`));
});

test("short forms are found by the word, its stem or its singular", () => {
  const alts = (query: string) => words(query)[0].alts;
  assert.deepEqual(alts("CTOs"), ["chief technology officer"]);
  assert.deepEqual(alts("reporter"), ["journalist"]);
  assert.deepEqual(alts("reporters"), ["journalist"]);
  assert.deepEqual(alts("journalists"), ["reporter"]);
  assert.deepEqual(alts("investors"), ["venture capital"]);
  assert.deepEqual(alts("alumni"), ["alum"]);
  assert.deepEqual(alts("alums"), ["alumni"]);
  assert.deepEqual(alts("tech"), ["technology"]);
  assert.deepEqual(alts("technology"), ["tech"]);
  assert.deepEqual(alts("reports"), []);
  assert.deepEqual(alts("constructor"), []);
});

test("every short form is plain lower-case words", () => {
  for (const [key, values] of Object.entries(SHORT_FORMS)) {
    assert.match(key, /^[a-z]+$/);
    for (const value of values) assert.match(value, /^[a-z]+( [a-z]+)*$/, key);
  }
});

test("no tsquery operator or quote survives", () => {
  for (const query of ["C++ | 'x' & !y", "50%", "a_b", 'say "hi":* (now) <-> \\ then']) {
    for (const w of words(query)) {
      for (const value of [w.text, w.stem, ...w.alts]) {
        assert.doesNotMatch(value, /['"\\&|!():*%_<>]/, query);
      }
    }
  }
});

test("never reaches the database, so a client component can import it", () => {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const [, spec] of source.matchAll(/(?:from|import\()\s*["']([^"']+)["']/g)) {
      assert.ok(!/^@\/db(\/|$)/.test(spec), `${file} imports ${spec}`);
      if (!/^(@\/|\.)/.test(spec)) continue;
      const base = spec.startsWith("@/") ? path.join("src", spec.slice(2)) : path.join(path.dirname(file), spec);
      const found = [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")].find(existsSync);
      assert.ok(found, `cannot resolve ${spec} from ${file}`);
      visit(found);
    }
  };
  visit(path.join("src", "lib", "search-request.ts"));
  assert.ok(seen.size > 1, "followed no imports");
});
