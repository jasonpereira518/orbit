import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inNote, markNote } from "@/lib/capture/note-marks";
import { discardedMessage, reviewHeadline, saveAllLabel, savedHeadline } from "@/lib/capture/review-copy";
import { remindersToSave, reminderBelongsTo } from "@/lib/capture/review-reducer";

const NOTE = "Demo day at Station F.\n\nNina Okafor runs partnerships at Tidal. She wants the deck by Friday.\nDaniel Reyes (Stripe) is hiring a PM.";
const marked = (slice: string) => markNote(NOTE, slice).filter((p) => p.marked).map((p) => p.text);

describe("marking one person's part of a note", () => {
  it("marks that person's sentences and nobody else's", () => {
    assert.deepEqual(marked("Nina Okafor runs partnerships at Tidal. She wants the deck by Friday."), [
      "Nina Okafor runs partnerships at Tidal. She wants the deck by Friday.",
    ]);
  });
  it("finds a line that was re-wrapped or lost its bullet", () => {
    assert.deepEqual(marked("- Daniel Reyes (Stripe)\tis  hiring a PM."), ["Daniel Reyes (Stripe) is hiring a PM."]);
  });
  it("never loses or repeats a character of the note", () => {
    for (const slice of ["Nina Okafor runs partnerships at Tidal.", "is hiring a PM. Demo day at Station F.", "nothing of this is there"])
      assert.equal(markNote(NOTE, slice).map((p) => p.text).join(""), NOTE);
  });
  it("marks nothing when the words were reworded, or when all of it is theirs", () => {
    assert.deepEqual(marked("Nina leads partnerships for a music company."), []);
    assert.deepEqual(marked(NOTE), []);
  });
  it("says a value is from the notes only when it is written there", () => {
    assert.equal(inNote(NOTE, "tidal"), true);
    assert.equal(inNote(NOTE, "Head of Partnerships"), false);
    assert.equal(inNote(NOTE, ""), false);
  });
});

describe("the sentence over each step", () => {
  it("counts down the people left to check", () => {
    assert.equal(reviewHeadline({ name: "Nina Okafor", index: 0, total: 1 }), "Check Nina before saving");
    assert.equal(reviewHeadline({ name: "Nina Okafor", index: 0, total: 2 }), "Two people. Check Nina first.");
    assert.equal(reviewHeadline({ name: "Daniel Reyes", index: 1, total: 4 }), "Now check Daniel. Two more after this.");
    assert.equal(reviewHeadline({ name: "", index: 1, total: 2 }), "Last one. Check this person.");
  });
  it("names the save button by who it saves", () => {
    assert.equal(saveAllLabel(["Nina Okafor"]), "Save Nina");
    assert.equal(saveAllLabel(["Nina Okafor", "Daniel Reyes"]), "Save both");
    assert.equal(saveAllLabel(["a", "b", "c"]), "Save all 3");
  });
  it("says who stays when a half-checked capture is discarded", () => {
    assert.equal(discardedMessage([]), "Capture discarded");
    assert.equal(discardedMessage(["Nina Okafor"]), "Capture discarded. Nina stays in your contacts.");
    assert.equal(discardedMessage(["Nina Okafor", "Daniel Reyes"]), "Capture discarded. Nina and Daniel stay in your contacts.");
    assert.equal(discardedMessage(["a", "b", "c", "d"]), "Capture discarded. The 4 people you saved stay in your contacts.");
  });
  it("says who was saved and what was made", () => {
    assert.deepEqual(savedHeadline({ names: ["Nina Okafor", "Daniel Reyes"], created: 0, updated: 2, reminders: 2 }), {
      title: "Nina and Daniel are up to date",
      sub: "Two profiles updated and two reminders set.",
    });
    assert.deepEqual(savedHeadline({ names: ["Ada Lovelace"], created: 1, updated: 0, reminders: 0 }), {
      title: "Ada Lovelace is in your orbit",
      sub: "One person added.",
    });
    assert.equal(savedHeadline({ names: ["a", "b", "c", "d"], created: 3, updated: 1, reminders: 0 }).title, "Four people are in your orbit");
    assert.deepEqual(savedHeadline({ names: [], created: 0, updated: 0, reminders: 1 }), { title: "Saved", sub: "One reminder set." });
    assert.deepEqual(savedHeadline({ names: [], takenBack: 2, created: 0, updated: 0, reminders: 0 }), { title: "No one was added", sub: "" });
  });
});

describe("whose reminder is it", () => {
  const items = [
    { key: "0", parsed: { name: "Nina Okafor" } },
    { key: "1", parsed: { name: "Daniel Reyes" } },
  ];
  const row = (key: string, personName: string | null, over: string | null = null) => ({ key, personName, personNameOverride: over, checked: true });
  it("follows the name in the note, an edited name, and a reassignment", () => {
    assert.equal(reminderBelongsTo(row("r", "nina okafor "), items[0], "Nina Okafor"), true);
    // The name on the card was corrected; the reminder still says the note's spelling.
    assert.equal(reminderBelongsTo(row("r", "Nina Okafor"), items[0], "Nina Okafor-Bell"), true);
    assert.equal(reminderBelongsTo(row("r", "Nina Okafor", "Daniel Reyes"), items[0], "Nina Okafor"), false);
    assert.equal(reminderBelongsTo(row("r", null), items[0], "Nina Okafor"), false);
  });
  it("drops a skipped person's reminders and keeps the ones about nobody here", () => {
    const rows = [row("nina", "Nina Okafor"), row("dan", "Daniel Reyes"), row("none", null), row("other", "Priya Raman")];
    const people = [
      { item: items[0], name: "Nina Okafor", kept: true },
      { item: items[1], name: "Daniel Reyes", kept: false },
    ];
    assert.deepEqual(remindersToSave(rows, people).filter((r) => r.checked).map((r) => r.key), ["nina", "none", "other"]);
  });
  it("follows a corrected name, so the reminder still lands on that person", () => {
    const people = [{ item: items[0], name: "Nina Okafor-Bell", kept: true }];
    assert.equal(remindersToSave([row("nina", "Nina Okafor")], people)[0].personNameOverride, "Nina Okafor-Bell");
  });
});
