import {
  AI_ACCESS_MESSAGES,
  MANAGED_LIMIT_MESSAGES,
  MANAGED_PROVIDER_FAILURE_MESSAGE,
} from "@/lib/ai-access-copy";
import { rememberRef, rememberThrown } from "@/lib/error-ref";
import { saveRefusal } from "@/lib/user-errors/hook";

/**
 * Shown whenever AI features fail because the user has NO provider key.
 *
 * `isMissingAiApiKeyError` recognises this exact string (call sites run it on text a
 * server action handed back) alongside Orbit's own "No … API key configured" errors — and
 * nothing a provider says. A key that exists and was refused is `AI_KEY_REJECTED_MESSAGE`.
 */
export const MISSING_AI_API_KEY_MESSAGE =
  "Add your AI API key in Settings to use this";

/** A fetch that never reached Orbit. Said plainly, because the caller's own fallback
 *  ("That didn't save") would blame the wrong thing. */
export const OFFLINE_MESSAGE =
  "Couldn’t reach Orbit — check your connection and try again";

/** An abort or a timeout, from the browser or from a provider. */
export const TIMEOUT_MESSAGE = "That took too long — try again in a moment";

/** The database is refusing every query, so nothing in Orbit works until that ends. */
export const DATABASE_OUTAGE_MESSAGE =
  "Orbit is temporarily unavailable — try again in a little while";

/**
 * The same news for the error screen. Kept here, not in `ErrorFallback`: every error boundary
 * bundles its own copy of that component, and the landing page loads three of them.
 */
export const DATABASE_OUTAGE_SCREEN = {
  label: "Temporarily unavailable",
  title: "Orbit is down right now",
  body: "This is on our side, not yours. Try again in a little while.",
};

/**
 * Set as the `digest` of a database outage (`markDatabaseOutage` in `report-error.ts`). In
 * production the digest is the only part of a server error the browser is given, and Next.js
 * keeps one that is already there instead of hashing its own, so a fixed value is how an error
 * screen or a toast can tell "Orbit is down" from "this page broke".
 */
export const DATABASE_OUTAGE_DIGEST = "ORBIT_DATABASE_OUTAGE";

/** Whether an error was marked as a database outage. Reads the mark only, so it works in the browser. */
export function isDatabaseOutage(err: unknown): boolean {
  return (err as { digest?: unknown } | null | undefined)?.digest === DATABASE_OUTAGE_DIGEST;
}

/** A provider stream that ended mid-answer. Thrown from `lib/ai.ts`. */
export const AI_INCOMPLETE_MESSAGE = "The AI’s answer got cut off — try again";

/** The labels `lib/ai.ts` passes to `aiProviderErrorMessage`. */
export const AI_PROVIDER_LABELS = ["Gemini", "OpenAI", "Anthropic", "OpenRouter"] as const;
export type AiProviderLabel = (typeof AI_PROVIDER_LABELS)[number];

export function aiProviderLabel(
  provider: "gemini" | "openai" | "anthropic" | "openrouter"
): AiProviderLabel {
  return provider === "gemini"
    ? "Gemini"
    : provider === "openai"
      ? "OpenAI"
      : provider === "openrouter"
        ? "OpenRouter"
        : "Anthropic";
}

/** Orbit's own no-key errors, thrown from `lib/ai.ts` before any provider is called. */
const MISSING_KEY_PATTERNS = [
  /\bno (?:(?:google )?gemini |openai |anthropic )?api key configured\b/i,
  /\bneeds an? (?:openai|gemini)\b[^.]*\bapi key\b/i,
];

/**
 * The AI gate's refusals whose remedy includes "add your own key" (`src/lib/ai-access-copy.ts`).
 * Listed by exact text, so the notice can still tell out-of-credits from no-key.
 */
const KEY_REMEDY_DENIALS: ReadonlySet<string> = new Set(AI_ACCESS_MESSAGES);

/**
 * Whether `message` means "this account has no usable AI key", so the UI should show the
 * "add a key" state. It used to be `/api key/i`, which also matched every provider that
 * REFUSED a key — and Stripe's "Invalid API Key provided", Apollo's and Resend's — so a
 * checkout failure could tell a buyer to add an AI key. The AI gate's own refusals are
 * matched by their exact copy instead of by the words "API key".
 */
