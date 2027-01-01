import { COUNT_GOLD, EARTH_DARK, HEADLINE_GOLD, closeAt, coreOf, dayAt, drawLit, drawStars, lightArt, type Lit } from "@/components/graph/earth/earth-lights";
import { earthPainter } from "@/components/graph/earth/earth-painter";
import { earthAt, lightScale, see } from "@/lib/earth/camera";
import { PICTURE, headline, pictureStage, pictureView } from "@/lib/earth/earth-picture";
import type { EarthData, EarthPlace } from "@/lib/earth/earth-types";
import { layoutNames } from "@/lib/earth/name-layout";
import { sunAt } from "@/lib/earth/sun";
import type { View } from "@/lib/earth/camera";

/** The sharper squares of the map get this long. Then the picture is made with what there is. */
const MAP_MS = 6000;
const NAME_H = 17;
const EDGE = 26;

type Fonts = { words: string; names: string };

/**
 * Your Earth as a PNG, drawn here in the browser and sent nowhere.
 *
 * It has a painter of its own, out of sight, so the Earth on screen isn't touched. Stopping the
 * `signal` gives back everything it had at once.
 */
export async function drawPicture(data: EarthData, turned: View | null, fonts: Fonts, signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted();
  const map = document.createElement("canvas");
  let changed = () => {};
  const painter = earthPainter(map, () => changed());
  if (!painter) throw new Error("This browser can't draw the Earth");
  let given = false;
  const giveBack = () => {
    if (!given) painter.destroy();
    given = true;
    changed();
  };
  signal.addEventListener("abort", giveBack);
  try {
    const lines = headline(data.places);
    const [words, names] = [`${lines.join("")}Orbit`, data.places.map((p) => p.name).join("")];
    // A font that won't load has a stand-in; without the map there is no picture.
    const type = [`400 58px ${fonts.words}`, `500 13px ${fonts.names}`, `600 13px ${fonts.names}`].map((f, i) => document.fonts.load(f, i ? `${names}0123456789` : words).catch(() => {}));
    await Promise.all([painter.load(), ...type]);

    const view = pictureView(data.places, turned);
    const earth = earthAt(view, pictureStage);
    const sun = sunAt(Date.now());
    const { w, h, top, scale } = PICTURE;
    const until = performance.now() + MAP_MS;
    for (;;) {
      signal.throwIfAborted();
      const more = painter.draw(earth, pictureStage, { sun, close: closeAt(view.zoom), scale, atRest: scale, still: true });
      if (painter.settled || performance.now() > until) break;
      await new Promise<void>((next) => {
        changed = next;
        setTimeout(next, more ? 16 : 200);
      });
    }

    // No waiting between the last frame and here: the browser clears the map's canvas after each turn.
    const out = document.createElement("canvas");
    out.width = w * scale;
    out.height = h * scale;
    const ctx = out.getContext("2d");
    if (!ctx) throw new Error("No room for another picture");
    ctx.scale(scale, scale);
    ctx.fillStyle = EARTH_DARK;
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.translate(0, top);
    drawStars(ctx, pictureStage.w, pictureStage.h);
    ctx.drawImage(map, 0, 0, pictureStage.w, pictureStage.h);
    // Under the lights, so the southern ones are as bright as the rest.
    const dark = ctx.createLinearGradient(0, pictureStage.h - 130, 0, pictureStage.h);
    dark.addColorStop(0, `${EARTH_DARK}00`);
    dark.addColorStop(1, `${EARTH_DARK}e6`);
    ctx.fillStyle = dark;
    ctx.fillRect(0, pictureStage.h - 130, w, 130);
    drawCities(ctx, data.places, view, earth, sun, fonts.names);
    ctx.restore();
    drawWords(ctx, lines, fonts);

    const blob = await new Promise<Blob | null>((done) => out.toBlob(done, "image/png"));
    signal.throwIfAborted();
    if (!blob) throw new Error("The picture couldn't be made");
    return blob;
  } catch (err) {
    signal.throwIfAborted(); // stopped: whatever broke because of that isn't news
    throw err;
  } finally {
    signal.removeEventListener("abort", giveBack);
    giveBack();
  }
}

