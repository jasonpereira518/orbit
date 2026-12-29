import assert from "node:assert/strict";
import { test } from "node:test";
import { claimFor, createEvidenceLedger } from "./chat-evidence";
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
  assert.equal(claimFor(answer, "e2"), "She offered an intro to Priya.");
  assert.equal(claimFor(answer, "e1"), "Ada runs hiring. Ask her in May.");
  assert.equal(claimFor(answer, "e4"), "- Bo is away");
  assert.equal(claimFor(answer, "e9"), "");
});

test("an unedited note opens at the words that were shown, not at its start", () => {
  const pinned = pinPassages({ notes: NOTES }, [OFFER], "");
  assert.deepEqual(readPassages({ notes: NOTES }, pinned), { text: `…${OFFER}…`, changed: false });
});

test("nothing that is stored contains the note's words", () => {
  const stored = JSON.stringify(pinPassages({ notes: NOTES }, [OFFER], ""));
  for (const word of ["Priya", "Stripe", "introduce", "demo"]) assert.ok(!stored.includes(word), word);
});

test("a search excerpt is found without its date line and without the gap between its two parts", () => {
  const shown = "2026-05-01 · Coffee · Ada Lovelace\nMet at the climate dinner. ... Follow up in May.";
  const pinned = pinPassages({ notes: NOTES }, [shown], "");
  assert.equal(readPassages({ notes: NOTES }, pinned)?.text, "Met at the climate dinner. … Follow up in May.");
});

test("a note edited around the passage still opens it, and says the note was edited", () => {
  const pinned = pinPassages({ notes: NOTES }, [OFFER], "");
  const edited = `UPDATE: Priya has left Stripe.\n${NOTES}`;
  assert.deepEqual(readPassages({ notes: edited }, pinned), { text: `…${OFFER}…`, changed: true });
});

test("a passage that was rewritten or removed is gone, never swapped for other words", () => {
  const pinned = pinPassages({ notes: NOTES }, [OFFER], "");
  assert.equal(readPassages({ notes: NOTES.replace("Priya", "Sam") }, pinned), null);
  assert.equal(readPassages({ notes: "" }, pinned), null);
  assert.equal(readPassages({}, pinned), null);
});

test("an excerpt cut mid-sentence opens as the whole sentence", () => {
  const cut = "offered to introduce me to Priya at Stripe once";
  assert.equal(readPassages({ notes: NOTES }, pinPassages({ notes: NOTES }, [cut], ""))?.text, `…${OFFER}…`);
});

test("one with no sentence nearby stays as it was cut", () => {
  const words = "word ".repeat(200).trim();
  const pinned = pinPassages({ notes: words }, [words.slice(400, 500)], "");
  assert.ok(pinned[0].spans[0].length <= 100, String(pinned[0].spans[0].length));
});

test("when the words are gone, the chip shows what that same field says now", () => {
  const pinned = pinPassages({ notes: NOTES, summary: "A catch-up." }, [OFFER], "");
  const now = { notes: "Priya has left.", summary: "A catch-up." };
  assert.deepEqual(openPassages(now, pinned, "A catch-up."), { snippet: "Priya has left.", change: "gone" });
  assert.deepEqual(openPassages({ ...now, notes: null }, pinned, "A catch-up."), { snippet: "A catch-up.", change: "gone" });
  assert.deepEqual(openPassages(now, undefined, "A catch-up."), { snippet: "A catch-up.", change: null });
});

test("an edit to a field the answer did not use is not reported", () => {
  const pinned = pinPassages({ notes: NOTES, summary: "Old summary." }, [OFFER], "");
  assert.equal(readPassages({ notes: NOTES, summary: "New summary." }, pinned)?.changed, false);
});

test("when more was shown than fits on a card, the part that matches the sentence is kept", () => {
  const long = `${filler(40)} ${OFFER} ${filler(40)}`;
  const parts = { summary: "Founder in climate tech. ".repeat(20).trim(), notes: long };
  const opened = readPassages(parts, pinPassages(parts, [parts.summary, long], "She offered to introduce you to Priya at Stripe"));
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
  const opened = readPassages({ notes }, pinPassages({ notes }, cuts.map((c, i) => `${sentences[i * 2].slice(0, 20)}${c}`), "Topic 6"));
  assert.ok(opened);
  assert.ok(opened.text.includes(sentences[6]), opened.text);
  assert.ok(opened.text.length <= 620, String(opened.text.length));
});

test("when only some of the words survive an edit, those open and the note is said to be edited", () => {
  const pinned = pinPassages({ notes: NOTES }, ["Met at the climate dinner.", OFFER], "");
  assert.deepEqual(readPassages({ notes: "Met at the climate dinner. Nothing else." }, pinned), {
    text: "Met at the climate dinner.…",
    changed: true,
  });
});

test("two overlapping cuts of the same words open once", () => {
  const pinned = pinPassages({ notes: NOTES }, [NOTES.slice(0, 80), NOTES.slice(20, 120)], "");
  assert.equal(pinned.length, 1);
  assert.equal(pinned[0].spans.length, 1);
});

test("words that are not in the source are not pinned at all", () => {
  assert.deepEqual(pinPassages({ notes: NOTES }, ["Something the note never said."], ""), []);
  assert.deepEqual(pinPassages({ notes: NOTES }, ["", "  "], ""), []);
});