export function isMissingAiApiKeyError(message: string | null | undefined) {
  if (!message) return false;
  const text = message.trim();
  return (
    text === MISSING_AI_API_KEY_MESSAGE ||
    KEY_REMEDY_DENIALS.has(text) ||
    MISSING_KEY_PATTERNS.some((re) => re.test(text))
  );
}

/**
 * A key IS saved and the AI provider refused it. Distinct from the missing-key message on
 * purpose: "add your key" sends someone who already has one to the wrong fix. Keeps the
 * words "API key" so `classifyAiError` still files it as `auth`.
 */
export const AI_KEY_REJECTED_MESSAGE =
  "Your AI provider didn’t accept your API key — check it in Settings";

/**
 * Raw bodies from Gemini ("API key not valid", `API_KEY_INVALID`), OpenAI ("Incorrect API
 * key provided") and Anthropic ("invalid x-api-key", `authentication_error`). Deliberately
 * NOT the generic "invalid api key": that is Stripe's wording, and Apollo's, and a payment
 * or enrichment key is not the AI key.
 */
const PROVIDER_KEY_REJECTED =
  /api key not valid|api_key_invalid|incorrect api key|invalid x-api-key|authentication_error/i;

/** A refused AI key: a raw provider body, or Orbit's own rewrite of one. */
export function isAiKeyRejectedError(message: string | null | undefined) {
  if (!message) return false;
  return PROVIDER_KEY_REJECTED.test(message) || /didn’t accept your api key/i.test(message);
}

/** Next.js's production stand-in for a thrown Server Action message. */
function isNextDigest(message: string) {
  return (
    /specific message is omitted in production/i.test(message) ||
    /an error occurred in the server components render/i.test(message)
  );
}

/**
 * Turn unknown thrown values into Error instances with messages safe to show
 * clients. Next.js production digests opaque / non-Error throws into a useless
 * "Server Components render" message.
 */
export function toUserFacingError(
  err: unknown,
  fallback = "Something went wrong"
): Error {
  if (err instanceof Error) {
    const msg = err.message?.trim();
    // Next.js digest wrapper — recover anything useful from cause/name
    if (!msg || isNextDigest(msg)) {
      const cause = (err as Error & { cause?: unknown }).cause;
      if (cause instanceof Error && cause.message.trim()) {
        return new Error(
          isMissingAiApiKeyError(cause.message)
            ? MISSING_AI_API_KEY_MESSAGE
            : cause.message
        );
      }
      return new Error(fallback);
    }
    if (isMissingAiApiKeyError(msg)) {
      return new Error(MISSING_AI_API_KEY_MESSAGE);
    }
    return err;
  }

  if (typeof err === "string" && err.trim()) {
    const msg = err.trim();
    return new Error(
      isMissingAiApiKeyError(msg) ? MISSING_AI_API_KEY_MESSAGE : msg
    );
  }

  if (err && typeof err === "object") {
    const record = err as Record<string, unknown>;
    const message =
      (typeof record.message === "string" && record.message) ||
      (typeof record.error === "string" && record.error) ||
      (typeof record.statusText === "string" && record.statusText);
    if (message) {
      return new Error(
        isMissingAiApiKeyError(message)
          ? MISSING_AI_API_KEY_MESSAGE
          : message
      );
    }
  }

  return new Error(fallback);
}

/**
 * What a person reads when an AI provider fails — one template per failure kind.
 *
 * Every template KEEPS the word `classifyAiError` keys on ("API key", "rate limit", "out of credit",
 * "timed out", "model"). That is load-bearing, not incidental: `lib/ai.ts` throws the
 * output of `aiProviderErrorMessage`, and `withUsage` in `lib/usage-events.ts`
 * classifies that already-rewritten error for `usage_events.error_kind`. Reword a
 * template without its trigger and that kind silently becomes "other" in telemetry.
 * `other` must, for the same reason, match none of them.
 */
