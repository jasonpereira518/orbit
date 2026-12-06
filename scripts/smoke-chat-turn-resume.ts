/**
 * Pins `src/lib/chat-turn-resume.ts`: when a reopened chat thread waits for an answer the
 * server is still writing after the person left mid-turn.
 *
 * Pure: no network, no database. Run: npx tsx scripts/smoke-chat-turn-resume.ts
 */
import {
  MAX_LIVE_TURNS,
  RESUME_WINDOW_MS,
  clearTurnInFlight,
  inFlightThreadId,
  liveTurn,
  liveTurnCount,
  markThreadSeen,
  markThreadUnread,
  markTurnInFlight,
  pendingTurn,
  turnStore,
} from "../src/lib/chat-turn-resume";

let failures = 0;
function check(label: string, ok: boolean) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}`);
  }
}

const now = 1_000_000_000;
const at = (msAgo: number) => new Date(now - msAgo);
const answered = [
  { role: "user", createdAt: at(30_000), clientTurnId: "t1" },
  { role: "assistant", createdAt: at(20_000), clientTurnId: null },
];

check("answered thread is not pending", !pendingTurn("a", answered, now));
check("empty thread is not pending", !pendingTurn("a", [], now));
check("a voice utterance without a reply never resumes as a text request",
  !pendingTurn("a", [{role: "user", createdAt: at(1000), clientTurnId: "voice:session"}], now));
check(
  "recent unanswered streamed question is pending",
  !!pendingTurn("a", [...answered, { role: "user", createdAt: at(5_000), clientTurnId: "t2" }], now)
);
check(
  "old unanswered question (a drop from long ago) is not pending",
  !pendingTurn("a", [...answered, { role: "user", createdAt: at(RESUME_WINDOW_MS + 1), clientTurnId: "t2" }], now)
);
check(
  "the pending turn carries the question's turn id (what Stop marks)",
  pendingTurn("a", [{ role: "user", createdAt: at(1_000), clientTurnId: "t9" }], now)?.turnId === "t9"
);
check(
  "a question with no turn id (a version turn) is not pending",
  !pendingTurn("a", [{ role: "user", createdAt: at(1_000), clientTurnId: null }], now)
);
check("ISO string timestamps (serialized rows) work", !!pendingTurn("a", [{ role: "user", createdAt: at(1_000).toISOString(), clientTurnId: "t" }], now));

markTurnInFlight("b", { startedAt: now - 3_000, turnId: "tb" });
check("in-flight send counts before its question row exists", !!pendingTurn("b", answered, now));
check("in-flight thread is the one to reopen", inFlightThreadId(now) === "b");
markTurnInFlight("c", { startedAt: now - 1_000, turnId: "tc" });
check("most recent in-flight thread wins", inFlightThreadId(now) === "c");
check("stale in-flight entry is ignored", inFlightThreadId(now + RESUME_WINDOW_MS + 10_000) === null);
clearTurnInFlight("c", "someone-else");
check("a different send cannot clear the entry", inFlightThreadId(now) === "c");
clearTurnInFlight("b", "tb");
clearTurnInFlight("c", "tc");
check("cleared send is no longer pending", !pendingTurn("b", answered, now) && inFlightThreadId(now) === null);

// Several chats answering at once: the history list's dots and the cap read the same map.
{
  let emits = 0;
  const off = turnStore.subscribe(() => emits++);
  const before = turnStore.getSnapshot();
  check("a snapshot is stable until something changes", turnStore.getSnapshot() === before);
  markTurnInFlight("x", { startedAt: Date.now(), turnId: "tx" });
  markTurnInFlight("y", { startedAt: Date.now(), turnId: "ty" });
  const two = turnStore.getSnapshot();
  check("both running chats are live", two.live.has("x") && two.live.has("y") && two.live.size === 2);
  check("a new snapshot when one starts", two !== before && emits === 2);
  check("the count of live answers is 2", liveTurnCount() === 2);
  check("the cap leaves room for one more", liveTurnCount() < MAX_LIVE_TURNS);
  check("an entry past its window does not count toward the cap", liveTurnCount(Date.now() + RESUME_WINDOW_MS + 1) === 0);
  check("this tab's turn on a thread is readable (delete ends it)", liveTurn("x")?.turnId === "tx");
  clearTurnInFlight("x", "tx");
  check("a cleared chat drops its dot", !turnStore.getSnapshot().live.has("x") && turnStore.getSnapshot().live.has("y"));
  clearTurnInFlight("y", "ty");

  markThreadUnread("x");
  check("an answer landed elsewhere is unread", turnStore.getSnapshot().unread.has("x"));
  const unreadOnce = turnStore.getSnapshot();
  markThreadUnread("x");
  check("marking it again changes nothing", turnStore.getSnapshot() === unreadOnce);
  markThreadSeen("x");
  check("opening it clears the dot", !turnStore.getSnapshot().unread.has("x"));
  off();
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nchat turn resume: all checks passed");
process.exit(0);
