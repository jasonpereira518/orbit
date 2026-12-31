"use server";

import { getBrightDataConfig } from "@/lib/brightdata";
import { kickRelationshipRun } from "@/lib/relationship-engine/runner";
import { and, eq, isNull, or } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { revalidatePathIfRequestScoped } from "@/lib/reminder-paths";
import { getDb } from "@/db";
import { clearMemoryChunkVectors } from "@/lib/memory-chunks";
import {
  contactEmbeddings,
  userSettings,
} from "@/db/schema";
import { requireUserId } from "@/lib/auth";
import { normalizeSenderBio } from "@/lib/sender-profile";
import { setCity } from "@/lib/career-profile-server";
import { ensureUserSettings } from "@/lib/user-settings";
import { encrypt } from "@/lib/crypto";
import { loadOwnWritingInstructions, saveWritingInstructionsFor } from "@/lib/writing-instructions-store";
import { STYLE_PROFILE_MAX, buildStyleProfile, settleStyleProfile, type StyleProfileResult } from "@/lib/writing-style-profile";
import { pickExamples } from "@/lib/draft-examples-store";
import { voiceOn } from "@/lib/own-words-store";
import { USED_TEXT_MAX } from "@/lib/compose-text";
import { recordDraftEdit } from "@/lib/draft-edits";
import { parseInput } from "@/lib/action";
import { UserFacingError } from "@/lib/errors";
import { reportAndContinue, reportUnlessQuiet } from "@/lib/report-error";
import {
  aiSettingsInputSchema,
  outreachSettingsInputSchema,
  socialLinksInputSchema,
  themePreferenceSchema,
} from "@/lib/settings-input";
import { z } from "zod";
import { deferEditLearning } from "@/lib/style-profile-defer";
import { EDIT_LESSONS_MAX } from "@/lib/writing-instructions";
import { draftEdits } from "@/db/schema";
import { sanitizeWritingInstructions } from "@/lib/writing-instructions";
import { RATE_LIMITS, consumeBucket } from "@/lib/rate-limit";
import { saveChatAutoApplyFor } from "@/lib/chat-auto-apply";
import { loadEmailSettings, saveDefaultSendProvider, saveEmailSignature } from "@/lib/email/settings";
import { getSendCapability, type SendCapability } from "@/lib/email/sender";
import { requireUserForSurface } from "@/lib/plan-guards";
import {
  DATA_CATEGORY_IDS,
  deletionOutcome,
  getDataFootprint,
  purgeUserData,
  type DataCategory,
} from "@/lib/user-data";
import { getEntitlements } from "@/lib/entitlements";
import { getEffectivePlanConfig } from "@/lib/plans/plan-rules";
import { userHasApolloKey } from "@/lib/apollo";
import { contactUsageForUser } from "@/lib/contact-writes";
import {
  resolveThemePreference,
  type ThemePreference,
} from "@/lib/theme";
import {
  AI_PROVIDERS,
  resolveAiModel,
  resolveAiProvider,
  type AiProvider,
} from "@/lib/ai";
import { checkAiKey, checkDecisionKey, keyCheckOutcome } from "@/lib/ai-key-check";
import { getAiAccessStatus, jevSwitchedOff, managedKeysConfigured } from "@/lib/ai-access";
import { demoAccountReason } from "@/lib/demo-account";
import { normalizeSocialLinks } from "@/lib/safe-links";
import {
  applyAiKeyChange,
  clearedKeyPatch, clearMovesEmbeddings,
  managedEligibilityFor,
  trackAiKeyAdded,
} from "@/lib/ai-settings-write";
import { track } from "@/lib/product-events";