const AI_FAILURE_COPY = {
  auth: (p: string) => `${p} didn’t accept your API key — check it in Settings`,
  rate_limit: (p: string) =>
    `${p} hit its rate limit — give it a moment and try again`,
  // OpenRouter's balance sits with OpenRouter itself, never with the underlying model
  // provider it routed to — so unlike every other provider here, "top up with them" would
  // send a person to the wrong place. It still keeps the words "out of credit" that
  // `classifyAiError` keys on.
  quota: (p: string) =>
    p === "OpenRouter"
      ? "OpenRouter says your account is out of credit — add more at https://openrouter.ai/settings/credits, then try again"
      : `${p} says your account is out of credit — top up with them, then try again`,
  timeout: (p: string) => `${p} timed out — try again, or ask something shorter`,
  model_unavailable: (p: string) =>
    `That ${p} model isn’t available — pick another in Settings`,
  other: (p: string) => `${p} couldn’t answer that — try again in a moment`,
} as const;

/** The refusals that moving plan or buying a pack answers. Lifetime has neither to offer. */
const PLAN_FIXES: ReadonlySet<string> = new Set([
  MANAGED_LIMIT_MESSAGES.free,
  MANAGED_LIMIT_MESSAGES.orbit,
  MANAGED_LIMIT_MESSAGES.max,
]);

/** An AI provider's answer to the person's own key: refused, out of money, or no such model. */
const AI_REFUSALS: ReadonlySet<string> = new Set([
  AI_KEY_REJECTED_MESSAGE,
  ...AI_PROVIDER_LABELS.flatMap((label) =>
    [AI_FAILURE_COPY.auth, AI_FAILURE_COPY.quota, AI_FAILURE_COPY.model_unavailable].map((template) => template(label))
  ),
]);

export function isAiRefusal(words: string): boolean {
  return AI_REFUSALS.has(words);
}

/**
 * The other AI failures a person can fix, in AI settings. Orbit's own AI not answering is not
 * one: the person has nothing to change there, so Tell Jason or Try again fits.
 */
const AI_SETTINGS_FIXES: ReadonlySet<string> = new Set([
  ...AI_ACCESS_MESSAGES.filter((message) => message !== MANAGED_PROVIDER_FAILURE_MESSAGE),
  ...AI_REFUSALS,
]);

/**
 * Where a person goes to fix this failure, or null. Exact words only: "Couldn’t create that
 * API key" is about Orbit's own keys, not AI.
 */
export function aiFixFor(words: string): "ai-settings" | "plan" | null {
  if (PLAN_FIXES.has(words)) return "plan";
  return AI_SETTINGS_FIXES.has(words) ? "ai-settings" : null;
}

/**
 * The reference appended to a failure that is stored as one string (an import row), whose real
 * cause was reported (`reportError`): the same string is the Sentry event id prefix. For stored
 * rows only. Words shown to a person as they happen carry the code beside them (`error-ref.ts`),
 * and `storedWords` takes it off a row before it is shown.
 */
export function withReference(message: string, ref: string | null | undefined): string {
  const clean = ref?.trim();
  return clean ? `${message} (ref ${clean})` : message;
}

/** The reference `withReference` appends, taken apart from the sentence. */
export function splitReference(message: string | null | undefined): {
  message: string;
  ref: string | null;
} {
  const raw = (message ?? "").trim();
  const match = raw.match(/^([\s\S]*?)\s*\(ref ([^)]+)\)$/);
  if (!match) return { message: raw, ref: null };
  return { message: match[1].trim(), ref: match[2].trim() };
}

/** A stored message as a person should read it, or null when there is none. */
export function storedWords(message: string | null | undefined): string | null {
  return splitReference(message).message || null;
}

/** "Couldn’t save that — try again?" as a title and the detail under it. */
export function splitWords(words: string): { title: string; detail: string | null } {
  const connector = " — ";
  const at = words.indexOf(connector);
  if (at === -1) return { title: words, detail: null };
  const rest = words.slice(at + connector.length);
  return { title: words.slice(0, at), detail: rest.charAt(0).toUpperCase() + rest.slice(1) };
}

/**
 * A timeout or an abort. The OpenAI and Anthropic SDKs' own abort error is named plain `Error`
 * and says only "Request was aborted.", so neither the name nor the usual words would match.
 */
