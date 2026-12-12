import { deepgramEnabled, deepgramKeyterms, mintStreamToken } from "@/lib/deepgram";
import { UserFacingError } from "@/lib/errors";
import { CRM_VOICE_TOOL } from "../config";
import type { VoiceConfig } from "../config";
import type { VoiceCredentials } from "../contracts";
import type { VoiceSpeech } from "../pronunciation";
export const COSMO_GREETING = "Hi, I’m Cosmo. What can I help with?";
export async function deepgramCredentials(
  instructions: string,
  config: VoiceConfig,
  greeting = COSMO_GREETING,
  speech?: VoiceSpeech,
): Promise<VoiceCredentials> {
  if (!deepgramEnabled())
    throw new UserFacingError(
      "Deepgram Voice Agent isn’t configured on this deployment",
    );
  const { accessToken } = await mintStreamToken({ ttlSeconds: 30 });
  const tool = CRM_VOICE_TOOL;
  // nova-3 hears the user's own name and network (the dictation vocabulary); nova-2 has no keyterms.
  const keyterms = config.deepgram.listenModel === "nova-3" ? deepgramKeyterms(speech?.terms ?? []) : [];
  // Orbit's own lines (this greeting, and nudges and read-backs in the browser) say known names
  // with the same markup the agent writes. Lazy: a new static import here is the reload trap.
  const { INJECT_SAY_AS, withSayAs } = await import("../say-as");
  const sounds = INJECT_SAY_AS ? (speech?.sounds ?? []) : [];
  return {
    provider: "deepgram",
    accessToken,
    agent: {
      listen: {
        provider: {
          type: "deepgram",
          version: "v1",
          model: config.deepgram.listenModel,
          ...(keyterms.length ? { keyterms } : {}),
        },
      },
      think: {
        provider: { type: "open_ai", model: config.deepgram.thinkModel },
        prompt: instructions,
        functions: [
          {
            defer_until_eot: true,
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          },
        ],
      },
      speak: { provider: { type: "deepgram", model: config.deepgram.voice } },
      greeting: withSayAs(greeting, sounds),
    },
    ...(sounds.length ? { sounds } : {}),
  };
}
