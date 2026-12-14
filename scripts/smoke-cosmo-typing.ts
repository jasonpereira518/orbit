/**
 * How Cosmo types (src/lib/cosmo/typing.ts): a character at a time at a human pace, a beat after
 * punctuation, always the whole text in the end, never longer than the cap, never half an emoji.
 */
import { checker } from "./smoke/check";
import { TYPING_CAP_MS, typingSchedule } from "../src/lib/cosmo/typing";

const t = checker();
const steady = () => 0.5; // no jitter
const total = (steps: { wait: number }[]) => steps.reduce((sum, step) => sum + step.wait, 0);

t.check("nothing to type: no steps", typingSchedule("").length === 0);

const short = typingSchedule("Call Ada", steady);
t.check("a short title is typed one character at a time", short.length === 8 && short.every((step, i) => step.n === i + 1), JSON.stringify(short));
t.check("it ends on the whole text, with nothing left to wait for", short.at(-1)?.n === 8 && short.at(-1)?.wait === 0);
t.check("a short title takes well under a second", total(short) < 500, String(total(short)));

const sentence = typingSchedule("Hi Ada. Thanks, truly", steady);
const waitAfter = (char: string) => sentence["Hi Ada. Thanks, truly".indexOf(char)].wait;
t.check("a beat after a full stop, a shorter one after a comma", waitAfter(".") > waitAfter(",") && waitAfter(",") > waitAfter("H"));
const lines = typingSchedule("One\nTwo", steady);
t.check("a beat after a new line", lines[3].wait > lines[0].wait);

const jittered = typingSchedule("abcdefghij", () => 0);
const even = typingSchedule("abcdefghij", () => 1);
t.check("the pace varies with the jitter, and is never instant", jittered[0].wait > 0 && even[0].wait > jittered[0].wait);

const long = "Thanks so much for the introduction to Grace, it was exactly what I needed. ".repeat(26).slice(0, 2000);
const longSteps = typingSchedule(long, steady);
t.check("the longest thing Cosmo may type still lands within the cap", total(longSteps) <= TYPING_CAP_MS + 1, String(total(longSteps)));
t.check("and still ends on every character", longSteps.at(-1)?.n === long.length);
t.check("it gets there by writing a few characters per step, in order", longSteps.length < long.length && longSteps.every((step, i) => i === 0 || step.n > longSteps[i - 1].n));
t.check("with random jitter it is within the cap too", total(typingSchedule(long)) <= TYPING_CAP_MS + 1);

const emoji = "ok 👍👍👍👍👍👍 ".repeat(40);
const cuts = typingSchedule(emoji, steady);
const isHigh = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
t.check("several per step, so cuts can fall anywhere", cuts.length < emoji.length);
t.check("no step ever ends on half an emoji", cuts.every((step) => !isHigh(emoji.charCodeAt(step.n - 1))));

t.done("cosmo typing smoke tests");