const TIMED_OUT = /timeout|timed out|ETIMEDOUT|AbortError|request was aborted/i;

/**
 * The message plus the error's name, for classification only. `aiSignal` aborts a hung call,
 * and SDKs surface that as an `AbortError` whose message ("The operation was aborted.")
 * says nothing about time — keyed on the message alone it read as "couldn’t answer that"
 * and was counted as `other` instead of `timeout`.
 */
function withErrorName(err: unknown, message: string): string {
  const name = err instanceof Error || err instanceof DOMException ? err.name : "";
  return name && name !== "Error" ? `${message} (${name})` : message;
}

/**
 * Copy for a failure that needs no look from Orbit: no AI key, a provider that refused
 * the person's key, a provider rate limit, no connection. Reporting these to Sentry would
 * bury real faults under user configuration, so `reportedFailure` doesn't. A refused key
 * it saves first, as something they can fix (`theirRefusal`); the others leave no trace.
 * Everything else that reaches a fallback is unexpected.
 */
export function isQuietFailureMessage(message: string): boolean {
  if (
    message === MISSING_AI_API_KEY_MESSAGE ||
    message === AI_KEY_REJECTED_MESSAGE ||
    message === OFFLINE_MESSAGE
  ) {
    return true;
  }
  // The AI gate's refusals (out of credits, no key, background floor) are the plan's state,
  // not a fault. A reference appended to one also hid it from `aiDenialFromMessage`, so the
  // Free out-of-credits notice read as "add a key". Orbit's own provider failure IS a fault.
  if (message !== MANAGED_PROVIDER_FAILURE_MESSAGE && AI_ACCESS_MESSAGES.includes(message)) return true;
  return AI_PROVIDER_LABELS.some(
    (label) => message === AI_FAILURE_COPY.auth(label) || message === AI_FAILURE_COPY.rate_limit(label)
  );
}

/**
 * An account that has run out of money with its provider, as opposed to one going too fast.
 *
 * The distinction is the next action: a rate limit clears if you wait, an empty balance
 * never does. Gemini words its per-MINUTE limit exactly like OpenAI words an empty balance
 * ("You exceeded your current quota…"), so a short-term hint — "retry in 31s", a
 * `PerMinute` quota id, `retryDelay` — keeps those as rate limits, and a daily or billing
 * hint makes a `RESOURCE_EXHAUSTED` a quota.
 */
const QUOTA_DAILY = /per.?day|daily/i;
const QUOTA_SHORT_TERM = /per.?minute|retry in \d|retrydelay/i;
const QUOTA_EXHAUSTED =
  /insufficient_quota|exceeded your current quota|credit balance is too low|out of credit/i;

/**
 * OpenRouter answers 402 for an exhausted balance, worded nothing like the other three
 * providers' quota errors — none of them says "402" or "payment required".
 *
 * The bare `\b402\b` this started as also matched a completely unrelated "402" — e.g.
 * `max_tokens: 402 is too large`, a parameter-validation error whose only fault is that
 * 402 happens to be a token count — and told the person their OpenRouter credit ran out.
 * The `(?!\s+(?:is|was)\b)` excludes that shape: a real status-code 402 is never
 * immediately followed by "is"/"was" the way a quoted numeric value is.
 */
const OPENROUTER_PAYMENT_REQUIRED = /\b402\b(?!\s+(?:is|was)\b)|insufficient (credits|balance)|payment required/i;

export function isQuotaExhaustion(text: string): boolean {
  if (QUOTA_DAILY.test(text) && /quota|resource.?exhausted|429/i.test(text)) return true;
  if (QUOTA_SHORT_TERM.test(text)) return false;
  if (QUOTA_EXHAUSTED.test(text)) return true;
  return /resource.?exhausted/i.test(text) && /billing/i.test(text);
}

