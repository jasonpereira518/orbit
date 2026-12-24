import { sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { strategyEnabled } from "./strategy";
import { memorySourceHashSql } from "./memory-chunks";
import type { HistoricalSource } from "./chat-evidence";

const streams = {
  contacts: "id", contact_opportunities: "id", contact_experiences: "id", contact_career_moves: "id",
  relationship_digests: "contact_id", user_goals: "id", user_projects: "id",
  strategy_decisions: "subject",
};

// Locks are per batch. A concurrent edit either records OLD itself or sees
// our committed snapshot. No write to the source or replay of its side effects.
export async function backfillHistory(deadline: number, users: string[] | null, limit = 100) {
  if (users?.length === 0 || limit < 1) return 0;
  const db = await getDb();
  let count = 0;
  for (const [kind, key] of Object.entries(streams)) {
    if (Date.now() >= deadline) break;
    const rows = await db.execute(sql`
      with batch as (
        select s.* from ${sql.identifier(kind)} s
        where not exists (select from knowledge_history h where h.user_id=s.user_id
          and h.source_kind=${kind} and h.source_key=s.${sql.identifier(key)}::text)
          ${users ? sql`and s.user_id in (${sql.join(users.map(u => sql`${u}`), sql`, `)})` : sql``}
          ${kind === "contact_opportunities" ? sql`and (s.created_by <> 'ai' or s.source_interaction_id is not null)` : sql``}
          ${kind === "relationship_digests" ? sql`and (s.watermark_interaction_id is null or exists
            (select from interactions i where i.id=s.watermark_interaction_id and i.user_id=s.user_id and i.contact_id=s.contact_id))` : sql``}
        limit ${limit} for update of s skip locked
      ) select orbit_snapshot(${kind},to_jsonb(b)) as added from batch b`);
    for (const row of rowsOf<{ added: number }>(rows)) count += Number(row.added);
  }
  return count;
}

type HistoryRow = {
  full_name: string | null;
  id: string; evidence_revision: string | null; extractor_version: number;
  contact_id: string | null; source_kind: string; source_key: string; evidence_id: string | null;
  effective_at: string | Date; observed_at: string | Date; until: string | Date | null;
  origin: string; facts: Record<string, unknown>;
};

export async function historyFor(userId: string, options: {
  contactIds: string[]; personal?: boolean; knownAt?: Date; asOf?: Date; since?: Date;
  employer?: string;
}) {
  const { contactIds, personal, knownAt, asOf, since, employer } = options;
  if (!contactIds.length && !personal && !employer) return [];
  const db = await getDb();
  // Exclude future observations BEFORE deriving intervals, so the end date
  // of a version never reveals an edit that had not yet been learned.
  return rowsOf<HistoryRow>(await db.execute(sql`
    with versions as (
      select h.*, lead(effective_at) over (
        partition by source_kind,source_key order by effective_at,observed_at,id
      ) as until from knowledge_history h
      where user_id=${userId}
        and (evidence_id is null or exists (select from interactions i
          where i.id=h.evidence_id and i.user_id=h.user_id and i.contact_id=h.contact_id
            and h.evidence_revision=${memorySourceHashSql("i")}))
        and ((${personal === true} and contact_id is null)
          or (${!!employer} and source_kind in ('contacts','contact_experiences','contact_career_moves'))
          or ${contactIds.length ? sql`contact_id in (${sql.join(contactIds.map(id => sql`${id}::uuid`), sql`,`)})` : sql`false`})
        and not exists (select from strategy_decisions d where d.user_id=h.user_id
          and d.subject=h.source_key and (d.decision='forgotten'
            or (h.source_kind='user_projects' and d.decision in ('edited','ended','rejected'))))
        ${knownAt ? sql`and observed_at <= ${knownAt.toISOString()}` : sql``}
    ) select v.*, c.full_name from versions v
      left join contacts c on c.user_id=v.user_id and c.id=v.contact_id
      where (v.contact_id is null or c.id is not null)
      ${employer ? sql`and lower(${employer}) in (lower(facts->>'company'),lower(facts->>'organization'),
        lower(facts->>'from_org'),lower(facts->>'to_org'))` : sql``}
      ${asOf ? sql`and effective_at <= ${asOf.toISOString()} and (until is null or until > ${asOf.toISOString()})
        and (source_kind <> 'contact_experiences' or facts->>'end_year' is null
          or (facts->>'end_year')::int * 12 + coalesce((facts->>'end_month')::int,12) >= ${asOf.getUTCFullYear()*12 + asOf.getUTCMonth()+1})` : sql``}
      ${since ? sql`and (until is null or until >= ${since.toISOString()})` : sql``}
      order by effective_at desc, observed_at desc limit 48`));
}

const day = (d: string | Date) => new Date(d).toISOString().slice(0, 10);

export type HistoricalLine = { text: string; source?: HistoricalSource };

function reference(row: HistoryRow, previousId?: string, field?: string): HistoricalSource {
  return {kind: "history", sourceId: row.id, contactId: row.contact_id, date: day(row.effective_at), previousId, field};
}

export async function historicalContext(userId: string, q: string, people: Map<string, string>): Promise<HistoricalLine[]> {
  if (!strategyEnabled(userId) || !/\b(as of|in \d{4}|previously|used to|formerly|history|changed|replaced|succeeded|preceded|before|since|no longer|at the time|what did (we|you) know|last year|worked at|left)\b/i.test(q)) return [];
  const dated = q.replace(/\b(since |before |as of )?last year\b/i, (_, prefix) =>
    (prefix || "in ") + (new Date().getUTCFullYear() - 1));
  const match = dated.match(/\b(as of|since|in|before) (\d{4})(?:-(\d\d)-(\d\d))?\b/i);
  const mode = match?.[1].toLowerCase();
  const start = match && new Date(match[2] + "-" + (match[3] ?? "01") + "-" + (match[4] ?? "01") + "T00:00:00Z");
  const date = start && Number.isFinite(+start) ? start : undefined;
  const cut = date && new Date(mode === "before" ? +date - 1 : match?.[3] ? +date + 86399999 : Date.UTC(date.getUTCFullYear()+1,0,1)-1);
  const personal = /\b(my|our) (goals?|projects?|priorities|interests?)\b/i.test(q);
  // A possessive name can disappear in a semantic rewrite. Resolve exact
  // multi-word names separately, without guessing among namesakes.
  const words = q.toLowerCase().replace(/['’]s\b/g, "").match(/[\p{L}\p{M}'’-]+/gu)?.slice(0, 80) ?? [];
  const phrases = words.flatMap((_, i) => [2,3,4].filter(n => i+n <= words.length)
    .map(n => words.slice(i,i+n).join(" ")));
  if (!personal && phrases.length) {
    const db = await getDb();
    const matches = rowsOf<{ id: string; full_name: string }>(await db.execute(sql`
      select id, full_name from contacts where user_id=${userId}
        and lower(full_name) in (${sql.join(phrases.map(p => sql`${p}`), sql`,`)}) limit 12`));
    if (new Set(matches.map(r => r.full_name.toLowerCase())).size !== matches.length)
      return [{ text: "Several contacts have the supplied name. Ask which person before comparing their history." }];
    for (const r of matches) people.set(r.id, r.full_name);
  }
  const named = [...people].filter(([,name]) => name && q.toLowerCase().includes(name.toLowerCase()));
  const ids = (named.length ? named : [...people]).map(([id]) => id);
  // Search prior employers directly, even if current profiles and the
  // relevance page contain no mention of the organization.
  const employer = !personal && !named.length && /\bwho\b/i.test(q)
    ? q.match(/\b(?:work(?:ed|s)? at|was at|left) ([\p{L}\d&.' -]{2,70}?)(?= (?:as of|back in|since|before|last year|in \d{4}|and|but)\b|[?,.!]|$)/iu)?.[1].trim()
      ?? q.match(/\b([\p{Lu}][\p{L}\d&.-]+) alumni\b/u)?.[1]
    : undefined;
  const knownAt = /what did (we|you) know|could (we|i|you) have known|known (to us|then)|did (we|i|you) know/i.test(q) ? cut : undefined;
  const rows = await historyFor(userId, {
    contactIds: personal || employer ? [] : ids, personal, employer,
    asOf: mode === "since" ? undefined : cut, since: mode === "since" ? date : undefined,
    knownAt,
  });
  if (!rows.length && knownAt) return [{ text: "No matching historical observation by " + day(knownAt) + ". Current records cannot establish what was known then." }];
  if (employer) for (const row of rows) {
    if (row.contact_id && row.full_name) people.set(row.contact_id, row.full_name);
  }
  // A former-employer lookup can find people outside today's top contacts.
  // For a comparison fetch only those people's current profile versions.
  if (employer && !knownAt && /\b(current|today|now|since|changed)\b/i.test(q)) {
    const subjects = [...new Set(rows.flatMap(r => r.contact_id ? [r.contact_id] : []))].slice(0,12);
    const latest = await historyFor(userId, {contactIds: subjects, asOf: new Date()});
    const seen = new Set(rows.map(r => r.id));
    rows.unshift(...latest.filter(r => r.source_kind === "contacts" && !seen.has(r.id)));
  }
  const sorted = rows.sort((a,b) => ids.indexOf(a.contact_id ?? "") - ids.indexOf(b.contact_id ?? ""));
  const changes = sorted.flatMap((after, i) => {
    const before = sorted.slice(i+1).find(r => r.source_kind === after.source_kind && r.source_key === after.source_key);
    if (!before || after.source_kind === "strategy_decisions") return [];
    return Object.keys(after.facts).filter(k => JSON.stringify(before.facts[k]) !== JSON.stringify(after.facts[k]))
      .map(k => ({ source: reference(after, before.id, k), text: `${people.get(after.contact_id ?? "") ?? "self"} ${after.source_kind} ${k} changed from ${JSON.stringify(before.facts[k])} (${day(before.effective_at)}) to ${JSON.stringify(after.facts[k])} (${day(after.effective_at)}, ${after.origin}).` }));
  });
  return [...changes.slice(0, 3), ...sorted.slice(0,8).map(r => ({
    source: reference(r),
    text: `Historical record only, ${people.get(r.contact_id ?? "") ?? "self"} ${r.source_kind} (${r.origin}), effective ${day(r.effective_at)}${r.until ? " until "+day(r.until) : ""}, observed ${day(r.observed_at)}: ${JSON.stringify(r.facts)}`,
  }))];
}
