/**
 * The composer's rules: which tabs are offered, which one opens, how the drafter hears the
 * "What's this about?" line, and which text is known to be typed by the person.
 * Run: npx tsx scripts/smoke-composer-rules.ts
 */
import {
  aboutPayload,
  asksIfSent,
  CHANNEL_LIMIT,
  channelsFor,
  missingDetail,
  offeredChannel,
  onlyCopies,
  openingChannel,
  reaches,
} from "../src/lib/compose-channels";
import { composeDraftKey, readComposeDraft, writeComposeDraft } from "../src/lib/compose-draft";
import {
  copiedFrom,
  onlyTyped,
  openTabs,
  putBack,
  replaceText,
  toStored,
  typeText,
  undoText,
  writtenOf,
  type ComposeTabs,
  type ComposeText,
} from "../src/lib/compose-text";
import type { Mailbox, SendCapability } from "../src/lib/email/sender";
import { pickSendChoice, sendRows, WINDOW_SUPPORT, windowLink } from "../src/lib/email/send-choices";
import { LINKEDIN_DM_MAX, SMS_MAX } from "../src/lib/message-format";
import { buildMailtoUrl, buildSmsUrl } from "../src/lib/outreach-channels";

function check(label: string, ok: boolean) {
  if (!ok) throw new Error(`${label} failed`);
  console.log(`  ok  ${label}`);
}

console.log("opening tab");
const all = { email: true, linkedin: true, sms: true };
const base = { lastUsed: null, has: all };
check("the opener's tab wins", openingChannel({ ...base, asked: "sms", unsent: "email", lastUsed: "linkedin" }) === "sms");
check("then the tab unsent text was left on", openingChannel({ ...base, unsent: "linkedin", lastUsed: "email" }) === "linkedin");
check("then the last one used", openingChannel({ ...base, lastUsed: "linkedin" }) === "linkedin");
check("then the first with details", openingChannel({ ...base, has: { email: false, linkedin: false, sms: true } }) === "sms");
check("nobody saved: email", openingChannel({ ...base, has: null }) === "email");
check("no details at all: email", openingChannel({ ...base, has: { email: false, linkedin: false, sms: false } }) === "email");

console.log("tabs offered");
const person = { personId: "c1", personEmails: ["ada@x.io", "ada@home.io"] };
const to = (...list: string[]) => ({ to: list, cc: [], bcc: [] });
check("one saved person: all three", channelsFor({ ...person, people: to("ada@home.io") }).length === 3);
check("typed with capitals and spaces is still theirs", channelsFor({ ...person, people: to(" Ada@X.io ") }).length === 3);
check("a saved person with no address: all three", channelsFor({ personId: "c1", personEmails: [], people: to() }).length === 3);
check("two people: email only", channelsFor({ ...person, people: to("ada@x.io", "bo@y.io") }).join() === "email");
check("someone in Cc: email only", channelsFor({ ...person, people: { ...to("ada@x.io"), cc: ["bo@y.io"] } }).join() === "email");
check("someone in Bcc: email only", channelsFor({ ...person, people: { ...to(), bcc: ["bo@y.io"] } }).join() === "email");
check("a typed address: email only", channelsFor({ ...person, people: to("new@z.io") }).join() === "email");
check("nobody: email only", channelsFor({ personId: null, personEmails: [], people: to() }).join() === "email");
check("the opening tab stays when it is offered", offeredChannel("linkedin", channelsFor({ ...person, people: to("ada@x.io") })) === "linkedin");
check("…and is Email when it isn't", offeredChannel("linkedin", channelsFor({ ...person, people: to("bo@y.io") })) === "email");

console.log("limits and missing details");
check(
  "limits",
  CHANNEL_LIMIT.email === null && CHANNEL_LIMIT.linkedin === LINKEDIN_DM_MAX && CHANNEL_LIMIT.sms === SMS_MAX
);
const none = { email: false, linkedin: false, sms: false };
check("nothing missing", missingDetail("sms", all) === null);
check("no email", missingDetail("email", none) === "No email address saved");
check("no LinkedIn", missingDetail("linkedin", none) === "No LinkedIn profile saved");
check("no phone", missingDetail("sms", none) === "No phone number saved");