export function aiProviderErrorMessage(err: unknown, provider: string): string {
  const base = withErrorName(err, toUserFacingError(err, `${provider} request failed`).message);

  if (/api key|unauthorized|401|invalid.*key/i.test(base)) {
    return AI_FAILURE_COPY.auth(provider);
  }
  // After auth, but before rate limit: an empty balance can arrive as a 429 (OpenAI), a
  // 400 (Anthropic) or a 402 (OpenRouter), and the rate-limit branch below would send the
  // person to the wrong fix.
  if (OPENROUTER_PAYMENT_REQUIRED.test(base) || isQuotaExhaustion(base)) {
    return AI_FAILURE_COPY.quota(provider);
  }
  if (/rate limit|429|quota|resource.?exhausted/i.test(base)) {
    return AI_FAILURE_COPY.rate_limit(provider);
  }
  if (TIMED_OUT.test(base)) {
    return AI_FAILURE_COPY.timeout(provider);
  }
  if (/model|not found|404/i.test(base)) {
    return AI_FAILURE_COPY.model_unavailable(provider);
  }

  // This used to return up to 237 characters of whatever the provider said, which put
  // raw JSON error bodies — and on a bad day request ids — in front of the person.
  return AI_FAILURE_COPY.other(provider);
}

const PROVIDER_CODE = /^[\w.-]{1,40}$/;

/**
 * What an AI provider refused with: its name, the HTTP status and up to three of its own codes, as
 * in "OpenAI 429 insufficient_quota". Never its sentence, which can quote a person's note. OpenAI
 * and Anthropic put the code on the error; Gemini only in the JSON that is its message, where a
 * quoted note can't pass for one, because the quotes in it are escaped.
 */
export function aiRefusal(err: unknown, provider: string): Error {
  const { status, code, type } = (err ?? {}) as { status?: unknown; code?: unknown; type?: unknown };
  const inMessage = [...rawMessage(err).matchAll(/"(?:status|reason)":\s*"([A-Z][A-Z_]*)"/g)].map((match) => match[1]);
  const codes = [code, type, ...inMessage].filter((c) => typeof c === "string" && PROVIDER_CODE.test(c));
  const said = [...(typeof status === "number" ? [status] : []), ...[...new Set(codes)].slice(0, 3)];
  // It never answered, so the error's own name is all there is.
  if (!said.length && err instanceof Error && err.name !== "Error") said.push(err.name);
  return new Error([provider, ...said].join(" "));
}

/**
 * `aiProviderErrorMessage` as an error that keeps the provider's HTTP status and, as its cause,
 * `aiRefusal`: nothing else of the original. The copy says "your API key" for any message that
 * mentions one, so `runOnGrant` needs the status to tell a refused key from a bad request.
 */
export function aiProviderError(err: unknown, provider: string): Error {
  const reworded = new Error(aiProviderErrorMessage(err, provider), { cause: aiRefusal(err, provider) });
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === "number" ? Object.assign(reworded, { status }) : reworded;
}

/** Orbit's own failures inside `lib/ai.ts`: already worded, never rewritten as a provider fault. */
const AI_SENTINEL_MESSAGES = new Set<string>([
  "Empty AI response",
  "Empty transcription",
  "Empty embedding response",
  "Incomplete embedding batch response",
  AI_INCOMPLETE_MESSAGE,
  "The AI declined to answer that — try rewording it",
]);

/**
 * The error a provider call rethrows, so every AI path reads like `completeJson`: the
 * person sees `AI_FAILURE_COPY`, telemetry classifies it, and no raw provider body or key
 * fragment travels any further.
 */
export function asAiProviderError(err: unknown, provider: string): Error {
  if (err instanceof Error && AI_SENTINEL_MESSAGES.has(err.message)) return err;
  if (err instanceof Error && err.message.startsWith("Failed to parse AI JSON")) {
    return new Error(AI_INCOMPLETE_MESSAGE);
  }
  return aiProviderError(err, provider);
}

/**
 * Every message Orbit wrote on purpose to be read by a person, so `friendlyError` can
 * pass it through. Exact strings rather than patterns: a template for a label outside
 * `AI_PROVIDER_LABELS` simply falls back to the caller's copy, which fails safe.
 */
