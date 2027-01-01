import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { test } from "node:test";
import sharp from "sharp";

/** The committed pictures of the email header. They are read, not drawn again: drawing is slow. */
const SUNRISE = "public/brand/mail-sunrise-1.jpg";
const STARS = "public/brand/mail-stars-1.png";

test("the sunrise is twice its display size, light enough, and starts in the header's colour", async () => {
  const sunrise = sharp(SUNRISE);
  const { width, height } = await sunrise.metadata();
  assert.deepEqual({ width, height }, { width: 1200, height: 344 });
  assert.ok(statSync(SUNRISE).size < 150_000);
  // #050a1c, so there is no seam under the header's cell.
  const top = await sunrise.extract({ left: 0, top: 0, width: 1200, height: 4 }).raw().toBuffer();
  for (let i = 0; i < top.length; i += 3) {
    [5, 10, 28].forEach((c, j) => assert.ok(Math.abs(top[i + j] - c) <= 4, `${top[i + j]} is not near ${c}`));
  }
});

test("the stars are the size of the header's background and weigh next to nothing", async () => {
  const { width, height } = await sharp(STARS).metadata();
  assert.deepEqual({ width, height }, { width: 620, height: 260 });
  assert.ok(statSync(STARS).size < 20_000);
});

test("the stars are see-through, so the headline sits on whatever color a mail app gives the cell", async () => {
  const stars = sharp(STARS);
  assert.equal((await stars.metadata()).hasAlpha, true);
  const alpha = await stars.extractChannel("alpha").raw().toBuffer();
  const at = (x: number, y: number) => alpha[y * 620 + x];
  assert.deepEqual([at(0, 0), at(619, 0), at(0, 259), at(619, 259)], [0, 0, 0, 0]);
  assert.ok(alpha.some((a) => a > 0), "there are stars");
  assert.ok(alpha.filter((a) => a === 0).length > alpha.length * 0.95, "and little else");
});