export async function getSettings() {
  const userId = await requireUserId();
  // The row `requireUserId()` just loaded (request-cached), not a second read of it. That
  // read sat in sequence in front of everything below, so it was a full round trip on
  // every page that shows a settings-dependent notice (chat, capture, settings, a contact).
  // Safe because no action writes settings and then calls this in the same request.
  const settings = await ensureUserSettings(userId);

  const provider = resolveAiProvider(settings?.aiProvider);
  // Run alongside entitlements rather than after: neither depends on the other. The Apollo
  // check is handed the row loaded above, so it neither re-reads user_settings nor
  // re-derives entitlements from a second copy of it. (The AI half deliberately re-reads.)
  const [entitlements, hasApolloKey, ai] = await Promise.all([
    getEntitlements(userId),
    userHasApolloKey(userId, settings),
    getAiAccessStatus(userId),
  ]);
  // Mirrors the two runtime resolvers so this card states what would actually be used:
  // `sending` follows the env fallback in `getOutreachSendConfig`, `enrichment` follows
  // the one in `getApolloApiKey`. They diverge on Lifetime, so they cannot share a flag.
  const hostedSending = entitlements.canUseHostedSending;
  const hostedEnrichment = entitlements.canUseHostedEnrichment;

  return {
    aiProvider: provider,
    aiModel: resolveAiModel(provider, settings?.aiModel),
    /**
     * The model this account was moved off when a default changed under it. Settings says
     * so once, and offers the old model back; saving anything clears it.
     */
    aiModelMigratedFrom: settings?.aiModelMigratedFrom ?? null,
    theme: resolveThemePreference(settings?.theme),
    keys: {
      gemini: Boolean(settings?.geminiApiKeyEncrypted),
      openai: Boolean(settings?.openaiApiKeyEncrypted),
      anthropic: Boolean(settings?.anthropicApiKeyEncrypted),
    },
    /**
     * The optional decision model (TypeSafe's Jev) behind the recruiter scan's filters and
     * the chat rerank. Presence only; `switchedOff` is the `ORBIT_JEV=off` kill switch.
     */
    decisionModel: {
      keySaved: Boolean(settings?.typesafeApiKeyEncrypted),
      switchedOff: jevSwitchedOff(),
    },
    /**
     * The AI gate's view of this account — plan-aware, allowance-aware. Everything that says
     * "add your key" or "Orbit covers AI" renders from this, never from key presence alone.
     */
    ai,
    // Whether an Apollo key is configured, via the same resolver the Apollo calls use.
    hasApolloKey,
    /**
     * Whether the hourly sweep keeps contacts' work history current with web searches on
     * this account's AI key. On unless switched off; see the column in schema.ts.
     */
    workHistoryAutoEnabled: (settings?.workHistoryAutoEnabled ?? 1) !== 0,
    /**
     * Whether Orbit's AI reads the messages a person imports (LinkedIn messages and the
     * LinkedIn export's notes, WhatsApp and iMessage chats) to keep each contact's summary,
     * open threads and follow-ups current: the relationship engine. On unless switched off;
     * `user_settings.relationship_engine_enabled`.
     */
    messageReadingEnabled: (settings?.relationshipEngineEnabled ?? 1) !== 0,
    /** Email insights (opt-in). Off unless switched on; see `user_settings.email_intel_enabled`. */
    emailIntelEnabled: (settings?.emailIntelEnabled ?? 0) !== 0,
    /** Whether chat may apply its small, reversible changes itself. Off unless switched on. */
    chatAutoApply: (settings?.chatAutoApply ?? 0) !== 0,
    /** Radar's Monday email. On unless switched off (Settings, or its one-click link). */
    radarDigestEnabled: (settings?.radarDigestEnabled ?? 1) !== 0,
    /**
     * Whether AI features will run — NOT whether a key is saved. A Lifetime account on
     * Orbit's managed key is `true` with no key at all; a Lifetime account that has used its
     * month's allowance is `false` even with none missing. The name predates plans; ~20
     * components read it to decide between the feature and the "add your key" notice, and
     * that is exactly the question `ai.ready` answers.
     */
    hasApiKey: ai.ready,
    providers: AI_PROVIDERS.map((p) => ({
      id: p.id,
      label: p.label,
      hasPersonalKey:
        p.id === "gemini"
          ? Boolean(settings?.geminiApiKeyEncrypted)
          : p.id === "openai"
            ? Boolean(settings?.openaiApiKeyEncrypted)
            : p.id === "anthropic"
              ? Boolean(settings?.anthropicApiKeyEncrypted)
              : Boolean(settings?.openrouterApiKeyEncrypted),
      /** Orbit holds a managed key for this provider AND this account may use it. */
      managedAvailable: Boolean(ai.eligibility) && managedKeysConfigured()[p.id],
      /** Clearing this key moves search to another provider, which drops and rebuilds its index. */
      clearResetsSearch: clearMovesEmbeddings(p.id, settings, ai.eligibility),
    })),
    // Mirrors the plan gate in `getOutreachSendConfig` / `getApolloApiKey`: Orbit's shared
    // keys only count as configured when the plan actually permits hosted sends, so the
    // UI never reports a capability the send path will refuse.
    outreach: {
      apollo:
        Boolean(settings?.apolloApiKeyEncrypted) ||
        (hostedEnrichment && Boolean(process.env.APOLLO_API_KEY)),
      brightdata:
        Boolean(settings?.brightDataApiKeyEncrypted) || getBrightDataConfig().isConfigured,
      brightDataZone: settings?.brightDataZone || getBrightDataConfig().zone,
      resend:
        Boolean(settings?.resendApiKeyEncrypted) ||
        (hostedSending && Boolean(process.env.RESEND_API_KEY)),
      twilio:
        (Boolean(settings?.twilioAccountSidEncrypted) ||
          (hostedSending && Boolean(process.env.TWILIO_ACCOUNT_SID))) &&
        (Boolean(settings?.twilioAuthTokenEncrypted) ||
          (hostedSending && Boolean(process.env.TWILIO_AUTH_TOKEN))) &&
        Boolean(
          settings?.twilioFromNumber ||
            (hostedSending ? process.env.TWILIO_FROM_NUMBER : null)
        ),
      twilioFromNumber:
        settings?.twilioFromNumber ||
        (hostedSending ? process.env.TWILIO_FROM_NUMBER : null) ||
        null,
    },
    plan: {
      plan: entitlements.plan,
      source: entitlements.source,
      contactLimit: entitlements.contactLimit,
      canUseOutreach: entitlements.canUseOutreach,
      canUseHostedSending: entitlements.canUseHostedSending,
      canUseHostedEnrichment: entitlements.canUseHostedEnrichment,
      canUseRecruiters: entitlements.canUseRecruiters,
      canUseSync: entitlements.canUseSync,
      canUseExtension: entitlements.canUseExtension,
    },
    senderBio: settings?.senderBio || "",
    /** What the LinkedIn export imports wrote about the user; null when nothing was imported. */
    careerProfile: settings?.careerProfile ?? null,
    socialLinks: {
      linkedin: settings?.socialLinks?.linkedin || "",
      twitter: settings?.socialLinks?.twitter || "",
      github: settings?.socialLinks?.github || "",
      website: settings?.socialLinks?.website || "",
    },
    /** Null until the account has recorded a choice — see the column in schema.ts. */
    desktopNotificationsEnabled: settings?.desktopNotificationsEnabled ?? null,
  };
}

