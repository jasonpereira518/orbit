import type { VoiceProvider } from "./config";
import type { NameSound } from "./say-as";
/** Minimal public wire contract; core voice code does not depend on either SDK's types. */
export type DeepgramVoiceAgentSettings = {
  /** `keyterms`: nova-3 only, plain strings, ~500 tokens, fixed for the call (the user's network). */
  listen: { provider: { type: "deepgram"; version: "v1"; model: string; keyterms?: string[] } };
  think: {
    provider: { type: "open_ai"; model: string };
    prompt: string;
    functions: Array<{
      name: string;
      description: string;
      parameters: Record<string, unknown>;
      defer_until_eot?: boolean;
    }>;
  };
  speak: { provider: { type: "deepgram"; model: string } };
  greeting: string;
};
export type VoiceCredentials =
  | {
      provider: "deepgram";
      accessToken: string;
      agent: DeepgramVoiceAgentSettings;
      /** Names Orbit's own spoken lines mark up (`say`), when INJECT_SAY_AS is on. */
      sounds?: NameSound[];
    }
  | {
      provider: "elevenlabs";
      signedUrl: string;
      instructions: string;
      tts: { modelId?: string; voiceId?: string };
      /** At most 50 names the transcriber should expect; only when the agent allows the override. */
      asrKeywords?: string[];
      /** The user's ElevenLabs pronunciation dictionary, for this conversation only. */
      pronunciation?: { pronunciation_dictionary_id: string; version_id: string };
    };
export type VoiceSessionStart = {
  sessionId: string;
  threadId: string;
  expiresAt: string;
  credentials: VoiceCredentials;
  /** Cosmo: the call ends at expiresAt because the minutes run out, not at the call cap. */
  endsEarly?: boolean;
};
export type VoicePublicState = {
  enabled: boolean;
  provider: VoiceProvider;
  fallbackProvider: VoiceProvider | null;
  revision: string | null;
};
export type VoiceMode =
  | "connecting"
  | "listening"
  | "thinking"
  | "speaking"
  | "disconnected";
export type VoiceAgentControls = {
  getLevels(): { input: number; output: number };
  disconnect(): void;
  setMuted(value: boolean): void;
  /**
   * Tell the agent something WITHOUT it being spoken. Only providers with a silent channel
   * implement it; otherwise the engine queues the note onto the next tool result (app_events).
   */
  sendContext?(text: string): void;
  /** Speak this exact line now. Deepgram only; ElevenLabs cannot speak a fixed line. */
  say?(text: string): void;
  /**
   * How much of the agent's current line has played, in seconds, for paced captions. Only
   * providers that hand Orbit the audio can say; without it captions estimate from speech rate.
   */
  getPlayback?(): { text: string | null; played: number; queued: number; complete: boolean } | null;
};
export type VoiceAgentEvents = {
  onReady(controls: VoiceAgentControls | null): void;
  onConnected(): void;
  onMode(mode: VoiceMode): void;
  onInterrupted(): void;
  onMessage(source: "user" | "ai", text: string): void;
  onCorrection(original: string, corrected: string): void;
  onError(): void;
  onDisconnected(): void;
  /** `input`: whatever the model sent (string, object or nothing); see normalizeToolInput. */
  onTool(tool: string, input: unknown): Promise<string>;
  /** The person started talking (Deepgram): when a spoken confirmation's utterance began. */
  onUserStarted?(): void;
};