const OWN_WORDS = new Set<string>([
  MISSING_AI_API_KEY_MESSAGE,
  AI_KEY_REJECTED_MESSAGE,
  OFFLINE_MESSAGE,
  TIMEOUT_MESSAGE,
  DATABASE_OUTAGE_MESSAGE,
  AI_INCOMPLETE_MESSAGE,
  ...AI_PROVIDER_LABELS.flatMap((label) =>
    Object.values(AI_FAILURE_COPY).map((template) => template(label))
  ),
  // The AI gate's refusals (`src/lib/ai-access.ts`). Listed here so a Lifetime user who has
  // run out of allowance reads that, rather than the generic "add your key".
  ...AI_ACCESS_MESSAGES,
]);

/**
 * A message written on purpose to be read by a person — "Give it a title first",
 * "Connect Gmail before sending". Safe to show verbatim, which `friendlyError` does.
 *
 * Give it a `cause` when something outside Orbit refused: a connected service, an AI provider, a
 * file that can't be read. It is then saved for Jason as something the person can fix. The cause
 * names the service, the status and a short code, never a sentence, which can quote a note. A check
 * Orbit makes itself has none.
 *
 * Throwing one from a Server Action is NOT enough on its own: Next.js reduces any throw
 * across that boundary to a digest in production, class and all. Wrap the action body in
 * `asActionResult` so it comes back as data instead. Where it is caught on the same side
 * — a loop inside an action, or a client-side throw — `friendlyError` lets it through.
 */
export class UserFacingError extends Error {
  /** The code of the reported fault behind these words, if there was one. */
  readonly ref: string | null;

  constructor(message: string, options: { cause?: unknown; ref?: string | null } = {}) {
    super(message, "cause" in options ? { cause: options.cause } : undefined);
    this.name = "UserFacingError";
    this.ref = options.ref ?? null;
  }
}

export function isUserFacingError(err: unknown): err is Error {
  // `name` as well as `instanceof`: a second module instance (a test runner, a
  // separately bundled chunk) would otherwise fail the prototype check.
  return err instanceof UserFacingError || (err instanceof Error && err.name === "UserFacingError");
}

/** What refused, behind words with a `cause`. Null when that was reported already, and has its code. */
export function refusalBehind(err: unknown): unknown {
  return isUserFacingError(err) && !(err as UserFacingError).ref ? (err.cause ?? null) : null;
}

export type ActionResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; ref?: string | null };

/**
 * Run a Server Action body so that a `UserFacingError` — or a plan denial — reaches the
 * person.
 *
 * A thrown message is replaced by a digest in production; a returned value is not. So a
 * `UserFacingError` becomes `{ ok: false, error }`, and so does a `PaywallError`: it is
 * already written for the person who hit it (`featureDenial`), so it earns the same rescue
 * rather than being reduced to a digest and read as "try again?". Anything else is rethrown
 * untouched, so a genuine fault still surfaces as an error and still gets the caller's
 * friendly fallback — this only rescues the messages that were written to be read.
 *
 * One with a `cause` is saved too, and its code comes back beside the words. `where` names the
 * action, as for `actionFailure`: give it, and the account, where a service can refuse.
 */
export async function asActionResult<T>(
  fn: () => Promise<T>,
  where?: string,
  userId?: string | null
): Promise<ActionResult<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    // A plan denial is already written for the person who hit it, and a thrown one would reach
    // the client as a digest. Returned as data it survives — the same shape webhook-endpoints
    // and api-keys already use for this case.
    if (
      isUserFacingError(err) ||
      (err instanceof Error && (err.name === "PaywallError" || err.name === "RateLimitedError"))
    ) {
      const refusal = refusalBehind(err);
      const ref = refusal
        ? saveRefusal({ err: refusal, place: where ? `action.${where}` : "action", userId: userId ?? null, words: err.message })
        : (err as { ref?: string | null }).ref;
      return { ok: false, error: err.message, ...(ref ? { ref } : {}) };
    }
    throw err;
  }
}

function rawMessage(err: unknown): string {
  if (err instanceof Error) return err.message?.trim() ?? "";
  if (typeof err === "string") return err.trim();
  if (err && typeof err === "object") {
    const record = err as Record<string, unknown>;
    if (typeof record.message === "string") return record.message.trim();
    if (typeof record.error === "string") return record.error.trim();
  }
  return "";
}

