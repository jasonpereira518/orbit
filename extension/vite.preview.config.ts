import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";

/**
 * Config for the design harness only.
 *
 * Deliberately omits @crxjs: that plugin injects extension bootstrapping into
 * every page it serves. And it swaps out @clerk/chrome-extension, whose
 * webextension-polyfill throws outright ("This script should only be loaded in
 * a browser extension") on a plain web page, leaving a blank screen. The panel
 * asks it one thing, who is signed in, and dev/preview.tsx answers that.
 *
 * The harness is an ordinary web page that happens to run the panel's real
 * <App/>, so otherwise it wants an ordinary Vite config.
 */
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [
    tailwindcss(),
    react(),
    {
      name: "preview-session",
      enforce: "pre",
      resolveId: (id) => (id === "@clerk/chrome-extension" ? "\0preview-session" : null),
      load: (id) =>
        id === "\0preview-session"
          ? "export const useAuth = () => window.previewSession; export const useClerk = () => ({});"
          : null,
    },
  ],
  // Any value: it is what makes the panel ask Clerk rather than the dev server's shared secret.
  define: { "import.meta.env.VITE_CLERK_PUBLISHABLE_KEY": JSON.stringify("preview") },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@contract": fileURLToPath(
        new URL("../src/lib/extension/contract.ts", import.meta.url)
      ),
    },
  },
  server: { port: 5174, strictPort: true, open: "/dev/preview.html" },
});
