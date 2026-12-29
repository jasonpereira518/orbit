import { scrub01 } from "@/lib/motion";
import type { CometPainter, Grain } from "@/components/landing/comet-gl";

/**
 * Flies the landing page's comet (comet-streak.tsx) with the scroll, and only with the scroll:
 * each place on the page is a place on its path, in from far off, slowly past while its name is
 * readable, then away off the side. When the page stops, it glides to rest and nothing moves.
 * The tails and dust answer to how fast it is going.
 *
 * The path, the tails and the dust share one line, tilted by --tilt. Its ends come from the
 * layout (the words, the window's sides), so it is the same flight in every window. Distances
 * are in `u`, the comet's own unit (--u in comet-streak.css).
 */

/** How far down the window the middle of its path is (0 top, 1 bottom) as it enters, as the name
 * comes up, as the name goes, and once the last of the tail has left. */
const ENTER = 0.98;
const NAMED = 0.84;
const UNNAMED = 0.28;
const LEAVE = 0;

const TAIL = 54; // how far past the window's edge the last of the tail is gone
const GLIDE = 0.1; // seconds; how softly it follows the scroll

/** Places along the path: where it appears, where the name comes and goes, where it is gone. */
type Path = { start: number; named: number; unnamed: number; gone: number };

/** Distance along the path with its middle `at` down the window. Further on the higher that is. */
function placeFor(at: number, { start, named, unnamed, gone }: Path) {
  if (at > NAMED) return start + (named - start) * clamp((ENTER - at) / (ENTER - NAMED), 0, 1);
  const pace = (unnamed - named) / (NAMED - UNNAMED);
  if (at > UNNAMED) return named + pace * (NAMED - at);
  // Away: from the pace it was going at, faster and faster.
  const t = clamp((UNNAMED - at) / (UNNAMED - LEAVE), 0, 1);
  const kept = Math.min(gone - unnamed, pace * (UNNAMED - LEAVE));
  return unnamed + kept * t + (gone - unnamed - kept) * t * t;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

type Mote = { hx: number; hy: number; dx: number; dy: number; vx: number; vy: number; size: number; tone: number };

/** Starts the flight in `sky` (the section-sized layer) and returns the function that ends it. */
export function flyComet(sky: HTMLElement) {
  const anchor = sky.querySelector<HTMLElement>(".comet")!;
  const body = sky.querySelector<HTMLElement>(".comet-body")!;
  const rock = sky.querySelector<HTMLElement>(".comet-rock")!;
  const haze = sky.querySelector<HTMLElement>(".comet-haze")!;
  const name = sky.querySelector<HTMLElement>("[data-comet-name]")!;
  const canvas = sky.querySelector("canvas")!;

  let painter: CometPainter | null = null;
  let loading = false;
  let ended = false;
  let raf = 0;
  let last = 0; // 0 when starting from rest
  let slow = 0;
  let strikes = 0;

  /** Tails and dust drawn live, or the still pictures. */
  let live = false;
  const show = (on: boolean) => {
    live = on;
    if (on) sky.dataset.live = "";
    else delete sky.dataset.live;
  };

  // Layout, re-measured when the section changes size.
  let w = 0, u = 16, restX = 0, restY = 0, middle = 0, tilt = 0, copyEdge = 0;
  let dir = { x: 1, y: 0 };
  let path: Path = { start: 0, named: 0, unnamed: 0, gone: 0 };
  const measure = () => {
    w = sky.clientWidth;
    u = rock.offsetWidth / 2.88;
    restX = anchor.offsetLeft;
    restY = anchor.offsetTop;
    tilt = (parseFloat(getComputedStyle(anchor).getPropertyValue("--tilt")) * Math.PI) / 180;
    dir = { x: Math.cos(tilt), y: Math.sin(tilt) };
    // Beside the words (from lg) it starts where they end; under them, off the left side.
    copyEdge = 0;
    if (window.matchMedia("(min-width: 64rem)").matches) {
      const words = document.createRange();
      for (const el of sky.parentElement!.querySelectorAll("h2, p, .landing-glass")) {
        if (sky.contains(el)) continue;
        words.selectNodeContents(el);
        copyEdge = Math.max(copyEdge, words.getBoundingClientRect().right - sky.getBoundingClientRect().left);
      }
    }
    const along = (x: number) => (x - restX) / (u * dir.x);
    const clear = 16 + name.offsetWidth / 2; // keeps the name off the words and the window's sides
    path = {
      start: along(copyEdge ? copyEdge + 3 * u : -3 * u),
      named: along(copyEdge + clear),
      unnamed: along(w - clear),
      gone: along(w) + TAIL,
    };
    middle = restY + ((copyEdge + w) / 2 - restX) * Math.tan(tilt);
    painter?.resize(w, sky.clientHeight);
    scatter();
    wake();
  };

  // A little dust hanging along its path, barely lit until the comet comes by.
  let field: Mote[] = [];
  const scatter = () => {
    field = Array.from({ length: 26 }, () => {
      const s = path.start + Math.random() * (path.gone - TAIL - path.start);
      const off = (Math.random() - 0.5) * 12;
      return {
        hx: restX + (s * dir.x - off * dir.y) * u,
        hy: restY + (s * dir.y + off * dir.x) * u,
        dx: 0, dy: 0, vx: 0, vy: 0,
        size: 0.8 + Math.random() ** 3 * 1.6,
        tone: Math.random(),
      };
    }).filter((m) => m.hx > copyEdge);
  };

  const grains: (Grain & { vx: number; vy: number; age: number; life: number; lit: number })[] = [];
  let owed = 0;

  let s = NaN; // distance along the path; NaN until the section is in view
  let eased = 0; // halfway between the scroll and `s`, so it both starts and stops softly
  let push = 0; // scroll speed, px per second, smoothed
  let lastTop = NaN;
  let bend = 0, bendSpeed = 0;

  const frame = (now: number) => {
    const gap = last ? (now - last) / 1000 || 0.016 : 0.016;
    const dt = Math.min(0.1, gap);
    last = now;
    // No graphics chip behind WebGL: a dozen slow frames running, and the still pictures fly.
    slow = gap > 0.06 ? slow + 1 : 0;
    if (live && slow > 12) {
      strikes++;
      show(false);
    }

    const top = sky.getBoundingClientRect().top;
    const scrolled = Number.isNaN(lastTop) ? 0 : (lastTop - top) / dt;
    lastTop = top;
    // A jump to an anchor is not a scroll.
    push += ((Math.abs(scrolled) > 9000 ? 0 : scrolled) - push) * (1 - Math.exp(-dt / 0.12));

    const goal = placeFor((top + middle) / window.innerHeight, path);
    if (Number.isNaN(s)) s = eased = goal;
    const before = s;
    const follow = 1 - Math.exp(-dt / GLIDE);
    eased += (goal - eased) * follow;
    s += (eased - s) * follow;
    const speed = Math.min(60, Math.abs(s - before) / dt);
    const ahead = s > before;

    const rush = scrub01(speed, 4, 60);
    const near = scrub01(s, path.start, path.named); // 0 far off, 1 arrived
    const scale = 1 - 0.5 * (1 - near) ** 2;
    const x = restX + s * u * dir.x;
    const y = restY + s * u * dir.y;
    // The page carries the head; what trails behind it is a little late.
    bendSpeed += ((clamp((push / u) * 0.06, -5, 5) - bend) * 60 - bendSpeed * 12) * dt;
    bend += bendSpeed * dt;

    body.style.transform = `translate3d(${x - restX}px, ${y - restY}px, 0) scale(${scale})`;
    body.style.opacity = String(near);
    rock.style.transform = `rotate(${s * 1.6 + bend}deg)`;
    haze.style.transform = `scale(${1 - 0.07 * rush}, ${1 + 0.04 * rush})`;
    name.style.opacity = String(scrub01(s, path.named - 0.5, path.named + 1.5) * (1 - scrub01(s, path.unnamed - 1.5, path.unnamed)));

    if (painter && live) {
      // Everything loose keeps the comet's time: it slows as the comet does and stops with it.
      const step = dt * Math.min(1, speed / 8);
      drift(step, x, y, scale, speed, near, ahead);
      canvas.style.opacity = "1";
      painter.draw({
        x, y, unit: u * scale, light: near, tilt, copyEdge, bend, stretch: 1 + 0.18 * rush, rush,
        dustRun: s * 0.9, gasRun: s * 1.8, grains: dots(x, y, near).concat(grains),
      });
    }

    const moving = Math.abs(goal - s) > 0.01 || Math.abs(push) > 2 || Math.abs(bend) + Math.abs(bendSpeed) > 0.02;
    raf = moving ? requestAnimationFrame(frame) : 0;
    if (!moving) last = 0;
  };

  /** Moves the shed grains and the hanging dust on by `step` seconds. */
  const drift = (step: number, x: number, y: number, scale: number, speed: number, near: number, ahead: boolean) => {
    // Shed grains: so many for each stretch of path, left behind close to its line.
    owed += ahead && s < path.gone - TAIL + 4 ? step * near * speed * 3.4 : 0;
    for (; owed > 1; owed--) {
      const a = Math.random() * Math.PI * 2;
      const back = 2 + Math.random() * 7;
      const kick = Math.random() * 0.45;
      grains.push({
        x: x + Math.cos(a) * u * 0.5 * scale,
        y: y + Math.sin(a) * u * 0.5 * scale,
        vx: (Math.cos(a) * kick - dir.x * back) * u,
        vy: (Math.sin(a) * kick - dir.y * back) * u,
        size: (0.8 + Math.random() ** 2 * 1.5) * (0.6 + 0.4 * scale),
        age: 0, life: 0.7 + Math.random() * 1.5, lit: 0.35 + Math.random() * 0.6,
        light: 0, tone: Math.random(),
      });
    }
    let n = 0;
    for (const g of grains) {
      g.age += step;
      if (g.age > g.life || g.x < -20) continue;
      g.x += g.vx * step;
      g.y += g.vy * step;
      g.light = g.lit * Math.min(1, g.age * 6) * (1 - g.age / g.life) ** 1.4;
      grains[n++] = g;
    }
    grains.length = n;

    const reach = 6 * u;
    for (const m of field) {
      const ex = m.hx + m.dx - x, ey = m.hy + m.dy - y;
      const d = Math.hypot(ex, ey) || 1;
      if (d < reach) {
        // Shouldered aside by the head.
        const f = (1 - d / reach) ** 2 * (3 + 1.6 * speed) * u * near * 7;
        m.vx += (ex / d) * f * step;
        m.vy += (ey / d) * f * step;
      }
      m.vx += (-m.dx * 3 - m.vx * 1.7) * step;
      m.vy += (-m.dy * 3 - m.vy * 1.7) * step;
      m.dx += m.vx * step;
      m.dy += m.vy * step;
    }
  };

  /** The hanging dust, lit by how close the comet is. */
  const dots = (x: number, y: number, near: number): Grain[] =>
    field.map((m) => {
      const px = m.hx + m.dx, py = m.hy + m.dy;
      const lit = near * Math.exp(-Math.hypot(px - x, py - y) / (4.5 * u));
      return { x: px, y: py, size: m.size, light: Math.min(0.85, 0.03 + 1.2 * lit), tone: m.tone };
    });

  const wake = () => {
    if (!raf && inView) raf = requestAnimationFrame(frame);
  };

  const load = async () => {
    if (loading) return;
    loading = true;
    const { createCometPainter } = await import("@/components/landing/comet-gl");
    const ready = await createCometPainter(canvas).catch(() => null);
    if (ended || !ready) return; // the still pictures keep flying in its place
    painter = ready;
    painter.resize(w, sky.clientHeight);
    show(true);
    wake();
  };
  const lost = () => {
    painter = null;
    show(false);
  };
  canvas.addEventListener("webglcontextlost", lost);

  let inView = false;
  measure();
  const ro = new ResizeObserver(measure);
  ro.observe(sky);
  const soon = new IntersectionObserver((reports) => reports.some((r) => r.isIntersecting) && void load(), { rootMargin: "100% 0px" });
  soon.observe(sky);
  // Out of view it does nothing at all.
  const seen = new IntersectionObserver((reports) => {
    cancelAnimationFrame(raf);
    raf = last = slow = push = 0;
    s = lastTop = NaN;
    body.style.opacity = "0";
    canvas.style.opacity = "0"; // it holds the last frame drawn
    inView = reports.at(-1)!.isIntersecting; // several can come at once, oldest first
    // Slow frames may only have been a busy moment. Try live drawing again, twice.
    if (painter && !live && strikes < 3) show(true);
    wake();
  });
  seen.observe(sky);
  window.addEventListener("scroll", wake, { passive: true });

  return () => {
    ended = true;
    inView = false;
    cancelAnimationFrame(raf);
    ro.disconnect();
    soon.disconnect();
    seen.disconnect();
    window.removeEventListener("scroll", wake);
    canvas.removeEventListener("webglcontextlost", lost);
    show(false);
    for (const el of [canvas, body, rock, haze, name]) {
      el.style.transform = "";
      el.style.opacity = "";
    }
  };
}