/**
 * A request that never got an answer from Orbit: no connection, a dropped one, DNS, a
 * blocked request. What `fetch` (and so every Server Action call) rejects with.
 *
 * Only a TypeError counts: that is what fetch throws for a network failure, and a server
 * message that happens to say "Load failed" must not be mistaken for one. The wording is
 * per browser — Chrome "Failed to fetch", Firefox "NetworkError when attempting…", Safari
 * "Load failed" or "The network connection was lost."
 */
export function isNetworkError(err: unknown): boolean {
  if (!(err instanceof TypeError)) return false;
  return /failed to fetch|networkerror|load failed|network error|network connection was lost|internet connection appears to be offline/i.test(
    err.message ?? ""
  );
}

/**
 * The message a person should see for a failure. Never the raw `err.message`.
 *
 * `err instanceof Error ? err.message : fallback` — the shape at ~100 toast sites — is
 * wrong in both environments. In production Next.js replaces a thrown Server Action
 * message with a digest, so the person reads a paragraph about Server Components
 * renders and the fallback is dead code. In development the same line shows them raw
 * provider bodies and internal ids. `toUserFacingError` is not the fix: it keeps
 * `err.message` whenever it is non-empty, which is the leak.
 *
 * So this inverts the default. The caller's `fallback` IS the message, and the only
 * things that override it are the few worth saying more specifically: Orbit's own
 * words (`OWN_WORDS`), a missing AI key, a dead connection, a timeout, a database outage.
 *
 * The words never carry a code. One that came with the error is held for them, and so is what was
 * thrown, for an admin (`error-ref.ts`).
 */
export function friendlyError(err: unknown, fallback: string): string {
  const { words, ref } = explainFailure(err, fallback);
  rememberRef(words, ref ?? null);
  rememberThrown(words, thrownText(err));
  return words;
}

/** The error in its own words, for the Details line that only an admin has. The code is never on screen. */
export function thrownText(err: unknown): string | null {
  const { message } = splitReference(rawMessage(err));
  const text = err instanceof Error ? [err.name, message].filter(Boolean).join(": ") : message;
  return text.slice(0, 500) || null;
}

function explainFailure(err: unknown, fallback: string): { words: string; ref?: string | null } {
  if (isUserFacingError(err)) return { words: err.message, ref: (err as { ref?: string | null }).ref };
  // Before the digest branch: in production the digest is all that is left of an outage.
  if (isDatabaseOutage(err)) return { words: DATABASE_OUTAGE_MESSAGE };
  const raw = rawMessage(err);

  // A digest can still carry the real error as its cause; run that through the same
  // filter rather than trusting it.
  if (raw && isNextDigest(raw)) {
    const cause = (err as { cause?: unknown } | null)?.cause;
    if (cause) return explainFailure(cause, fallback);
    // The digest is the one handle on the real error: Next logs it beside the stack, and
    // `reportRequestError` tags the Sentry event with it. Keeping it lets a report name
    // something support can find, instead of a generic line that leads nowhere.
    const digest = (err as { digest?: unknown } | null)?.digest;
    return { words: fallback, ref: typeof digest === "string" ? digest : null };
  }

  // A plan denial is already written for the person who hit it (`featureDenial`), and it is
  // the one server-thrown message worth showing verbatim. Matched by name, not `instanceof`:
  // a second module instance would break the class check.
  if (err instanceof Error && err.name === "PaywallError" && err.message) return { words: err.message };
  // The limiter writes its message for the person ("Try again in 40 minutes"), and it is the
  // same in every environment, so it is worth showing verbatim rather than falling back.
  if (err instanceof Error && err.name === "RateLimitedError" && err.message) return { words: err.message };

  if (raw && OWN_WORDS.has(raw)) return { words: raw };
  if (raw && isMissingAiApiKeyError(raw)) return { words: MISSING_AI_API_KEY_MESSAGE };
  if (raw && PROVIDER_KEY_REJECTED.test(raw)) return { words: AI_KEY_REJECTED_MESSAGE };

  if (
    isNetworkError(err) ||
    (typeof navigator !== "undefined" && navigator.onLine === false)
  ) {
    return { words: OFFLINE_MESSAGE };
  }

  const name = err instanceof Error ? err.name : "";
  if (
    name === "AbortError" ||
    name === "TimeoutError" ||
    /timed out|ETIMEDOUT/i.test(raw)
  ) {
    return { words: TIMEOUT_MESSAGE };
  }

  return { words: fallback };
}

