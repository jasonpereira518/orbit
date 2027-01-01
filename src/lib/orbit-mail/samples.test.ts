import assert from "node:assert/strict";
import { test } from "node:test";
import { MAIL_CASES, MAIL_IDS, MAILS } from "./catalogue";
import { sampleMail } from "./samples";

process.env.APP_BASE_URL = "https://o.test";

const LIVE = MAIL_IDS.filter((id) => MAILS[id].state === "live");
const SAMPLES = LIVE.flatMap((id) => MAIL_CASES[id]!.map((c) => ({ name: `${id}/${c.id}`, id, caseId: c.id, mail: sampleMail(id, c.id)! })));

test("every case of every live email meets the rules every email must meet", () => {
  assert.equal(SAMPLES.length, 9);
  for (const { name, mail } of SAMPLES) {
    assert.ok(mail.html.length < 100_000 && mail.text.length > 0, name);
    assert.ok(!/Priya|Marcus|Tom|Elena|Maya/.test(mail.subject), "no name in a subject in this step");
  }
});

test("each case shows something of its own", () => {
  assert.equal(new Set(SAMPLES.map((s) => s.mail.html)).size, SAMPLES.length);
  const five = sampleMail("radar_monday", "five")!.text;
  for (const name of ["Priya", "Marcus", "Tom", "Elena", "Maya", "Austin Climate Meetup"]) assert.ok(five.includes(name), name);
  assert.ok(!/Priya|Marcus|Tom|Elena|Maya/.test(sampleMail("radar_monday", "events")!.text));
  assert.match(five, /\nMaya Lindqvist[^]*\nAustin Climate Meetup · Fri, Jan 8\n {2}\+ 1 program\n/, "what else was found, after the people in the same section");
  assert.equal(five.split("OPPORTUNITIES").length, 2);
  assert.match(sampleMail("credits", "pack")!.text, /pack credits/);
});

test("a sample's links are plain addresses, and none of them can turn an email off", () => {
  for (const { name, mail } of SAMPLES) {
    assert.ok(mail.html.includes('href="https://o.test/'), name);
    assert.ok(!/\/api\//.test(mail.html + mail.text), name);
    assert.equal(mail.turnOffUrl, "https://o.test/settings", name);
  }
});

test("a sample can be light or dark, and is otherwise the email as it is sent", () => {
  for (const { name, id, caseId, mail } of SAMPLES) {
    assert.match(mail.html, /prefers-color-scheme: dark/, name);
    assert.match(sampleMail(id, caseId, { theme: "light" })!.html, /content="light"/, name);
    assert.match(sampleMail(id, caseId, { theme: "dark" })!.html, /content="dark"/, name);
  }
});

test("only a live email has samples, and only of the cases on its list", () => {
  assert.deepEqual(Object.keys(MAIL_CASES).sort(), [...LIVE].sort());
  for (const caseId of ["80", "constructor", ""]) assert.equal(sampleMail("receipt", caseId), null);
  for (const caseId of ["five", "constructor", ""]) assert.equal(sampleMail("credits", caseId), null);
});
