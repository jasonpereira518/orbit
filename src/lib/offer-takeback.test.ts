import assert from "node:assert/strict";
import { test } from "node:test";
import { isSameOffer, isTakeBack, offersTakenBack, saysAlready, type ReadableOffer } from "./offer-takeback";

const OFFERS = {
  intro: { kind: "introduction", label: "intro to Priya at Stripe" },
  referral: { kind: "referral", label: "could forward my resume" },
  internship: { kind: "internship", label: "summer infra internship" },
  job: { kind: "job", label: "backend role on her team" },
  speaker: { kind: "speaker", label: "panel at the spring summit" },
  investor: { kind: "investor", label: "might invest in the seed round" },
  collab: { kind: "collaboration", label: "research collaboration" },
  mentor: { kind: "mentor", label: "monthly calls" },
} satisfies Record<string, ReadableOffer>;
type Name = keyof typeof OFFERS;
const { intro, referral, internship, mentor }: Record<Name, ReadableOffer> = OFFERS;

const ADA = ["Ada Lovelace", null];
const taken = (note: string, offers: ReadableOffer[] = [intro], names = ADA) => offersTakenBack(note, offers, names).map((t) => t.offer);

/** The whole note is a meeting, if it says so, and one plain and final sentence. */
const TAKES_BACK: [Name, string][] = [
  ["intro", "Ada can no longer introduce me to Priya."],
  ["intro", "She can no longer introduce me to Priya at Stripe"],
  ["intro", "She can't introduce me to Priya anymore."],
  ["intro", "She can’t make the intro after all."],
  ["intro", "Ada won't be able to introduce me to Priya after all."],
  ["intro", "Ada Lovelace is no longer able to put me in touch with Priya."],
  ["intro", "ada can no longer intro me"],
  ["intro", "She has withdrawn her offer to introduce me."],
  ["intro", "Ada took back the introduction."],
  ["intro", "Ada backed out of the intro."],
  ["intro", "She decided against introducing me to Priya."],
  ["intro", "The intro to Priya fell through."],
  ["intro", "The Stripe intro is off the table"],
  ["intro", "The intro is no longer happening."],
  ["intro", "Unfortunately, the intro fell through."],
  ["intro", "Ada said she can no longer introduce me to Priya."],
  ["intro", "She told me that the intro fell through."],
  ["intro", "Coffee with Ada. She can no longer introduce me to Priya."],
  ["intro", "Lunch. She can no longer introduce me to Priya."],
  ["intro", "Call with Ada Lovelace today: the intro to Priya fell through."],
  ["intro", "Talked to Ada\nShe can't do the intro anymore"],
  ["referral", "She can no longer refer me."],
  ["referral", "She can't pass my resume along after all."],
  ["referral", "The referral fell through."],
  ["internship", "The internship has been filled."],
  ["internship", "The summer internship was cancelled."],
  ["internship", "The internship is no longer open."],
  ["job", "Met Ada. The backend role was filled."],
  ["job", "The role was filled."],
  ["job", "They've already filled the role."],
  ["mentor", "She can no longer mentor me."],
  ["investor", "She decided against investing."],
  ["speaker", "The panel fell through."],
];
for (const [name, note] of TAKES_BACK) {
  test(`takes the ${name} back: ${note}`, () => assert.deepEqual(taken(note, [OFFERS[name]]), [OFFERS[name]]));
}

