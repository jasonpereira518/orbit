/**
 * The one look every email from Orbit has: night sky with the headline on top, light paper
 * below. The approved pictures are in docs/superpowers/specs/2026-12-31-orbit-emails/.
 *
 * It is written for real mail apps, which is why it looks the way it does:
 *  - The inline styles are the light, phone version, so an app that drops `<style>` still gets a
 *    whole email. Dark and computer sizes are added on top.
 *  - Outlook on Windows ignores `max-width`, web fonts and pictures behind a cell. It gets a
 *    600px table around the email, Georgia, and the header's solid color.
 *  - Gmail can drop a whole `style` attribute or block for one `url()` in it. So the stars are
 *    the cell's `background` attribute, and the font has a block of its own.
 *  - Some apps drop a media query that is inside another, so each stands by itself.
 *  - Some apps change an email's colors in dark mode and leave its pictures alone. So the stars
 *    are see-through, and the headline always sits on the cell's color, whatever that becomes.
 *
 * Nothing here reaches the database, so previews and tests can use it too.
 */
import { getAppBaseUrl } from "@/lib/app-url";
import { escapeHtml } from "@/lib/escape-html";
import type { BuiltMail, MailLink } from "@/lib/orbit-mail/send";

export type MailRow = {
  title: string;
  path?: string;
  /** A smaller line between the title and `line`. */
  quiet?: string | null;
  /** Empty when the title says it all. */
  line: string;
};
export type MailBlock = { kind: "text"; text: string } | { kind: "rows"; heading?: string; rows: MailRow[] };
export type MailContent = {
  subject: string;
  headline: string;
  blocks: MailBlock[];
  button: { label: string; path: string };
  /** The footer's first sentence. */
  why: string;
  turnOffUrl: string | null;
  /** Where the reader chooses which emails they get. The notification settings when left out. */
  choosePath?: string;
};
/** auto follows the reader's app. light and dark are for previews. */
export type MailTheme = "auto" | "light" | "dark";

const NIGHT = "#050a1c";
const HEADLINE = "#e8f3f1";
/** `around` is what shows beside the email on a computer. */
const LIGHT = { around: "#f3f3f1", paper: "#fbfbf9", ink: "#1a1c1a", quiet: "#5f6760", line: "#e4e7e1", button: "#0f3d3e", label: "#ffffff" };
const DARK = { around: "#141517", paper: "#1b1d20", ink: "#e7ecf1", quiet: "#a4adb5", line: "#3b3f45", button: "#7cc3e2", label: "#0b1a20" };

const SANS = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const SERIF = "font-family:'Fraunces',Georgia,'Times New Roman',serif;font-weight:500";
/** A name with no spaces in it breaks instead of making the email wider than the phone. */
const BREAK = "overflow-wrap:anywhere;word-break:break-word";
const TABLE = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"`;

/** Some apps fill the preview line with whatever text comes next. These characters take that room and show nothing. */
const PREVIEW_FILLER = "&#847;&zwnj;&nbsp;".repeat(120);

const DARK_RULES = `
    .page, .paper { background-color: ${DARK.paper} !important; }
    .ink { color: ${DARK.ink} !important; }
    .quiet { color: ${DARK.quiet} !important; }
    .row { border-color: ${DARK.line} !important; }
    .btn { background-color: ${DARK.button} !important; }
    .btn a { color: ${DARK.label} !important; }`;
/** On a computer. `html` makes it outrank the light color, which comes later. */
const DARK_AROUND = `{ html .page { background-color: ${DARK.around} !important; } }`;

export function renderMail(
  content: MailContent,
  { header, link, theme = "auto" }: { header: "tall" | "short"; link: MailLink; theme?: MailTheme }
): BuiltMail {
  const { subject, turnOffUrl } = content;
  const base = getAppBaseUrl();
  // Changing settings isn't coming back to Orbit, so the footer's addresses skip `link`.
  const chooseUrl = `${base}${content.choosePath ?? "/settings#settings-notifications"}`;
  return {
    subject,
    html: renderHtml(content, { tall: header === "tall", link, theme, base, chooseUrl }),
    text: renderText(content, link, chooseUrl),
    turnOffUrl,
  };
}

type Render = { tall: boolean; link: MailLink; theme: MailTheme; base: string; chooseUrl: string };

