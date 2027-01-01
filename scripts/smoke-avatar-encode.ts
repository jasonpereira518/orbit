/**
 * Avatar encoder smoke tests.
 *
 * On Vercel `sharp` lives in exactly one function, `/api/avatars/encode`, and every other
 * function encodes photos by calling it (see `src/lib/avatar-encode.ts`). This guards both
 * halves: the route itself (fail-closed auth, decode, the error statuses) and the caller
 * (`downloadAndPersistAvatar` with `VERCEL` set), including what it stores when the encoder
 * is down — an unresized photo, never a lost one and never a thrown error.
 *
 * It also guards the two ways the encoder once failed unseen (Sep to Dec 2026, every call):
 * the files `next.config.ts` ships with it must be enough to load `sharp`, and a `sharp` that
 * cannot load must be reported, not answered as if the photo were bad. And it fails when any
 * other file loads `sharp`: capture photos and logo colors did, and got nothing on Vercel.
 *
 * No server: the route handler is called directly, and `fetch` is stubbed to hand the
 * caller's request to it.
 */
import { execFileSync } from "node:child_process";
import { cpSync, globSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { NextConfig } from "next";
import sharp from "sharp";
import { POST } from "../src/app/api/avatars/encode/route";
import {
  downloadAndPersistAvatar,
  isTruncatedJpeg,
  largerLinkedInPhotoUrl,
} from "../src/lib/contact-avatar";
import {
  ENCODER_SECRET as SECRET,
  ENCODER_URL,
  ON_VERCEL,
  reportsFrom,
  setSharp,
  withEncoderStub,
  withEnv,
  type EncoderStub,
} from "./smoke/image-encoder";

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(`FAIL: ${message}`);
  console.log(`  ok  ${message}`);
}