console.log("did you send it");
const { personEmails } = person;
check("no address saved or typed: an email can only be copied", onlyCopies({ personEmails: [], to: [] }));
check("…until one is typed", !onlyCopies({ personEmails: [], to: ["new@z.io"] }));
check("with an address saved, an empty To waits for one", !onlyCopies({ personEmails, to: [] }));
check("nobody saved: nothing to copy for", !onlyCopies({ personEmails: null, to: [] }));
check("one of their addresses in To reaches them, however it is typed", reaches(personEmails, ["bo@y.io", " Ada@Home.io "]) && !reaches(personEmails, ["bo@y.io"]) && !reaches([], []));
const asks = (channel: "email" | "linkedin" | "sms", emails: string[] | null, ...list: string[]) => asksIfSent({ channel, personEmails: emails, to: list });
check("an email to them asks", asks("email", personEmails, "ada@x.io"));
check("an email to someone else doesn’t: it would be logged on the wrong person", !asks("email", personEmails, "bo@y.io"));
check("someone with no address saved: any email asks", asks("email", [], "new@z.io") && asks("email", []));
check("LinkedIn and Text always go to them", asks("linkedin", personEmails, "bo@y.io") && asks("sms", []));
check("nobody saved: nowhere to log it", !asks("email", null, "ada@x.io") && !asks("linkedin", null));

console.log("about");
check("an opener's reason is a hint", JSON.stringify(aboutPayload({ text: "Ask for an intro", by: "opener" })) === '{"about":"Ask for an intro"}');
check("your words are the purpose", JSON.stringify(aboutPayload({ text: " Ask for a referral ", by: "you" })) === '{"purpose":"Ask for a referral"}');
check("Orbit's own pick is not sent back, so it can pick again", JSON.stringify(aboutPayload({ text: "Say hi", by: "orbit" })) === "{}");
check("cleared: nothing", JSON.stringify(aboutPayload({ text: "  ", by: "you" })) === "{}");

console.log("send menu");
const box = (id: Mailbox["id"], canSend = true): Mailbox => ({ id, email: "me@x.io", canSend, needsReauth: !canSend });
const context = { dailyCap: 50, usedToday: 0, defaultProvider: null, outlookAvailable: true };
const connected = (...mailboxes: Mailbox[]): SendCapability =>
  ({ ...context, ok: true, provider: "gmail", fromEmail: "me@x.io", remainingToday: 50, mailboxes });
const unconnected: SendCapability = { ...context, ok: false, reason: "not_connected", provider: null, mailboxes: [] };
const capped: SendCapability = { ...context, ok: false, reason: "cap_reached", provider: null, mailboxes: [box("gmail")] };
const menu = { capability: connected(box("gmail")), people: to("ada@x.io"), files: 0, replying: false };
const rows = sendRows(menu);
check(
  "labels",
  sendRows({ ...menu, capability: connected(box("gmail"), box("outlook")) }).map((r) => r.label).join() ===
    "Send from Gmail,Send from Outlook,Open in Gmail,Open in my mail app"
);
check("Outlook's window is untested, so it is never offered", !WINDOW_SUPPORT.open_outlook.works && rows.every((r) => r.id !== "open_outlook"));
check("a mailbox that can't send gets no row", sendRows({ ...menu, capability: connected(box("gmail", false)) }).every((r) => r.group === "window"));
const demo: SendCapability = { ...context, ok: true, provider: "demo", fromEmail: "demo@x.io", remainingToday: 50, mailboxes: [] };
const demoRows = sendRows({ ...menu, capability: demo });
check("demo: one Gmail row, then the windows", demoRows.map((r) => `${r.id}:${r.off}`).join() === "gmail:null,open_gmail:null,open_mail:null");
check("demo: it is the one picked", pickSendChoice(demoRows, null, null)?.id === "gmail");
check("demo: still one row with mailboxes connected", sendRows({ ...menu, capability: { ...demo, mailboxes: [box("gmail"), box("outlook")] } }).filter((r) => r.group === "orbit").length === 1);
check("Gmail connected: Orbit sends from it", pickSendChoice(rows, null, "gmail")?.id === "gmail");
check("nothing connected: Gmail's window", pickSendChoice(sendRows({ ...menu, capability: unconnected }), null, null)?.id === "open_gmail");
check("the remembered row", pickSendChoice(rows, "open_mail", "gmail")?.id === "open_mail");
check("a remembered row that is gone: the default", pickSendChoice(rows, "outlook", "gmail")?.id === "gmail");
check("junk remembered: the first that is on", pickSendChoice(rows, "nonsense", null)?.id === "gmail");

const offs = (over: Partial<typeof menu>, group: "orbit" | "window") =>
  sendRows({ ...menu, ...over }).filter((r) => r.group === group).map((r) => r.off);
const allOff = (list: (string | null)[], why: string) => list.length > 0 && list.every((o) => o === why);
check("files: no window can carry them", allOff(offs({ files: 1 }, "window"), "Can’t carry attachments"));
check("and with no mailbox nothing can be picked", pickSendChoice(sendRows({ ...menu, capability: unconnected, files: 1 }), "open_gmail", null) === null);
check("a remembered row that is off: the default", pickSendChoice(sendRows({ ...menu, files: 1 }), "open_gmail", "gmail")?.id === "gmail");
check("a reply: no window can continue it", allOff(offs({ replying: true }, "window"), "Can’t continue a thread"));
check("daily limit: Orbit's rows are off", allOff(offs({ capability: capped }, "orbit"), "You’ve reached today’s email limit"));
check("daily limit: the windows are on", offs({ capability: capped }, "window").every((o) => o === null));