function renderHtml(content: MailContent, { tall, link, theme, base, chooseUrl }: Render): string {
  const headline = escapeHtml(content.headline);
  const scheme = theme === "auto" ? "light dark" : theme;
  const darkBlock =
    theme === "light"
      ? ""
      : `
  <style>${
    theme === "dark"
      ? `${DARK_RULES}
    @media (min-width: 600px) ${DARK_AROUND}`
      : `
    @media (prefers-color-scheme: dark) {${DARK_RULES}
    }
    @media (prefers-color-scheme: dark) and (min-width: 600px) ${DARK_AROUND}`
  }
  </style>`;

  const file = (path: string) => escapeHtml(base + path);
  // No description: the name is written beside it, and would be read out twice.
  const logo = `<img src="${file("/orbit-logo.png")}" alt="" width="26" height="26" style="display:block;border:0;" />`;
  // Inside the sky's own cell: between two cells a hairline of paper shows at some zoom levels.
  const sunrise = `
            <tr><td><img src="${file("/brand/mail-sunrise-1.jpg")}" alt="" width="600" style="display:block;width:100%;height:auto;border:0;" /></td></tr>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="${scheme}" />
  <meta name="supported-color-schemes" content="${scheme}" />
  <title>${escapeHtml(content.subject)}</title>
  <style>:root { color-scheme: ${scheme}; }</style>
  <style>
    @font-face { font-family: 'Fraunces'; font-weight: 500; src: url(${base}/brand/fraunces-500.woff2) format('woff2'); }
    h1 { text-wrap: balance; }
    /* Apple Mail makes dates and times into blue links. */
    a[x-apple-data-detectors] { color: inherit !important; text-decoration: none !important; }
  </style>${darkBlock}
  <style>
    @media (min-width: 600px) {
      .page { background-color: ${LIGHT.around} !important; }
      .edge { padding: 28px 0 !important; }
      .sky { border-radius: 14px 14px 0 0; }
      .head { padding: 30px 36px ${tall ? 12 : 24}px !important; }${tall ? "\n      .head h1 { font-size: 38px !important; }" : ""}
      .paper { padding: 14px 36px 36px !important; border-radius: 0 0 14px 14px; }
      .fit { width: auto !important; }
      .btn a { padding: 15px 28px !important; }
      .foot { padding-top: 28px !important; }
    }
  </style>
  <!--[if mso]><style>.serif { font-family: Georgia, serif !important; }</style><![endif]-->
</head>
<body class="page" style="margin:0;padding:0;background-color:${LIGHT.paper};-webkit-text-size-adjust:100%;">
  <div class="pre" style="display:none;max-height:0;overflow:hidden;font-size:1px;line-height:1px;mso-hide:all;">${headline}${PREVIEW_FILLER}</div>
  ${TABLE} class="page" bgcolor="${LIGHT.paper}" style="background-color:${LIGHT.paper};">
    <tr><td class="edge" align="center" style="padding:0;">
      <!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
      ${TABLE} style="width:100%;max-width:600px;">
        <tr><td class="sky" align="left" bgcolor="${NIGHT}" background="${file("/brand/mail-stars-1.png")}" style="background-color:${NIGHT};">
          ${TABLE}>
            <tr><td class="head" style="padding:26px 24px ${tall ? 8 : 24}px;">
              ${TABLE}>
                <tr>
                  <td width="26">${logo}</td>
                  <td class="serif" style="padding-left:9px;${SERIF};font-size:18px;line-height:26px;color:${HEADLINE};">Orbit</td>
                </tr>
                <tr><td colspan="2" style="padding-top:${tall ? 32 : 24}px;">
                  <h1 class="serif" style="margin:0;${SERIF};font-size:${tall ? 31 : 26}px;line-height:1.17;color:${HEADLINE};${BREAK};">${headline}</h1>
                </td></tr>
              </table>
            </td></tr>${tall ? sunrise : ""}
          </table>
        </td></tr>
        <tr><td class="paper" align="left" bgcolor="${LIGHT.paper}" style="background-color:${LIGHT.paper};padding:8px 24px 28px;">
          ${TABLE}>
            ${content.blocks.map((block) => renderBlock(block, link)).join("\n            ")}
            <tr><td style="padding-top:${content.blocks.at(-1)?.kind === "rows" ? 8 : 22}px;">${renderButton(content.button, link)}</td></tr>
            <tr><td class="foot quiet" style="padding-top:24px;${SANS};font-size:13px;line-height:1.6;color:${LIGHT.quiet};${BREAK};">${renderFooter(content, chooseUrl)}</td></tr>
          </table>
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`;
}

