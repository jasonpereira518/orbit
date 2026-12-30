import { expect, test, type Page } from "@playwright/test";

/**
 * The landing page at the in-between sizes the Dec 2026 odd-widths audit found broken:
 * a landscape tablet (900x700), a portrait tablet (820x1180), a short laptop (1280x600),
 * a common laptop (1366x768) and a big screen (2560x1440). Full motion, since the pins are
 * what broke. Frames for eyeballing come from scripts/dev/landing-viewport-sweep.mjs.
 */
const SIZES = [
  { width: 900, height: 700 },
  { width: 820, height: 1180 },
  { width: 1280, height: 600 },
  { width: 1366, height: 768 },
  { width: 2560, height: 1440 },
] as const;

type Box = { top: number; bottom: number; left: number; right: number };

const rect = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((el): Box => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
  });

/** Scroll and let the scroll-linked bindings and the header spring settle. */
async function scrollTo(page: Page, y: number) {
  await page.evaluate((top) => window.scrollTo(0, top), y);
  await page.waitForTimeout(600);
}

/* A loading.tsx above the landing page has the server send a skeleton, with the page hidden behind it
 * until a script swaps the two. A link to a section then has nothing to scroll to, and often stays at
 * the top. The page is already made when it is asked for, so it needs no skeleton. */
test("the page is sent whole, so a link to a section finds it", async ({ request }) => {
  const html = await (await request.get("/")).text();
  expect(html).toContain('id="cta"');
  expect(html, "no part of it waits for a script to show it").not.toMatch(/<template id="B:|<div hidden[^>]* id="S:/);
});

/** Twice: the first scroll swaps the sections above from estimated to real heights. */
async function scrollToComet(page: Page) {
  for (let pass = 0; pass < 2; pass++) {
    const y = await page
      .locator(".comet")
      .evaluate((el) => el.getBoundingClientRect().top + window.scrollY - window.innerHeight / 2);
    await scrollTo(page, y);
  }
}

