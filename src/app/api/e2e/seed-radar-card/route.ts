import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { contacts, recommendations } from "@/db/schema";
import { sameOriginGuard } from "@/lib/api/same-origin";
import { requireUserId } from "@/lib/auth";
import type { RadarDraft } from "@/lib/radar/types";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

/**
 * E2E ONLY (see seed-capture-job). Replaces one of the caller's contacts' Radar cards with a
 * card for `reason`, carrying `draft` as if written overnight. A 404 unless `ORBIT_E2E_SEED=1`.
 */
export async function POST(request: Request) {
  // eslint-disable-next-line no-restricted-syntax -- test-only switch, deliberately outside env.ts
  if (process.env.ORBIT_E2E_SEED !== "1" || process.env.VERCEL_ENV) return new NextResponse(null, { status: 404 });
  const refused = sameOriginGuard(request);
  if (refused) return refused;
  const { contactId, reason, draft } = (await request.json()) as {
    contactId: string;
    reason: { code: string; label: string };
    draft?: Pick<RadarDraft, "channel" | "body" | "subject" | "voice">;
  };
  const userId = await requireUserId();
  const db = await getDb();
  const [own] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.userId, userId)));
  if (!own) return new NextResponse(null, { status: 404 });
  await db.delete(recommendations).where(and(eq(recommendations.contactId, contactId), eq(recommendations.userId, userId)));
  const [row] = await db
    .insert(recommendations)
    .values({
      userId,
      contactId,
      kind: "reach_out",
      score: 90,
      bucket: "today",
      reasons: [{ ...reason, points: 60 }],
      inputsHash: "e2e",
      draft: draft ? { ...draft, inputsHash: "e2e", generatedAt: new Date().toISOString() } : null,
      expiresAt: new Date(Date.now() + 7 * 86_400_000),
    })
    .returning();
  return NextResponse.json({ id: row.id });
}
