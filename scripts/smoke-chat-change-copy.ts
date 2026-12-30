/**
 * How a proposed change reads on its chat card (src/lib/chat-change-copy.ts): every chat write
 * has a word for its button and an icon, and splitting a stored sentence over two lines loses
 * none of it. Pure. Run: npx tsx scripts/smoke-chat-change-copy.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { changeLines, changeVerb } from "../src/lib/chat-change-copy";
import { CHAT_WRITES } from "../src/lib/tools/chat-writes";

const icons = readFileSync("src/components/chat/proposed-actions.tsx", "utf8");
for (const w of CHAT_WRITES) {
  assert.notEqual(changeVerb(w.name), "Confirm", `${w.name} needs a word for its button (VERB)`);
  assert.match(icons, new RegExp(`\\n  ${w.name}: \\w+,`), `${w.name} needs an icon (TOOL_ICON)`);
}

const lines = (tool: string, preview: string, destructive = false) => {
  const { title, detail } = changeLines({ args: { tool }, preview, destructive });
  return [title, detail];
};
assert.deepEqual(lines("create_reminder", "Remind you: Send the deck — Priya Shah by 2026-12-25"), ["Remind you: Send the deck", "Priya Shah · Fri, Dec 25"]);
assert.deepEqual(lines("create_reminder", "Remind you: Call Priya — Priya Shah, Fri, Dec 25, 9:00 AM"), ["Remind you: Call Priya", "Priya Shah · Fri, Dec 25, 9:00 AM"]);
// No date, no person: one line. Words that only look like a seam stay put.
assert.deepEqual(lines("create_reminder", "Remind you: Water the plants"), ["Remind you: Water the plants", null]);
assert.deepEqual(lines("create_reminder", "Remind you: Finish the draft by Friday"), ["Remind you: Finish the draft by Friday", null]);
assert.deepEqual(lines("create_meeting", "Add “Coffee” with Priya Shah, Wed, Dec 30, 3:00 PM at Blue Bottle"), ["Add “Coffee” with Priya Shah", "Wed, Dec 30, 3:00 PM at Blue Bottle"]);
assert.deepEqual(lines("create_event", "Add the event “Demo Day” on 2026-12-30 at Pier 27, San Francisco"), ["Add the event “Demo Day”", "Wed, Dec 30 at Pier 27, San Francisco"]);
// The card promises exact words: a note is all there, colons and all.
assert.deepEqual(lines("log_note", "Log a note on Priya Shah: “Two things: hiring, and Q1”"), ["Log a note on Priya Shah", "“Two things: hiring, and Q1”"]);
assert.deepEqual(lines("add_tags", "Tag Priya Shah “a: b”"), ["Tag Priya Shah “a: b”", null]);
assert.deepEqual(lines("delete_contact", "Delete Tom Bennett and their notes, reminders and history. This cannot be undone.", true), [
  "Delete Tom Bennett and their notes, reminders and history.",
  "This can’t be undone.",
]);

console.log("chat-change-copy smoke passed");
process.exit(0);
