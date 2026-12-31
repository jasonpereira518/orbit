/**
 * Pins the house message format (`src/lib/message-format.ts`): the hard bans the code enforces
 * (dashes, exclamation marks, hype words, length limits), the one-retry rule, and the live
 * chat stream scrubber that keeps dashes out of a draft block while it streams.
 *
 * Pure: no DB, no provider. Run: npx tsx scripts/smoke-message-format.ts
 */
import {
  LINKEDIN_NOTE_MAX,
  channelFromHistory,
  channelFromWords,
  createDraftStreamScrubber,
  draftWithFormat,
  formatRules,
  fullNameSignOff,
  hypeHits,
  retryNote,
  scrubDraft,
  scrubPunctuation,
} from "../src/lib/message-format";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}
function eq(label: string, got: string, want: string) {
  check(label, got === want, `got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
}

async function main() {
  console.log("punctuation");
  eq("an aside dash becomes a comma", scrubPunctuation("Orbit — a networking tool — helps."), "Orbit, a networking tool, helps.");
  eq("an unspaced em dash too", scrubPunctuation("I build Orbit—a CRM."), "I build Orbit, a CRM.");
  eq("an en dash between words too", scrubPunctuation("next week – Tuesday works"), "next week, Tuesday works");
  eq("a digit range keeps a hyphen", scrubPunctuation("9–5, pages 10 — 12"), "9-5, pages 10-12");
  eq("so does a range of times", scrubPunctuation("2pm–4pm, 2 pm – 4 pm, 10:30am–noon"), "2pm-4pm, 2 pm-4 pm, 10:30am-noon");
  eq("…of days", scrubPunctuation("Mon–Wed or Thursday – Friday"), "Mon-Wed or Thursday-Friday");
  eq("…of dates", scrubPunctuation("Jan 5 – Jan 7, Jan 30 – Feb 2, 5 Jan – 7 Jan, June–August"), "Jan 5-Jan 7, Jan 30-Feb 2, 5 Jan-7 Jan, June-August");
  eq("…of days with times", scrubPunctuation("Mon 2pm – Tue 4pm"), "Mon 2pm-Tue 4pm");
  eq("…of amounts", scrubPunctuation("$5k–$10k, 10%–20%, 5th–7th"), "$5k-$10k, 10%-20%, 5th-7th");
  eq("a spaced em dash after a time or day is an aside", scrubPunctuation("Free at 2pm — 4 of us are. I can do Monday — Tuesday is full."), "Free at 2pm, 4 of us are. I can do Monday, Tuesday is full.");
  eq("…so is an unspaced one before a day that is doing something", scrubPunctuation("I can do Monday—Tuesday is full. Friday – Monday is a holiday."), "I can do Monday, Tuesday is full. Friday, Monday is a holiday.");
  eq("…and any dash between unlike amounts", scrubPunctuation("Free at 2pm – 4 of us are. We hit $5M—3 years in. Up 40%—10 points over."), "Free at 2pm, 4 of us are. We hit $5M, 3 years in. Up 40%, 10 points over.");
  eq("…but days that work are a range", scrubPunctuation("Mon–Wed works, 2–4pm, $5–$10"), "Mon-Wed works, 2-4pm, $5-$10");
  eq("a word that starts like a month is not one", scrubPunctuation("Marketing – Mayor Lee, Sunny – Monique"), "Marketing, Mayor Lee, Sunny, Monique");
  eq("a dash opening a line is dropped", scrubPunctuation("Thanks,\n— Jason"), "Thanks,\nJason");
  eq("a dash ending a line becomes a period", scrubPunctuation("One more thing —\nNext"), "One more thing.\nNext");
  eq("dash before punctuation leaves no stray comma", scrubPunctuation("It works — ."), "It works.");
  eq("exclamation marks become periods", scrubPunctuation("Great to meet you! Talk soon!!"), "Great to meet you. Talk soon.");
  eq("?! becomes ?", scrubPunctuation("Really?!"), "Really?");
  eq("an ellipsis survives", scrubPunctuation("Well... sure"), "Well... sure");
  eq("clean text is untouched", scrubPunctuation("Hi Priya,\n\nWould Tuesday work?\n\nBest,\nJason Pereira"), "Hi Priya,\n\nWould Tuesday work?\n\nBest,\nJason Pereira");

  console.log("hype");
  check("hype words are found once each, lowercased", JSON.stringify(hypeHits("An AMAZING talk, amazing really. Huge fan.")) === JSON.stringify(["amazing", "huge fan"]));
  check("word boundaries: 'passionately' is not 'passionate'", hypeHits("I passionately disagree").length === 0);
  check("a hyphenated phrase matches", hypeHits("a real game-changer").includes("game-changer"));

  console.log("limits");
  const note = "a".repeat(LINKEDIN_NOTE_MAX);
  check("the LinkedIn note limit is the free-account 200", LINKEDIN_NOTE_MAX === 200);
  check("exactly 200 is within", scrubDraft(note, "linkedin_note").over === 0);
  check("201 is over by one", scrubDraft(`${note}a`, "linkedin_note").over === 1);
  check("an email has no hard cap", scrubDraft("x".repeat(5000), "email_cold").over === 0);
  check("emoji count as one character", scrubDraft("👋".repeat(200), "linkedin_note").over === 0);

  console.log("retry");
  check("a clean draft needs no retry", retryNote(scrubDraft("Hi Priya, open to a chat?", "linkedin_note"), "linkedin_note") === null);
  const note2 = retryNote(scrubDraft(`Amazing work. ${note}`, "linkedin_note"), "linkedin_note") ?? "";
  check("the retry note names the hype and the overrun", /amazing/.test(note2) && /over the 200-character limit/.test(note2), note2);

  const calls: Array<string | null> = [];
  const passed = await draftWithFormat("email_cold", async (retry) => {
    calls.push(retry);
    return { subject: "Your talk — at Collision!", body: "Hi Priya,\n\nGreat talk — really!" };
  });
  check("a draft with only punctuation to fix is not retried", calls.length === 1);
  eq("its body is scrubbed", passed.body, "Hi Priya,\n\nGreat talk, really.");
  eq("its subject is scrubbed, no trailing period", passed.subject ?? "", "Your talk, at Collision");

  check("an email claiming an attachment needs a retry", /attached/.test(retryNote(scrubDraft("Hi Grace, I've attached my resume.", "email_warm"), "email_warm") ?? ""));
  check("a DM may say attached (no files there either way, but no retry)", retryNote(scrubDraft("Attached is nothing.", "linkedin_dm"), "linkedin_dm") === null);
  check("'detached' is not a claim", !scrubDraft("Hi, a detached house.", "email_warm").attachment);

  const calls2: Array<string | null> = [];
  const retried = await draftWithFormat("email_warm", async (retry) => {
    calls2.push(retry);
    return { body: retry ? "Hi Sam, good seeing you." : "Hi Sam, that was an amazing talk!" };
  });
  check("a hype word buys exactly one retry", calls2.length === 2 && calls2[0] === null && /amazing/.test(calls2[1] ?? ""));
  eq("the retry's draft is kept", retried.body, "Hi Sam, good seeing you.");

  const calls3: number[] = [];
  const stubborn = await draftWithFormat("email_warm", async () => {
    calls3.push(1);
    return { body: "So amazing!" };
  });
  check("never more than one retry", calls3.length === 2);
  eq("the second draft is kept, scrubbed", stubborn.body, "So amazing.");

  eq("a bare first-name sign-off becomes the full name", fullNameSignOff("Hi Priya,\n\nThanks,\nJason", "Jason Pereira"), "Hi Priya,\n\nThanks,\nJason Pereira");
  eq("a full name is left alone", fullNameSignOff("Thanks,\nJason Pereira", "Jason Pereira"), "Thanks,\nJason Pereira");
  eq("a body that ends on a sentence is left alone", fullNameSignOff("See you, Jason", "Jason Pereira"), "See you, Jason");
  const named = await draftWithFormat("email_warm", async () => ({ body: "Hi Sam,\n\nGood seeing you.\n\nBest,\nJason" }), { senderFullName: "Jason Pereira" });
  check("draftWithFormat applies it to emails", named.body.endsWith("Best,\nJason Pereira"));
  const dm = await draftWithFormat("linkedin_dm", async () => ({ body: "Good seeing you.\nJason" }), { senderFullName: "Jason Pereira" });
  check("but not to a DM", dm.body.endsWith("\nJason"));

  console.log("closing");
  const jonah = async (body: string, kind: "email_warm" | "linkedin_dm" = "email_warm") =>
    (await draftWithFormat(kind, async () => ({ body }), { senderFullName: "Jonah Pike" })).body;
  const runOn = "Hi Sam,\n\nIf you do, let me know and we can talk details. thanks,\n\nJonah Pike";
  const housed = "Hi Sam,\n\nIf you do, let me know and we can talk details.\n\nthanks,\nJonah Pike";
  eq("a closing run on from the last sentence gets its own line", await jonah(runOn), housed);
  eq("also with the name on the very next line", await jonah(runOn.replace(",\n\nJonah", ",\nJonah")), housed);
  eq("also above a bare first name, which becomes the full name", await jonah(runOn.replace("Jonah Pike", "Jonah")), housed);
  eq("also with four words", await jonah("Hi Sam,\n\nTell me? Thanks so much again,\nJonah Pike"), "Hi Sam,\n\nTell me?\n\nThanks so much again,\nJonah Pike");
  for (const name of ["Jonah P.", "J", "- Jonah P"]) {
    eq(`also above "${name}"`, await jonah(runOn.replace("Jonah Pike", name)), housed.replace("Jonah Pike", name));
  }
  eq("also above a bare first name in small letters", await jonah(runOn.replace("Jonah Pike", "jonah")), housed);
  const accented = async (senderFullName?: string) =>
    (await draftWithFormat("email_warm", async () => ({ body: "Hi Sam,\n\nSee you. Ciao,\nZOE\u0308 P." }), { senderFullName })).body;
  eq("also when the accent is typed another way", await accented("Zo\u00eb Pike"), "Hi Sam,\n\nSee you.\n\nCiao,\nZOE\u0308 P.");
  eq("unchanged: no sender's name known", await accented(), "Hi Sam,\n\nSee you. Ciao,\nZOE\u0308 P.");
  eq("\\r\\n line ends stay \\r\\n", await jonah(runOn.replace(/\n/g, "\r\n")), housed.replace(/\n/g, "\r\n"));
  for (const [label, body] of [
    ["a closing already on its own line", housed],
    ["no closing", "Hi Sam,\n\nTell me what you think.\n\nJonah Pike"],
    ["no name", "Hi Sam,\n\nTell me what you think. Thanks,"],
    ["one line", "Tell me what you think. Thanks,"],
    ["a greeting", "Hi Dr. Lee,\nJonah Pike"],
    ["five words before the comma", "Hi Sam,\n\nTell me. Thanks so much once again,\nJonah Pike"],
    ["a list of names", "Hi Sam,\n\nI asked around. So far I have Ana,\nBen Ortiz,\nCara"],
    ["somebody else's name", "Hi Sam,\n\nTell me what you think. Thanks,\nAna Li"],
    ["a name that is only partly theirs", "Hi Sam,\n\nTell me what you think. Thanks,\nJonah Li"],
    ["a list after a sentence", "Hi Sam,\n\nAsk me anything. Two names,\nAna Li"],
    ["a last line that is a sentence", "Hi Sam,\n\nGood seeing you. If you are free,\nsay when. I will book it"],
    ["a long last line", "Hi Sam,\n\nGood seeing you. If you are free,\nsend me a couple of times that work"],
    ["a postal address", "Hi Sam,\n\nSend it to 12 Main St. Suite 4,\nBoston MA 02110"],
    ["a hand-wrapped last line", "Hi Sam,\n\nAll good. If you are free,\nlet me know"],
  ]) eq(`unchanged: ${label}`, await jonah(body), body);
  eq("a LinkedIn message is left alone", await jonah(runOn, "linkedin_dm"), runOn);

  console.log("habits");
  const habits = { words: [25, 45] as [number, number], signOff: "Cheers,\nJay" };
  const jason = { senderFullName: "Jason Pereira" };
  const rules = formatRules("email_warm", { ...jason, habits });
  check("the rules say so", rules.includes("25 to 45 words") && !rules.includes("40 to 90 words") && rules.includes("Cheers,\nJay") && !rules.includes("Jason Pereira"));
  check("no habits: byte-identical", formatRules("email_warm", { ...jason, habits: null }) === formatRules("email_warm", jason));
  const dmRules = formatRules("linkedin_dm", { habits: { words: [10, 20], signOff: null } });
  check("a LinkedIn message still stops at 600", dmRules.includes("600") && dmRules.includes("10 to 20 words") && !dmRules.includes("2 to 4 short lines"));
  check("equal ends are one number", formatRules("email_warm", { habits: { words: [15, 15], signOff: null } }).includes("about 15 words in the body"));
  check(
    "the other kinds don't change",
    (["email_cold", "email_followup", "linkedin_note", "sms"] as const).every((kind) => formatRules(kind, { ...jason, habits }) === formatRules(kind, jason))
  );

  console.log("reject");
  const BAD = "Hi Sam, an amazing talk.";
  /** One `draftWithFormat` run: what each call was told, and what came of it. */
  async function refusing(o: { refuse?: boolean; hype?: boolean; failSecond?: boolean }) {
    const told: Array<string | null> = [];
    let asked = 0;
    const out = await draftWithFormat(
      "email_warm",
      async (retry) => {
        told.push(retry);
        if (retry && o.failSecond) throw new Error("no second draft");
        return { body: retry ? "Hi Sam, second." : o.hype ? BAD : "Hi Sam, first." };
      },
      { reject: o.refuse ? () => (asked++, "REFUSED.") : undefined }
    ).then((d) => d.body, (e: Error) => e);
    return { told, asked, out };
  }
  const refused = await refusing({ refuse: true });
  check("a refused draft is written once more, with the note", refused.told.length === 2 && refused.told[1] === "REFUSED." && refused.out === "Hi Sam, second.");
  check("only the first draft is asked about", refused.asked === 1);
  const lost = await refusing({ refuse: true, failSecond: true });
  check("a refused draft is never shown when the retry fails", lost.out instanceof Error && lost.out.message === "no second draft");
  check("a failed retry for format alone keeps the first draft", (await refusing({ hype: true, failSecond: true })).out === BAD);
  const both = await refusing({ refuse: true, hype: true });
  check("both problems still make two calls, with both notes", both.told.length === 2 && /amazing/.test(both.told[1] ?? "") && /REFUSED\./.test(both.told[1] ?? ""));
  check("...and the first draft is still never shown", (await refusing({ refuse: true, hype: true, failSecond: true })).out instanceof Error);
  const passes = await draftWithFormat("email_warm", async () => ({ body: "Hi Sam." }), { reject: () => null });
  check("a draft that isn't refused is kept", passes.body === "Hi Sam.");

  console.log("channel cues");
  check("words: email", channelFromWords(["Email Priya about the role"]) === "email");
  check("words: LinkedIn spellings", ["send a LinkedIn note", "DM him", "a connection request", "an InMail", "linked in message"].every((t) => channelFromWords([t]) === "linkedin"));
  check("words: the last mention in a text wins", channelFromWords(["not on LinkedIn, email her"]) === "email" && channelFromWords(["no email, just DM her"]) === "linkedin");
  check("words: the newest text wins over an older one", channelFromWords(["email her", "LinkedIn reminder"]) === "email");
  check("words: an older text still counts when the newest says nothing", channelFromWords(["say congrats", "Reminder: LinkedIn follow-up"]) === "linkedin");
  check("words: no cue is null", channelFromWords(["Say hi", null, undefined]) === null);
  check("words: 'emailing' and 'e-mail' count; 'Gmailer' does not", channelFromWords(["e-mailing"]) === "email" && channelFromWords(["Gmailer"]) === null);
  check("history: the newest written channel wins", channelFromHistory(["meeting", "linkedin_message", "email"]) === "linkedin");
  check("history: meetings and notes say nothing", channelFromHistory(["meeting", "note", "call"]) === null);

  console.log("rules");
  const cold = formatRules("email_cold", { senderFullName: "Jason Pereira" });
  check("cold email asks for who-I-am first", /First sentence: who the sender is/.test(cold));
  check("cold email signs off with the full name", cold.includes('then "Jason Pereira" on the next line'));
  check("no name means no sign-off", formatRules("email_warm").includes("no sign-off, no signature"));
  check("warm email has a subject", formatRules("email_warm").includes("Subject: 3 to 7 words"));
  check("the last follow-up offers an easy out", formatRules("email_followup", { lastStep: true }).includes("easy out"));
  check("every kind forbids inventing what the user did", (["email_cold", "email_warm", "email_followup", "linkedin_note", "linkedin_dm", "sms"] as const).every((k) => formatRules(k).includes("An offer, request or plan in the history is still to do")));
  check("every kind carries the hard bans", (["email_cold", "email_warm", "email_followup", "linkedin_note", "linkedin_dm", "sms"] as const).every((k) => formatRules(k).includes("Never use em dashes")));
  check("the note rule states the 200 limit", formatRules("linkedin_note").includes("at most 200 characters"));

  console.log("live stream");
  const run = (chunks: string[]) => {
    const s = createDraftStreamScrubber();
    return chunks.map((c) => s.push(c)).join("") + s.flush();
  };
  const answer =
    "I wrote a note — short one.\n```draft linkedin to=x\nHi Priya — I'm Jason! Open to chat?\n```\nAnd an email:\n```draft email\nSubject: Your talk — Collision\n\nHi Priya,\nGreat — truly!\n```\nDone — bye!";
  const want =
    "I wrote a note — short one.\n```draft linkedin to=x\nHi Priya, I'm Jason. Open to chat?\n```\nAnd an email:\n```draft email\nSubject: Your talk, Collision\n\nHi Priya,\nGreat, truly.\n```\nDone — bye!";
  eq("whole answer at once: only draft blocks are scrubbed", run([answer]), want);
  eq("one character at a time gives the same text", run([...answer]), want);
  const odd = run(["I wrote a no", "te — short one.\n``", "`draft linkedin to=x\nHi Priya —", " I'm Jason", "! Open to chat?\n``", "`\nAnd an email:\n```draft email\nSubject: Your talk — Collision\n\nHi Priya,\nGreat — truly!\n```\nDone — bye!"]);
  eq("split mid-dash and mid-fence too", odd, want);
  const s = createDraftStreamScrubber();
  check("prose streams before its line ends", s.push("Here is ") === "Here is ");
  check("a line that may be a fence is held", s.push("\n``") === "\n");
  const other = run(["```ts\nconst a = 1 — 2!\n```\n"]);
  eq("a code fence that is not a draft is untouched", other, "```ts\nconst a = 1 — 2!\n```\n");
  eq("an unclosed draft (cut-off answer) is still scrubbed", run(["```draft email\nHi — there!"]), "```draft email\nHi, there.");

  if (failures) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll message format checks passed");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
