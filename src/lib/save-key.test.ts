import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createSaveKey } from "./save-key";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const note = (over = {}) => ({ contactId: "c1", text: "Likes trains", mentions: [{ id: "c2", name: "Bo" }], ...over });

describe("createSaveKey", () => {
  it("gives the same contents the same key, a UUID, which is all the server takes", () => {
    const keys = createSaveKey();
    const key = keys.for(note());
    assert.match(key, UUID);
    assert.equal(keys.for(note()), key);
  });

  it("gives any other contents another", () => {
    const keys = createSaveKey();
    const all = [
      note(),
      note({ text: "Likes trains " }),
      note({ text: "likes trains" }),
      note({ contactId: "c2" }),
      note({ mentions: [] }),
      note({ mentions: [{ id: "c3", name: "Bo" }] }),
      note({ date: "2026-12-31" }),
      note({ date: "2027-01-01" }),
    ].map((contents) => keys.for(contents));
    assert.equal(new Set(all).size, all.length);
  });

  it("doesn’t mind the order fields come in, or one left out rather than undefined", () => {
    const keys = createSaveKey();
    const key = keys.for(note());
    assert.equal(keys.for({ mentions: [{ name: "Bo", id: "c2" }], text: "Likes trains", contactId: "c1" }), key);
    assert.equal(keys.for(note({ date: undefined })), key);
  });

  it("but does mind the order of a list", () => {
    const keys = createSaveKey();
    assert.notEqual(keys.for(["a", "b"]), keys.for(["b", "a"]));
  });

  it("gives contents that come back their key again", () => {
    const keys = createSaveKey();
    const first = keys.for("Call Ada");
    const second = keys.for("Call Ada on Friday");
    assert.notEqual(second, first);
    assert.equal(keys.for("Call Ada"), first);
    assert.equal(keys.for("Call Ada on Friday"), second);
  });

  it("starts over after done(): the same words are then a new note", () => {
    const keys = createSaveKey();
    const before = [keys.for("Call Ada"), keys.for("Call Bo")];
    keys.done();
    const after = [keys.for("Call Ada"), keys.for("Call Bo")];
    assert.equal(new Set([...before, ...after]).size, 4);
    assert.equal(keys.for("Call Ada"), after[0]);
  });

  it("is nobody else’s: two forms with the same words are two notes", () => {
    assert.notEqual(createSaveKey().for("Call Ada"), createSaveKey().for("Call Ada"));
  });
});
