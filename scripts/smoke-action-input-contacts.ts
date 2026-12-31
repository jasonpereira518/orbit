/**
 * The contact Server Actions' input boundary (`parseInput` + the schemas in
 * `@/lib/contact-input`, `@/lib/interaction-input`, `@/lib/contacts-page-query`,
 * `@/lib/follow-up-drafts` and `@/lib/contact-avatar`).
 *
 * A Server Action is a public POST endpoint: its TypeScript types are a promise the browser is
 * trusted to keep. For each of the eleven contact actions this pins both halves:
 *   - a well-formed call shaped like the real caller (the contact form, the profile's fact
 *     lists, the log/edit sheets, triage, the list's "load more", Orbit's own follow-up and
 *     outreach logging) still works;
 *   - a malformed one (an unknown key such as `entitlements` or `nameGuess`, a wrong type, an
 *     oversized string) is refused with `INVALID_INPUT_MESSAGE`, thrown or returned per the
 *     action's own convention, and changes nothing.
 *
 * The three actions that reach a network or a model (`lookupLinkedInProfile`,
 * `draftContactFollowUp`, `backfillContactAvatars`) get only the malformed cases: the refusal
 * happens before any outbound call, so no positive control is needed to prove the gate ran.
 *
 * Runs as `demo-user`, which `requireUserId()` resolves to without Clerk keys.
 *
 * Run: npx tsx scripts/smoke-action-input-contacts.ts
 */
import "./smoke/_env";

process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import { createRequire } from "node:module";
import { and, count, eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { contactChanges, contacts, interactions } from "../src/db/schema";
import { INVALID_INPUT_MESSAGE } from "../src/lib/action";
import { generateAndStoreContactBrief } from "../src/lib/contact-brief";
import { TOAST_COPY } from "../src/lib/toast-copy";
import {
  backfillContactAvatars,
  createContact,
  createContactDetailed,
  draftContactFollowUp,
  listContactsPage,
  logInteraction,
  lookupLinkedInProfile,
  rateContacts,
  regenerateContactSummary,
  reviewContactName,
  updateContact,
  updateInteraction,
} from "../src/actions/contacts";

// `after()` only works inside a request; run its callback inline instead, and keep hold of it:
// a positive control's background work (a brief, an embedding rebuild) must finish before the
// next refusal's "changes nothing" snapshot, or it shows up as a change that call never made.
const pending: Promise<unknown>[] = [];
(createRequire(__filename)("next/server") as { after: (fn: () => unknown) => void }).after = (fn) => {
  pending.push(Promise.resolve(typeof fn === "function" ? fn() : fn).catch(() => {}));
};
async function settle() {
  while (pending.length) await Promise.all(pending.splice(0));
  // Fire-and-forget work the actions start without `after()` (`void generateAndStoreContactBrief`).
  await new Promise((r) => setTimeout(r, 250));
}
(createRequire(__filename)("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};

const USER = "demo-user";
const HUGE = "x".repeat(100_001);
const OTHER_UUID = "11111111-1111-4111-8111-111111111111";

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) return void console.log(`  ok   ${label}`);
  failures++;
  console.log(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)?.slice(0, 400)}`}`);
}

// A refusal is reported at warning level by design; a fault would be an error line.
const realError = console.error;
const realWarn = console.warn;
let faults: string[] = [];
console.error = (...args: unknown[]) => {
  faults.push(String(args[0]));
};
console.warn = () => {};

let contactId = "";
let interactionId = "";

/** Everything these actions can write, for the "changed nothing" half of each refusal. */
async function snapshot() {
  await settle();
  const db = await getDb();
  const [c] = await db.select({ n: count() }).from(contacts).where(eq(contacts.userId, USER));
  const [i] = await db.select({ n: count() }).from(interactions).where(eq(interactions.userId, USER));
  const target = contactId
    ? await db.query.contacts.findFirst({ where: and(eq(contacts.id, contactId), eq(contacts.userId, USER)) })
    : null;
  const note = interactionId
    ? await db.query.interactions.findFirst({ where: eq(interactions.id, interactionId) })
    : null;
  return JSON.stringify({ c: c.n, i: i.n, target, note });
}

type Returned = { ok?: boolean; error?: string } | null | undefined;

/** A malformed call: refused with the boundary's message, and nothing written. */
async function refused(label: string, convention: "throws" | "returns", call: () => Promise<unknown>) {
  const before = await snapshot();
  faults = [];
  let result: Returned;
  let threw: unknown;
  try {
    result = (await call()) as Returned;
  } catch (err) {
    threw = err;
  }
  const after = await snapshot();
  if (convention === "throws") {
    check(`${label}: refused`, threw instanceof Error && threw.message === INVALID_INPUT_MESSAGE, String(threw ?? JSON.stringify(result)));
  } else {
    check(
      `${label}: refused as data`,
      threw === undefined && result?.ok === false && result.error === INVALID_INPUT_MESSAGE,
      threw === undefined ? result : String(threw)
    );
  }
  check(`${label}: changes nothing`, before === after);
  check(`${label}: not reported as a fault`, faults.length === 0, faults);
}

