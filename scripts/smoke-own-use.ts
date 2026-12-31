/**
 * When a person themselves last used Orbit (`user_settings.last_used_at`).
 *
 * "It's been a while" emails are sent from this column, so the negative checks matter most:
 * a background job or an API key that wrote it would keep a quiet account looking busy, and
 * nobody would notice.
 *
 * Clerk's `auth()` is stubbed through `require.cache`, as in smoke-extension-auth.
 *
 * Run: npx tsx scripts/smoke-own-use.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

import { createRequire } from "node:module";
import { eq, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import { userSettings } from "../src/db/schema";
import { checker } from "./smoke/check";
import { fakeUserId, purgeUsers } from "./smoke/factories";

const nodeRequire = createRequire(__filename);

const clerk = { userId: null as string | null };
{
  const path = nodeRequire.resolve("@clerk/nextjs/server");
  const real = nodeRequire("@clerk/nextjs/server") as Record<string, unknown>;
  const Module = nodeRequire("node:module") as new (id: string) => {
    filename: string;
    loaded: boolean;
    exports: unknown;
  };
  const stub = new Module(path);
  stub.filename = path;
  stub.loaded = true;
  stub.exports = { ...real, auth: async () => ({ userId: clerk.userId }) };
  (nodeRequire.cache as Record<string, unknown>)[path] = stub;
}

// Loaded through `require` after the stub is planted, so they bind to it.
const { requireExtensionUser, DEV_SECRET_HEADER } =
  nodeRequire("../src/lib/extension/auth") as typeof import("../src/lib/extension/auth");
const { assertAccountUsable } = nodeRequire("../src/lib/api/auth") as typeof import("../src/lib/api/auth");
const { recordHeartbeat } = nodeRequire("../src/lib/presence") as typeof import("../src/lib/presence");
const { ensureUserSettings } =
  nodeRequire("../src/lib/user-settings") as typeof import("../src/lib/user-settings");
const { stampOwnUse } = nodeRequire("../src/lib/own-use") as typeof import("../src/lib/own-use");

const ASSISTANT = fakeUserId("ownuse_assistant");
const TAB = fakeUserId("ownuse_tab");
const THROTTLE = fakeUserId("ownuse_throttle");
const EXTENSION = fakeUserId("ownuse_extension");
const EXTENSION_DEV = fakeUserId("ownuse_extension_dev");
const SUSPENDED = fakeUserId("ownuse_suspended");
const ALL = [ASSISTANT, TAB, THROTTLE, EXTENSION, EXTENSION_DEV, SUSPENDED];

const env = process.env as Record<string, string | undefined>;

async function row(userId: string) {
  const db = await getDb();
  return db.query.userSettings.findFirst({ where: eq(userSettings.userId, userId) });
}
const lastUsed = async (userId: string) => (await row(userId))?.lastUsedAt ?? null;

/** The extension and MCP stamps are not awaited by the request, so wait for the write to land. */
async function stamped(userId: string): Promise<boolean> {
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await lastUsed(userId)) !== null) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
}