/**
 * Save how the user describes themselves. Fed to every message Orbit drafts for them.
 *
 * Normalizing on the way in rather than at each read site: this is pasted straight into
 * prompts, where an embedded newline ends the block and turns the remainder into what looks
 * like a fresh instruction.
 */
export async function saveSenderBio(bio: string) {
  const userId = await requireUserId();
  const db = await getDb();
  const senderBio = normalizeSenderBio(bio);

  await db
    .insert(userSettings)
    .values({ userId, senderBio })
    .onConflictDoUpdate({
      target: userSettings.userId,
      set: { senderBio, updatedAt: new Date() },
    });

  revalidatePath("/settings");
  return { senderBio: senderBio ?? "" };
}

/**
 * The city Radar looks for events in. Stored as `career_profile.city`, apart from the
 * `profile.location` an import writes, so removing imported details never clears it.
 */
export async function saveCity(input: string) {
  const userId = await requireUserId();
  const city = await setCity(userId, input);
  revalidatePath("/settings");
  return { city: city ?? "" };
}

export async function saveThemePreference(theme: ThemePreference) {
  const userId = await requireUserId();
  const parsed = parseInput(themePreferenceSchema, theme, "settings.save-theme-preference");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  theme = parsed.value;
  const db = await getDb();

  await db
    .insert(userSettings)
    .values({ userId, theme })
    .onConflictDoUpdate({
      target: userSettings.userId,
      set: { theme, updatedAt: new Date() },
    });
}

