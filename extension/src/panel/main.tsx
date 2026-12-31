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
        // __experimental_syncHostListener watches that session's cookie while the
        // panel is open. It wants the cookie's domain to be exactly syncHost's, so
        // on the live site it may never fire. Opening the panel afresh always looks
        // again, which is what "I've signed in" and a click on the icon do (usePanel).
        // rethrowOfflineNetworkErrors: without it, a panel opened offline is told
        // that nobody is signed in, when Clerk simply couldn't ask.
        <ClerkProvider
          publishableKey={CLERK_PUBLISHABLE_KEY}
          syncHost={CLERK_SYNC_HOST}
          __experimental_syncHostListener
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
