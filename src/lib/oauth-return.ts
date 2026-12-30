import { friendlyError } from "@/lib/errors";
import { isGooglePurpose, missingScopeMessage } from "@/lib/google-scopes";
import { extraConnectionDenial, type Plan, type PlanConfig } from "@/lib/plans/plan-config";
import {
  isMicrosoftPurpose,
  missingScopeMessage as missingMicrosoftScopeMessage,
} from "@/lib/microsoft-scopes";

/**
 * What an OAuth callback's redirect params mean to the person who just came back.
 *
 * Client-safe: nothing it imports touches the server. The caller shows `text` with the given tone and
 * later replaces the URL with `nextSearch` — later, on a gesture, never in a mount effect:
 * in Next 16 `history.replaceState` is a router restore that drops any server action a
 * sibling component queued on mount.
 */
export type OAuthReturn = {
  tone: "success" | "message" | "error";
  text: string;
  /** The query string with this flow's params removed: "" or "?…". */
  nextSearch: string;
};

export function readOAuthReturn(
  search: string,
  opts: {
    /** The param the callback sets to "connected" or "error". */
    param: string;
    provider: string;
    connectedText: string;
    /** Copy for reason codes the callback sets on purpose, beyond `access_denied`. */
    reasons?: Record<string, string>;
  }
): OAuthReturn | null {
  const params = new URLSearchParams(search);
  const outcome = params.get(opts.param);
  if (outcome !== "connected" && outcome !== "error") return null;
  const reason = params.get("reason");
  params.delete(opts.param);
  params.delete("reason");
  const rest = params.toString();
  const nextSearch = rest ? `?${rest}` : "";

  if (outcome === "connected") return { tone: "success", text: opts.connectedText, nextSearch };
  const known = reason && Object.hasOwn(opts.reasons ?? {}, reason) ? opts.reasons![reason] : null;
  if (known) return { tone: "error", text: known, nextSearch };
  const described = describeOAuthReason(reason, opts.provider);
  return { tone: described.cancelled ? "message" : "error", text: described.message, nextSearch };
}

/**
 * What to show when an OAuth connection comes back from the provider without working.
 *
 * The callback routes put a `reason` in the redirect URL. Two very different things
 * arrive there: an OAuth protocol code from the provider — `access_denied` means the
 * person clicked Cancel on the consent screen — and, before this change, raw
 * `err.message` from a failed token exchange, which then reached a toast verbatim.
 *
 * A cancellation is not a failure. It gets a quiet message rather than a red error, and
 * so is also not filed under "Missed" in the notification center as though something
 * had broken. Everything else goes through `friendlyError`.
 */
export function describeOAuthReason(
  reason: string | null | undefined,
  provider: string,
  purpose?: string | null,
  /** The effective plan table (`useViewerPlan().planConfig`), so a plan-limit refusal names the right plans. */
  config?: Record<Plan, PlanConfig>
): { cancelled: boolean; message: string } {
  if (reason === "access_denied") {
    return {
      cancelled: true,
      message: `${provider} connection cancelled — connect again whenever you’re ready`,
    };
  }
  if (reason === "plan_limit") {
    return { cancelled: false, message: extraConnectionDenial(config) };
  }
  if (reason === "missing_scope") {
    // The purpose names overlap ("contacts", "calendar", "recruiter_scan"), so the provider
    // the caller is talking about — not the purpose alone — picks the wording.
    const microsoft = /outlook|microsoft/i.test(provider);
    return {
      cancelled: false,
      message: microsoft
        ? missingMicrosoftScopeMessage(isMicrosoftPurpose(purpose) ? purpose : null)
        : missingScopeMessage(isGooglePurpose(purpose) ? purpose : null),
    };
  }
  return {
    cancelled: false,
    message: friendlyError(reason, `Couldn’t connect ${provider} — try again?`),
  };
}
