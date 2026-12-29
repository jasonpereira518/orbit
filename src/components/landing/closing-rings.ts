import {
  LANDINGS,
  WORD_SHAPE,
  dice,
  fallen,
  fallers,
  letterStars,
  mix,
  onTheWay,
  type Letter,
  type Place,
} from "@/components/landing/closing-letters";
import { ease, scrub01 } from "@/lib/motion";

/**
 * Draws the end of the landing page. First its closing picture (landing-closing.tsx): loose stars
 * gather into three rings around the headline, and the people from further up the page settle on
 * the outer one and get their names. Then, as that scrolls away, the same stars come down with the
 * page and pile up into the footer's word, "Orbit" (closing-letters.ts).
 *
 * It moves with the scroll and only with it, and scrolling up undoes it. When the page stops it
 * glides to rest and draws no frames; only the glint a pointer leaves in the word fades by itself.
 * With motion turned down it draws the rings and the word finished. How far it has got is `p`:
 * 0 all loose, 1 the rings are finished, 2 the word is.
 */

const RINGS = [1, 1.2, 1.42]; // each one's size, as parts of the first
const TINTS = ["214,228,255", "236,242,255", "255,236,206", "190,212,255"];
const GLIDE = 0.1; // seconds; how softly it follows the scroll
const DRIFT = 0.1; // how far round the rings turn as they gather (radians)

/** In the order of the markup: where on the outer ring (degrees), where from (parts of the
 * window), when they leave (0 to 1), and how far round they swing (radians). */
const PEOPLE = {
  large: [
    [212, -0.08, -0.06, 0.04, 0.9],
    [384, 1.08, 0.02, 0.14, -0.9],
    [497, -0.06, 0.72, 0.24, 0.5],
  ],
  small: [
    [238, -0.12, 0.06, 0.04, 0.9],
    [422, 1.12, 0.12, 0.14, -0.9],
    [473, -0.12, 0.42, 0.24, 0.6],
  ],
};

/** The glow of the word's bright stars, and of the ones a pointer has just touched. */
const WARM = "255,226,150";
const GLINT = { ms: 1200, reach: 30 };
/** The word without the dot of its "i", which is a person's star. */
const WORD = "Orb\u0131t";
const WEIGHT = 600;
/** How far each name hangs to the side of its star on large screens. */
const ASIDE = [-10, 34, -16];
/** The gold star's rays: turn in degrees, length, brightness. Straight up, like the constellation's. */
const RAYS = [
  [0, 7.2, 1],
  [90, 7.2, 1],
  [45, 4.8, 0.75],
  [135, 4.8, 0.75],
  [22.5, 3.4, 0.5],
  [67.5, 3.4, 0.5],
  [112.5, 3.4, 0.5],
  [157.5, 3.4, 0.5],
];

type Star = { ring: number; turn: number; off: number; lift: number; x: number; y: number; at: number; back: number };

/** Everyone else you have met. The same every time, so scrolling back shows the same sky. */
function crowd() {
  const r = dice(2029);
  return Array.from({ length: 1700 }, (_, i) => {
    const ring = i % 12 < 3 ? 0 : i % 12 < 7 ? 1 : 2;
    const spread = (r() + r() + r()) / 1.5 - 1;
    return {
      ring,
      turn: r() * 2 * Math.PI,
      off: spread * 0.05 + (r() < 0.12 ? (r() - 0.5) * 0.16 : 0),
      lift: (r() + r() - 1) * 4,
      size: 0.42 + r() ** 9 * 1.5,
      light: 0.34 + 0.62 * r() ** 1.5,
      tint: TINTS[Math.floor(r() * 4)],
      x: r() * 1.2 - 0.1,
      y: r() * 1.15 - 0.1,
      at: r() * 0.3,
      back: 0.5 + r() * 0.9,
    };
  });
}

