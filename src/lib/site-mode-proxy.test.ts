import "../../scripts/smoke/_env";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { RETRY_MS, readStealthForProxy, resetProxyStealthCacheForTests } from "@/lib/site-mode-proxy";
import { TICK_MINUTES } from "@/lib/schedules";

const MINUTE_MS = 60_000;
const TICK_MS = TICK_MINUTES * MINUTE_MS;
/** Ten minutes before a scheduler mark, so "until the next mark" and "for a fixed time" differ. */
const START = 1000 * TICK_MS - 10 * MINUTE_MS;

const realUrl = process.env.DATABASE_URL;
const realStealth = process.env.SITE_STEALTH;

describe("readStealthForProxy", () => {
  beforeEach(() => {
    resetProxyStealthCacheForTests();
    process.env.DATABASE_URL = "postgres://test.invalid/db";
    delete process.env.SITE_STEALTH;
    mock.timers.enable({ apis: ["Date"], now: START });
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
    mock.timers.tick(10 * MINUTE_MS - 1);
    assert.equal(await readStealthForProxy(read), true);
    assert.equal(reads, 1);
  });

  // The Nov and Dec 2026 outages: a monitor loaded a page every minute, a read every five minutes
  // followed, and a database that sleeps after five idle minutes never slept.
  it("a page loaded every minute reads the database only beside a scheduler tick", async () => {
    const readAt: number[] = [];
    const read = async () => {
      readAt.push(Date.now());
      return false;
    };
    await readStealthForProxy(read);
    for (let minute = 0; minute < 180; minute++) {
      mock.timers.tick(MINUTE_MS);
      await readStealthForProxy(read);
      await new Promise((resolve) => setImmediate(resolve));
    }
    const refreshes = readAt.slice(1);
    assert.equal(refreshes.length, 6);
    for (const at of refreshes) assert.ok(at % TICK_MS < MINUTE_MS, `read ${at % TICK_MS} ms after a mark`);
  });

  it("after a scheduler mark answers the old value at once and refreshes once in the background", async () => {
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
    mock.timers.tick(10 * MINUTE_MS);
    // Both answer the cached value without waiting, and only one refresh starts.
    assert.equal(await readStealthForProxy(read), true);
    assert.equal(await readStealthForProxy(read), true);
    assert.equal(reads, 2);

    release();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(await readStealthForProxy(read), false);
  });

  it("keeps the last answer when a refresh fails, and tries again in minutes", async () => {
    let fail = false;
    let reads = 0;
    const read = async () => {
      reads++;
      if (fail) throw new Error("402 quota");
      return true;
    };
    assert.equal(await readStealthForProxy(read), true);
    fail = true;
    mock.timers.tick(10 * MINUTE_MS);
    await readStealthForProxy(read);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(await readStealthForProxy(read), true);
    assert.equal(reads, 2);
    mock.timers.tick(RETRY_MS);
    await readStealthForProxy(read);
    assert.equal(reads, 3);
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