/** The "Let chat make small changes for you" switch on the AI settings page. */
export async function saveChatAutoApply(enabled: boolean) {
  const userId = await requireUserId();
  await saveChatAutoApplyFor(userId, enabled);
}

/**
 * The "Read imported messages" switch on the AI settings page (the relationship engine, see
 * `messageReadingEnabled` above). Off stops the relationship engine (the runner, the hourly sweep
 * and the origin pass) and style examples from imported messages. Search indexing, the LinkedIn
 * timeline reader, the contact brief and drafts do not check it. Messages stay on the timelines and
 * what was already learned stays. Turned back on, the engine catches up on what arrived meanwhile.
 */
export async function saveMessageReadingEnabled(enabled: boolean) {
  const userId = await requireUserId();
  const on = enabled === true;
  const db = await getDb();
  await db
    .insert(userSettings)
    .values({ userId, relationshipEngineEnabled: on ? 1 : 0 })
    .onConflictDoUpdate({
      target: userSettings.userId,
      set: { relationshipEngineEnabled: on ? 1 : 0, updatedAt: new Date() },
    });
  // After the response, so the switch never waits on the run route. Outside a request (a
  // script) there is nobody waiting, so it runs inline.
  if (on) {
    try {
      after(() => kickRelationshipRun(userId));
    } catch {
      await kickRelationshipRun(userId);
    }
  }
}

/** The "Keep work history current" switch on the AI settings page. */
export async function saveWorkHistoryAutoEnabled(enabled: boolean) {
  const userId = await requireUserId();
  const db = await getDb();
  const value = enabled ? 1 : 0;
  await db
    .insert(userSettings)
    .values({ userId, workHistoryAutoEnabled: value })
    .onConflictDoUpdate({
      target: userSettings.userId,
      set: { workHistoryAutoEnabled: value, updatedAt: new Date() },
    });
}

export async function saveAiSettings(input: {
  provider: AiProvider;
  model?: string;
  apiKey?: string;
}) {
  const userId = await requireUserId();
  const parsed = parseInput(aiSettingsInputSchema, input, "settings.save-ai-settings");
  if (!parsed.ok) return parsed;
  input = parsed.value;

  const provider = resolveAiProvider(input.provider);
  // Only a NEWLY entered key is checked; saving a model change with the key left blank
  // costs no provider call.
  const newKey = input.apiKey?.trim() || null;
  let keyNote: string | null = null;
  if (newKey) {
    const verdict = await checkAiKey(provider, newKey);
    const outcome = keyCheckOutcome(verdict, provider);
    // Returned, not thrown: a thrown message is a digest in production.
    if (!outcome.save) {
      // The verdict is a closed word ("rejected" | "malformed"), never the key or the provider's text.
      track("ai_key_check_failed", { provider, error_kind: verdict }, { userId });
      return { ok: false as const, error: outcome.error };
    }
    keyNote = outcome.note;
  }
  const encrypted = newKey ? encrypt(newKey) : null;

  const { embeddingReset } = await applyAiKeyChange({
    userId,
    provider,
    model: input.model,
    encryptedKey: encrypted,
  });

  // A run parked in waiting_key resumes as soon as AI can run again.
  // Lazy: every page that reads settings imports this file, and the engine is only needed here.
  if (newKey) after(async () => (await import("@/lib/relationship-engine/runner")).kickRelationshipRun(userId));

  revalidatePath("/settings");
  revalidatePath("/chat");
  return {
    ok: true as const,
    embeddingReset,
    keyNote,
  };
}

