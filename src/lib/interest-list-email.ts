import { randomBytes } from "node:crypto";
import { withEmailDeadline } from "@/lib/email-deadline";
import { ERROR_SOURCES, recordErrorEvent } from "@/lib/error-events";
import { getWaitlistOrigin } from "@/lib/app-url";
import {
  formatTicketNumber,
  SPOTS_PER_REFERRAL,
  spotsEarned,
  type ReferralTier,
} from "@/lib/interest-list";
import { waitlistHost } from "@/lib/waitlist-host";
import { planetLabel, type WelcomePlanet } from "@/lib/welcome-planets";

// Re-exported so existing importers keep working; the definitions moved to a client-safe
// module because the pass needs them in the browser.
export {
  WELCOME_PLANETS,
  asWelcomePlanet,
  planetForSignupNumber,
  type WelcomePlanet,
} from "@/lib/welcome-planets";
import { reportError } from "@/lib/report-error";

/** The two personal links a signup gets once it has a share token. */
export type EmailLinks = { ticketUrl: string; shareUrl: string };

/** Opaque, same convention as `generateCalendarFeedToken` — no session, no guessable id. */
export function generateUnsubscribeToken() {
  return randomBytes(32).toString("base64url");
}

/** The leave link. On the waitlist's own domain, like everything else in these emails. */
export function buildUnsubscribeUrl(token: string) {
  return `${getWaitlistOrigin()}/api/interest-list/unsubscribe?token=${token}`;
}

/**
 * The dark palette. Shared with the admin invitation (`site-invite-email.ts`) and the
 * waitlist pass ticket nested inside the night-sky letter.
 */
export const BG = "#05070f";
export const TEXT = "#e8f3f1";
export const MUTED = "#9aada8";
export const FAINT = "#6d807c";
export const ACCENT = "#f2c14e";
export const FONT_STACK =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** Pass chrome — same wallet-card colours as the site-invite still pass. */
const PASS_BG = "#0e1524";
const PASS_BORDER = "#333f5a";export const INK = TEXT;export const RULE = "rgba(232,243,241,0.14)";
export const LINK = ACCENT;
export const SERIF_STACK = "'Fraunces', Georgia, 'Times New Roman', serif";

/** Hosted under `/waitlist/` so the waitlist origin serves it (see `waitlist-host.ts`). */
export const STARFIELD_PATH = "/waitlist/starfield.gif";

export function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** The footer every waitlist email ends with. */
export const WAITLIST_FOOTER = "You're getting this because you joined the Orbit waitlist.";

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const inWords = (n: number) => NUMBER_WORDS[n] ?? String(n);
const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** A body paragraph. `content` is HTML the caller has already escaped. */
export const paperParagraph = (content: string) =>
  `<tr><td style="font-size:15px;line-height:1.65;color:${MUTED};padding-bottom:16px;">${content}</td></tr>`;

/**
 * Dark wallet-pass ticket with the Open your pass CTA. Planet art and both hrefs stay on
 * the waitlist origin — no app logo, no app-base URLs. Still tables only so it nests
 * inside the night-sky shell (no kinetic CSS; that stays invite-only).
 *
 * The invite link is `/waitlist/<slug>` — the address's local part — the same path the
 * pass page shares. A `?ref=` fallback is never printed here; only the pretty path is.
 */
