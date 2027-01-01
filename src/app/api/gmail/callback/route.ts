import { NextResponse, after } from "next/server";
import { recordAccountAudit } from "@/lib/account-audit";
import { canConnect } from "@/lib/connection-limits";
import { auth } from "@clerk/nextjs/server";
import { kickSyncPass } from "@/lib/sync-kick";
import { consumeGmailOAuthState } from "@/actions/gmail";
import {
  exchangeCodeForTokens,
  fetchGoogleProfileEmail,
  upsertGmailConnection,
} from "@/lib/gmail";
import { isDemoMode } from "@/lib/auth";
import { deleteEventConnection } from "@/lib/events/connections";
import { hasGmailReadScope, missingGooglePurposes, serializeGooglePurposes } from "@/lib/google-scopes";
import { isDemoWorkspace } from "@/lib/demo-workspace";
import { enableEmailIntel } from "@/lib/email-intel/store";
import { getEntitlements } from "@/lib/entitlements";
import { ERROR_SOURCES, recordErrorEvent } from "@/lib/error-events";
import { classifyOAuthFailure, isOAuthFault, mailboxFailure, PROFILE_FETCH_RULE } from "@/lib/oauth-failure";
import { currentUserId } from "@/lib/action-failure";
import { reportError } from "@/lib/report-error";
import { dropCloudNoteSource, syncCloudNoteSource } from "@/lib/cloud-notes/sources";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const error = url.searchParams.get("error");

  // returnTo (if present in state) lets Contacts-initiated connects land back
  // on /imports instead of the default /recruiters destination.
  let redirectBase = new URL("/recruiters", url.origin);

  if (error) {
    // Every failure below is otherwise invisible: the reason is handed to the browser in
    // a query param and nothing is persisted, so a user repeatedly failing to connect
    // leaves no server-side trace at all.
    await recordErrorEvent({
      source: ERROR_SOURCES.oauthGmailCallback,
      kind: "provider_denied",
      message: error,
    });
    // A cancelled consent still carries the state, so honour its returnTo too — otherwise
    // "Cancel" on Google's screen dumped the user on /recruiters whichever page they
    // started from. Best-effort: a bad or missing state just keeps the default.
    try {
      const { returnTo, purposes } = await consumeGmailOAuthState(state);
      const [purpose] = purposes;
      if (returnTo) redirectBase = new URL(returnTo, url.origin);
      if (purpose) redirectBase.searchParams.set("purpose", purpose);
    } catch {
      // keep the default destination
    }
    redirectBase.searchParams.set("gmail", "error");
    redirectBase.searchParams.set("google", "error");
    redirectBase.searchParams.set("reason", error);
    return NextResponse.redirect(redirectBase);
  }

  try {
    if (!code) throw new Error("Missing authorization code");

    const { userId: stateUserId, returnTo, purposes } = await consumeGmailOAuthState(state);
    if (returnTo) redirectBase = new URL(returnTo, url.origin);
    if (purposes.length > 0) redirectBase.searchParams.set("purpose", purposes[0]);

    let sessionUserId: string | null = null;
    if (isDemoMode()) {
      sessionUserId = "demo-user";
    } else {
      const session = await auth();
      sessionUserId = session.userId;
    }

    if (!sessionUserId || sessionUserId !== stateUserId) {
      throw new Error("Signed-in user does not match OAuth state");
    }

    // Backstop for the check at the start of the flow: a Free account's second provider.
    if (!(await canConnect(sessionUserId, "google"))) {
      redirectBase.searchParams.set("gmail", "error");
      redirectBase.searchParams.set("google", "error");
      redirectBase.searchParams.set("reason", "plan_limit");
      return NextResponse.redirect(redirectBase);
    }

    const tokens = await exchangeCodeForTokens(code);
    const email = await fetchGoogleProfileEmail(tokens.access_token);
    const { row: connection, switchedFrom } = await upsertGmailConnection(sessionUserId, tokens, email);
    await recordAccountAudit({ userId: sessionUserId, action: "integration.connect", resourceType: "gmail", resourceId: connection.id, detail: { switched: Boolean(switchedFrom) } });

    // The upsert has already run by here — whatever it did (including swapping the account
    // and resetting scopes/cursor to the new grant alone) is true regardless of what the
    // missing-scope check below decides, so every redirect from this point on must say so.
    if (switchedFrom) {
      redirectBase.searchParams.set("switched", "1");
      // The confirmation-email scan is opted into PER MAILBOX, and its row carries no token of
      // its own — `events/sync.ts` resolves one from `gmail_connections` by user. Left behind
      // after a switch it still bears the old address while pointing at the new mailbox: either
      // failing every pass up the backoff ladder, or reading a mailbox whose owner never opted
      // in. Disconnecting already takes it; switching accounts has to as well. (Microsoft has
      // no equivalent row.)
      await deleteEventConnection(sessionUserId, "gmail");
    }

    // Google's granular consent lets people untick a box. Only a grant that covers none of
    // what was asked is a failed connect; a partial one is connected, and the feature whose
    // scope is missing offers its own Allow button on the account page.
    const missing = missingGooglePurposes(purposes, connection?.scopes);
    if (purposes.length > 0 && missing.length === purposes.length) {
      await recordErrorEvent({
        source: ERROR_SOURCES.oauthGmailCallback,
        kind: "missing_scope",
        message: serializeGooglePurposes(missing),
      });
      redirectBase.searchParams.set("purpose", missing[0]);
      redirectBase.searchParams.set("gmail", "error");
      redirectBase.searchParams.set("google", "error");
      redirectBase.searchParams.set("reason", "missing_scope");
      return NextResponse.redirect(redirectBase);
    }

    // Cloud notes: an account switch points the cursor at someone else's drive.
    if (switchedFrom) await dropCloudNoteSource(sessionUserId, "google");
    await syncCloudNoteSource(sessionUserId, "google", connection?.scopes);

    // Connecting Gmail from the Recruiting page IS turning the board on: the card beside the
    // button says what Email insights reads, so a second switch afterwards would only be a
    // second click before anything shows. From Settings the person still allows access and then
    // flips the switch themselves — the returnTo is what tells the two apart.
    if (
      purposes.includes("email_intel") &&
      returnTo?.startsWith("/recruiters") &&
      hasGmailReadScope(connection?.scopes) &&
      (await getEntitlements(sessionUserId)).canUseRecruiters &&
      !(await isDemoWorkspace(sessionUserId))
    ) {
      await enableEmailIntel(sessionUserId);
    }

    // An armed connection is due this instant; without the kick it waits for the next
    // scheduled tick (up to ~30 minutes late), which for someone connecting during
    // onboarding is a first look at an empty app.
    if (connection?.nextSyncAt) after(() => kickSyncPass());

    redirectBase.searchParams.set("gmail", "connected");
    redirectBase.searchParams.set("google", "connected");
    return NextResponse.redirect(redirectBase);
  } catch (err) {
    const kind = classifyOAuthFailure(err, PROFILE_FETCH_RULE);
    await recordErrorEvent({
      source: ERROR_SOURCES.oauthGmailCallback,
      kind,
      message: err,
    });
    if (isOAuthFault(kind)) {
      reportError(err, { where: "route.gmail-callback", userId: await currentUserId(), ...mailboxFailure("google", redirectBase) });
    }
    redirectBase.searchParams.set("gmail", "error");
    redirectBase.searchParams.set("google", "error");
    redirectBase.searchParams.set(
      "reason",
      // A code, not the message. The full error is already in recordErrorEvent above;
      // in the URL it only leaked token-endpoint bodies into a toast, browser history
      // and access logs.
      "oauth_failed"
    );
    return NextResponse.redirect(redirectBase);
  }
}