export async function clearApiKey(provider?: AiProvider) {
  const userId = await requireUserId();
  const db = await getDb();
  const existing = await db.query.userSettings.findFirst({
    where: eq(userSettings.userId, userId),
  });
  const active = resolveAiProvider(provider || existing?.aiProvider);

  const patch = clearedKeyPatch(active);

  await db
    .update(userSettings)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(userSettings.userId, userId));

  // Clearing a key can move embeddings to another provider — an Anthropic account falls
  // back from OpenAI to Gemini. Vectors from two providers cannot be compared, so stale ones
  // go, by the same rule `saveAiSettings` applies when a save changes the backend.
  let embeddingReset = false;
  if (existing) {
    // Eligibility matters: on Lifetime, clearing a key can move search onto Orbit's managed key.
    embeddingReset = clearMovesEmbeddings(active, existing, await managedEligibilityFor(userId));
    if (embeddingReset) {
      await db.delete(contactEmbeddings).where(eq(contactEmbeddings.userId, userId));
      await clearMemoryChunkVectors(userId);
    }
  }

  revalidatePathIfRequestScoped("/settings");
  return { ok: true as const, embeddingReset };
}

/**
 * The user's standing notes on how answers and drafts should read — the second box in the
 * chat Context sheet. Applied to chat and to the draft-writing features by the callers that
 * own those requests; nothing here decides where it applies. See `writing-instructions.ts`.
 */
export async function getWritingInstructions() {
  const userId = await requireUserId();
  const db = await getDb();
  const [examples, examplesOn, text, row] = await Promise.all([
    // Also while they have it off, for what "Turn on" gives them back.
    pickExamples(userId, {}, { evenIfOff: true }).catch(reportAndContinue<unknown[]>({ where: "settings.examples", userId }, [])),
    voiceOn(userId),
    loadOwnWritingInstructions(userId),
    db.query.userSettings.findFirst({
      where: eq(userSettings.userId, userId),
      columns: { writingStyleProfile: true, writingEditLessons: true },
    }),
  ]);
  // null = not learned yet, "" = turned off, text = what drafts are told.
  return {
    text,
    styleProfile: row?.writingStyleProfile ?? null,
    editLessons: row?.writingEditLessons ?? null,
    hasExamples: examples.length > 0,
    examplesOn,
  };
}

const draftOutcomeInput = z.object({
  surface: z.enum(["chat", "compose", "follow_up", "outreach"]),
  kind: z.enum(["email", "linkedin", "other"]),
  aiText: z.string().max(USED_TEXT_MAX).nullable(),
  finalText: z.string().max(USED_TEXT_MAX),
}).strict();

/**
 * A drafted message was sent or copied: keep Orbit's draft next to what the user used, so the
 * changes they keep making are learned (`@/lib/draft-edits`), and remember it as not their own
 * words unless they rewrote it. `aiText` null: Orbit's or handed-in text with no draft to
 * compare it with, so it is only remembered. Called from the client at the
 * moment of use; both texts are the user's own data and capped server-side. Never throws: a
 * failed record must not get in the way of the send it follows.
 */
export async function recordDraftOutcome(input: z.input<typeof draftOutcomeInput>) {
  try {
    const userId = await requireUserId();
    const parsed = parseInput(draftOutcomeInput, input, "settings.recordDraftOutcome");
    if (!parsed.ok) return parsed;
    const due = await recordDraftEdit(userId, parsed.value);
    if (due) deferEditLearning(userId);
    return { ok: true as const };
  } catch {
    return { ok: false as const, error: "Not recorded" };
  }
}

/**
 * The person's edit of the rules learned from their edits. Empty turns learning off: the rules
 * are cleared, the kept drafts are deleted, and nothing is recorded again until they turn it back
 * on (`null`, "Turn on").
 */
export async function saveEditLessons(text: string | null) {
  const userId = await requireUserId();
  if (text !== null && typeof text !== "string") throw new Error("Invalid edit lessons");
  const cleaned = text === null ? null : (sanitizeWritingInstructions(text) ?? "");
  const stored = cleaned === null ? null : Array.from(cleaned).slice(0, EDIT_LESSONS_MAX).join("");
  const db = await getDb();
  await db
    .insert(userSettings)
    .values({ userId, writingEditLessons: stored, writingEditLessonsUpdatedAt: new Date() })
    .onConflictDoUpdate({
      target: userSettings.userId,
      set: { writingEditLessons: stored, writingEditLessonsUpdatedAt: new Date() },
    });
  if (stored === "") await db.delete(draftEdits).where(eq(draftEdits.userId, userId));
  return { ok: true as const, editLessons: stored };
}

