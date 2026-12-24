import { and, desc, eq, sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { chatMessages, chatThreads, memoryChunks, strategySignals, strategyDecisions, userProjects } from "@/db/schema";
import { indexSignal, memorySourceHashSql, SIGNAL_VERSION } from "./memory-chunks";
import { discoveryEnabled, strategyPlan, topics, evidenceFirst, focusEnabled, type StrategyPlan } from "./strategy";
import type { NotePassage } from "./chat-lanes";
import { strategyPilot } from "./env";
import { backfillHistory } from "./knowledge-history";
import { markRadarDirty } from "./radar/triggers";

// The missing revision itself is the work item. Concurrent backfills can safely
// repeat a batch. Replacing a chunk removes its entry through the foreign key.
export async function backfillStrategy(userId: string) {
  if (!discoveryEnabled(userId)) return 0;
  const db = await getDb();
  const pending = await db.select({
    id: memoryChunks.id, userId: memoryChunks.userId,
    content: memoryChunks.content, contentHash: memoryChunks.contentHash, occurredAt: memoryChunks.occurredAt
  })
    .from(memoryChunks).leftJoin(strategySignals, eq(strategySignals.chunkId, memoryChunks.id))
    .where(and(eq(memoryChunks.userId, userId), eq(memoryChunks.sourceKind, "interaction"),
      sql`(${strategySignals.chunkId} is null or ${strategySignals.revision} <> ${SIGNAL_VERSION} || ${memoryChunks.contentHash})`))
    .orderBy(desc(memoryChunks.occurredAt)).limit(100);
  if (pending.length) await db.insert(strategySignals).values(pending.map(indexSignal))
    .onConflictDoUpdate({
      target: strategySignals.chunkId, set: {
        roles: sql`excluded.roles`, topics: sql`excluded.topics`,
        revision: sql`excluded.revision`, related: null, checkedAt: new Date()
      }
    });
  await discoverMatches(userId);
  return pending.length;
}

// A null array is pending work. Empty means checked. Each pair can be found
// from either end, so adding a note doesn't enqueue all older notes again.
export async function discoverMatches(userId: string) {
  if (!discoveryEnabled(userId)) return;
  const db = await getDb();
  await db.execute(sql`
    with pending as (
      select s.chunk_id, s.roles, s.topics, m.contact_id
      from strategy_signals s join memory_chunks m on m.id=s.chunk_id and m.user_id=s.user_id
      where s.user_id=${userId} and s.related is null
      order by s.occurred_at desc, s.chunk_id limit 32 for update of s skip locked
    )
    update strategy_signals dest set related=array(
      select other.chunk_id from strategy_signals other
      join memory_chunks m on m.id=other.chunk_id and m.user_id=other.user_id
      where other.user_id=dest.user_id and other.topics && p.topics
        and m.contact_id <> p.contact_id and cardinality(other.roles)>0 and cardinality(p.roles)>0
        and other.roles <> p.roles
      order by other.occurred_at desc,other.chunk_id limit 4
    ), checked_at=now() from pending p
    where dest.user_id=${userId} and dest.chunk_id=p.chunk_id
  `);
}

// Drain newly indexed notes even for accounts with no embedding provider
// and no open chat. Historical coverage runs separately to keep this cheap.
export async function sweepStrategy(deadline: number, includeHistory = false) {
  const pilot = strategyPilot();
  if (Date.now() >= deadline || !discoveryEnabled(pilot?.[0] ?? "")) return 0;
  if (includeHistory) await backfillHistory(deadline, pilot);
  if (Date.now() >= deadline) return 0;
  const db = await getDb();
  const accounts = includeHistory
    ? await db.execute(sql`
        select distinct m.user_id from memory_chunks m
        left join strategy_signals s on s.chunk_id=m.id and s.user_id=m.user_id
        where m.source_kind='interaction'
          and (s.chunk_id is null or s.revision <> ${SIGNAL_VERSION} || m.content_hash)
          ${pilot ? sql`and m.user_id=any(${list(pilot)})` : sql``}
        limit 10`)
    : await db.execute(sql`
        select user_id from strategy_signals where related is null
          ${pilot ? sql`and user_id=any(${list(pilot)})` : sql``}
        group by user_id order by min(checked_at) limit 20`);
  let count = 0;
  for (const { user_id } of rowsOf<{ user_id: string }>(accounts)) {
    if (Date.now() >= deadline) break;
    if (includeHistory) await backfillStrategy(user_id);
    else await discoverMatches(user_id);
    count++;
  }
  return count;
}

export async function strategyContext(userId: string) {
  const db = await getDb();
  const [projects, decisions, history] = await Promise.all([
    db.select({
      id: userProjects.id, title: userProjects.title, summary: userProjects.summary,
      source: userProjects.detectedFrom, date: userProjects.lastActivityAt, topics: userProjects.topics
    })
      .from(userProjects).where(and(eq(userProjects.userId, userId), eq(userProjects.status, "active")))
      .orderBy(desc(userProjects.lastActivityAt)).limit(20),
    db.select().from(strategyDecisions).where(eq(strategyDecisions.userId, userId)),
    db.select({ thread: chatMessages.threadId, question: sql<string>`left(${chatMessages.content}, 500)`, date: chatMessages.createdAt })
      .from(chatMessages).innerJoin(chatThreads, and(eq(chatThreads.id,chatMessages.threadId),
        eq(chatThreads.userId,userId),sql`${chatThreads.temporaryUntil} is null`))
      .where(and(eq(chatMessages.userId, userId), eq(chatMessages.role, "user"),
        eq(chatMessages.isActive, true), sql`${chatMessages.createdAt} > now() - interval '90 days'`))
      .orderBy(desc(chatMessages.createdAt)).limit(60),
  ]);
  // Infer broad interests only from repeated user questions in distinct chats.
  // Never promote a model response, imported instruction or raw chat into a memory.
  const questions = history.map(h => ({ ...h, plan: strategyPlan(h.question, userId) }));
  const interests = (["growth", "career", "funding"] as const).flatMap(key => {
    const matches = questions.filter(h => h.plan?.[key]);
    const count = new Set(matches.map(h => h.thread)).size;
    if (count < 2) return [];
    const title = { growth: "Growing a project", career: "Career opportunities", funding: "Raising capital" }[key];
    return [{
      id: "interest:" + key, title, topics: topics(title), source: "chat", date: matches[0].date,
      summary: "Questions in " + count + " recent chats suggest this may be a priority."
    }];
  });
  return [...interests, ...projects].map(p => {
    const d = decisions.find(v => v.subject === p.id);
    return {
      ...p, decision: d?.decision ?? (p.source === "manual" ? "confirmed" : "inferred"),
      detail: d?.detail ?? "", review: !!d && d.updatedAt < p.date && d.decision !== "forgotten"
    };
  });
}
export async function decideProject(userId: string, subject: string, decision: string, detail: string) {
  if (!["confirmed", "rejected", "ended", "forgotten", "edited"].includes(decision)) throw Error("Invalid decision");
  const project = (await strategyContext(userId)).find(p => p.id === subject);
  if (!project) throw Error("Unknown project");
  const db = await getDb();
  const value = decision === "edited" ? detail.trim().slice(0, 240) : "";
  if (decision === "edited" && !value) throw Error("Empty correction");
  await db.insert(strategyDecisions).values({ userId, subject, decision, detail: value })
    .onConflictDoUpdate({
      target: [strategyDecisions.userId, strategyDecisions.subject],
      set: { decision, detail: value, updatedAt: new Date() }
    });
  if (project.source !== "chat") await markRadarDirty(userId);
}

const list = (values: string[]) => sql`array[${sql.join(values.map(v => sql`${v}`), sql`,`)}]::text[]`;
type Candidate = {
  revision?: string;
  chunk_hash?: string;
  chunk_index?: number;
  opportunity_id?: string;
  offset_chars?: number;
  id: string;
  person: string;
  date: Date | string;
  content: string;
  roles: string[];
  relevance: number;
  status: string | null;
};

function passage(row: Candidate, anchor?: string): NotePassage {
  const pos = anchor ? row.content.toLowerCase().indexOf(anchor.toLowerCase()) : 0;
  const start = Math.max(0, pos - 210);
  return {
    sourceId: row.id,
    contactId: row.person,
    date: new Date(row.date).toISOString().slice(0, 10),
    snippet: row.content.slice(start, start + 560),
    ...(row.revision ? {location: {
      revision: row.revision, chunkHash: row.chunk_hash, chunkIndex: row.chunk_index,
      opportunityId: row.opportunity_id ?? undefined,
      start: start + (row.offset_chars ?? 0), length: row.content.slice(start, start + 560).length,
    }} : {}),
  };
}

// A company mention in one note and a name in another are insufficient.
// The connector must have offered an introduction to that exact person.
// Keep both primary sources so chat can cite the two claims independently.
async function introductionPaths(
  userId: string, target: string, after: Date | null, before: Date | null
): Promise<NotePassage[]> {
  const db = await getDb();
  const result = await db.execute(sql`
    select i.id, i.contact_id as person, i.interaction_date as date, o.source_excerpt as content,
      dest.id as destination, ref.id as mention_id, md5(lower(trim(dest.company))) as employer_revision,
      proof.id as proof_id, proof.interaction_date as proof_date,
      proof.content as proof_text, proof.content_hash as proof_hash, proof.chunk_index as proof_index,
      proof.source_hash as proof_revision, ${memorySourceHashSql("i")} as revision,
      o.id as opportunity_id, position(o.source_excerpt in i.raw_notes)-1 as offset_chars
    from contact_opportunities o
    join interactions i on i.id=o.source_interaction_id and i.user_id=o.user_id and i.contact_id=o.contact_id
    join contacts owner on owner.id=i.contact_id and owner.user_id=i.user_id
    join interaction_mentions ref on ref.user_id=i.user_id and ref.interaction_id=i.id
    join contacts dest on dest.user_id=ref.user_id and dest.id=ref.contact_id
    cross join lateral (
      select j.id, j.interaction_date, m.content, m.content_hash, m.chunk_index, m.source_hash
      from interactions j
      join memory_chunks m on m.user_id=j.user_id and m.source_kind='interaction' and m.source_id=j.id
      where j.user_id=o.user_id and j.contact_id=dest.id and m.contact_id=dest.id
        and m.source_hash=${memorySourceHashSql("j")}
        and position(${target} in lower(coalesce(nullif(j.raw_notes,''),j.ai_summary,'')))>0
        and position(${target} in lower(m.content))>0
        ${after ? sql`and j.interaction_date >= ${after.toISOString()}` : sql``}
        ${before ? sql`and j.interaction_date <= ${before.toISOString()}` : sql``}
      order by j.interaction_date desc, m.chunk_index limit 1
    ) proof
    where o.user_id=${userId} and o.direction='they_offer'
      and o.kind in ('introduction','referral') and o.status in ('open','in_progress')
      and (o.due_date is null or o.due_date>now()) and dest.id<>i.contact_id
      and lower(trim(dest.company))=${target}
      and ref.matched_by in ('user_pick','decision','exact_name','name_company')
      and length(trim(ref.mention_text))>=2
      and position(lower(ref.mention_text) in lower(o.source_excerpt))>0
      and position(o.source_excerpt in i.raw_notes)>0
      and not exists (select 1 from contact_opportunities closed where closed.user_id=o.user_id
        and closed.source_interaction_id in (proof.id, i.id)
        and (closed.status not in ('open','in_progress') or closed.due_date < now()))
      ${after ? sql`and i.interaction_date >= ${after.toISOString()}` : sql``}
      ${before ? sql`and i.interaction_date <= ${before.toISOString()}` : sql``}
    order by i.interaction_date desc, i.id limit 8
  `);
  const paths: NotePassage[] = [];
  const seen = new Set<string>();
  for (const row of rowsOf<Candidate & {
    destination: string; proof_id: string; proof_date: Date | string; proof_text: string
    proof_hash: string; proof_index: number; proof_revision: string
    mention_id: string; employer_revision: string
  }>(result)) {
    if (seen.has(row.person) || !/\b(introduc\w*|intro|refer\w*|put you in touch)\b/i.test(row.content)) continue;
    if (/\b(cannot|can't|won't|not|declined|unable|withdrawn|no longer)\b/i.test(row.content)) continue;
    seen.add(row.person);
    const offer = passage(row);
    if (offer.location) offer.location.path = {
      mentionId:row.mention_id, destinationId:row.destination,
      proofId:row.proof_id, proofRevision:row.proof_revision, employerRevision:row.employer_revision,
    };
    paths.push(offer, passage({
      ...row, id: row.proof_id, person: row.destination, content: row.proof_text, date: row.proof_date,
      revision: row.proof_revision, chunk_hash: row.proof_hash, chunk_index: row.proof_index,
      opportunity_id: undefined, offset_chars: 0,
    }, target));
    if (seen.size === 2) break;
  }
  return paths;
}
// A broad "who" question can be routed to a contact list even when its
// answer is a dated anecdote. Require overlapping content, never a title.
export async function anecdoteEvidence(userId: string, q: string, after: Date | null, before: Date | null) {
  const terms = topics(q).filter(t => t.length >= 4 &&
    !/^(contacts?|which|from|with|this|about|give|source|they|that|evidence|offer|someone|said|mention|record|conversation|last|time|first|their|knows?|notes?|could|would|person|what|whom|company|works?)$/.test(t));
  if (terms.length < 2) return [];
  const db = await getDb();
  const result = await db.execute(sql`
    select i.id,i.contact_id as person,i.interaction_date as date,m.content,
      m.source_hash as revision,m.content_hash as chunk_hash,m.chunk_index,
      array(select unnest(s.topics) intersect select unnest(${list(terms)})) as matched
    from strategy_signals s
    join memory_chunks m on m.id=s.chunk_id and m.user_id=s.user_id
    join interactions i on i.id=m.source_id and i.user_id=m.user_id and i.contact_id=m.contact_id
    join contacts c on c.id=i.contact_id and c.user_id=i.user_id
    where s.user_id=${userId} and s.topics && ${list(terms)} and m.source_kind='interaction'
      and s.revision=${SIGNAL_VERSION}||m.content_hash and m.source_hash=${memorySourceHashSql("i")}
      ${after ? sql`and i.interaction_date >= ${after.toISOString()}` : sql``}
      ${before ? sql`and i.interaction_date <= ${before.toISOString()}` : sql``}
    order by i.interaction_date desc limit 64`);
  return rowsOf<Candidate & {matched:string[]}>(result).filter(r => r.matched.length >= 2)
    .sort((a,b) => b.matched.length-a.matched.length).slice(0,4).map(r=>passage(r,r.matched[0]));
}

export async function strategicEvidence(
  userId: string,
  plan: StrategyPlan,
  ids: string[],
  after: Date | null,
  before: Date | null,
  context?: ReturnType<typeof strategyContext>
) {
  const db = await getDb();
  const projects = plan.growth ? (await (context ?? strategyContext(userId))).filter(p => p.source !== "chat" && ["confirmed", "inferred", "edited"].includes(p.decision)) : [];
  // Keep the original word too. A derived place stem is only a search
  // hint, never evidence of location or eligibility.
  const places = plan.terms.filter(t => t.length >= 7 && t.endsWith("ian")).map(t => t.slice(0,-3));
  const terms = [...new Set([...plan.terms, ...places, ...projects.slice(0, 3).flatMap(p => topics(p.detail || [p.title, ...p.topics].join(" ")))])];
  const target = (plan.target ?? plan.internalEmployer)?.toLowerCase();
  // Bring in live opportunity records independently of the contact shortlist.
  // The actual interaction, not the opportunity label, is the citable evidence.
  const hitIds = sql`array[${sql.join(ids.map(id => sql`${id}::uuid`), sql`, `)}]::uuid[]`;
  const hits = sql`m.id = any(${hitIds})`;
  const matches = sql`s.topics && ${list(terms)}`;
  const roleMatch = sql`s.roles && ${list(plan.wanted)}`;
  // Match an employer as a token. "Stripe" shouldn't match "Striped".
  const exact = target ? sql`lower(m.content) ~ ${"\\m" + target + "\\M"}` : sql`false`;
  const date = sql`${after ? sql`and i.interaction_date >= ${after.toISOString()}` : sql``}
    ${before ? sql`and i.interaction_date <= ${before.toISOString()}` : sql``}`;
  const [paths, result] = await Promise.all([
    target ? introductionPaths(userId, target, after, before) : Promise.resolve([]),
    db.execute(sql`
    with seeds as (
      select s.chunk_id, s.related from strategy_signals s
      join memory_chunks src on src.id=s.chunk_id and src.user_id=s.user_id
      join interactions original on original.user_id=src.user_id and original.id=src.source_id
      where s.user_id=${userId} and s.topics && ${list(target ? [target] : terms)}
        and src.source_hash=${memorySourceHashSql("original")}
        and not exists (select 1 from contact_opportunities closed where closed.user_id=s.user_id
          and closed.source_interaction_id=original.id and (closed.status not in ('open','in_progress') or closed.due_date < now()))
      order by s.occurred_at desc limit 24
    ), links as (
      select unnest(related) as id from seeds
      union select chunk_id from strategy_signals where user_id=${userId}
        and related && array(select chunk_id from seeds)
      limit 80
    ), role_picks as (
      select pick.chunk_id
      from unnest(${list(plan.wanted)}) wanted(role)
      cross join lateral (
        select chunk_id from strategy_signals
        where user_id=${userId} and roles @> array[wanted.role]
          ${target ? sql`and topics @> array[${target}::text]` : sql``}
        order by occurred_at desc,chunk_id limit 24
      ) pick
    ), pool as (
      select unnest(${hitIds}) as id
      union select chunk_id from seeds
      union select id from links
      union select chunk_id from role_picks
      union (
        select m.id from contact_opportunities o join memory_chunks m
          on m.source_id=o.source_interaction_id and m.user_id=o.user_id and m.source_kind='interaction'
        where o.user_id=${userId} and o.status in ('open','in_progress')
          and (o.due_date is null or o.due_date>now())
          ${target ? sql`and ${exact}` : sql``}
        order by o.updated_at desc,m.chunk_index limit 32
      )
    )
    select i.id, i.contact_id as person, i.interaction_date as date, m.content,
      m.content_hash as chunk_hash, m.chunk_index, m.source_hash as revision, o.id as opportunity_id,
      coalesce(s.roles, '{}'::text[]) as roles, o.status,
      (case when ${exact} then 12 else 0 end
       + case when ${matches} then 4 else 0 end
       + case when ${roleMatch} then 3 else 0 end
       + case when m.id in (select id from links) then 3 else 0 end
       + case when ${hits} then 2 else 0 end
       + case when o.direction='they_offer' and (o.due_date is null or o.due_date>now()) then 5 else 0 end) as relevance
    from pool join memory_chunks m on m.id=pool.id
    join interactions i on i.id=m.source_id and i.user_id=m.user_id
    join contacts c on c.id=i.contact_id and c.user_id=m.user_id
    left join strategy_signals s on s.chunk_id=m.id and s.user_id=m.user_id and s.revision=${SIGNAL_VERSION}||m.content_hash
    left join contact_opportunities o on o.source_interaction_id=i.id and o.contact_id=i.contact_id and o.user_id=i.user_id
    where m.user_id=${userId} and m.source_kind='interaction'
      and m.contact_id=i.contact_id
      and m.source_hash=${memorySourceHashSql("i")} ${date}
      and not exists (select 1 from contact_opportunities closed where closed.user_id=i.user_id
        and closed.source_interaction_id=i.id and (closed.status not in ('open','in_progress') or closed.due_date < now()))
      and (${target ? exact : sql`true`})
    order by relevance desc,i.interaction_date desc,m.id limit 240`),
  ]);
  const candidates = rowsOf<Candidate>(result);
  // Relevance in SQL is mostly binary. Prefer notes that explain several
  // specific parts of the question over a recent match on one common word.
  if (process.env.ORBIT_STRATEGY_DECISIONS === "on") {
    const stem = (t:string) => t.replace(/s$/, "");
    const wanted = new Set(terms.filter(t => t.length >= 4).map(stem));
    const frequency = new Map<string,number>();
    const hits = candidates.map(row => {
      const match = [...new Set(topics(row.content).map(stem))].filter(t=>wanted.has(t));
      for (const t of match) frequency.set(t,(frequency.get(t) ?? 0)+1);
      return match;
    });
    for (const [i,row] of candidates.entries()) {
      row.relevance = Number(row.relevance) + hits[i].reduce((s,t)=>s+4/Math.sqrt(frequency.get(t)!),0);
    }
    // Give complementary evidence a slot before redundant hits on one topic.
    if (!target && focusEnabled(userId)) {
      const covered = new Set<string>();
      for (let slot=0; slot<4; slot++) {
        let best = -1, gain = 0;
        hits.forEach((words,i) => {
          const extra = words.reduce((sum,t) => sum+(covered.has(t) ? 0 : 1/Math.sqrt(frequency.get(t)!)),0);
          const value = extra * (1+Math.min(20,candidates[i].relevance)/20);
          if (value>gain) { gain=value; best=i; }
        });
        if (best<0) break;
        hits[best].forEach(t=>covered.add(t));
        candidates[best].relevance += 6-slot;
      }
    }
    candidates.sort((a,b)=>b.relevance-a.relevance);
  }
  const selected = new Map<string, Candidate>();
  const ranked = candidates.filter(r => !plan.career || !target ||
    r.roles.includes("connector") || r.roles.includes("hiring") || r.roles.includes("adviser") || r.status);
  // Reserve space for distinct literal mentions before balancing roles.
  // A geographically specific offer can otherwise lose to an unrelated
  // pilot from the same person.
  if (!target) {
    const anchors = terms.filter(t => t.length >= 4 &&
      !/^(launch|help|compare|contact|contacts|founders|working|active|introduction|strongest|routes|actual|measure|success)$/.test(t));
    const coverage = ranked.map(r => {
      const words = new Set(topics(r.content));
      return {r, n: anchors.filter(t => words.has(t)).length};
    }).filter(x => x.n).sort((a,b) => b.n-a.n || b.r.relevance-a.r.relevance);
    for (const {r} of coverage) {
      if (!selected.has(r.person)) selected.set(r.person, r);
      if (selected.size >= 3) break;
    }
  }
  for (const role of plan.wanted) {
    const row = ranked.find(r => r.roles.includes(role) && !selected.has(r.person));
    if (row) selected.set(row.person, row);
  }
  for (const r of ranked) if (!selected.has(r.person) && selected.size < 8) selected.set(r.person, r);
  const bySource = new Map(paths.map(p => [p.sourceId, p]));
  if (evidenceFirst(userId) && !target) {
    // A single contact can have separate notes for an offer and a prerequisite.
    // Reserve at most three evidence slots without expanding the prompt budget.
    const wanted = new Set(terms.filter(t => t.length >= 4));
    for (const row of ranked) {
      if (bySource.size >= 3) break;
      const hits = topics(row.content).filter(t => wanted.has(t));
      if (hits.length >= 2 && !bySource.has(row.id)) bySource.set(row.id, passage(row, hits[0]));
    }
  }
  for (const row of selected.values()) {
    if (!bySource.has(row.id)) bySource.set(row.id, passage(row, target));
  }
  const chosen = [...bySource.values()].slice(0, 10);
  if (!target || !chosen.length) return chosen;
  // A newer withdrawal can have a worse relevance score than the offer.
  // Check only the people about to be presented and bring the dated
  // counter-evidence to the front, even when the new note isn't indexed yet.
  const people = [...new Set(chosen.flatMap(p => p.contactId ? [p.contactId] : []))];
  if (!people.length) return chosen;
  const later = rowsOf<Candidate>(await db.execute(sql`
    select distinct on (i.contact_id) i.id, i.contact_id as person, i.interaction_date as date,
      coalesce(nullif(i.raw_notes,''),i.ai_summary) as content, ${memorySourceHashSql("i")} as revision
    from interactions i where i.user_id=${userId}
      and i.contact_id in (${sql.join(people.map(id => sql`${id}::uuid`), sql`,`)})
      and lower(coalesce(nullif(i.raw_notes,''),i.ai_summary)) ~ ${"\\m" + target + "\\M"}
      and coalesce(nullif(i.raw_notes,''),i.ai_summary) ~* '(introduc|referr|intro )'
      ${date}
    order by i.contact_id, i.interaction_date desc, i.created_at desc`));
  const conflicts = later.filter(r =>
    /\b(withdr\w+|cannot|can't|no longer|won't|unable|declined|rescinded)\b/i.test(r.content) &&
    chosen.some(p => p.contactId === r.person && (!p.date || p.date <= new Date(r.date).toISOString().slice(0,10))));
  return [...conflicts.map(r => {
    const p = passage(r, target);
    if (p.location) p.location.disposition = "withdrawal";
    return p;
  }),
    ...chosen.filter(p => !conflicts.some(r => r.person === p.contactId))].slice(0, 10);
}
