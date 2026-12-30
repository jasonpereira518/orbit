import { earthPainter } from "@/components/landing/earth-gl";
import { along, OWEN, see, STILL, YOU, type Earth, type Spot } from "@/components/landing/earth-place";
import { ease } from "@/lib/motion";

/**
 * Tells "How it works" on the Earth (landing-how-it-works.tsx) with the scroll, and only with the
 * scroll: you meet Owen at a career fair, Owen flies home to New York, your follow-up goes after
 * them, they go quiet, and the reply comes back gold. Scrolling up undoes it. When the page stops,
 * it glides to rest and draws no frames.
 *
 * earth-story.css pins the section where it can play. Where it turns out it cannot, because there
 * is no WebGL or the words leave too little room, this sets `data-still` and the page shows it all
 * at once, as it does with motion turned down.
 */

/** When each step's words come in and go, as parts of the way through: in from, in by, out from, out by. */
const WORDS = [
  [-1, 0, 0.2, 0.225],
  [0.23, 0.265, 0.475, 0.497],
  [0.5, 0.535, 0.665, 0.687],
  [0.69, 0.725, 0.88, 0.9],
  [0.905, 0.945, 2, 3],
];
/** The same for what the card says. */
const NOTES = [
  [-1, 0, 0.485, 0.495],
  [0.497, 0.51, 0.675, 0.685],
  [0.687, 0.7, 0.885, 0.895],
  [0.897, 0.91, 2, 3],
];
/** When the card's two buttons are pressed: just before each message leaves. */
const PRESSES = [0.55, 0.805];

/** Other people you know: latitude, longitude, and when each lights up (0 to 1), nearest you first. */
const PEOPLE: readonly (readonly [number, number, number])[] = [
  [34, -118.2, 0.05], [40.8, -111.9, 0.09], [33.4, -112.1, 0.1], [47.6, -122.3, 0.1],
  [49.3, -123.1, 0.12], [39.7, -105, 0.14], [51, -114, 0.15], [30.3, -97.7, 0.23],
  [45, -93.3, 0.24], [29.8, -95.4, 0.25], [41.9, -87.6, 0.28], [19.4, -99.1, 0.29],
  [61.2, -149.9, 0.3], [33.7, -84.4, 0.32], [43.7, -79.4, 0.34], [21.3, -157.9, 0.36],
  [38.9, -77, 0.37], [45.5, -73.6, 0.38], [25.8, -80.2, 0.39], [42.4, -71.1, 0.41],
  [9, -79.5, 0.5], [18.5, -66.1, 0.55], [4.7, -74.1, 0.57], [-0.2, -78.5, 0.58],
  [10.5, -66.9, 0.59], [64.1, -21.9, 0.63], [-12, -77, 0.68], [53.3, -6.3, 0.77],
  [-16.5, -68.1, 0.78], [38.7, -9.1, 0.86], [-33.4, -70.7, 0.9], [-8, -35, 0.97],
  [-34.6, -58.4, 0.98], [-23.5, -46.6, 0.98], [-22.9, -43.2, 1],
];

const WHITE = "214,232,255";
const BRIGHT = "235,244,255";
const GOLD = "255,205,100";

const MAPS = ["/landing/earth/earth-color-2048.webp", "/landing/earth/earth-color-4096.webp"];
const LARGE = "(width >= 64rem)"; // as in earth-story.css
const GLIDE = 0.1; // seconds; how softly it follows the scroll
/** On phones the Earth is seen from just south of the equator, which puts Owen's home high enough on
 * it to leave the card room below: `HOME` above its middle, in parts of its radius. */
const LOW = -3;
const HOME = -see({ x: 0, y: 0, r: 1, lon: STILL.lon, lat: LOW }, OWEN).y;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const during = (p: number, [a, b, c, d]: number[]) => ease(p, a, b) * (1 - ease(p, c, d));

