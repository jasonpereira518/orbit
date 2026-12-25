/**
 * Renders the still Earth for "How it works" (src/components/landing/how-it-works/earth.webp) with
 * the same code that draws it live, so the two match. Run it again after changing earth-gl.ts or
 * STILL in earth-place.ts:
 *
 *   npx tsx scripts/brand/landing-earth-still.ts
 */
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import sharp from "sharp";
import ts from "typescript";
import { STILL } from "../../src/components/landing/earth-place";

const SIZE = 1088; // twice the widest it is shown
const LANDING = "src/components/landing";

const base64 = (data: string | Buffer) => Buffer.from(data).toString("base64");

async function main() {
  const { outputText } = ts.transpileModule(readFileSync(`${LANDING}/earth-gl.ts`, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
  });
  const k = SIZE / 100;
  const earth = { ...STILL, x: STILL.x * k, y: STILL.y * k, r: STILL.r * k };
  const browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage();
  await page.setContent(`<canvas style="width:${SIZE}px;height:${SIZE}px"></canvas>`);
  const png = await page.evaluate<string>(`(async () => {
    const { earthPainter } = await import("data:text/javascript;base64,${base64(outputText)}");
    const canvas = document.querySelector("canvas");
    const painter = earthPainter(canvas);
    await painter.load("data:image/webp;base64,${base64(readFileSync("public/landing/earth/earth-color-4096.webp"))}");
    painter.draw(${JSON.stringify(earth)}, [-0.62, 0.62, 0.02]);
    return canvas.toDataURL("image/png");
  })()`);
  await browser.close();
  const file = `${LANDING}/how-it-works/earth.webp`;
  const { size } = await sharp(Buffer.from(png.split(",")[1], "base64")).webp({ quality: 80 }).toFile(file);
  console.log(`${file}: ${Math.round(size / 1024)} KB`);
}

void main();
