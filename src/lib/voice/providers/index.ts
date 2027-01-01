import type { VoiceConfig, VoiceProvider } from "../config";
import { reportError } from "@/lib/report-error";
import { voiceConfigured, recordVoiceHealth } from "../settings";
import { deepgramCredentials } from "./deepgram";
import { elevenCredentials } from "./elevenlabs";
import type { VoiceSpeech } from "../pronunciation";
export class VoiceProviderError extends Error {
  constructor(public provider: VoiceProvider) {
    super(
      "The voice provider couldn’t connect. Try again or use an available fallback.",
    );
    this.name = "VoiceProviderError";
  }
}
export async function voiceCredentials(
  provider: VoiceProvider,
  instructions: string,
  config: VoiceConfig,
  guard: () => Promise<unknown> = async () => {},
  greeting?: string,
  speech?: VoiceSpeech,
  /** Whose call this is. An admin's connection check has none, and shows no words. */
  caller?: string,
) {
  try {
    // Session setup can outlive an admin change; check again before the first vendor request.
    await guard();
    if (!voiceConfigured(provider))
      throw new Error("Provider is not configured");
    const credentials =
      provider === "deepgram"
        ? await deepgramCredentials(instructions, config, greeting, speech)
        : await elevenCredentials(instructions, config, guard, speech);
    await recordVoiceHealth(provider, true, "credentials-verified");
    return credentials;
  } catch (err) {
    // Never record a provider's raw response, credential, or CRM context.
    if (err instanceof Error && err.name === "VoiceUnavailableError") throw err;
    // The person only sees the generic line below, so this log is the one place the real
    // cause (a refused key, an agent setting, a timeout) is recorded. reportError scrubs it.
    const shown = new VoiceProviderError(provider);
    reportError(err, {
      where: "voice.credentials",
      userId: caller,
      words: caller ? shown.message : undefined,
      seen: caller ? true : undefined,
      extra: { provider },
    });
    await recordVoiceHealth(
      provider,
      false,
      "credential-or-configuration-error",
    );
    throw shown;
  }
}