export function waitlistPassTicket(input: {
  planet: WelcomePlanet;
  ticketUrl: string;
  /** `/waitlist/<slug>` invite link. Shown on the ticket when it is that path form. */
  shareUrl: string;
  /** 1-based place in line when known; omitted from the ticket when missing. */
  position?: number | null;
}) {
  const place = input.position ? formatTicketNumber(input.position) : null;
  const planet = planetLabel(input.planet);
  const planetUrl = `${getWaitlistOrigin()}/landing/planets/${input.planet}.png`;
  const subtitle = place ? `No. ${place} · ${planet}` : planet;
  const label = (text: string) =>
    `<div style="font-size:11px;letter-spacing:0.1em;text-transform:uppercase;color:${FAINT};padding-bottom:3px;">${text}</div>`;
  // Only the pretty `/waitlist/<slug>` form — never a `?ref=` token URL.
  const invitePath = (() => {
    try {
      const u = new URL(input.shareUrl);
      return /^\/waitlist\/[^/?#]+$/.test(u.pathname) ? `${u.host}${u.pathname}` : null;
    } catch {
      return null;
    }
  })();
  const inviteRow = invitePath
    ? `<tr>
                          <td colspan="2" valign="top" style="padding:0 0 16px 0;">
                            ${label("Invite link")}
                            <div style="font-size:14px;line-height:1.4;color:${ACCENT};word-break:break-all;">
                              <a href="${escapeHtml(input.shareUrl)}" style="color:${ACCENT};text-decoration:none;">${escapeHtml(invitePath)}</a>
                            </div>
                          </td>
                        </tr>`
    : "";

  return `<tr>
              <td style="padding-bottom:16px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
                       style="background-color:${PASS_BG};border:1px solid ${PASS_BORDER};border-radius:18px;border-collapse:separate;">
                  <tr>
                    <td align="center" style="padding:28px 22px 20px;">
                      <img src="${escapeHtml(planetUrl)}" alt="" width="76" height="76"
                           style="display:block;border:0;outline:none;width:76px;height:76px;" />
                      <div style="font-family:${SERIF_STACK};font-size:22px;line-height:1.3;color:${TEXT};padding-top:16px;">Your Orbit pass</div>
                      <div style="font-size:14px;line-height:1.5;color:${MUTED};padding-top:4px;">${escapeHtml(subtitle)}</div>
                    </td>
                  </tr>
                  <tr>
                    <td style="border-top:1px dashed ${PASS_BORDER};padding:20px 22px 4px;">
                      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                        <tr>
                          <td valign="top" width="50%" style="padding:0 8px 16px 0;">
                            ${label("Class")}
                            <div style="font-size:15px;line-height:1.4;color:${TEXT};">Waitlist</div>
                          </td>
                          <td valign="top" width="50%" style="padding:0 0 16px 0;">
                            ${label("Planet")}
                            <div style="font-size:15px;line-height:1.4;color:${TEXT};">${escapeHtml(planet)}</div>
                          </td>
                        </tr>
                        ${inviteRow}
                      </table>
                    </td>
                  </tr>
                  <tr>
                    <td style="padding:4px 22px 22px;">
                      <a href="${escapeHtml(input.ticketUrl)}"
                         style="display:block;text-align:center;background-color:${ACCENT};color:${BG};font-weight:600;font-size:15px;text-decoration:none;padding:14px 0;border-radius:10px;">
                        Open your pass
                      </a>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>`;
}

/**
 * The night-sky letter every waitlist email shares: a twinkling starfield band, an Orbit
 * mark, an eyebrow line, a serif headline, the body rows, the sign-off and the leave link.
 *
 * NAMES ORBIT. The waitlist may say "Orbit" and show the waitlist-hosted
 * mark the way the page header does. It must not describe product features beyond the
 * sanctioned subject line, or link anywhere but the waitlist's own domain (see
 * `lib/waitlist-host.ts`). An email is the easiest thing in the world to forward.
 *
 * WRITTEN TO REACH THE INBOX. A dark letter with no printed referral URL and a plain-text
 * twin. The pass ticket (when present) nests inside; its CTA is the only button.
 * `color-scheme: dark` asks clients not to invert the sky.
 *
 * STARS. CSS animations do not run in Gmail or Outlook, so the twinkle is an animated GIF
 * (`STARFIELD_PATH`) hosted on the waitlist origin. Gmail / Apple Mail / Outlook.com play
 * it; classic Outlook desktop freezes on frame 0, which is still a readable starfield.
 * Solid `BG` underneath means a client that blocks images still gets a black letter.
 *
 * Inline styles and a table shell rather than a stylesheet: most email clients strip
 * `<style>` blocks. Mark, starfield and planet images are decorative with empty alt text.
 */
export function paperShell(input: {
  preheader?: string;
  /** Small caps line above the headline. Escaped here. */
  eyebrow?: string;
  /** Serif headline. Escaped here. Omitted, the rows start straight away. */
  headline?: string;
  rows: string;
  unsubscribeUrl: string;
}) {
  const origin = getWaitlistOrigin();
  const markUrl = `${origin}/waitlist/logo.png`;
  const starfieldUrl = `${origin}${STARFIELD_PATH}`;
  const mark = `<tr>
              <td style="padding-bottom:18px;">
                <img src="${escapeHtml(markUrl)}" alt="" width="40" height="40"
                     style="display:block;border:0;outline:none;width:40px;height:40px;border-radius:20px;" />
              </td>
            </tr>`;
  const eyebrow = input.eyebrow
    ? `<tr>
              <td style="padding-bottom:18px;font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:${FAINT};">
                ${escapeHtml(input.eyebrow)}
              </td>
            </tr>`
    : "";
  const headline = input.headline
    ? `<tr>
              <td style="font-family:${SERIF_STACK};font-size:25px;line-height:1.25;color:${TEXT};padding-bottom:16px;">
                ${escapeHtml(input.headline)}
              </td>
            </tr>`
    : "";
  const preheader = input.preheader
    ? `<span style="display:none;font-size:1px;color:${BG};line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;">
      ${escapeHtml(input.preheader)}
    </span>`
    : "";
  // Full-width band above the letter. width=480 matches the column; height keeps aspect
  // of the 600×220 asset. Empty alt: decorative, and a blocked image must not leave a
  // broken-image glyph in the letter.
  const starfield = `<tr>
              <td style="padding:0 0 22px 0;font-size:0;line-height:0;">
                <img src="${escapeHtml(starfieldUrl)}" alt="" width="480" height="176"
                     style="display:block;border:0;outline:none;width:100%;max-width:480px;height:auto;" />
              </td>
            </tr>`;

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="color-scheme" content="dark" />
    <meta name="supported-color-schemes" content="dark" />
  </head>
  <body style="margin:0;padding:0;background-color:${BG};font-family:${FONT_STACK};color:${TEXT};">
    ${preheader}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:${BG};">
      <tr>
        <td align="center" style="padding:36px 20px 44px;background-color:${BG};">
          <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="max-width:480px;width:100%;">
            ${starfield}
            ${mark}
            ${eyebrow}
            ${headline}
            ${input.rows}
            <tr>
              <td style="font-size:15px;line-height:1.65;color:${TEXT};padding-top:4px;padding-bottom:28px;">
                — Jason
              </td>
            </tr>
            <tr>
              <td style="font-size:12px;line-height:1.6;color:${FAINT};border-top:1px solid ${RULE};padding-top:18px;">
                ${WAITLIST_FOOTER}
                <a href="${escapeHtml(input.unsubscribeUrl)}" style="color:${FAINT};text-decoration:underline;">Leave the waitlist</a>.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

/** Subject on every waitlist welcome — name + positioning, no place-in-line (that stays in the body). */
export const WELCOME_SUBJECT = "You're on the list | Orbit — Personal Networking Intelligence";

/**
 * Sent the moment someone joins (and again when someone who left rejoins).
 *
 * It says three things: your place in line, that seats open in waves and the invite will
 * come by email, and how to move up. `position` is null only when the line could not be
 * counted at join time; the email then leaves the number out rather than guessing one.
 * The referral link itself is not in the email: the pass page shows it with a copy button,
 * and a printed `?ref=` URL was one of the things filters held against it.
 */
export function buildInterestListWelcomeEmail(input: {
  unsubscribeUrl: string;
  planet: WelcomePlanet;
  links?: EmailLinks;
  position?: number | null;
  /** In-person / operator-added signups: named in the opening line of the welcome note. */
  signupEventLabel?: string | null;
}) {
  const place = input.position ? formatTicketNumber(input.position) : null;
  const subject = WELCOME_SUBJECT;
  const headline = "Your place is held.";
  const eventLabel = input.signupEventLabel?.trim();
  const eventLead = eventLabel
    ? `You're receiving this because you filled out the interest form at ${eventLabel}.`
    : null;
  const thanks = `Thanks for joining the Orbit waitlist.${place ? ` You're #${place} in line.` : ""} Seats open in waves — when yours is ready, I'll email you from here.`;
  const opening = eventLead ? `${eventLead} ${thanks}` : thanks;
  const moveUp = `Want to move up? Every friend who joins from your pass bumps you ${SPOTS_PER_REFERRAL} spots.`;

  const inviteLine =
    input.links && /\/waitlist\/[^/?#]+$/.test(input.links.shareUrl)
      ? `Your invite link: ${input.links.shareUrl}`
      : null;

  const text = [
    headline,
    "",
    opening,
    "",
    ...(input.links
      ? [moveUp, "", ...(inviteLine ? [inviteLine, ""] : []), `Open your pass: ${input.links.ticketUrl}`, ""]
      : []),
    "— Jason",
    "",
    "—",
    WAITLIST_FOOTER,
    `Leave the waitlist: ${input.unsubscribeUrl}`,
  ].join("\n");

  const rows = [
    paperParagraph(escapeHtml(opening)),
    ...(input.links
      ? [
          paperParagraph(escapeHtml(moveUp)),
          waitlistPassTicket({
            planet: input.planet,
            ticketUrl: input.links.ticketUrl,
            shareUrl: input.links.shareUrl,
            position: input.position,
          }),
        ]
      : []),
  ].join("\n            ");

  const html = paperShell({
    preheader: "Your place is held on the Orbit waitlist.",
    eyebrow: place ? `Orbit · No. ${place}` : "Orbit · On the waitlist",
    headline,
    rows,
    unsubscribeUrl: input.unsubscribeUrl,
  });

  return { subject, html, text };
}

/** What each referral tier's email says. `move-up` and `joined` share the first-friend note. */
function tierCopy(tier: ReferralTier, friends: number) {
  const moved = spotsEarned(friends);
  switch (tier.id) {
    case "priority-beta":
      return {
        subject: "Priority beta access",
        headline: "You've unlocked priority beta access.",
        body: `${capitalize(inWords(friends))} friends joined from your pass. You'll get first look at new features in the beta, and you've moved up ${moved} spots.`,
      };
    case "early-access":
      return {
        subject: "You've unlocked early access",
        headline: "You've unlocked early access.",
        body: `${capitalize(inWords(friends))} friends joined from your pass, so you'll be invited early. There's nothing else to do; your invite will come by email.`,
      };
    case "founding":
      return {
        subject: "You're a founding member",
        headline: "You're a founding member.",
        body: `${capitalize(inWords(friends))} friends joined from your pass. You'll carry the founding member badge, and you've moved up ${moved} spots.`,
      };
    default:
      return {
        subject: "You moved up",
        headline: `You moved up ${SPOTS_PER_REFERRAL} spots.`,
        body: `A friend joined from your pass, so you're ${SPOTS_PER_REFERRAL} spots closer. Every friend after that moves you up ${SPOTS_PER_REFERRAL} more.`,
      };
  }
}