function renderBlock(block: MailBlock, link: MailLink): string {
  if (block.kind === "text") {
    return `<tr><td class="ink" style="padding-top:18px;${SANS};font-size:16px;line-height:1.6;color:${LIGHT.ink};${BREAK};">${escapeHtml(block.text)}</td></tr>`;
  }
  const heading = block.heading
    ? `<tr><td style="padding-top:24px;"><h2 class="serif ink" style="margin:0;${SERIF};font-size:18px;line-height:1.3;color:${LIGHT.ink};${BREAK};">${escapeHtml(block.heading)}</h2></td></tr>\n            `
    : "";
  // The first row sits closer to its heading than the heading does to what is above it.
  const firstTop = block.heading ? 10 : 17;
  return heading + block.rows.map((row, i) => renderRow(row, i === 0 ? { top: firstTop } : { top: 17, line: true }, link)).join("\n            ");
}

function renderRow(row: MailRow, { top, line }: { top: number; line?: boolean }, link: MailLink): string {
  const title = escapeHtml(row.title);
  const name = row.path
    ? `<a class="ink" href="${escapeHtml(link(row.path))}" style="color:${LIGHT.ink};text-decoration:none;">${title}</a>`
    : title;
  const quiet = row.quiet
    ? `<div class="quiet" style="font-size:13px;line-height:1.5;color:${LIGHT.quiet};">${escapeHtml(row.quiet)}</div>`
    : "";
  const line2 = row.line
    ? `<div class="quiet" style="font-size:15px;line-height:1.5;color:${LIGHT.quiet};">${escapeHtml(row.line)}</div>`
    : "";
  return `<tr><td class="row" style="padding:${top}px 0 17px;${line ? `border-top:1px solid ${LIGHT.line};` : ""}${SANS};${BREAK};"><div class="ink" style="font-size:16px;line-height:1.35;font-weight:600;color:${LIGHT.ink};">${name}</div>${quiet}${line2}</td></tr>`;
}

/** Outlook on Windows ignores a link's padding, so there the cell has it. */
function renderButton(button: MailContent["button"], link: MailLink): string {
  return `${TABLE} class="fit"><tr><td class="btn" align="center" bgcolor="${LIGHT.button}" style="background-color:${LIGHT.button};border-radius:10px;mso-padding-alt:15px 18px;"><a href="${escapeHtml(link(button.path))}" style="display:block;padding:15px 18px;${SANS};font-size:16px;line-height:1.2;font-weight:600;color:${LIGHT.label};text-decoration:none;${BREAK};">${escapeHtml(button.label)}</a></td></tr></table>`;
}

function renderFooter({ why, turnOffUrl }: MailContent, chooseUrl: string): string {
  const a = (url: string, label: string) =>
    `<a class="quiet" href="${escapeHtml(url)}" style="color:${LIGHT.quiet};text-decoration:underline;">${label}</a>`;
  const choices = turnOffUrl
    ? `${a(turnOffUrl, "Turn it off")} or ${a(chooseUrl, "choose what Orbit sends you")}`
    : a(chooseUrl, "Choose what Orbit sends you");
  return `${escapeHtml(why)} ${choices}.`;
}

function renderText({ headline, blocks, button, why, turnOffUrl }: MailContent, link: MailLink, chooseUrl: string): string {
  const row = ({ title, path, quiet, line }: MailRow) => [
    quiet ? `${title} — ${quiet}` : title,
    ...(line ? [`  ${line}`] : []),
    ...(path ? [`  ${link(path)}`] : []),
    "",
  ];
  return [
    headline,
    "",
    ...blocks.flatMap((block) =>
      block.kind === "text"
        ? [block.text, ""]
        : [...(block.heading ? [block.heading.toUpperCase(), ""] : []), ...block.rows.flatMap(row)]
    ),
    `${button.label}: ${link(button.path)}`,
    "",
    "—",
    why,
    ...(turnOffUrl ? [`Turn it off: ${turnOffUrl}`] : []),
    `Choose what Orbit sends you: ${chooseUrl}`,
  ].join("\n");
}