run(async () => {
  const t = checker();
  const db = await getDb();
  await purgeUsers(db, ALL);
  env.ORBIT_DEMO_DATA = "off";
  delete env.ADMIN_USER_IDS;

  try {
    await ensureUserSettings(ASSISTANT); // what every background job does
    t.check("a background job does not count", (await lastUsed(ASSISTANT)) === null);

    // A free account is refused the API by the paywall, which comes after the place the stamp
    // is made, so a stamp that forgot to ask about the surface would still show here.
    await assertAccountUsable(ASSISTANT, { surface: "api" }).catch(() => {});
    t.check("neither does an API key", (await lastUsed(ASSISTANT)) === null);
    await assertAccountUsable(ASSISTANT).catch(() => {});
    t.check("nor a caller that names no surface", (await lastUsed(ASSISTANT)) === null);

    await assertAccountUsable(ASSISTANT, { surface: "mcp" });
    t.check("a connected assistant does", await stamped(ASSISTANT));

    await ensureUserSettings(SUSPENDED);
    await db.update(userSettings).set({ suspendedAt: new Date() }).where(eq(userSettings.userId, SUSPENDED));
    await assertAccountUsable(SUSPENDED, { surface: "mcp" }).catch(() => {});
    t.check("a refused assistant does not", (await lastUsed(SUSPENDED)) === null);

    await ensureUserSettings(TAB);
    await recordHeartbeat(TAB);
    const beaten = await row(TAB);
    t.check(
      "so does an open, visible tab",
      Boolean(beaten?.lastUsedAt) && Boolean(beaten?.lastActiveAt)
    );

    env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_smoke_not_real";
    clerk.userId = EXTENSION;
    await requireExtensionUser(new Request("http://localhost/api/extension/me"));
    t.check("so does the extension", await stamped(EXTENSION));

    clerk.userId = SUSPENDED;
    await requireExtensionUser(new Request("http://localhost/api/extension/me")).catch(() => {});
    t.check("a refused extension request does not", (await lastUsed(SUSPENDED)) === null);

    env.NODE_ENV = "development";
    env.EXTENSION_DEV_SECRET = "smoke-own-use-dev-secret-not-real";
    env.EXTENSION_DEV_USER_ID = EXTENSION_DEV;
    await requireExtensionUser(
      new Request("http://localhost/api/extension/me", {
        headers: { [DEV_SECRET_HEADER]: env.EXTENSION_DEV_SECRET },
      })
    );
    t.check("the extension on the local dev secret counts too", await stamped(EXTENSION_DEV));
    delete env.NODE_ENV;

    await ensureUserSettings(THROTTLE);
    const updatedAt = (await row(THROTTLE))!.updatedAt.getTime();
    const first = new Date("2031-03-03T10:00:00Z");
    const later = (minutes: number) => new Date(first.getTime() + minutes * 60_000);
    await stampOwnUse(THROTTLE, null, first);
    await stampOwnUse(THROTTLE, first, later(14));
    t.check("written at most every 15 minutes", (await lastUsed(THROTTLE))?.getTime() === first.getTime());
    // Requests that arrive together all hold the row as it was before any of them wrote.
    await stampOwnUse(THROTTLE, null, later(14));
    t.check("even for a caller holding an older row", (await lastUsed(THROTTLE))?.getTime() === first.getTime());
    await stampOwnUse(THROTTLE, first, later(15));
    t.check("written again after 15 minutes", (await lastUsed(THROTTLE))?.getTime() === later(15).getTime());
    t.check("updated_at is left alone", (await row(THROTTLE))!.updatedAt.getTime() === updatedAt);

    // A real failure, not a stubbed `db`: outside production `getDb()` hands out a new one each time.
    await db.execute(sql`ALTER TABLE user_settings RENAME COLUMN last_used_at TO last_used_at_away`);
    const log = console.error;
    const reports: string[] = [];
    console.error = (...args: unknown[]) => void reports.push(args.map(String).join(" "));
    let threw = false;
    const failAt = (minutes: number) =>
      stampOwnUse(THROTTLE, null, later(minutes)).catch(() => {
        threw = true;
      });
    try {
      await failAt(60);
      await failAt(61);
      await failAt(119);
      const inAnHour = reports.length;
      await failAt(120);
      console.error = log;
      t.check("a database error never reaches the caller", !threw);
      t.check("it is reported, at most once an hour", inAnHour === 1 && reports.length === 2, reports.join("\n"));
      t.check(
        "in fixed words and the error's class, naming nobody",
        reports.length > 0 && reports.every((line) => line.includes("(DrizzleQueryError)") && !line.includes("last_used_at") && !line.includes(THROTTLE)),
        reports.join("\n")
      );
    } finally {
      console.error = log;
      await db.execute(sql`ALTER TABLE user_settings RENAME COLUMN last_used_at_away TO last_used_at`);
    }
  } finally {
    await purgeUsers(db, ALL);
  }

  t.done("own use");
});