/** Each is ordinary, and each leaves the offer standing. A wrong close is worse than a missed one. */
const LEAVES: [Name, string][] = [
  ["intro", ""],
  ["intro", "She will introduce me to Priya next week."],
  ["intro", "She can't introduce me to Priya until October."],
  ["intro", "She can't introduce me yet, the demo isn't ready."],
  ["intro", "She can't wait to introduce me to Priya!"],
  ["intro", "She won't forget to introduce me."],
  ["intro", "If she can't introduce me, I'll ask Grace."],
  ["intro", "Can't she introduce me to Priya?"],
  ["intro", "She can't introduce me to Priya?"],
  ["intro", "She hasn't withdrawn her offer to introduce me."],
  ["intro", "She can't introduce me to Bob."],
  ["intro", "she can't introduce me to bob"],
  ["intro", "Bob can't introduce me to Priya anymore."],
  ["intro", "Emily can't introduce me to Priya anymore."],
  ["intro", "My cofounder can't introduce me to Priya."],
  ["intro", "I can't introduce her to my cofounder."],
  ["intro", "I told her I won't be able to introduce her to investors."],
  ["intro", "She can't introduce her cofounder to customers."],
  ["intro", "She can't refer me anymore, but she will introduce me to Priya."],
  ["intro", "Priya can't recommend Ada enough."],
  ["intro", "She pulled the data for the intro slide."],
  ["intro", "My offer from Stripe fell through."],
  ["intro", "The offer from Stripe was withdrawn."],
  ["intro", "I backed out of the intro."],
  ["intro", "The intro to Priya might have fallen through."],
  ["intro", "She never took back the introduction."],
  ["intro", "She said no longer emails are fine, and the intro is next week."],
  ["internship", "The internship closes on Friday."],
  ["internship", "She closed a big deal, and the internship is open."],
  // Several people, or somebody else's news.
  ["intro", "Caught up with Ada and her manager Tom. He was friendly. He can't introduce me to Priya because he's leaving."],
  ["intro", "Caught up with Ada and her manager. She can't introduce me to Priya anymore."],
  ["intro", "Bob's on a hiring freeze. He can't introduce me to Priya."],
  ["intro", "Bob said she can't introduce me to Priya anymore."],
  ["intro", "coffee with ada and bob. he can't introduce me to priya."],
  ["intro", "Ada was great, she loved the demo. He can't introduce me to Priya."],
  ["internship", "Talked about her brother, whose internship was cancelled. Ada says to apply to hers in March."],
  ["internship", "Her internship fell through."],
  ["internship", "The role was filled."],
  // Not now, not that way, or back on.
  ["intro", "Today she can't introduce me to Priya."],
  ["intro", "She can't introduce me to Priya... until October."],
  ["intro", "She can't introduce me to Priya - busy with the launch."],
  ["intro", "She can't introduce me to Priya anymore, but she can next month."],
  ["intro", "She can't introduce me to Priya. At least for now."],
  ["intro", "She can no longer introduce me to Priya. Kidding!"],
  ["intro", "The intro was cancelled, new time is Thursday."],
  ["intro", "The intro was cancelled. We moved it to Thursday."],
  ["intro", "She couldn't introduce me to Priya."],
  ["intro", "She can't introduce me to Priya directly."],
  ["intro", "Now that\nshe can no longer introduce me to Priya\nI should ask Grace."],
  ["intro", "She can't introduce me to her team."],
  ["intro", "She can't introduce me to Priya or Grace."],
  // An offer on something else altogether.
  ["intro", "When we spoke she took back her offer."],
  ["intro", "The house had mold. She withdrew her offer."],
  // The user's words to her, in a pasted email.
  ["intro", "Hi Ada, I can no longer introduce you to Grace."],
  ["intro", "Grace\nShe can't introduce me to Priya."],
  ["intro", "Grace: loves sailing. She can't introduce me to Priya."],
  ["intro", "Grace loves sailing. She can't introduce me to Priya."],
  ["intro", "> She can no longer introduce me to Priya."],
  ["collab", "Her startup had a big deal. The partnership fell through."],
  ["speaker", "We went together. The talk was cancelled."],
  // Found in review.
  ["intro", "She can't come Friday so she'll introduce me to Priya over email."],
  ["intro", "She can't make the dinner and will introduce me to Priya by email instead."],
  ["intro", "She can't come Thursday - will do the intro by email."],
  ["intro", "Her trip fell through, so she will introduce me to Priya over Zoom."],
  ["intro", "The dinner was called off, so she'll introduce me to Priya by email."],
  ["intro", "The wedding was called off, and she offered to introduce me to Priya."],
  ["intro", "She changed her mind about the conference and will introduce me to Priya there."],
  ["intro", "She won't mind introducing me to Priya."],
  ["intro", "She couldn't be happier to introduce me to Priya."],
  ["intro", "She couldn't be more excited to introduce me to Priya."],
  ["intro", "She can't believe she forgot to introduce me to Priya."],
  ["intro", "I don't see why she can't introduce me to Priya."],
  ["intro", "No reason she can't introduce me to Priya."],
  ["intro", "She couldn't introduce me to Priya at the party, so she'll email her."],
  ["intro", "She can't do the intro on Monday, moved to Wednesday."],
  ["intro", "She can't do the intro next week because of travel, so it'll be the week after."],
  ["intro", "She won't be able to introduce me to Priya this Friday, so next Tuesday."],
  ["intro", "She can't introduce me to Priya tonight."],
  ["intro", "She can't introduce me to Priya by email, she wants to do it in person."],
  ["intro", "She can't introduce me to anyone else."],
  ["intro", "She can't introduce me to anyone else at Stripe."],
  ["intro", "She can't introduce me to the CEO of Stripe."],
  ["intro", "She can't introduce me to Priya's boss."],
  ["intro", "She won't charge me for the intro."],
  ["intro", "She has not withdrawn her offer to introduce me."],
  ["intro", "She has not changed her mind about introducing me."],
  ["intro", "The intro is not off the table."],
  ["intro", "The intro isn't off the table."],
  ["intro", "The intro has not fallen through."],
  ["intro", "The intro call fell through, moved to Friday."],
  ["intro", "The intro call was called off, new time is Thursday at 3."],
  ["intro", "I thought the intro fell through, turns out it's still on."],
  ["intro", "I was worried the intro had fallen through but it's still on."],
  ["intro", "She thought she couldn't introduce me to Priya, turns out she can."],
  ["intro", "She can't introduce me to Priya\nuntil October."],
  ["intro", "I spoke with her last week and she said that\nshe can't introduce me to Priya\nbefore the launch."],
  ["intro", "Last month she said she can't introduce me to Priya. Now she can after all, intro is on Thursday."],
  ["intro", "She said she couldn't introduce me to Priya. Good news: she can now."],
  ["intro", "The recruiter can't introduce me to Priya, so Ada will."],
  ["intro", "Dinner with Ada and Bob. Bob is grumpy. He can't introduce me to Priya."],
  ["intro", "Her boss can't introduce me to Priya."],
  ["intro", "Her friend can't introduce me to Priya, she will do it herself."],
  ["intro", "Her offer on the house fell through."],
  ["intro", "The company rescinded her offer."],
  ["intro", "The offer on the apartment fell through."],
  ["intro", "She can't introduce me to Priya twice."],
  ["intro", "It's not that she can't introduce me, she's just busy."],
  ["intro", "She can't make the intro call at 3, pushed to 4."],
  ["intro", "She said it's not possible that she won't introduce me."],
  ["intro", "She couldn't find Priya's email so she will introduce me on LinkedIn."],
  ["intro", "She couldn't remember who she was going to introduce me to."],
  ["referral", "She couldn't recommend me more highly."],
  ["referral", "She couldn't open the file so I'm sending my resume again."],
  ["referral", "She couldn't open my resume, resending."],
  ["referral", "She couldn't find my resume so I'll send my resume again tonight."],
  ["referral", "She won't take a referral fee."],
  ["referral", "She won't get a referral bonus."],
  ["referral", "The role was filled, so she'll refer me for the next one."],
  ["referral", "The recruiter won't refer me but Ada will."],
  ["referral", "The recruiter can't refer me internally, so Ada will."],
  ["referral", "Dinner with Ada and Bob. Bob is on a hiring freeze. He can't refer me."],
  ["referral", "She can't refer me to the design team."],
  ["referral", "She can't make coffee so she'll refer me online."],
  ["referral", "She can't refer me twice."],
  ["referral", "The meeting was called off, she already submitted my resume."],
  ["internship", "My internship was cancelled."],
  ["internship", "Told her my internship was cancelled. She has one on her team."],
  ["internship", "She can't stand her current job."],
  ["internship", "She won't leave her current role."],
  ["internship", "She can't leave her job."],
  ["internship", "She can't talk about her new role."],
  ["internship", "She is not going to take the new job."],
  ["internship", "In her last role she closed three big deals."],
  ["internship", "The job market is frozen."],
  ["internship", "Her position involves closed-source models."],
  ["internship", "The internship isn't filled."],
  ["internship", "The internship has not been filled."],
  ["internship", "The role is still not filled."],
  ["internship", "She was worried the internship was closed but it's still open."],
  ["internship", "I thought the internship was filled, turns out it's still open."],
  ["internship", "She couldn't see my application in the system."],
  ["internship", "She can't say much about the role."],
  ["internship", "She won't hear back about the internship for two weeks."],
  ["internship", "The role I applied for at another company was filled."],
  ["internship", "Her brother's internship was cancelled."],
  ["internship", "Her husband's job offer fell through."],
  ["internship", "Her last job fell through."],
  ["internship", "The merger was called off, her job is safe."],
  ["internship", "The full-time role was filled, the internship is still open."],
  ["internship", "The senior position has been filled."],
  ["job", "She can't stand her boss and may leave her job."],
  ["job", "She won't be managing the role directly."],
  ["job", "She can't share the job description publicly."],
  ["job", "She doesn't know the salary. They won't post the role until later."],
  ["job", "They will not post the role publicly, she'll send me the link."],
  ["job", "The other role on her team was filled."],
  ["speaker", "She can't make the panel prep call on Tuesday."],
  ["speaker", "She won't be on the panel herself."],
  ["speaker", "The first panel was called off."],
  ["investor", "She can't share details of her last investment."],
  ["collab", "Their partnership with a vendor fell through."],
  ["mentor", "She can't advise me on tax."],
  // Final words, and something beside them that turns them.
  ["intro", "She can no longer introduce me to Priya. Edit: she did it this evening!"],
  ["intro", "She can no longer introduce me to Priya. Ask again in March."],
  ["intro", "The intro fell through. Scratch that, she just emailed Priya."],
  ["intro", "She backed out of the intro. An hour later she sent it anyway."],
  ["intro", "The intro fell through, we'll talk next week to reschedule."],
  ["intro", "She can no longer introduce me to Priya, but might be in a position to in the spring."],
  ["job", "The role was filled. The hire quit, so she wants me to apply."],
  ["job", "The role was filled last month, then reopened."],
  ["intro", "Ask Grace for help if:\n- Ada can no longer introduce me to Priya"],
  ["internship", "What could go wrong\n- The internship is cancelled\n- visa takes too long"],
  ["job", "Rumours from Blind, not confirmed:\n- The backend role is gone"],
  ["intro", "I dreamt the intro fell through."],
  ["intro", "Apparently the intro fell through, need to confirm with Ada."],
  ["job", "I heard the role was filled. Ada says that's wrong."],
  ["intro", "On Tue, Dec 1, Ada wrote:\n> The intro to Priya fell through last time.\n> Let's try again in January."],
  // Somebody else, in every way a note can bring them up.
  ["intro", "Heard from Grace today. She can no longer introduce me to Priya."],
  ["intro", "Grace came along too. She can no longer introduce me to Priya."],
  ["intro", "I saw grace at the gym. she can no longer introduce me to priya."],
  ["intro", "Coffee with Ada and Bob. He can no longer introduce me to Priya."],
  ["intro", "Lunch with Ada, Grace. She can no longer introduce me to Priya."],
  ["intro", "Ada's girlfriend joined us. She can no longer introduce me to Priya."],
  ["referral", "Spoke to the agency. They can no longer refer me."],
  ["intro", "Grace said she can no longer introduce me to Priya."],
  ["intro", "Bob was also going to introduce me to Priya. The intro to Priya fell through."],
  ["job", "I had a final round at Google. The role was filled."],
  ["internship", "Forwarded from Globex HR:\nThe internship has been filled.\nWe wish you luck."],
  // Her own, not the one she offered.
  ["internship", "Coffee with Ada. The internship fell through."],
  ["job", "Coffee with Ada. The job fell through."],
  ["speaker", "She backed out of the panel."],
  ["speaker", "She can no longer do the panel."],
  // Not final, or said of two people, or good news.
  ["intro", "He said she can no longer introduce me to Priya."],
  ["intro", "She changed her mind about introducing me to Priya!"],
  ["intro", "Intro with Priya fell through."],
  ["intro", "She can't introduce me to Priya."],
  ["intro", "Ada can't do the intro on Monday."],
  ["intro", "The intro was cancelled."],
  ["intro", "The intro is off."],
  ["job", "The role is closed."],
  ["mentor", "She couldn't coach me in person so we do it on Zoom."],
];
for (const [name, note] of LEAVES) {
  test(`leaves the ${name} alone: ${note || "(empty note)"}`, () => assert.deepEqual(taken(note, [OFFERS[name]]), []));
}

