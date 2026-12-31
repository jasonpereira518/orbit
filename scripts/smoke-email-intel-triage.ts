/**
 * Thread assessment: what the email-insights sweep keeps of a Gmail thread.
 * Pure. Run: npx tsx scripts/smoke-email-intel-triage.ts
 */
import type { GmailHeaderSummary, GmailThreadSummary } from "../src/lib/gmail";
import { assessThread, companyFromSender } from "../src/lib/email-intel/triage";

const ME = "me@example.com";

function check(label: string, ok: boolean, detail?: string) {
  if (!ok) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

function msg(over: Partial<GmailHeaderSummary>): GmailHeaderSummary {
  return {
    id: "m1",
    threadId: "t1",
    from: "",
    to: `Me <${ME}>`,
    subject: "",
    snippet: "",
    internalDate: Date.UTC(2026, 8, 29, 12),
    listUnsubscribe: "",
    listId: "",
    precedence: "",
    ...over,
  };
}
const thread = (...messages: GmailHeaderSummary[]): GmailThreadSummary => ({ id: "t1", messages });

console.log("\nBulk and noise");
const newsletter = assessThread(
  thread(msg({ from: "News <news@substack.com>", subject: "This week in tech", listUnsubscribe: "<mailto:x>" })),
  ME
);
check("a newsletter is skipped", newsletter.decision === "skipped");
check("a skipped thread keeps no subject", newsletter.subject === "");
check("a skipped thread keeps no participants", newsletter.participants.length === 0);
check("a skipped thread has no event", newsletter.event === null);
check(
  "a friend with no career signal is skipped",
  assessThread(thread(msg({ from: "Sam <sam@friend.com>", subject: "lunch?", snippet: "free thursday?" })), ME)
    .decision === "skipped"
);

console.log("\nAutomated hiring mail");
const applied = assessThread(
  thread(
    msg({
      id: "m2",
      from: "Stripe Recruiting <no-reply@stripe.com>",
      subject: "Thank you for applying to Stripe",
      snippet: "We have received your application for Software Engineer.",
    })
  ),
  ME
);
check("ATS mail is read by rule", applied.decision === "ats_rule");
check("it carries the stage", applied.event?.stage === "applied", String(applied.event?.stage));
check("the kind is process_update", applied.event?.kind === "process_update");
check("the company comes from the sender domain", applied.event?.company === "Stripe");
check("the evidence is the preview line", applied.event?.evidenceQuote.startsWith("We have received") === true);
check("the last message id is recorded", applied.lastMessageId === "m2");
check("the thread is inbound", applied.lastDirection === "in");
check("the user's own address is not a participant", !applied.participants.includes(ME));

const rejected = assessThread(
  thread(
    msg({
      from: "Recruiting <no-reply@stripe.com>",
      subject: "Update on your application",
      snippet: "Unfortunately we will not be moving forward with your candidacy.",
    })
  ),
  ME
);
check("a rejection is caught before an invitation", rejected.event?.stage === "rejected");

const greenhouse = assessThread(
  thread(
    msg({
      from: "Acme <no-reply@us.greenhouse.io>",
      subject: "Thanks for applying",
      snippet: "Thank you for applying. We have received your application.",
    })
  ),
  ME
);
check("an ATS platform is not named as the company — its display name is", greenhouse.event?.company === "Acme", String(greenhouse.event?.company));

const anonymousAts = assessThread(
  thread(msg({ from: "no-reply@us.greenhouse.io", subject: "Thanks for applying", snippet: "We have received your application." })),
  ME
);
check("with nothing naming the company, there is none rather than \"Greenhouse\"", anonymousAts.event?.company === null, String(anonymousAts.event?.company));

const workday = assessThread(
  thread(msg({ from: "Workday <mastercard@myworkday.com>", subject: "Thank you for applying!", snippet: "We have received your application." })),
  ME
);
check("a Workday tenant names the company, never \"Myworkday\"", workday.event?.company === "Mastercard", String(workday.event?.company));

const card = assessThread(
  thread(msg({ from: "Chase <no-reply@chase.com>", subject: "Your application has been received", snippet: "Your application for the Sapphire card has been received." })),
  ME
);
check("a bank's application is no hiring event", card.event === null, JSON.stringify(card.event));

const unmatched = assessThread(
  thread(msg({ from: "Careers <no-reply@stripe.com>", subject: "Hello", snippet: "Welcome to our newsletter." })),
  ME
);
check("automated mail with no stage rule has no event", unmatched.decision === "ats_rule" && unmatched.event === null);

console.log("\nA later mail the rules cannot read");
const receipt = msg({
  id: "g1",
  from: "Stripe Recruiting <no-reply@us.greenhouse-mail.io>",
  subject: "Your application to Stripe",
  snippet: "Thank you for applying to the Backend Engineer role. We have received your application.",
});
const scheduling = assessThread(
  thread(receipt, { ...receipt, id: "g2", snippet: "Hi, please pick a time to talk with our recruiter using the link below.", internalDate: Date.now() + 1000 }),
  ME
);
check("the stage already read is kept", scheduling.event?.stage === "applied" && scheduling.event.company === "Stripe", JSON.stringify(scheduling.event));
check("and the new mail goes to the classifier", scheduling.decision === "classify" && scheduling.lastMessageId === "g2", scheduling.decision);
const closed = assessThread(
  thread(msg({ from: "Ramp <no-reply@ashbyhq.com>", subject: "Your Ramp application", snippet: "The Backend role has now closed. Our recruiter wishes you well." })),
  ME
);
check("a hiring platform's first mail with no stage by rule goes to the classifier", closed.decision === "classify" && closed.event === null, JSON.stringify(closed));
const bank = (id: string, snippet: string, after: number) =>
  msg({ id, from: "Chase <no-reply@chase.com>", subject: "Your application", snippet, internalDate: Date.now() + after });
const cardOpened = assessThread(
  thread(
    bank("b1", "We have received your application.", 0),
    bank("b2", "Your Sapphire credit card is approved.", 1000),
    bank("b3", "Set up online access to your new account.", 2000)
  ),
  ME
);
check("a bank's thread stays no hiring event as more mail arrives", cardOpened.event === null && cardOpened.decision === "ats_rule", JSON.stringify(cardOpened));
const wasRead = assessThread(
  thread(receipt, { ...receipt, id: "g3", snippet: "Unfortunately we will not be moving forward.", internalDate: Date.now() + 1000 }),
  ME
);
check("a later mail the rules can read is still read by rule", wasRead.decision === "ats_rule" && wasRead.event?.stage === "rejected", JSON.stringify(wasRead.event));

console.log("\nHuman threads");
const recruiter = assessThread(
  thread(
    msg({
      id: "m3",
      from: "Dana Kim <dana@acme.com>",
      subject: "Software Engineer role at Acme",
      snippet: "I’m a technical recruiter at Acme and would love to schedule a call. Are you free Thursday?",
    })
  ),
  ME
);
check("a recruiter thread goes to the classifier", recruiter.decision === "classify");
check("it has no rule event", recruiter.event === null);
check("its subject is kept", recruiter.subject === "Software Engineer role at Acme");
check("its participants are lowercase emails", recruiter.participants.join() === "dana@acme.com");

const replied = assessThread(
  thread(
    msg({ id: "m4", from: "Pat <pat@corp.com>", subject: "Following up", snippet: "Chat?" }),
    msg({ id: "m5", from: `Me <${ME}>`, to: "Pat <pat@corp.com>", subject: "Re: Following up", snippet: "Sure" })
  ),
  ME
);
check("a thread you replied to goes to the classifier", replied.decision === "classify");
check("its last message is yours", replied.lastDirection === "out" && replied.lastMessageId === "m5");

console.log("\nCompany from sender");
check("subdomains are stripped", companyFromSender("Careers <careers@talent.example.com>") === "Example");
check("two-part TLDs are handled", companyFromSender("x@example.co.uk") === "Example");
check("an ATS platform yields no company", companyFromSender("x@greenhouse.io") === null);
check("no address yields no company", companyFromSender("nobody") === null);

console.log("\nAll email-intel triage checks passed.");
