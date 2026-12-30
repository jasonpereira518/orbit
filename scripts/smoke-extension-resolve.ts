/**
 * Who a page is about, when the panel already knows: `/resolve` with the id of the contact on
 * screen, or of someone just added from the page.
 *
 * A name alone is never enough for Orbit to be sure (0.6, and 0.85 with a title), so without the
 * id the person just added from a page like that came back as "Might be someone you know". An id
 * that isn't this user's must read exactly like one that doesn't exist: as if none was sent.
 *
 * Runs against a throwaway PGlite database. Run: npx tsx scripts/smoke-extension-resolve.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

import { isDeepStrictEqual } from "node:util";
import { eq, inArray } from "drizzle-orm";
import { POST as RESOLVE } from "../src/app/api/extension/resolve/route";
import { getDb } from "../src/db";
import { contacts, userSettings } from "../src/db/schema";
import type { ExtensionResponse, ExtractedField, PageContext, ResolveResponse } from "../src/lib/extension/contract";
import { checker } from "./smoke/check";

const USER = "smoke-ext-resolve-user";
const OTHER = "smoke-ext-resolve-other";
const SECRET = "smoke-extension-dev-secret";
const NOBODY = "00000000-0000-4000-8000-000000000000";

const { check, done } = checker();
const env = process.env as Record<string, string | undefined>;

async function cleanup() {
  const db = await getDb();
  await db.delete(contacts).where(inArray(contacts.userId, [USER, OTHER]));
  await db.delete(userSettings).where(inArray(userSettings.userId, [USER, OTHER]));
}

const field = (value?: string): ExtractedField => (value ? { value, source: "h1", confidence: "high" } : null);

/** An ordinary website that shows a name, and sometimes a title. */
const page = (name: string, title?: string): PageContext => ({
  schemaVersion: 1,
  site: "generic",
  adapterVersion: "smoke-1",
  kind: "person",
  url: "https://example.com/speakers",
  sourceUrl: "https://example.com/speakers",
  capturedAt: "2026-12-30T09:00:00.000Z",
  identity: {
    name: field(name),
    headline: null,
    title: field(title),
    company: null,
    location: null,
    school: null,
    email: null,
    handle: null,
    profileUrl: null,
    photoUrl: null,
  },
  text: { blob: "", truncated: false, charCount: 0, fromSelection: false },
  warnings: [],
});

/** The route, signed in the way local development is. */
async function resolve(body: { page: PageContext; contactId?: unknown }) {
  const res = await RESOLVE(
    new Request("https://orbit.test/api/extension/resolve", {
      method: "POST",
      headers: { "content-type": "application/json", "x-orbit-dev-secret": SECRET },
      body: JSON.stringify(body),
    })
  );
  return { status: res.status, body: (await res.json()) as ExtensionResponse<ResolveResponse> };
}

async function answer(of: PageContext, contactId?: string): Promise<ResolveResponse> {
  const { body } = await resolve({ page: of, contactId });
  if (!body.ok) throw new Error(`resolve: ${body.error.code} ${body.error.message}`);
  return body.data;
}

run(async () => {
  await cleanup();
  env.NODE_ENV = "development";
  env.ORBIT_DEMO_DATA = "off";
  env.EXTENSION_DEV_SECRET = SECRET;
  env.EXTENSION_DEV_USER_ID = USER;

  const db = await getDb();
  await db.insert(userSettings).values([USER, OTHER].map((userId) => ({ userId, onboardingCompletedAt: new Date() })));
  const person = async (userId: string, fullName: string, title?: string) =>
    (await db.insert(contacts).values({ userId, fullName, title }).returning())[0];
  const amara = await person(USER, "Amara Osei", "Engineer");
  const ben = await person(USER, "Ben Tate");
  const theirs = await person(OTHER, "Amara Osei", "Engineer");

  const byName = page("Amara Osei");

  console.log("\na page with only a name");
  const guess = await answer(byName);
  check("without an id it is a guess", guess.status === "ambiguous" && guess.contact === null, guess.status);
  check("…at the person with that name", guess.candidates.map((c) => c.id).join() === amara.id);

  const named = await answer(byName, amara.id);
  check("with the id it is that contact, for sure", named.status === "confident" && named.contact?.id === amara.id, named.status);
  check("…with nothing left to choose between", named.candidates.length === 0);
  check(
    "…and suggestions about someone known, not a stranger",
    named.startersSeed.length > 0 && !isDeepStrictEqual(named.startersSeed, guess.startersSeed),
    JSON.stringify(named.startersSeed.map((s) => s.text))
  );
  check("the page not saying something is no change", named.changes.length === 0, JSON.stringify(named.changes));

  const moved = await answer(page("Amara Osei", "Director"), amara.id);
  check(
    "what the page says differently is still pointed out",
    isDeepStrictEqual(moved.changes, [{ field: "title", from: "Engineer", to: "Director" }]),
    JSON.stringify(moved.changes)
  );
  // The name was corrected while they were being added, so nothing on the page matches them.
  const corrected = await answer(page("A. Osei-Boateng"), amara.id);
  check("the id holds when the page's name isn't the contact's", corrected.contact?.id === amara.id);

  console.log("\nan id that isn't theirs to name");
  const [foreign, missing] = [await resolve({ page: byName, contactId: theirs.id }), await resolve({ page: byName, contactId: NOBODY })];
  const plain = await resolve({ page: byName });
  check("another user's id: the whole answer is the one without an id", isDeepStrictEqual(foreign, plain));
  check("an id that doesn't exist: the same", isDeepStrictEqual(missing, plain));
  check("…and none of it is an error", plain.status === 200 && plain.body.ok);

  // Where the page is certain by itself, or about no one, a useless id changes nothing either.
  await db.update(contacts).set({ email: "ben@example.com" }).where(eq(contacts.id, ben.id));
  const byEmail = page("Ben Tate");
  byEmail.identity.email = field("ben@example.com");
  const sure = await answer(byEmail);
  check("a page certain by itself", sure.status === "confident" && sure.contact?.id === ben.id, sure.status);
  check("…stays so with another user's id", isDeepStrictEqual(await answer(byEmail, theirs.id), sure));
  const stranger = await answer(page("Nobody Atall"));
  check("a page about no one Orbit knows", stranger.status === "none", stranger.status);
  check("…stays so with another user's id", isDeepStrictEqual(await answer(page("Nobody Atall"), theirs.id), stranger));

  await db.delete(contacts).where(eq(contacts.id, amara.id));
  const gone = await answer(byName, amara.id);
  check("someone removed since is no longer shown", gone.status === "none" && gone.contact === null, gone.status);

  console.log("\na malformed id");
  const malformed = await resolve({ page: byName, contactId: "1" });
  check("is a bad request", malformed.status === 400 && !malformed.body.ok && malformed.body.error.code === "invalid_request", String(malformed.status));

  await cleanup();
  done("smoke-extension-resolve");
});
