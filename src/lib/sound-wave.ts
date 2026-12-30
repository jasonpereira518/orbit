/**
 * The last few seconds of a recording as bars: how loud, and whose. `sound-wave.tsx` draws them
 * on the floating recorder.
 *
 * Client-safe and small on purpose: the recorder widget is on every page, so nothing here
 * imports the recording code whose levels it reads.
 */

export type WaveVoice = "you" | "call";

export type WaveBar = {
  /** 0 is silence, 1 is as tall as it gets. */
  height: number;
  /** The meter's reading it was drawn from. */
  level: number;
  /** Null in silence: a flat bar is nobody's. */
  voice: WaveVoice | null;
};

/** The recorder's two meters, 0 to 1, and what to make of them. */
type Levels = {
  mic: number;
  call: number;
  muted: boolean;
  /** An in-person recording: one microphone, no call. */
  micOnly: boolean;
};

/** How long each bar stands for. */
export const BAR_MS = 125;
/** Enough bars for the widest recorder, about six seconds. */
export const WAVE_HISTORY = 48;

/**
 * The meters' 0..1 is decibels over a 60 dB floor (`rmsLevel`). Below this is silence, just over
 * the -50 dB where the recorder itself says sound begins (`ABSOLUTE_VOICE_RMS`).
 */
const SILENCE = 0.17;
/** Loud talking close to the microphone. Any louder is drawn the same. */
const LOUD = 0.8;
/** How strongly the ups and downs inside words show. Over 1, to give back what the meters smooth away. */
const WORD_SHAPE = 1.2;

/**
 * The next bar, given the ones before it.
 *
 * The meters flatten speech: decibels and smoothing leave every word within a tenth of the last,
 * which drawn as is makes one solid block. So a bar is as tall as its voice is loud, times how
 * this moment compares with the loudest that voice has just been. Each voice has its own scale,
 * or a loud call would press a quiet you down to nothing.
 *
 * A muted microphone counts as silent whatever it hears: the recording doesn't have it either.
 */
export function waveBar(
  levels: Levels,
  before: readonly WaveBar[]
): WaveBar {
  const mic = levels.muted && !levels.micOnly ? 0 : levels.mic;
  const call = levels.micOnly ? 0 : levels.call;
  const level = Math.min(LOUD, Math.max(mic, call));
  if (level <= SILENCE) return { height: 0, level, voice: null };
  // The microphone also hears the call from the speakers, but never as loudly.
  const voice = mic >= call ? "you" : "call";
  const peak = before.reduce((most, b) => (b.voice === voice ? Math.max(most, b.level) : most), level);
  // Rises fast from silence, so that someone far from the microphone is still plainly there.
  const loudness = ((peak - SILENCE) / (LOUD - SILENCE)) ** 0.6;
  // Back from decibels: 60 of them to one unit of level, 20 to each power of ten.
  const shape = 10 ** ((level - peak) * 3 * WORD_SHAPE);
  return { height: loudness * shape, level, voice };
}

/** The bars with one more on the end, the oldest dropping off. */
export function pushBar(bars: readonly WaveBar[], bar: WaveBar): WaveBar[] {
  return [...bars, bar].slice(-WAVE_HISTORY);
}

/** Whoever was heard in the last half second, so a breath between words doesn't end a turn. */
export function talkingNow(bars: readonly WaveBar[]): WaveVoice | null {
  return bars.slice(-4).findLast((b) => b.voice)?.voice ?? null;
}

export type Wave = {
  readonly bars: readonly WaveBar[];
  /** One look at the meters. Returns how many bars it finished, usually none. */
  hear(now: number, levels: Levels & { at: number }): number;
  /** How far the next bar has come, from 0 to 1. */
  progress(now: number): number;
};

/** After a gap this long the tab was hidden, and what was on the wave is no longer recent. */
const AWAY_MS = 1000;
/** The recorder measures about 30 times a second, silence included. Older than this, it has stopped. */
const LOST_MS = 500;
/** After a pause the meters start on the last thing they heard before it, and take this long to let go. */
const SETTLE_MS = 500;

/** The wave of one unbroken stretch of recording: start another after a pause. */
export function createWave(): Wave {
  let bars: readonly WaveBar[] = [];
  let barAt = -Infinity;
  let began: number | null = null;
  // The loudest moment since the last bar, so a short word isn't missed between two looks.
  let mic = 0;
  let call = 0;
  return {
    get bars() {
      return bars;
    },
    progress: (now) => Math.min(1, (now - barAt) / BAR_MS),
    /** `at` is when the meters were last read: they keep their last level if sound stops arriving. */
    hear(now, { at, ...levels }) {
      began ??= now;
      if (now - barAt > AWAY_MS) {
        bars = [];
        barAt = now;
        mic = call = 0;
      }
      if (now - at <= LOST_MS && now - began >= SETTLE_MS) {
        mic = Math.max(mic, levels.mic);
        call = Math.max(call, levels.call);
      }
      if (now - barAt < BAR_MS) return 0;
      const bar = waveBar({ ...levels, mic, call }, bars);
      mic = call = 0;
      // As many as are due, so the wave keeps time however late a look is.
      let added = 0;
      for (; now - barAt >= BAR_MS; barAt += BAR_MS, added++) bars = pushBar(bars, bar);
      return added;
    },
  };
}