/** A soft round light, painted once and stamped after that. */
function lamp(color: string) {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const pen = c.getContext("2d")!;
  const g = pen.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (let t = 0; t <= 1; t += 0.1) g.addColorStop(t, `rgba(${color},${Math.exp(-t * t * 5.2) * (1 - t * t)})`);
  pen.fillStyle = g;
  pen.fillRect(0, 0, 128, 128);
  return c;
}

/** The word as large as fits `width`: its stars, and where the dot of its "i" goes. */
function writeWord(width: number, font: string, small: boolean) {
  const height = width / WORD_SHAPE;
  const c = document.createElement("canvas");
  const pen = c.getContext("2d", { willReadFrequently: true })!;
  pen.font = `${WEIGHT} 1000px ${font}`;
  const ink = pen.measureText(WORD);
  const size = width / (ink.actualBoundingBoxLeft + ink.actualBoundingBoxRight); // of 1000px
  const left = ink.actualBoundingBoxLeft * size;
  const dotX = left + (pen.measureText("Orb").width + pen.measureText("\u0131").width / 2 - 6) * size;
  const base = height - 2;
  // Drawn twice as large, with some room around it, and read back.
  c.width = Math.ceil(2 * width) + 24;
  c.height = Math.ceil(2 * height) + 24;
  pen.setTransform(2, 0, 0, 2, 12, 0);
  const face = `${WEIGHT} ${1000 * size}px ${font}`;
  pen.font = face;
  pen.fillText(WORD, left, base);
  const { data } = pen.getImageData(0, 0, c.width, c.height);
  const inside = (x: number, y: number) => {
    const [i, j] = [Math.round(2 * x) + 12, Math.round(2 * y)];
    return i >= 0 && j >= 0 && i < c.width && j < c.height && data[(j * c.width + i) * 4 + 3] > 127;
  };
  const stars = letterStars(inside, width, height, small);
  c.width = 0;
  const near = (x: number, y: number) => {
    const far = (s: Place) => Math.hypot(s.x - x * width, s.y - y * height);
    return stars.reduce<Place>((best, s) => (far(s) < far(best) ? s : best), stars[0] ?? { x: 0, y: 0 });
  };
  return {
    ...{ width, font: face, left, base, stars },
    // Where the three people land, as in LANDINGS, and how large the dot of the "i" is.
    people: [near(0.545, 0.3), { x: dotX, y: base - 654 * size }, near(0.045, 0.6)],
    dot: 63 * size * (small ? 0.5 : 0.42),
  };
}