for (const size of SIZES) {
  test.describe(`${size.width}x${size.height}`, () => {
    test.use({ viewport: size });

    test("hero and closing fit the window", async ({ page }) => {
      await page.goto("/");
      await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});

      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        "horizontal overflow"
      ).toBe(0);

      // The 96px title used to start under the header logo at 900x700.
      const header = await rect(page, "header > div");
      const title = await rect(page, '[data-landing-hero] [data-intro-step="1"]');
      expect(title.top, "hero title starts below the header").toBeGreaterThanOrEqual(header.bottom);

      // The solid button and Watch demo share one line inside the copy column. A third button
      // didn't fit beside them at 900x700.
      const column = await rect(page, "[data-landing-hero]");
      const solid = await rect(page, '[data-landing-hero] [data-intro-step="3"] a');
      const demo = await rect(page, '[data-landing-hero] [data-intro-step="3"] button');
      expect(Math.abs(demo.top - solid.top), "hero buttons share a line").toBeLessThan(2);
      expect(demo.left, "Watch demo sits to the right").toBeGreaterThan(solid.right);
      expect(demo.right, "hero buttons stay in the column").toBeLessThanOrEqual(column.right);

      // The fixed waitlist pill used to sit on the closing's buttons (1100x700, 1280x600).
      const pill = page.getByRole("complementary", { name: "Early access" }).locator('a[href="/interest"]');
      const buttons = page.locator(".closing a.rounded-full");
      const count = await buttons.count();
      expect(count, "closing buttons").toBeGreaterThan(0);
      for (let i = 0; i < count; i++) {
        // Worst case: the button resting in the bottom band of the window, where the pill is.
        // Twice, since the first scroll can trigger a reveal that moves the button.
        for (let pass = 0; pass < 2; pass++) {
          const y = await buttons.nth(i).evaluate((el) => {
            const r = el.getBoundingClientRect();
            return r.bottom + window.scrollY - window.innerHeight + 16;
          });
          await scrollTo(page, y);
          await page.waitForTimeout(400);
        }
        await expect(async () => {
          const shown = await pill.evaluate((el) => getComputedStyle(el).opacity !== "0" && getComputedStyle(el).display !== "none");
          if (!shown) return;
          const a = await pill.evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
          const b = await buttons.nth(i).evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
          const overlap = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
          expect(overlap, `waitlist pill overlaps closing button ${i}`).toBe(false);
        }).toPass({ timeout: 5_000 });
      }
    });

    test("the comet flies through with the scroll and only with it, its name clear of the card", async ({ page }) => {
      await page.goto("/");
      await scrollToComet(page);
      // Its flight loads after the page.
      await expect(page.locator(".comet-body")).toHaveAttribute("style", /translate3d/, { timeout: 20_000 });
      /** The middle of the rock, across the window and down its section. */
      const rock = () =>
        page.locator(".comet-rock").evaluate((el) => {
          const r = el.getBoundingClientRect();
          const top = el.closest(".scene-comets")!.getBoundingClientRect().top;
          return { x: (r.left + r.right) / 2, down: (r.top + r.bottom) / 2 - top };
        });
      /** Puts the comet's resting point this far down the window, and lets it glide to a stop. */
      const holdAt = async (down: number) => {
        await page.evaluate((to) => {
          const at = document.querySelector(".comet")!.getBoundingClientRect().top;
          window.scrollBy(0, at - to * window.innerHeight);
        }, down);
        // Counted in frames, not time: a busy machine draws few of them.
        await page.evaluate(async () => {
          const el = document.querySelector(".comet-rock")!;
          let x = NaN;
          for (let still = 0; still < 12; ) {
            await new Promise(requestAnimationFrame);
            const now = el.getBoundingClientRect().left;
            still = now === x ? still + 1 : 0;
            x = now;
          }
        });
        return rock();
      };

      const card = ".scene-comets .landing-glass";
      const tilt = await page.locator(".comet").evaluate((el) => parseFloat(getComputedStyle(el).getPropertyValue("--tilt")));
      let previous = { x: -Infinity, down: 0 };
      let named = 0;
      for (const down of [0.8, 0.65, 0.5, 0.42, 0.1]) {
        const at = await holdAt(down);
        expect(at.x, "scrolling on moves it on").toBeGreaterThan(previous.x);
        if (previous.down) {
          const heading = (Math.atan2(at.down - previous.down, at.x - previous.x) * 180) / Math.PI;
          expect(Math.abs(heading - tilt), "the tails lie along its path").toBeLessThan(1);
        }
        previous = at;
        const name = page.locator("[data-comet-name]");
        if ((await name.evaluate((el) => Number(el.style.opacity))) === 0) continue;
        named++;
        const label = await rect(page, "[data-comet-name]");
        const box = await rect(page, card);
        expect(label.left, "name stays in the window").toBeGreaterThanOrEqual(0);
        expect(label.right, "name stays in the window").toBeLessThanOrEqual(size.width);
        expect(label.bottom, "name stays in its section").toBeLessThanOrEqual((await rect(page, ".scene-comets")).bottom);
        expect(label.left > box.right || label.top > box.bottom, "name clears the card").toBe(true);
      }
      expect(named, "the name is up from early on until it nears the side").toBe(4);
      expect(previous.x, "it leaves the window").toBeGreaterThan(size.width);
    });

    test("with motion turned down the comet rests, named", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/");
      await scrollToComet(page);
      const name = page.locator("[data-comet-name]");
      await expect(name).toBeVisible();
      const before = await rect(page, ".comet-rock");
      await page.waitForTimeout(400);
      expect(await rect(page, ".comet-rock")).toEqual(before);
      const label = await rect(page, "[data-comet-name]");
      const card = await rect(page, ".scene-comets .landing-glass");
      expect(label.right, "name stays in the window").toBeLessThanOrEqual(size.width);
      expect(label.left > card.right || label.top > card.bottom, "name clears the card").toBe(true);
    });
  });
}

