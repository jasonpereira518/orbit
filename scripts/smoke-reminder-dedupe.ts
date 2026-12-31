/**
 * A window reminder (an action item or fallback follow-up, dated by Orbit's default) yields
 * to a dated commitment for the same person that says the same thing. Fixture: the
 * 2026-09-15 audit, where "Follow up with Priya next week about the PM role" became two
 * reminders, Sep 21 (from "next week") and Sep 29 (the action item). Also the 2026-11-27
 * audit's pair: one follow-up drafted twice from the same phrase, and the review row it is
 * shown in. Pure.
 * Run: npx tsx scripts/smoke-reminder-dedupe.ts
 */
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SuggestionReviewItem } from "../src/components/chat/bulk-notes-panel";
import { SuggestedRemindersReview } from "../src/components/capture/suggested-reminders-review";
import { dropSamePhraseRepeats, dropSupersededWindowDrafts, planNameKey, titlesNearDuplicate } from "../src/lib/note-batches";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}

type Draft = { contact: string | null; title: string; dueDate: Date; dateBasis: "absolute" | "relative" | "vague" | "window" };
const noon = (month: number, day: number) => new Date(2026, month - 1, day, 12, 0, 0, 0);
const kept = (drafts: Draft[]) => dropSupersededWindowDrafts(drafts, (d) => d.contact).map((d) => d.title);

const priyaDated: Draft = { contact: "priya", title: "Follow up with Priya about the PM role", dueDate: noon(9, 21), dateBasis: "relative" };
const priyaAction: Draft = { contact: "priya", title: "Follow up with Priya next week about the PM role", dueDate: noon(9, 29), dateBasis: "window" };
const sarahAction: Draft = { contact: "sarah", title: "Send Sarah the retrieval write-up", dueDate: noon(9, 29), dateBasis: "window" };

console.log("titlesNearDuplicate…");
check("same follow-up, one mentions 'next week'", titlesNearDuplicate(priyaDated.title, priyaAction.title));
check("substring titles still collide", titlesNearDuplicate("Kickoff", "Book kickoff"));
check("different actions for one person do not", !titlesNearDuplicate("Follow up with Priya", "Send Priya the deck"));
check("unrelated titles do not", !titlesNearDuplicate("Send Sarah the retrieval write-up", "Intro to Devon, Sarah's colleague"));
check("empty titles never collide", !titlesNearDuplicate("", "the"));

console.log("\ndropSupersededWindowDrafts…");
check(
  "the audit pair keeps only the dated reminder",
  JSON.stringify(kept([priyaDated, priyaAction, sarahAction])) === JSON.stringify([priyaDated.title, sarahAction.title]),
  JSON.stringify(kept([priyaDated, priyaAction, sarahAction]))
);
check(
  "another person's window draft is untouched",
  kept([priyaDated, { ...priyaAction, contact: "sarah" }]).length === 2
);
check(
  "a dated commitment exactly 7 days after the window still supersedes it",
  kept([{ ...priyaDated, dueDate: noon(10, 6) }, priyaAction]).length === 1
);
check(
  "one 8 days after does not",
  kept([{ ...priyaDated, dueDate: noon(10, 7) }, priyaAction]).length === 2
);
check(
  "a window counted from today is compared on that day",
  dropSupersededWindowDrafts([{ ...priyaDated, dueDate: noon(10, 20) }, priyaAction], (d) => d.contact, (d) => (d === priyaAction ? noon(10, 26) : d.dueDate)).length === 1
);
check(
  "two window drafts never supersede each other",
  kept([priyaAction, { ...priyaAction, title: "Follow up with Priya about the PM role" }]).length === 2
);
check(
  "the old rule's case still holds (Kickoff Sep 16 vs Book kickoff window Sep 15)",
  JSON.stringify(
    kept([
      { contact: "dev", title: "Kickoff", dueDate: noon(9, 16), dateBasis: "absolute" },
      { contact: "dev", title: "Book kickoff", dueDate: noon(9, 15), dateBasis: "window" },
    ])
  ) === JSON.stringify(["Kickoff"])
);

// The 2026-11-27 audit (CAPTURE-4): "follow up in two weeks about the APM program" reached the
// review twice, once from the dates pass and once from the promises pass.
console.log("\ndropSamePhraseRepeats…");
type Row = { title: string; rawDatePhrase: string | null; personName: string | null; dueDateIso: string };
const shown = (rows: Row[]) =>
  dropSamePhraseRepeats(rows, (r) => planNameKey(r.personName), (r) => r.dueDateIso).map((r) => r.title);
