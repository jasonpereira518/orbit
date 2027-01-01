/**
 * Signs a script in, for calling a page or an action that asks who is there.
 *
 *   import "./smoke/_env";
 *   import { asAdmin } from "./smoke/session";   // right after the preamble
 *
 *   const tree = await asAdmin(() => AdminUsersPage({ searchParams }));
 *
 * A script has no request, so Clerk's `auth()` is stubbed through `require.cache`. That has to
 * happen before anything loads it, which is why this goes ahead of the imports that do.
 *
 * It's a Clerk session and not demo mode on purpose: under NODE_ENV=development every account is
 * an admin and a demo account, which changes what the pages themselves say. The environment is
 * only different while the call runs, so the rest of the script sees what it always did.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";

/** The account `asAdmin` signs in as. */
export const SMOKE_ADMIN = "user_smoke_admin_session";

const session = new AsyncLocalStorage<string>();

const nodeRequire = createRequire(__filename);
{
  const path = nodeRequire.resolve("@clerk/nextjs/server");
  const real = nodeRequire("@clerk/nextjs/server") as Record<string, unknown>;
  const Module = nodeRequire("node:module") as new (id: string) => { filename: string; loaded: boolean; exports: unknown };
  const stub = new Module(path);
  stub.filename = path;
  stub.loaded = true;
  stub.exports = { ...real, auth: async () => ({ userId: session.getStore() ?? null }) };
  (nodeRequire.cache as Record<string, unknown>)[path] = stub;
}

/** Runs `call` signed in as `userId`. `SMOKE_ADMIN` is an admin, and nobody else becomes one. */
export async function signedInAs<T>(userId: string, call: () => Promise<T>): Promise<T> {
  const env = process.env as Record<string, string | undefined>;
  const during = {
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_fake",
    // Added to whoever the script already calls an admin: reports leave those accounts out.
    ADMIN_USER_IDS: [env.ADMIN_USER_IDS, SMOKE_ADMIN].filter(Boolean).join(","),
  };
  const before = Object.keys(during).map((name) => [name, env[name]] as const);
  Object.assign(env, during);
  try {
    return await session.run(userId, call);
  } finally {
    for (const [name, value] of before) {
      if (value === undefined) delete env[name];
      else env[name] = value;
    }
  }
}

/**
 * Runs `call` signed in as an admin. Signing in makes a `user_settings` row, which goes again
 * afterwards: the smokes of a shard share one database, and some count its accounts.
 */
export async function asAdmin<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await signedInAs(SMOKE_ADMIN, call);
  } finally {
    // Loaded here, so that nothing of the app is before the stub is in place.
    const [{ eq }, { getDb }, { userSettings }] = await Promise.all([
      import("drizzle-orm"),
      import("../../src/db"),
      import("../../src/db/schema"),
    ]);
    await (await getDb()).delete(userSettings).where(eq(userSettings.userId, SMOKE_ADMIN));
  }
}