/** Starts it in `root`, the closing, and returns the function that ends it. `still` draws it finished. */
export function gatherRings(root: HTMLElement, still: boolean) {
  const sheets = Array.from(root.querySelectorAll("canvas")); // behind the headline, in front of it
  const [behind, front] = sheets.map((c) => c.getContext("2d")!);
  const stage = root.querySelector<HTMLElement>("[data-stage]")!;
  const heading = root.querySelector("h2")!;
  const names = Array.from(root.querySelectorAll<HTMLElement>("[data-who]"));
  const ending = root.closest("section")!; // the closing, the answers and the footer
  const room = ending.querySelector<HTMLElement>("[data-word]")!; // where the word goes
  const font = getComputedStyle(heading).fontFamily;
  const stars = crowd();
  const lamps = new Map([...TINTS, "255,214,140", "255,200,84", WARM].map((color) => [color, lamp(color)]));

  /** Sizes, read once per window size. The rings lie flat: `x`, `y`, `a`, `b` are the first one's
   * middle and half sizes, then tilted. `u` is one design px: big screens scale the page up.
   * `run` is how long the closing is held still, and `far` how much scrolling there is after that.
   * `word` is the corner of the word's room when the rings are finished. */
  let box = {
    ...{ w: 0, h: 0, u: 1, small: false, run: 0, far: 1, x: 0, y: 0, a: 0, b: 0, cos: 1, sin: 0 },
    names: [[0, 0]],
    word: { x: 0, y: 0 },
    falling: fallers([] as Letter[], stars, { w: 0, h: 0, small: false }),
  };
  let written: ReturnType<typeof writeWord> | undefined;

  const measure = () => {
    const w = sheets[0].clientWidth;
    const h = sheets[0].clientHeight;
    const u = parseFloat(getComputedStyle(document.documentElement).fontSize) / 16;
    const small = window.matchMedia("(width < 48rem)").matches;
    // Sharp, up to about nine million pixels a sheet.
    const sharp = Math.min(2, window.devicePixelRatio, Math.sqrt(9e6 / (w * h)));
    for (const c of sheets) {
      c.width = Math.round(w * sharp);
      c.height = Math.round(h * sharp);
    }
    for (const pen of [behind, front]) {
      pen.scale(sharp, sharp);
      pen.globalCompositeOperation = "lighter";
    }
    const at = stage.getBoundingClientRect();
    const text = heading.getBoundingClientRect();
    const [halfW, halfH] = [text.width / 2, text.height / 2];
    const run = root.offsetHeight - stage.offsetHeight;
    const tilt = ((small ? -6 : -4) * Math.PI) / 180;
    const left = root.getBoundingClientRect().top + run; // to scroll until the rings are finished
    const end = room.getBoundingClientRect();
    if (written?.width !== end.width) written = writeWord(end.width, font, small);
    const rest = document.documentElement.scrollHeight - window.scrollY - left - h;
    const ringed = stars.filter((s) => !small || s.lift <= 1.2).map((s) => ({ ...s, turn: s.turn + DRIFT }));
    box = {
      w,
      h,
      u,
      small,
      run,
      far: Math.max(1, rest),
      x: text.left - at.left + halfW,
      y: text.top - at.top + halfH + (small ? 6 : halfH * 0.2),
      a: small ? w * 0.47 : Math.min(w * 0.36, halfW + 90 * u),
      b: small ? halfH + 30 : halfH * 1.35,
      cos: Math.cos(tilt),
      sin: Math.sin(tilt),
      names: names.map((el) => [el.offsetWidth, el.offsetHeight]),
      word: { x: end.left - at.left, y: end.top - left },
      falling: fallers(written.stars, ringed, { w, h, small }),
    };
  };

  /** How far the finished closing has scrolled away. The sheets slide down by as much, so they
   * stay in the window, and what is fixed to the page is drawn that much higher. */
  let past = 0;

  /** A place on the rings. `near` is below 0 on the far side, which passes behind the headline. */
  const onRing = (turn: number, out: number, lift: number) => {
    const x = box.a * Math.cos(turn) * out;
    const y = box.b * Math.sin(turn) * out - lift;
    return {
      x: box.x + x * box.cos - y * box.sin,
      y: box.y - past + x * box.sin + y * box.cos,
      near: Math.sin(turn),
    };
  };
  /** Where a star is `k` of the way from its loose place to its ring, coming round as it lands. */
  const place = (s: Star, k: number, p: number) => {
    const to = onRing(s.turn - (1 - k) ** 2.4 * s.back + DRIFT * p, RINGS[s.ring] + s.off, s.lift);
    const there = ease(k, 0, 0.86);
    return { x: mix(s.x * box.w, to.x, there), y: mix(s.y * box.h, to.y, there), near: to.near, there };
  };

  const glow = (pen: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, light: number) => {
    if (light < 0.004) return;
    pen.globalAlpha = light;
    pen.drawImage(lamps.get(color)!, x - r, y - r, 2 * r, 2 * r);
  };
  const dot = (pen: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, light: number) => {
    if (light < 0.004 || y < -9 || y > box.h + 9) return;
    pen.globalAlpha = light;
    pen.fillStyle = color;
    pen.beginPath();
    pen.arc(x, y, r, 0, 2 * Math.PI);
    pen.fill();
  };
  const goldStar = (pen: CanvasRenderingContext2D, x: number, y: number, r: number, light: number) => {
    if (light < 0.01) return;
    glow(pen, x, y, r * 13, "255,200,84", 0.85 * light);
    for (const [turn, length, bright] of RAYS) {
      pen.save();
      pen.translate(x, y);
      pen.rotate((turn * Math.PI) / 180);
      pen.globalAlpha = bright * light;
      const g = pen.createLinearGradient(0, -r * length, 0, r * length);
      g.addColorStop(0, "rgba(255,207,94,0)");
      g.addColorStop(0.3, "rgba(255,223,148,.55)");
      g.addColorStop(0.5, "rgba(255,243,208,.95)");
      g.addColorStop(0.7, "rgba(255,223,148,.55)");
      g.addColorStop(1, "rgba(255,207,94,0)");
      pen.fillStyle = g;
      pen.beginPath();
      pen.moveTo(0, -r * length);
      pen.lineTo(r * 0.3, 0);
      pen.lineTo(0, r * length);
      pen.lineTo(-r * 0.3, 0);
      pen.fill();
      pen.restore();
    }
    dot(pen, x, y, r * 1.5, "#fff4d4", light);
  };
  /** Puts a name beside its star. Names are part of the page, so they move with it. */
  const putName = (i: number, x: number, y: number, shown: number) => {
    const { w, u, small } = box;
    const [nameW, nameH] = box.names[i];
    const half = nameW / 2 + (small ? 10 : 16 * u);
    const across = Math.min(w - half, Math.max(half, x + (small ? 0 : ASIDE[i] * u))) - nameW / 2;
    const gap = small ? 14 : 20 * u;
    const down = past + (i === 0 ? y - gap - nameH : y + gap); // the first one's is above its star
    names[i].style.transform = `translate(${across}px, ${down}px)`;
    names[i].style.opacity = String(shown);
  };
  /** The rings' own fine lines. */
  const lines = (light: number) => {
    if (light < 0.01) return;
    RINGS.forEach((out, i) => {
      for (const [pen, from, bright] of [[behind, Math.PI, 0.09], [front, 0, 0.2]] as const) {
        pen.beginPath();
        for (let j = 0; j <= 60; j++) {
          const at = onRing(from + (Math.PI * j) / 60, out, 0);
          pen.lineTo(at.x, at.y);
        }
        pen.globalAlpha = bright * light * (1 - i * 0.18);
        pen.strokeStyle = "#cfe0f4";
        pen.stroke();
      }
    });
  };

  /** The closing, `p` of the way to its finished rings. */
  const gather = (p: number) => {
    const { u, small } = box;
    names.forEach((_, i) => {
      const [degrees, x, y, at, back] = PEOPLE[small ? "small" : "large"][i];
      const star = { ring: 2, turn: (degrees * Math.PI) / 180 - DRIFT, off: 0, lift: 0, x, y, at, back };
      const k = scrub01((p - at) / 0.62, 0, 1);
      const to = place(star, k, p);
      const r = small ? 2.1 : 3 * u;
      const home = ease(k, 0.8, 1);
      const light = ease(k, 0, 0.08);
      // A short trail along the way it has come.
      for (let j = 14; j > 0 && k < 1; j--) {
        const was = place(star, Math.max(0, k - j * 0.011), p);
        const pen = to.near < 0 ? behind : front;
        glow(pen, was.x, was.y, r * (4.6 - j * 0.2), "255,214,140", 0.16 * light * (1 - j / 15) * (1 - home));
      }
      goldStar(front, to.x, to.y, r, light);
      putName(i, to.x, to.y, home);
    });

    lines(ease(p, 0.45, 0.9));

    const shown = ease(p, 0, 0.05);
    for (const s of stars) {
      if (small && s.lift > 1.2) continue; // the rings are smaller there
      const { x, y, near, there } = place(s, scrub01((p - s.at) / 0.62, 0, 1), p);
      const pen = near < 0 ? behind : front;
      const size = s.size * mix(1, 1 + 0.3 * near, there) * u;
      const light = s.light * mix(0.55, near < 0 ? 0.5 : 1, there) * shown;
      if (s.size > 1.05) glow(pen, x, y, size * 6, s.tint, 0.5 * light);
      dot(pen, x, y, size, `rgb(${s.tint})`, light);
    }
  };

  /** How much a star of the word glints, 0 to 1: a pointer has just been there. */
  let touched: (Place & { when: number })[] = [];
  const glint = (at: Place, now: number) => {
    let most = 0;
    for (const t of touched) {
      const close = 1 - Math.hypot(t.x - at.x, t.y - at.y) / GLINT.reach;
      if (close > 0) most = Math.max(most, 1.6 * close * (1 - (now - t.when) / GLINT.ms));
    }
    return Math.min(1, most);
  };

  /** The soft light in the letters, of all the stars too small to see one by one. */
  const milk = (light: number) => {
    if (light < 0.01) return;
    const { font, left, base } = written!;
    const top = box.word.y - past;
    const g = behind.createLinearGradient(0, top, 0, top + base);
    g.addColorStop(0, "#a9c4ff");
    g.addColorStop(0.55, "#c9cfe6");
    g.addColorStop(1, "#ffd98c");
    behind.globalAlpha = light;
    behind.fillStyle = g;
    behind.font = font;
    behind.fillText(WORD, box.word.x + left, top + base);
  };

  /** From the finished rings to the finished word, `f` of the way. The stars that have left the
   * rings are all drawn behind the page's words. */
  const settle = (f: number, now: number) => {
    const { w, h, u, small, word } = box;
    const landing = (to: Place) => ({ x: word.x + to.x, y: word.y - past + to.y });
    lines(1 - ease(f, 0, 0.16));
    milk(0.17 * ease(f, 0.74, 0.98));

    for (const s of box.falling) {
      const { from, to, first } = s;
      const k = fallen(s, f);
      if (!first && !k) continue;
      const e = ease(k, 0, 1);
      const near = Math.sin(from.turn);
      const pen = near >= 0 && !k ? front : behind;
      const start = onRing(from.turn + 0.8 * e, RINGS[from.ring] + from.off, from.lift);
      const { x, y } = k < 1 ? onTheWay(start, landing(to), s, k) : landing(to);
      const ringed = from.light * (near < 0 ? mix(0.5, 1, Math.min(1, 3 * k)) : 1);
      const light = mix(first ? ringed : s.dim * ease(k, 0, 0.3), to.light, e * e);
      const size = mix(first ? from.size * (1 + 0.3 * near) * u : 0.8 * to.size, to.size, e);
      if (first && from.size > 1.05) glow(pen, x, y, size * 6, from.tint, 0.5 * light * (1 - e));
      if (to.big) glow(pen, x, y, size * 7, WARM, 0.45 * e);
      // Only some of them catch the light, or the letters would fill up with it.
      const lit = k === 1 && touched.length ? Math.min(1, 1.5 * glint(to, now) * s.dim ** 2) : 0;
      if (lit > 0.3) glow(pen, x, y, size * 5, WARM, 0.5 * lit);
      dot(pen, x, y, size * (1 + 0.5 * lit), lit > 0.3 ? "#fff4d2" : s.colors[Math.round(4 * e)], Math.min(1, light + lit));
    }

    LANDINGS.forEach((way, i) => {
      const k = fallen(way, f);
      const e = ease(k, 0, 1);
      const turn = (PEOPLE[small ? "small" : "large"][i][0] * Math.PI) / 180;
      const to = landing(written!.people[i]);
      const start = onRing(turn + way.round * e, RINGS[2], 0);
      const { x, y } = onTheWay(start, to, { ...way, wide: way.wide * w, deep: way.deep * h }, k);
      putName(i, x, y, 1 - ease(k, 0, 0.14));
      const r = small ? 2.1 : 3 * u;
      goldStar(k ? behind : front, x, y, mix(r, i === 1 ? written!.dot : 0.62 * r, e), 1);
    });
  };

  const draw = (p: number, now: number) => {
    for (const c of sheets) c.style.transform = `translateY(${past}px)`;
    for (const pen of [behind, front]) pen.clearRect(0, 0, box.w, box.h);
    if (still) {
      settle(1, now); // the word
      settle(0, now); // the rings
    } else if (p < 1) gather(p);
    else settle(p - 1, now);
  };

  let p = NaN; // NaN until it comes into view
  let raf = 0;
  let last = 0; // 0 when starting from rest
  let inView = false;
  let dirty = false; // something other than the scroll changed

  /** How far through it the page is. It starts a little before the section is held still, and where
   * it is not held, it plays as the section comes up the window. */
  const goal = () => {
    if (still) return 2;
    const { run, far } = box;
    const top = root.getBoundingClientRect().top;
    const rings = scrub01(-top, run ? -0.2 * run : -0.8 * window.innerHeight, run);
    return rings + scrub01(-top - run, 0, far);
  };
  const frame = (now: number) => {
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 0.016;
    last = now;
    const to = goal();
    if (Number.isNaN(p)) p = to;
    const was = p;
    p += (to - p) * (1 - Math.exp(-dt / GLIDE));
    if (Math.abs(to - p) < 0.0004) p = to;
    const gone = Math.max(0, -root.getBoundingClientRect().top - box.run);
    if (dirty || p !== was || gone !== past || touched.length) {
      past = gone;
      const time = performance.now();
      touched = touched.filter((t) => time - t.when < GLINT.ms);
      draw(p, time);
    }
    dirty = false;
    raf = p === to && !touched.length ? 0 : requestAnimationFrame(frame);
    if (!raf) last = 0;
  };
  const wake = () => {
    if (inView && !raf) raf = requestAnimationFrame(frame);
  };
  const refresh = () => {
    if (!inView) return;
    measure();
    dirty = true;
    wake();
  };

  // Out of view it does nothing at all, and gives its drawing's memory back.
  const seen = new IntersectionObserver(
    (reports) => {
      cancelAnimationFrame(raf);
      raf = last = 0;
      p = NaN;
      inView = reports.at(-1)!.isIntersecting; // several can come at once, oldest first
      if (!inView) for (const c of sheets) c.width = 0;
      refresh();
    },
    { rootMargin: "25% 0px" }
  );
  const resized = new ResizeObserver(refresh); // fonts arriving count too
  seen.observe(ending);
  for (const el of [stage, heading, sheets[0], ending]) resized.observe(el);
  window.addEventListener("scroll", wake, { passive: true });
  // The letters are sampled from the font, so they have to be its own and not the stand-in's.
  const rewrite = () => {
    written = undefined;
    refresh();
  };
  void document.fonts.load(`${WEIGHT} 100px ${font}`, WORD).then(rewrite, () => {});

  // A pointer drawn across the word, or a tap, leaves the stars there glinting.
  let before: Place | undefined;
  const touch = (e: PointerEvent) => {
    if (still) return;
    const at = room.getBoundingClientRect();
    const to = { x: e.clientX - at.left, y: e.clientY - at.top };
    const from = before ?? to;
    const steps = Math.min(12, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / 14)) || 1;
    for (let i = 1; i <= steps; i++)
      touched.push({ x: mix(from.x, to.x, i / steps), y: mix(from.y, to.y, i / steps), when: performance.now() });
    touched = touched.slice(-60);
    before = to;
    wake();
  };
  const leave = () => (before = undefined);
  room.addEventListener("pointermove", touch);
  room.addEventListener("pointerdown", touch);
  room.addEventListener("pointerleave", leave);

  return () => {
    inView = false;
    cancelAnimationFrame(raf);
    seen.disconnect();
    resized.disconnect();
    window.removeEventListener("scroll", wake);
    room.removeEventListener("pointermove", touch);
    room.removeEventListener("pointerdown", touch);
    room.removeEventListener("pointerleave", leave);
    for (const c of sheets) {
      c.width = 0;
      c.removeAttribute("style");
    }
    for (const el of names) el.removeAttribute("style");
  };
}
