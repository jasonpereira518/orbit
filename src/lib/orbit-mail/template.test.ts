import assert from "node:assert/strict";
import { test } from "node:test";
import { escapeHtml } from "@/lib/escape-html";
import { renderMail, type MailContent, type MailRow } from "@/lib/orbit-mail/template";

process.env.APP_BASE_URL = "https://o.test";

const link = (path: string) => `https://o.test/open?to=${encodeURIComponent(path)}&t=1`;

const sample: MailContent = {
  subject: "3 people worth a message this week",
  headline: "Your week on Radar",
  blocks: [
    { kind: "text", text: "Three people & one event." },
    {
      kind: "rows",
      heading: "Follow up",
      rows: [
        { title: "<b>Eve</b>", path: '/radar?focus="1"', quiet: "Reconnect · Acme", line: "You promised it two weeks ago." },
        { title: "Marcus", path: "/radar?focus=2", quiet: null, line: "Started a new role in December." },
      ],
    },
    { kind: "rows", rows: [{ title: "Coffee <with> Tom", path: "/radar?focus=3", line: "10:00 AM. You last met in May." }] },
  ],
  button: { label: "Open Radar", path: "/radar" },
  why: "You get this on Mondays.",
  turnOffUrl: "https://o.test/off",
};

const count = (text: string, what: RegExp) => [...text.matchAll(what)].length;
const rowsOf = (content: MailContent): MailRow[] => content.blocks.flatMap((b) => (b.kind === "rows" ? b.rows : []));
/** Every address a click can open, as the reader's app would see it. */
const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&"));

const html = renderMail(sample, { header: "tall", link }).html;

