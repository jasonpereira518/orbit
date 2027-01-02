import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { userSettings } from "@/db/schema";
import { sameOriginGuard } from "@/lib/api/same-origin";
import { requireUserId } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

/**
 * E2E ONLY (see seed-capture-job). `ready: true` unlocks Radar for the caller without the notes
 * it takes; `ready: false` puts it back to never unlocked and never turned on. A 404 unless
 * `ORBIT_E2E_SEED=1`.
 */
export async function POST(request: Request) {
  // eslint-disable-next-line no-restricted-syntax -- test-only switch, deliberately outside env.ts
  if (process.env.ORBIT_E2E_SEED !== "1" || process.env.VERCEL_ENV) return new NextResponse(null, { status: 404 });
  const refused = sameOriginGuard(request);
  if (refused) return refused;
  const { ready } = (await request.json()) as { ready: boolean };
  const userId = await requireUserId();
  const db = await getDb();
  await db
    .update(userSettings)
    .set(ready ? { radarReadyAt: new Date() } : { radarReadyAt: null, radarEnabledAt: null, radarOpenedAt: null })
    .where(eq(userSettings.userId, userId));
  return NextResponse.json({ ok: true });
}