/** Sent to a referrer when their friends unlock a referral tier (1, 3, 5 or 10 friends). */
export function buildTierEmail(input: {
  unsubscribeUrl: string;
  planet: WelcomePlanet;
  links: EmailLinks;
  tier: ReferralTier;
}) {
  const { subject, headline, body } = tierCopy(input.tier, input.tier.at);
  const thanks = "Thank you for passing it on.";
  const inviteLine = /\/waitlist\/[^/?#]+$/.test(input.links.shareUrl)
    ? `Your invite link: ${input.links.shareUrl}`
    : null;

  const text = [
    headline,
    "",
    body,
    "",
    thanks,
    "",
    ...(inviteLine ? [inviteLine, ""] : []),
    `Open your pass: ${input.links.ticketUrl}`,
    "",
    "— Jason",
    "",
    "—",
    WAITLIST_FOOTER,
    `Leave the waitlist: ${input.unsubscribeUrl}`,
  ].join("\n");

  const html = paperShell({
    preheader: thanks,
    eyebrow: `Orbit · ${input.tier.label}`,
    headline,
    rows: [
      paperParagraph(escapeHtml(body)),
      paperParagraph(escapeHtml(thanks)),
      waitlistPassTicket({
        planet: input.planet,
        ticketUrl: input.links.ticketUrl,
        shareUrl: input.links.shareUrl,
        position: null,
      }),
    ].join("\n            "),
    unsubscribeUrl: input.unsubscribeUrl,
  });

  return { subject, html, text };
}

/**
 * Who waitlist mail is from: `WAITLIST_FROM_EMAIL`, on the waitlist's own domain. A bare
 * address is given Jason's name; one that already carries a display name is left as is.
 *
 * Before a waitlist domain exists (no `WAITLIST_HOST`) the app's own sender still works,
 * so local development and the old list keep sending. Once there IS a waitlist domain, mail
 * never falls back to the app's sender: that would put the app's domain in the From line
 * of the one thing that must not show it. `lib/env.ts` requires the variable in that case.
 */
export function waitlistSender(): string | null {
  const configured =
    process.env.WAITLIST_FROM_EMAIL?.trim() ||
    (waitlistHost() ? "" : process.env.RESEND_FROM_EMAIL?.trim() ?? "");
  if (!configured) return null;
  return configured.includes("<") ? configured : `Jason <${configured}>`;
}

/** Where replies go. Never the app's contact inbox, whose address names the product. */
export function waitlistReplyTo(): string | undefined {
  return process.env.WAITLIST_REPLY_TO?.trim() || undefined;
}

/**
 * Resend's error object carries a free-text `message` that can echo the recipient address
 * ("The to field must be a valid email: x@y"), so it never reaches the log or Sentry. Only
 * the provider's status and error name, which are fixed vocabulary, are kept.
 */
function resendRejection(error: { name?: string; statusCode?: number | null }): Error {
  return new Error(`Resend rejected the email: ${error.statusCode ?? "no status"} ${error.name ?? "unknown"}`);
}

/**
 * Never throws. Returns whether the message actually went out; the join ignores it, because
 * its signup row is durable either way and a Resend hiccup must not fail the submission.
 */
async function deliver(
  kind: "welcome" | "tier",
  email: string,
  unsubscribeUrl: string,
  message: { subject: string; html: string; text: string }
): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = waitlistSender();
  if (!apiKey || !from) {
    console.warn(`[interest-list] Resend not configured — skipping ${kind} email`);
    return false;
  }

  try {
    // Loaded on send, inside the same try: the SDK stays off cold starts that send nothing.
    const { Resend } = await import("resend");
    const resend = new Resend(apiKey);
    const { error } = await withEmailDeadline(resend.emails.send({
      from,
      to: email,
      subject: message.subject,
      html: message.html,
      text: message.text,
      // Signed "— Jason", so a reply has to reach one: WAITLIST_REPLY_TO, or the From
      // address itself when none is configured.
      replyTo: waitlistReplyTo(),
      headers: {
        // One-click unsubscribe. Gmail and Yahoo require this on bulk mail, and without it
        // the only way out is the footer link — which recipients skip in favour of "spam",
        // and that is the signal that poisons a sending domain.
        "List-Unsubscribe": `<${unsubscribeUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    }));
    if (error) {
      reportError(resendRejection(error), { where: "interest.email.rejected", level: "error", extra: { kind } });
      await recordErrorEvent({
        source: ERROR_SOURCES.resendRejected,
        kind: `interest.${kind}`,
        message: error,
        context: { phase: "rejected", name: error.name },
      });
      return false;
    }
    return true;
  } catch (err) {
    reportError(err, { where: "interest.email.send", level: "error", extra: { kind } });
    // recordErrorEvent never throws, so deliver keeps its "never throws" contract.
    await recordErrorEvent({
      source: ERROR_SOURCES.resendRejected,
      kind: `interest.${kind}`,
      message: err,
      context: { phase: "threw" },
    });
    return false;
  }
}

/**
 * Best-effort. The signup itself is already durable in `interest_list_signups` by the time
 * this runs, so a Resend outage or a missing API key should never turn a successful signup
 * into a failed one — this never throws. Returns whether Resend accepted the message, which
 * the join counts (`waitlist_email_sent`) and otherwise ignores.
 */
export async function sendInterestListWelcomeEmail(
  email: string,
  unsubscribeUrl: string,
  planet: WelcomePlanet,
  links?: EmailLinks,
  position?: number | null,
  signupEventLabel?: string | null
): Promise<boolean> {
  return deliver(
    "welcome",
    email,
    unsubscribeUrl,
    buildInterestListWelcomeEmail({ unsubscribeUrl, planet, links, position, signupEventLabel })
  );
}

/** Best-effort, like the welcome. Returns whether it sent. */
export async function sendTierEmail(
  email: string,
  unsubscribeUrl: string,
  planet: WelcomePlanet,
  links: EmailLinks,
  tier: ReferralTier
): Promise<boolean> {
  return deliver("tier", email, unsubscribeUrl, buildTierEmail({ unsubscribeUrl, planet, links, tier }));
}
