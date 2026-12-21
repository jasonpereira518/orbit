import "../../../scripts/smoke/_env";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jobVisualFor, toneClasses, type JobTone } from "@/lib/jobs/job-visual";

describe("jobVisualFor", () => {
  const cases: Array<[string, string, string]> = [
    ["connections-import", "linkedin", "connections"],
    ["linkedin_export-import", "linkedin", "connections"],
    ["linkedin-refresh", "linkedin", "connections"],
    ["google_contacts-import", "google", "connections"],
    ["outlook_contacts-import", "microsoft", "connections"],
    ["contacts_file-import", "contacts-file", "connections"],
    ["messages-import", "messages", "messages"],
    ["chat-import", "messages", "messages"],
    ["gmail-recruiter-scan", "google", "messages"],
    ["outlook-recruiter-scan", "microsoft", "messages"],
    ["calendar-import", "calendar", "calendar"],
    ["drive_docs-import", "drive", "scan"],
    ["capture-extract", "page", "scan"],
    ["scan-notes", "page", "scan"],
    ["capture-save", "people", "primary"],
    ["graph-refresh", "planet", "gold"],
  ];
  for (const [kind, icon, tone] of cases) {
    it(`${kind} → ${icon} in ${tone}`, () => {
      assert.deepEqual(jobVisualFor(kind), { icon, tone });
    });
  }

  it("an unknown kind falls back to the Orbit mark in primary", () => {
    assert.deepEqual(jobVisualFor("k"), { icon: "orbit", tone: "primary" });
    assert.deepEqual(jobVisualFor(""), { icon: "orbit", tone: "primary" });
  });
});

describe("toneClasses", () => {
  const all: Array<JobTone | "done" | "failed" | "stopped"> = [
    "connections",
    "messages",
    "calendar",
    "scan",
    "primary",
    "gold",
    "done",
    "failed",
    "stopped",
  ];
  for (const tone of all) {
    it(`${tone} has five literal class strings`, () => {
      const c = toneClasses(tone);
      for (const key of ["text", "stroke", "track", "fill", "tile"] as const) {
        assert.ok(c[key].length > 0, `${tone}.${key} is empty`);
        assert.ok(!c[key].includes("${"), `${tone}.${key} is not literal`);
      }
    });
  }

  it("uses the category token for a job tone and shared outcome colors", () => {
    assert.equal(toneClasses("connections").stroke, "stroke-import-connections");
    assert.equal(toneClasses("done").stroke, "stroke-gold");
    assert.equal(toneClasses("failed").stroke, "stroke-destructive");
    assert.equal(toneClasses("stopped").stroke, "stroke-muted-foreground");
  });
});
