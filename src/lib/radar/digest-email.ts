import type { BuiltMail, MailLink } from "@/lib/orbit-mail/send";
import { renderMail, type MailRow, type MailTheme } from "@/lib/orbit-mail/template";
import { KIND_LABELS, LANE_OF_KIND, LANE_TITLES, RADAR_LANES, type RecommendationKind } from "@/lib/radar/types";

/**
 * What Radar's two emails say. The Monday one has the week's top people, each with the one line
 * of why and a link straight to their card, and how many drafts are waiting. The same-day one
 * has what won't keep today.
 *
 * How they look is the engine's business (`orbit-mail/template.ts`), which also escapes every
 * string. Every link in the body is to the app itself; no third-party URL appears, not even a
 * headline's source, because the card has it. Names stay out of the subject line, which a lock
 * screen shows to anyone nearby.
 */

export type DigestPerson = {
  id: string;
  name: string;
  kind: RecommendationKind;
  company: string | null;
  /** The AI note's line when it is current, else the card's lead reason. */
  line: string;
  hasDraft: boolean;
  /** On the Today strip: shown first, under its own heading. */
  today?: boolean;
  /** A web find, not a person: `total` does not count it. */
  find?: boolean;
};

/** The Opportunities lane's web finds, counted; the next event named. No third-party link. */
export type DigestFinds = { events: number; people: number; programs: number; nextEvent: { title: string; startsAt: string } | null; /** The reader's; UTC when absent. */ timeZone?: string };

export type DigestContent = {
  people: DigestPerson[];
  /** Every person worth a message this week, not just the ones shown. Finds are counted in `finds`. */
  total: number;
  drafts: number;
  finds?: DigestFinds | null;
};

const LINE_MAX = 180;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function clip(value: string, max: number): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** "7 people worth a message", or "6 opportunities on Radar" in a week with nobody to message. */
function digestCount({ total, finds }: Pick<DigestContent, "total" | "finds">): string {
  if (total === 0 && finds) return `${plural(finds.events + finds.people + finds.programs, "opportunity", "opportunities")} on Radar`;
  return `${plural(total, "person", "people")} worth a message`;
}

export function radarDigestSubject(content: Pick<DigestContent, "total" | "drafts" | "finds">): string {
  const count = `${digestCount(content)} this week`;
  return content.drafts > 0 ? `${plural(content.drafts, "draft", "drafts")} ready · ${count}` : count;
}

type MailOptions = {
  link: MailLink;
  /** Turns this email off in one click, without signing in. */
  turnOffUrl: string;
  /** For previews. */
  theme?: MailTheme;
};

const cardPath = (id: string) => `/radar?focus=${encodeURIComponent(id)}`;

function personRow(p: Pick<DigestPerson, "id" | "name" | "kind" | "company" | "line" | "hasDraft">): MailRow {
  return {
    title: p.name,
    path: cardPath(p.id),
    quiet: [KIND_LABELS[p.kind], p.company, p.hasDraft ? "draft ready" : null].filter(Boolean).join(" · "),
    line: clip(p.line, LINE_MAX),
  };
}

export function buildRadarDigestEmail(content: DigestContent, { link, turnOffUrl, theme }: MailOptions): BuiltMail {
  const more = content.total - content.people.filter((p) => !p.find).length;
  const summary = [
    digestCount(content),
    content.drafts > 0 ? `${plural(content.drafts, "draft", "drafts")} ready to review` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const [found, alsoFound] = findsParts(content.finds);

  return renderMail(
    {
      subject: radarDigestSubject(content),
      headline: "Your week on Radar",
      blocks: [
        { kind: "text", text: summary },
        ...digestSections(content.people).map((sec) => ({ kind: "rows" as const, heading: sec.title, rows: sec.people.map(personRow) })),
        ...(found
          ? [{ kind: "rows" as const, heading: LANE_TITLES.opportunities, rows: [{ title: found, path: "/radar", line: alsoFound ?? "" }] }]
          : []),
      ],
      button: { label: more > 0 ? `Open Radar · ${plural(more, "other", "others")}` : "Open Radar", path: "/radar" },
      why: "You’re getting this because Radar’s Monday email is on.",
      turnOffUrl,
    },
    { header: "tall", link, theme }
  );
}

/** Today first, then each lane in order; empty groups are left out. */
export function digestSections(people: readonly DigestPerson[]): { title: string; people: DigestPerson[] }[] {
  const today = people.filter((p) => p.today);
  const rest = people.filter((p) => !p.today);
  return [
    { title: "Today", people: today },
    ...RADAR_LANES.map((lane) => ({ title: LANE_TITLES[lane], people: rest.filter((p) => LANE_OF_KIND[p.kind] === lane) })),
  ].filter((sec) => sec.people.length > 0);
}

/** The next event, then what else was found. Either is left out when there is none. */
function findsParts(finds: DigestFinds | null | undefined): string[] {
  if (!finds) return [];
  const others = [
    finds.events > (finds.nextEvent ? 1 : 0) ? plural(finds.events - (finds.nextEvent ? 1 : 0), "more event", "more events") : null,
    finds.people > 0 ? plural(finds.people, "person to meet", "people to meet") : null,
    finds.programs > 0 ? plural(finds.programs, "program", "programs") : null,
  ].filter(Boolean);
  const event = finds.nextEvent
    ? `${clip(finds.nextEvent.title, 80)} · ${new Date(finds.nextEvent.startsAt).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: finds.timeZone ?? "UTC" })}`
    : null;
  return [event, others.length ? `${event ? "+ " : ""}${others.join(", ")}` : null].filter((part): part is string => part !== null);
}

/** "Austin Climate Meetup · Fri 20 Nov · + 1 person to meet, 1 program": null when nothing was found. */
export function findsSummary(finds: DigestFinds | null | undefined): string | null {
  return findsParts(finds).join(" · ") || null;
}

const COUNT_WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six"];

/**
 * The same-day email (`moments.ts`): the Today items Radar is alerting about, at most one such
 * email a day. The subject only counts, because a lock screen shows it; names are inside.
 */
export function buildRadarMomentEmail(
  people: readonly Pick<DigestPerson, "id" | "name" | "kind" | "line" | "hasDraft">[],
  { link, turnOffUrl, theme }: MailOptions
): BuiltMail {
  const n = people.length;
  const only = n === 1 ? people[0] : null;
  return renderMail(
    {
      subject: `${plural(n, "thing", "things")} on Radar won’t keep`,
      headline: `${COUNT_WORDS[n] ?? n} ${n === 1 ? "thing won’t" : "things won’t"} keep today`,
      blocks: [{ kind: "rows", rows: people.map((p) => personRow({ ...p, company: null })) }],
      button: only
        ? { label: only.hasDraft ? "Review the draft" : "Open it on Radar", path: cardPath(only.id) }
        : { label: "Open Radar", path: "/radar" },
      why: "You’re getting this because Radar’s same-day email is on. At most one a day.",
      turnOffUrl,
      // This email's switch is on Radar, not under Notifications.
      choosePath: "/radar",
    },
    { header: "short", link, theme }
  );
}
