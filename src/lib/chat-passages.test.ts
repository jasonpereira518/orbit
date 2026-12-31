import assert from "node:assert/strict";
import { test } from "node:test";
import { claimsFor, createEvidenceLedger } from "./chat-evidence";
import { openPassages, pinPassages, readPassages } from "./chat-passages";

const NOTES =
  "Met at the climate dinner. We mostly talked about hiring.\n\nShe offered to introduce me to Priya at Stripe once the demo is ready. Follow up in May.";
const OFFER = "She offered to introduce me to Priya at Stripe once the demo is ready.";
const filler = (n: number) => Array.from({ length: n }, (_, i) => `Line ${i} is about the weather.`).join(" ");

test("the ledger remembers every cut of one source it was shown, under one id", () => {
  const ledger = createEvidenceLedger();
  const source = { kind: "interaction", sourceId: "i1", contactId: "c1", date: null } as const;
  const id = ledger.mint(source, { text: "Met at the climate dinner." });
  assert.equal(ledger.mint(source, { text: OFFER }), id);
  ledger.mint(source, { text: OFFER });
  assert.deepEqual(ledger.shown(id), [{ text: "Met at the climate dinner." }, { text: OFFER }]);
});

test("the sentence a citation backs is the one that carries its marker", () => {
  const answer = "Ada runs hiring [e1]. She offered an intro to Priya. [e2] Ask her in May [e1][e3].\n- Bo is away [e4]";
  assert.deepEqual(claimsFor(answer, "e2"), ["She offered an intro to Priya."]);
  assert.deepEqual(claimsFor(answer, "e1"), ["Ada runs hiring.", "Ask her in May."]);
  assert.deepEqual(claimsFor(answer, "e4"), ["- Bo is away"]);
  assert.deepEqual(claimsFor(answer, "e9"), []);
});

test("an unedited note opens at the words that were shown, not at its start", () => {
  const pinned = pinPassages({ notes: NOTES }, [OFFER], []);
  assert.deepEqual(readPassages({ notes: NOTES }, pinned), { text: `… ${OFFER} …`, change: null });
});

test("nothing that is stored contains the note's words", () => {
  const stored = JSON.stringify(pinPassages({ notes: NOTES }, [OFFER], []));
  for (const word of ["Priya", "Stripe", "introduce", "demo"]) assert.ok(!stored.includes(word), word);
});

test("a search excerpt is found without its date line and without the gap between its two parts", () => {
  const shown = "2026-05-01 · Coffee · Ada Lovelace\nMet at the climate dinner. ... Follow up in May.";
  const pinned = pinPassages({ notes: NOTES }, [shown], []);
  assert.equal(readPassages({ notes: NOTES }, pinned)?.text, "Met at the climate dinner. … Follow up in May.");
});

test("a note edited around the passage still opens it, and says the note was edited", () => {
  const pinned = pinPassages({ notes: NOTES }, [OFFER], []);
  const edited = `UPDATE: Priya has left Stripe.\n${NOTES}`;
  assert.deepEqual(readPassages({ notes: edited }, pinned), { text: `… ${OFFER} …`, change: "edited" });
});

test("a passage that was rewritten or removed is gone, never swapped for other words", () => {
  const pinned = pinPassages({ notes: NOTES }, [OFFER], []);
  assert.equal(readPassages({ notes: NOTES.replace("Priya", "Sam") }, pinned), null);
  assert.equal(readPassages({ notes: "" }, pinned), null);
  assert.equal(readPassages({}, pinned), null);
});

test("an excerpt cut mid-sentence opens as the whole sentence", () => {
  const cut = "offered to introduce me to Priya at Stripe once";
  assert.equal(readPassages({ notes: NOTES }, pinPassages({ notes: NOTES }, [cut], []))?.text, `… ${OFFER} …`);
});

test("text with no sentences in it opens near the cut, not from its start", () => {
  const words = Array.from({ length: 300 }, (_, i) => `word${i}`).join(" ");
  const opened = readPassages({ notes: words }, pinPassages({ notes: words }, ["word150 word151 word152"], []));
  assert.ok(opened?.text.includes("word150 word151 word152"), String(opened?.text));
  assert.ok(opened!.text.length < 520, String(opened!.text.length));
});

test("when the words are gone, the chip shows what that same field says now", () => {
  const pinned = pinPassages({ notes: NOTES, summary: "A catch-up." }, [OFFER], []);
  const now = { notes: "Priya has left.", summary: "A catch-up." };
  assert.deepEqual(openPassages(now, pinned, "A catch-up."), { snippet: "Priya has left.", change: "gone" });
  assert.deepEqual(openPassages({ ...now, notes: null }, pinned, "A catch-up."), { snippet: "A catch-up.", change: "gone" });
  assert.deepEqual(openPassages(now, undefined, "A catch-up."), { snippet: "A catch-up.", change: null });
});

