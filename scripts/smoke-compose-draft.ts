/**
 * The composer's text: what each tab opens with, undo, and the copy in localStorage
 * (account-scoped keys, TTL, shape validation, storage that throws). Run: npx tsx scripts/smoke-compose-draft.ts
 */
import {
  clearComposeDraft,
  composeDraftKey,
  COMPOSE_DRAFT_TTL_MS,
  readComposeDraft,
  writeComposeDraft,
  type ComposeDraft,
} from "../src/lib/compose-draft";
import { clearTab, openTabs, putBack, replaceText, toStored, typeText, undoText } from "../src/lib/compose-text";
import { isDeepStrictEqual } from "node:util";
import { forgetPreviousAccount } from "../src/lib/local-data-owner";

function check(label: string, ok: boolean, detail?: string) {
  if (!ok) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}
function memory(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

const s = memory();
const key = composeDraftKey("u1", "c1");
check("keys are per account and per contact", key !== composeDraftKey("u2", "c1") && key !== composeDraftKey("u1", null));
const text = (body: string, subject = "", aiBody: string | null = null) => ({ subject, body, aiBody });
const draft: ComposeDraft = { to: ["maya@work.io"], cc: [], bcc: [], channel: "email", tabs: { email: text("Coffee?", "Hi") } };
writeComposeDraft(s, key, draft, 1_000);
check("round-trips", isDeepStrictEqual(readComposeDraft(s, key, 2_000), draft));
check("expires after the TTL", readComposeDraft(s, key, 1_000 + COMPOSE_DRAFT_TTL_MS + 1) === null);
check("and the expired entry is removed", s.getItem(key) === null);
writeComposeDraft(s, key, { ...draft, tabs: { email: text("  "), sms: text("") } }, 1_000);
check("an empty draft is not stored", s.getItem(key) === null);
s.setItem(key, "{not json");
check("junk reads as nothing, and is removed", readComposeDraft(s, key) === null && s.getItem(key) === null);
s.setItem(key, JSON.stringify({ to: "nope", body: 5, savedAt: Date.now() }));
check("a wrong shape reads as nothing", readComposeDraft(s, key) === null);
const three: ComposeDraft = {
  ...draft,
  channel: "sms",
  tabs: { email: text("Coffee?", "Hi", "Coffee soon?"), linkedin: text("DM"), sms: text("Yo", "", "Yo!") },
  earlier: [
    { ...text("Set aside first", "Older"), to: ["bo@y.io"], cc: [], bcc: [] },
    { ...text("Set aside", "Old"), to: ["ada@x.io"], cc: [], bcc: [] },
  ],
};
writeComposeDraft(s, key, three);
check("round-trips three tabs, the channel, aiBody and the earlier email", isDeepStrictEqual(readComposeDraft(s, key), three));
writeComposeDraft(s, key, { ...three, tabs: {} });
check("earlier text alone is still kept", readComposeDraft(s, key)?.earlier?.[1]?.body === "Set aside");
s.setItem(key, JSON.stringify({ ...three, earlier: [{ body: 5 }, null, ...three.earlier!], savedAt: Date.now() }));
check("a malformed earlier entry is dropped on its own", isDeepStrictEqual(readComposeDraft(s, key), three));

const oldKey = key.replace(":v2:", ":v1:");
const v1 = JSON.stringify({ to: ["maya@work.io"], cc: [], bcc: [], subject: "Hi", body: "Coffee?", savedAt: 1_000 });
s.removeItem(key);
s.setItem(oldKey, v1);
check("a v1 record reads back as the email tab", oldKey !== key && isDeepStrictEqual(readComposeDraft(s, key, 2_000), draft));
check("a v1 record expires too", readComposeDraft(s, key, 1_000 + COMPOSE_DRAFT_TTL_MS + 1) === null && s.getItem(oldKey) === null);
s.setItem(oldKey, v1);
writeComposeDraft(s, key, { ...draft, tabs: {} });
check("emptying the draft doesn’t bring the v1 copy back", readComposeDraft(s, key, 2_000) === null);
s.setItem(oldKey, v1);
writeComposeDraft(s, key, draft);
clearComposeDraft(s, key);
check("clear removes both versions", s.getItem(key) === null && s.getItem(oldKey) === null);
const broken = {
  getItem() {
    throw new Error("denied");
  },
  setItem() {
    throw new Error("full");
  },
  removeItem() {
    throw new Error("denied");
  },
} as unknown as Storage;
check(
  "storage that throws never throws out",
  (() => {
    writeComposeDraft(broken, key, draft);
    clearComposeDraft(broken, key);
    return readComposeDraft(broken, key) === null;
  })()
);
// What each tab opens with, and undo (src/lib/compose-text.ts).
{
  const ada = { to: ["ada@x.io"], cc: [], bcc: [] };
  const bo = { to: ["bo@y.io"], cc: [], bcc: [] };
  const unsent = { ...ada, channel: "email" as const, tabs: { email: text("Old body", "Old subject") } };

  const plain = openTabs({ channel: "email", unsent, draft: false });
  check("opened with nothing, unsent text comes back", plain.tabs.email.now.body === "Old body" && !plain.startedEarlier && !plain.shouldDraft);
  const asked = openTabs({ channel: "email", unsent, draft: true });
  check("opened to draft, unsent text wins and nothing is drafted", asked.tabs.email.now.body === "Old body" && asked.startedEarlier && !asked.shouldDraft);
  const offered = openTabs({ channel: "email", unsent, stored: { channel: "email", body: "Overnight" }, draft: false });
  check("unsent text also wins over a stored draft", offered.tabs.email.now.body === "Old body" && offered.startedEarlier);
  const otherTab = openTabs({ channel: "linkedin", unsent, draft: true });
  check("an empty tab still drafts, and the email text waits", otherTab.shouldDraft && !otherTab.startedEarlier && otherTab.tabs.email.now.body === "Old body");
  const stored = openTabs({ channel: "email", unsent: null, stored: { channel: "email", body: "Overnight" }, draft: false });
  check("a stored draft shows and counts as Orbit's", stored.tabs.email.now.body === "Overnight" && stored.tabs.email.now.aiBody === "Overnight" && !stored.shouldDraft);
  const elsewhere = openTabs({ channel: "sms", unsent: null, stored: { channel: "email", body: "Overnight" }, draft: true });
  check("a stored draft for another channel is left alone", elsewhere.shouldDraft && elsewhere.tabs.email.now.body === "");

  let t = replaceText(openTabs({ channel: "email", unsent: null, draft: true }).tabs, "email", { subject: "S", body: "Draft" });
  t = replaceText(t, "email", { body: "Shorter" });
  t = typeText(t, "email", { body: "Shorter, by hand" });
  t = replaceText(t, "email", { body: "Warmer" });
  check("a revision keeps the subject and is not the person's edit", t.email.now.subject === "S" && t.email.now.aiBody === "Warmer");
  t = undoText(t, "email").tabs;
  check("the first Undo brings back the hand edit", t.email.now.body === "Shorter, by hand" && t.email.now.aiBody === "Shorter");
  t = undoText(t, "email").tabs;
  check("the second Undo is the original draft", t.email.now.body === "Draft");
  const both = replaceText(t, "linkedin", { body: "DM" });
  check("a draft for one tab leaves the others alone", both.email.now.body === "Draft");
  check("sending one tab keeps the other's text", clearTab(both, "email").linkedin.now.body === "DM" && clearTab(both, "email").email.now.body === "");
  const none = openTabs({ channel: "email", unsent: null, draft: false }).tabs;
  check("Undo with nothing to step back to changes nothing", undoText(none, "email").tabs === none);

  const recap = openTabs({ channel: "email", unsent, own: { subject: "Recap", body: "Notes" }, draft: false });
  check("the opener's own content shows first", recap.tabs.email.now.body === "Notes" && !recap.startedEarlier);
  const back = undoText(recap.tabs, "email");
  check("Undo brings the unsent text back with its own recipients", back.tabs.email.now.body === "Old body" && back.people?.to[0] === "ada@x.io");
  const kept = toStored(recap.tabs, bo, "email");
  check("closing keeps both, each with its own recipients", kept.tabs.email?.body === "Notes" && kept.to[0] === "bo@y.io" && kept.earlier?.[0]?.body === "Old body" && kept.earlier[0].to[0] === "ada@x.io");
  const again = openTabs({ channel: "email", unsent: kept, draft: false });
  check("…and the earlier one is still one Undo away next time", undoText(again.tabs, "email").tabs.email.now.body === "Old body");
  const sent = toStored(clearTab(recap.tabs, "email"), bo, "email");
  check("once the recap is sent, the earlier text is the draft again", sent.tabs.email?.body === "Old body" && sent.to[0] === "ada@x.io" && !sent.earlier);

  // Cosmo opens empty over a draft that already had one set aside: both still have a slot.
  const empty = openTabs({ channel: "email", unsent: kept, own: { subject: "", body: "" }, draft: false });
  const two = toStored(empty.tabs, bo, "email");
  check("an empty opener loses neither email", two.tabs.email?.body === "Notes" && two.to[0] === "bo@y.io" && two.earlier?.[0]?.body === "Old body");

  // Recap A over unsent X, then recap B over that, both closed unsent: X is still there.
  const overA = openTabs({ channel: "email", unsent, own: { subject: "A", body: "Recap A" }, draft: false });
  const savedA = toStored(overA.tabs, bo, "email");
  const overB = openTabs({ channel: "email", unsent: savedA, own: { subject: "B", body: "Recap B" }, draft: false });
  const third = openTabs({ channel: "email", unsent: toStored(overB.tabs, bo, "email"), draft: false });
  const first = undoText(third.tabs, "email");
  const second = undoText(first.tabs, "email");
  check("two openers later, Undo still reaches the first unsent email", first.tabs.email.now.body === "Recap A" && second.tabs.email.now.body === "Old body" && second.people?.to[0] === "ada@x.io");

  // The same recap opened again is the same email: once sent, no copy of it comes back.
  const open = (over: ComposeDraft | null, name: string) =>
    openTabs({ channel: "email", unsent: over, own: { subject: name, body: `Recap ${name}` }, draft: false }).tabs;
  const send = (tabs: ReturnType<typeof open>) => toStored(clearTab(tabs, "email"), bo, "email");
  const alone = send(open(toStored(open(null, "A"), bo, "email"), "A"));
  const overX = send(open(toStored(open(unsent, "A"), bo, "email"), "A"));
  check("reopening a recap then sending it leaves nothing of it", !alone.tabs.email && !alone.earlier && overX.tabs.email?.body === "Old body" && overX.to[0] === "ada@x.io" && !overX.earlier);
  const aThenB = toStored(open(toStored(open(null, "A"), bo, "email"), "B"), bo, "email");
  const aba = send(open(aThenB, "A"));
  check("recap A, B, A again, then send: B is left and not A", aba.tabs.email?.body === "Recap B" && !aba.earlier);

  // Undo that steps to another email must not cost the one on screen.
  const typed = typeText(recap.tabs, "email", { body: "Notes, and my own words" });
  const stepped = undoText(typed, "email", bo);
  const returned = undoText(stepped.tabs, "email", ada);
  check("stepping back to another email sets this one aside", stepped.tabs.email.now.body === "Old body" && returned.tabs.email.now.body === "Notes, and my own words" && returned.people?.to[0] === "bo@y.io");
  check("…and closing there keeps both", toStored(stepped.tabs, ada, "email").earlier?.[0]?.body === "Notes, and my own words");

  // Undo on the toast after a send, or after "Marked as sent".
  const gone = (body: string) => ({ ...text(body, "Sent", body), people: bo });
  const cleared = { tabs: openTabs({ channel: "email", unsent: null, draft: false }).tabs, people: ada };
  const back1 = putBack(cleared, "email", gone("Sent words"));
  check("an email taken back is unsent text again, for the same people", isDeepStrictEqual(back1.tabs.email.now, text("Sent words", "Sent", "Sent words")) && back1.people.to[0] === "bo@y.io");
  const newer = { tabs: replaceText(typeText(cleared.tabs, "email", { body: "Newer" }), "email", { body: "Newer, shorter" }), people: ada };
  const back2 = putBack(newer, "email", gone("Sent words"));
  const first2 = undoText(back2.tabs, "email", ada);
  const second2 = undoText(first2.tabs, "email", ada);
  check("with a newer email on screen, that one stays, and so do its own Undo steps", back2.tabs.email.now.body === "Newer, shorter" && back2.people === ada && first2.tabs.email.now.body === "Newer" && !first2.people);
  check("…and the one taken back is the step below them", second2.tabs.email.now.body === "Sent words" && second2.people?.to[0] === "bo@y.io" && second2.tabs.email.undo[0]?.body === "Newer");
  const dm = putBack({ tabs: typeText(cleared.tabs, "linkedin", { body: "Newer" }), people: ada }, "linkedin", gone("Sent words"));
  check("on LinkedIn both texts stay in the box, and Undo leaves the newer one", dm.tabs.linkedin.now.body === "Sent words\n\nNewer" && undoText(dm.tabs, "linkedin").tabs.linkedin.now.body === "Newer" && dm.people === ada);
}
// A different account signing in on the same browser (src/lib/local-data-owner.ts).
{
  const local = memory();
  const session = memory();
  check("the first account on a browser wipes nothing", forgetPreviousAccount("u1", [local, session]) === false);
  writeComposeDraft(local, composeDraftKey("u1", "c1"), draft, Date.now());
  local.setItem("orbit:meeting-notes:s1", "Maya is leaving Acme");
  local.setItem("orbit:kept-notifications:v1", "[]");
  local.setItem("orbit:chat-rail-open", "1");
  session.setItem("orbit:chat-send-resume", "{}");
  check("the same account coming back keeps its drafts", forgetPreviousAccount("u1", [local, session]) === false && local.getItem(composeDraftKey("u1", "c1")) !== null);
  check("a different account wipes the last one's data", forgetPreviousAccount("u2", [local, session]) === true);
  check("…drafts, notes and notifications are gone", local.getItem(composeDraftKey("u1", "c1")) === null && local.getItem("orbit:meeting-notes:s1") === null && local.getItem("orbit:kept-notifications:v1") === null);
  check("…from session storage too", session.getItem("orbit:chat-send-resume") === null);
  check("…and plain preferences stay", local.getItem("orbit:chat-rail-open") === "1");
  check("blocked storage never throws out", forgetPreviousAccount("u3", [broken]) === false);
}
console.log("\nAll compose-draft checks passed.");