test("only the offer it speaks of is taken back", () => {
  const all = [intro, referral, internship, mentor];
  assert.deepEqual(taken("She can no longer refer me.", all), [referral]);
  assert.deepEqual(taken("The internship has been filled.", all), [internship]);
  assert.deepEqual(taken("She can no longer mentor me.", all), [mentor]);
  assert.deepEqual(taken("The role was filled.", all), []);
  assert.deepEqual(taken("The intro fell through.", [referral]), []);
});

test("an offer is known by its kind and its label", () => {
  const offers: [string, ReadableOffer][] = [
    ["She can no longer introduce me to Tom.", { kind: "introduction", label: "intro to Priya" }],
    ["The design role was filled.", { kind: "job", label: "backend role on her team" }],
    ["The intro fell through.", { kind: "job", label: "backend role" }],
    ["She can no longer invest in us.", { kind: "introduction", label: "intro to investors she knows" }],
    ["She can no longer refer me.", { kind: "advice", label: "review my resume" }],
    ["The role was filled.", { kind: "advice", label: "help with my job search" }],
    ["The podcast fell through.", { kind: "speaker", label: "panel at the summit" }],
    // It names a part of the offer, or somebody the label only mentions.
    ["She can no longer introduce me to Priya.", { kind: "introduction", label: "intro to Priya and Marcus at Stripe" }],
    ["She can no longer introduce me to Priya.", { kind: "introduction", label: "intro to Priya's cofounder" }],
    ["She can no longer introduce me to Priya.", { kind: "introduction", label: "intro to a friend of Priya" }],
    ["The Figma intro fell through.", { kind: "introduction", label: "intros to people at Stripe & Figma" }],
    ["The January intro fell through.", { kind: "introduction", label: "intro to Priya in January" }],
    ["The summer internship was filled.", { kind: "internship", label: "summer or fall internship at Ramp" }],
    ["The senior role was filled.", { kind: "job", label: "junior role under the senior PM" }],
  ];
  for (const [note, offer] of offers) assert.deepEqual(taken(note, [offer]), [], note);
});

