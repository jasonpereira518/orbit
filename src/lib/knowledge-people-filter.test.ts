import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { filterKnowledgePeople, indexKnowledgePeople } from "@/lib/knowledge-people-filter";
import type { KnowledgePersonRow, KnowledgeSearchHit } from "@/lib/knowledge-people-types";

const rows: KnowledgePersonRow[] = [
  {
    id: "1",
    fullName: "Ada Lovelace",
    firstName: "Ada",
    title: "Mathematician",
    company: "Analytical Engine",
    gist: "Built algorithms for Babbage.",
    hasPhoto: false,
    fitCount: 1,
    lastInteractionAt: "2026-01-02T00:00:00.000Z",
  },
  {
    id: "2",
    fullName: "Grace Hopper",
    firstName: "Grace",
    title: "Rear Admiral",
    company: "US Navy",
    gist: "Pioneer of compilers.",
    hasPhoto: true,
    fitCount: 3,
    lastInteractionAt: "2026-01-01T00:00:00.000Z",
  },
];

const extraHit: KnowledgeSearchHit = {
  id: "3",
  fullName: "Alan Turing",
  firstName: "Alan",
  title: "Researcher",
  company: "Bletchley",
  hasPhoto: false,
  lastInteractionAt: "2025-12-31T00:00:00.000Z",
  snippet: "Worked on compilers too",
  where: "In a note",
};

describe("knowledge-people-filter", () => {
  it("precomputes lowercase haystacks matching name, title, company, and gist", () => {
    const indexed = indexKnowledgePeople(rows);
    assert.equal(indexed[0].haystack, "ada lovelace mathematician analytical engine built algorithms for babbage.");
    assert.equal(indexed[1].haystack, "grace hopper rear admiral us navy pioneer of compilers.");
  });

  it("filters multi-token queries case-insensitively and merges server hits", () => {
    const indexed = indexKnowledgePeople(rows);
    const out = filterKnowledgePeople(indexed, [extraHit], "  COMPILERS   navy ", "recent");
    assert.deepEqual(out.map((e) => e.row.id), ["2", "3"]);
    assert.equal(out[1].snippet, "Worked on compilers too");
    assert.equal(out[1].where, "In a note");
  });

  it("returns all rows in server order when query is blank and sorts by name or fit", () => {
    const indexed = indexKnowledgePeople(rows);
    assert.deepEqual(filterKnowledgePeople(indexed, [], "", "recent").map((e) => e.row.id), ["1", "2"]);
    assert.deepEqual(filterKnowledgePeople(indexed, [], "", "name").map((e) => e.row.id), ["1", "2"]);
    assert.deepEqual(filterKnowledgePeople(indexed, [], "", "fit").map((e) => e.row.id), ["2", "1"]);
  });

  it("attaches snippet to an already-loaded row without duplicating it", () => {
    const indexed = indexKnowledgePeople(rows);
    const hitForGrace: KnowledgeSearchHit = { ...extraHit, id: "2", fullName: "Grace Hopper" };
    const out = filterKnowledgePeople(indexed, [hitForGrace], "grace", "recent");
    assert.equal(out.length, 1);
    assert.equal(out[0].row.id, "2");
    assert.equal(out[0].where, "In a note");
  });
});