/** A phone (its own layout), the tightest fit beside the words, and a window shorter than the drawing. */
for (const size of [
  { width: 390, height: 844 },
  { width: 1024, height: 768 },
  { width: 1280, height: 600 },
]) {
  test.describe(`constellation at ${size.width}x${size.height}`, () => {
    test.use({ viewport: size });

    /** The drawing for this screen size: the other one has no box. */
    const sky = (page: Page) => page.locator(".scene-constellations [aria-hidden] > div:visible");
    const labels = (page: Page) =>
      sky(page).locator("[data-in] p, p[data-in]").evaluateAll((els) =>
        els.map((el) => {
          // The words themselves: a block is as wide as its widest line.
          const words = document.createRange();
          words.selectNodeContents(el);
          const { top, bottom, left, right } = words.getBoundingClientRect();
          const shown = Number(getComputedStyle(el.closest("[data-in]")!).opacity);
          return { text: el.textContent, shown, top, bottom, left, right };
        })
      );

    test("the stars gather with the scroll and only with it, and everyone ends up named", async ({ page }) => {
      await page.goto("/");
      /** Puts the drawing's middle this far down the window; returns where its stars come to rest. */
      const holdAt = (down: number) =>
        sky(page).evaluate(async (el, to) => {
          const stars = () => Array.from(el.querySelectorAll<SVGElement>("[data-star]"), (s) => s.style.transform).join();
          let was = "";
          for (let still = 0; still < 12; ) {
            const r = el.getBoundingClientRect();
            const off = Math.round(r.top + r.height / 2 - to * window.innerHeight);
            if (off) window.scrollBy(0, off); // again if the sections above changed height
            await new Promise(requestAnimationFrame);
            still = stars() === was ? still + 1 : 0;
            was = stars();
          }
          return was;
        }, down);

      await holdAt(1.1);
      // Its motion loads after the page.
      await expect(sky(page).locator("[data-star]").first()).toHaveAttribute("style", /translate/, { timeout: 20_000 });
      const loose = await holdAt(1.02);
      const gathering = await holdAt(0.88);
      const finished = await holdAt(0.4);
      expect(new Set([loose, gathering, finished]).size, "scrolling on moves the stars").toBe(3);

      const names = await labels(page);
      expect(names).toHaveLength(14); // six people, the gold star's two lines, three groups' two each
      for (const [i, a] of names.entries()) {
        expect(a.shown, `${a.text} shows`).toBe(1);
        expect(a.left, `${a.text} stays in the window`).toBeGreaterThanOrEqual(0);
        expect(a.right, `${a.text} stays in the window`).toBeLessThanOrEqual(size.width);
        for (const b of names.slice(i + 1)) {
          const apart = a.right <= b.left || b.right <= a.left || a.bottom <= b.top + 3 || b.bottom <= a.top + 3;
          expect(apart, `${a.text} clears ${b.text}`).toBe(true);
        }
      }
      expect(await holdAt(0.88), "scrolling back undoes it").toBe(gathering);
    });

    test("with motion turned down it is finished from the start", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/");
      await sky(page).scrollIntoViewIfNeeded();
      await page.waitForTimeout(1000);
      expect((await labels(page)).every((label) => label.shown === 1), "everyone is named").toBe(true);
      expect(await sky(page).locator("[data-star][style]").count(), "no star has moved").toBe(0);
    });
  });
}