/**
 * Re-read the user's sent mail and rewrite the learned style (`@/lib/writing-style-profile`).
 * Also how a cleared profile is turned back on while `feature.voice-examples` is off. One model
 * call, so it spends a `draft` unit.
 *
 * Claimed whatever the column holds, since they pressed the button. What they change after that
 * stays, and comes back as `changed`.
 */
export async function refreshStyleProfile(): Promise<StyleProfileResult> {
  const userId = await requireUserId();
  await consumeBucket("draft", userId, RATE_LIMITS.draft);
  const db = await getDb();
  const before = await db.query.userSettings.findFirst({
    where: eq(userSettings.userId, userId),
    columns: { writingStyleProfileUpdatedAt: true },
  });
  const claimed = new Date();
  await db.update(userSettings).set({ writingStyleProfileUpdatedAt: claimed }).where(eq(userSettings.userId, userId));
  try {
    return await buildStyleProfile(userId, claimed);
  } catch (err) {
    // The old time goes back, or a Refresh that failed would put off the next rebuild.
    const changed = await settleStyleProfile(userId, claimed, { writingStyleProfileUpdatedAt: before?.writingStyleProfileUpdatedAt ?? null });
    if (changed) return changed;
    throw err;
  }
}

/**
 * Turn their style back on. Cleared first, which alone lets drafts follow their past messages
 * again: that needs no mailbox, no model and no `draft` unit, so it stands whatever becomes of the
 * description. Returned, not thrown, or a refusal would read as "still off".
 *
 * `already_on`: the screen was older than the text there is now, which stays and is handed back.
 */
export async function turnOnStyle(): Promise<StyleProfileResult | { status: "already_on"; profile: string }> {
  const userId = await requireUserId();
  const at = new Date();
  const db = await getDb();
  const [cleared] = await db
    .update(userSettings)
    .set({ writingStyleProfile: null, writingStyleProfileUpdatedAt: at })
    .where(and(eq(userSettings.userId, userId), or(eq(userSettings.writingStyleProfile, ""), isNull(userSettings.writingStyleProfile))))
    .returning();
  if (!cleared) {
    const row = await db.query.userSettings.findFirst({ where: eq(userSettings.userId, userId), columns: { writingStyleProfile: true } });
    if (row?.writingStyleProfile) return { status: "already_on", profile: row.writingStyleProfile };
  }
  try {
    await consumeBucket("draft", userId, RATE_LIMITS.draft);
    return await buildStyleProfile(userId, at);
  } catch (err) {
    reportUnlessQuiet(err, { where: "settings.turn-on-style", userId });
    // Not a try that found too little mail: the next draft makes it, not one a week from now.
    return (await settleStyleProfile(userId, at, { writingStyleProfileUpdatedAt: null })) ?? { status: "failed" };
  }
}

/**
 * The person's edit of the learned style: from then on it is their text (a refresh replaces
 * it). Empty clears it, and a cleared profile is never rebuilt on its own.
 */
export async function saveStyleProfile(text: string) {
  const userId = await requireUserId();
  if (typeof text !== "string") throw new Error("Invalid style profile");
  const cleaned = sanitizeWritingInstructions(text);
  const stored = cleaned ? Array.from(cleaned).slice(0, STYLE_PROFILE_MAX).join("") : "";
  const db = await getDb();
  await db
    .insert(userSettings)
    .values({ userId, writingStyleProfile: stored, writingStyleProfileUpdatedAt: new Date(), writingStyleProfileAuto: false })
    .onConflictDoUpdate({
      target: userSettings.userId,
      set: { writingStyleProfile: stored, writingStyleProfileUpdatedAt: new Date(), writingStyleProfileAuto: false },
    });
  return { ok: true as const, styleProfile: stored };
}