test("the email is light, safe and readable", () => {
  assert.ok(html.length < 100_000);
  assert.ok(!html.includes("<script") && html.includes("&lt;b&gt;Eve&lt;/b&gt;"));
  assert.equal(count(html, /class="btn"/g), 1);
  assert.ok([...html.matchAll(/font-size:(\d+)px/g)].every((m) => +m[1] >= 13 || m[1] === "1")); // 1px: the hidden preview line
  assert.ok([...html.matchAll(/<img [^>]*>/g)].every((m) => /alt="/.test(m[0]) && /width="\d+"/.test(m[0])));
  assert.match(html, /<html lang="en"/);
  assert.ok(html.includes(`<title>${escapeHtml(sample.subject)}</title>`));
  assert.match(html, /<h1[^>]*>Your week on Radar<\/h1>/);
  assert.ok(count(html, /<table /g) === count(html, /<table role="presentation"/g), "a table that only lays things out says so");
});

test("nothing from the content can end an attribute or start a tag", () => {
  const nasty = `"><img src=x onerror=1>`;
  const mail = renderMail(
    {
      subject: nasty,
      headline: nasty,
      blocks: [
        { kind: "text", text: nasty },
        { kind: "rows", heading: nasty, rows: [{ title: nasty, path: `/${nasty}`, quiet: nasty, line: nasty }] },
      ],
      button: { label: nasty, path: `/${nasty}` },
      why: nasty,
      turnOffUrl: `https://o.test/${nasty}`,
      choosePath: `/${nasty}`,
    },
    { header: "short", link: (path) => `https://o.test${path}` }
  );
  assert.ok(!mail.html.includes("<img src=x"));
  assert.equal(mail.subject, nasty, "a subject is not HTML");
});

test("the preview line is the headline, then enough invisible filler that no app shows body text after it", () => {
  const preview = html.match(/<div class="pre"[^>]*>([\s\S]*?)<\/div>/)![1];
  assert.ok(preview.startsWith(escapeHtml(sample.headline)));
  assert.equal(count(preview, /&#847;&zwnj;&nbsp;/g), 120);
  assert.equal(preview.replace(/&#847;|&zwnj;|&nbsp;|\s/g, ""), escapeHtml(sample.headline).replace(/\s/g, ""));
});

test("the headline is text on a solid color, and only the tall header has the sunrise", () => {
  assert.match(html, /<td class="sky"[^>]*bgcolor="#050a1c"[\s\S]*?Your week on Radar/);
  assert.match(html, /<td class="sky"[^>]*style="background-color:#050a1c;/);
  const short = renderMail(sample, { header: "short", link }).html;
  assert.ok(html.includes("mail-sunrise-1.jpg") && !short.includes("mail-sunrise-1.jpg"));
  assert.match(short, /<h1[^>]*font-size:26px/);
  assert.ok(!short.includes("38px"), "the short headline is the same size on a computer");
});

test("sizes and light colors are the approved ones", () => {
  assert.match(html, /<h1 [^>]*font-size:31px/);
  assert.match(html, /@media \(min-width: 600px\) \{[^@]*\.head h1 \{ font-size: 38px !important; \}/);
  assert.match(html, /<td class="btn"[^>]* bgcolor="#0f3d3e" style="background-color:#0f3d3e;border-radius:10px;[^"]*"><a [^>]*[;"]color:#ffffff;/);
  assert.match(html, /<td class="paper"[^>]* bgcolor="#fbfbf9" style="background-color:#fbfbf9;/);
  const colors = (name: string) => new Set([...html.matchAll(new RegExp(`class="(?:\\w+ )?${name}"[^>]*[;"]color:(#\\w+)`, "g"))].map((m) => m[1]));
  assert.deepEqual([...colors("ink")], ["#1a1c1a"]);
  assert.deepEqual([...colors("quiet")], ["#5f6760"]);
  assert.match(html, /<td class="row" style="[^"]*border-top:1px solid #e4e7e1;/);
});

test("the logo has no description, because its name is written beside it", () => {
  assert.match(html, /<img [^>]*orbit-logo\.png" alt="" width="26"[^>]*>[\s\S]{0,40}<td [^>]*>Orbit<\/td>/);
});

test("every picture and the font come from Orbit's own address", () => {
  const sources = [...html.matchAll(/(?:src|background)="([^"]*)"|url\(([^)]*)\)/g)].map((m) => m[1] ?? m[2]);
  assert.equal(sources.length, 4);
  assert.ok(sources.every((s) => s.startsWith("https://o.test/")), sources.join());
});

test("dark is only inside the media query, unless a preview asks for it", () => {
  assert.match(html, /@media \(prefers-color-scheme: dark\)[\s\S]*#1b1d20/);
  assert.match(html, /<meta name="color-scheme" content="light dark"/);
  assert.ok(!renderMail(sample, { header: "tall", link, theme: "light" }).html.includes("#1b1d20"));
  const dark = renderMail(sample, { header: "tall", link, theme: "dark" }).html;
  assert.ok(dark.includes("#1b1d20") && !dark.includes("prefers-color-scheme: dark"));
});

test("no media query is inside another, where some apps drop it", () => {
  const around = "{ html .page { background-color: #141517 !important; } }";
  for (const [theme, wide] of [["auto", "(prefers-color-scheme: dark) and (min-width: 600px)"], ["light", null], ["dark", "(min-width: 600px)"]] as const) {
    const mail = renderMail(sample, { header: "tall", link, theme }).html;
    for (const [, css] of mail.matchAll(/<style>([\s\S]*?)<\/style>/g)) {
      let depth = 0;
      for (const [mark] of css.matchAll(/[{}]|@media/g)) {
        if (mark === "@media") assert.equal(depth, 0, `${theme}: ${css}`);
        else depth += mark === "{" ? 1 : -1;
      }
      assert.equal(depth, 0);
    }
    assert.equal(mail.includes("#141517"), wide !== null);
    if (wide) assert.ok(mail.includes(`@media ${wide} ${around}`), theme);
  }
});

test("which colors the email has is said in a block of its own, so losing another one doesn't lose it", () => {
  assert.match(html, /<style>\s*:root \{ color-scheme: light dark; \}\s*<\/style>/);
  assert.equal(count(html, /:root/g), 1);
});

test("long names break instead of widening the email", () => {
  assert.equal(count(html, /<td class="row"[^>]*overflow-wrap:anywhere;word-break:break-word/g), 3);
});

test("rows and the button remember the email; the footer's two links do not", () => {
  const all = hrefs(html);
  for (const row of rowsOf(sample)) assert.ok(all.includes(link(row.path!)), row.title);
  assert.ok(all.includes(link("/radar")));
  assert.ok(all.includes("https://o.test/off"));
  assert.ok(all.includes("https://o.test/settings#settings-notifications"));
  assert.equal(all.length, 6);
  const elsewhere = renderMail({ ...sample, choosePath: "/radar" }, { header: "short", link }).html;
  assert.ok(hrefs(elsewhere).includes("https://o.test/radar"));
});

test("a row without a page of its own is not a link", () => {
  const { html: plain, text } = renderMail(
    { ...sample, blocks: [{ kind: "rows", rows: [{ title: "Austin Climate Meetup", line: "Friday, Nov 20" }] }] },
    { header: "tall", link }
  );
  assert.ok(plain.includes("Austin Climate Meetup") && hrefs(plain).length === 3);
  assert.ok(text.includes("Austin Climate Meetup\n  Friday, Nov 20\n\n"));
});

test("plain text says the same", () => {
  const { text } = renderMail(sample, { header: "tall", link });
  for (const row of rowsOf(sample)) assert.ok(text.includes(row.title) && text.includes(row.line) && text.includes(link(row.path!)));
  assert.ok(text.startsWith("Your week on Radar\n"));
  assert.ok(text.includes("Three people & one event.") && text.includes(`Open Radar: ${link("/radar")}`));
  assert.ok(text.includes("Reconnect · Acme") && !text.includes("null"));
  assert.ok(text.includes(sample.why) && text.includes("Turn it off: https://o.test/off") && text.includes("Choose what Orbit sends you: "));
});

test("an email nobody can turn off doesn't offer it", () => {
  const mail = renderMail({ ...sample, turnOffUrl: null }, { header: "short", link });
  assert.ok(!mail.text.includes("Turn it off") && !mail.html.includes("Turn it off"));
  assert.ok(mail.html.includes("Choose what Orbit sends you</a>."));
  assert.equal(mail.turnOffUrl, null);
});

test("a row whose title says it all has no empty second line", () => {
  const rows = [{ title: "Six events", path: "/radar", line: "" }];
  const mail = renderMail({ ...sample, blocks: [{ kind: "rows", rows }] }, { header: "tall", link });
  assert.ok(!/<div[^>]*><\/div><\/td>/.test(mail.html));
  assert.ok(mail.text.includes(`Six events\n  ${link("/radar")}\n`));
});