function post(body: Uint8Array | Buffer, headers: Record<string, string> = {}, query = "") {
  return POST(
    new Request(`${ENCODER_URL}${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", ...headers },
      body: new Uint8Array(body),
    })
  );
}

const bearer = { Authorization: `Bearer ${SECRET}` };

/**
 * Copy what `next.config.ts` adds to the encoder's function into an empty folder, and encode a
 * photo there. Off Vercel the whole of node_modules is in reach, so nothing else would notice a
 * package missing from that list. The folder is outside the repo for the same reason.
 */
async function encodeWithShippedFiles(): Promise<string> {
  let includes: string[] = [];
  await withEnv({ VERCEL: "1" }, async () => {
    const config = (await import("../next.config")).default as NextConfig;
    includes = config.outputFileTracingIncludes?.["/api/avatars/encode"] ?? [];
  });
  assert(includes.length > 0, "next.config.ts lists files for the encoder on Vercel");

  const root = path.resolve(import.meta.dirname, "..");
  const dir = mkdtempSync(path.join(tmpdir(), "orbit-smoke-encoder-"));
  try {
    for (const file of globSync(includes, { cwd: root, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const from = path.join(file.parentPath, file.name);
      cpSync(from, path.join(dir, path.relative(root, from)));
    }
    const script = `
      import sharp from "sharp";
      const photo = await sharp({ create: { width: 600, height: 400, channels: 3, background: "teal" } }).jpeg().toBuffer();
      const { data, info } = await sharp(photo).resize(384, 384).jpeg({ mozjpeg: true }).toBuffer({ resolveWithObject: true });
      console.log(info.format, info.width, info.height, data.length > 0);
    `;
    return execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, NODE_PATH: "", NODE_OPTIONS: "" },
      stdio: "pipe",
    }).trim();
  } catch (err) {
    const stderr = String((err as { stderr?: unknown }).stderr ?? err);
    return /^.*Error.*$/m.exec(stderr)?.[0] ?? stderr;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Shipped files that load `sharp` themselves: not tests, nor a type-only import, which is erased. */
function filesLoadingSharp(): string[] {
  const root = path.resolve(import.meta.dirname, "..");
  return globSync("src/**/*.{ts,tsx}", { cwd: root })
    .filter((file) => !/\.test\.tsx?$/.test(file))
    .filter((file) =>
      /(?:^\s*import\s+(?!type\b)[^;]*?from\s*|\bimport\(\s*|\brequire\(\s*)["']sharp["']/m.test(readFileSync(path.join(root, file), "utf8"))
    )
    .map((file) => file.replaceAll("\\", "/"));
}

async function dimensions(dataUrl: string) {
  const match = /^data:(image\/[a-z]+);base64,(.+)$/.exec(dataUrl);
  assert(match, "the stored photo is an inline data URL");
  const meta = await sharp(Buffer.from(match![2], "base64")).metadata();
  return { width: meta.width, height: meta.height, format: meta.format, type: match![1] };
}

async function main() {
  console.log("packaging");
  const shipped = await encodeWithShippedFiles();
  assert(shipped === "jpeg 384 384 true", `the files shipped with the encoder can encode a JPEG (${shipped})`);
  const loaders = filesLoadingSharp();
  assert(loaders.join() === "src/lib/avatar-encode.ts", `only the encoder loads sharp; others call encodeImage (${loaders})`);

  // A photo bigger than the 384px avatar, small enough to inline unresized (the fallback).
  const photo = await sharp({
    create: { width: 600, height: 400, channels: 3, background: { r: 30, g: 120, b: 200 } },
  })
    .jpeg({ quality: 80 })
    .toBuffer();
  // Noise does not compress: well past MAX_PERSIST_BYTES (220KB) as raw bytes.
  const noise = await sharp({
    create: {
      width: 900,
      height: 900,
      channels: 3,
      background: { r: 128, g: 128, b: 128 },
      noise: { type: "gaussian", mean: 128, sigma: 60 },
    },
  })
    .jpeg({ quality: 95 })
    .toBuffer();

  // A real-looking photo that stopped arriving partway: a progressive JPEG cut at 55%.
  const progressive = await sharp(photo).jpeg({ quality: 85, progressive: true }).toBuffer();
  const cut = progressive.subarray(0, Math.floor(progressive.length * 0.55));

  // The photos are served over HTTP: a `data:` URL already counts as a durable avatar, so
  // `downloadAndPersistAvatar` would hand it back without encoding anything.
  const server = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "image/jpeg" });
    res.end(req.url === "/noise.jpg" ? noise : req.url === "/cut.jpg" ? cut : photo);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const photoUrl = `${origin}/photo.jpg`;
  const noiseUrl = `${origin}/noise.jpg`;
  const cutUrl = `${origin}/cut.jpg`;
  // The fixture server is on loopback, which the production SSRF guard refuses, so photos
  // are fetched through the unguarded seam (still `globalThis.fetch`, so the stubs apply).
  const loopback = { fetch: (url: string, init: RequestInit) => fetch(url, init) };

  try {
  // First, before anything here loads `sharp` through the encoder: a loaded module stays loaded.
  console.log("sharp cannot load");
  setSharp("nowhere");
  await withEnv({ ...ON_VERCEL, NODE_ENV: "production" }, async () => {
    const reports = await reportsFrom(async () => {
      assert((await post(photo, bearer)).status === 503, "a good photo: 503, not the 422 of a bad one");
    });
    assert(
      reports.length === 1 && reports[0].includes("detect-libc"),
      "the encoder reports it, naming what is missing"
    );

    const broken: EncoderStub = { calls: [], mode: "route" };
    await withEncoderStub(broken, async () => {
      let stored: string | null = null;
      const seen = await reportsFrom(async () => {
        stored = await downloadAndPersistAvatar("c6", photoUrl, loopback);
      });
      assert(seen.some((r) => r.startsWith("[orbit:avatar.encode]")), "the caller reports the encoder as unavailable");
      assert((await dimensions(stored!)).width === 600, "and keeps the photo, unresized");
    });
  });
  await withEnv({ ...ON_VERCEL, VERCEL: undefined }, async () => {
    const seen = await reportsFrom(async () => {
      await downloadAndPersistAvatar("c7", photoUrl, loopback);
    });
    assert(seen.some((r) => r.startsWith("[orbit:avatar.encode]")), "off Vercel it is reported too");
  });
  setSharp("encoder");

  await withEnv({ CRON_SECRET: SECRET, NODE_ENV: "production" }, async () => {
    console.log("route");
    assert((await post(photo)).status === 401, "no bearer: 401");
    assert(
      (await post(photo, { Authorization: "Bearer not-the-secret" })).status === 401,
      "wrong bearer: 401"
    );

    const ok = await post(photo, bearer);
    assert(ok.status === 200, "valid bearer + image: 200");
    assert(ok.headers.get("content-type") === "image/jpeg", "answers image/jpeg");
    const meta = await sharp(Buffer.from(await ok.arrayBuffer())).metadata();
    assert(meta.width === 384 && meta.height === 384 && meta.format === "jpeg", "a 384x384 JPEG");

    const capture = await sharp(Buffer.from(await (await post(photo, bearer, "?as=capture")).arrayBuffer())).metadata();
    assert(capture.width === 600 && capture.height === 400 && capture.format === "jpeg", "as=capture: a JPEG, neither cropped nor enlarged");
    const pixels = Buffer.from(await (await post(photo, bearer, "?as=icon")).arrayBuffer());
    assert(pixels.length === 48 * 32 * 4, "as=icon: raw RGBA pixels, 48 on the long edge");
    for (const as of ["poster", "toString", ""]) {
      assert((await post(photo, bearer, `?as=${as}`)).status === 400, `as=${as || "(empty)"}: 400, never some other size`);
    }

    const undecodable = await reportsFrom(async () => {
      assert((await post(Buffer.from("not an image at all"), bearer)).status === 422, "garbage bytes: 422");
      assert((await post(cut, bearer)).status === 422, "a photo cut off mid-download: 422");
    });
    assert(undecodable.length === 0, "a bad photo is not reported as a broken encoder");
    assert((await post(Buffer.alloc(0), bearer)).status === 422, "empty body: 422");
    assert(
      (await post(Buffer.alloc(5_000_001, 1), bearer)).status === 413,
      "over the input limit: 413"
    );
  });

  // Fail-closed: a deployment that lost CRON_SECRET must refuse, not open the door.
  await withEnv({ CRON_SECRET: undefined, NODE_ENV: "production", VERCEL: "1" }, async () => {
    assert((await post(photo)).status === 401, "no CRON_SECRET on Vercel: 401 to everyone");
  });

  console.log("caller, encoder up");
  await withEnv(
    ON_VERCEL,
    async () => {
      const up: EncoderStub = { calls: [], mode: "route" };
      await withEncoderStub(up, async () => {
        const stored = await downloadAndPersistAvatar("c1", photoUrl, loopback);
        assert(stored, "a photo is stored");
        assert(up.calls.length === 1, "one call to the encoder route");
        assert(up.calls[0].headers.get("authorization") === `Bearer ${SECRET}`, "it presents the bearer");
        const d = await dimensions(stored!);
        assert(d.width === 384 && d.height === 384, "and what is stored is the encoder's 384x384 output");
      });

      // The encoder failing must degrade to the unresized photo, exactly as an undecodable
      // image always has — not throw, and not lose the photo.
      for (const mode of ["500", "422", "network"] as const) {
        const down: EncoderStub = { calls: [], mode };
        await withEncoderStub(down, async () => {
          let stored: string | null = null;
          const seen = await reportsFrom(async () => {
            stored = await downloadAndPersistAvatar("c2", photoUrl, loopback);
          });
          assert(stored, `encoder ${mode}: the photo is still stored`);
          assert(seen.length === (mode === "422" ? 0 : 1), `encoder ${mode}: ${mode === "422" ? "not a fault, not reported" : "reported"}`);
          const d = await dimensions(stored!);
          assert(d.width === 600 && d.height === 400, `encoder ${mode}: stored unresized`);
        });
      }

      // ...but only while the raw photo is small enough to keep.
      const down: EncoderStub = { calls: [], mode: "500" };
      await withEncoderStub(down, async () => {
        const stored = await downloadAndPersistAvatar("c3", noiseUrl, loopback);
        assert(stored === null, "encoder down + an oversized photo: no photo, not a crash");
      });
    }
  );

  console.log("caller, local");
  setSharp("everywhere");
  await withEnv({ VERCEL: undefined, BLOB_READ_WRITE_TOKEN: undefined, BLOB_STORE_ID: undefined }, async () => {
    const local: EncoderStub = { calls: [], mode: "route" };
    await withEncoderStub(local, async () => {
      const stored = await downloadAndPersistAvatar("c4", photoUrl, loopback);
      assert(stored, "a photo is stored");
      assert(local.calls.length === 0, "off Vercel there is no HTTP hop: sharp is called directly");
      const d = await dimensions(stored!);
      assert(d.width === 384 && d.height === 384, "and it is still 384x384");

      // A photo that was cut off must never be stored raw: it would show as a blocky,
      // half-drawn face forever. Not stored at all, so the next source gets its turn.
      assert(isTruncatedJpeg(cut) && !isTruncatedJpeg(photo), "the fixture is truncated, the real photo is not");
      assert(
        (await downloadAndPersistAvatar("c5", cutUrl, loopback)) === null,
        "a truncated JPEG is refused, not stored raw"
      );
    });
  });

  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log("larger LinkedIn size");
  const small =
    "https://media.licdn.com/dms/image/v2/D4E03AQ/profile-displayphoto-shrink_100_100/profile-displayphoto-shrink_100_100/0/1?e=1&t=abc";
  assert(
    largerLinkedInPhotoUrl(small)?.includes("profile-displayphoto-shrink_800_800/profile-displayphoto-shrink_800_800/0/1?e=1&t=abc"),
    "both size segments are raised and the signed query is kept"
  );
  assert(largerLinkedInPhotoUrl(small.replaceAll("100_100", "800_800")) === null, "already 800px: left alone");
  assert(largerLinkedInPhotoUrl("https://example.com/profile-displayphoto-shrink_100_100/x") === null, "not LinkedIn: left alone");
  assert(largerLinkedInPhotoUrl("https://media.licdn.com/dms/image/v2/x/company-logo_100_100/y") === null, "not a profile photo: left alone");

  console.log("avatar encoder smoke tests passed");
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
