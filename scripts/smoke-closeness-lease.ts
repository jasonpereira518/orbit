/**
 * The closeness recalibration lease and the dirty-flag race (`closeness-materialize.ts`,
 * `runLeasedRecalibration` in `closeness-cohort.ts`).
 *
 *   - A write that marks the cohort dirty while a recalibration runs keeps it dirty: the
 *     snapshot is stored, but `dirty_at` is not cleared, so the write is redrawn later. The
 *     old unconditional clear lost it.
 *   - Two background recalibrations of one user never run at once: the second is skipped.
 *   - A lease whose holder died (expired) is taken over.
 *   - `scheduleRecalibration` outside a request runs locally, and settles.
 *
 * Run: npx tsx scripts/smoke-closeness-lease.ts
 */
import "./smoke/_env";

import { eq, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import { closenessCohorts, contacts, interactions } from "../src/db/schema";
import {
  buildSnapshot,
  claimRecalibration,
  markCohortDirty,
  readCohortRow,
  saveCohortSnapshot,
} from "../src/lib/closeness-materialize";
import {
  recalibrateCloseness,
  runLeasedRecalibration,
  scheduleRecalibration,
  settleDeferredCohortWork,
} from "../src/lib/closeness-cohort";
import { ensureUserSettings } from "../src/lib/user-settings";
import { run } from "./smoke/_env";

const USER = "smoke-closeness-lease-user";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

run(async () => {
  const db = await getDb();
  await db.delete(interactions).where(eq(interactions.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));
  await db.delete(closenessCohorts).where(eq(closenessCohorts.userId, USER));
  await ensureUserSettings(USER);
  for (let i = 0; i < 8; i++) {
    const [c] = await db.insert(contacts).values({ userId: USER, fullName: `Lease ${i}`, company: i % 2 ? "Acme" : null }).returning();
    await db.insert(interactions).values({
      userId: USER, contactId: c.id, interactionType: "meeting",
      interactionDate: new Date(Date.now() - (i + 1) * 5 * 86_400_000), externalId: `smoke-lease-${i}`,
    });
  }
  const result = await recalibrateCloseness(USER);
  const snapshot = buildSnapshot(result.cohort, result.averageRaw, result.inputs);
  const dirty = async () => (await readCohortRow(USER))?.dirtyAt ?? null;

  console.log("dirty flag");
  check("a recalibration with no concurrent write leaves the cohort clean", (await dirty()) === null);

  await markCohortDirty(USER);
  let seq = Number((await readCohortRow(USER))!.dirtySeq);
  let saved = await saveCohortSnapshot(USER, snapshot, { seenSeq: seq });
  check("a save that saw the latest mark clears the cohort", !saved.stillDirty && (await dirty()) === null);

  await markCohortDirty(USER);
  seq = Number((await readCohortRow(USER))!.dirtySeq);
  await markCohortDirty(USER); // the write that lands while the recalibration runs
  saved = await saveCohortSnapshot(USER, snapshot, { seenSeq: seq });
  check("a write during a recalibration keeps the cohort dirty", saved.stillDirty && (await dirty()) !== null);
  const kept = await readCohortRow(USER);
  check("the snapshot is still stored", kept?.snapshot.n === snapshot.n);

  const leased = await runLeasedRecalibration(USER);
  check("the next recalibration clears it", leased.status === "ran" && !leased.stillDirty && (await dirty()) === null,
    JSON.stringify(leased));

  console.log("\nlease");
  const [a, b] = await Promise.all([runLeasedRecalibration(USER), runLeasedRecalibration(USER)]);
  const statuses = [a.status, b.status].sort();
  check("two concurrent recalibrations: one runs, one is skipped",
    statuses[0] === "ran" && statuses[1] === "skipped", JSON.stringify([a, b]));
  const after = await readCohortRow(USER);
  check("the lease is released after the run", after?.recalcClaim == null && after?.recalcLeaseUntil == null);

  const held = await claimRecalibration(USER, "someone-else");
  check("a claim on a free cohort succeeds", held !== null);
  check("a second claim while the lease is live is refused", (await claimRecalibration(USER, "third")) === null);
  check("a leased run while someone else holds it is skipped", (await runLeasedRecalibration(USER)).status === "skipped");
  await db.execute(sql`update closeness_cohorts set recalc_lease_until = now() - interval '1 minute' where user_id = ${USER}`);
  const takeover = await runLeasedRecalibration(USER);
  check("an expired lease is taken over", takeover.status === "ran", JSON.stringify(takeover));

  console.log("\nscheduled, outside a request");
  await markCohortDirty(USER);
  scheduleRecalibration(USER);
  scheduleRecalibration(USER); // a burst of reads queues one
  await settleDeferredCohortWork();
  check("a scheduled recalibration runs and clears the cohort", (await dirty()) === null);

  await db.delete(interactions).where(eq(interactions.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));
  await db.delete(closenessCohorts).where(eq(closenessCohorts.userId, USER));
});
