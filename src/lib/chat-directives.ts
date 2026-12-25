/**
 * Typed blocks inside a chat answer, as one-line directives in the streamed markdown:
 *
 *   ::people[<contact id>,<contact id>]   — people worth acting on, rendered as cards
 *   ::list[r1]                             — a complete roster, rendered as a table
 *   ::meeting[<event id>]                  — a calendar meeting, as a card (join, who's coming)
 *   ::reminder[<reminder id>,…]            — open reminders, as cards (done, snooze)
 *   ::company[r1]                          — a company roster, as a card; stored by its name
 *
 * Meeting, reminder and company cards carry no block data: the stored directive names a real
 * id (or the company's name) and the card reads its current state, owner-scoped, when shown.
 *
 * The model only chooses WHERE a block goes and WHICH ids it holds; everything the block
 * shows comes from data the server retrieved (`ChatBlocks`, sent before the answer), so a
 * block cannot carry an invented person or number. An id the server never offered is
 * dropped (`stripInvalidDirectives`), and a directive left with nothing is removed.
 *
 * Pure — no React, no DB — so the route, the renderer and the smoke share one parser.
 */

import { readDraftFence, type DraftParts } from "@/lib/chat-draft-block";

export type ChatBlockPerson = {
  name: string;
  subtitle: string | null;
  /** Their company, for the card's logo badge and brand colour. Absent from older streams. */
  company?: string | null;
};

export type ChatBlockList = {
  label: string;
  /** Which kind of roster: only a company one may become a `::company` card. */
  kind?: "company" | "school" | "filter";
  total: number;
  truncated: boolean;
  people: Array<{ id: string; name: string; title: string | null }>;
};

/** What the directives can point at, keyed the way the prompt showed them. */
export type ChatBlocks = {
  people: Record<string, ChatBlockPerson>;
  lists: Record<string, ChatBlockList>;
};

export type AnswerSegment =
  | { kind: "text"; text: string }
  | { kind: "people"; ids: string[] }
  | { kind: "list"; key: string }
  | { kind: "meeting"; ids: string[] }
  | { kind: "reminder"; ids: string[] }
  /** A roster key (`r1`) while streaming; the company's own name once stored. */
  | { kind: "company"; key: string }
  /**
   * A drafted email or LinkedIn note, written by the model as a ```draft block
   * (`@/lib/chat-draft-block`). `index` is its place among the answer's drafts — what an
   * edit addresses — and `raw` is the block as written, which stored and copied text keep.
   */
  | (DraftParts & { kind: "draft"; index: number; closed: boolean; raw: string });

/** At most this many cards in one people block; more is a list, not a shortlist. */
export const MAX_PEOPLE_PER_BLOCK = 6;

const DIRECTIVE = /^[ \t]*::(people|list|meeting|reminder|company)\[([^\]\n]*)\][ \t]*$/;

/** At most this many meeting or reminder cards in one block. */
export const MAX_THINGS_PER_BLOCK = 3;

function idsOf(raw: string): string[] {
  return [...new Set(raw.split(",").map((id) => id.trim()).filter(Boolean))];
}

/**
 * What can be shown of `text` right now, while it may still be arriving: a last line that
 * could still become a directive (`::peo…`) and a citation cut mid-marker (`[e1`) are held
 * back until the next chunk settles them, so neither flashes on screen as raw text.
 */
export function settledText(text: string): string {
  let out = text;
  const lastLine = out.slice(out.lastIndexOf("\n") + 1);
  // `::peo…`, or a ```draft opening still being typed (a finished one is read as a block).
  if (/^[ \t]*:/.test(lastLine) || /^[ \t]*`{1,3}[ \t]*(d(r(a(f(t)?)?)?)?)?$/i.test(lastLine)) {
    out = out.slice(0, out.length - lastLine.length);
  }
  return out.replace(/\[(e\d*)?$/, "");
}

/** The answer as prose runs and blocks, in order. Directives inside a code fence stay text. */
export function splitDirectives(text: string, options: { streaming?: boolean } = {}): AnswerSegment[] {
  const source = options.streaming ? settledText(text) : text;
  const segments: AnswerSegment[] = [];
  let buffer: string[] = [];
  let fenced = false;
  let drafts = 0;
  const flush = () => {
    const joined = buffer.join("\n");
    if (joined.trim()) segments.push({ kind: "text", text: joined });
    buffer = [];
  };
  const lines = source.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!fenced) {
      const draft = readDraftFence(lines, i);
      if (draft) {
        flush();
        segments.push({
          kind: "draft",
          index: drafts++,
          channel: draft.channel,
          contactId: draft.contactId,
          subject: draft.subject,
          body: draft.body,
          closed: draft.closed,
          raw: draft.raw,
        });
        i = draft.next - 1;
        continue;
      }
    }
    if (/^[ \t]*```/.test(line)) fenced = !fenced;
    const m = fenced ? null : DIRECTIVE.exec(line);
    if (!m) {
      buffer.push(line);
      continue;
    }
    flush();
    const kind = m[1] as "people" | "list" | "meeting" | "reminder" | "company";
    if (kind === "people" || kind === "meeting" || kind === "reminder") {
      const ids = idsOf(m[2]);
      if (ids.length) segments.push({ kind, ids });
    } else {
      const key = m[2].trim();
      if (key) segments.push({ kind, key });
    }
  }
  flush();
  return segments;
}

