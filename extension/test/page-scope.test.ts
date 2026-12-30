/**
 * The panel kept carrying one page's decisions onto the next person. These are
 * the cases it actually got wrong, written as the sequence a user performs.
 */
import { describe, expect, it } from "vitest";
import type { FieldConfidence, PageContext } from "@contract";
import { emptyScope, pageKey, scopeFor, type PageScope } from "@/panel/state/page-scope";

const AMARA = "https://www.linkedin.com/in/amara-osei";
const BEN = "https://www.linkedin.com/in/ben-tate";

describe("pageKey", () => {
  const key = (name: string | null, handle?: string, confidence: FieldConfidence = "high") =>
    pageKey({
      url: AMARA,
      identity: {
        name: name && { value: name, source: "h1", confidence: "high" },
        handle: handle ? { value: handle, source: "url", confidence } : null,
      },
    } as PageContext);

  it("is the same page whatever its count of unread things, or its spacing", () => {
    for (const same of ["(3) Amara Osei", "(20+) Amara Osei", "  Amara \n Osei "]) {
      expect(key(same)).toBe(key("Amara Osei"));
    }
  });

  it("is another page when it is about someone else, or about no one", () => {
    expect(key("Ben Adeyemi")).not.toBe(key("Amara Osei"));
    expect(key(null)).not.toBe(key("Amara Osei"));
  });

  it("goes by the handle where the page has the person's own", () => {
    expect(key("Amara Osei on X: \"Shipped!\"", "amara")).toBe(key("Amara Osei", "amara"));
    expect(key("Amara Osei", "amara")).not.toBe(key("Amara Osei", "amara2"));
  });

  it("but not by one it only links to, which can be the site's own", () => {
    expect(key("Ben Adeyemi", "acme", "medium")).not.toBe(key("Amara Osei", "acme", "medium"));
  });
});

describe("scopeFor", () => {
  it("keeps decisions while the user stays on one page", () => {
    const held: PageScope = { key: AMARA, forceCreate: true, sealed: false };
    expect(scopeFor(held, AMARA)).toBe(held);
  });

  it('drops "add as new" when the user moves to someone else', () => {
    // The bug: Amara was ambiguous, the user chose "no — add as new", then
    // browsed to Ben, who IS a known contact. forceCreate carried over and the
    // panel offered to create a second Ben.
    const held: PageScope = { key: AMARA, forceCreate: true, sealed: false };
    expect(scopeFor(held, BEN)).toEqual({
      key: BEN,
      forceCreate: false,
      sealed: false,
    });
  });

  it("drops the seal ring when the user moves to someone else", () => {
    // The bug: the ring is the one hero animation, drawn once when a person is
    // added. It stayed drawn for every profile visited afterwards.
    const held: PageScope = { key: AMARA, forceCreate: false, sealed: true };
    expect(scopeFor(held, BEN).sealed).toBe(false);
  });

  it("treats a first read (no page yet, then a page) as a change", () => {
    expect(scopeFor(emptyScope(null), AMARA).key).toBe(AMARA);
  });

  it("does not resurrect decisions when the user returns to a page", () => {
    // Held scope is only ever the latest page's, so coming back to Amara after
    // Ben starts clean rather than restoring a stale "add as new".
    const onBen: PageScope = { key: BEN, forceCreate: true, sealed: true };
    expect(scopeFor(onBen, AMARA)).toEqual(emptyScope(AMARA));
  });

  it("is a pure read — it never mutates what it was handed", () => {
    const held: PageScope = { key: AMARA, forceCreate: true, sealed: true };
    const snapshot = { ...held };
    scopeFor(held, BEN);
    expect(held).toEqual(snapshot);
  });
});