/** The contact form's payload (`contact-form.tsx`), field for field. */
function formPayload(fullName: string) {
  return {
    fullName,
    preferredName: "",
    title: "Rear Admiral",
    company: "US Navy",
    location: "Arlington",
    school: "Yale",
    metContext: "work",
    dateMet: null,
    howMet: "A compiler talk",
    email: "",
    phone: "",
    linkedinUrl: "",
    website: "",
    blueskyHandle: "",
    mastodonAcct: "",
    notes: "Invented COBOL's ancestor.",
    industry: "Defense",
    sharedInterests: ["compilers"],
    relationshipScore: 4,
    statedCloseness: 4,
    priorityLevel: 1,
    tagNames: ["navy"],
  };
}

async function main() {
  const db = await getDb();

  // --- createContact / createContactDetailed ---------------------------------------------
  const prospect = await createContact({ fullName: "Ada Lovelace", company: "Analytical Engines", title: "Analyst", location: "London", linkedinUrl: "" });
  check("createContact: a prospect save (find-prospects shape) works", Boolean(prospect?.id), prospect);
  contactId = prospect.id;

  const detailed = await createContactDetailed(formPayload("Grace Hopper"), { typedName: true });
  check("createContactDetailed: the contact form's payload works", detailed.outcome === "created" && Boolean(detailed.contact.id), detailed.outcome);

  // --- a new contact is saved without waiting for anyone else's server --------------------
  // Every outside request hangs until released. A save that waited for one would time out here.
  const realFetch = globalThis.fetch;
  const saveWhileOthersHang = async (name: string, opts: Parameters<typeof createContactDetailed>[1]) => {
    const asked: string[] = [];
    let release = () => {};
    const released = new Promise<void>((r) => (release = r));
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      asked.push(String(input instanceof Request ? input.url : input));
      await released;
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    try {
      const slug = name.toLowerCase().replace(/\W+/g, "-");
      const save = createContactDetailed({ fullName: name, email: `${slug}@example.com`, linkedinUrl: `https://www.linkedin.com/in/${slug}` }, opts);
      const saved = await Promise.race([save, new Promise<null>((r) => setTimeout(() => r(null), 2_000).unref())]);
      release();
      await save;
      await settle();
      return { saved: Boolean(saved?.contact.id), history: asked.filter((u) => u.includes("/api/work-history/research")).length, photo: asked.filter((u) => !u.includes("/api/")).length };
    } finally {
      release();
      globalThis.fetch = realFetch;
    }
  };
  const elsewhere = await saveWhileOthersHang("Radia Perlman", undefined);
  check("createContactDetailed: saved while the photo sources hang", elsewhere.saved, elsewhere);
  check("createContactDetailed: the photo is still looked up, after the save", elsewhere.photo > 0, elsewhere);
  check("createContactDetailed: no work-history search unless asked", elsewhere.history === 0, elsewhere);
  const fromForm = await saveWhileOthersHang("Barbara Liskov", { typedName: true, opensProfile: true, lookUpWorkHistory: true });
  check("createContactDetailed: the form's save does not wait either", fromForm.saved, fromForm);
  check("createContactDetailed: the profile looks the photo up, not the save as well", fromForm.photo === 0, fromForm);
  check("createContactDetailed: the form's work-history search is asked for once", fromForm.history === 1, fromForm);

  await refused("createContact(entitlements)", "throws", () =>
    createContact({ fullName: "Mallory", entitlements: { contactLimit: null } } as never));
  await refused("createContact(nameGuess)", "throws", () =>
    createContact({ fullName: "Mallory", nameGuess: { weak: false } } as never));
  await refused("createContact(fullName: number)", "throws", () => createContact({ fullName: 5 } as never));
  await refused("createContact(notes: >100k)", "throws", () => createContact({ fullName: "Mallory", notes: HUGE }));
  await refused("createContact(opts.typedName: string)", "throws", () =>
    createContact({ fullName: "Mallory" }, { typedName: "yes" } as never));
  await refused("createContact(opts.options)", "throws", () =>
    createContact({ fullName: "Mallory" }, { options: { skipEmbedding: true } } as never));
  await refused("createContactDetailed(profileImageSource)", "throws", () =>
    createContactDetailed({ fullName: "Mallory", profileImageSource: "linkedin" }));
  await refused("createContactDetailed(tagNames: string)", "throws", () =>
    createContactDetailed({ fullName: "Mallory", tagNames: "a,b" } as never));
  await refused("createContactDetailed(null)", "throws", () => createContactDetailed(null as never));

  // --- updateContact ------------------------------------------------------------------------
  await updateContact(contactId, formPayload("Ada King"));
  await updateContact(contactId, { keyFacts: ["First published algorithm"] });
  const edited = await db.query.contacts.findFirst({ where: eq(contacts.id, contactId) });
  check(
    "updateContact: the form payload and a fact-list save both land",
    edited?.fullName === "Ada King" && (edited?.keyFacts ?? []).includes("First published algorithm"),
    { fullName: edited?.fullName, keyFacts: edited?.keyFacts }
  );
  await refused("updateContact(firstInteractionAt)", "throws", () =>
    updateContact(contactId, { firstInteractionAt: "1999-01-01" }));
  await refused("updateContact(opportunities, the derived mirror)", "throws", () =>
    updateContact(contactId, { opportunities: ["intro"] }));
  await refused("updateContact(keyFacts: string)", "throws", () => updateContact(contactId, { keyFacts: "x" } as never));
  await refused("updateContact(relationshipScore: 2.5)", "throws", () => updateContact(contactId, { relationshipScore: 2.5 }));
  await refused("updateContact(sharedInterests: 1,001 items)", "throws", () =>
    updateContact(contactId, { sharedInterests: Array.from({ length: 1_001 }, (_, i) => `i${i}`) }));

  // --- reviewContactName ---------------------------------------------------------------------
  await reviewContactName(contactId, { firstName: "Augusta", lastName: "King" });
  await reviewContactName(contactId);
  const renamed = await db.query.contacts.findFirst({ where: eq(contacts.id, contactId) });
  check("reviewContactName: a typed name and a confirm both work", renamed?.fullName === "Augusta King", renamed?.fullName);
  await refused("reviewContactName(firstName: number)", "throws", () =>
    reviewContactName(contactId, { firstName: 1, lastName: "King" } as never));
  await refused("reviewContactName(extra key)", "throws", () =>
    reviewContactName(contactId, { firstName: "A", lastName: "K", fullName: "Someone else" } as never));

  // --- rateContacts --------------------------------------------------------------------------
  const rated = await rateContacts([{ contactId, closeness: 5 }]);
  check("rateContacts: a triage screen saves", rated.updated === 1 && rated.failedContactIds.length === 0, rated);
  await refused("rateContacts(not an array)", "throws", () => rateContacts("all" as never));
  await refused("rateContacts(closeness: string)", "throws", () => rateContacts([{ contactId, closeness: "5" }] as never));
  await refused("rateContacts(extra key)", "throws", () =>
    rateContacts([{ contactId, closeness: 3, userId: "someone-else" }] as never));

  // --- logInteraction ------------------------------------------------------------------------
  const logged = await logInteraction({ contactId, interactionType: "note", rawNotes: "Coffee on Tuesday.", parseDateFromNotes: true });
  check("logInteraction: the log sheet's note works", Boolean(logged?.id), logged?.id);
  interactionId = logged.id;
  const followUp = await logInteraction({
    contactId,
    interactionType: "email",
    source: "follow_up",
    direction: "out",
    rawNotes: undefined,
    aiSummary: "Sent follow-up email",
  });
  check("logInteraction: Orbit's own follow-up logging works", followUp?.direction === "out", followUp?.direction);
  await refused("logInteraction(contactId: not a uuid)", "throws", () => logInteraction({ contactId: "not-a-uuid" }));
  await refused("logInteraction(noteBatchId)", "throws", () => logInteraction({ contactId, noteBatchId: OTHER_UUID }));
  await refused("logInteraction(topics: string)", "throws", () => logInteraction({ contactId, topics: "x" } as never));
  await refused("logInteraction(rawNotes: >100k)", "throws", () => logInteraction({ contactId, rawNotes: HUGE }));
  await refused("logInteraction(direction: sideways)", "throws", () =>
    logInteraction({ contactId, direction: "sideways" } as never));

  // --- updateInteraction ---------------------------------------------------------------------
  await updateInteraction(interactionId, {
    interactionType: "meeting",
    interactionDate: "2026-01-05",
    aiSummary: "Coffee",
    rawNotes: "Coffee on Tuesday, edited.",
  });
  const note = await db.query.interactions.findFirst({ where: eq(interactions.id, interactionId) });
  check("updateInteraction: the detail sheet's edit lands", note?.interactionType === "meeting" && note?.rawNotes === "Coffee on Tuesday, edited.", note?.interactionType);
  // `smoke-assistant-leaks` plants a sent email whose summary was emptied this way.
  await updateInteraction(interactionId, { aiSummary: "" });
  const emptied = await db.query.interactions.findFirst({ where: eq(interactions.id, interactionId) });
  check("updateInteraction: a summary the owner empties is stored empty", note?.aiSummary === "Coffee" && emptied?.aiSummary === "", emptied?.aiSummary);
  await refused("updateInteraction(interactionType: number)", "throws", () =>
    updateInteraction(interactionId, { interactionType: 5 } as never));
  await refused("updateInteraction(contactId: move it)", "throws", () =>
    updateInteraction(interactionId, { contactId: OTHER_UUID } as never));
  await refused("updateInteraction(rawNotes: >100k)", "throws", () => updateInteraction(interactionId, { rawNotes: HUGE }));

  // --- listContactsPage ----------------------------------------------------------------------
  const page = await listContactsPage({
    q: undefined,
    company: undefined,
    minScore: undefined,
    followUp: undefined,
    quiet: undefined,
    sort: "name",
    letter: undefined,
    tag: undefined,
    school: undefined,
    importId: undefined,
    limit: 50,
  });
  check("listContactsPage: the page's filters (undefined keys and all) work", page.items.length >= 2, page.items.length);
  const bare = await listContactsPage();
  check("listContactsPage: no filters works", bare.items.length >= 2, bare.items.length);
  await refused("listContactsPage(sort: unknown)", "throws", () => listContactsPage({ sort: "id; drop table" } as never));
  await refused("listContactsPage(limit: string)", "throws", () => listContactsPage({ limit: "50" } as never));
  await refused("listContactsPage(userId)", "throws", () => listContactsPage({ userId: "someone-else" } as never));

  // --- the three that reach a network or a model: refusals only ------------------------------
  await refused("draftContactFollowUp(channel: fax)", "returns", () =>
    draftContactFollowUp(contactId, { channel: "fax" } as never));
  await refused("draftContactFollowUp(access: server-only)", "returns", () =>
    draftContactFollowUp(contactId, { access: { managed: true } } as never));
  await refused("draftContactFollowUp(intent: >100k)", "returns", () => draftContactFollowUp(contactId, { intent: HUGE }));
  await refused("lookupLinkedInProfile(linkedinUrl: number)", "returns", () =>
    lookupLinkedInProfile({ linkedinUrl: 5 } as never));
  await refused("lookupLinkedInProfile(extra key)", "returns", () =>
    lookupLinkedInProfile({ linkedinUrl: "https://www.linkedin.com/in/ada", apiKey: "x" } as never));
  await refused("backfillContactAvatars(skipIds: string)", "throws", () => backfillContactAvatars({ skipIds: "all" } as never));
  await refused("backfillContactAvatars(limit: string)", "throws", () => backfillContactAvatars({ limit: "5" } as never));
  await refused("backfillContactAvatars(userId)", "throws", () => backfillContactAvatars({ userId: "x" } as never));

  // --- regenerateContactSummary: the check for email can't be made ---------------------------
  await settle();
  await db.update(contacts).set({ aiSummary: "What was written before" }).where(eq(contacts.id, contactId));
  const proto = Object.getPrototypeOf(db) as Record<string, (...args: unknown[]) => { from: (table: unknown) => unknown }>;
  const { selectDistinct } = proto;
  proto.selectDistinct = function (this: unknown, ...args) {
    const builder = selectDistinct.apply(this, args);
    const from = builder.from;
    builder.from = function (this: unknown, table) {
      if (table === contactChanges) throw new Error("the database is away");
      return from.call(this, table);
    };
    return builder;
  };
  faults = [];
  let told: Awaited<ReturnType<typeof regenerateContactSummary>> | string;
  let others: string;
  try {
    told = await regenerateContactSummary(contactId).catch(String);
    others = await generateAndStoreContactBrief(USER, contactId, { force: true }).then(() => "written", String);
  } finally {
    proto.selectDistinct = selectDistinct;
  }
  check("regenerateContactSummary: a check for email that fails is told in Orbit's own words",
    typeof told !== "string" && Boolean(told.aiError?.startsWith(TOAST_COPY.summaryFailed)) && !told.aiError?.includes("database"), told);
  check("  and is reported, under the code it came back with",
    typeof told !== "string" && Boolean(told.ref) && faults.filter((f) => f.startsWith(`[orbit:action.contacts.regenerate-summary] ref=${told.ref}`)).length === 1, { told, faults });
  check("  the old description stays", (await db.query.contacts.findFirst({ where: eq(contacts.id, contactId) }))?.aiSummary === "What was written before");
  check("  and any other caller is still thrown to", others.includes("the database is away"), others);

  console.error = realError;
  console.warn = realWarn;
  if (failures) {
    console.log(`${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("All contact action input checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error = realError;
  console.error(err);
  process.exit(1);
});