/**
 * Directives rewritten to only what the server offered: unknown ids dropped, a people block
 * capped at `MAX_PEOPLE_PER_BLOCK`, and a directive left empty removed with its line. The
 * stored answer goes through this, so a reload never shows a block pointing at nothing.
 */
export function stripInvalidDirectives(
  text: string,
  known: {
    people: ReadonlySet<string>;
    lists: ReadonlySet<string>;
    meetings?: ReadonlySet<string>;
    reminders?: ReadonlySet<string>;
    /** Company roster keys (`r1`) → the company's name, which is what gets stored. */
    companies?: ReadonlyMap<string, string>;
  }
): { text: string; removed: number } {
  let removed = 0;
  let fenced = false;
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    if (/^[ \t]*```/.test(line)) fenced = !fenced;
    const m = fenced ? null : DIRECTIVE.exec(line);
    if (!m) {
      lines.push(line);
      continue;
    }
    if (m[1] === "people" || m[1] === "meeting" || m[1] === "reminder") {
      const allowed = m[1] === "people" ? known.people : m[1] === "meeting" ? known.meetings : known.reminders;
      const cap = m[1] === "people" ? MAX_PEOPLE_PER_BLOCK : MAX_THINGS_PER_BLOCK;
      const all = idsOf(m[2]);
      const kept = all.filter((id) => allowed?.has(id)).slice(0, cap);
      removed += all.length - kept.length;
      if (kept.length) lines.push(`::${m[1]}[${kept.join(",")}]`);
    } else if (m[1] === "company") {
      const key = m[2].trim();
      // A key becomes the name; a name already stored (a regenerated answer) stays itself.
      const name = known.companies?.get(key) ?? ([...(known.companies?.values() ?? [])].includes(key) ? key : null);
      if (name && !/[\]\n]/.test(name)) lines.push(`::company[${name}]`);
      else removed += 1;
    } else {
      const key = m[2].trim();
      if (known.lists.has(key)) lines.push(`::list[${key}]`);
      else removed += 1;
    }
  }
  return { text: lines.join("\n"), removed };
}

/** Every contact id in the answer's people blocks, in order of first appearance. */
export function peopleIdsIn(text: string): string[] {
  const out = new Set<string>();
  for (const segment of splitDirectives(text)) {
    if (segment.kind === "people") for (const id of segment.ids) out.add(id);
  }
  return [...out];
}

function cell(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function linkText(value: string): string {
  return cell(value).replace(/[[\]]/g, "\\$&");
}

/**
 * A list block as markdown: a count line, then one row per person linking to their page.
 * The live answer renders a list through this, and the stored answer has it expanded in
 * place, so a reloaded thread shows exactly what streamed — with no block data to keep.
 */
export function listToMarkdown(list: ChatBlockList): string {
  const count = `**${list.total.toLocaleString("en-US")} ${list.total === 1 ? "person" : "people"}** · ${cell(list.label)}`;
  const rows = list.people.map((p) => `| [${linkText(p.name)}](/contacts/${p.id}) | ${p.title ? cell(p.title) : ""} |`);
  const more = list.truncated ? `\n\n_Showing ${list.people.length} of ${list.total.toLocaleString("en-US")}._` : "";
  return `${count}\n\n| Name | Details |\n| --- | --- |\n${rows.join("\n")}${more}`;
}

/** The answer with every list directive replaced by its table — what gets stored. */
export function expandLists(text: string, lists: Readonly<Record<string, ChatBlockList>>): string {
  return splitDirectives(text)
    .map((segment) =>
      segment.kind === "text"
        ? segment.text.replace(/^\n+|\n+$/g, "")
        : segment.kind === "people" || segment.kind === "meeting" || segment.kind === "reminder"
          ? `::${segment.kind}[${segment.ids.join(",")}]`
          : segment.kind === "company"
            ? `::company[${segment.key}]`
            : segment.kind === "draft"
              ? segment.raw
              : lists[segment.key]
                ? listToMarkdown(lists[segment.key])
                : ""
    )
    .filter(Boolean)
    .join("\n\n");
}

/**
 * The answer as plain markdown, for copying: people blocks become a list of names, a company
 * block its name. Meeting and reminder cards have nothing to copy and are left out.
 */
export function directivesAsText(
  text: string,
  names: (id: string) => string | undefined,
  lists: Readonly<Record<string, ChatBlockList>> = {}
): string {
  return splitDirectives(text)
    .map((segment) =>
      segment.kind === "text"
        ? segment.text.replace(/^\n+|\n+$/g, "")
        : segment.kind === "people"
          ? segment.ids
              .map(names)
              .filter((n): n is string => Boolean(n))
              .map((n) => `- ${n}`)
              .join("\n")
          : segment.kind === "meeting" || segment.kind === "reminder"
            ? ""
            : segment.kind === "company"
              ? (lists[segment.key]?.label ?? segment.key)
              : segment.kind === "draft"
                ? segment.raw
                : lists[segment.key]
                  ? listToMarkdown(lists[segment.key])
                  : ""
    )
    .filter(Boolean)
    .join("\n\n");
}
