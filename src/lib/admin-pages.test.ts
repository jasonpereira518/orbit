/**
 * Every page under /admin asks for an admin itself, before it reads anything.
 *
 * The console's layout asks too, but a layout doesn't decide whether the page below it runs
 * (node_modules/next/dist/docs/01-app/02-guides/authentication.md, "Layouts and auth checks").
 * The pages are found by walking src/app, so a new one is covered without being listed here.
 *
 * If this fails for a page you added: `await requireAdminPage()` first thing in it.
 */
import "../../scripts/smoke/_env";
import { SMOKE_ADMIN, signedInAs } from "../../scripts/smoke/session";

import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { before, describe, it } from "node:test";
import { AdminForbiddenError, requireAdminPage } from "@/lib/admin";
import { capturedQueries, startQueryCount, stopQueryCount } from "@/lib/query-counter";

const nodeRequire = createRequire(__filename);
const ORDINARY = "user_smoke_ordinary_session";

type PageModule = {
  default: (props: unknown) => Promise<unknown>;
  generateMetadata?: (props: unknown) => Promise<unknown>;
};

/** Every page.tsx served at /admin or below it, whichever route groups its folder is in. */
function adminPages(dir = join(process.cwd(), "src/app"), route = ""): Array<{ route: string; file: string }> {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return adminPages(full, /^\(.*\)$/.test(entry.name) ? route : `${route}/${entry.name}`);
    return entry.name === "page.tsx" && /^\/admin(\/|$)/.test(route) ? [{ route, file: full }] : [];
  });
}

/** What a request hands a page. The ids are made up: a page that looks one up has gone too far. */
const props = () => ({
  params: Promise.resolve({ userId: "user_someone", contactId: "contact_someone", feedbackId: "feedback_someone" }),
  searchParams: Promise.resolve({}),
});

async function queriesOf(call: () => Promise<unknown>): Promise<{ error: unknown; queries: string[] }> {
  let error: unknown = null;
  startQueryCount();
  try {
    await call();
  } catch (err) {
    error = err;
  } finally {
    stopQueryCount();
  }
  return { error, queries: capturedQueries() };
}

const isRefusal = (error: unknown) =>
  error instanceof AdminForbiddenError || (error as { digest?: string } | null)?.digest === "NEXT_HTTP_ERROR_FALLBACK;404";

describe("admin pages", () => {
  /** What finding out who is asking reads by itself, which a page may do too. */
  let gate: Set<string>;

  before(async () => {
    const asked = await queriesOf(() => signedInAs(ORDINARY, requireAdminPage));
    assert.ok(isRefusal(asked.error), `the gate let an ordinary account in: ${asked.error}`);
    gate = new Set(asked.queries);
  });

  it("the gate lets an admin in", async () => {
    assert.equal(await signedInAs(SMOKE_ADMIN, requireAdminPage), SMOKE_ADMIN);
  });

  const pages = adminPages();
  it("finds the console's pages", () => assert.ok(pages.length > 30, `saw ${pages.length}`));

  for (const { route, file } of pages) {
    it(`${route} turns away an ordinary account before it reads anything`, async () => {
      const page = nodeRequire(file) as PageModule;
      const opened = await queriesOf(() => signedInAs(ORDINARY, () => page.default(props())));
      assert.ok(isRefusal(opened.error), `it opened, or failed some other way: ${opened.error}`);
      assert.deepEqual(opened.queries.filter((q) => !gate.has(q)), []);

      // The title is worked out by itself, next to the page.
      if (!page.generateMetadata) return;
      const titled = await queriesOf(() => signedInAs(ORDINARY, () => page.generateMetadata!(props())));
      assert.deepEqual(titled.queries.filter((q) => !gate.has(q)), []);
    });
  }
});
