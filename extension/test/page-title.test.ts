import { expect, it } from "vitest";
import { parseTitle } from "@/inject/dom/meta";

/** As the X and LinkedIn adapters call it. */
const onX = (title: string) => parseTitle(title, ["/ X", "/ Twitter", "| X"]);
const onLinkedIn = (title: string) => parseTitle(title, ["| LinkedIn", "- LinkedIn", "LinkedIn"]);

it.each(["", "(3) ", "(20+) "])("a count of unread things is no part of a name on X: '%s'", (count) => {
  expect(onX(`${count}Amara Osei (@amara) / X`)).toEqual({ name: "Amara Osei (@amara)", rest: null });
});

it.each(["", "(3) ", "(20+) "])("nor of one on LinkedIn: '%s'", (count) => {
  expect(onLinkedIn(`${count}Amara Osei - VP Engineering at Acme | LinkedIn`)).toEqual({
    name: "Amara Osei",
    rest: "VP Engineering at Acme",
  });
});

it("a title with only a count and the site's name has no one in it", () => {
  expect(onLinkedIn("(3) LinkedIn")).toEqual({ name: null, rest: null });
});

it("a name that merely starts with a bracket stays as it is", () => {
  for (const name of ["(Amara) Osei", "(3rd) Amara Osei", "(+) Amara Osei", "() Amara Osei"]) {
    expect(onX(`${name} / X`).name).toBe(name);
  }
});