test("an edit to a field the answer did not use is not reported", () => {
  const pinned = pinPassages({ notes: NOTES, summary: "Old summary." }, [OFFER], []);
  assert.equal(readPassages({ notes: NOTES, summary: "New summary." }, pinned)?.change, null);
});

test("when more was shown than fits on a card, the part that matches the sentence is kept", () => {
  const long = `${filler(40)} ${OFFER} ${filler(40)}`;
  const parts = { summary: "Founder in climate tech. ".repeat(20).trim(), notes: long };
  const opened = readPassages(parts, pinPassages(parts, [parts.summary, long], ["She offered to introduce you to Priya at Stripe"]));
  assert.ok(opened);
  assert.ok(opened.text.includes(OFFER), opened.text);
  assert.ok(!opened.text.includes("Founder"));
  assert.ok(opened.text.length <= 610, String(opened.text.length));
});

test("several short excerpts still fit on the card once each is a whole sentence", () => {
  const sentences = Array.from({ length: 12 }, (_, i) => `Topic ${i} came up ${"and we kept talking about it ".repeat(4)}for a while.`);
  const notes = sentences.join(" ");
  const cuts = [0, 2, 4, 6, 8].map((i) => sentences[i].slice(20, 120));
  assert.ok(cuts.join("").length <= 600);
  const opened = readPassages({ notes }, pinPassages({ notes }, cuts.map((c, i) => `${sentences[i * 2].slice(0, 20)}${c}`), ["Topic 6"]));
  assert.ok(opened);
  assert.ok(opened.text.includes(sentences[6]), opened.text);
  assert.ok(opened.text.length <= 620, String(opened.text.length));
});

test("an edit elsewhere in a short note leaves the untouched sentences standing", () => {
  const pinned = pinPassages({ notes: NOTES }, [NOTES], []);
  const opened = openPassages({ notes: NOTES.replace("May", "June") }, pinned, "");
  assert.ok(opened.snippet.includes(OFFER), opened.snippet);
  assert.equal(opened.change, "partly");
});

test("when the cited sentence is rewritten, what survives is never passed off as all of it", () => {
  const parts = { summary: "Runs a compiler team at Acme.", notes: "She told me to price the pilot at four thousand dollars.", facts: "Has two dogs" };
  const pinned = pinPassages(parts, [parts.summary, parts.notes, parts.facts], ["Price the pilot at four thousand."]);
  const opened = openPassages({ ...parts, notes: "She told me to price the pilot at nine thousand dollars." }, pinned, "");
  assert.equal(opened.change, "partly");
  assert.ok(!opened.snippet.includes("nine thousand"), opened.snippet);
});

test("words added between two pinned sentences leave a gap where they are", () => {
  const pinned = pinPassages({ notes: NOTES }, [NOTES], []);
  const opened = readPassages({ notes: NOTES.replace("Follow up", "She was tired. Follow up") }, pinned);
  assert.equal(opened?.change, "edited");
  assert.ok(opened?.text.includes(`${OFFER} … Follow up in May.`), String(opened?.text));
});

const BURIED = `${filler(20)} ${OFFER} ${filler(20)} He told me to price the pilot at four thousand dollars. ${filler(20)}`;

test("a long sentence in the answer still finds its passage", () => {
  const claim = "Over coffee in Boston in August, Grace Hopper told you after lunch and a long walk that she would introduce you to Priya at Stripe.";
  const opened = readPassages({ notes: BURIED }, pinPassages({ notes: BURIED }, [BURIED], [claim]));
  assert.ok(opened?.text.includes(OFFER), String(opened?.text));
});

test("a source cited by two sentences opens the passage behind each", () => {
  const claims = ["She can introduce you to Priya.", "Price the pilot at four thousand."];
  const opened = readPassages({ notes: BURIED }, pinPassages({ notes: BURIED }, [BURIED], claims));
  assert.ok(opened?.text.includes(OFFER), String(opened?.text));
  assert.ok(opened?.text.includes("four thousand dollars"), String(opened?.text));
  assert.ok(opened!.text.length <= 620, String(opened!.text.length));
});

