import { expect, it } from "vitest";
import type { ManifestV3Export } from "@crxjs/vite-plugin";
import manifest from "../manifest.config";

/** What Chrome lets a build of this kind reach from the moment it is installed. */
const standing = async (mode: string) => {
  const build = manifest as Extract<ManifestV3Export, (...args: never[]) => unknown>;
  return (await build({ mode, command: "build" })).host_permissions;
};
const CLERK_DEVELOPMENT = "https://*.clerk.accounts.dev/*";

it("a released build reaches Orbit and its own sign-in server, and nothing else", async () => {
  const hosts = await standing("production");
  expect(hosts).toHaveLength(2);
  expect(hosts).not.toContain(CLERK_DEVELOPMENT);
  for (const host of hosts!) expect(host).toMatch(/^https:\/\/[^*]+\/\*$/);
});

it("a development build also reaches Clerk's development servers", async () => {
  expect(await standing("development")).toContain(CLERK_DEVELOPMENT);
});