// No real row lacks Cc or Bcc, so take them from one for these two checks.
for (const [field, why] of [["cc", "Can’t carry Cc"], ["bcc", "Can’t carry Bcc"]] as const) {
  WINDOW_SUPPORT.open_mail[field] = false;
  const off = (people: typeof menu.people) => sendRows({ ...menu, people }).find((r) => r.id === "open_mail")!.off;
  check(why, off({ ...menu.people, [field]: ["bo@y.io"] }) === why && off(menu.people) === null);
  WINDOW_SUPPORT.open_mail[field] = true;
}

console.log("filled-in links");
const note = {
  to: ["ada@x.io", "bo@y.io"],
  cc: ["c+d@y.io"],
  bcc: [],
  subject: "Q&A: 100% #1",
  body: "a & b + c\n\né",
};
const gmail = windowLink("open_gmail", note);
const got = new URL(gmail.url).searchParams;
check(
  "Gmail gets every field back intact",
  !gmail.copyBody && got.get("to") === "ada@x.io,bo@y.io" && got.get("cc") === "c+d@y.io" && !got.has("bcc") &&
    got.get("su") === note.subject && got.get("body") === note.body
);
const mail = windowLink("open_mail", note).url;
check("the mail app link keeps addresses readable", mail.startsWith("mailto:ada@x.io,bo@y.io?"));
check("and carries Cc, subject and message", new URL(mail).search.includes("cc=c%2Bd@y.io&subject=Q%26A") && mail.includes("&body=a%20%26%20b"));
for (const choice of ["open_gmail", "open_mail"] as const) {
  const long = windowLink(choice, { ...note, body: "x".repeat(WINDOW_SUPPORT[choice].maxUrl) });
  check(`${choice}: too long, so the message is copied instead`, long.copyBody && !long.url.includes("body="));
  check(`${choice}: To and subject stay`, /(to=ada%40x\.io|mailto:ada@x\.io)/.test(long.url) && /(su|subject)=Q%26A/.test(long.url));
}
check("mail: a space is %20, never +", buildMailtoUrl({ email: "a@x.io", subject: "Hi Maya", body: "Hi Maya" }) === "mailto:a@x.io?subject=Hi%20Maya&body=Hi%20Maya");
check("text: a space is %20, never +", buildSmsUrl({ phone: "+1 (555) 010-0000", body: "Hi Maya" }) === "sms:+15550100000?&body=Hi%20Maya");
check("half an emoji doesn't throw", buildSmsUrl({ phone: "1", body: "a\ud83d" }) === "sms:1?&body=a%EF%BF%BD");

