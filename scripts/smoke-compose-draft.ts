/**
 * The composer's text: what each tab opens with, undo, and the copy in localStorage
 * (account-scoped keys, TTL, shape validation, storage that throws). Run: npx tsx scripts/smoke-compose-draft.ts
 */
import {
  chatRecord,
  clearComposeDraft,
  composeDraftKey,
  COMPOSE_DRAFT_TTL_MS,
  keepHeld,
  readComposeDraft,
  readUnsent,
  recordOf,
  writeComposeDraft,
  type ComposeDraft,
} from "../src/lib/compose-draft";
import { canUndo, clearTab, hasOwnSubject, holdTo, openTabs, ownerOf, putBack, replaceText, toStored, typeText, undoText, type Held } from "../src/lib/compose-text";
import { isDeepStrictEqual } from "node:util";
import { editRequest, type ComposeRequest } from "../src/lib/compose-events";
import type { PendingSend } from "../src/lib/email/compose";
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
const text = (body: string, subject = "", aiBody: string | null = null, handed = false) => ({ subject, body, aiBody, handed });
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
check("a v1 record reads back as the email tab, handed in as nobody can say who wrote it", oldKey !== key && isDeepStrictEqual(readComposeDraft(s, key, 2_000), { ...draft, tabs: { email: text("Coffee?", "Hi", null, true) } }));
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
// The newest words the person had a hand in outlive the window, under whatever replaced them.
{
  const ada = { to: ["ada@x.io"], cc: [], bcc: [] };
  const bo = { to: ["bo@y.io"], cc: [], bcc: [] };
  const blank = openTabs({ channel: "email", unsent: null, draft: false }).tabs;
  const local = memory();
  /** Closes the window and reads back what the device kept. */
  const close = (tabs: typeof blank, people = ada, channel: "email" | "linkedin" = "email") => {
    writeComposeDraft(local, key, toStored(tabs, people, channel));
    return readComposeDraft(local, key);
  };
  const reopen = (unsent: ComposeDraft | null, own?: { subject: string; body: string }) => openTabs({ channel: "email", unsent, own, draft: false }).tabs;
  const mine = typeText(blank, "email", { subject: "My subject", body: "My words" });

  const drafted = reopen(close(replaceText(mine, "email", { subject: "S", body: "Draft" })));
  const typedBack = undoText(drafted, "email", ada);
  check("typed, drafted over, closed: Undo gives the typed words back", drafted.email.now.body === "Draft" && isDeepStrictEqual(typedBack.tabs.email.now, text("My words", "My subject")) && typedBack.people === null);
  const revised = reopen(close(replaceText(replaceText(mine, "email", { body: "Shorter" }), "email", { body: "Warmer" })));
  check("…the same after revisions, and the steps Orbit wrote end with the window", revised.email.undo.length === 1 && undoText(revised, "email").tabs.email.now.body === "My words");
  const dm = reopen(close(replaceText(typeText(blank, "linkedin", { body: "My DM" }), "linkedin", { body: "Draft DM" }), ada, "linkedin"));
  check("…and on another tab", undoText(dm, "linkedin").tabs.linkedin.now.body === "My DM" && dm.email.undo.length === 0);
  const edited = replaceText(typeText(replaceText(mine, "email", { body: "Draft" }), "email", { body: "Draft, by hand" }), "email", { body: "Warmer" });
  check("the newest one is kept, with what Orbit had written", isDeepStrictEqual(reopen(close(edited)).email.undo, [text("Draft, by hand", "My subject", "Draft")]));

  check("sending clears it with its tab", close(clearTab(drafted, "email")) === null && local.getItem(key) === null);
  const untouched = close(replaceText(replaceText(blank, "email", { body: "Draft" }), "email", { body: "Draft two" }));
  check("a draft nobody touched isn’t kept once replaced", reopen(untouched).email.undo.length === 0);
  const emptied = close(typeText(drafted, "email", { subject: "", body: "" }));
  check("it is worth keeping on its own", undoText(reopen(emptied), "email").tabs.email.now.body === "My words");

  local.setItem(key, JSON.stringify({ ...draft, savedAt: Date.now() }));
  const old = reopen(readComposeDraft(local, key));
  check("a record from before this still opens", old.email.now.body === "Coffee?" && old.email.undo.length === 0);
  const bad = { ...ada, channel: "email", tabs: { email: { ...text("Coffee?", "Hi"), typed: { body: 5 } } }, earlier: [{ ...text("Old"), ...bo, typed: "no" }], savedAt: Date.now() };
  local.setItem(key, JSON.stringify(bad));
  check("a malformed one costs only itself", isDeepStrictEqual(readComposeDraft(local, key), { ...ada, channel: "email", tabs: { email: text("Coffee?", "Hi") }, earlier: [{ ...text("Old"), ...bo }] }));

  // Two emails in one line: the words stay with the email they were typed for.
  const over = reopen(close(drafted), { subject: "Recap", body: "Notes" });
  const toDraft = undoText(over, "email", bo);
  const toMine = undoText(toDraft.tabs, "email", ada);
  check("a recap opened over it doesn’t show them as its own", toDraft.tabs.email.now.body === "Draft" && toDraft.people?.to[0] === "ada@x.io" && toMine.tabs.email.now.body === "My words" && toMine.people === null);
  const both = close(over, bo);
  const later = undoText(reopen(both), "email", bo);
  check("…nor after closing on the recap", later.tabs.email.now.body === "Draft" && undoText(later.tabs, "email", ada).tabs.email.now.body === "My words");
  const left = close(clearTab(reopen(both), "email"), bo);
  check("once the recap is sent, that email is the draft again, words and all", left?.to[0] === "ada@x.io" && !left.earlier && undoText(reopen(left), "email").tabs.email.now.body === "My words");
  check("…and sending that one clears them too", close(clearTab(reopen(left), "email")) === null);
  const own = replaceText(typeText(over, "email", { body: "Notes, and mine" }), "email", { body: "Shorter notes" });
  const line = reopen(close(own, bo));
  const step1 = undoText(line, "email", bo);
  const step2 = undoText(step1.tabs, "email", bo);
  check("it sits above text set aside from another email", step1.tabs.email.now.body === "Notes, and mine" && step1.people === null && step2.tabs.email.now.body === "Draft" && step2.people?.to[0] === "ada@x.io");
  const onlyWords = reopen(emptied, { subject: "Recap", body: "Notes" });
  const words = undoText(onlyWords, "email", bo);
  check("words left alone are set aside for their own people", words.tabs.email.now.body === "My words" && words.people?.to[0] === "ada@x.io");

  // Recap drafted over, then opened again and sent: it must not wait under the draft.
  const replaced = close(replaceText(reopen(null, { subject: "Recap", body: "Notes" }), "email", { body: "Draft" }), bo);
  const resent = close(clearTab(reopen(replaced, { subject: "Recap", body: "Notes" }), "email"), bo);
  check("a recap that was sent isn’t kept under the draft that replaced it", resent?.tabs.email?.body === "Draft" && reopen(resent).email.undo.length === 0);
  const takenBack = putBack({ tabs: reopen(emptied), people: ada }, "email", { ...text("Sent words", "Sent"), people: bo });
  const under = undoText(takenBack.tabs, "email", takenBack.people);
  check("a send taken back over them leaves them theirs", takenBack.tabs.email.now.body === "Sent words" && under.tabs.email.now.body === "My words" && under.people?.to[0] === "ada@x.io");
}
// "Draft again" replaces Orbit's own subject and never the person's, before or after closing.
{
  const ada = { to: ["ada@x.io"], cc: [], bcc: [] };
  const bo = { to: ["bo@y.io"], cc: [], bcc: [] };
  const local = memory();
  const blank = openTabs({ channel: "email", unsent: null, draft: false }).tabs;
  const reopen = (tabs: typeof blank) => {
    writeComposeDraft(local, key, toStored(tabs, ada, "email"));
    return openTabs({ channel: "email", unsent: readComposeDraft(local, key), draft: false }).tabs;
  };
  /** Whose the subject is, in the window and again after closing it. */
  const whose = (tabs: typeof blank) => [tabs, reopen(tabs)].map((t) => (hasOwnSubject(t.email.now) ? "theirs" : "Orbit’s")).join();
  const orbits = "Orbit’s,Orbit’s";
  const theirs = "theirs,theirs";

  const drafted = replaceText(blank, "email", { subject: "New role", body: "Draft" });
  check("a subject Orbit wrote stays Orbit’s after closing", whose(drafted) === orbits, whose(drafted));
  check("…and after a revision that leaves it as it was", whose(replaceText(drafted, "email", { subject: "New role", body: "Shorter" })) === orbits);
  const overnight = openTabs({ channel: "email", unsent: null, stored: { channel: "email", subject: "New role", body: "Overnight" }, draft: false }).tabs;
  check("…and when a draft Orbit already had brought it", whose(overnight) === orbits);
  const mine = typeText(drafted, "email", { subject: "Mine" });
  check("one typed over it is theirs", whose(mine) === theirs);
  check("…and after a revision hands it back, or a draft leaves it alone", whose(replaceText(mine, "email", { subject: "Mine", body: "Shorter" })) === theirs && whose(replaceText(mine, "email", { body: "Draft two" })) === theirs);
  check("…and once Undo steps back to it", whose(undoText(reopen(replaceText(mine, "email", { subject: "Two", body: "Two" })), "email").tabs) === theirs);
  check("one typed before any draft is theirs", whose(typeText(blank, "email", { subject: "Mine" })) === theirs);
  const recap = openTabs({ channel: "email", unsent: toStored(drafted, ada, "email"), own: { subject: "Recap", body: "Notes" }, draft: false }).tabs;
  check("so is one an opener brings, and the email set aside keeps its own", whose(recap) === theirs && whose(undoText(reopen(recap), "email", bo).tabs) === orbits);

  // Their subject is their text too, when it is the only part of Orbit's draft they changed.
  const lost = replaceText(reopen(mine), "email", { subject: "Two", body: "Draft two" });
  const found = undoText(reopen(lost), "email").tabs.email.now;
  check("a subject typed over a draft outlives the next draft and closing", found.subject === "Mine" && found.body === "Draft", JSON.stringify(found));
  const steps = (tabs: typeof blank) => reopen(tabs).email.undo.map((t) => `${t.subject}/${t.body}`).join();
  const words = replaceText(typeText(blank, "email", { subject: "Mine", body: "My words" }), "email", { body: "Draft" });
  check("…but never takes the place of words they typed", steps(replaceText(words, "email", { subject: "Two", body: "Draft two" })) === "Mine/My words");
  check("…and isn’t kept while it is still on screen", steps(replaceText(mine, "email", { body: "Draft two" })) === "");
  check("a draft nobody touched still isn’t kept, subject and all", steps(replaceText(drafted, "email", { subject: "Two", body: "Draft two" })) === "");
  const bare = typeText(blank, "email", { subject: "Mine" });
  check("one typed over an empty message comes back from a new draft", steps(replaceText(bare, "email", { subject: "Two", body: "Draft" })) === "Mine/");
  check("…and a draft that kept it adds no step that would only empty the message", steps(replaceText(bare, "email", { body: "Draft" })) === "");

  local.setItem(key, JSON.stringify({ ...draft, savedAt: Date.now() }));
  const old = readComposeDraft(local, key);
  check("a record from before this loads, its subject theirs", isDeepStrictEqual(old, draft) && hasOwnSubject(old!.tabs.email!));
  // Orbit wrote all of this one, but nothing says so of its subject.
  const before = openTabs({ channel: "email", unsent: { ...draft, tabs: { email: text("Draft", "New role", "Draft") } }, draft: false }).tabs;
  check("…so a new draft over it costs one extra Undo, to text that isn’t on screen", steps(replaceText(before, "email", { subject: "Two", body: "Draft two" })) === "New role/Draft");
  check("…and “Draft again” none", steps(replaceText(before, "email", { body: "Draft two" })) === "");
  const odd = { ...text("Coffee?", "Hi"), aiSubject: 5 };
  const plain = text("Coffee?", "Hi");
  local.setItem(key, JSON.stringify({ ...draft, tabs: { email: { ...odd, typed: odd } }, earlier: [{ ...odd, ...bo }], savedAt: Date.now() }));
  check("one that can’t be read costs only itself", isDeepStrictEqual(readComposeDraft(local, key), { ...draft, tabs: { email: { ...plain, typed: plain } }, earlier: [{ ...plain, ...bo }] }));
}
// In a new message, LinkedIn and Text words are the picked person's own (src/lib/compose-draft.ts).
{
  const gil = { email: "gil@x.io", contactId: "gil" };
  const bo = { email: "bo@y.io", contactId: "bo" };
  const to = (...list: string[]) => ({ to: list, cc: [], bcc: [] });
  const local = memory();
  const stored = (contactId: string | null) => readComposeDraft(local, composeDraftKey("u1", contactId));
  /** A window over the device, as the dialog runs one: every change goes through `keepHeld`. */
  const open = (contactId: string | null, own?: { subject: string; body: string }, people = to()) => {
    const unsent = readUnsent(local, "u1", contactId);
    const { tabs, picks } = openTabs({ channel: "email", unsent, own, draft: false });
    let held: Held = { tabs, picks, people: own || !unsent ? people : unsent, channel: unsent?.channel ?? "email" };
    const change = (fn: (h: Held) => Held) => (held = keepHeld(local, "u1", contactId, held, fn(held)));
    if (own) change((h) => ({ ...h }));
    return {
      now: () => held,
      words: () => held.tabs.linkedin.now.body,
      change,
      type: (body: string) => change((h) => ({ ...h, channel: "linkedin", tabs: typeText(h.tabs, "linkedin", { body }) })),
      pick: (p: typeof gil) => change((h) => ({ ...h, people: to(...h.people.to, p.email), picks: [...h.picks, p] })),
      address: (...list: string[]) => change((h) => ({ ...h, people: to(...list) })),
    };
  };
  const older = { ...text("Set aside", "Old"), ...to("ada@x.io") };
  const own: ComposeDraft = { ...to("gil@x.io"), channel: "email", tabs: { email: text("Gil’s email", "Hi"), linkedin: text("Hi Gil") }, earlier: [older] };
  writeComposeDraft(local, composeDraftKey("u1", "gil"), own, Date.now() - 60_000);
  const before = local.getItem(composeDraftKey("u1", "gil"));

  const message = open(null);
  message.pick(gil);
  check("picking someone shows the words already in their record", message.words() === "Hi Gil" && message.now().tabs.email.now.body === "");
  message.change((h) => ({ ...h, tabs: typeText(h.tabs, "email", { body: "A new email" }) }));
  check("writing the email leaves their record alone", local.getItem(composeDraftKey("u1", "gil")) === before);
  message.type("Hi Gil, again");
  check("edits go back there, and their own email stays as it was", isDeepStrictEqual(stored("gil"), { ...own, tabs: { ...own.tabs, linkedin: text("Hi Gil, again") } }));
  check("the new message’s record holds the email and none of the words", stored(null)?.tabs.email?.body === "A new email" && !local.getItem(composeDraftKey("u1", null))!.includes("Hi Gil"));

  message.address();
  check("taking them out of To takes the words off the screen", message.words() === "" && stored("gil")?.tabs.linkedin?.body === "Hi Gil, again");
  message.pick(bo);
  check("the next person sees none of them", message.words() === "" && message.now().tabs.linkedin.undo.length === 0);
  message.type("Hi Bo");
  message.address("bo@y.io", "gil@x.io");
  check("with both in To they are still the first one’s", message.words() === "Hi Bo");
  message.address("gil@x.io");
  check("a change of person swaps them", message.words() === "Hi Gil, again" && stored("bo")?.tabs.linkedin?.body === "Hi Bo");

  message.change((h) => ({ ...h, tabs: clearTab(h.tabs, "email") }));
  const back = readUnsent(local, "u1", null);
  check("with no email written, a new message still comes back to them, that tab and the words", back?.channel === "linkedin" && back.to[0] === "gil@x.io" && open(null).words() === "Hi Gil, again" && ownerOf(null, open(null).now(), "linkedin") === "gil");

  const recap = open(null, { subject: "Recap", body: "Notes" }, to("bo@y.io"));
  check("a recap opened over it shows none of them, whoever it is to", recap.words() === "" && ownerOf(null, recap.now(), "linkedin") === undefined && !local.getItem(composeDraftKey("u1", null))!.includes("Gil"));
  recap.change((h) => ({ ...h, tabs: clearTab(h.tabs, "email"), people: to() }));
  check("…and once it is sent they are still in their own record", readUnsent(local, "u1", null) === null && open("gil").words() === "Hi Gil, again");

  // Marked as sent to Gil, then undone while the window shows Bo.
  const sent = { ...text("Hi Gil, again"), people: to("gil@x.io") };
  open("gil").change((h) => ({ ...h, tabs: clearTab(h.tabs, "linkedin") }));
  const other = open(null);
  other.pick(bo);
  check("an Undo belongs to the person it was for, not to whoever is on screen", ownerOf(null, other.now(), "linkedin") === "bo" && ownerOf("gil", open("gil").now(), "linkedin") === "gil" && ownerOf(null, other.now(), "email") === null);
  open("gil").change((h) => ({ ...h, ...putBack(h, "linkedin", sent) }));
  check("…so each has only their own", open("gil").words() === "Hi Gil, again" && other.words() === "Hi Bo" && stored("bo")?.tabs.linkedin?.body === "Hi Bo" && stored("gil")?.tabs.email?.body === "Gil’s email");

  // An email set aside must not take the place of the person the words are for.
  local.clear();
  writeComposeDraft(local, composeDraftKey("u1", null), { ...to("ada@x.io"), channel: "email", tabs: { email: text("For Ada") } });
  const over = open(null, { subject: "", body: "" });
  over.pick(gil);
  over.type("Hi Gil");
  const again = open(null);
  check("they come back ahead of an email that was set aside", again.now().people.to[0] === "gil@x.io" && again.words() === "Hi Gil");
  again.change((h) => {
    const { tabs, people } = undoText(h.tabs, "email", h.people);
    return { ...h, tabs, people: people ?? h.people };
  });
  check("…which is one Undo away, and doesn’t show them", again.now().tabs.email.now.body === "For Ada" && again.words() === "" && stored("gil")?.tabs.linkedin?.body === "Hi Gil");

  local.clear();
  open(null).pick(gil);
  check("someone picked and nothing written leaves nothing", local.length === 0);
  const waiting = open(null);
  waiting.pick(gil);
  waiting.type("Hi Gil");
  open("gil").change((h) => ({ ...h, tabs: clearTab(h.tabs, "linkedin") }));
  check("words sent from their own window don’t leave a new message addressed to them", readUnsent(local, "u1", null) === null);
  const general = composeDraftKey("u1", null);
  local.setItem(general, JSON.stringify({ ...to("gil@x.io"), channel: "linkedin", tabs: { email: text("Mail"), linkedin: text("Hi Gil") }, savedAt: Date.now() }));
  check("a new message stored before this reads, without the words", open(null).now().tabs.email.now.body === "Mail" && open(null).words() === "");
  local.setItem(general, JSON.stringify({ ...to("gil@x.io"), channel: "email", tabs: { email: text("Mail") }, lender: { email: 5 }, savedAt: Date.now() }));
  check("a malformed person costs only itself", isDeepStrictEqual(readUnsent(local, "u1", null)?.lender, undefined) && open(null).now().tabs.email.now.body === "Mail");
}
// A draft from a chat answer: the answer's text is the newest, and it has a record of its own.
{
  const U = "u1";
  const C = "c1";
  const M = "m1";
  const chat = { messageId: M, draft: "0" };
  const ben = { to: ["ben@acme.example.com"], cc: [], bcc: [] };
  const stored = { channel: "email" as const, subject: "Berlin", body: "Now", aiBody: "First" };
  const kept = (now: ReturnType<typeof text>): ComposeDraft => ({ ...ben, channel: "sms", tabs: { email: now } });
  const open = (unsent: ComposeDraft | null, over: { subject?: string; body?: string } = {}) =>
    openTabs({ channel: "email", unsent, stored: { ...stored, ...over }, draft: false, storedWins: true });

  const { tabs, startedEarlier, shouldDraft } = open(kept(text("Older", "Mine")));
  const { now } = tabs.email;
  check("the answer's text opens, with Orbit's own kept to compare", now.body === "Now" && now.aiBody === "First" && !startedEarlier && !shouldDraft);
  check("an older copy on the device is one Undo away, not on screen", undoText(tabs, "email").tabs.email.now.body === "Older");
  const same = open(kept(text(" Now\n", "Mine", "First")), { subject: undefined }).tabs.email;
  check("the same text on the device keeps the device's subject and draft", same.now.subject === "Mine" && same.now.aiBody === "First" && same.undo.length === 0);
  const redrafted = open(kept(text("Now", "Berlin", "Now"))).tabs.email;
  check("…also when Orbit wrote it again in the composer", redrafted.now.aiBody === "Now" && redrafted.undo.length === 0);
  const renamed = open(kept(text("Now", "Mine", "First"))).tabs.email;
  check("a subject changed in the answer counts as a change", renamed.now.subject === "Berlin" && renamed.undo.at(-1)?.subject === "Mine");
  const edited = open(kept(text("Older", "Mine")), { subject: undefined }).tabs.email;
  check("when the answer has no subject of its own, the device's stays", edited.now.body === "Now" && edited.now.subject === "Mine" && hasOwnSubject(edited.now));
  const first = open(null);
  check("with nothing on the device it just opens", first.tabs.email.now.body === "Now" && first.tabs.email.undo.length === 0 && !first.startedEarlier);

  const s = memory();
  writeComposeDraft(s, composeDraftKey(U, C), kept(text("Half written")));
  writeComposeDraft(s, composeDraftKey(U, chatRecord(C, chat)), kept(text("Chat")));
  check("a chat draft and a half-written message to the same person are kept apart", readUnsent(s, U, chatRecord(C, chat))!.tabs.email!.body === "Chat" && readUnsent(s, U, C)!.tabs.email!.body === "Half written");
  check("two drafts in one answer are kept apart", chatRecord(C, { ...chat, draft: "0" }) !== chatRecord(C, { ...chat, draft: "1" }));
  check("a chat record names the answer, the person and the draft", recordOf({ contactId: C, chat }) === "chat:m1:c1:0");
  s.setItem("orbit:owner", U);
  check("signing out clears chat records too", forgetPreviousAccount("other", [s]) && s.length === 1);

  const waiting: PendingSend = {
    id: "s1", status: "queued", subject: "Berlin", to: ben.to, sendAt: "2026-12-29T09:00:00.000Z", failureKind: null, origin: "chat",
    chatMessageId: null, bodyText: "Now", scheduledFor: "2026-12-29T09:00:00.000Z", retrying: false, attachments: [], replyKey: null,
  };
  check("Edit on a waiting chat email keeps its answer", editRequest(C, { ...waiting, chatMessageId: M }).chat?.messageId === M && editRequest(C, { ...waiting, chatMessageId: null }).chat === undefined);
  const again = editRequest(C, { ...waiting, origin: "follow_up", replyKey: "copy:s1" });
  check("…and Edit on any other brings what it always did", again.contactId === C && again.to === ben.to && again.subject === "Berlin" && again.body === "Now" && again.replyTo === "copy:s1" && again.origin === "follow_up" && editRequest(C, waiting).origin === undefined);

  // The email is cancelled by then, so what Edit leaves behind goes where "Message" on their page finds it.
  // That record may also hold emails set aside for other people, which a window to one person can't show.
  const ada = { to: ["ada@x.example.com"], cc: ["bo@x.example.com"], bcc: [] };
  const edit = editRequest(C, { ...waiting, chatMessageId: M });
  let local = memory();
  /** A window over the device, as the dialog runs one. */
  const openWindow = (request: ComposeRequest) => {
    const record = recordOf(request);
    const unsent = readUnsent(local, U, record);
    const own = request.body ? { subject: request.subject!, body: request.body } : null;
    const fixed = Boolean(request.chat);
    const { tabs, picks } = openTabs({ channel: "email", unsent, own, stored: request.stored, draft: false, storedWins: fixed });
    let held: Held = { tabs, picks, people: own || !unsent ? ben : unsent, channel: "email" };
    const change = (fn: (h: Held) => Held) => (held = keepHeld(local, U, record, held, fixed ? holdTo(held.people, fn(held)) : fn(held)));
    if (own) change((h) => h);
    return {
      change,
      type: (body: string) => change((h) => ({ ...h, tabs: typeText(h.tabs, "email", { body }) })),
      undo: () => change((h) => { const back = undoText(h.tabs, "email", h.people, fixed); return { ...h, tabs: back.tabs, people: back.people ?? h.people }; }),
      offersUndo: () => canUndo(held.tabs.email, fixed),
      steps: () => held.tabs.email.undo.length,
      body: () => held.tabs.email.now.body,
      shows: () => `${held.tabs.email.now.body} > ${[held.people.to, held.people.cc].flat()}`,
      /** Hands back what Undo on the toast does to the window that is up by then. */
      send: () => {
        const sent = { ...held.tabs.email.now, people: held.people };
        change((h) => ({ ...h, tabs: clearTab(h.tabs, "email"), people: ben }));
        return (up: { change: typeof change }) => void up.change((h) => ({ ...h, ...putBack(h, "email", sent) }));
      },
    };
  };
  const message = () => openWindow({ contactId: C });
  const holding = (draft: ComposeDraft) => writeComposeDraft((local = memory()), composeDraftKey(U, C), draft);
  const toBen = "ben@acme.example.com";
  const toAda = "ada@x.example.com,bo@x.example.com";

  check("Edit names no draft, so its text is in the person’s own record", recordOf(edit) === C && recordOf({ contactId: null }) === null);
  openWindow(edit).type("Changed");
  check("closed without sending, the edited text is what their ordinary window opens", message().shows() === `Changed > ${toBen}`, message().shows());

  const forAda: ComposeDraft = { ...ada, channel: "email", tabs: { email: text("For Ada", "Hi") } };
  holding(forAda);
  const editing = openWindow(edit);
  check("an email set aside for others is not offered under this person’s address", editing.shows() === `Now > ${toBen}` && !editing.offersUndo());
  editing.type("Changed");
  editing.change((h) => ({ ...h, tabs: replaceText(h.tabs, "email", { body: "Shorter" }) }));
  const own = editing.offersUndo();
  editing.undo();
  check("…while Undo still steps back through the edits, and stops above it", own && editing.shows() === `Changed > ${toBen}` && !editing.offersUndo());
  const ordinary = message();
  ordinary.undo();
  check("…and the ordinary window still offers it, to its own people", ordinary.shows() === `For Ada > ${toAda}`, ordinary.shows());

  holding(forAda);
  const sending = openWindow(edit);
  const takeBack = sending.send();
  check("once the edit is sent, it is the draft again, to its own people", message().shows() === `For Ada > ${toAda}`, message().shows());
  takeBack(sending);
  const after = message();
  const taken = after.shows();
  after.undo();
  check("taken back, the edit is on top and the other one still under it", taken === `Now > ${toBen}` && after.shows() === `For Ada > ${toAda}`, `${taken} / ${after.shows()}`);

  holding({ ...ben, channel: "email", tabs: { email: text("Half written", "Hi") } });
  const over = openWindow(edit);
  check("a half-written message to the same person waits under the edit, and isn’t sent as the answer’s", over.shows() === `Now > ${toBen}` && !over.offersUndo());
  over.send();
  check("…and is still there once the edit is sent", message().shows() === `Half written > ${toBen}`, message().shows());

  // Sent from the ordinary window just before, and taken back while the chat window is the one that is up.
  holding(forAda);
  const undoAda = message().send();
  const up = openWindow(edit);
  up.send();
  undoAda(up);
  check("an email to others taken back into a chat window doesn’t show there", up.shows() === ` > ${toBen}` && !up.offersUndo(), up.shows());
  check("…and keeps its own people", message().shows() === `For Ada > ${toAda}`, message().shows());

  // Undo in a chat window tells the answer what it stepped to, so what it left may have no other copy.
  const older = text("Older, mine", "Berlin", "Draft one");
  const oldest = text("Oldest, mine", "Berlin", "Draft zero");
  const answer = (body: string, aiBody: string): ComposeRequest => ({ contactId: C, chat, stored: { channel: "email", subject: "Berlin", body, aiBody } });
  const chatHolding = (email: NonNullable<ComposeDraft["tabs"]["email"]>) =>
    writeComposeDraft((local = memory()), composeDraftKey(U, chatRecord(C, chat)), { ...ben, channel: "email", tabs: { email } });
  const onDevice = (record: string) => {
    const bodies: string[] = [];
    for (let at = readUnsent(local, U, record)?.tabs.email; at; at = at.typed) bodies.push(at.body);
    return bodies.sort().join(", ");
  };
  const three = "Newer, mine, Older, mine, Oldest, mine";
  // After a reload the answer passes the text it saved as Orbit's too: it can't tell whose it is.
  for (const [when, aiBody] of [["", "Draft one"], [", also after a reload", "Newer, mine"]]) {
    chatHolding(older);
    const two = openWindow(answer("Newer, mine", aiBody));
    two.undo();
    check(`Undo to the device’s copy leaves the answer’s text on the device${when}`, two.body() === "Older, mine" && onDevice(chatRecord(C, chat)) === "Newer, mine, Older, mine", onDevice(chatRecord(C, chat)));
    two.undo();
    check(`…and a second Undo brings it back${when}`, two.body() === "Newer, mine");

    chatHolding({ ...older, typed: oldest });
    let up = openWindow(answer("Newer, mine", aiBody));
    const line = up.steps();
    const seen = Array.from({ length: 7 }, () => {
      up.undo();
      const at = `${up.body()}: ${up.steps() === line && onDevice(chatRecord(C, chat)) === three}`;
      // Closed there, once the answer has been told.
      up = openWindow(answer(up.body(), up.body()));
      return at;
    });
    check(`three texts go round and none is ever lost, however often it is pressed${when}`, isDeepStrictEqual(seen, [0, 1, 2, 3, 4, 5, 6].map((i) => `${["Older", "Oldest", "Newer"][i % 3]}, mine: true`)), seen.join(" | "));
  }
  // The answer folds blank lines when it saves, so its copy of one text differs from the device's.
  chatHolding(text("One\n\n\nTwo", "Berlin", "Draft one"));
  const tidied = Array.from({ length: 4 }, () => {
    const again = openWindow(answer("One\n\nTwo", "One\n\nTwo"));
    again.undo();
    return `${again.body() === "One\n\n\nTwo"} ${again.steps()}`;
  });
  check("opening over the same text again and again adds no steps", isDeepStrictEqual(tidied, Array(4).fill("true 1")), tidied.join(" | "));
  chatHolding({ ...older, typed: oldest });
  openWindow(answer("Newer, mine", "Newer, mine")).type("Newest, mine");
  check("typing over the answer’s text costs none of what was under it", onDevice(chatRecord(C, chat)) === "Newest, mine, Older, mine, Oldest, mine", onDevice(chatRecord(C, chat)));
  local = memory();
  openWindow(answer("Newer, mine", "Newer, mine")).change((h) => ({ ...h, tabs: replaceText(h.tabs, "email", { body: "Shorter" }) }));
  const shorter = openWindow(answer("Shorter", "Shorter"));
  shorter.undo();
  check("text a reloaded answer brought outlives the change Orbit made to it", shorter.body() === "Newer, mine", shorter.body());

  holding(forAda);
  const edits = openWindow(edit);
  edits.type("Changed");
  edits.change((h) => ({ ...h, tabs: replaceText(h.tabs, "email", { body: "Shorter" }) }));
  edits.type("Shorter, mine");
  const went = Array.from({ length: 5 }, () => (edits.undo(), `${edits.shows()} ${edits.steps()}`));
  check("going round never reaches an email for others, or adds steps", isDeepStrictEqual(went, [0, 1, 2, 3, 4].map((i) => `${i % 2 ? "Shorter, mine" : "Changed"} > ${toBen} 2`)), went.join(" | "));

  holding({ ...ben, channel: "email", tabs: { email: { ...older, typed: oldest } } });
  const plain = message();
  plain.undo();
  check("in the ordinary window Undo is still one way, on the device too", plain.body() === "Oldest, mine" && plain.steps() === 0 && onDevice(C) === "Oldest, mine", onDevice(C));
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