/** Starts it in `root` and returns the function that ends it. */
export function tellEarthStory(root: HTMLElement) {
  const all = (name: string) => Array.from(root.querySelectorAll<HTMLElement>(`[data-${name}]`));
  const [globe, sheet] = Array.from(root.querySelectorAll("canvas"));
  const [stage] = all("stage");
  const [frame] = all("frame");
  const [words] = all("words");
  const [card] = all("card");
  const [youName, owenName] = all("who");
  const steps = all("step");
  const notes = all("note");
  const presses = all("press");
  const [booked] = all("booked");
  const pen = sheet.getContext("2d")!;
  let painter = earthPainter(globe);

  /** Sizes, read once per window size. The page is `w` by `h` with the phone browser's bars
   * showing; the stage is `tall`, what they leave when they hide. `u` is one design px: big
   * screens scale the page up. */
  let box = { w: 0, h: 0, tall: 0, u: 1, large: true, left: 0, floor: 0, fit: 1, cardW: 0, cardH: 0 };
  const size = () => `${frame.clientWidth} ${frame.clientHeight}`;
  let shape = "";
  const isStill = () => root.dataset.still !== undefined;
  /** How far under Owen the card hangs. */
  const drop = () => (box.large ? 44 : 24) * box.u;

  /** Takes off everything `draw` put on, which leaves the markup as the server sent it. */
  const reset = () => {
    for (const el of [card, youName, owenName, booked, ...steps, ...notes, ...presses]) el.removeAttribute("style");
  };

  /** Measures the window and decides whether there is room to play. */
  const measure = () => {
    const w = frame.clientWidth;
    delete root.dataset.still;
    reset();
    const pinned = getComputedStyle(stage).position === "sticky";
    const u = parseFloat(getComputedStyle(document.documentElement).fontSize) / 16;
    const large = window.matchMedia(LARGE).matches;
    const text = words.getBoundingClientRect();
    const top = text.top - stage.getBoundingClientRect().top;
    // Phones have the waitlist link and the fade behind it under the card.
    const floor = w < 768 ? 72 : 24 * u;
    const [cardW, cardH] = [card.offsetWidth, card.offsetHeight];
    box = { w, h: frame.clientHeight, tall: stage.clientHeight, u, large, left: text.right, floor, fit: 1, cardW, cardH };
    if (!large) {
      // The Earth has to clear the words above it, which leaves the card this much.
      const room = box.h - box.floor - drop() - (top + text.height + 12) - (1 - HOME) * radius();
      box.fit = Math.min(1, room / box.cardH);
    }
    if (!painter || !pinned || box.fit < 0.8 || top < 72 * u) root.dataset.still = "";
    shape = size();
  };
  /** The Earth's radius on phones. */
  const radius = () => Math.min(box.w * 0.86, box.h * 0.41);

  /** Where the Earth is, `q` of the way through; below 0 the section is still coming up. */
  const earthAt = (q: number): Earth => {
    const { w, h, u, large, left, fit, floor, cardH } = box;
    const p = Math.max(0, q);
    const near = ease(p, 0.24, 0.39);
    const lon = mix(-142, -114, ease(p, 0, 0.22)) + 14 * near + 3 * p + 60 * Math.min(0, q); // to STILL.lon
    if (large) {
      // As large as fits between the header and the bottom, and it comes a little closer.
      const [top, bottom] = [80 * u, h - 8 * u];
      const r = Math.min(((bottom - top) / 2) * mix(0.93, 1, near), w * mix(0.28, 0.315, near));
      return {
        r,
        lon,
        lat: mix(18, 26, ease(p, 0, 0.42)),
        x: Math.max(w / 2 + Math.min(w, 1300 * u) * 0.235, left + r + 8 * u),
        y: (top + bottom) / 2,
      };
    }
    // On phones it rises from the bottom, as high as leaves the card room under New York.
    const r = radius();
    const y = h - floor - cardH * fit - drop() + HOME * r;
    return { r, lon, lat: LOW, x: w / 2, y: y + h * 0.075 * (1 - ease(p, 0, 0.2)) };
  };

  const glow = (at: { x: number; y: number }, r: number, color: string, light: number) => {
    if (light < 0.01) return;
    const g = pen.createRadialGradient(at.x, at.y, 0, at.x, at.y, r);
    g.addColorStop(0, `rgba(${color},${light})`);
    g.addColorStop(0.25, `rgba(${color},${light * 0.4})`);
    g.addColorStop(1, `rgba(${color},0)`);
    pen.fillStyle = g;
    pen.fillRect(at.x - r, at.y - r, 2 * r, 2 * r);
  };
  const ring = (at: { x: number; y: number }, r: number, light: number, fill?: string) => {
    if (light < 0.01) return;
    pen.globalAlpha = light;
    pen.beginPath();
    pen.arc(at.x, at.y, r, 0, 2 * Math.PI);
    if (fill) {
      pen.fillStyle = fill;
      pen.fill();
    } else {
      pen.strokeStyle = "#f2c14e";
      pen.stroke();
    }
    pen.globalAlpha = 1;
  };
  /** The part from `t0` to `t1` of the line over the ground between two places. */
  const line = (e: Earth, a: Spot, b: Spot, t0: number, t1: number, color: string, light: number, width: number) => {
    if (light < 0.01 || t1 <= t0) return;
    pen.beginPath();
    for (let i = 0; i <= 60; i++) {
      const at = along(e, a, b, mix(t0, t1, i / 60));
      pen.lineTo(at.x, at.y);
    }
    pen.strokeStyle = `rgba(${color},${light})`;
    pen.lineWidth = width;
    pen.stroke();
  };

  const draw = (q: number) => {
    const { w, tall, u, large, fit } = box;
    const p = Math.max(0, q);
    const t = (a: number, b: number) => ease(p, a, b);
    const e = earthAt(q);
    painter?.draw(e, large ? [-0.62, 0.62, 0.02] : [-0.5, 0.72, -0.12]);

    const sharp = Math.min(2, window.devicePixelRatio);
    if (sheet.width !== Math.round(w * sharp) || sheet.height !== Math.round(tall * sharp)) {
      sheet.width = Math.round(w * sharp);
      sheet.height = Math.round(tall * sharp);
    }
    pen.setTransform(sharp, 0, 0, sharp, 0, 0);
    pen.clearRect(0, 0, w, tall);
    pen.lineCap = pen.lineJoin = "round";
    const k = (large ? 1 : 0.86) * u;

    // Everyone you know lights up, then steps back for the one person this is about.
    const one = t(0.24, 0.34);
    for (const [lat, lon, when] of PEOPLE) {
      const at = see(e, [lat, lon]);
      const light = t(0.07 + when * 0.09, 0.1 + when * 0.09) * ease(at.z, 0.02, 0.22) * (1 - 0.55 * one);
      glow(at, 15 * k, WHITE, 0.85 * light);
      ring(at, 2.2 * k, light, "#fff");
    }

    const you = see(e, YOU);
    const home = see(e, OWEN);
    const here = t(0.03, 0.08);
    const met = t(0.235, 0.26);
    const flight = t(0.275, 0.365);
    const sent = t(0.565, 0.65);
    const quiet = t(0.68, 0.72);
    const nudge = t(0.82, 0.875);
    const reply = t(0.895, 0.965);
    const width = large ? u : 0.85;

    // Owen starts beside you, then flies home.
    const owen = along(e, YOU, OWEN, flight);
    const beside = 1 - ease(flight, 0, 0.2);
    owen.x += 15 * k * beside;
    owen.y += 5 * k * beside;
    if (flight < 1) line(e, YOU, OWEN, Math.max(0, flight - 0.35), flight, WHITE, 0.5 * Math.min(1, flight * 6), 1.6 * width);

    // Your follow-up goes out, and later the nudge runs along the same line.
    line(e, YOU, OWEN, 0, sent, BRIGHT, 0.9 - 0.55 * quiet, 2 * width);
    if (nudge < 1) line(e, YOU, OWEN, Math.max(0, nudge - 0.3), nudge, BRIGHT, 0.95, 2.4 * width);
    for (const way of [sent, nudge]) if (way > 0 && way < 1) glow(along(e, YOU, OWEN, way), 26 * k, BRIGHT, 1);

    // Orbit keeps watch on Owen until the reply comes.
    pen.lineWidth = 1.6 * width;
    for (let i = 0; i < 3; i++) {
      const wave = (t(0.68, 0.9) * 2.2 + i / 3) % 1;
      ring(home, (8 + 17 * wave) * k, quiet * (1 - reply) * (1 - wave) * 0.9);
    }

    // The reply comes back gold, and stays.
    line(e, OWEN, YOU, 0, reply, "255,196,84", 0.28, 8 * width);
    line(e, OWEN, YOU, 0, reply, "255,214,122", 1, 2.6 * width);
    if (reply > 0) glow(along(e, OWEN, YOU, reply), 36 * k, GOLD, 1 - 0.25 * reply);
    glow(you, 30 * k, GOLD, 0.85 * here);
    ring(you, 4.2 * k, here, "#fff3d2");
    glow(owen, 26 * k, reply > 0 ? GOLD : WHITE, 0.95 * met);
    ring(owen, 3.8 * k, met, reply > 0 ? "#fff3d2" : "#fff");

    // One card stays beside Owen and changes as the story moves.
    const up = t(0.35, 0.39);
    const cardW = box.cardW * fit;
    const cardX = Math.min(w - 16 * u - cardW, home.x - cardW * (large ? 0.3 : 0.62));
    const cardY = home.y + drop();
    if (up > 0) {
      pen.beginPath();
      pen.moveTo(home.x, home.y + 8 * k);
      pen.lineTo(home.x, mix(home.y + 8 * k, cardY, up));
      pen.strokeStyle = `rgba(206,222,240,${0.55 * up})`;
      pen.lineWidth = 1;
      pen.stroke();
    }
    card.style.opacity = String(up);
    card.style.transform = `translate(${cardX}px, ${cardY + 10 * (1 - up)}px) scale(${fit})`;
    notes.forEach((el, i) => (el.style.opacity = String(during(p, NOTES[i]))));
    presses.forEach((el, i) => {
      const down = during(p, [PRESSES[i], PRESSES[i] + 0.008, PRESSES[i] + 0.008, PRESSES[i] + 0.02]);
      el.style.scale = String(1 - 0.06 * down);
      el.style.setProperty("--done", String(t(PRESSES[i] + 0.012, PRESSES[i] + 0.022)));
    });
    booked.style.opacity = String(t(0.945, 0.975));

    steps.forEach((el, i) => {
      const [a, b, c, d] = WORDS[i];
      el.style.opacity = String(during(p, WORDS[i]));
      el.style.transform = `translateY(${18 * u * (1 - ease(p, a, b) - ease(p, c, d))}px)`;
    });
    youName.style.opacity = String(here);
    youName.style.transform = `translate(${Math.max(8, you.x - 13 * u - youName.offsetWidth)}px, ${you.y + 10 * u}px) translateY(-50%)`; // below the clouds off the coast
    owenName.style.opacity = String(met * (1 - up));
    owenName.style.transform = `translate(${Math.min(w - 12 - owenName.offsetWidth, owen.x + 14 * u)}px, ${owen.y + 2 * u}px) translateY(-50%)`;
  };

  let q = NaN; // NaN until it comes into view
  let raf = 0;
  let last = 0; // 0 when starting from rest
  let inView = false;
  let dirty = false; // something other than the scroll changed

  const tick = (now: number) => {
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 0.016;
    last = now;
    const { top, height } = root.getBoundingClientRect();
    const run = height - box.tall;
    const goal = Math.min(1, Math.max(-box.tall, -top) / run);
    if (Number.isNaN(q)) q = goal;
    const was = q;
    q += (goal - q) * (1 - Math.exp(-dt / GLIDE));
    if (Math.abs(goal - q) < 0.0004) q = goal;
    if (dirty || q !== was) draw(q);
    dirty = false;
    raf = q === goal ? 0 : requestAnimationFrame(tick);
    if (!raf) last = 0;
  };
  const wake = () => {
    if (inView && !raf && !isStill()) raf = requestAnimationFrame(tick);
  };
  const redraw = () => {
    dirty = true;
    wake();
  };

  // The map is big, so it loads a screen and a half ahead and goes again well past the section.
  let near = false;
  let loading = false;
  const load = async () => {
    if (!near || loading || isStill()) return;
    loading = true;
    try {
      // The smaller one first. The larger is for windows where the Earth is big enough to show it.
      for (const url of box.large ? MAPS : MAPS.slice(0, 1)) {
        await painter?.load(url);
        if (!near) return;
        root.dataset.lit = "";
        redraw();
      }
    } catch {
      root.dataset.lit = ""; // no map: the words, the card and the lights still tell it
    }
  };
  const watch = (screens: number, on: boolean) => {
    const io = new IntersectionObserver(
      (reports) => {
        if (reports.at(-1)!.isIntersecting !== on) return;
        near = on;
        if (on) return void load();
        painter?.unload();
        loading = false;
        delete root.dataset.lit;
      },
      { rootMargin: `${screens * 100}% 0px` }
    );
    io.observe(root);
    return io;
  };

  // Out of view it does nothing at all.
  const seen = new IntersectionObserver((reports) => {
    cancelAnimationFrame(raf);
    raf = last = 0;
    q = NaN;
    inView = reports.at(-1)!.isIntersecting; // several can come at once, oldest first
    redraw();
  });
  const refresh = () => {
    measure();
    redraw();
    void load();
  };
  const resize = () => {
    // A phone browser's bars coming and going changes neither of these.
    if (isStill() || size() !== shape) refresh();
  };
  // A phone may take the drawing away while the page is in the background.
  const lost = (event: Event) => event.preventDefault();
  const restored = () => {
    painter = earthPainter(globe);
    loading = false;
    void load();
  };

  measure();
  void document.fonts.ready.then(() => root.isConnected && refresh());
  seen.observe(root);
  const edges = [watch(1.5, true), watch(3, false)];
  window.addEventListener("scroll", wake, { passive: true });
  window.addEventListener("resize", resize);
  globe.addEventListener("webglcontextlost", lost);
  globe.addEventListener("webglcontextrestored", restored);

  return () => {
    inView = near = false;
    cancelAnimationFrame(raf);
    for (const io of [seen, ...edges]) io.disconnect();
    painter?.unload();
    window.removeEventListener("scroll", wake);
    window.removeEventListener("resize", resize);
    globe.removeEventListener("webglcontextlost", lost);
    globe.removeEventListener("webglcontextrestored", restored);
    reset();
    delete root.dataset.still;
    delete root.dataset.lit;
  };
}
