import { readFileSync } from "node:fs";
import { expect, test, type Page, type Request } from "@playwright/test";
import { createContact, ensureOnboarded, untilHydrated } from "./helpers";

/**
 * A picture of your Earth to share: made in the browser, saved, copied, or handed to a phone's own
 * share menu. Without a graphics card there is no Earth and no button, as in `08-earth.spec.ts`.
 */
const share = (page: Page) => page.getByRole("button", { name: "Share your Earth" });
const sheet = (page: Page) => page.getByRole("dialog", { name: "Share your Earth" });

async function openEarth(page: Page) {
  await page.goto("/graph");
  const earth = page.getByRole("tab", { name: "Earth" });
  await untilHydrated(
    () => earth.click(),
    () => expect(earth).toHaveAttribute("aria-selected", "true", { timeout: 5_000 })
  );
  await expect(page.locator("[data-earth-scene]")).toHaveAttribute("data-ready", "true", { timeout: 60_000 });
}
/**
 * What any Orbit page sends by itself, whenever it likes: page visits, who is here, and short lists of
 * plain text, such as the look for new cloud notes five seconds after opening. None can hold a picture:
 * one sent as a file has no text to read here, and one written out as text is far longer.
 */
function ownSmallTalk(r: Request) {
  const body = r.postData();
  return ["/api/p/v", "/api/presence"].includes(new URL(r.url()).pathname) || (body !== null && /^[[{]/.test(body) && body.length < 2_000);
}
const png = (bytes: Buffer) => ({ is: bytes.subarray(1, 4).toString() === "PNG", w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20) });

test("a picture of your Earth, to save or to copy", async ({ page, context, browserName }) => {
  test.skip(browserName !== "chromium");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await ensureOnboarded(page);
  await createContact(page, `Nuno Reis ${String(Date.now()).slice(-6)}`, "Lisbon, Portugal");
  await openEarth(page);

  const sent: string[] = [];
  const watch = (r: Request) => void (r.method() !== "GET" && !ownSmallTalk(r) && sent.push(`${r.method()} ${r.url()}`));
  page.on("request", watch);
  await share(page).click();
  const box = sheet(page);
  await expect(box.getByText("Cities and counts only. No names of people.")).toBeVisible();
  await expect(box.getByRole("img", { name: /^Your Earth: [\d,]+ (person|people), [\d,]+ (city|cities)$/ })).toBeVisible({ timeout: 30_000 });
  await expect(box.getByRole("button", { name: "Share", exact: true }), "a computer has no share menu worth opening").toHaveCount(0);

  const [file] = await Promise.all([page.waitForEvent("download"), box.getByRole("button", { name: "Save picture" }).click()]);
  expect(file.suggestedFilename()).toBe("my-earth.png");
  expect(png(readFileSync(await file.path()))).toEqual({ is: true, w: 1080, h: 1350 });

  await box.getByRole("button", { name: "Copy" }).click();
  await expect(box.getByRole("button", { name: "Copied" })).toBeVisible();
  const kinds = await page.evaluate(async () => (await navigator.clipboard.read()).flatMap((i) => i.types));
  expect(kinds).toContain("image/png");
  page.off("request", watch);
  expect(sent, "nothing leaves the computer").toEqual([]);

  // Escape closes it, back to the button, and the Earth is still where it was.
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  await expect(share(page)).toBeFocused();
});

test("when the picture can't be made, it says so and tries again", async ({ page }) => {
  await ensureOnboarded(page);
  await createContact(page, `Nuno Reis ${String(Date.now()).slice(-6)}`, "Lisbon, Portugal");
  await openEarth(page);
  await page.evaluate(() => {
    const real = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (done) {
      HTMLCanvasElement.prototype.toBlob = real;
      done(null);
    };
  });
  await share(page).click();
  const box = sheet(page);
  await expect(box.getByRole("alert")).toHaveText(/^Couldn’t make the picture/, { timeout: 30_000 });
  await expect(box.getByRole("button", { name: "Save picture" })).toBeDisabled();
  await box.getByRole("button", { name: "Try again" }).click();
  await expect(box.getByRole("img", { name: /^Your Earth/ })).toBeVisible({ timeout: 30_000 });
  await expect(box.getByRole("alert")).toHaveCount(0);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
  test("the phone's own share menu gets the picture, and nothing is in the way", async ({ page }) => {
    await page.addInitScript(() => {
      const got: unknown[] = [];
      Object.assign(window, { got });
      Object.assign(navigator, {
        canShare: (d: ShareData) => Boolean(d.files?.length),
        share: async (d: ShareData) => {
          got.push(...(d.files ?? []).map((f) => [f.name, f.type, f.size > 50_000]), Object.keys(d).join());
          if (got.length > 2) throw new DOMException("They closed it", "AbortError");
        },
      });
    });
    await ensureOnboarded(page);
    await createContact(page, `Nuno Reis ${String(Date.now()).slice(-6)}`, "Lisbon, Portugal");
    await createContact(page, `Rita Remote ${String(Date.now()).slice(-6)}`, "Remote");
    await openEarth(page);

    // Four buttons and "3 with no city yet" on one row.
    const [pill, further] = await Promise.all([page.getByRole("button", { name: /no city yet$/ }).boundingBox(), page.getByRole("button", { name: "Go further out" }).boundingBox()]);
    expect(pill!.x + pill!.width, "beside each other, not over").toBeLessThanOrEqual(further!.x - 4);

    await share(page).click();
    const box = sheet(page);
    await expect(box.getByRole("img", { name: /^Your Earth/ })).toBeVisible({ timeout: 30_000 });
    const button = box.getByRole("button", { name: "Share", exact: true });
    await expect(button).toBeInViewport({ ratio: 1 });
    await expect(box.getByRole("button", { name: "Save picture" })).toBeInViewport({ ratio: 1 });
    await button.click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { got: unknown[] }).got)).toEqual([["my-earth.png", "image/png", true], "files"]);
    await button.click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { got: unknown[] }).got.length)).toBe(4);
    await expect(box.getByRole("alert"), "closing the menu is not an error").toHaveCount(0);
  });
});
