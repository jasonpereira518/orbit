import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { otherForms, parseSearchRequest, wordsInFull } from "@/lib/search-request";
import { FTS_STOPWORDS } from "@/lib/search-tokens";
import {
  ASKS_FOR_ANYONE, GENERAL_WORDS, KEEPS_ENDING, NEEDS, PEOPLE_OF, PLACES_IN, REQUEST_FILLER, SAME_PLACE, SAME_ROOT, SAME_WORK,
  partOfOtherJobs, SAYS_NOT_WHO, SOMEBODY_ELSES_JOB, WHOLE_WORDS, WIDER_WORK,
} from "@/lib/search-vocabulary";

const words = (query: string) => parseSearchRequest(query).words;
/** The words that count in full. */
const full = (query: string) => wordsInFull(words(query));
const texts = (query: string) => full(query).map((w) => w.text);
const lightOnes = (query: string) => words(query).filter((w) => w.light).map((w) => w.text);

test("keeps the meaningful words, with stems, prefixes and short forms", () => {
  const got = words("VCs investing in healthcare AI");
  assert.deepEqual(got.map((w) => w.text), ["vcs", "investing", "healthcare", "ai"]);
  assert.deepEqual(got.map((w) => w.stem), ["vc", "invest", "healthcare", "ai"]);
  assert.deepEqual(got.map((w) => w.prefix), [false, true, true, false]);
  assert.ok(got[0].alts.includes("venture capital"));
});

test("drops the words of asking", () => {
  assert.deepEqual(texts("can you recommend someone for advice on crypto security?"), ["crypto", "security"]);
  assert.deepEqual(texts("so is it up to us or not, if at all, as by no gardening"), ["gardening"]);
  for (const filler of REQUEST_FILLER) assert.deepEqual(words(`who ${filler} gardening`).map((w) => w.text), ["gardening"], filler);
});

test("a general word is looked for lightly, and in full when there is nothing else", () => {
  for (const word of GENERAL_WORDS) {
    assert.deepEqual(lightOnes(`${word} gardening`), [word]);
    assert.deepEqual(texts(`${word} gardening`), ["gardening"], word);
    assert.deepEqual(texts(word), [word]);
  }
  const rows: [query: string, inFull: string[], light: string[]][] = [
    ["who's looking for a job", ["job"], ["job"]],
    ["who is between jobs?", ["between", "jobs"], ["between", "jobs"]],
    ["I'm looking for an experience designer", ["designer"], ["experience"]],
    ["can someone recommend an expert witness", ["witness"], ["expert"]],
    ["the Associated Bank", ["bank"], ["associated"]],
    // Typed both ways it counts in full.
    ["someone good at Good", ["good"], []],
  ];
  for (const [query, inFull, light] of rows) {
    assert.deepEqual(texts(query), inFull, query);
    assert.deepEqual(lightOnes(query), light, query);
  }
  // They never take the room of the others.
  const eight = Array.from({ length: 8 }, (_, i) => `topic${i}`);
  assert.deepEqual(words(`good experience with ${eight.join(" ")}`).map((w) => w.text), eight);
  assert.deepEqual(words(`good experience with ${eight.slice(1).join(" ")}`).map((w) => w.text), ["good", ...eight.slice(1)]);
});