test("the person is known by their first, full or preferred name, not their last", () => {
  const note = (name: string) => `${name} can no longer introduce me to Priya.`;
  const kim = ["Grace Kim", "Gigi"];
  for (const name of ["Grace", "Grace Kim", "gigi", "She"]) assert.deepEqual(taken(note(name), [intro], kim), [intro], name);
  for (const name of ["Kim", "Grace Park", "Grace or Bob", "My friend Grace", "Nobody"]) assert.deepEqual(taken(note(name), [intro], kim), [], name);
});

test("two offers of one kind: the one it names, or neither", () => {
  const other: ReadableOffer = { kind: "introduction", label: "intro to Grace at Figma" };
  const sameCompany: ReadableOffer = { kind: "introduction", label: "intro to Grace at Stripe" };
  assert.deepEqual(taken("She can no longer introduce me to Priya.", [intro, other]), [intro]);
  assert.deepEqual(taken("She can no longer introduce me.", [intro, other]), []);
  assert.deepEqual(taken("The Stripe intro fell through.", [intro, sameCompany]), []);
  const manager: ReadableOffer = { kind: "introduction", label: "intro to Priya's manager" };
  assert.deepEqual(taken("She can no longer introduce me to Priya.", [intro, manager]), [intro]);
  assert.deepEqual(taken("She can no longer introduce me.", [intro, manager]), []);
  const london: ReadableOffer = { kind: "job", label: "backend role in the London office" };
  assert.deepEqual(taken("The backend role was filled.", [OFFERS.job, london]), []);
});

