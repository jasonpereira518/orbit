/**
 * Which failures of a Server Action are Orbit's fault.
 *
 * An action that answers with `actionFailure` reports a fault and keeps it for the admin, with a
 * code. A limit of the person's plan is none, nor is being signed out or suspended: those get their
 * words, and nothing else happens. Pinned through two real actions, because the errors come from
 * far below them (`createContactForUser`, `requireUserId`).
 *
 * Plan limits are lifted for demo accounts, so this runs as a signed-in account of its own, with
 * Clerk stubbed the way `smoke-sign-ups-closed.ts` does it.
 *
 * Run: npx tsx scripts/smoke-action-failures.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

import { createRequire } from "node:module";
import { eq, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import { contacts, radarOpportunities, userSettings } from "../src/db/schema";
import { FREE_CONTACT_LIMIT } from "../src/lib/plans/plan-config";
import { setErrorSaver, type ErrorToSave } from "../src/lib/user-errors/hook";
import { ensureUserSettings } from "../src/lib/user-settings";
import { checker } from "./smoke/check";

const USER = "smoke-action-failures-user";
const nodeRequire = createRequire(__filename);
process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = `pk_test_${Buffer.from("clerk.example.test$").toString("base64")}`;

let signedInAs: string | null = USER;
{
  const path = nodeRequire.resolve("@clerk/nextjs/server");
  const real = nodeRequire("@clerk/nextjs/server") as Record<string, unknown>;
  const Module = nodeRequire("node:module") as new (id: string) => object;
  const stub = Object.assign(new Module(path), {
    filename: path,
    loaded: true,
    exports: { ...real, auth: async () => ({ userId: signedInAs }) },
  });
  (nodeRequire.cache as Record<string, unknown>)[path] = stub;
}
// Request-only Next APIs, shimmed so the actions can run outside a request.
(nodeRequire("next/server") as { after: (fn: unknown) => void }).after = () => {};
(nodeRequire("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};

// Loaded after the stub is planted, so the sign-in they read is the stub's.
const { trackRadarOpportunity } = nodeRequire("../src/actions/radar") as typeof import("../src/actions/radar");
const { createOpportunity } = nodeRequire("../src/actions/opportunities") as typeof import("../src/actions/opportunities");

type Failure = { ok: boolean; error?: string; ref?: string | null };

run(async () => {
  const t = checker();
  const db = await getDb();
  await ensureUserSettings(USER);
  const [find] = await db
    .insert(radarOpportunities)
    .values({ userId: USER, kind: "person", title: "Katherine Johnson", dedupeKey: "smoke-person" })
    .returning();
  await db.insert(contacts).values(Array.from({ length: FREE_CONTACT_LIMIT }, (_, i) => ({ userId: USER, fullName: `Filler ${i}` })));

  const kept: ErrorToSave[] = [];
  setErrorSaver((e) => kept.push(e));
  const lines: string[] = [];
  const realError = console.error;
  const realWarn = console.warn;
  const attempt = async (call: () => Promise<unknown>) => {
    kept.length = 0;
    lines.length = 0;
    console.error = console.warn = (...args: unknown[]) => void lines.push(String(args[0]));
    const said = (await call().finally(() => Object.assign(console, { error: realError, warn: realWarn }))) as Failure;
    const reported = lines.filter((line) => line.startsWith("[orbit:action."));
    return { said, reported };
  };
  const check = (label: string, ok: boolean, o: { said: Failure; reported: string[] }) =>
    t.check(label, ok, ok ? "" : JSON.stringify({ ...o, kept: kept.map((k) => [k.place, k.fixable, String(k.err).slice(0, 200)]) }));
  const isNoFault = (o: { said: Failure; reported: string[] }) => !o.said.ok && !o.said.ref && !o.reported.length && !kept.length;

  const track = () => trackRadarOpportunity({ source: "opportunity", id: find!.id });
  const full = await attempt(track);
  check("at the contact limit, tracking a find says the plan's words", new RegExp(`${FREE_CONTACT_LIMIT}`).test(full.said.error ?? ""), full);
  check("...and is no fault: no code, no report, nothing kept", isNoFault(full), full);

  await db.execute(sql`alter table radar_opportunities rename to radar_opportunities_away`);
  const broken = await attempt(track);
  await db.execute(sql`alter table radar_opportunities_away rename to radar_opportunities`);
  check("a failed query says it couldn't, with a code", broken.said.error === "Couldn’t track that opportunity — try again?" && /^[0-9a-f]{8}$/.test(broken.said.ref ?? ""), broken);
  check("...and is Orbit's fault: reported, and kept under that code",
    broken.reported.length === 1 && broken.reported[0]!.includes(`ref=${broken.said.ref} user=${USER}`) &&
      kept.length === 1 && kept[0]!.code === broken.said.ref && kept[0]!.place === "action.radar.track-opportunity" && !kept[0]!.fixable,
    broken);

  const add = () => createOpportunity({ contactId: find!.id, kind: "referral", label: "Intro to the team" });
  const WORDS = "Couldn’t add that opportunity — try again?";
  signedInAs = null;
  const out = await attempt(add);
  check("signed out, adding an opportunity reads as before and is no fault", out.said.error === WORDS && isNoFault(out), out);
  signedInAs = USER;
  await db.update(userSettings).set({ suspendedAt: new Date("2026-01-01T00:00:00Z") }).where(eq(userSettings.userId, USER));
  const suspended = await attempt(add);
  check("suspended, the same", suspended.said.error === WORDS && isNoFault(suspended), suspended);

  setErrorSaver(null);
  t.done("action failures");
});