/** Saves the notes, or clears them for empty/whitespace-only text. Returns what was stored. */
export async function saveWritingInstructions(text: string) {
  const userId = await requireUserId();
  if (typeof text !== "string") throw new Error("Invalid writing instructions");
  const stored = await saveWritingInstructionsFor(userId, text);
  return { ok: true as const, text: stored };
}

/** The Email settings section: signature, and the mailbox Orbit sends from. */
export async function getEmailSettings(): Promise<{ signature: string | null; capability: SendCapability }> {
  const userId = await requireUserForSurface("settings.email");
  const [{ signature }, capability] = await Promise.all([loadEmailSettings(userId), getSendCapability(userId)]);
  return { signature, capability };
}

/** Which connected mailbox sends by default when more than one can. Null = automatic. */
export async function saveDefaultSendProviderAction(provider: "gmail" | "outlook" | null): Promise<SendCapability> {
  const userId = await requireUserForSurface("settings.email");
  await saveDefaultSendProvider(userId, provider === "gmail" || provider === "outlook" ? provider : null);
  return getSendCapability(userId);
}

export async function saveEmailSignatureAction(text: string): Promise<{ ok: true; signature: string | null }> {
  const userId = await requireUserForSurface("settings.email");
  if (typeof text !== "string") throw new Error("Invalid signature");
  return { ok: true, signature: await saveEmailSignature(userId, text) };
}

/**
 * The decision model's key (TypeSafe's Jev). Its own action, not a branch of
 * `saveAiSettings`: TypeSafe is not a chat provider, so saving it changes no provider, no
 * model and no embedding space — it only lets the steps in `src/lib/decisions/` run.
 */
export async function saveDecisionKey(apiKey: string) {
  const userId = await requireUserId();
  const key = apiKey.trim();
  if (!key) return { ok: false as const, error: "Paste a TypeSafe key first" };

  const verdict = await checkDecisionKey(key);
  const outcome = keyCheckOutcome(verdict, "typesafe");
  // Returned, not thrown: a thrown message is a digest in production.
  if (!outcome.save) {
    track("ai_key_check_failed", { provider: "typesafe", error_kind: verdict }, { userId });
    return { ok: false as const, error: outcome.error };
  }

  const encrypted = encrypt(key);
  const db = await getDb();
  const before = await db.query.userSettings.findFirst({
    where: eq(userSettings.userId, userId),
    columns: { typesafeApiKeyEncrypted: true, createdAt: true },
  });
  await db
    .insert(userSettings)
    .values({ userId, typesafeApiKeyEncrypted: encrypted })
    .onConflictDoUpdate({
      target: userSettings.userId,
      set: { typesafeApiKeyEncrypted: encrypted, updatedAt: new Date() },
    });

  // The decision key is a personal key too (`ai_key_added`, provider "typesafe"), but it does not
  // make chat AI ready, so it does not stamp `user_settings.ai_key_added_at`.
  if (!before?.typesafeApiKeyEncrypted) {
    await trackAiKeyAdded(userId, "typesafe", before?.createdAt ?? new Date());
  }

  revalidatePath("/settings");
  return { ok: true as const, keyNote: outcome.note };
}

export async function clearDecisionKey() {
  const userId = await requireUserId();
  const db = await getDb();
  await db
    .update(userSettings)
    .set({ typesafeApiKeyEncrypted: null, updatedAt: new Date() })
    .where(eq(userSettings.userId, userId));
  revalidatePathIfRequestScoped("/settings");
  return { ok: true as const };
}

