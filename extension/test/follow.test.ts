import { expect, it } from "vitest";
import { decideFollow } from "@/panel/state/follow";

const decide = (over = {}) =>
  decideFollow({ servedKey: "1|a", nextKey: "1|a", dirty: false, forced: false, ...over });

it("stays on the same page", () => expect(decide()).toBe("stay"));
it("reads again when the icon is clicked", () => expect(decide({ forced: true })).toBe("read"));
it("a click never throws away typing on the same page", () =>
  expect(decide({ forced: true, dirty: true })).toBe("stay"));
it("nor on a new page", () =>
  expect(decide({ nextKey: "2|b", forced: true, dirty: true })).toBe("hold"));
it("follows to a new page", () => expect(decide({ nextKey: "2|b" })).toBe("read"));
it("holds when something is typed", () => expect(decide({ nextKey: "2|b", dirty: true })).toBe("hold"));
