import { expect, test, type Page } from "@playwright/test";
import { createContact, ensureOnboarded, untilHydrated } from "./helpers";

/**
 * Sky to Earth and back: everyone's star flies to their city. What it looks like is measured in
 * smoke-earth-flight; this is that you can't confuse it, and that nothing of it is left behind.
 */
test.describe.configure({ mode: "serial" });

const run = String(Date.now()).slice(-6);
const tab = (page: Page, name: "Sky" | "Earth") => page.getByRole("tab", { name });
const sky = (page: Page) => page.locator("#constellation-sky");
const panel = (page: Page) => page.locator("#constellation-earth");
const places = (page: Page) => page.getByRole("button", { name: /^Places/ });

/** Every way the stars have set off since the page was opened. */
const flights = (page: Page) => page.evaluate(() => (window as unknown as { flights: string[] }).flights.join(" "));
const draws = (page: Page) => page.evaluate(() => document.createElement("canvas").getContext("webgl2") !== null);

async function open(page: Page) {
  await page.addInitScript(() => {
    const seen: string[] = [];
    let last = "";
    Object.assign(window, { flights: seen });
    new MutationObserver((all) => {
      for (const { target } of all) {
        const to = (target as HTMLElement).dataset.flight ?? "";
        // Development mounts everything twice, so the same flight can be heard of more than once.
        if (to && to !== last) seen.push(to);
        last = to;
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-flight"] });
  });
  await page.goto("/graph");
  // People you have only just added aren't in the sky until you ask for everyone.
  const star = page.locator(".react-flow__node-contact").first();
  await untilHydrated(
    async () => {
      const everyone = page.getByRole("button", { name: /^Show all \d+$/ });
      if (await everyone.isVisible()) await everyone.click();
    },
    () => expect(star).toBeVisible({ timeout: 5_000 })
  );
  // The sky opens with an animation of its own, and nobody leaves before it is over.
  await page.waitForFunction(
    () => {
      if (document.querySelector("[data-intro-reason]")) return false;
      for (let el = document.querySelector(".react-flow"); el; el = el.parentElement) if (getComputedStyle(el).opacity !== "1") return false;
      return true;
    },
    undefined,
    { timeout: 60_000 }
  );
}
/** The view it ended on is the whole page again, with nothing left over from the way there. */
async function settledOn(page: Page, view: "Sky" | "Earth") {
  await expect(tab(page, view)).toHaveAttribute("aria-selected", "true");
  await expect(panel(page)).not.toHaveAttribute("data-flight", { timeout: 15_000 });
  await expect(panel(page).locator("[aria-hidden] > canvas"), "no stars left in the air").toHaveCount(0);
  if (view === "Earth") {
    await expect(places(page)).toBeVisible();
    await expect(sky(page)).toBeHidden();
    await expect(sky(page)).toHaveAttribute("inert", "");
  } else {
    await expect(sky(page)).toBeVisible();
    await expect(sky(page)).not.toHaveAttribute("inert");
    await expect(panel(page)).toBeHidden();
    await expect(places(page)).toBeHidden();
  }
}
/** Off to the Earth, and in the air. */
async function setOff(page: Page) {
  await tab(page, "Earth").click();
  await expect(panel(page)).toHaveAttribute("data-flight", "earth", { timeout: 60_000 });
}

test("everyone flies to the Earth and back", async ({ page }) => {
  await ensureOnboarded(page);
  await createContact(page, `Ines Prado ${run}`, "Lisbon, Portugal");
  await createContact(page, `Omar Haddad ${run}`, "Toronto, Canada");
  await createContact(page, `Lena Vogt ${run}`);
  await open(page);
  await untilHydrated(
    () => tab(page, "Earth").click(),
    () => expect(tab(page, "Earth")).toHaveAttribute("aria-selected", "true", { timeout: 2_000 })
  );
  await settledOn(page, "Earth");
  await tab(page, "Sky").click();
  await settledOn(page, "Sky");
  if (await draws(page)) expect(await flights(page)).toBe("earth sky");
});

test("pressing the switch over and over ends on the view pressed last", async ({ page }) => {
  await open(page);
  for (const to of ["Earth", "Sky", "Earth", "Sky", "Earth"] as const) {
    await tab(page, to).click();
    await page.waitForTimeout(120);
  }
  await settledOn(page, "Earth");
  for (const to of ["Sky", "Earth", "Sky", "Earth", "Sky"] as const) {
    await tab(page, to).click();
    await page.waitForTimeout(120);
  }
  await settledOn(page, "Sky");
});

test("anything else you do on the way is there at once, and counts", async ({ page }) => {
  await open(page);
  test.skip(!(await draws(page)), "nobody flies without WebGL");
  await setOff(page);
  await expect(places(page)).toBeHidden();
  const box = (await panel(page).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height * 0.7];

  // The keyboard: Tab goes on to the first thing on the Earth. The cities have to be in first.
  await expect(panel(page).locator("[data-earth-scene]")).toHaveAttribute("data-ready", "true", { timeout: 60_000 });
  await page.keyboard.press("Tab");
  await expect(panel(page)).not.toHaveAttribute("data-flight", { timeout: 200 });
  await expect(places(page)).toBeFocused();
  await settledOn(page, "Earth");

  // The mouse, on the way back: the sky is dragged, not the Earth.
  const where = () => page.locator(".react-flow__viewport").evaluate((el) => (el as HTMLElement).style.transform);
  const before = await where();
  await tab(page, "Sky").click();
  await expect(panel(page)).toHaveAttribute("data-flight", "sky");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(panel(page)).not.toHaveAttribute("data-flight", { timeout: 200 });
  await page.mouse.move(x + 60, y - 40, { steps: 4 });
  await page.mouse.up();
  await settledOn(page, "Sky");
  expect(await where()).not.toBe(before);
});

test("turned round halfway, it goes back to the sky", async ({ page }) => {
  await open(page);
  test.skip(!(await draws(page)), "nobody flies without WebGL");
  await setOff(page);
  await expect(sky(page), "the sky is out of sight once it is dark").toBeHidden({ timeout: 60_000 });
  await tab(page, "Sky").click();
  await settledOn(page, "Sky");
  expect(await flights(page)).toBe("earth sky");
});

test("when the cities can't be loaded it says so, and trying again works", async ({ page }) => {
  await open(page);
  // "held" keeps the question on its way, so that the bad news can come at the worst moment.
  await page.evaluate(() => {
    const real = window.fetch;
    const line = { state: "held" as "held" | "down" | "up", held: [] as (() => void)[] };
    Object.assign(window, { line });
    window.fetch = (input, init) => {
      const asks = init?.method === "POST" && typeof init.body === "string" && /^\[\[("[0-9a-f-]{36}",?)*\]\]$/.test(init.body);
      if (!asks || line.state === "up") return real(input, init);
      return new Promise((_, fail) => {
        const drop = () => fail(new TypeError("Failed to fetch"));
        if (line.state === "down") drop();
        else line.held.push(drop);
      });
    };
  });
  type Line = { line: { state: string; held: (() => void)[] } };
  await tab(page, "Earth").click();
  await page.waitForFunction(() => (window as unknown as Line).line.held.length > 0, undefined, { timeout: 60_000 });
  await page.waitForTimeout(600);
  // It fails while everyone is on the way back to their place, and you are off to the Earth again.
  await page.evaluate(async () => {
    const { line } = window as unknown as Line;
    const press = (view: string) => document.getElementById(`constellation-${view}-tab`)!.click();
    const soon = () => new Promise((r) => setTimeout(r, 30));
    press("sky");
    await soon();
    line.state = "down";
    line.held.forEach((drop) => drop());
    await soon();
    press("earth");
  });
  const again = page.getByRole("button", { name: "Try again" });
  await expect(again).toBeVisible();
  await page.evaluate(() => ((window as unknown as Line).line.state = "up"));
  await again.click();
  await settledOn(page, "Earth");
});

test("the keyboard alone goes there and back", async ({ page }) => {
  await open(page);
  await tab(page, "Sky").focus();
  await page.keyboard.press("ArrowRight");
  await settledOn(page, "Earth");
  await expect(tab(page, "Earth")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await settledOn(page, "Sky");
  await expect(tab(page, "Sky")).toBeFocused();
});

test("nobody flies for someone who asked for less motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await tab(page, "Earth").click();
  await settledOn(page, "Earth");
  await tab(page, "Sky").click();
  await settledOn(page, "Sky");
  expect(await flights(page)).toBe("");
});

test("back from a profile is straight back to the city", async ({ page }) => {
  await open(page);
  await tab(page, "Earth").click();
  await settledOn(page, "Earth");
  await places(page).click();
  await page.getByRole("list", { name: "Cities where you know someone" }).getByRole("button", { name: /^Lisbon/ }).click();
  await page.getByRole("link", { name: new RegExp(`Ines Prado ${run}`) }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Ines Prado ${run}` })).toBeVisible({ timeout: 60_000 });
  const before = await flights(page);
  await page.goBack();
  await expect(page.getByRole("heading", { level: 2, name: /^Lisbon/ })).toBeVisible({ timeout: 60_000 });
  await settledOn(page, "Earth");
  expect(await flights(page), "nobody flew").toBe(before);
  // From there, everyone goes back to the sky as from anywhere else.
  await tab(page, "Sky").click();
  await settledOn(page, "Sky");
});
