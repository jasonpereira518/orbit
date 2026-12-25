/**
 * What the user is working towards, for the people search to favour who fits it: their newest
 * active goals and the projects they were last active on, each read the way a search is.
 */
import { sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { parseSearchRequest, type SearchRequest } from "@/lib/search-request";

const MAX_GOALS = 5;
const MAX_PROJECTS = 10;

/** One statement, to put as little as possible beside every search. */
export async function loadSearchContext(userId: string): Promise<SearchRequest[]> {
  const db = await getDb();
  const result = await db.execute(sql`
    (select text as title, '[]'::jsonb as topics from user_goals
      where user_id = ${userId} and active = 1
      order by created_at desc, id limit ${MAX_GOALS})
    union all
    (select title, topics from user_projects
      where user_id = ${userId} and status = 'active'
      order by last_activity_at desc, id limit ${MAX_PROJECTS})
  `);
  return rowsOf<{ title: string; topics: string[] }>(result).map(({ title, topics }) =>
    parseSearchRequest([title, ...topics].join(", "))
  );
}
