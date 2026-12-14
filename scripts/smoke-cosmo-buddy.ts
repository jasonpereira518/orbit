/**
 * How Cosmo's buddy cursor moves (src/lib/cosmo/buddy-motion.ts): the arc it flies to a control,
 * the spring that trails it behind the mouse, and the press before its own click. Pure: no DOM.
 */
import { checker } from "./smoke/check";
import { MAX_LEAN, PRESS_MS, arcHeight, flightFrame, flightSeconds, lean, pressScale, springStep, turnToward } from "../src/lib/cosmo/buddy-motion";

const t = checker();
const near = (a: number, b: number, by = 0.001) => Math.abs(a - b) <= by;

t.check("a short hop still takes 0.6s", flightSeconds(10) === 0.6);
t.check("a long trip is capped at 1.4s", flightSeconds(5000) === 1.4);
t.check("in between, time follows distance", flightSeconds(800) === 1);
t.check("the arc lifts a fifth of the trip, 80px at most", arcHeight(100) === 20 && arcHeight(2000) === 80);

const a = { x: 100, y: 500 };
const b = { x: 900, y: 500 };
const start = flightFrame(a, b, 0);
const mid = flightFrame(a, b, 0.5);
const end = flightFrame(a, b, 1);
t.check("it starts where it is", start.x === a.x && start.y === a.y, JSON.stringify(start));
t.check("it lands exactly on the target", end.x === b.x && end.y === b.y, JSON.stringify(end));
t.check("it rises over the trip", near(mid.x, 500) && near(mid.y, 460), JSON.stringify(mid));
t.check("it swells halfway and is its own size at both ends", near(mid.scale, 1.3) && near(start.scale, 1) && near(end.scale, 1));
t.check("it flies tip first", near(mid.angle, 90), String(mid.angle));
t.check("it eases: slow out of the gate", flightFrame(a, b, 0.1).x - a.x < 0.1 * (b.x - a.x));
t.check("progress past the ends is held there", flightFrame(a, b, 2).x === b.x && flightFrame(a, b, -1).x === a.x);
const nowhere = flightFrame(a, a, 0.5);
t.check("a trip to where it already is stays put", nowhere.x === a.x && nowhere.y === a.y && Number.isFinite(nowhere.angle));
const moved = flightFrame(a, { x: 900, y: 300 }, 1);
t.check("a target that moved mid-flight is still where it lands", moved.x === 900 && moved.y === 300);

let pos = 0;
let vel = 0;
let peak = 0;
for (let frame = 0; frame < 120; frame++) {
  [pos, vel] = springStep(pos, vel, 100, 1 / 60);
  peak = Math.max(peak, pos);
}
t.check("the trailing spring settles on the mouse within two seconds", near(pos, 100, 0.5) && Math.abs(vel) < 1, `${pos} ${vel}`);
t.check("it overshoots a little, like something alive, never wildly", peak > 100 && peak < 125, String(peak));
const [thrown] = springStep(0, 0, 100, 5);
t.check("a dropped frame cannot throw it", thrown > 0 && thrown < 200, String(thrown));

t.check("the lean is capped both ways", lean(1e6) === MAX_LEAN && lean(-1e6) === -MAX_LEAN && lean(0) === 0);
t.check("it turns the short way round", turnToward(170, -170, 1) === 190, String(turnToward(170, -170, 1)));
t.check("a small step turns part of the way", turnToward(0, 90, 1 / 60) > 0 && turnToward(0, 90, 1 / 60) < 90);

t.check("the press dips to 0.86", near(pressScale(PRESS_MS * 0.4), 0.86));
t.check("and is back to full size before and after", pressScale(0) === 1 && pressScale(PRESS_MS) === 1 && pressScale(-5) === 1);

t.done("cosmo buddy smoke tests");