/** Laptops, a big screen, a landscape tablet, and a phone with its browser's bars showing. */
for (const size of [
  { width: 1280, height: 600 },
  { width: 1024, height: 768 },
  { width: 2560, height: 1440 },
  { width: 900, height: 700 },
  { width: 390, height: 664, screen: 844 },
]) {
  test.describe(`How it works at ${size.width}x${size.height}`, () => {
    test.use({
      viewport: { width: size.width, height: size.height },
      screen: { width: size.width, height: size.screen ?? size.height },
    });

    test("the story plays with the scroll and only with it, one step at a time", async ({ page }) => {
      await page.goto("/");
      test.skip(
        !(await page.evaluate(() => Boolean(document.createElement("canvas").getContext("webgl2")))),
        "this browser cannot draw the Earth, so it shows the story all at once"
      );
      /** Scrolls this far through it (0 to 1), and returns how everything looks once it rests. */
      const holdAt = (through: number) =>
        page.locator(".earth-story").evaluate(async (root, to) => {
          const moving = Array.from(root.querySelectorAll("[data-step], [data-card], [data-who], [data-note]"));
          const look = () => moving.map((el) => el.getAttribute("style")).join("|");
          let was = "";
          for (let still = 0; still < 12; ) {
            const { top, height } = root.getBoundingClientRect();
            const stage = root.querySelector("[data-stage]")!.clientHeight;
            const off = Math.round(top + to * (height - stage));
            if (off) window.scrollBy(0, off); // again if the sections above changed height
            await new Promise(requestAnimationFrame);
            still = look() === was ? still + 1 : 0;
            was = look();
          }
          return was;
        }, through);

      await holdAt(0);
      // Its motion loads after the page.
      await expect(page.locator("[data-card]")).toHaveAttribute("style", /translate/, { timeout: 20_000 });

      const looks: string[] = [];
      for (const [step, through] of [0.1, 0.42, 0.6, 0.8, 1].entries()) {
        looks.push(await holdAt(through));
        const shown = await page
          .locator("[data-step]")
          .evaluateAll((els) => els.map((el) => Number(getComputedStyle(el).opacity)));
        expect(shown, `only step ${step + 1} shows`).toEqual(shown.map((_, i) => (i === step ? 1 : 0)));
        const words = await rect(page, `[data-step] >> nth=${step}`);
        expect(words.top, "the words clear the header").toBeGreaterThanOrEqual((await rect(page, "header > div")).bottom);
        expect(words.bottom, "the words stay on screen").toBeLessThanOrEqual(size.height);
        if (!step) continue;
        const card = await rect(page, "[data-card]");
        expect(card.left, "the card stays on screen").toBeGreaterThanOrEqual(0);
        expect(card.right, "the card stays on screen").toBeLessThanOrEqual(size.width);
        expect(card.bottom, "the card stays on screen").toBeLessThanOrEqual(size.height);
        expect(card.left > words.right || card.top > words.bottom, "the card clears the words").toBe(true);
      }
      expect(await holdAt(0.42), "scrolling back undoes it").toBe(looks[1]);

      // Out of the pin first, where the link has somewhere to go.
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.goto("/#how");
      await expect(async () => {
        expect(Math.abs((await rect(page, ".earth-story")).top), "its link lands where it starts").toBeLessThan(2);
      }).toPass({ timeout: 10_000 });
    });

    test("with motion turned down the whole story shows at once", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/");
      const how = page.locator(".earth-story");
      await how.scrollIntoViewIfNeeded();
      await page.waitForTimeout(1000);
      for (const step of await how.locator("[data-step]").all()) await expect(step).toHaveCSS("opacity", "1");
      await expect(how.locator("img")).toBeVisible();
      await expect(how.locator("[data-card]")).toBeVisible();
      await expect(how.locator("canvas").first()).toBeHidden();
      expect(await how.locator("[data-step][style], [data-card][style]").count(), "nothing has moved").toBe(0);
    });
  });
}