const apmDated: Row = { title: "Follow up on APM program", rawDatePhrase: "in two weeks", personName: "Dana Whitlock", dueDateIso: "2026-12-11" };
const apmPromise: Row = { ...apmDated, title: "Follow up about the APM program" };
check(
  "same person, day and phrase: the audit pair shows once, first one kept",
  JSON.stringify(shown([apmDated, apmPromise])) === JSON.stringify([apmDated.title]),
  JSON.stringify(shown([apmDated, apmPromise]))
);
check(
  "the phrase and the name are compared without case or spacing",
  shown([apmDated, { ...apmPromise, rawDatePhrase: " In  two weeks", personName: "dana whitlock " }]).length === 1
);
check("same person and day, a different phrase: both stay", shown([apmDated, { ...apmPromise, rawDatePhrase: "by Dec 11" }]).length === 2);
check("a different person: both stay", shown([apmDated, { ...apmPromise, personName: "Leo Marquez" }]).length === 2);
check("a different day: both stay", shown([apmDated, { ...apmPromise, dueDateIso: "2026-12-12" }]).length === 2);
check(
  "two different things due by the same phrase both stay",
  shown([
    { ...apmDated, title: "Send Dana my resume", rawDatePhrase: "by Friday" },
    { ...apmDated, title: "Intro Dana to the design team", rawDatePhrase: "by Friday" },
  ]).length === 2
);
check(
  "rows with no phrase (implied steps) are never merged",
  shown([{ ...apmDated, rawDatePhrase: null }, { ...apmPromise, rawDatePhrase: null }]).length === 2
);
check(
  "nobody named counts as one person",
  shown([{ ...apmDated, personName: null }, { ...apmPromise, personName: null }]).length === 1
);

// The row the review draws for it: the note's own words, not the engine's reasoning.
console.log("\nthe review row…");
const reviewItem = (over: Partial<SuggestionReviewItem> = {}): SuggestionReviewItem => ({
  key: "0-in two weeks", title: apmDated.title, description: null, rawDatePhrase: "in two weeks", dueDateIso: "2026-12-11",
  yearInferred: false, personName: "Dana Whitlock", actionKind: "follow_up", confidenceScore: 80,
  sourceExcerpt: "Follow up in two weeks about the APM program.", dateBasis: "relative", anchorIso: "2026-11-27",
  origin: "explicit", rationale: null, priority: "high", category: "action_item", importanceReason: "Direct deliverable",
  timingRationale: "Verbatim date stated in note: “in two weeks”", checked: true, personNameOverride: null,
  ...over,
});
const rendered = (item: SuggestionReviewItem) =>
  renderToStaticMarkup(
    React.createElement(SuggestedRemindersReview, {
      items: [item],
      people: [{ key: "0", name: "Dana Whitlock" }, { key: "1", name: "Leo Marquez" }],
      onChange: () => {},
    })
  );
const rowHtml = rendered(reviewItem());
check("the engine's timing note is not shown", !rowHtml.includes("Verbatim"));
check("the phrase from the note still is", rowHtml.includes("from “in two weeks”"));
check("a relative date names the day it was counted from", rowHtml.includes("counted from Fri, Nov 27"), rowHtml.match(/counted from[^<]*/)?.[0]);
// The contact picker is a Base UI select: closed, it renders only the chosen name, and the
// other people are listed when the menu opens (filtered so the named person isn't repeated).
check(
  "the person is shown by name alone, once",
  !rowHtml.includes("Match by name") && rowHtml.split(">Dana Whitlock</span>").length === 2
);
check("nobody named still reads No contact", rendered(reviewItem({ personName: null })).includes(">No contact</span>"));
check("a high-priority row carries no tag", !rowHtml.includes("High Priority"));
check("a critical row does", rendered(reviewItem({ priority: "critical" })).includes("Critical"));
check(
  "a row with no date in the notes says so instead of quoting nothing",
  rendered(reviewItem({ rawDatePhrase: null, dateBasis: "vague" })).includes("no date given, so Orbit picked one") &&
    !rendered(reviewItem({ rawDatePhrase: null, dateBasis: "vague" })).includes("from “”")
);

if (failures) {
  console.error(`\nsmoke-reminder-dedupe: ${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nsmoke-reminder-dedupe: ok");
process.exit(0);
