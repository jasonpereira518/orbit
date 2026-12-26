/**
 * The live sound wave on the floating recorder.
 *
 * It exists to answer one question at a glance, "can Orbit hear this?", so what is pinned here is
 * that it never lies about it: silence is flat, a muted microphone never shows as you talking, and
 * the colour is whoever is actually louder.
 */
import React from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { motionValue } from "motion/react";
import { SoundWave } from "../src/components/capture/sound-wave";
import { contrastRatio } from "../src/lib/contrast";
import { ABSOLUTE_VOICE_RMS } from "../src/lib/meeting-chunking";
import { BAR_MS, WAVE_HISTORY, createWave, pushBar, talkingNow, waveBar, type Wave, type WaveBar } from "../src/lib/sound-wave";
import { rmsLevel } from "../src/lib/voice-recording";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail && !ok ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}
const show = (v: unknown) => JSON.stringify(v);

const hear = (mic: number, call: number, over: { muted?: boolean; micOnly?: boolean } = {}, before: WaveBar[] = []) =>
  waveBar({ mic, call, muted: false, micOnly: false, ...over }, before);
/** The meter's reading for a steady sound this loud (plain RMS). */
const meter = (rms: number) => rmsLevel(new Float32Array(64).fill(rms));

function main() {
  console.log("\none bar");
  {
    check("silence is flat, and nobody's", hear(0, 0).height === 0 && hear(0, 0).voice === null, show(hear(0, 0)));
    check("a quiet room is silence too", hear(meter(ABSOLUTE_VOICE_RMS * 0.8), 0).height === 0);
    check("what the recorder calls sound is not", hear(meter(ABSOLUTE_VOICE_RMS * 1.6), 0).height > 0);
    check("the louder source wins: you", hear(0.6, 0.4).voice === "you");
    check("the louder source wins: the call", hear(0.4, 0.6).voice === "call");
    check("the call through your speakers is still the call", hear(0.45, 0.62).voice === "call");
    check("louder is taller", hear(0.3, 0).height < hear(0.5, 0).height && hear(0.5, 0).height < hear(0.7, 0).height);
    const all = [0, 0.1, 0.5, 0.9, 1, 1.4].map((v) => hear(v, 0).height);
    check("never past the top", all.every((h) => h >= 0 && h <= 1), show(all));
    check("ordinary talking uses most of the height", hear(meter(0.06), 0).height > 0.5, show(hear(meter(0.06), 0)));
  }

  // Real speech through the recorder's own meter stays between about 0.55 and 0.69: drawn as is,
  // every word is the same height and the wave is a solid block.
  console.log("\nthe shape of words");
  {
    const loud = hear(0, 0.69);
    const dip = hear(0, 0.57, {}, [loud]);
    check("a dip between syllables shows", dip.height < loud.height * 0.65 && dip.height > 0, show([loud, dip]));
    check("a quiet voice can still be seen", hear(0.36, 0).height > 0.35, show(hear(0.36, 0)));
    check("but looks quieter than a loud one", hear(0.36, 0).height < loud.height * 0.8);
    check("a loud call doesn't shrink a quiet you", hear(0.4, 0, {}, [loud]).height === hear(0.4, 0).height);
    let bars = [loud];
    for (let i = 0; i < WAVE_HISTORY; i++) bars = pushBar(bars, hear(0, 0.45, {}, bars));
    const settled = hear(0, 0.45, {}, bars).height;
    check("one loud word is forgotten once it has gone by", settled > dip.height && settled === hear(0, 0.45).height, show(settled));
  }

  console.log("\nmuted, and in person");
  {
    check("a muted mic never shows as you", hear(0.9, 0, { muted: true }).height === 0);
    check("nor takes the call's colour", hear(0.9, 0.3, { muted: true }).voice === "call");
    check("an in-person recording is all you", hear(0.4, 0.6, { micOnly: true }).voice === "you");
    check("and silence there is still nobody", hear(0, 0, { micOnly: true }).voice === null);
  }

  console.log("\nthe last few seconds");
  {
    let bars: WaveBar[] = [];
    for (let i = 0; i < WAVE_HISTORY + 20; i++) bars = pushBar(bars, { height: i / 1000, level: 0.5, voice: "you" });
    check("old ones drop off", bars.length === WAVE_HISTORY, String(bars.length));
    check("the newest is last", bars[bars.length - 1].height === (WAVE_HISTORY + 19) / 1000);
    const you: WaveBar = { height: 0.5, level: 0.5, voice: "you" };
    const call: WaveBar = { height: 0.5, level: 0.5, voice: "call" };
    const none: WaveBar = { height: 0, level: 0, voice: null };
    check("whoever spoke last is talking", talkingNow([you, you, call]) === "call");
    check("a breath doesn't end it", talkingNow([you, you, none, none]) === "you");
    check("half a second of silence does", talkingNow([you, none, none, none, none]) === null);
    check("nobody at the start", talkingNow([]) === null);
  }

  // `at` is when the recorder last measured anything. It measures silence too, about 30 times a
  // second, so an old one means sound has stopped arriving, not that the room is quiet.
  console.log("\nkeeping time");
  {
    const FRAME = 1000 / 60;
    const listen = (wave: Wave, from: number, ms: number, mic: number, at?: number) => {
      for (let now = from; now < from + ms; now += FRAME)
        wave.hear(now, { mic, call: 0, at: at ?? now, muted: false, micOnly: false });
    };
    const steady = createWave();
    listen(steady, 5000, 3000, 0.6);
    const due = 3000 / BAR_MS;
    check("one bar for each eighth of a second", Math.abs(steady.bars.length - due) <= 1, String(steady.bars.length));
    steady.hear(8000 + 4 * BAR_MS, { mic: 0.6, call: 0, at: 8000 + 4 * BAR_MS, muted: false, micOnly: false });
    check("a late frame doesn't slow it down", Math.abs(steady.bars.length - due - 4) <= 1, String(steady.bars.length));

    const away = createWave();
    listen(away, 0, 2050, 0.6);
    listen(away, 600_000, 1000, 0);
    check("back from a hidden tab in silence, nothing old is shown", away.bars.length > 5 && away.bars.every((b) => b.voice === null), show(away.bars.slice(0, 2)));

    // After a pause the meters start on the last thing they heard before it, and fade from there.
    const resumed = createWave();
    for (let now = 0; now < 2000; now += FRAME)
      resumed.hear(now, { mic: 0.5 * 0.88 ** (now / 33), call: 0, at: now, muted: false, micOnly: false });
    check("resumed in silence, what you said before the pause isn't heard again", resumed.bars.length > 10 && resumed.bars.every((b) => b.voice === null), show(resumed.bars.slice(0, 4)));
    const eager = createWave();
    listen(eager, 0, 1000, 0.6);
    check("resumed while talking, it shows within a second", eager.bars.some((b) => b.voice === "you"));

    const cut = createWave();
    listen(cut, 0, 2000, 0.6);
    listen(cut, 2000, 3000, 0.6, 2000);
    check("sound that stops arriving becomes silence, not a held note", cut.bars.slice(-16).every((b) => b.voice === null) && cut.bars.some((b) => b.voice === "you"), show(cut.bars.slice(-1)));
  }

  console.log("\non the recorder");
  {
    const wave = (over: object) =>
      renderToStaticMarkup(
        React.createElement(SoundWave, { micLevel: motionValue(0), callLevel: motionValue(0), micOnly: false, micOn: true, callOn: true, muted: false, live: true, ...over })
      );
    const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    check("names both sides of a call", words(wave({})) === "You The call", words(wave({})));
    check("only the call when your mic is off", words(wave({ micOn: false })) === "The call");
    check("no names when nothing is shared yet, as after a reload", words(wave({ micOn: false, callOn: false, live: false })) === "");
    check("no names in person", words(wave({ micOnly: true })) === "");
    check("hidden from screen readers, whatever it shows", [{}, { micOnly: true }, { live: false }].every((o) => /^<div aria-hidden="true"/.test(wave(o))), wave({}));

    const css = readFileSync("src/app/theme.css", "utf8");
    const tokens = (name: string) => [...css.matchAll(new RegExp(`--wave-${name}: (#[0-9a-f]{6});`, "g"))].map((m) => m[1]);
    const [light, dark] = ["#ffffff", "#222427"];
    for (const name of ["you", "call"]) {
      const [l, d] = tokens(name);
      check(`"${name}" stands out on the card, light and dark`, Boolean(l && d) && contrastRatio(l, light) >= 3 && contrastRatio(d, dark) >= 3, show([l, d]));
    }
    // Both sit at the right edge, and the strip is drawn later: on one layer it took the clicks
    // meant for Open and Pause whenever the recorder was tall enough to reach it.
    const layer = (file: string, near: RegExp) => Number(readFileSync(file, "utf8").match(near)?.[1]);
    const strip = layer("src/components/contacts/contacts-list.tsx", /fixed top-1\/2 right-1\.5 z-(\d+)/);
    const corner = layer("src/components/jobs/global-job-progress-bar.tsx", /right-\(--orbit-toast-right\) z-(\d+)/);
    check("the contacts A to Z strip stays under the recorder", strip < corner, show([strip, corner]));

    const lib = readFileSync("src/lib/sound-wave.ts", "utf8");
    check("sound-wave.ts stays client-safe", !/@\/db|next\/|from "react"/.test(lib));
  }

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll sound wave checks passed.");
}

main();