/** Laptops, a big screen, a landscape tablet, phones, and a short and a sideways one, which are not held still. */
for (const size of [
  { width: 1280, height: 600 },
  { width: 1366, height: 768 },
  { width: 2560, height: 1440 },
  { width: 900, height: 700 },
  { width: 390, height: 664, screen: 844 },
  { width: 320, height: 568 },
  { width: 844, height: 390 },
]) {
  test.describe(`closing at ${size.width}x${size.height}`, () => {
    test.use({
      viewport: { width: size.width, height: size.height },
      screen: { width: size.width, height: size.screen ?? size.height },
    });
    const pinned = size.width < 1024 ? (size.screen ?? size.height) >= 700 : size.height >= 480;

    /** Every line of text in the closing and the answers under it, and which of the people it names, if any. */
    const text = (page: Page) =>
      page.locator(".scene-finale").evaluate((root) => {
        const els = root.querySelectorAll<HTMLElement>(".closing :is(h2, p, a), .closing-more :is(h3, p, button, input:not([tabindex]))");
        return Array.from(els).flatMap((el) => {
          const words = document.createRange();
          words.selectNodeContents(el);
          const boxes = el.matches("a, input, button") ? [el.getBoundingClientRect()] : Array.from(words.getClientRects());
          // A headline's line box is taller than its letters.
          const trim = el.matches("h2") ? 0.14 : 0;
          return boxes
            .filter((r) => r.width > 2)
            .map((r) => ({
              of: el.textContent || el.id,
              named: el.dataset.who !== undefined,
              shown: Number(getComputedStyle(el).opacity),
              left: r.left,
              right: r.right,
              top: r.top + r.height * trim,
              bottom: r.bottom - r.height * trim,
            }));
        });
      });
    const expectClear = async (page: Page) => {
      const all = await text(page);
      expect(new Set(all.filter((a) => a.named && a.shown === 1).map((a) => a.of)).size, "all three are named").toBe(3);
      const header = await rect(page, "header > div");
      for (const [i, a] of all.entries()) {
        expect(a.left, `${a.of} stays in the window`).toBeGreaterThanOrEqual(0);
        expect(a.right, `${a.of} stays in the window`).toBeLessThanOrEqual(size.width);
        if (a.named) expect(a.top, `${a.of} clears the header`).toBeGreaterThanOrEqual(header.bottom);
        for (const b of all.slice(i + 1)) {
          if (a.of === b.of) continue;
          const apart = a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1;
          expect(apart, `${a.of} clears ${b.of}`).toBe(true);
        }
      }
    };

    test("the stars gather with the scroll and only with it, and the names clear the words", async ({ page }) => {
      await page.goto("/");
      const names = page.locator(".closing-name");
      /** Puts the section's top this many window heights past the window's, and lets it rest. */
      const holdAt = (past: number) =>
        page.locator(".closing").evaluate(async (root, to) => {
          const look = () => Array.from(root.querySelectorAll("[data-who]"), (el) => el.getAttribute("style")).join("|");
          let was = "";
          for (let still = 0; still < 12; ) {
            const off = Math.round(root.getBoundingClientRect().top + to * window.innerHeight);
            if (off) window.scrollBy(0, off); // again if the sections above changed height
            await new Promise(requestAnimationFrame);
            still = look() === was ? still + 1 : 0;
            was = look();
          }
          return was;
        }, past);

      const [early, late, end] = pinned ? [0.5, 0.9, 1.4] : [-0.4, -0.2, 0];
      await holdAt(early);
      // Its motion loads after the page.
      await expect(names.first()).toHaveAttribute("style", /translate/, { timeout: 20_000 });
      const looks = [await holdAt(early), await holdAt(late), await holdAt(end)];
      expect(new Set(looks).size, "scrolling on moves the stars").toBe(3);
      await expectClear(page);
      if (pinned && size.height >= 600) {
        // The answers used to share this screen, and everything on it was squeezed.
        const [words, ask] = [await rect(page, ".closing-lead"), await rect(page, ".closing-ask")];
        expect(ask.bottom, "the button has room under it").toBeLessThanOrEqual(size.height - 32);
        expect((await rect(page, ".closing-more")).top, "the answers wait below").toBeGreaterThanOrEqual(size.height);
        expect(ask.top - words.bottom, "and room above it").toBeGreaterThanOrEqual(24);
      }
      expect(await holdAt(early), "scrolling back undoes it").toBe(looks[0]);

      // Out of the pin first, where the link has somewhere to go.
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.goto("/#cta");
      await expect(async () => {
        expect(Math.abs((await rect(page, ".closing")).top), "its link lands where it starts").toBeLessThan(2);
      }).toPass({ timeout: 10_000 });
    });

    /** How much of two patches of the footer's word is lit: the stem of its "i", and the hole in its "O". */
    const lit = (page: Page) =>
      page.locator("[data-word]").evaluate((word) => {
        const sky = document.querySelector<HTMLCanvasElement>(".closing-sky")!;
        const [to, at] = [word.getBoundingClientRect(), sky.getBoundingClientRect()];
        const dpr = sky.width / at.width;
        const share = (...[x, y, w, h]: number[]) => {
          const area = [to.left - at.left + x * to.width, to.top - at.top + y * to.height, w * to.width, h * to.height];
          const { data } = sky.getContext("2d")!.getImageData(...(area.map((v) => Math.round(v * dpr)) as [number, number, number, number]));
          return data.filter((v, i) => i % 4 === 3 && v > 60).length / (data.length / 4);
        };
        return { stem: share(0.77, 0.6, 0.03, 0.25), hole: share(0.13, 0.4, 0.03, 0.2) };
      });
    /** Goes this part of the way from the finished rings to the page's end, rests, and says what the sky looks like. */
    const settleAt = async (page: Page, part: number) => {
      const look = () =>
        page.locator(".closing").evaluate(async (root, part) => {
          const run = root.clientHeight - root.querySelector("[data-stage]")!.clientHeight;
          const from = root.getBoundingClientRect().top + window.scrollY + run;
          const y = Math.round(from + part * (document.documentElement.scrollHeight - window.innerHeight - from));
          if (Math.abs(window.scrollY - y) > 1) window.scrollTo({ top: y, behavior: "instant" });
          await new Promise((next) => setTimeout(next, 250));
          const sky = root.querySelector<HTMLCanvasElement>(".closing-sky")!;
          let sum = 7;
          for (const v of new Uint32Array(sky.getContext("2d")!.getImageData(0, 0, sky.width, sky.height).data.buffer)) sum = (sum * 31 + v) | 0;
          return sum;
        }, part);
      let was = await look();
      await expect(async () => {
        const [last, now] = [was, await look()];
        was = now;
        expect(now, "it comes to rest").toBe(last);
      }).toPass({ timeout: 15_000 });
      return was;
    };

    test("scrolling on, its stars write the footer's word, and the page is no taller for it", async ({ page }) => {
      await page.goto("/");
      await page.locator(".closing").scrollIntoViewIfNeeded();
      await expect(page.locator(".closing-name").first()).toHaveAttribute("style", /translate/, { timeout: 20_000 });

      const part = await settleAt(page, 0.6);
      expect((await lit(page)).stem, "the word is not there yet").toBeLessThan(0.05);
      const end = await settleAt(page, 1);
      const word = await lit(page);
      expect(word.stem, "the letters are filled").toBeGreaterThan(0.08);
      expect(word.hole, "and every star has landed").toBe(0);

      await page.waitForTimeout(1500);
      expect(await settleAt(page, 1), "nothing moves while the page is left alone").toBe(end);
      expect(await settleAt(page, 0.6), "scrolling back undoes it").toBe(part);

      // The sheets of stars slide down with the page, and must not stretch it.
      await settleAt(page, 1);
      const under = await page
        .locator("[data-word]")
        .evaluate((el) => document.documentElement.scrollHeight - window.scrollY - el.getBoundingClientRect().bottom);
      expect(Math.round(under), "the word ends the page").toBeLessThanOrEqual(size.width < 768 ? 106 : 62);
      const covered = await page.locator("footer a").evaluateAll((links) =>
        links.filter((el) => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return !el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        }).length
      );
      expect(covered, "and the header covers none of the footer's links").toBe(0);
    });

    test("with motion turned down the word is written from the start", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/");
      await page.locator(".closing").scrollIntoViewIfNeeded();
      await expect(page.locator(".closing-name").last()).toHaveCSS("opacity", "1", { timeout: 20_000 });
      await settleAt(page, 1);
      const word = await lit(page);
      expect(word.stem).toBeGreaterThan(0.08);
      expect(word.hole).toBe(0);
    });

    test("with motion turned down the stars are gathered from the start", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/#cta");
      await expect(page.locator(".closing-name").last()).toHaveCSS("opacity", "1", { timeout: 20_000 });
      await expectClear(page);
      expect(
        await page.locator(".closing").evaluate((el) => el.clientHeight - el.querySelector("[data-stage]")!.clientHeight),
        "nothing is held still"
      ).toBe(0);
    });
  });
}
