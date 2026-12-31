/**
 * What each live email looks like, for the admin's Emails page and for the copy an operator
 * sends to themselves. The people are made up, but the email comes from the same function that
 * writes the real one, so a preview can't show something nobody would get.
 *
 * Nothing in a sample acts on an account. Its links are plain addresses, which say nothing
 * about who came back, and "Turn it off" only opens Settings.
 *
 * Only the server may load this: the functions that write the emails reach the database.
 */
import { buildCreditEmail, type CreditNotice } from "@/lib/credits/notices";
import type { MailId } from "@/lib/orbit-mail/catalogue";
import { mailLink } from "@/lib/orbit-mail/links";
import type { BuiltMail, MailLink } from "@/lib/orbit-mail/send";
import type { MailTheme } from "@/lib/orbit-mail/template";
import { PLAN_CONFIG } from "@/lib/plans/plan-config";
import { buildRadarDigestEmail, buildRadarMomentEmail, type DigestContent, type DigestPerson } from "@/lib/radar/digest-email";

type Sample = (options: { link: MailLink; turnOffUrl: string; theme?: MailTheme }) => BuiltMail;

const PRO_CREDITS = PLAN_CONFIG.orbit.monthlyCredits ?? 0;

const credits =
  (notice: Pick<CreditNotice, "level" | "usedCredits" | "packCredits">): Sample =>
  ({ turnOffUrl, ...options }) =>
    buildCreditEmail(
      { ...notice, plan: "orbit", grantedCredits: PRO_CREDITS, resetsAt: new Date("2027-02-01T00:00:00Z") },
      turnOffUrl,
      PLAN_CONFIG,
      options
    );

const monday =
  (content: DigestContent): Sample =>
  (options) =>
    buildRadarDigestEmail(content, options);

const sameDay =
  (people: DigestPerson[]): Sample =>
  (options) =>
    buildRadarMomentEmail(people, options);

const PRIYA: DigestPerson = {
  id: "sample-priya",
  name: "Priya Raman",
  kind: "prep",
  company: "Northwind Labs",
  line: "You meet at 10:00 today. Last time, you talked about the grant application.",
  hasDraft: false,
  today: true,
};
const MARCUS: DigestPerson = {
  id: "sample-marcus",
  name: "Marcus Bell",
  kind: "follow_up",
  company: "Harbor Studio",
  line: "You said you’d send your portfolio two weeks ago.",
  hasDraft: true,
};
const TOM: DigestPerson = {
  id: "sample-tom",
  name: "Tom Okafor",
  kind: "reconnect",
  company: null,
  line: "You last spoke in May.",
  hasDraft: true,
};
const ELENA: DigestPerson = {
  id: "sample-elena",
  name: "Elena Duarte",
  kind: "introduce",
  company: "Solstice Energy",
  line: "Elena is hiring designers, and Marcus is looking for work.",
  hasDraft: false,
};
const MAYA: DigestPerson = {
  id: "sample-maya",
  name: "Maya Lindqvist",
  kind: "warm_path",
  company: "Fieldnotes",
  line: "Maya used to work with the person who runs the fellowship you saved.",
  hasDraft: false,
};

const MEETUP = { title: "Austin Climate Meetup", startsAt: "2027-01-08T18:00:00Z" };

/** An event Radar found, as the Monday email lists it in a week with room left for one. */
const find = (id: string, name: string, line: string): DigestPerson => ({
  id,
  name,
  kind: "opportunity",
  company: null,
  line,
  hasDraft: false,
  find: "event",
});

/** The cases `MAIL_CASES` lists, by the same ids. */
const SAMPLES: Partial<Record<MailId, ReadonlyMap<string, Sample>>> = {
  credits: new Map([
    ["80", credits({ level: 80, usedCredits: Math.round(PRO_CREDITS * 0.8), packCredits: 0 })],
    ["100", credits({ level: 100, usedCredits: PRO_CREDITS, packCredits: 0 })],
    ["pack", credits({ level: 100, usedCredits: PRO_CREDITS, packCredits: 85 })],
  ]),
  radar_monday: new Map([
    [
      "five",
      monday({
        people: [PRIYA, MARCUS, TOM, ELENA, MAYA],
        total: 7,
        drafts: 2,
        // Maya's row is in the lane these go in.
        finds: { total: 2, events: 1, people: 0, programs: 1, nextEvent: MEETUP },
      }),
    ],
    ["one", monday({ people: [MARCUS], total: 1, drafts: 1 })],
    [
      "long_name",
      monday({
        people: [
          { ...PRIYA, name: "Priya Venkatanarasimharajuvaripetaraghunathanchandrasekaran", company: "The International Society for the Preservation of Very Long Organization Names" },
          MARCUS,
        ],
        total: 2,
        drafts: 1,
      }),
    ],
    [
      "events",
      monday({
        people: [
          find("sample-meetup", MEETUP.title, "Two companies you saved are speaking."),
          find("sample-fair", "Spring Design Fair", "It’s near you, and it’s free for students."),
        ],
        total: 0,
        drafts: 0,
        finds: { total: 2, events: 0, people: 0, programs: 0, nextEvent: null },
      }),
    ],
  ]),
  radar_same_day: new Map([
    ["one", sameDay([PRIYA])],
    ["two", sameDay([PRIYA, MARCUS])],
  ]),
};

/** One email as it would be sent, or null when there is no such case. `theme` is for a preview: left out, it follows the reader's app. */
export function sampleMail(id: MailId, caseId: string, { theme }: { theme?: MailTheme } = {}): BuiltMail | null {
  const link: MailLink = (path) => mailLink(null, path);
  return SAMPLES[id]?.get(caseId)?.({ link, turnOffUrl: link("/settings"), theme }) ?? null;
}