test("one offer noted twice is taken back twice", () => {
  const again: ReadableOffer = { kind: "introduction", label: "introduce me to Priya" };
  assert.deepEqual(taken("She can no longer introduce me to Priya.", [intro, again]), [intro, again]);
});

test("the same offer made again, even under a bare label", () => {
  const as = (kind: ReadableOffer["kind"], label: string) => ({ kind, label });
  assert.equal(isSameOffer(as("introduction", "intro to Priya at Stripe"), as("introduction", "introduce me to Priya")), true);
  assert.equal(isSameOffer(as("introduction", "intro to Priya"), as("introduction", "intro to Grace")), false);
  assert.equal(isSameOffer(as("internship", "internship"), as("internship", "Internship")), true);
  assert.equal(isSameOffer(as("internship", "internship"), as("internship", "summer infra internship")), false);
  assert.equal(isSameOffer(as("job", "Acme"), as("referral", "Acme")), false);
});

test("it says which words took the offer back", () => {
  const [found] = offersTakenBack("Coffee with Ada. She can no longer introduce me to Priya.", [intro], ADA);
  assert.equal(found.said, "she can no longer introduce me to priya");
  assert.equal(saysAlready("Coffee with Ada!  She can no longer introduce me to Priya!!", found.said), true);
  assert.equal(saysAlready("She can no longer introduce me to Grace.", found.said), false);
});

