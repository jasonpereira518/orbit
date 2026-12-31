import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { problemReportSchema, problemSubmission } from "@/lib/problem-report";
import { PUBLIC_ROUTES } from "@/lib/public-routes";

describe("problemSubmission", () => {
  const sub = problemSubmission({ words: "Couldn’t save that — try again?", page: "/contacts/42", ref: "a1b2c3d4" });

  it("files the words the person read as a bug", () => {
    assert.equal(sub.subject, "Couldn’t save that");
    assert.equal(sub.text, "Pressed Tell Jason on this error: “Couldn’t save that — try again?”");
    assert.equal(sub.category, "bug");
    assert.equal(sub.path, "/contacts/42");
  });

  it("leaves the code out: the sender can read this thread later", () => {
    assert.ok(!JSON.stringify(sub).includes("a1b2c3d4"));
  });

  it("keeps a long subject within the inbox's limit", () => {
    const long = problemSubmission({ words: "x".repeat(500), page: "/" });
    assert.equal(long.subject.length, 120);
  });
});

describe("problemReportSchema", () => {
  it("needs the words", () => {
    assert.equal(problemReportSchema.safeParse({ words: "", page: "/" }).success, false);
    assert.equal(problemReportSchema.safeParse({ words: "x".repeat(501), page: "/" }).success, false);
  });

  it("takes nothing else, so an account can’t be named", () => {
    assert.equal(problemReportSchema.safeParse({ words: "a", page: "/", userId: "someone" }).success, false);
  });
});

describe("the route", () => {
  it("is not public, so a signed-out visitor is refused", () => {
    assert.ok(!PUBLIC_ROUTES.some((r) => String(r).startsWith("/api/feedback")));
  });
});
