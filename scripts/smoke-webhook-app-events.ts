/**
 * Outbound webhooks fire from Orbit's own write paths, not only the public API (audit I2).
 *
 * `contact.created` and `interaction.created` used to be enqueued only by `/api/v1/contacts`
 * and `/api/v1/events`, so a contact added in the app, by a capture, from the extension or by
 * chat never reached a Zap, and `contact.updated` could be subscribed to but was never sent.
 * They are now raised by the shared writers (`@/lib/webhooks/app-events`). This pins:
 *
 * - each single write queues exactly one event of the right type, shaped like the API's;
 * - `contact.updated` only when a field the payload carries changed;
 * - nothing for bulk imports, the tour's example people, or an account with no endpoint;
 * - an interaction event never carries the note's text.
 *
 * Run: npx tsx scripts/smoke-webhook-app-events.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import { sql } from "drizzle-orm";
import { getDb, rowsOf } from "../src/db";
import { encrypt } from "../src/lib/crypto";
import {
  createContactForUser,
  createContactsBulkForUser,
  logInteractionForUser,
  updateContactForUser,
} from "../src/lib/contact-writes";
import { createCompanyResolver } from "../src/lib/companies";
import { TOUR_EXAMPLE_SOURCE } from "../src/lib/onboarding-examples/marker";

const USER = "webhook-app-events-user";
const QUIET = { skipRevalidate: true, skipEmbedding: true, skipSummary: true } as const;

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

type Delivery = { event_type: string; payload: { type: string; data: { object: Record<string, unknown> } } };

async function deliveries(): Promise<Delivery[]> {
  const db = await getDb();
  return rowsOf<Delivery>(
    await db.execute(sql`
      SELECT event_type, payload FROM outbound_webhook_deliveries WHERE user_id = ${USER} ORDER BY created_at, id
    `)
  );
}

async function since(before: number, type?: string) {
  const all = (await deliveries()).slice(before);
  return type ? all.filter((d) => d.event_type === type) : all;
}

async function cleanup() {
  const db = await getDb();
  await db.execute(sql`DELETE FROM webhook_endpoints WHERE user_id = ${USER}`);
  await db.execute(sql`DELETE FROM interactions WHERE user_id = ${USER}`);
  await db.execute(sql`DELETE FROM contacts WHERE user_id = ${USER}`);
}

run(async () => {
  const db = await getDb();
  await cleanup();
  // Outbound webhooks are a Max feature: the account delivering them is on Max.
  await db.execute(sql`
    INSERT INTO user_settings (user_id, comped_plan, comped_at) VALUES (${USER}, 'max', now())
    ON CONFLICT (user_id) DO UPDATE SET comped_plan = 'max', comped_at = now()
  `);

  console.log("No endpoint: a write queues nothing");
  await createContactForUser(USER, { fullName: "Nobody Listening", company: "Quiet Co" }, QUIET);
  check("no delivery without an endpoint", (await deliveries()).length === 0);

  await db.execute(sql`
    INSERT INTO webhook_endpoints (user_id, url, secret_encrypted, event_types, status)
    VALUES (${USER}, 'https://example.com/hook', ${encrypt("whsec_orbit_test")},
      ${JSON.stringify(["contact.created", "contact.updated", "interaction.created"])}::jsonb, 'active')
  `);

  console.log("\ncontact.created from the app's own create");
  let mark = (await deliveries()).length;
  const ada = await createContactForUser(
    USER,
    { fullName: "Ada Lovelace", company: "Analytical Engines", title: "Engineer", email: "ada@engines.example" },
    QUIET
  );
  const created = await since(mark, "contact.created");
  check("one contact.created", created.length === 1, String(created.length));
  const object = created[0]?.payload.data.object ?? {};
  check("shaped like the API's contact", object.id === ada.id && object.name === "Ada Lovelace" && object.company === "Analytical Engines");
  check("no fields beyond the public shape", !("notes" in object) && !("phone" in object), Object.keys(object).join(","));

  console.log("\ncontact.updated only when a carried field changes");
  mark = (await deliveries()).length;
  await updateContactForUser(USER, ada.id, { title: "Lead Engineer" }, QUIET);
  const titled = await since(mark, "contact.updated");
  check("a title change queues one contact.updated", titled.length === 1, String(titled.length));
  check("…carrying the new title", titled[0]?.payload.data.object.title === "Lead Engineer");
  mark = (await deliveries()).length;
  await updateContactForUser(USER, ada.id, { title: "Lead Engineer" }, QUIET);
  check("saving the same title queues nothing", (await since(mark)).length === 0);
  await updateContactForUser(USER, ada.id, { notes: "Prefers mornings." }, QUIET);
  check("a notes-only edit queues nothing", (await since(mark)).length === 0);

  console.log("\ninteraction.created from a logged note, without its text");
  mark = (await deliveries()).length;
  const note = await logInteractionForUser(
    USER,
    { contactId: ada.id, rawNotes: "Talked about the difference engine — private.", interactionType: "meeting" },
    QUIET
  );
  const logged = await since(mark, "interaction.created");
  check("one interaction.created", logged.length === 1, String(logged.length));
  const body = logged[0]?.payload.data.object as { interactionsLogged?: number; interaction?: { id?: string; contactId?: string; type?: string } };
  check("same summary keys as the API's batch event", body?.interactionsLogged === 1);
  check("names the interaction and its contact", body?.interaction?.id === note.id && body?.interaction?.contactId === ada.id);
  check("never carries the note's text", !JSON.stringify(logged[0]?.payload ?? {}).includes("difference engine"));

  console.log("\nNothing per person for bulk imports or the tour's examples");
  mark = (await deliveries()).length;
  await createContactsBulkForUser(
    USER,
    [{ fullName: "Bulk One", company: "Import Co" }, { fullName: "Bulk Two", company: "Import Co" }],
    await createCompanyResolver(USER),
    QUIET
  );
  check("a bulk import queues no contact.created", (await since(mark, "contact.created")).length === 0);
  await createContactForUser(USER, { fullName: "Tour Example", source: TOUR_EXAMPLE_SOURCE }, QUIET);
  check("a tour example queues nothing", (await since(mark)).length === 0);

  await cleanup();
  if (failures) {
    console.error(`\n${failures} webhook app-event check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll webhook app-event checks passed.");
});