test("right after \"at\" or \"from\" a general word is a name, and counts in full", () => {
  const rows: [string, string[]][] = [
    ["who works at Via", ["via:org"]],
    ["who works at Via in New York", ["via:org", "new:near", "york:near"]],
    ["anyone at Even?", ["even:org"]],
    ["who works for Just Eat", ["just:org", "eat:org"]],
    ["people from Associated Bank", ["associated:org", "bank:org"]],
    ["who used to work at Via?", ["via:past"]],
    // Not the first of these, but it is the rest that is the bank.
    ["people from Many Pets", ["pets:org"]],
    ["someone at another bank", ["bank:org"]],
    // None of these is.
    ["anyone at a company in Keswick", ["keswick:in"]],
    ["anyone at another firm in Keswick", ["keswick:in"]],
    ["former employees of Quill", ["quill:past"]],
    ["someone at the top of Quill", ["quill"]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(cues(query), expected, query);
});

test("a word that says something of the next one may start a name instead", () => {
  const rows: [string, string[]][] = [
    ["who works at Near Protocol", ["near:org", "protocol:org"]],
    ["people from Near Protocol", ["near:org", "protocol:org"]],
    ["anyone at Former Studio?", ["former:org", "studio:org"]],
    ["who used to work at Former Studio", ["former:past", "studio:past"]],
    ["who left Via", ["via:past"]],
    ["ex-Via", ["via:past"]],
    ["ex-Just Eat", ["just:past", "eat:past"]],
    ["who used to work at the Harbor", ["harbor:past"]],
    // And here it does not.
    ["people from near Boston", ["boston:near"]],
    ["anyone near Keswick", ["keswick:near"]],
    ["former Quill bakers", ["quill:past", "bakers"]],
    ["ex-employees of Quill", ["quill:past"]],
    ["painters on the left bank", ["painters", "left", "bank"]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(cues(query), expected, query);
  assert.deepEqual(lightOnes("who left recently to bake"), ["left", "recently"]);
  assert.deepEqual(lightOnes("any new grads?"), ["any", "new"]);
});

test("whose alumni or employees is a name of any length", () => {
  const rows: [string, string[]][] = [
    ["Bank of America alumni", ["bank:alum", "america:alum"]],
    ["Bank of the West grads", ["bank:alum", "west:alum"]],
    ["Harbor Quill employees", ["harbor:org", "quill:org"]],
    ["Via employees in Boston", ["via:org", "boston:near"]],
    ["any Best Buy employees?", ["buy:org"]],
    // A school, however its graduates are described, and not a word that only describes them.
    ["recent Tufts grads in Boston", ["tufts:alum", "boston:near"]],
    ["new Boston College alumni", ["boston:alum", "college:alum"]],
    ["former Quill alumni", ["quill:past"]],
    ["recent University of Texas grads", ["university:alum", "texas:alum"]],
    ["any new grads?", ["grads"]],
    ["recent grads", ["grads"]],
    ["fellow alumni in Boston", ["alumni", "boston:near"]],
    ["college grads", ["college", "grads"]],
    ["MBA grads", ["mba", "grads"]],
    ["good grads", ["grads"]],
    ["employees of Quill", ["quill"]],
    ["Texas employees", ["texas:org"]],
    ["Near Protocol employees", ["protocol:org"]],
    ["Near Protocol alumni", ["protocol:alum"]],
    ["employee relations", ["relations"]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(cues(query), expected, query);
});

test("what is said of anyone, or of any job, does not count in full", () => {
  const rows: [string, string[]][] = [
    // Ways of asking.
    ["who should I ask about beekeeping?", ["beekeeping"]],
    ["who could I speak to about pensions", ["pensions"]],
    ["whos good with spreadsheets", ["spreadsheets"]],
    ["is there anybody I could reach out to in Oslo", ["oslo"]],
    ["who's worth meeting in Oslo", ["oslo"]],
    ["get me some introductions to architects", ["architects"]],
    ["who might I call about a leak?", ["leak"]],
    ["what's the name of that florist", ["florist"]],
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
    ["people who run their own bakery", ["run", "bakery"]],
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

test("what is said of whoever asks says nothing of whoever is asked for", () => {
  const rows: [string, string[]][] = [
    // What is to be done, before what it is done to.
    ["someone to build me a pergola", ["pergola"]],
    ["who can fix my bicycle", ["bicycle"]],
    ["anyone who could make us a mosaic", ["mosaic"]],
    ["I want to open a bakery", ["bakery"]],
    ["who can help me run a marathon", ["marathon"]],
    // When.
    ["who's in Oslo this week", ["oslo"]],
    ["florists I met last month", ["florists"]],
    ["what is happening in textiles these days", ["happening", "textiles"]],
    // Whose, and for whom.
    ["a piano teacher for my daughter", ["piano", "teacher"]],
    ["who could advise my little brother about plumbing", ["advise", "plumbing"]],
    ["bakers for my small business", ["bakers"]],
    ["dentists my kids would like", ["dentists"]],
    // What they are up to.
    ["I just moved to Oslo, who is here", ["oslo"]],
    ["we're moving to Oslo", ["oslo"]],
    ["I'm applying to Tufts", ["tufts"]],
    ["dentists to see before she applies", ["dentists"]],
    ["who do I call about a leak", ["leak"]],
    // Someone to play it with, and no partner of a firm.
    ["tennis partner", ["tennis"]],
    ["a climbing buddy in Oslo", ["climbing", "oslo"]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(texts(query), expected, query);
  // The same words, said of whoever is asked for.
  const kept: [string, string[]][] = [
    ["who builds boats", ["builds", "boats"]],
    ["build engineers", ["build", "engineers"]],
    ["who made furniture", ["made", "furniture"]],
    ["fashion week", ["fashion", "week"]],
    ["day traders", ["day", "traders"]],
    ["who has a daughter", ["daughter"]],
    ["my business partner", ["business", "partner"]],
    ["small business owners", ["small", "business", "owners"]],
    ["who just moved to Oslo", ["moved", "oslo"]],
    ["who is moving to Oslo", ["moving", "oslo"]],
    ["applied scientists", ["applied", "scientists"]],
    ["call center managers", ["call", "center", "managers"]],
    ["partner at a law firm", ["partner", "law"]],
    ["tennis club", ["tennis", "club"]],
    ["my old boss", ["old", "boss"]],
  ];
  for (const [query, expected] of kept) assert.deepEqual(texts(query), expected, query);
  // Alone they are all there is to go on.
  assert.deepEqual(texts("my cousin"), ["cousin"]);
});

test("a phrase of asking says nothing of whoever is asked for", () => {
  const asks = [
    "who could walk me through X", "someone to teach me X", "someone to guide me with X", "who can talk me through X",
    "whose brain can I pick about X", "who can I pick the brain of about X", "I want to pick their brains on X",
    "who should I bug about X", "who should I email about X", "someone to text about X", "who do I ping about X",
    "who is familiar with X", "anyone keen on X", "who's obsessed with X", "who is crazy about X", "who's a fan of X",
    "who is passionate about X", "who does X in their spare time", "who does X on the side",
    "I need a hand with X", "I'm stuck on X", "I'm struggling with X", "I'm curious about X", "I'm thinking about X",
    "hey who knows X", "quick question, who knows X", "I forgot who does X", "who told me about X", "who mentioned X",
    "who talked about X", "who said something about X", "who brought up X", "who is getting into X", "who cares about X",
    "who would be a good fit for X", "who would be perfect for X", "who deals with X",
    "who oversees X", "a reliable X person", "a decent X person", "any tips on X", "any leads in X",
    "any ideas who does X", "thoughts on X", "a couple of X people", "the closest X person",
    "an X guru", "a pro at X", "who can point me to X", "who can point me in the right direction for X",
    "who can check my X", "who can review my X", "someone to handle our X", "when did I last talk about X",
    "anyone out there doing X",
  ];
  for (const ask of asks) assert.deepEqual(texts(ask.replace("X", "pottery")), ["pottery"], ask);
  // The same words, where they are the thing itself.
  const kept: [string, string[]][] = [
    ["brain surgeon", ["brain", "surgeon"]],
    ["home care", ["home", "care"]],
    ["care workers", ["care", "workers"]],
    ["someone to take care of my mother", ["care"]],
    ["tour guide", ["tour", "guide"]],
    ["guide dogs", ["guide", "dogs"]],
    ["text analytics", ["text", "analytics"]],
    ["image to text", ["image", "text"]],
    ["email marketing", ["email", "marketing"]],
    ["a hobby shop", ["hobby", "shop"]],
    ["spare parts", ["spare", "parts"]],
    ["point of sale", ["point", "sale"]],
    ["hand surgeon", ["hand", "surgeon"]],
    ["fan engagement", ["fan", "engagement"]],
    ["code review", ["code", "review"]],
    ["sales leads", ["sales", "leads"]],
    ["someone to teach chemistry", ["teach", "chemistry"]],
    ["who deals art", ["deals", "art"]],
    ["pick and pack", ["pick", "pack"]],
  ];
  for (const [query, expected] of kept) assert.deepEqual(texts(query), expected, query);
});

test("how the user knows somebody is looked for in the words of a note", () => {
  const rows: [query: string, full: string[], light: string[]][] = [
    ["people I used to work with in Oslo", ["oslo"], ["colleague"]],
    ["who have I worked with at Quill", ["quill"], ["colleague"]],
    ["bakers we've worked with", ["bakers"], ["colleague"]],
    ["who did I go to school with in Oslo", ["oslo"], ["classmate"]],
    ["lawyers I went to college with", ["lawyers"], ["classmate"]],
    ["who did I use to live with", ["roommate"], ["roommate"]],
    ["anyone I used to work with?", ["colleague"], ["colleague"]],
    ["florists from my old job", ["florists"], ["colleague"]],
  ];
  for (const [query, full, light] of rows) {
    assert.deepEqual(texts(query), full, query);
    assert.deepEqual(lightOnes(query).filter((text) => ["colleague", "classmate", "roommate"].includes(text)), light, query);
  }
  // Nobody worked with yet, and none of the user's own.
  for (const query of ["who can I work with in Oslo", "people I'd love to work with", "who works with wood", "she worked with Ana"]) {
    assert.ok(!full(query).concat(words(query)).some(({ text }) => text === "colleague"), query);
  }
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
    forAnyone: true,
  });
  // One of these is all there is of a company's name.
  assert.deepEqual(texts("Contact"), ["contact"]);
  assert.equal(parseSearchRequest("who knows Stripe?").onlyAsking, undefined);
});

test("a sentence that says nothing of who is meant asks for anyone", () => {
  const anyone = [
    "who can help me", "who should I talk to this week", "Who can help me with this?", "any good introductions for me?",
    "who's worth a coffee", "Who would be good to reach out to?", "who should I grab lunch with next week",
    "is there anyone I should reconnect with?", "who else should I know", "who should I get in touch with?",
    "anybody I should get back in touch with?", "who should I catch up with this week", "who should I follow up with next",
    "who should I talk to next", "who can help me with this today", "who can help me with my goals", "the right person to talk to",
    "someone interesting to have lunch with", "who can I call right now", "is there anybody worth reaching out to",
    "who should I ask for help", "someone I could have coffee with", "who should we see next month", "who else should I be talking to",
    "who would be worth a call", "who could I ask for advice", "any suggestions for people to meet", "who do I need to follow up with today",
    "who should I meet with today", "who can help me with that", "is there anyone who can help me", "who should I focus on next",
    "who in my network can help me with this", "who in my network should I reach out to this week", "who should I check in on this month",
    "who do you suggest I talk to", "who would you recommend I meet with", "who do you think I should reach out to next", "who should I take out for lunch",
    "who can I talk to about this", "who are the most important people to talk to", "best people to reach out to", "who's worth meeting this week",
    "who could help me reach my goals", "who can I reach out to for help",
  ];
  for (const query of anyone) assert.equal(parseSearchRequest(query).forAnyone, true, query);
  const someone = [
    // Too short to be more than the start of a sentence, or a name.
    "who", "who can", "who can help", "coffee", "coffee this week",
    // Something is said of them after all.
    "who did I have coffee with", "who had lunch with me", "coffee roasters I should meet", "who should I meet in Oslo",
    "who's looking for a job", "who lives near me", "who can help me at work", "who needs help this week",
    "who should I get in with", "who likes good coffee", "who has the most experience", "who am I meeting this week",
    "who should I meet with Stripe", "who can help me with that deck", "is there anyone who can help me move", "who should I focus on in Boston",
    "who should I focus on sales", "who in my network can help me design", "who in my network should I talk to about taxes", "who do you recommend I hire",
    "who would you suggest for design", "who do you think I should talk to at Stripe", "who can help me out with code", "who can help with IT",
    "who can help me reach Stripe", "who should I take to the gala", "most important people in fintech", "best people to hire", "who is worth a fortune",
    "who should I check in on at Quill", "who can I call for help with plumbing", "who from Monzo should I talk to", "who would you recommend",
    // Nobody is asked for.
    "how does this work", "what should I do today",
    // Whose act it is may be either's.
    "who should I invite to speak", "who can I ask to write this", "someone good to call", "who's the right person to ask about this",
  ];
  for (const query of someone) assert.equal(parseSearchRequest(query).forAnyone, undefined, query);
  // The words themselves are read as they always were, for whoever searches without goals.
  assert.deepEqual(texts("who's worth a coffee"), ["coffee"]);
});

test("of a need whose words are all small, the one that says something counts", () => {
  for (const query of ["get a job at Stripe", "who can help me get a job at Stripe", "find me a job at Stripe"]) {
    assert.deepEqual(texts(query), ["job", "stripe"], query);
    assert.deepEqual(words(query).filter((w) => w.raised).map((w) => w.text), ["job"], query);
  }
  assert.deepEqual(texts("their own company in Oslo"), ["company", "oslo"]);
  // Where one of them counts anyway, none is raised.
  assert.ok(words("web design at Stripe").every((w) => !w.raised));
});

/** Requests in which `X` is what is asked for: somebody's name, their company, what they do, have or are. */
const NAMING = [
  "any connections to X", "do I have any connections to X?", "an intro to X", "I need an introduction to X", "any intros to X?",
  "who has a connection to X", "any suggestions for X", "who is with X", "someone from X", "any X people here", "who left X last year",
  "anyone I know at X", "who can X for me", "do you know anyone called X", "who is this X person", "who are the X people",
  "I need someone to X", "someone I know who can X", "who could I ask to X", "who should I invite to X", "who would be good to X",
  "the right person to X", "who works for X", "who works on X", "people who do X", "who does the X", "who knows about X",
  "who is good at X", "who has a X", "who can help me X", "who can help me with X", "who can help with a X", "who should I talk to about X",
  "who can I ask about X", "who can introduce me to X", "who do I know through X", "who is X these days", "who wants to X", "who is into X",
  "who should I meet from X", "who used to be at X", "who should I have lunch with at X", "someone with X", "who should we see at X",
];

test("whatever else is asked for is somebody or something, and no way of asking", () => {
  const listed = [...SAYS_NOT_WHO, ...(ASKS_FOR_ANYONE.source.match(/[a-z]{2,}/g) ?? [])].filter((word) => !FTS_STOPWORDS.has(word));
  assert.ok(NAMING.length >= 25 && new Set(listed).size > 100);
  const wrong = [...new Set(listed)].flatMap((word) =>
    NAMING.map((shape) => shape.replace("X", word)).filter((query) => parseSearchRequest(query).forAnyone));
  assert.deepEqual(wrong, []);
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
    ["US", ["us"]],
    ["who can help us", ["who can help us"]],
    ["WHO CAN HELP US HIRE", ["hire"]],
    ["introduce us to designers", ["designers"]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(texts(query), expected, query);
  assert.ok(altsOf("US").includes("united states"));
});

test("the name of a site is a name, whatever words it is made of", () => {
  for (const query of ["Name.com", "Best.com", "Jobs.io", "Even.ai"]) {
    assert.deepEqual(texts(query), query.toLowerCase().split("."), query);
  }
  // A missing space makes no site.
  assert.deepEqual(texts("bakers in Keswick.many thanks"), ["bakers", "keswick", "thanks"]);
});

test("a legal suffix after a name says little, and the word before it is the name", () => {
  const rows: [query: string, inFull: string[], light: string[]][] = [
    ["Widgets Inc", ["widgets"], ["inc"]],
    ["who works at Via Inc", ["via:org"], ["inc"]],
    ["Even Ltd", ["even"], ["ltd"]],
    ["who used to work at Work & Co", ["work:past"], ["used", "co"]],
    ["Work & Co alumni", ["work:alum"], ["co", "alumni"]],
    ["ex-Work & Co", ["work:past"], ["ex", "co"]],
    // Not these: nothing before it is a name, or it is no suffix here.
    ["inc", ["inc"], []],
    ["a good company", ["good", "company"], ["good", "company"]],
    ["co founder", ["co", "founder"], []],
    ["limited partners", ["limited", "partners"], []],
    ["someone at work who bakes", ["bakes"], ["work"]],
  ];
  for (const [query, inFull, light] of rows) {
    assert.deepEqual(cues(query), inFull, query);
    assert.deepEqual(lightOnes(query), light, query);
  }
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

test("looksLikeName: up to four words, none of them one that only makes sense in a request", () => {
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
    // Of little meaning elsewhere, and names all the same.
    ["Courtney Love", true],
    ["Steve Jobs", true],
    ["Jason Good", true],
    ["Pooja More", true],
    ["Even Hansen", true],
    ["Dan Speaks", true],
    ["Joan Grad", true],
    ["Ann Need", true],
    ["Meet Patel", true],
    ["Help Scout", true],
    // Nothing tells these from a name, and nobody's name is like them.
    ["marketing roles", true],
    ["fintech people", true],
    ["don't Stripe", false],
    ["designers please", false],
    ["meet people", false],
    ["help", false],
  ];
  for (const [query, expected] of rows) {
    assert.equal(parseSearchRequest(query).looksLikeName, expected, query);
  }
  assert.deepEqual(texts("who do I know at Stripe?"), ["stripe"]);
});

test("a word of asking that may be part of a name is looked for lightly", () => {
  const rows: [query: string, light: string[]][] = [
    ["Mark Best", ["best"]],
    ["Ann Need", ["need"]],
    ["Best Buy", ["best"]],
    ["Help Scout", ["help"]],
    ["people from Best Buy", ["best"]],
    ["do you know Kim Best?", ["best"]],
    ["Best Buy employees in Keswick", ["best", "employees"]],
    ["who works at Harbor Network", ["network"]],
    ["anyone at Harbor Works?", ["works"]],
    // Not here.
    ["fintech people", []],
    ["who at Quill works in sales", []],
    ["anyone at Quill looking for help", []],
    ["find designers", []],
    ["designers please", []],
  ];
  for (const [query, light] of rows) assert.deepEqual(lightOnes(query), light, query);
});

test("stems plurals without damaging short words", () => {
  const rows: [string, string][] = [
    ["vcs", "vc"], ["vps", "vp"], ["pms", "pm"], ["sres", "sre"], ["labs", "lab"], ["devs", "dev"],
    ["business", "business"], ["process", "process"],
    ["taxes", "tax"], ["boxes", "box"], ["coaches", "coach"], ["churches", "church"], ["houses", "house"],
    ...["cs", "js", "os", "ms", "aws", "ios", "gas", "bus", "news", "ross", "moss", "boss", "sas"].map(
      (word): [string, string] => [word, word],
    ),
  ];
  for (const [word, stem] of rows) assert.equal(words(word)[0].stem, stem, word);
  assert.equal(words("SAS")[0].orgStem, "sas");
});

/** Whether a word of a profile is the first word of a query, or a form of it. */
const isFormOf = (query: string, inProfile: string) => {
  const { text, stem, prefix, alts } = full(query)[0];
  const byStem = inProfile === `${stem}s` || (prefix ? inProfile.startsWith(stem) : inProfile === stem);
  return inProfile === text || byStem || alts.includes(inProfile);
};
/** Whether it is found by that word at all, if only by how it starts. */
const finds = (query: string, inProfile: string) =>
  isFormOf(query, inProfile) || inProfile.startsWith(full(query)[0].alike ?? "\0");

/** Every word whose ending is not simply cut, with the forms of it people write. */
const FAMILIES: string[][] = [
  ["alum", "alums", "alumna", "alumni", "alumnus"],
  ["author", "authors", "authored", "coauthor"],
  ["band", "bands"],
  ["barber", "barbers", "barbering"],
  ["bike", "bikes", "biking", "biker", "bikers"],
  ["bill", "bills"],
  ["build", "builds", "building", "built"],
  ["builder", "builders"],
  ["camp", "camps"],
  ["cancer", "cancers"],
  ["card", "cards"],
  ["care", "cares"],
  ["career", "careers"],
  ["cast", "casts"],
  ["cell", "cells"],
  ["center", "centers", "centre", "centres"],
  ["contractor", "contractors", "contracting", "contracted"],
  ["corner", "corners"],
  ["counselor", "counselors", "counseling", "counselling", "counsellor", "counseled"],
  ["county", "counties"],
  ["creator", "creators"],
  ["customer", "customers"],
  ["director", "directors", "directing", "directs", "directed"],
  ["dive", "dives", "diving", "diver", "divers"],
  ["doctor", "doctors"],
  ["engine", "engines"],
  ["engineer", "engineers", "engineering", "engineered"],
  ["facility", "facilities"],
  ["flower", "flowers"],
  ["form", "forms"],
  ["founder", "founders", "founded", "founding", "cofounded"],
  ["gene", "genes", "genetic", "genetics", "genomics"],
  ["grad", "grads", "graduate", "graduates", "graduated"],
  ["hand", "hands"],
  ["hike", "hikes", "hiked", "hiking", "hiker", "hikers"],
  ["house", "houses"],
  ["houses", "housing"],
  ["intern", "interns", "interned", "interning", "internship", "internships"],
  ["inventory", "inventories"],
  ["jog", "jogs", "jogging", "jogger", "joggers"],
  ["junior", "juniors"],
  ["knit", "knits", "knitting", "knitter", "knitters"],
  ["land", "lands"],
  ["mark", "marks"],
  ["market", "markets"],
  ["marketing", "marketer", "marketers", "marketed"],
  ["mechanic", "mechanics"],
  ["mentor", "mentors", "mentoring", "mentored"],
  ["miner", "miners", "mining"],
  ["nurse", "nurses", "nursing"],
  ["office", "offices"],
  ["officer", "officers"],
  ["opera", "operas"],
  ["operator", "operators", "operates"],
  ["part", "parts"],
  ["partner", "partners"],
  ["party", "parties"],
  ["pastor", "pastors", "pastoral"],
  ["physics", "physicist", "physicists"],
  ["pipe", "pipes"],
  ["plan", "plans", "planning", "planner", "planned"],
  ["plane", "planes"],
  ["policy", "policies"],
  ["port", "ports"],
  ["post", "posts"],
  ["producer", "producers", "produced", "produces", "producing"],
  ["product", "products"],
  ["reporter", "reporters", "reported"],
  ["road", "roads"],
  ["rock", "rocks"],
  ["rower", "rowers", "rowing"],
  ["sales", "salespeople", "salesperson", "salesman", "salesmen", "saleswoman", "saleswomen"],
  ["security"],
  ["senior", "seniors"],
  ["server", "servers"],
  ["sew", "sews", "sewing", "sewn"],
  ["shop", "shops"],
  ["shower", "showers"],
  ["sign", "signs"],
  ["singer", "singers", "singing", "sing", "sings"],
  ["ski", "skis", "skiing", "skier", "skiers"],
  ["star", "stars"],
  ["state", "states"],
  ["store", "stores"],
  ["story", "stories"],
  ["study", "studies", "studied", "studying"],
  ["summer", "summers"],
  ["supply", "supplies"],
  ["surf", "surfs", "surfing", "surfer", "surfers"],
  ["swim", "swims", "swimming", "swimmer", "swimmers"],
  ["tailor", "tailors", "tailoring", "tailored"],
  ["trade", "trades"],
  ["trader", "traders", "trading", "traded", "trades"],
  ["trip", "trips"],
  ["unit", "units"],
  ["week", "weeks"],
  ["wind", "winds"],
  ["word", "words"],
];

test("whoever has one form of a word is found by any other", () => {
  for (const family of FAMILIES) {
    for (const query of family) {
      for (const other of family) assert.ok(finds(query, other), `${query} finds ${other}`);
    }
  }
  // "Former" is read for what it says of the next word.
  const listed = [...KEEPS_ENDING, ...WHOLE_WORDS].filter((word) => word !== "former");
  for (const word of listed) assert.ok(FAMILIES.some((family) => family.includes(word)), `${word} has its forms here`);
  for (const family of SAME_ROOT) assert.ok(FAMILIES.some((forms) => family.every((form) => forms.includes(form))), family.join());
});

test("a word finds what starts like it, which is no form of it", () => {
  const rows: [queries: string[], found: string[]][] = [
    [["author", "authors"], ["authored", "authoring", "authorship"]],
    [["contractor", "contractors"], ["contract", "contracts", "contracted", "contracting", "contractual"]],
    [["director", "directors"], ["direct", "directs", "directed", "directing", "direction", "directorship"]],
    [["houses", "housing"], ["house", "housed", "household", "housing"]],
    [["physics"], ["physical", "physicist"]],
    [["reporter", "reporters"], ["report", "reports", "reported", "reporting", "reportage"]],
    [["sales"], ["sale", "saleswoman", "saleswomen", "salesperson", "salesforce"]],
    [["trades", "trader", "traders", "trading"], ["trade", "traded", "trading", "tradesman", "tradeswoman", "tradeshow"]],
  ];
  for (const [queries, found] of rows) {
    for (const query of queries) {
      for (const word of found) assert.ok(finds(query, word), `${query} finds ${word}`);
    }
  }
  assert.ok(!isFormOf("markets", "marketing") && finds("markets", "marketing"));
  assert.ok(!isFormOf("shops", "shopping") && finds("shops", "shopping"));
  assert.ok(!isFormOf("partners", "partnerships") && finds("partners", "partnerships"));
  assert.ok(!isFormOf("builders", "building") && finds("builders", "building"));
  // One of the policemen is a policeman.
  for (const [query, word] of [["chairwomen", "chairman"], ["policemen", "policeman"], ["policemen", "police"], ["saleswomen", "sales"]]) {
    assert.ok(finds(query, word), `${query} finds ${word}`);
  }
  // Whoever directed, traded or reported was one. A contract manager, a trade show and a house are none.
  const forms: [query: string, forms: string[], alike: string[]][] = [
    ["authors", ["author", "authored", "coauthor"], ["authoring", "authority", "authentication"]],
    ["contractors", ["contractor", "contracting", "contracted"], ["contract", "contracts", "contractual"]],
    ["directors", ["director", "directing", "directs", "directed"], ["direct", "direction", "directv"]],
    ["housing", ["houses"], ["house", "household", "houston"]],
    ["physics", ["physicist", "physicists"], ["physical", "physician"]],
    ["reporters", ["reporter", "reported"], ["report", "reporting"]],
    ["sales", ["salesman", "saleswomen", "salespeople"], ["sale", "salesforce", "salem", "saleh"]],
    ["traders", ["trader", "trading", "traded", "trades"], ["trade", "traditional", "tradesman"]],
  ];
  for (const [query, real, alike] of forms) {
    for (const word of real) assert.ok(isFormOf(query, word), `${word} is a form of ${query}`);
    for (const word of alike) assert.ok(finds(query, word) && !isFormOf(query, word), `${word} only starts like ${query}`);
  }
  assert.deepEqual([full("directors")[0].stem, full("directors")[0].alike], ["director", "direct"]);
  assert.deepEqual([full("sales")[0].stem, full("sales")[0].alike], ["sales", "sale"]);
  // Where the stem is the start, there is nothing more to find.
  assert.equal(full("trade")[0].alike, undefined);
  assert.equal(full("gardeners")[0].alike, undefined);
});

test("a short form is found by the long one, and the other way round, one or many", () => {
  const rows: [short: string[], long: string[]][] = [
    [["grad", "grads"], ["graduate", "graduates"]],
    [["intern", "interns"], ["internship", "internships"]],
    [["alum", "alums"], ["alumnus", "alumni"]],
  ];
  for (const [short, long] of rows) {
    for (const [a, b] of short.flatMap((a) => long.map((b) => [a, b]))) {
      assert.ok(finds(a, b), `${a} finds ${b}`);
      assert.ok(finds(b, a), `${b} finds ${a}`);
    }
  }
  // "New" says nothing here, so the word itself has to find them.
  assert.ok(finds("new graduates", "grad"));
  assert.ok(finds("new alumni", "alums"));
  // And nobody is meant who graduated somewhere else.
  assert.deepEqual(lightOnes("who graduated from Tufts"), ["graduated"]);
});

test("a word's ending is not cut where that leaves the start of another word", () => {
  const rows: [query: string, found: string[], not: string[]][] = [
    ["officers", ["officer", "officers"], ["office", "offices"]],
    ["founders", ["founder", "founders", "founded", "founding"], ["foundation", "found"]],
    ["engineers", ["engineer", "engineering"], ["engine", "engines"]],
    ["singers", ["singer", "singing"], ["single", "singapore"]],
    ["counselors", ["counselor", "counseling"], ["counsel"]],
    ["junior", ["junior"], ["juniper"]],
    ["former CEO of Nike", ["former"], ["format", "formal", "formula"]],
    ["barbers", ["barber", "barbers"], ["barbara", "barbados"]],
    ["pastors", ["pastor"], ["pastry", "pasta"]],
    ["planes", ["plane"], ["planner", "planning"]],
    ["parties", ["party"], ["partner", "partnerships"]],
    ["studies", ["study", "studying"], ["student", "studio"]],
    ["doctors", ["doctor"], ["doctorate", "doctoral"]],
    // A best-selling author is in no sales.
    ["sales", ["sales", "salespeople"], ["selling", "seller"]],
    ["product", ["product", "products"], ["production", "productivity"]],
    ["interns", ["intern"], ["international", "internet"]],
    ["mentors", ["mentor", "mentoring"], ["mental"]],
    ["producers", ["producer", "produced"], ["product", "products", "production"]],
    ["nurses", ["nurse", "nursing"], ["nursery"]],
    ["operators", ["operator"], ["operations", "operational"]],
    ["servers", ["server"], ["service", "services"]],
    ["creators", ["creator"], ["creative", "created"]],
    ["flowers", ["flower", "flowers"], ["flow", "workflow"]],
    ["offices", ["office"], ["officer", "official"]],
    // The one is guarded, and the other traded.
    ["securities", ["securities"], ["security"]],
    ["security", ["security"], ["securities"]],
    ["policies", ["policy"], ["police"]],
    ["stories", ["story"], ["storage", "store"]],
    ["corner", ["corner"], ["cornell"]],
    ["summer camp", ["summer"], ["summit", "summary"]],
    ["divers", ["diver", "diving"], ["diversity", "diverse"]],
    ["cards", ["card"], ["cardiology"]],
    ["stars", ["star"], ["startup", "started"]],
    ["ports", ["port"], ["portland", "portfolio"]],
    ["parts", ["part"], ["partner", "particular"]],
    ["engines", ["engine"], ["engineer", "engineering"]],
    ["genes", ["gene", "genetics"], ["general", "generator"]],
    ["care", ["care"], ["career", "careful"]],
    ["plans", ["plan", "planner", "planning"], ["planet", "plant"]],
    ["surfing", ["surf", "surfer"], ["surface"]],
    ["wind turbines", ["wind"], ["windows"]],
    ["weeks", ["week"], ["weekly"]],
    // A longer word keeps what makes it another one.
    ["marketing", ["marketing", "marketer"], ["market", "marketplace"]],
    ["posters", ["poster", "posters"], ["postal", "postgres"]],
    // A place is whole, or India would be in Indiana.
    ["India", ["india"], ["indiana", "indianapolis"]],
    // And where nothing goes wrong the ending is cut as before.
    ["managers", ["manager", "management"], []],
    ["designers", ["design", "designer"], []],
    ["selling", ["sales", "seller"], []],
    ["reporting", ["reporter", "reported"], []],
    // Of a detective "investigator" alone is too little: a principal investigator is a scientist.
    ["detective", ["police"], ["investigator"]],
    ["recruiters", ["recruiting"], []],
    ["bakeries", ["baker", "bakery"], []],
    ["charities", ["charity", "charitable"], []],
  ];
  for (const [query, found, not] of rows) {
    for (const word of found) assert.ok(finds(query, word), `${query} finds ${word}`);
    for (const word of not) assert.ok(!finds(query, word), `${query} does not find ${word}`);
  }
});

test("a verb finds whoever does it, and one bakery finds several", () => {
  const rows: [query: string, found: string[], not: string[]][] = [
    ["write", ["writer", "writing", "written"], []],
    ["drive", ["driver", "driving"], []],
    ["manage", ["manager", "managing", "management"], []],
    ["translate", ["translator", "translation"], []],
    ["negotiate", ["negotiator", "negotiation"], []],
    ["supervise", ["supervisor", "supervising"], []],
    ["dance", ["dancer", "dancing"], []],
    ["compose", ["composer", "composition"], []],
    ["bakery", ["bakeries"], []],
    ["charity", ["charities"], []],
    ["agency", ["agencies"], ["agent"]],
    ["library", ["libraries", "librarian"], []],
    // And no more than that: an office has no officer, and Kelly is no Keller.
    ["office", ["office", "offices"], ["officer", "official"]],
    ["produce", ["produce"], ["product", "production"]],
    ["police", ["police"], ["policy", "policies"]],
    ["Kelly", ["kelly"], ["keller"]],
    ["county", ["county"], ["counter", "counting", "country"]],
    ["apple", ["apple"], ["applied"]],
  ];
  for (const [query, found, not] of rows) {
    for (const word of found) assert.ok(finds(query, word), `${query} finds ${word}`);
    for (const word of not) assert.ok(!finds(query, word), `${query} does not find ${word}`);
  }
  // So that whoever has the job is asked for by what they do in any of its forms.
  for (const query of ["someone to drive a truck", "who can manage a product"]) assert.ok(full(query)[0].alts.length > 0, query);
});

test("a science finds whoever practises it, and the other way round", () => {
  const pairs = [
    ["biologists", "biology"], ["cardiology", "cardiologist"], ["psychiatrist", "psychiatry"], ["economist", "economics"],
    ["photography", "photographer"], ["videographers", "videography"], ["choreographer", "choreography"],
  ];
  for (const [a, b] of pairs) {
    assert.ok(finds(a, b), `${a} finds ${b}`);
    assert.ok(finds(b, a), `${b} finds ${a}`);
  }
  assert.ok(!finds("ecology", "economics"));
  assert.ok(finds("ecology", "ecologist"));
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

test("the name of a craft finds whoever does it", () => {
  const rows: [query: string, title: string][] = [
    ["architecture", "architect"], ["baking", "baker"], ["comedy", "comedian"],
    ["who does illustration?", "illustrator"], ["someone in law", "attorney"], ["law", "lawyer"], ["litigation", "litigator"],
    ["philosophy", "philosopher"], ["poetry", "poet"], ["sculpture", "sculptor"], ["therapy", "therapist"],
  ];
  for (const [query, title] of rows) assert.ok(isFormOf(query, title), `${query} finds ${title}`);
  // And nobody whose title only starts like it.
  for (const [query, word] of [["photography", "photo"], ["law", "lawn"], ["therapy", "thermal"]]) {
    assert.ok(!finds(query, word), `${query} does not find ${word}`);
  }
  // An acting CEO is no actor.
  assert.ok(!finds("acting CEO", "actor"));
});

test("the name of a craft finds whoever does it only at the end of its phrase", () => {
  const rows: [query: string, title: string, isAsked: boolean][] = [
    ["law in Boston", "attorney", true], ["photography, Austin", "photographer", true], ["law and policy", "lawyer", true],
    // Before another word it only says of what kind that one is.
    ["law students", "attorney", false], ["law school", "legal", false], ["history teachers", "historian", false],
    ["Comedy Central", "comedian", false], ["photography studio", "photographer", false], ["photography studio", "photography", true],
    // So it does when it is joined to a word that says so, and not to one that ends the phrase itself.
    ["law and medical students", "attorney", false], ["law or business students", "attorney", false],
    ["history and philosophy students", "historian", false],
    ["law and policy in Boston", "attorney", true], ["law and/or policy", "attorney", true], ["photography or music", "photographer", true],
  ];
  for (const [query, title, isAsked] of rows) assert.equal(isFormOf(query, title), isAsked, `${query}: ${title}`);
});

test("a phrase typed in full is found under its other names, whichever of its words is typed first", () => {
  const found = (query: string, one: string) => words(query).map((w) => w.alts.includes(one));
  assert.deepEqual(found("venture capital funds", "vc"), [true, true, false]);
  assert.deepEqual(found("Machine Learning engineer", "ml"), [true, true, false]);
  assert.deepEqual(found("machine for learning", "ml"), [false, false]);
  assert.deepEqual(found("capital venture", "vc"), [false, false]);
  // Word by word on stems, since people mostly type the plural.
  assert.deepEqual(found("product managers", "pm"), [true, true]);
  assert.deepEqual(found("software engineers", "swe"), [true, true]);
  assert.deepEqual(found("managers product", "pm"), [false, false]);
  assert.deepEqual(found("product and managers", "pm"), [false, false]);
  // The word kept for a stem still carries what a later repeat of it earned.
  assert.deepEqual(found("learned machine learning", "ml"), [true, true]);
});

/** Each word with its cue: "harper:org". */
const cues = (query: string) => full(query).map((w) => (w.cue ? `${w.text}:${w.cue}` : w.text));

test("the small words before a word say what kind of thing it is", () => {
  const rows: [string, string[]][] = [
    // Somewhere people belong.
    ["anyone at Harper?", ["harper:org"]],
    ["who works for Marsh & Co", ["marsh:org"]],
    // The museum, since nobody says "the" before the verb.
    ["anyone at the Met in New York", ["met:org", "new:near", "york:near"]],
    ["who works at the Met", ["met:org"]],
    ["designers I met in Oslo", ["designers", "oslo:near"]],
    ["anyone who joined Quill recently", ["quill:org"]],
    ["companies like Quill", ["quill:org"]],
    ["people from the University of Sterling", ["university:org", "sterling:org"]],
    ["designers at Quill or Harper who like tea", ["designers", "quill:org", "harper:org", "tea"]],
    // A place, or a field.
    ["plumbers in Aston or Keswick", ["plumbers", "aston:in", "keswick:in"]],
    ["who is in insurance", ["insurance:in"]],
    ["welders in the north at Quill", ["welders", "north:in", "quill:org"]],
    // A place.
    ["bakers near Bristol", ["bakers", "bristol:near"]],
    ["bakers based in Bristol", ["bakers", "bristol:near"]],
    ["who lives in Florence and sells insurance", ["florence:near", "sells", "insurance"]],
    ["in the greater Keswick area", ["keswick:in"]],
    ["Keswick-based bakers", ["keswick:in", "bakers"]],
    ["bakers, Keswick based", ["bakers", "keswick:in"]],
    ["who moved to Boston", ["moved", "boston:near"]],
    // Which may as well be a company.
    ["who moved to Lincoln", ["moved", "lincoln:in"]],
    // Somewhere they no longer are.
    ["who used to work at Quill", ["quill:past"]],
    ["used to run design at Quill", ["run", "design", "quill:past"]],
    ["ex-Quill bakers", ["quill:past", "bakers"]],
    ["ex Quill", ["quill:past"]],
    ["former Quill designers in Keswick", ["quill:past", "designers", "keswick:in"]],
    ["people who left Morgan Reed", ["morgan:past", "reed:past"]],
    ["former employees of Quill", ["quill:past"]],
    ["formerly at Quill, now at Harper", ["quill:past", "harper:org"]],
    ["who left Harper and joined Quill", ["harper:past", "quill:org"]],
    ["ex-Harper people who joined Quill", ["harper:past", "quill:org"]],
    ["who joined Quill before?", ["quill:past"]],
    ["people who left Quill", ["quill:past"]],
    ["who was at Quill before?", ["quill:past"]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(cues(query), expected, query);
});

test("alumni of a place were once there", () => {
  const rows: [string, string[]][] = [
    ["Stripe alumni", ["stripe:alum"]],
    ["any Carnegie Mellon grads?", ["carnegie:alum", "mellon:alum"]],
    ["Quill alums in Keswick", ["quill:alum", "keswick:in"]],
    ["graduates of Tufts", ["tufts:alum"]],
    ["Harbor Network alumni", ["harbor:alum", "network:alum"]],
    ["Via alumni in Boston", ["via:alum", "boston:near"]],
    ["any good Tufts grads", ["tufts:alum"]],
    ["designers who graduated from Tufts", ["designers", "tufts:alum"]],
    ["who studied at Tufts", ["tufts:alum"]],
    // Where they studied, and not where they are.
    ["who studied in Paris", ["paris:alum"]],
    ["who went to school in Boston", ["school:alum", "boston:alum"]],
    ["Tufts grads in Boston", ["tufts:alum", "boston:near"]],
    ["she went to Brown", ["brown:alum"]],
    ["who attended Brown?", ["brown:alum"]],
    // A job, or all that was typed.
    ["alumni relations", ["alumni", "relations"]],
    ["Tufts graduate students", ["tufts", "graduate", "students"]],
    ["alumni", ["alumni"]],
    ["Bianca Grady", ["bianca", "grady"]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(cues(query), expected, query);
});

/** Names made of ordinary words, or of places. */
const NAMES = {
  people: [
    "Rita Most", "Paul Still", "Sandra Good", "Able Mensah", "June Right", "Chris Love", "Kim Best", "Paris Cole",
    "Jordan London", "Ann Need",
  ],
  employers: [
    "Via", "Even", "Just Eat", "Thing Testing", "Many Pets", "Reach Capital", "Best Buy", "Help Scout", "Harbor Network",
    "Other Half Brewing", "Expert Systems", "Position Imaging", "Among Equals", "Near Protocol", "Team Rubicon",
    "Background Press", "Boston Consulting", "Air France", "Houston Methodist", "Texas Instruments", "Used Goods Depot",
    "Former Studio", "Left Coast Ventures", "Works Progress", "New York Life",
    "Bank of America", "Associated Bank", "Bank of the West", "Chicago Community Bank", "First Republic Bank",
  ],
  schools: [
    "University of Chicago", "University of Texas", "Boston College", "Washington State", "Michigan", "Georgia Tech",
    "Paris School of Economics", "London Business School", "Texas Christian University", "New York University",
  ],
};
/** What may be said of the words of a name in each way of asking. "None" is a word nothing is said of. */
const WAYS: [names: string[], cues: string[], ways: string[]][] = [
  [NAMES.people, ["none"], ["X", "do you know X?", "introduce me to X"]],
  [NAMES.employers, ["org", "none"], [
    "who works at X", "anyone at X?", "people from X", "someone from X", "who works for X", "do you know anyone at X", "people at X in Leeds", "X employees",
  ]],
  [NAMES.employers, ["past", "none"], ["who used to work at X", "ex-X"]],
  [NAMES.employers, ["alum", "past", "none"], ["X alumni"]],
  [NAMES.schools, ["alum", "org"], [
    "who went to X", "who graduated from X", "who studied at X", "X alumni", "X grads", "graduates of X", "anyone at X?", "who went to X in Leeds",
  ]],
  // Two of them are states as well, which is what "from" most likely means.
  [NAMES.schools.filter((name) => name !== "Michigan" && name !== "Washington State"), ["org"], ["people from X", "anyone from X in Leeds"]],
];

test("every word of a name is looked for, whatever it is made of and however it is asked for", () => {
  let asked = 0;
  for (const [names, allowed, ways] of WAYS) {
    for (const name of names) {
      for (const way of ways) {
        const query = way.replace("X", name);
        // As likely about whoever left Studio.
        if (query === "Former Studio employees") continue;
        const got = words(query);
        const parts = name.toLowerCase().split(" ").filter((part) => part !== "of" && part !== "the");
        const found = parts.map((part) => got.find((w) => w.text === part));
        asked++;
        assert.ok(found.every(Boolean), `"${query}" looks for ${got.map((w) => w.text).join(", ")}`);
        const inFull = found.filter((w) => !w!.light);
        assert.ok(inFull.length > 0 || got.every((w) => w.light), `"${query}" counts none of the name in full`);
        for (const w of inFull) {
          assert.ok(allowed.includes(w!.cue ?? "none"), `"${query}" reads ${w!.text} as ${w!.cue}`);
          assert.equal(w!.share, undefined, `"${query}" counts ${w!.text} for less than the rest`);
        }
      }
    }
  }
  assert.ok(asked > 400, String(asked));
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
    ["who joined in", ["joined"]],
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
  assert.deepEqual(cues("anyone at a company in Keswick"), ["keswick:in"]);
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

const altsOf = (query: string, word = 0) => full(query)[word].alts;

test("another way of saying a word is found by the word, its stem or its singular", () => {
  const rows: [query: string, one: string][] = [
    ["CTOs", "chief technology officer"], ["reporter", "journalist"], ["reporters", "journalist"],
    ["investors", "venture capital"], ["alumni", "alum"], ["alums", "alumni"], ["tech", "technology"],
    ["VCs", "venture capital"],
  ];
  for (const [query, one] of rows) assert.ok(altsOf(query).includes(one), query);
  assert.deepEqual(altsOf("reports"), []);
  assert.deepEqual(altsOf("constructor"), []);
  // "Any new grads?" and "grad students" ask for nobody who left a school years ago.
  for (const query of ["any new grads?", "grad students"]) assert.ok(!altsOf(query).some((form) => form.startsWith("alum")), query);
});

test("jobs are found under their other names", () => {
  const rows: [query: string, word: number, some: string[]][] = [
    ["a good attorney", 0, ["lawyer", "counsel", "legal"]],
    ["physicians in Leeds", 0, ["doctor"]],
    ["anyone who's a realtor", 0, ["estate agent", "real estate"]],
    ["an estate agent", 1, ["realtor"]],
    ["coders", 0, ["software engineer", "developer"]],
    ["infosec people", 0, ["cybersecurity"]],
    ["a cop", 0, ["police"]],
    ["a sound engineer", 1, ["music producer"]],
    ["head of people ops", 1, ["human resources"]],
    ["M&A bankers", 0, ["mergers and acquisitions"]],
    ["mergers & acquisitions", 1, ["m a"]],
    ["a drummer", 0, ["drums"]],
    ["pianists", 0, ["piano"]],
  ];
  for (const [query, word, some] of rows) {
    for (const one of some) assert.ok(altsOf(query, word).includes(one), `${query}: ${one}`);
  }
});

test("what a word finds by itself, it finds in a phrase as well", () => {
  const rows = [
    ["who works at an AI company", "machine learning"], ["who is at a crypto exchange", "blockchain"],
    ["web developers", "software engineer"], ["mobile developers", "programmer"], ["who builds conversational AI", "machine learning"],
  ];
  for (const [query, form] of rows) assert.ok(full(query).some(({ alts }) => alts.includes(form)), `${query} finds ${form}`);
});

/** Where somebody is, and what anyone may be about to do: said in too many requests to stand for a need. */
test("a word of any request stands for nobody", () => {
  const rows = [
    "who did I meet in college", "who was in school with me", "who works in schools", "who is in university now",
    "who got fired last year", "who has an app", "who is on track", "who runs a company", "who works on the roadmap",
    "who is running a bakery", "somebody running late",
  ];
  for (const query of rows) assert.deepEqual(full(query).flatMap(({ who = [] }) => who), [], query);
  // Whoever wants to hire a designer looks for designers, and no recruiter.
  for (const query of ["I want to hire a designer", "designers to hire", "who can I hire", "who is hiring"]) {
    assert.deepEqual(full(query).flatMap(({ alts }) => alts).filter((form) => /recruit|headhunt|hiring/.test(form)), [], query);
  }
});

test("whoever sees to what somebody needs is looked for as well", () => {
  const whoOf = (query: string) => full(query).map(({ text, who = [] }): [string, string | undefined] => [text, who[0]]);
  const rows: [query: string, expected: [string, string | undefined][]][] = [
    ["someone for a wardrobe", [["wardrobe", "carpenter"]]],
    ["a leaking sink", [["leaking", undefined], ["sink", "plumber"]]],
    ["who can help with taxes for my small business", [["taxes", "accountant"]]],
    // What says something only together still has each of its words.
    ["who could help me raise money?", [["raise", "investor"], ["money", "investor"]]],
    ["my cat in Leeds", [["cat", "veterinarian"], ["leeds", undefined]]],
    ["someone who keeps the books", [["keeps", "bookkeeper"], ["books", "bookkeeper"]]],
    ["head of design", [["head", "director"], ["design", undefined]]],
    // One or more of it, and whoever does it.
    ["someone who takes pictures", [["takes", "photographer"], ["pictures", "photographer"]]],
    // Before another word it only says of what kind that one is.
    ["tax lawyers", [["tax", undefined], ["lawyers", undefined]]],
    ["dog walkers", [["dog", undefined], ["walkers", undefined]]],
    ["house price index", [["house", undefined], ["price", undefined], ["index", undefined]]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(whoOf(query), expected, query);
  // It is no job, so "ex" goes on being said of it.
  assert.deepEqual(cues("ex-Harbor Wine"), ["harbor:past", "wine:past"]);
  for (const [asked, who] of NEEDS) {
    for (const one of asked) {
      const words = full(one);
      assert.ok(words.some((word) => who.includes(word.who?.[0] ?? word.text)), `${one} finds ${who[0]}`);
      assert.ok(words.every((word) => word.alts.length + (word.who?.length ?? 0) <= 6), one);
    }
  }
});

test("nobody sees to a need for sharing a word with whoever does", () => {
  const rows: [query: string, title: string][] = [
    ["who likes drawing", "house painter"], ["who can repaint my kitchen", "cake decorator"],
    ["who could redecorate the hall", "cake decorator"], ["who is the VP of finance", "head chef"],
    ["someone to fix my car", "parking garage attendant"], ["my brakes are squealing", "automotive designer"],
    ["who can draw a blueprint", "architectural photographer"],
  ];
  for (const [query, title] of rows) {
    const who = words(query).flatMap((word) => word.who ?? []);
    assert.ok(who.length > 0, query);
    assert.deepEqual(who.filter((one) => ` ${title} `.includes(` ${one} `)), [], query);
  }
});

test("what is said of somebody is asked of them, and not of whoever sees to it", () => {
  const whoOf = (query: string) => words(query).flatMap((word) => word.who ?? []);
  for (const query of [
    "who is pregnant", "who had cancer", "who has allergies", "who got hacked", "who was evicted", "who has a mortgage", "someone who has a dog",
    "people who have a boat", "anyone who had an eviction", "who has a green card", "who had brain surgery",
    "who's pregnant", "who has kids and a dog", "who in my network has a boat", "is anyone pregnant", "who got a new mortgage",
    "who is fishing for compliments", "who's hiking to the lake",
  ]) assert.deepEqual(whoOf(query), [], query);
  for (const query of [
    // Something else is said of them, or nothing is.
    "who has experience with taxes", "who is good with cars", "who can help with my mortgage", "my dog is ill", "someone for my dog", "who knows insurance",
    // These say who somebody is.
    "who is a bookworm", "who is sporty", "who is Dutch", "who is the head of design", "who has their own business", "who is a bean counter", "who is our IT guy",
    // It is there for others, or comes from them.
    "who has funding for startups", "who got me a mortgage", "who has tax and payroll experience", "who has web design skills",
  ]) assert.ok(whoOf(query).length > 0, query);
  // The people of a place are no more than that.
  assert.deepEqual(whoOf("who has German skills"), []);
});

test("who has a need asks for no one who sees to it, and who knows about it does", () => {
  const needs = NEEDS.flatMap(([asked, , describes]) => (describes ? [] : asked.filter((one) => !one.includes(" "))));
  const wordings: [asksForThem: boolean, queries: string[]][] = [
    [true, [
      "who has X experience", "who has X expertise", "who has X knowledge", "who has X skills", "who has an X background", "who is an X expert", "who's an X expert",
      "who has clients in X", "who has experience with X", "who is good with X", "who is into X", "who's in X", "does anyone have X experience", "who is an X professional",
      "who has an X company", "who is our X person", "my son has X, who could help", "who has been working in X", "who has X advice", "someone for X",
    ]],
    [false, [
      "who is X", "who's X", "who was X", "who has a X", "who's got a X", "who got a X", "who has been X", "who else has a X", "who has two Xs", "does anyone have a X",
      "does anybody have a X", "does somebody have a X", "someone who has a X", "someone that has a X", "people who had X", "who has had X", "who here has a X", "who owns a X",
    ]],
  ];
  for (const [asksForThem, queries] of wordings) {
    for (const query of queries) {
      const wrong = needs.filter((need) => words(query.replace("X", need)).some(({ text, who }) => (text === need || text === `${need}s`) && who?.length) !== asksForThem);
      // "In bouldering" is in Boulder to us.
      assert.ok(wrong.length <= 1, `${query}: ${wrong.join(", ")}`);
    }
  }
});

test("a word meant in another sense stands for nobody who sees to it", () => {
  const rows = [
    // Said of something else
    "whose brain can I pick", "who can I tap for advice", "who knows it by heart", "who leaked the story", "who has skin in the game",
    "who works on smart glasses", "who knows web sockets", "who can export the data", "who wrote a software package",
    "who has an investment thesis", "who can crop a photo", "who can clean my data", "who can map out our strategy", "who can hedge",
    "my laptop caught a virus", "who negotiates a contract", "who can assemble my team", "who wrote the browser extension", "Sue",
    // Asked of whoever was there, or whom it is about
    "who was on the trip to Oslo", "who did I meet at the gala", "who came to my wedding", "who went to the conference",
    "who was on holiday with me", "who is on parental leave", "who was hit by a layoff", "who has kids", "who is married",
  ];
  const ofTrade = new Set(["brain", "tap", "heart", "leaked", "skin", "glasses", "sockets", "export", "package", "thesis", "crop", "clean",
    "map", "hedge", "virus", "contract", "assemble", "extension", "sue", "trip", "gala", "wedding", "conference", "holiday", "parental",
    "leave", "layoff", "kids", "married"]);
  for (const query of rows) {
    const found = full(query).filter(({ text }) => ofTrade.has(text));
    assert.ok(found.length && found.every(({ who }) => !who), `${query}: ${JSON.stringify(found.map(({ text, who }) => [text, who]))}`);
  }
  // Said in full they still do.
  for (const query of ["plan a trip", "write my will", "a visa", "brain surgery", "review a contract", "locked out of my flat", "help planning a wedding"]) {
    assert.ok(full(query).some(({ who }) => who), query);
  }
});

test("other ways of saying a word are not what people have for other reasons", () => {
  const formsOf = (query: string) => words(query).flatMap(({ alts, who = [] }) => [...alts, ...who]);
  const rows: [query: string, never: string[]][] = [
    // Many stayed or met there, or watch it.
    ["hotel chain", ["hilton", "marriott", "hyatt"]], ["streaming", ["netflix", "spotify"]], ["airline", ["lufthansa"]],
    // Another firm of that name
    ["beer", ["homebrew"]], ["art school", ["parsons"]], ["business school", ["kellogg"]], ["grocery store", ["walmart", "whole foods"]],
    // Said in anybody's notes
    ["fitness", ["gym"]], ["community manager", ["social media"]], ["lending", ["credit"]], ["relative", ["aunt", "uncle", "cousin"]],
    ["shrink", ["counselor"]], ["bloggers", ["blog"]], ["data protection", ["privacy"]], ["freight", ["shipping"]],
  ];
  for (const [query, never] of rows) {
    const forms = formsOf(query);
    assert.deepEqual(never.filter((form) => forms.includes(form)), [], query);
  }
});

test("a place to work or to be near stands for nobody who sees to it", () => {
  const whoOf = (query: string) => full(query).flatMap(({ who = [] }) => who);
  for (const query of ["who works at Visa", "ex-Visa", "who used to work at Loft", "Flower alumni", "at Shark or Wine", "near Covent Garden", "who left Boat"]) {
    assert.deepEqual(whoOf(query), [], query);
  }
  for (const query of ["who works in insurance", "who works with flowers", "someone for my garden"]) assert.ok(whoOf(query).length, query);
});

test("a word one letter off a known one may be that word", () => {
  const alikes = (query: string) => words(query).map(({ alike }) => alike);
  const rows: [query: string, expected: string | undefined][] = [
    ["acountant", "accountant"], // missing
    ["enginneer", "engineer"], // too many
    ["accountent", "accountant"], // wrong
    ["desinger", "designer"], // changed about
    ["proffesor", "professor"], // Doubled letters are often the wrong ones.
    ["cincinatti", "cincinnati"],
    ["juliard", "juilliard"],
    ["portugese", "portuguese"],
    ["minniapolis", "minneapolis"],
    // What we know is no slip, nor is a short word, which is one letter off many others.
    ["accountants", undefined],
    ["lawer", undefined],
    // What is found by its start already.
    ["investers", undefined],
    ["printing", undefined],
    ...["beekeeper", "cartoon", "deliveroo", "hearing", "hiring", "hurting", "meditation", "patient"].map((right): [string, undefined] => [right, undefined]),
    ["hiknig", "hiking"],
    // Names one letter off a word we know, which is still known, and still mended.
    ...["boeing", "stanford", "lockheed", "boxing", "stamford", "locked"].map((right): [string, undefined] => [right, undefined]),
    ["boxnig", "boxing"],
    ["stamfrod", "stamford"],
    ["lcoked", "locked"],
    ["bookeepers", "bookkeeper"],
    ["Taylor", undefined],
    ["zymurgist", undefined],
  ];
  const askAll = () => {
    for (const [query, expected] of rows) assert.deepEqual(alikes(query), [expected], query);
    assert.deepEqual(alikes("an acountant in philidelphia"), ["accountant", "philadelphia"]);
  };
  askAll();
  askAll();
  // More than are remembered.
  for (let i = 0; i < 2_100; i++) alikes(`someword${i}`);
  askAll();
});

test("the people of a place are looked for by the place", () => {
  const whoOf = (query: string) => full(query).map(({ text, who = [] }): [string, string | undefined] => [text, who[0]]);
  const rows: [query: string, expected: [string, string | undefined][]][] = [
    ["any Germans", [["germans", "germany"]]],
    ["who is Swedish", [["swedish", "sweden"]]],
    ["who speaks Portuguese", [["portuguese", "portugal"]]],
    ["bakers who are Texans", [["bakers", undefined], ["texans", "texas"]]],
    // What it describes is asked for.
    ["French teachers", [["french", undefined], ["teachers", undefined]]],
    ["German engineers", [["german", undefined], ["engineers", undefined]]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(whoOf(query), expected, query);
  for (const [asked, place] of PEOPLE_OF) {
    for (const one of asked) assert.equal(full(one).at(-1)?.who?.[0], place, one);
  }
  // And none of them stands in the way of a place.
  for (const place of Object.keys(PLACES_IN)) assert.ok(!full(`bakers in ${place}`).some(({ who }) => who), place);
});

test("a place counts as one word however many its name has", () => {
  const shares = (query: string) => words(query).map((w) => Number((w.share ?? 1).toFixed(2)));
  const rows: [query: string, expected: number[]][] = [
    ["welders in San Francisco", [1, 0.5, 0.5]],
    ["a florist in Salt Lake City", [1, 0.33, 0.33, 0.33]],
    ["New York florists", [0.5, 0.5, 1]],
    ["anyone from the Bay Area?", [0.5, 0.5]],
    ["welders in Oslo", [1, 1]],
    // Each word of a job says something: an office manager is something like a product manager.
    ["product managers in New York", [1, 1, 0.5, 0.5]],
    ["private equity lawyers", [1, 1, 1]],
    // Two words we know nothing of may be two things, and a company is not the place in its name.
    ["Harper Quill bakers", [1, 1, 1]],
    ["anyone at New York Life", [1, 1, 1]],
    ["New York Times reporters", [1, 1, 1, 1]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(shares(query), expected, query);
});

test("a longer name is not read as the shorter one inside it", () => {
  // Nobody who asks for these means a programmer, a police officer or anyone in finance.
  assert.ok(!altsOf("real estate developer", 2).includes("programmer"));
  assert.ok(altsOf("real estate developer", 2).includes("property developer"));
  assert.ok(!altsOf("private detective", 1).includes("police"));
  assert.ok(altsOf("private detective", 1).includes("private investigator"));
  assert.deepEqual(cues("New York Times reporters"), ["new", "york", "times", "reporters"]);
  assert.ok(!altsOf("New York Times reporters").includes("nyc"));
  assert.ok(!altsOf("a physical therapist", 1).includes("counselor"));
  assert.ok(altsOf("a physical therapist", 1).includes("physiotherapist"));
});

test("someone who does a thing is whoever has the job of doing it", () => {
  const rows: [query: string, word: number, one: string][] = [
    ["someone who manages products", 0, "pm"],
    ["who drives trucks", 1, "trucker"],
    ["anyone who drives a taxi", 0, "chauffeur"],
    ["somebody developing software", 0, "programmer"],
    ["who designs interiors", 0, "interior decorator"],
  ];
  for (const [query, word, one] of rows) assert.ok(altsOf(query, word).includes(one), query);
  assert.deepEqual(altsOf("managers product"), []);
  assert.deepEqual(altsOf("agents and trucks"), []);
});

test("a wider place is found by the places in it, and by its other names", () => {
  const rows: [query: string, one: string][] = [
    ["designers in Texas", "austin"], ["designers in Germany", "berlin"], ["designers in Scandinavia", "oslo"],
    ["designers in NYC", "new york"], ["designers in the UK", "london"], ["designers in the U.S.", "united states"],
    ["designers in Southern California", "san diego"], ["designers in Silicon Valley", "palo alto"],
  ];
  for (const [query, one] of rows) assert.ok(altsOf(query, 1).includes(one), query);
  // Many are written with their accents.
  assert.ok(altsOf("designers in Zurich", 1).includes("zürich"));
  assert.ok(altsOf("designers in São Paulo", 1).includes("sao paulo"));
  // Whoever names the city does not mean the rest of the country.
  assert.deepEqual(altsOf("designers in Berlin", 1), []);
  assert.ok(!altsOf("designers in Los Angeles", 1).includes("la"), "La Jolla, La Paz");
  assert.ok(altsOf("designers in Los Angeles", 1).includes("santa monica"));
  assert.ok(!altsOf("designers in America", 1).includes("us"), "\"joined us for lunch\"");
  assert.ok(altsOf("designers in America", 1).includes("usa"));
});

test("a state written short is looked for after a town or a word like \"in\", and its letters as before", () => {
  const word = (query: string, short: string) => words(query).find(({ text }) => text === short)!;
  const guessed: [query: string, short: string, one: string][] = [
    ["who lives in ca", "ca", "california"], ["teachers in WA", "wa", "seattle"], ["people from OH", "oh", "columbus"],
    ["people in Texas or CO", "co", "colorado"], ["who lives in MD and VA", "va", "virginia"],
    ["Boston MA", "ma", "massachusetts"], ["Vancouver BC", "bc", "british columbia"], ["London PA", "pa", "pennsylvania"],
    // Before a comma one word that we do not know may be a town.
    ["cambridge, ma", "ma", "massachusetts"], ["people in Columbus, OH", "oh", "ohio"], ["clerks in Wilmington, NC", "nc", "north carolina"],
    // These four are states wherever they stand, and after a town they only say where it is.
    ["Austin, TX", "tx", "texas"], ["Buffalo NY", "ny", "new york"], ["Princeton, NJ", "nj", "new jersey"],
    // A degree the first time.
    ["an MA in MA", "ma", "massachusetts"],
  ];
  for (const [query, short, one] of guessed) {
    const { alts, guessed: isGuess } = word(query, short);
    assert.ok(alts.includes(one) && isGuess, `${query}: ${alts} ${isGuess}`);
  }
  const sure: [query: string, short: string, one: string][] = [
    ["anyone in NY?", "ny", "new york"], ["bakers from TX", "tx", "austin"], ["people in upstate NY", "ny", "new york"],
    ["NY lawyers", "ny", "new york"], ["nj", "nj", "new jersey"], ["FL realtors", "fl", "florida"], ["nurses, NY", "ny", "new york"],
  ];
  for (const [query, short, one] of sure) {
    const { alts, guessed: isGuess } = word(query, short);
    assert.ok(alts.includes(one) && !isGuess, `${query}: ${alts} ${isGuess}`);
  }
  // An accountant, an assistant, veterans, a doctor, a school for assistants, loans for veterans, a degree after a name.
  for (const [query, short] of [
    ["a CA for my taxes", "ca"], ["a PA to a CEO", "pa"], ["VA benefits", "va"], ["who is an MD", "md"],
    ["anyone from the VA", "va"], ["who is in PA school", "pa"], ["someone in VA loans", "va"],
    ["Sarah Chen, PA", "pa"], ["Laura Kim, MD", "md"], ["designers, CA", "ca"],
  ]) {
    assert.deepEqual(word(query, short).alts, [], query);
  }
  // Nothing is said of the letters that would not be said of any others there.
  for (const query of ["anyone in IA", "people from IA", "people in Boston, IA", "people from Cambridge, IA", "London IA"]) {
    assert.deepEqual(cues(query), cues(query.replace("IA", "XQ")).map((cue) => cue.replace("xq", "ia")), query);
  }
  assert.deepEqual(cues("anyone in NY"), ["ny:near"]);
  assert.deepEqual(word("anyone in constructor", "constructor").alts, []);
  assert.deepEqual(cues("people from PA Consulting"), ["pa:org", "consulting:org"]);
});

test("\"in\" says a place where the word is one we know, and leaves a field alone", () => {
  assert.deepEqual(cues("anyone in Texas"), ["texas:near"]);
  assert.deepEqual(cues("anyone in New York"), ["new:near", "york:near"]);
  assert.deepEqual(cues("London-based bakers"), ["london:near", "bakers"]);
  assert.deepEqual(cues("anyone in law"), ["law:in"]);
  assert.deepEqual(cues("anyone in real estate"), ["real:in", "estate:in"]);
  // Nobody is "at" a country or "from" a company there, but "at" one named after it they are.
  assert.deepEqual(cues("anyone from Germany"), ["germany:near"]);
  // A school may be called after its place, so nothing about "went to" makes that school worth less.
  assert.deepEqual(cues("who went to Lisbon"), ["lisbon:alum"]);
  assert.deepEqual(cues("who graduated from Michigan"), ["michigan:alum"]);
  assert.ok(altsOf("who went to Texas").includes("austin"));
  // Unless it only starts the name of one.
  assert.deepEqual(cues("friends from Durham University"), ["friends", "durham:org", "university:org"]);
  assert.deepEqual(cues("people from Boston Consulting"), ["boston:org", "consulting:org"]);
  assert.deepEqual(cues("who went to Georgia State"), ["georgia:alum", "state:alum"]);
  assert.deepEqual(cues("people from New York who paint"), ["new:near", "york:near", "paint"]);
  // Or ends it.
  assert.deepEqual(cues("people from the University of Texas"), ["university:org", "texas:org"]);
  assert.deepEqual(cues("people from Bank of America"), ["bank:org", "america:org"]);
  assert.deepEqual(cues("someone from Air France"), ["air:org", "france:org"]);
  assert.deepEqual(cues("people from Quill or Boston"), ["quill:org", "boston:near"]);
  // An area is still a place, and a team there is not.
  assert.deepEqual(cues("people from the Oslo area"), ["oslo:near"]);
  assert.deepEqual(cues("anyone from the New York area?"), ["new:near", "york:near"]);
  assert.deepEqual(cues("someone from Boston Area Transit"), ["boston:org", "area:org", "transit:org"]);
  assert.deepEqual(cues("people from the Berlin team"), ["berlin:org"]);
  assert.ok(altsOf("someone from sunny Texas", 1).includes("austin"));
  assert.deepEqual(cues("anyone at Texas Instruments"), ["texas:org", "instruments:org"]);
  assert.deepEqual(altsOf("anyone at Bank of America", 1), []);
  assert.deepEqual(altsOf("used to work at Texas Instruments"), []);
  // Nothing tells Air Canada from Google Canada, whose people may be in Toronto.
  assert.ok(altsOf("who works for Google Canada", 1).includes("toronto"));
  assert.deepEqual(cues("anyone at NYU"), ["nyu:org"]);
  assert.ok(altsOf("anyone at NYU").includes("new york university"));
});

test("whatever a cue takes away, it takes from a word that is settled", () => {
  /** With a "?" after what is only a guess, and a "!" after a place that is surely part of a name. */
  const settled = (query: string) =>
    full(query).map((w) => (w.cue ? `${w.text}:${w.cue}${w.unsure ? "?" : w.inName ? "!" : ""}` : w.text));
  const rows: [query: string, expected: string[]][] = [
    // The first word after "ex-", "former", "left" and "at" is the name. What follows may be anything.
    ["ex-Quill security people", ["quill:past", "security:past?"]],
    ["ex-Goldman Sachs", ["goldman:past", "sachs:past?"]],
    ["ex-Via Boston", ["via:past", "boston:past?"]],
    ["ex-Quill Sarah", ["quill:past", "sarah:past?"]],
    ["former Quill coaches in Leeds", ["quill:past", "coaches:past?", "leeds:near"]],
    ["former head of security", ["head:past", "security:past?"]],
    ["who left Morgan Reed", ["morgan:past", "reed:past?"]],
    ["who works at Quill Boston", ["quill:org", "boston:org?"]],
    ["used to work at Quill security", ["quill:past", "security:past?"]],
    // A general word may be all of the name, as Via is.
    ["former Via security people", ["security:past?"]],
    // Words that are one place are read alike.
    ["used to work at New York Life", ["new:past!", "york:past!", "life:past?"]],
    // What comes after "or" is another of the same, read as the first one is.
    ["who used to work at Quill or Harper", ["quill:past", "harper:past"]],
    ["anyone at Quill or Harper", ["quill:org", "harper:org"]],
    ["who works at Google or Google Ventures", ["google:org", "ventures:org?"]],
    ["who left Google or Google Ventures", ["google:past", "ventures:past?"]],
    ["who went to Harvard or Michigan State", ["harvard:alum?", "michigan:alum!", "state:alum?"]],
    ["who works at Google or Boston Scientific", ["google:org", "boston:org!", "scientific:org?"]],
    ["who studied at Quill or Texas", ["quill:alum", "texas:alum"]],
    ["people near Keswick or Harper", ["keswick:near", "harper:near"]],
    ["people from Quill or Boston Scientific", ["quill:org?", "boston:org?", "scientific:org?"]],
    ["anyone in Boston or Chicago", ["boston:near", "chicago:near"]],
    ["who used to work at Google and/or Quill", ["google:past", "quill:past"]],
    ["anyone at Google and/or Boston Scientific", ["google:org", "boston:org!", "scientific:org?"]],
    ["people near Keswick and/or Harper", ["keswick:near", "harper:near"]],
    // A town after "and" is another one to live in. Anything else there may be what they do.
    ["people in Boston and Chicago", ["boston:near", "chicago:near"]],
    ["people from Texas and New York", ["texas:near", "new:near", "york:near"]],
    ["who lives near Paris and sells insurance", ["paris:near", "sells", "insurance"]],
    ["people from Boston and Chicago", ["boston:near", "chicago:near"]],
    ["people from Boston and Texas Instruments", ["boston:near", "texas", "instruments"]],
    // After "and" a word may as well be what they do now.
    ["who left Google and teaches yoga", ["google:past", "teaches:past?", "yoga:past?"]],
    ["who used to work at Google and invests", ["google:past", "invests:past?"]],
    // A place we know, or a word typed before, is another of the same there too.
    ["people at Google and Boston Scientific", ["google:org", "boston:org!", "scientific:org?"]],
    ["ex-Quill and Boston", ["quill:past", "boston:past"]],
    ["people from Quill and Boston", ["quill:org?", "boston:near"]],
    ["who left Google and Google Ventures", ["google:past", "ventures:past?"]],
    // The same word twice is what the small word was said of, however the two are joined.
    ["who works at Johnson and Johnson", ["johnson:org"]],
    ["who works at Johnson & Johnson", ["johnson:org"]],
    ["ex-Johnson and Johnson", ["johnson:past"]],
    ["former Johnson & Johnson employees", ["johnson:past"]],
    ["people from Quill, at Quill", ["quill:org"]],
    // The place an organization is named after, where that is what was asked for.
    ["who works at Boston Scientific", ["boston:org!", "scientific:org?"]],
    ["anyone at Bank of America", ["bank:org", "america:org!"]],
    ["Bank of New York alumni", ["bank:alum?", "new:alum!", "york:alum!"]],
    ["people from the University of Texas at Austin", ["university:org?", "texas:org!", "austin:org"]],
    ["Boston College alumni", ["boston:alum!", "college:alum?"]],
    // And where it may be just the place.
    ["people from Austin, TX", ["austin:near", "tx:near"]],
    ["people from Cambridge, MA", ["cambridge:org?", "ma:org?"]],
    ["people from the Boston suburbs", ["boston:org?", "suburbs:org?"]],
    ["people from the south of France", ["south:org?", "france:org?"]],
    ["people from Bank of America", ["bank:org?", "america:org?"]],
    ["Google London employees", ["google:org?", "london:org?"]],
    ["Texas employees", ["texas:org?"]],
    // One word before "alumni" is a school, as after "went to", whatever else has that name.
    ["Michigan alumni", ["michigan:alum"]],
    ["any Michigan alums?", ["michigan:alum"]],
    ["Texas grads", ["texas:alum"]],
    // A place we know after "from" and "in" is one, and so is anything after "near" and "lives in".
    ["people from Boston", ["boston:near"]],
    ["people in Boston sales", ["boston:near", "sales:in?"]],
    ["bakers near Keswick", ["bakers", "keswick:near"]],
    ["who lives in Keswick", ["keswick:near"]],
    // Nobody who went to a town is said to live there, but it may be an event, and how we met.
    ["who went to Lisbon", ["lisbon:alum"]],
    ["who went to Web Summit", ["web:alum?", "summit:alum?"]],
    ["who went to Michigan State", ["michigan:alum!", "state:alum?"]],
    ["who moved to Quill", ["moved", "quill:in?"]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(settled(query), expected, query);
  // A guess leaves a place its other names.
  assert.ok(altsOf("ex-Quill Texas", 1).includes("austin"));
  assert.ok(altsOf("Texas employees").includes("austin"));
  // It is nobody's name there, as the first word is not: "ex-Quill and Sarah" is typed by no one.
  assert.equal(full("who left Google and teaches").at(-1)!.inName, true);
  // And a school is nowhere else: nobody is a Michigan alum for living in Detroit.
  assert.deepEqual(altsOf("Michigan alumni"), []);
  // Read two ways in one request, a word is read neither way.
  assert.deepEqual(settled("ex-Quill Harper, now at Harper"), ["quill:past", "harper"]);
  assert.deepEqual(settled("anyone at Boston Scientific in Boston"), ["boston", "scientific:org?"]);
});

test("\"ex\" and \"former\" reach over a whole name, and no further than the job after it", () => {
  const rows: [query: string, expected: string[]][] = [
    ["ex-Goldman Sachs bankers", ["goldman:past", "sachs:past", "bankers"]],
    // The name of a craft starts many a firm's, and is a job by itself or before one.
    ["ex-Comedy Central", ["comedy:past", "central:past"]],
    ["former Comedy Central writers", ["comedy:past", "central:past", "writers"]],
    ["ex-Quill Poetry Foundation", ["quill:past", "poetry:past", "foundation:past"]],
    ["former law professor", ["former", "law", "professor"]],
    ["ex-Quill law professors", ["quill:past", "law", "professors"]],
    ["ex-Goldman Sachs", ["goldman:past", "sachs:past"]],
    ["former Morgan Stanley analysts in London", ["morgan:past", "stanley:past", "analysts", "london:near"]],
    ["ex-Via designers", ["via:past", "designers"]],
    ["former Via designers", ["designers"]],
    ["ex-Just Eat designers", ["just:past", "eat:past", "designers"]],
    ["ex-Bank of America tellers", ["bank:past", "america:past", "tellers"]],
    ["former Bank of New York bakers", ["bank:past", "new:past", "york:past", "bakers"]],
    ["ex-Air France pilots", ["air:past", "france:past", "pilots"]],
    ["ex-Quill and Reed bakers", ["quill:past", "reed:past", "bakers"]],
    ["ex-Quill now at Harper", ["quill:past", "harper:org"]],
    ["ex-Goldman Sachs employees in London", ["goldman:past", "sachs:past", "london:near"]],
    ["ex-Via employees in London", ["via:past", "london:near"]],
    ["former students of Tufts", ["students:past", "tufts:past"]],
    ["who previously worked in London", ["london"]],
    ["formerly at Goldman Sachs", ["goldman:past", "sachs:past"]],
  ];
  for (const [query, expected] of rows) assert.deepEqual(cues(query), expected, query);
});

test("a place beside another is a place, unless some other word makes one name of them", () => {
  const places: [query: string, expected: string[]][] = [
    ["people from Austin, Texas", ["austin", "texas"]],
    ["people from San Diego, California", ["san", "diego", "california"]],
    ["someone from London, England", ["london", "england"]],
    ["people from Austin, Texas, United States", ["austin", "texas", "united", "states"]],
    ["anyone from the Austin, Texas area?", ["austin", "texas"]],
    // Which part of it belongs to the place.
    ["people from upstate New York", ["upstate", "new", "york"]],
    ["someone from northern Italy", ["northern", "italy"]],
    ["people from central London", ["central", "london"]],
    ["people from inner west London", ["inner", "west", "london"]],
    ["people in South Korea", ["south", "korea"]],
  ];
  for (const [query, expected] of places) {
    assert.deepEqual(cues(query), expected.map((text) => `${text}:near`), query);
  }
  const names: [query: string, expected: string[]][] = [
    ["people from the University of California, Berkeley", ["university", "california", "berkeley"]],
    ["people from the University of Houston, Texas", ["university", "houston", "texas"]],
    ["people from the University of Texas at Austin", ["university", "texas", "austin"]],
    ["people from Bank of New York", ["bank", "new", "york"]],
    ["people from the University of Northern Iowa", ["university", "northern", "iowa"]],
    ["someone from Northern Ireland Water", ["northern", "ireland", "water"]],
    ["people from Austin, Texas Instruments", ["austin", "texas", "instruments"]],
    ["someone from Northern Trust", ["northern", "trust"]],
    ["who works at Western Digital", ["western", "digital"]],
    ["who works at Greater Giving", ["greater", "giving"]],
  ];
  for (const [query, expected] of names) assert.deepEqual(cues(query), expected.map((text) => `${text}:org`), query);
  // "Greater Boston" is Boston, and no part of it.
  for (const query of ["anyone in greater Boston", "someone from greater Boston", "anyone from the greater Keswick area"]) {
    assert.ok(lightOnes(query).includes("greater"), query);
  }
});

test("the jobs of somebody else each have a word of somebody who sees to a need, and more", () => {
  const seeTo = [...new Set(NEEDS.flatMap(([, who]) => who))];
  assert.equal(new Set(SOMEBODY_ELSES_JOB).size, SOMEBODY_ELSES_JOB.length);
  for (const job of SOMEBODY_ELSES_JOB) {
    assert.match(job, /^[a-z]+(?: [a-z]+)+$/);
    assert.ok(seeTo.some((one) => partOfOtherJobs(one).includes(job)), job);
    // Said out whole it is their job all the same.
    assert.ok(!partOfOtherJobs(job).includes(job), job);
  }
});

test("the vocabulary is plain words, and no word has more than six other forms", () => {
  const lists = [...SAME_WORK, ...SAME_PLACE, ...[WIDER_WORK, PLACES_IN].flatMap((wider) => Object.entries(wider).map(([key, forms]) => [key, ...forms]))];
  for (const list of [...lists, ...SAME_ROOT]) {
    assert.ok(list.length > 1, list.join());
    assert.equal(new Set(list).size, list.length, list.join());
    for (const form of list) {
      assert.match(form, /^\p{L}[\p{L}0-9]*( [\p{L}0-9]+)*$/u, list.join());
      assert.equal(form, form.normalize("NFC").toLowerCase(), list.join());
    }
  }
  for (const form of NEEDS.flatMap(([asked, who]) => [...asked, ...who])) {
    assert.match(form, /^\p{L}[\p{L}0-9]*( [\p{L}0-9]+)*$/u, form);
    assert.equal(form, form.normalize("NFC").toLowerCase());
  }
  for (const [asked, who] of NEEDS) assert.ok(new Set(who).size === who.length && who.length <= 6, asked.join());
  for (const term of new Set(lists.map(([key]) => key).concat([...SAME_WORK, ...SAME_PLACE].flat()))) {
    const forms = otherForms(term);
    assert.ok(forms.length > 0, `${term} finds nothing else`);
    assert.ok(forms.length <= 6, `${term}: ${forms.join(", ")}`);
    assert.ok(!forms.includes(term), term);
  }
  // With its own endings as well.
  const typed = [...SAME_WORK, ...SAME_ROOT, ...SAME_PLACE, ...Object.keys(WIDER_WORK).map((key) => [key])].flat();
  for (const query of typed) {
    for (const word of words(query)) {
      assert.ok(word.alts.length <= 6, `${query}, ${word.text}: ${word.alts.join(", ")}`);
      assert.ok(!word.alts.includes(word.text), query);
    }
  }
});

test("a word typed several times still has at most six other forms, from each of its uses", () => {
  const states = words("New Mexico, New Jersey, New England or New York");
  assert.deepEqual(states.map((w) => w.text), ["new", "mexico", "jersey", "england", "york"]);
  assert.ok(states.every((w) => w.alts.length <= 6), states.map((w) => w.alts.length).join());
  const formsOf = (query: string) => words(query)[0].alts;
  for (const place of ["New Mexico", "New Jersey", "New England", "New York"]) {
    assert.ok(formsOf(place).some((form) => states[0].alts.includes(form)), `"new" still has a form of ${place}`);
    // The other word of its name has them all.
    const other = states.find((w) => w.text === place.split(" ")[1].toLowerCase())!;
    assert.deepEqual(other.alts, words(place)[1].alts, place);
  }
});

test("a school is not the place that has its name", () => {
  assert.deepEqual(altsOf("Ivy League grads").filter((form) => ["columbia", "princeton", "cornell", "dartmouth"].includes(form)), []);
  assert.ok(altsOf("Ivy League grads").includes("columbia university"));
  assert.ok(altsOf("Ivy League grads").includes("yale"));
  assert.ok(!altsOf("Oxbridge grads").includes("cambridge"));
  assert.ok(altsOf("Oxbridge grads").includes("university of cambridge"));
});

test("only the start of a very long text is read", () => {
  assert.deepEqual(texts(`${"who ".repeat(200)}bakes`), ["bakes"]);
  assert.deepEqual(texts(`gardening ${"who ".repeat(300)}bakes`), ["gardening"]);
  assert.deepEqual(texts("Quill, ".repeat(20_000)), ["quill"]);
  // One word without an end is cut like the rest.
  for (const unit of ["a&", "x.y.", "gardening"]) {
    const long = unit.repeat(20_000);
    assert.deepEqual(parseSearchRequest(long), parseSearchRequest(long.slice(0, 1000)), unit);
  }
});

test("a long text is cut only at the word the limit falls in", () => {
  /** The limit falls after the first `inside` characters of `end`. */
  const across = (end: string, inside: number) => "gardening".padEnd(1000 - inside) + end;
  assert.deepEqual(texts(across(" bakes", 3)), ["gardening"]);
  assert.deepEqual(texts(across(" bakes well", 6)), ["gardening", "bakes"]);
  assert.deepEqual(texts(across(" bakes, sews", 6)), ["gardening", "bakes"]);
  assert.deepEqual(texts(across(" Name.com", 6)), ["gardening"]);
  // An accent or a letter in two halves is part of the word too.
  assert.deepEqual(texts(across(" cafe\u0301", 5)), ["gardening"]);
  assert.deepEqual(texts(across(" ab\u{1D49C}", 4)), ["gardening"]);

  // Text without spaces is read up to the limit, whatever comes before it.
  const chinese = "认识在北京工作的律师吗，最好懂知识产权，也可以是会计，";
  const words = texts(chinese);
  assert.equal(words.length, 3);
  for (const start of ["", "\n", "你好 "]) {
    assert.deepEqual(texts(start + chinese.repeat(45)), [...texts(start), ...words], JSON.stringify(start));
  }
  assert.deepEqual(texts(` ${"baker,lawyer,nurse,".repeat(60)}`), ["baker", "lawyer", "nurse"]);
  assert.deepEqual(texts(`你好 ${"知".repeat(1200)}`), ["你好", "知".repeat(997)]);
  // And it is never cut to nothing.
  assert.deepEqual(texts(across("bakes", 3)), ["gardening"]);
  assert.deepEqual(texts(`${" ".repeat(997)}bakes`), ["bak"]);
  assert.equal(texts(`\n${"gardening".repeat(200)}`).length, 1);
});

test("a company called Work & Co is nobody's co-worker", () => {
  for (const query of ["who works at Work & Co", "Work & Co", "Work & Co alumni"]) {
    for (const word of words(query)) assert.ok(!word.alts.includes("colleague"), query);
  }
  assert.ok(altsOf("a co-worker", 0).includes("colleague"));
  assert.ok(altsOf("who drives trucks", 1).includes("trucker"));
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
