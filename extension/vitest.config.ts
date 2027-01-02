import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Deliberately not `vite.config.ts` with a `test` block: that config loads
 * @crxjs, which wants a manifest and a browser. Tests here are pure functions
 * and DOM adapters, so they need neither.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@contract": fileURLToPath(
        new URL("../src/lib/extension/contract.ts", import.meta.url)
      ),
    },
  },
  test: {
    environment: "node",
    include: ["test/**/*.test.{ts,tsx}"],
    // Clerk keeps one client for as long as its module lives, so `vi.resetModules()` has to
    // reach these for a test to get its own.
    server: { deps: { inline: ["@clerk/chrome-extension", "webextension-polyfill"] } },
    // DOM tests parse local fixture pages; happy-dom must never try to fetch
    // their stylesheets and scripts from the network.
    environmentOptions: {
      happyDOM: {
        settings: {
          disableCSSFileLoading: true,
          disableJavaScriptFileLoading: true,
          disableIframePageLoading: true,
          handleDisabledFileLoadingAsSuccess: true,
        },
      },
    },
  },
});
