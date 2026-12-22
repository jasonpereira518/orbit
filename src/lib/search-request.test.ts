import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { GENERAL_WORDS, parseSearchRequest, REQUEST_FILLER, SHORT_FORMS } from "@/lib/search-request";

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
  assert.deepEqual(texts("so is it up to us or not, if at all, as by no gardening"), ["gardening"]);
  for (const filler of [...REQUEST_FILLER, ...GENERAL_WORDS]) assert.deepEqual(texts(`${filler} gardening`), ["gardening"], filler);
});

test("what is said of anyone, or of any job, is not a word to look for", () => {
  const rows: [string, string[]][] = [
    // Ways of asking.
    ["who should I ask about beekeeping?", ["beekeeping"]],
    ["who could I speak to about pensions", ["pensions"]],
    ["whos good with spreadsheets", ["spreadsheets"]],
    ["is there anybody I could reach out to in Oslo", ["oslo"]],
    ["who's worth meeting in Oslo", ["oslo"]],
    ["get me some introductions to architects", ["architects"]],
    ["who might I call about a leak?", ["leak"]],
    ["who can I learn the cello from", ["cello"]],
    // Ways of saying what someone does.
    ["someone who bakes for a living", ["bakes"]],
    ["who focuses on pensions", ["pensions"]],
    ["anyone specialising in roofs", ["roofs"]],
    ["people working on batteries", ["batteries"]],
    ["who's in charge of payroll", ["payroll"]],
    ["folks who are really into sailing", ["sailing"]],
    ["who likes sailing", ["sailing"]],
    ["the guy who fixes boats", ["fixes", "boats"]],
    ["people using Terraform", ["terraform"]],
    // Any job, company or field.
    ["marketing roles", ["marketing"]],
    ["companies doing carpentry", ["carpentry"]],
    ["people with experience in roofing", ["roofing"]],
    ["someone with a background in tax", ["tax"]],
    ["tax experts", ["tax"]],
    ["in the wine industry", ["wine"]],
    ["who is in the wine space", ["wine"]],
    // Where someone is.
    ["who lives in Oslo", ["oslo"]],
    ["Oslo-based bakers", ["oslo", "bakers"]],
    ["anyone located near Oslo", ["oslo"]],
    ["who do I have in the Oslo area", ["oslo"]],
    ["who will be in Oslo?", ["oslo"]],
    ["who went to Brown", ["brown"]],
    ["who else is there in Oslo right now", ["oslo"]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(texts(query), expected, query);
});

test("the same words are kept where they do say something", () => {
  const rows: [string, string[]][] = [
    ["used car dealer", ["used", "car", "dealer"]],
    ["Go developers", ["go", "developers"]],
    ["who knows Go", ["go"]],
    ["live music", ["live", "music"]],
    ["assisted living nurse", ["assisted", "living", "nurse"]],
    ["call center managers", ["call", "center", "managers"]],
    ["a charge nurse", ["charge", "nurse"]],
    ["career coach", ["career", "coach"]],
    ["social worker", ["social", "worker"]],
    ["public speaking", ["public", "speaking"]],
    ["machine learning", ["machine", "learning"]],
    ["human rights", ["human", "rights"]],
    ["user experience researcher", ["user", "experience", "researcher"]],
    ["someone in space", ["space"]],
    ["the space industry", ["space"]],
    ["field engineers", ["field", "engineers"]],
    ["area manager", ["area", "manager"]],
    ["inside sales", ["inside", "sales"]],
    ["open source", ["open", "source"]],
    ["small business owners", ["small", "business", "owners"]],
    ["New York Times", ["new", "york", "times"]],
    ["Capital One", ["capital", "one"]],
    // A verb elsewhere, and a name here.
    ["introduce me to Will", ["will"]],
    ["Will Harper", ["will", "harper"]],
    ["May Lin", ["may", "lin"]],
    ["Guy Harris", ["guy", "harris"]],
    ["who works at Focus Labs", ["focus", "labs"]],
    ["who works at the Met", ["met"]],
    ["former manager", ["former", "manager"]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(texts(query), expected, query);
});

test("a query with nothing left is one word, the whole phrase, and says so", () => {
  const phrase = "who can help me";
  assert.deepEqual(parseSearchRequest("who can help me?"), {
    words: [{ text: phrase, stem: phrase, prefix: false, alts: [], orgStem: phrase }],
    looksLikeName: false,
    onlyAsking: true,
  });
  // One of these is all there is of a company's name.
  assert.deepEqual(texts("Contact"), ["contact"]);
  assert.equal(parseSearchRequest("who knows Stripe?").onlyAsking, undefined);
});

test("letters joined by an ampersand are one word", () => {
  assert.deepEqual(words("AT&T"), [{ text: "at t", stem: "at t", prefix: false, alts: [], orgStem: "at t" }]);
  assert.deepEqual(texts("who works at AT&T?"), ["at t"]);
  assert.deepEqual(texts("At&t engineers"), ["at t", "engineers"]);
  assert.deepEqual(texts("an M&A lawyer"), ["m a", "lawyer"]);
  assert.deepEqual(texts("head of R&D"), ["head", "r d"]);
  // Two whole words are still two.
  assert.deepEqual(texts("Marks&Spencer"), ["marks", "spencer"]);
  assert.deepEqual(texts("sales & marketing"), ["sales", "marketing"]);
  assert.deepEqual(texts("Q & gardening"), ["gardening"]);
});

test("an abbreviation we know may have dots in it", () => {
  assert.deepEqual(texts("A.I. people"), ["ai"]);
  assert.deepEqual(texts("a Ph.D. in chemistry"), ["phd", "chemistry"]);
  assert.deepEqual(texts("the V.P. of sales"), ["vp", "sales"]);
  // Initials are not one, nor is a file name or the end of a sentence.
  assert.deepEqual(texts("J.R. Tolliver"), ["tolliver"]);
  assert.deepEqual(texts("Node.js"), ["node", "js"]);
  assert.deepEqual(texts("grows tea. Hi."), ["grows", "tea", "hi"]);
});

test("the US is a place, and us is not", () => {
  const rows: [string, string[]][] = [
    ["who do I know in the US?", ["us"]],
    ["who do I know in the us", ["us"]],
    ["designers in the U.S.", ["designers", "us"]],
    ["US based designers", ["us", "designers"]],
    ["who can help us", ["who can help us"]],
    ["WHO CAN HELP US HIRE", ["hire"]],
    ["introduce us to designers", ["designers"]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(texts(query), expected, query);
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

test("looksLikeName: up to four words, none of them a word of asking", () => {
  const rows: [string, boolean][] = [
    ["Tomas Riviera", true],
    ["Ana Maria Lopez Garcia", true],
    ["Ana Maria Lopez Garcia Ruiz", false],
    ["Riviera Riviera", true],
    ["Mark Best", true],
    ["Best Buy", true],
    ["Network Solutions", true],
    ["Connect Show Work Works", true],
    ["Contact Energy", true],
    ["O'Brien", true],
    ["John F Kennedy", true],
    ["Plan A", false],
    ["who do I know at Stripe?", false],
    ["find designers", false],
    ["need a lawyer", false],
    ["AT&T", true],
    // Dropped as words, and names all the same.
    ["Courtney Love", true],
    ["Steve Jobs", true],
    ["Jason Good", true],
    ["about Stripe", false],
    ["marketing roles", false],
    ["there now", false],
    ["don't Stripe", false],
  ];
  for (const [query, expected] of rows) {
    assert.equal(parseSearchRequest(query).looksLikeName, expected, query);
  }
  assert.deepEqual(texts("Mark Best"), ["mark"]);
  assert.deepEqual(texts("who do I know at Stripe?"), ["stripe"]);
});

test("stems plurals without damaging short words", () => {
  const rows: [string, string][] = [
    ["vcs", "vc"], ["vps", "vp"], ["pms", "pm"], ["sres", "sre"], ["labs", "lab"], ["devs", "dev"],
    ["business", "business"], ["process", "process"],
    ...["cs", "js", "os", "ms", "aws", "ios", "gas", "bus", "news", "ross", "moss", "boss", "sas"].map(
      (word): [string, string] => [word, word],
    ),
  ];
  for (const [word, stem] of rows) assert.equal(words(word)[0].stem, stem, word);
  assert.equal(words("SAS")[0].orgStem, "sas");
});

test("keeps IT when it reads as the field", () => {
  const rows: [string, string[]][] = [
    ["IT support", ["it", "support"]],
    ["it manager", ["it", "manager"]],
    ["someone in IT", ["it"]],
    ["who does it well", ["well"]],
    ["WHO DOES IT WELL", ["well"]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(texts(query), expected, query);
});

test("contractions leave no fragments behind", () => {
  const rows: [string, string[]][] = [
    ["don't know Stripe", ["stripe"]],
    ["DON’T know Stripe", ["stripe"]],
    ["can't won’t isn't wouldn't've gardening", ["gardening"]],
    ["who've worked at Stripe", ["stripe"]],
    ["Ana's you're they’ll Bo'd I'm gardening", ["ana", "bo", "gardening"]],
    ["Don", ["don"]],
    ["O'Brien D’Angelo L'Oréal", ["brien", "angelo", "oréal"]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(texts(query), expected, query);
});

test("a phrase typed in full also finds its short forms", () => {
  const alts = (query: string) => words(query).map((w) => [w.text, w.alts]);
  assert.deepEqual(alts("venture capital funds"), [
    ["venture", ["vc", "investor"]],
    ["capital", ["vc", "investor"]],
    ["funds", []],
  ]);
  assert.deepEqual(alts("Machine Learning engineer"), [
    ["machine", ["ml"]],
    ["learning", ["ml"]],
    ["engineer", []],
  ]);
  assert.deepEqual(alts("machine for learning"), [["machine", []], ["learning", []]]);
  assert.deepEqual(alts("capital venture"), [["capital", []], ["venture", []]]);
  // Word by word on stems, since people mostly type the plural.
  assert.deepEqual(alts("product managers"), [["product", ["pm"]], ["managers", ["pm"]]]);
  assert.deepEqual(alts("software engineers"), [["software", ["swe"]], ["engineers", ["swe"]]]);
  assert.deepEqual(alts("venture capitalists"), [["venture", []], ["capitalists", []]]);
  assert.deepEqual(alts("managers product"), [["managers", []], ["product", []]]);
  assert.deepEqual(alts("product and managers"), [["product", []], ["managers", []]]);
  // The word kept for a stem still carries what a later repeat of it earned.
  assert.deepEqual(alts("learned machine learning")[0], ["learned", ["ml"]]);
});

/** Each word with its cue: "harper:org". */
const cues = (query: string) => words(query).map((w) => (w.cue ? `${w.text}:${w.cue}` : w.text));

test("the small words before a word say what kind of thing it is", () => {
  const rows: [string, string[]][] = [
    // Somewhere people belong.
    ["anyone at Harper?", ["harper:org"]],
    ["who works for Marsh & Co", ["marsh:org", "co:org"]],
    ["she went to Brown", ["brown:org"]],
    ["who attended Brown?", ["brown:org"]],
    ["anyone who joined Quill recently", ["quill:org"]],
    ["companies like Quill", ["quill:org"]],
    ["people from the University of Sterling", ["university:org", "sterling:org"]],
    ["designers at Quill or Harper who like tea", ["designers", "quill:org", "harper:org", "tea"]],
    // A place, or a field.
    ["plumbers in Paris or Lyon", ["plumbers", "paris:in", "lyon:in"]],
    ["who is in insurance", ["insurance:in"]],
    ["welders in the north at Quill", ["welders", "north:in", "quill:org"]],
    // A place.
    ["bakers near Bristol", ["bakers", "bristol:near"]],
    ["bakers based in Bristol", ["bakers", "bristol:near"]],
    ["who lives in Florence and sells insurance", ["florence:near", "sells", "insurance"]],
    ["in the greater Bristol area", ["bristol:in"]],
    ["Bristol-based bakers", ["bristol:in", "bakers"]],
    ["bakers, London based", ["bakers", "london:in"]],
    ["who moved to Lincoln", ["moved", "lincoln:near"]],
    // Somewhere they no longer are.
    ["who used to work at Quill", ["quill:past"]],
    ["used to run design at Quill", ["run", "design", "quill:past"]],
    ["ex-Quill bakers", ["quill:past", "bakers:past"]],
    ["ex Quill", ["quill:past"]],
    ["former Quill staff", ["quill:past", "staff:past"]],
    ["former employees of Quill", ["quill:past"]],
    ["formerly at Quill, now at Harper", ["quill:past", "harper:org"]],
    ["people who left Quill", ["quill:past"]],
    ["who was at Quill before?", ["quill:past"]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(cues(query), expected, query);
});

test("without such a word nothing is said about a word", () => {
  const rows: [string, string[]][] = [
    ["Mark Atkins", ["mark", "atkins"]],
    ["Ina Harper", ["ina", "harper"]],
    ["At&t", ["at t"]],
    ["in-house counsel", ["house", "counsel"]],
    ["check-in manager", ["check", "manager"]],
    ["at-home nurses", ["home", "nurses"]],
    ["near-term planning", ["term", "planning"]],
    ["left-handed painters", ["left", "handed", "painters"]],
    ["Left Field Labs", ["left", "field", "labs"]],
    ["painters on the left bank", ["painters", "left", "bank"]],
    ["looking for Harper", ["harper"]],
    ["someone like Harper", ["harper"]],
    ["who joined in", ["who joined in"]],
    ["friends with Harper", ["friends", "harper"]],
    ["talk to Harper", ["harper"]],
    ["used car dealer", ["used", "car", "dealer"]],
    // Said of someone the user knows, or of a job, it is worth finding in their notes.
    ["former", ["former"]],
    ["Maria Ex", ["maria", "ex"]],
    ["former colleagues", ["former", "colleagues"]],
    ["my former manager", ["former", "manager"]],
    ["ex-CTO", ["ex", "cto"]],
    ["former product managers", ["former", "product", "managers"]],
    // Where someone used to live is not where they are now.
    ["used to live in Bristol", ["bristol"]],
    // Typed both ways, it is both.
    ["Harper at Harper", ["harper"]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(cues(query), expected, query);
});

test("a word of asking right after \"at\" is a company", () => {
  assert.deepEqual(cues("who works at Connect?"), ["connect:org"]);
  assert.deepEqual(cues("who works at Left Field Labs"), ["left:org", "field:org", "labs:org"]);
  assert.deepEqual(cues("anyone at Best Buy"), ["best:org", "buy:org"]);
  assert.deepEqual(cues("who works for Contact Energy"), ["contact:org", "energy:org"]);
  assert.deepEqual(cues("anyone at Quill looking for help"), ["quill:org"]);
  assert.deepEqual(cues("someone at work who bakes"), ["bakes"]);
  assert.deepEqual(cues("anyone at a company in Bristol"), ["bristol:in"]);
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

/** Every specifier a file imports: `from "x"`, `import("x")` and a bare `import "x"`. */
const importsOf = (source: string) =>
  [...source.matchAll(/(?:\bfrom|\bimport\s*\(?)\s*["']([^"']+)["']/g)].map((m) => m[1]);

test("the import check sees every form of import", () => {
  const source = `import a from "a";\nimport "@/db";\nawait import("c");\nexport * from 'd';`;
  assert.deepEqual(importsOf(source), ["a", "@/db", "c", "d"]);
});

test("never reaches the database, so a client component can import it", () => {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const spec of importsOf(source)) {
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
