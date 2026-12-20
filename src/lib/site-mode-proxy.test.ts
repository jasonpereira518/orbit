import "../../scripts/smoke/_env";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { TTL_MS, readStealthForProxy, resetProxyStealthCacheForTests } from "@/lib/site-mode-proxy";

const realUrl = process.env.DATABASE_URL;
const realStealth = process.env.SITE_STEALTH;

describe("readStealthForProxy", () => {
  beforeEach(() => {
    resetProxyStealthCacheForTests();
    process.env.DATABASE_URL = "postgres://test.invalid/db";
    delete process.env.SITE_STEALTH;
    mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  });
  afterEach(() => {
    mock.timers.reset();
    resetProxyStealthCacheForTests();
    if (realUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = realUrl;
    if (realStealth === undefined) delete process.env.SITE_STEALTH;
    else process.env.SITE_STEALTH = realStealth;
  });

  it("waits only for the first read, then answers from memory without reading again", async () => {
    let reads = 0;
    const read = async () => {
      reads++;
      return true;
    };
    assert.equal(await readStealthForProxy(read), true);
    mock.timers.tick(TTL_MS - 1);
    assert.equal(await readStealthForProxy(read), true);
    assert.equal(reads, 1);
  });

  it("past the TTL answers the old value at once and refreshes once in the background", async () => {
    let stored = true;
    let reads = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const read = async () => {
      reads++;
      if (reads > 1) await gate;
      return stored;
    };
    assert.equal(await readStealthForProxy(read), true);

    stored = false;
    mock.timers.tick(TTL_MS);
    // Both answer the cached value without waiting, and only one refresh starts.
    assert.equal(await readStealthForProxy(read), true);
    assert.equal(await readStealthForProxy(read), true);
    assert.equal(reads, 2);

    release();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(await readStealthForProxy(read), false);
  });

  it("keeps the last answer when a refresh fails", async () => {
    let fail = false;
    const read = async () => {
      if (fail) throw new Error("402 quota");
      return true;
    };
    assert.equal(await readStealthForProxy(read), true);
    fail = true;
    mock.timers.tick(TTL_MS);
    await readStealthForProxy(read);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(await readStealthForProxy(read), true);
  });

  it("without DATABASE_URL uses the env default and reads nothing", async () => {
    delete process.env.DATABASE_URL;
    process.env.SITE_STEALTH = "1";
    let reads = 0;
    assert.equal(
      await readStealthForProxy(async () => {
        reads++;
        return false;
      }),
      true
    );
    assert.equal(reads, 0);
  });
});