test("an answer in another script finds its passage", () => {
  const weather = Array.from({ length: 40 }, () => "मौसम बहुत अच्छा था।").join(" ");
  const said = "उसने प्रिया से मिलवाने का वादा किया।";
  const notes = `${weather} ${said} ${weather}`;
  const opened = readPassages({ notes }, pinPassages({ notes }, [notes], ["ग्रेस ने प्रिया से मिलवाने का वादा किया।"]));
  assert.ok(opened?.text.includes(said), String(opened?.text));
});

test("dots the writer typed do not pull in a sentence the model was not shown", () => {
  const notes = `Met Bob yesterday and he turned the pilot down flat. ${filler(30)} Rang Ada about it ... yes ... she is in for the pilot at nine thousand. ${filler(5)}`;
  const shown = "Line 29 is about the weather. Rang Ada about it ... yes ... she is in for the pilot ... Line 2 is about the weather.";
  const opened = readPassages({ notes }, pinPassages({ notes }, [shown], ["Ada is in for the pilot."]));
  assert.ok(opened?.text.includes("she is in for the pilot at nine thousand."), String(opened?.text));
  assert.ok(!opened?.text.includes("Bob"), String(opened?.text));
});

test("an excerpt with a part that cannot be placed is not pinned by the parts that can", () => {
  assert.deepEqual(pinPassages({ notes: NOTES }, ["Met at the climate dinner. ... nine thousand is fine by legal"], []), []);
});

test("a long note edited at the top is still searched to the end, and quickly", () => {
  const long = `${filler(3400)} ${OFFER} ${filler(20)}`;
  assert.ok(long.length > 100_000);
  const pinned = pinPassages({ notes: long }, [long], ["Priya at Stripe", "Line 7 weather", "Line 3000 weather"]);
  const started = performance.now();
  const opened = readPassages({ notes: `PS. ${long}` }, pinned);
  const took = performance.now() - started;
  assert.ok(opened?.text.includes(OFFER), String(opened?.text));
  assert.equal(opened?.change, "edited");
  assert.ok(took < 300, `${took} ms`);
});

test("two overlapping cuts of the same words open once", () => {
  const pinned = pinPassages({ notes: NOTES }, [NOTES.slice(0, 80), NOTES.slice(20, 120)], []);
  assert.equal(readPassages({ notes: NOTES }, pinned)?.text.split(OFFER).length, 2);
});

test("words that are not in the source are not pinned at all", () => {
  assert.deepEqual(pinPassages({ notes: NOTES }, ["Something the note never said."], []), []);
  assert.deepEqual(pinPassages({ notes: NOTES }, ["", "  "], []), []);
});

test("a note written as a list keeps its other lines when one is edited", () => {
  const list = "- Met Ada at the climate dinner\r\n- Will introduce me to Priya\u00a0\n- Follow up in May";
  const pinned = pinPassages({ notes: list }, [list], []);
  const opened = openPassages({ notes: list.replace("May", "June") }, pinned, "");
  assert.equal(opened.change, "partly");
  assert.equal(opened.snippet, "- Met Ada at the climate dinner - Will introduce me to Priya …");
});

test("a number that grew a digit is not the number the answer used", () => {
  const pinned = pinPassages({ notes: "Met Ada. The pilot budget is 9" }, ["Met Ada. The pilot budget is 9"], []);
  assert.deepEqual(readPassages({ notes: "Met Ada. The pilot budget is 90k" }, pinned), { text: "Met Ada. …", change: "partly" });
});

test("a language written without spaces finds its passage", () => {
  const weather = "那一周天气很好。".repeat(120);
  const said = "她答应把我介绍给普里亚。";
  const notes = `${weather}${said}${weather}`;
  const opened = readPassages({ notes }, pinPassages({ notes }, [notes], ["她答应把你介绍给普里亚。"]));
  assert.ok(opened?.text.includes(said), String(opened?.text));
});

test("a note full of dots is placed at once", () => {
  const notes = Array.from({ length: 600 }, (_, i) => `w${i}…`).join(" ... ");
  const started = performance.now();
  assert.equal(pinPassages({ notes }, [notes], ["w300"]).length, 1);
  const took = performance.now() - started;
  assert.ok(took < 300, `${took} ms`);
});

test("when the closest sentence no longer fits, a shorter one with the same words is used", () => {
  const long = (topic: string) => `${topic} came up and we went over ${"every single part of it ".repeat(8)}before lunch.`;
  const notes = [long("Hiring"), long("Visas"), long("Sailing"), "Sailing is on Sunday.", filler(20)].join(" ");
  const opened = readPassages({ notes }, pinPassages({ notes }, [notes], ["Hiring", "Visas", "Sailing"]));
  assert.ok(opened?.text.includes("Sailing is on Sunday."), String(opened?.text));
});