export async function saveOutreachSettings(input: {
  apolloApiKey?: string;
  brightDataApiKey?: string;
  brightDataZone?: string;
  resendApiKey?: string;
  twilioAccountSid?: string;
  twilioAuthToken?: string;
  twilioFromNumber?: string;
}) {
  const userId = await requireUserId();
  const parsed = parseInput(outreachSettingsInputSchema, input, "settings.save-outreach-settings");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  input = parsed.value;
  const db = await getDb();
  const existing = await db.query.userSettings.findFirst({
    where: eq(userSettings.userId, userId),
  });

  const patch = {
    apolloApiKeyEncrypted: input.apolloApiKey?.trim()
      ? encrypt(input.apolloApiKey.trim())
      : (existing?.apolloApiKeyEncrypted ?? null),
    brightDataApiKeyEncrypted: input.brightDataApiKey?.trim()
      ? encrypt(input.brightDataApiKey.trim())
      : (existing?.brightDataApiKeyEncrypted ?? null),
    brightDataZone: input.brightDataZone?.trim() || (existing?.brightDataZone ?? null),
    resendApiKeyEncrypted: input.resendApiKey?.trim()
      ? encrypt(input.resendApiKey.trim())
      : (existing?.resendApiKeyEncrypted ?? null),
    twilioAccountSidEncrypted: input.twilioAccountSid?.trim()
      ? encrypt(input.twilioAccountSid.trim())
      : (existing?.twilioAccountSidEncrypted ?? null),
    twilioAuthTokenEncrypted: input.twilioAuthToken?.trim()
      ? encrypt(input.twilioAuthToken.trim())
      : (existing?.twilioAuthTokenEncrypted ?? null),
    twilioFromNumber: input.twilioFromNumber?.trim()
      ? input.twilioFromNumber.trim()
      : (existing?.twilioFromNumber ?? null),
    updatedAt: new Date(),
  };

  if (existing) {
    await db
      .update(userSettings)
      .set(patch)
      .where(eq(userSettings.userId, userId));
  } else {
    await db.insert(userSettings).values({ userId, ...patch });
  }

  revalidatePath("/settings");
  revalidatePath("/outreach");
  return { ok: true };
}

export async function saveSocialLinks(input: {
  linkedin?: string;
  twitter?: string;
  github?: string;
  website?: string;
}) {
  const userId = await requireUserId();
  const parsed = parseInput(socialLinksInputSchema, input, "settings.save-social-links");
  if (!parsed.ok) return parsed;
  // Checked here, not only in the field: the stored value becomes a link on the sun's
  // inspect panel, and a Server Action is reachable without this form.
  const normalized = normalizeSocialLinks(parsed.value);
  if (!normalized.ok) return normalized;
  const socialLinks = normalized.links;
  const db = await getDb();

  await db
    .insert(userSettings)
    .values({ userId, socialLinks })
    .onConflictDoUpdate({
      target: userSettings.userId,
      set: { socialLinks, updatedAt: new Date() },
    });

  revalidatePath("/settings");
  revalidatePath("/graph");
  return { ok: true as const, links: socialLinks };
}


/** Row counts per category, for the delete dialog. */
export async function getDeletableDataFootprint() {
  const userId = await requireUserId();
  return getDataFootprint(userId);
}

/**
 * Delete the chosen categories of the caller's own data.
 *
 * `categories` is validated against `DATA_CATEGORY_IDS` rather than trusted: this is a
 * server action, so its argument is a request body, and an unrecognised id must not silently
 * widen or narrow a destructive call. An empty selection is a no-op, not a full purge —
 * the failure mode of getting that backwards is unrecoverable.
 */
export async function deleteAllData(categories?: readonly DataCategory[]) {
  const userId = await requireUserId();

  let only: DataCategory[] | undefined;
  if (categories) {
    only = categories.filter((c): c is DataCategory =>
      (DATA_CATEGORY_IDS as string[]).includes(c)
    );
    if (only.length === 0) return { deleted: [] as DataCategory[], pending: [] as DataCategory[] };
  }

  const result = await deletionOutcome(() => purgeUserData(userId, only ? { only } : {}));

  revalidatePath("/");
  revalidatePath("/contacts");
  revalidatePath("/settings");
  revalidatePath("/outreach");

  return result;
}

/** Everything the settings billing card needs, in one round trip. */
export async function getPlanOverview() {
  const userId = await requireUserId();
  const [entitlements, usage, planConfig] = await Promise.all([
    getEntitlements(userId),
    contactUsageForUser(userId),
    getEffectivePlanConfig(),
  ]);

  // `planConfig`: the effective plan table, so plan copy follows an admin's plan rules.
  return { entitlements, usage, demoAccount: demoAccountReason(userId), planConfig };
}