function drawCities(ctx: CanvasRenderingContext2D, places: EarthPlace[], view: View, earth: ReturnType<typeof earthAt>, sun: ReturnType<typeof sunAt>, font: string) {
  const crowd = lightScale(places.length, pictureStage, view.zoom);
  const seen: (Lit & { place: EarthPlace })[] = [...places]
    .sort((a, b) => b.count - a.count)
    .map((place) => ({ place, at: see(earth, place) }))
    .filter(({ at }) => at.z > 0.04 && at.x > -40 && at.x < pictureStage.w + 40 && at.y < pictureStage.h + 40)
    .map(({ place, at }) => ({ place, light: { core: coreOf(place.count) }, x: at.x, y: at.y, lit: Math.min(1, (at.z - 0.04) / 0.1), day: dayAt(sun, place) }));
  drawLit(ctx, lightArt(), seen, crowd, crowd);

  const [plain, bold] = [`500 13px ${font}`, `600 13px ${font}`];
  const wide = (text: string, as: string) => {
    ctx.font = as;
    return ctx.measureText(text).width;
  };
  const named = seen.filter((s) => s.lit > 0.6).map((s) => {
    const [name, count] = [`${s.place.name} `, s.place.count.toLocaleString()];
    return { ...s, name, count, first: wide(name, plain), w: wide(name, plain) + wide(count, bold) + 2 };
  });
  const placed = layoutNames(named.map((s) => ({ id: s.place.id, x: s.x, y: s.y, r: s.light.core, w: s.w, h: NAME_H })), pictureStage, new Map());
  ctx.textAlign = "left";
  for (const { place, name, count, first } of named) {
    const at = placed.get(place.id);
    if (!at) continue;
    write(ctx, name, at.x, middleOf(ctx, at.y, NAME_H, plain), plain, "#fff", NAME_SHADOW);
    write(ctx, count, at.x + first, middleOf(ctx, at.y, NAME_H, bold), bold, COUNT_GOLD, NAME_SHADOW);
  }
}

type Shadow = [down: number, blur: number][];
const NAME_SHADOW: Shadow = [[0, 6], [0, 3], [1, 2]];
const HEADLINE_SHADOW: Shadow = [[0, 14], [1, 3]];
/** Further than any picture is wide. The words that cast a shadow stand out here, or they would be drawn over and over. */
const ASIDE = 4000;

/** Where to put letters so that a line of them this tall sits as it does on the page. */
function middleOf(ctx: CanvasRenderingContext2D, y: number, high: number, font: string): number {
  ctx.font = font;
  const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = ctx.measureText("0");
  return y + (high - up - down) / 2 + up;
}
function write(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, font: string, color: string, shadow: Shadow = []) {
  ctx.font = font;
  ctx.fillStyle = color;
  // A shadow is measured in the picture's own pixels, whatever the scale.
  ctx.shadowColor = EARTH_DARK;
  ctx.shadowOffsetX = ASIDE * PICTURE.scale;
  for (const [down, blur] of shadow) {
    ctx.shadowOffsetY = down * PICTURE.scale;
    ctx.shadowBlur = blur * PICTURE.scale;
    ctx.fillText(text, x - ASIDE, y);
  }
  ctx.shadowColor = "transparent";
  ctx.shadowOffsetX = ctx.shadowOffsetY = ctx.shadowBlur = 0;
  ctx.fillText(text, x, y);
}

function drawWords(ctx: CanvasRenderingContext2D, lines: [string, string], fonts: Fonts) {
  const { w, h } = PICTURE;
  // Both lines the same size, and smaller for a very big number.
  const big = 58;
  const font = (px: number) => `400 ${px}px ${fonts.words}`;
  ctx.textAlign = "center";
  ctx.letterSpacing = "-1.6px"; // not in every browser, and it fits without
  ctx.font = font(big);
  const size = Math.floor(big * Math.min(1, (w - EDGE * 2) / Math.max(...lines.map((l) => ctx.measureText(l).width))));
  const high = size * 1.02;
  const start = 101 - high;
  lines.forEach((line, i) => write(ctx, line, w / 2, middleOf(ctx, start + i * high, high, font(size)), font(size), i ? HEADLINE_GOLD : "#fff", HEADLINE_SHADOW));

  ctx.textAlign = "left";
  ctx.letterSpacing = "-0.6px";
  write(ctx, "Orbit", EDGE, h - 28, font(25), "#fff");
  ctx.textAlign = "right";
  ctx.letterSpacing = "0px";
  write(ctx, "Map: NASA", w - EDGE, h - 28, `400 9.5px ${fonts.names}`, "rgba(255,255,255,.5)");
}
