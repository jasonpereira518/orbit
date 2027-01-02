import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ClerkProvider } from "@clerk/chrome-extension";
import { App } from "./App";
import { ErrorBoundary } from "./ErrorBoundary";
import { CLERK_PUBLISHABLE_KEY, CLERK_SYNC_HOST } from "@/lib/env";
import "@/styles/panel.css";

const root = document.getElementById("root")!;

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      {CLERK_PUBLISHABLE_KEY ? (
        // syncHost shares the session with the Orbit tab the user is already
        // signed into, so there is no separate sign-in inside the extension.
        // __experimental_syncHostListener is left out on purpose. With nobody signed in
        // here, it reloads the panel whenever that session's cookie changes, whoever
        // changed it, and whatever is typed goes with it. A session begun since is
        // looked for when someone asks instead (`lookAgain` in useSession).
        // rethrowOfflineNetworkErrors: without it, a panel opened offline is told
        // that nobody is signed in, when Clerk simply couldn't ask.
        <ClerkProvider
          publishableKey={CLERK_PUBLISHABLE_KEY}
          syncHost={CLERK_SYNC_HOST}
          experimental={{ rethrowOfflineNetworkErrors: true }}
        >
          <App />
        </ClerkProvider>
      ) : (
        <App />
      )}
    </ErrorBoundary>
  </StrictMode>
);