test("a refusal is not stored as an offer, anything more than one is", () => {
  assert.equal(isTakeBack("She can no longer introduce me to Priya."), true);
  assert.equal(isTakeBack("Bob can't introduce me to Priya anymore."), true);
  assert.equal(isTakeBack("The intro fell through."), true);
  for (const offer of [
    "",
    "She offered to introduce me to Priya.",
    "Her team has a summer infra internship.",
    "She can't refer me anymore, but she will introduce me to Priya.",
    "She can no longer refer me, but she's happy to review my portfolio.",
    "The internship was filled, but there's one on the data team.",
    "Bob can no longer refer me, so Ada stepped in.",
    "The intro was cancelled. We moved it to Thursday.",
    "The intro fell through. She'll try again in March.",
    "She can't refer me. She offered to introduce me to Priya.",
    "She can't introduce me to Priya today.",
    "She won't mind introducing me to Priya.",
    "The senior role was filled, so she'll refer me for the junior one.",
  ]) {
    assert.equal(isTakeBack(offer), false, offer);
  }
});

test("a very long or odd note is read at once", () => {
  for (const note of [
    "She talked about how the quarter had been going, and can't complain. ".repeat(3000),
    `She can no longer${" ".repeat(100_000)}introduce me`,
    `${"QUJD".repeat(50_000)}\n\nShe can no longer introduce me to Priya.`,
    "a".repeat(200_000),
    "\n".repeat(200_000),
    "Ada ".repeat(75),
    `She can no longer introduce me to ${"Priya ".repeat(44)}`,
    `Coffee with ${"Ada Ada ".repeat(30)}`,
    `The ${"intro ".repeat(45)}fell through`,
  ]) {
    const started = performance.now();
    taken(note);
    const took = performance.now() - started;
    assert.ok(took < 100, `${took} ms for ${note.slice(0, 40)}`);
  }
});