/**
 * The text a person should see for a failure that was already reduced to a plain string
 * before it could reach `friendlyError`.
 *
 * `ImportJobSnapshot`/`QueuedImport` (see `src/lib/import-job-runner.ts`,
 * `src/lib/imports/use-import-queue.ts`) store a failed job's error as a bare `string` —
 * view state, not an error carrier — so by the time a toast renders it, the original
 * `UserFacingError` instance is long gone and `friendlyError`'s `isUserFacingError` check
 * can never see it: `instanceof` has nothing left to test. `userFacing` is how the catch
 * site (which still had the real object) hands that identity forward instead — set it from
 * `isUserFacingError(err)` at the moment of the catch, alongside the stringified message.
 *
 * Everything else — raw driver/server text, `userFacing` unset or false — still goes
 * through `friendlyError` exactly as before, so a Postgres or OAuth body is never shown
 * verbatim just because some other kind's failure happened to flow through here too.
 */
export function failureText(
  text: string | null | undefined,
  userFacing: boolean | undefined,
  fallback: string,
): string {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return fallback;
  if (userFacing) return trimmed;
  return friendlyError(trimmed, fallback);
}

/**
 * Stable machine code for an AI provider failure.
 *
 * Mirrors `aiProviderErrorMessage`'s branches, but yields a low-cardinality token instead
 * of prose. `usage_events.error_kind` stores this: the user-facing string embeds provider
 * names, model names and truncated upstream text, which is unqueryable in aggregate.
 */
export type AiErrorKind =
  | "auth"
  | "quota"
  | "rate_limit"
  | "timeout"
  | "model_unavailable"
  | "empty_response"
  | "truncated"
  | "refusal"
  | "other";

export function classifyAiError(err: unknown): AiErrorKind {
  // `AiFinishError` (ai-finish.ts) is matched by name, not instanceof: that module imports this one.
  if (err instanceof Error && err.name === "AiFinishError") {
    return (err as Error & { kind?: string }).kind === "refusal" ? "refusal" : "truncated";
  }
  const message = toUserFacingError(err, "request failed").message;

  if (/^Empty AI response$/i.test(message)) return "empty_response";
  const base = withErrorName(err, message);
  if (/api key|unauthorized|401|invalid.*key/i.test(base)) return "auth";
  if (OPENROUTER_PAYMENT_REQUIRED.test(base)) return "quota";
  if (isQuotaExhaustion(base)) return "quota";
  if (/rate limit|429|quota|resource.?exhausted/i.test(base)) return "rate_limit";
  if (TIMED_OUT.test(base)) return "timeout";
  if (/model|not found|404/i.test(base)) return "model_unavailable";
  return "other";
}

/**
 * A provider has rejected the refresh token itself — the user must reconnect.
 *
 * Distinct from a transport failure on purpose. A provider outage or a missing client
 * secret must never mark accounts as needing reauth; only a token-level rejection should.
 */
export class ReauthRequiredError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ReauthRequiredError";
  }
}

/**
 * Whether an OAuth token-endpoint response means "this grant is dead, reconnect" rather
 * than "try again later". Google and Microsoft both return 400 with an `invalid_grant`
 * error code for a revoked or expired refresh token.
 *
 * The consent family is the same verdict in different words: Microsoft answers a refresh
 * that now needs MFA or fresh admin consent with `interaction_required`, `consent_required`
 * or `login_required`, and Google answers a Workspace re-auth policy with `invalid_rapt`.
 * None of them clears on its own, so treating them as transient kept those rows `active`
 * and failing on every run with no alert.
 */
export function isRefreshRejection(status: number, body: string): boolean {
  if (status !== 400 && status !== 401) return false;
  return /invalid_grant|invalid_client|unauthorized_client|interaction_required|consent_required|login_required|invalid_rapt/i.test(
    body
  );
}