console.log("whose words");
{
  const kept = new Map<string, string>();
  const device = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  };
  const key = composeDraftKey("u1", "c1");
  const ada = to("ada@x.io");
  /** Closes the window and opens it again. */
  const roundTrip = (tabs: ComposeTabs) => {
    writeComposeDraft(device, key, toStored(tabs, ada, "email"));
    return openTabs({ channel: "email", unsent: readComposeDraft(device, key), draft: false }).tabs;
  };
  const read = (at: string, record: object) => {
    kept.clear();
    device.setItem(at, JSON.stringify({ ...ada, ...record, savedAt: Date.now() }));
    return readComposeDraft(device, key)!;
  };
  const words = (body: string, more: object = {}): ComposeText => ({ subject: "", body, aiBody: null, ...more });
  const readV1 = (body: string) => read(key.replace(":v2:", ":v1:"), { subject: "", body });
  const readV2 = (body: string, more?: object) => read(key, { channel: "email", tabs: { email: words(body, more) } });

  const blank = openTabs({ channel: "email", unsent: null, draft: false }).tabs;
  const opened = openTabs({ channel: "email", unsent: null, own: { subject: "Recap", body: "From our call" }, draft: false });
  check("text an opener brings is marked as handed in", opened.tabs.email.now.handed === true);
  check("so is an empty one, which whoever opened it is about to fill", openTabs({ channel: "email", unsent: null, own: { subject: "", body: "" }, draft: false }).tabs.email.now.handed === true);
  check("typing on it keeps the mark", typeText(opened.tabs, "email", { body: "From our call today" }).email.now.handed === true);
  // Cosmo typing into the box: the patch says so, and only a patch that says so changes the mark.
  const byCosmo = typeText(blank, "email", { body: "Hi Ada", handed: true });
  check("text written into the box for them is handed in", byCosmo.email.now.handed === true && !onlyTyped(byCosmo.email.now));
  check("typing on after that keeps the mark", [{ body: "Hi Ada!" }, { body: "Hi Ada!", handed: false }].every((p) => typeText(byCosmo, "email", p).email.now.handed === true));
  const overDraft = typeText(replaceText(blank, "email", { body: "Draft" }), "email", { body: "Hi Ada", handed: true });
  check("written over Orbit’s draft too", writtenOf(overDraft.email.now).handed === true);
  check("typing that says it is theirs leaves theirs", onlyTyped(typeText(blank, "email", { body: "Mine", handed: false }).email.now));
  const drafted = replaceText(opened.tabs, "email", { body: "New" });
  check("a new draft clears it", !drafted.email.now.handed);
  check("…and Undo brings it back with the text", undoText(drafted, "email").tabs.email.now.handed === true);
  check("the mark survives closing", roundTrip(opened.tabs).email.now.handed === true);
  check("…under the draft that replaced it too", undoText(roundTrip(drafted), "email").tabs.email.now.handed === true);
  const over = openTabs({ channel: "email", unsent: toStored(opened.tabs, ada, "email"), own: { subject: "B", body: "Recap B" }, draft: false }).tabs;
  check("…and when another email is opened over it", undoText(roundTrip(over), "email").tabs.email.now.handed === true);
  check("a draft Orbit already had is Orbit’s, not handed in", !openTabs({ channel: "email", unsent: null, stored: { channel: "email", body: "Overnight" }, draft: false }).tabs.email.now.handed);

  const typed = typeText(blank, "email", { body: "Hello there" });
  check("typed from scratch is theirs, before and after closing", [typed, roundTrip(typed)].every((t) => onlyTyped(t.email.now) && !writtenOf(t.email.now).handed));
  roundTrip(replaceText(typed, "email", { body: "Draft" }));
  const { tabs: put } = JSON.parse(kept.get(key)!) as { tabs: { email: { handed: unknown; typed: { handed: unknown } } } };
  check("text put away always says so, true or false", put.email.handed === false && put.email.typed.handed === false);

  // Both older ways of keeping unsent text: v1, and v2 written before this change.
  check("unsent text kept without a mark is handed in", [readV1("Hello there"), readV2("Hello there")].every((d) => d.tabs.email!.handed === true));
  check("unless Orbit drafted it, which it still says", !readV2("Hello there", { aiBody: "Hi there" }).tabs.email!.handed);
  const old = read(key, { channel: "email", tabs: { email: words("Draft", { aiBody: "Draft", typed: words("Mine") }) }, earlier: [{ ...words("Set aside"), ...ada }] });
  check("the words under a draft and an email set aside are read the same way", old.tabs.email!.typed!.handed === true && old.earlier![0]!.handed === true);
  check("a mark that can’t be read is no mark", readV2("Hello there", { handed: "no" }).tabs.email!.handed === true);

  // Taken back over newer text on LinkedIn, the two share the box, so the mark covers both.
  const joined = (sent: object, now: object) => {
    const tabs = { ...blank, linkedin: { now: words("Newer", now), undo: [] } };
    return putBack({ tabs, people: ada }, "linkedin", { ...words("Sent", sent), people: ada }).tabs.linkedin.now;
  };
  check("typed text joined to typed text stays theirs", onlyTyped(joined({}, {})));
  for (const orbits of [{ aiBody: "Draft" }, { handed: true }]) {
    check(`joined to any with ${JSON.stringify(orbits)}, nobody can say`, joined(orbits, {}).handed === true && joined({}, orbits).handed === true);
  }

  // ⌘C in the message box.
  const text = words("Hi Ada. How is the new role going so far? Best, Jo", { aiBody: "Hi Ada. How is the new role going so far?" });
  const select = (part: string, of = text) => copiedFrom(of, { value: of.body, selectionStart: of.body.indexOf(part), selectionEnd: of.body.indexOf(part) + part.length });
  check("all of it is the message, next to Orbit’s draft", select(text.body) === text);
  const eight = select("How is the new role going so far?");
  check("eight words of it: just those, and nobody can say whose", eight?.body === "How is the new role going so far?" && eight.handed === true);
  check("fewer than eight: nothing", select("is the new role going so far?") === null && select("") === null);
  check("a clause with no spaces in it is more than one word", select("先週はお時間をいただきありがとうございました。", words("山田さん、先週はお時間をいただきありがとうございました。お元気ですか。", { aiBody: "…" }))?.handed === true);
  const own = select("How is the new role going so far?", words(text.body));
  check("part of a text they typed from scratch is still theirs", own !== null && onlyTyped(own));
  check("nothing to copy: nothing", select("", words("", { handed: true })) === null);
}
