"use server";
import { revalidatePath } from "next/cache";
import { requireAdminUserId } from "@/lib/admin";
import {
  setVoiceEnabled,
  setVoiceConfig,
  getVoiceSettings,
} from "@/lib/voice/settings";
import { voiceCredentials } from "@/lib/voice/providers";
import {
  deepgramVoicePreviewSchema,
  elevenVoicePreviewSchema,
  voiceConfigSchema,
  voiceProviderSchema,
} from "@/lib/voice/config";
import { parseInput } from "@/lib/action";
import { UserFacingError } from "@/lib/errors";
import { deepgramConfigured, speakSample } from "@/lib/deepgram";
import { elevenVoicePreview, listElevenVoices, type ElevenVoice } from "@/lib/voice/providers/elevenlabs";
import { voiceConfigured } from "@/lib/voice/settings";
import { consumeBucket } from "@/lib/rate-limit";
import { recordAdminAction } from "@/lib/admin-audit";
function refresh() {
  revalidatePath("/admin/product/chat");
  revalidatePath("/chat");
}
export async function setOrbitVoiceEnabled(enabled: boolean) {
  const adminUserId = await requireAdminUserId();
  if (typeof enabled !== "boolean") throw new Error("Choose on or off");
  await setVoiceEnabled(adminUserId, enabled);
  refresh();
}
export async function saveOrbitVoiceConfig(input: unknown) {
  const adminUserId = await requireAdminUserId();
  // Strict and closed-set already; checked here so a malformed POST gets the generic refusal
  // instead of a raw ZodError from inside `setVoiceConfig`, before any read or audit write.
  const parsed = parseInput(voiceConfigSchema, input, "voice-admin.saveOrbitVoiceConfig");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  await setVoiceConfig(adminUserId, parsed.value);
  refresh();
}
/**
 * The line every preview speaks: Cosmo's greeting (COSMO_GREETING), written out because a provider
 * import here would join this action's graph. Fixed, never user text.
 */
const PREVIEW_LINE = "Hi, I’m Cosmo. What can I help with?";
/** An Aura voice saying the greeting, as a data URL the admin panel can play. Admins only. */
export async function previewOrbitVoice(voice: unknown): Promise<string> {
  const adminUserId = await requireAdminUserId();
  const parsed = parseInput(deepgramVoicePreviewSchema, voice, "voice-admin.previewOrbitVoice");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  if (!deepgramConfigured()) throw new Error("Deepgram isn’t configured on this deployment");
  await consumeBucket("voice-preview", adminUserId, { limit: 20, windowSec: 60 });
  const audio = await speakSample(parsed.value, PREVIEW_LINE);
  return `data:audio/mpeg;base64,${Buffer.from(audio).toString("base64")}`;
}
/** The ElevenLabs workspace's voices for the admin picker. Admins only. */
export async function listOrbitElevenVoices(): Promise<ElevenVoice[]> {
  await requireAdminUserId();
  if (!voiceConfigured("elevenlabs")) throw new Error("ElevenLabs isn’t configured on this deployment");
  return listElevenVoices();
}
/** An ElevenLabs voice's own sample clip, as a data URL the admin panel can play. Admins only. */
export async function previewOrbitElevenVoice(voiceId: unknown): Promise<string> {
  const adminUserId = await requireAdminUserId();
  // Refused before the rate token, so a malformed id no longer spends one of the 20 a minute.
  const parsed = parseInput(elevenVoicePreviewSchema, voiceId, "voice-admin.previewOrbitElevenVoice");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  if (!voiceConfigured("elevenlabs")) throw new Error("ElevenLabs isn’t configured on this deployment");
  await consumeBucket("voice-preview", adminUserId, { limit: 20, windowSec: 60 });
  const clip = await elevenVoicePreview(parsed.value);
  return `data:${clip.type};base64,${Buffer.from(clip.bytes).toString("base64")}`;
}
export async function checkOrbitVoiceProvider(input: unknown) {
  const adminUserId = await requireAdminUserId();
  const parsed = parseInput(voiceProviderSchema, input, "voice-admin.checkOrbitVoiceProvider");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const provider = parsed.value;
  await consumeBucket("voice-health", adminUserId, { limit: 3, windowSec: 60 });
  const state = await getVoiceSettings();
  let ok = false;
  try {
    await voiceCredentials(
      provider,
      "Credential check only. No CRM data is available.",
      state.config,
    );
    ok = true;
  } catch {
    /* Sanitized health status is already persisted by the adapter. */
  }
  await recordAdminAction({
    adminUserId,
    action: "site.voice.check",
    resourceType: "site_settings",
    resourceId: "1",
    detail: { provider, ok },
  });
  refresh();
  return { ok };
}
