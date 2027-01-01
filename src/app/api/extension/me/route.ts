import { and, count, eq, isNotNull, lte } from "drizzle-orm";
import { getDb } from "@/db";
import { contacts } from "@/db/schema";
import { getAiCapability } from "@/lib/ai";
import { userHasApolloKey } from "@/lib/apollo";
import { getCurrentUserProfile } from "@/lib/auth";
import type { MeResponse } from "@/lib/extension/contract";
import { EXTENSION_CONTRACT_VERSION } from "@/lib/extension/contract";
import { extensionRoute, preflight, SERVER_ERROR_WORDS } from "@/lib/extension/http";
import { resolvePlan } from "@/lib/entitlements";
import { PLAN_LABELS } from "@/lib/plans/plan-config";

export const dynamic = "force-dynamic";

/**
 * Session probe and capability report. The extension calls this on open, both
 * to confirm it is still signed in and to learn whether AI features are
 * available — `hasAiKey: false` is a normal state that switches the popup to
 * heuristic starters, not an error.
 */
export const GET = extensionRoute<undefined, MeResponse>({
  shown: SERVER_ERROR_WORDS,
  handler: async ({ userId, settings }) => {
    const db = await getDb();
    const now = new Date();

    const [profile, ai, hasApolloKey, [contactRow], [dueRow]] =
      await Promise.all([
        getCurrentUserProfile(),
        getAiCapability(userId),
        // The row authentication already read: without it this is two more sequential
        // reads (the row, then entitlements re-reading it), since `cache()` does nothing here.
        userHasApolloKey(userId, settings),
        db
          .select({ value: count() })
          .from(contacts)
          .where(eq(contacts.userId, userId)),
        // A targeted count — getDashboardData would do far more work than a
        // badge number justifies.
        db
          .select({ value: count() })
          .from(contacts)
          .where(
            and(
              eq(contacts.userId, userId),
              isNotNull(contacts.nextFollowUpAt),
              lte(contacts.nextFollowUpAt, now)
            )
          ),
      ]);

    return {
      contractVersion: EXTENSION_CONTRACT_VERSION,
      user: {
        name: profile?.name ?? null,
        email: profile?.email ?? null,
        imageUrl: profile?.imageUrl ?? null,
      },
      capabilities: {
        hasAiKey: ai.hasKey,
        hasApolloKey,
        aiProvider: ai.provider,
        // From the row authentication already read: no extra query.
        radarCaptureLinkedinActivity: settings.radarCaptureLinkedinActivity === 1,
      },
      stats: {
        contactCount: contactRow?.value ?? 0,
        dueFollowUpCount: dueRow?.value ?? 0,
      },
      plan: (() => {
        // Resolved from the row authentication already read: no extra query.
        const { plan } = resolvePlan(settings);
        return { id: plan, label: PLAN_LABELS[plan], paid: plan !== "free" };
      })(),
    };
  },
});

export const OPTIONS = preflight;
