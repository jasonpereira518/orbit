/**
 * Verifies the fast-model map covers every provider with a known cheap model.
 * No DB, no network. Run: npx tsx scripts/smoke-fast-model.ts
 */
import { FAST_MODELS, VISION_MODELS } from "../src/lib/ai-models";
import {
  AI_PROVIDERS,
  DEFAULT_MODELS,
  PROVIDER_MODELS,
  anthropicAcceptsTemperature,
  anthropicEffort,
  anthropicMaxTokens,
  resolveAiModel,
} from "../src/lib/ai-providers";
import { priceFor } from "../src/lib/ai-pricing";
import { readFileSync } from "node:fs";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

async function main() {
  for (const p of AI_PROVIDERS) {
    const fast = FAST_MODELS[p.id];
    check(`${p.id} has a fast model`, typeof fast === "string" && fast.length > 0);
    check(
      `${p.id} fast model is in the known roster`,
      PROVIDER_MODELS[p.id].some((m) => m.value === fast),
      fast
    );
  }

  // B8: `claude-opus-4` is not a model id, so every Anthropic user who picked it got
  // "That Anthropic model isn't available" on every feature.
  check("no preset is the invalid claude-opus-4", !PROVIDER_MODELS.anthropic.some((m) => m.value === "claude-opus-4"));
  // Sonnet 4.5 retired Nov 30 2026 and Opus 4.5 retires Jan 22 2027. A retired id is a 404 on
  // every feature, so nothing may still offer, default to, or resolve to one.
  const retired = /^claude-(sonnet|opus)-4-5/;
  check("no preset is a retired Claude model", !PROVIDER_MODELS.anthropic.some((m) => retired.test(m.value)));
  check("the Anthropic default is a served model", DEFAULT_MODELS.anthropic === "claude-sonnet-5-6", DEFAULT_MODELS.anthropic);
  check("so is the one that reads photos", VISION_MODELS.anthropic === "claude-sonnet-5-6", VISION_MODELS.anthropic);
  for (const [stored, now] of [
    ["claude-sonnet-4-5", "claude-sonnet-5-6"],
    ["claude-sonnet-4-5-20250929", "claude-sonnet-5-6"],
    ["claude-opus-4", "claude-opus-5-5"],
    ["claude-opus-4-5", "claude-opus-5-5"],
    ["claude-opus-4-5-20251101", "claude-opus-5-5"],
  ]) {
    check(`a stored ${stored} migrates on read`, resolveAiModel("anthropic", stored) === now, resolveAiModel("anthropic", stored));
  }
  check("a custom model that is still served is left alone", resolveAiModel("anthropic", "claude-sonnet-4-6") === "claude-sonnet-4-6");

  // Sonnet and Opus 5.x always think, and thinking spends the same budget as the answer.
  check("Sonnet 5.6 and Opus 5.5 think at low effort", ["claude-sonnet-5-6", "claude-opus-5-5"].every((m) => anthropicEffort(m).output_config?.effort === "low"));
  check("a model without the effort dial is not sent it", anthropicEffort("claude-haiku-4-5").output_config === undefined && anthropicEffort("claude-sonnet-4-6").output_config === undefined);
  check("a 400-token answer keeps its 400 tokens after thinking", anthropicMaxTokens("claude-sonnet-5-6", 400) === 16_400, String(anthropicMaxTokens("claude-sonnet-5-6", 400)));
  check("models that already fit their caps keep them", anthropicMaxTokens("claude-haiku-5-5", 400) === 400 && anthropicMaxTokens("claude-sonnet-4-6", 400) === 400);
  // Above 21,333 the SDK throws before sending: capture's truncation retry asks for 24,576.
  check("no request asks for more than the SDK will send unstreamed", ["claude-sonnet-5-6", "claude-haiku-5-5"].every((m) => anthropicMaxTokens(m, 24_576) === 21_333));
  for (const p of AI_PROVIDERS) {
    // OpenRouter reports its own real cost (a later task adds `reportedCostMicros`); it is
    // deliberately absent from the static `ai-pricing.ts` table, which would otherwise be a
    // second, always-stale guess at what OpenRouter itself already tells Orbit precisely.
    if (p.id === "openrouter") continue;
    for (const m of PROVIDER_MODELS[p.id]) {
      check(`${m.value} has a price row`, priceFor(m.value) !== null);
    }
  }
  const opus = priceFor("claude-opus-4-5");
  check("claude-opus-4-5 prices at $5 / $25, not the Opus 4.0 row", opus?.input === 5 && opus?.output === 25, JSON.stringify(opus));
  const rates = (m: string) => { const p = priceFor(m); return `${p?.input}/${p?.output}/${p?.cachedInput}`; };
  check("Sonnet 5.5 and 5.6 price their cheaper cache reads", rates("claude-sonnet-5-6") === "2/10/0.1" && rates("claude-sonnet-5-5") === "2/10/0.1", rates("claude-sonnet-5-6"));
  check("Opus 5.5 and 5.6 do not price as Opus 5", rates("claude-opus-5-5") === "4/20/0.2" && rates("claude-opus-5-6") === "4/20/0.2", rates("claude-opus-5-5"));
  check("Sonnet 5 and Opus 5 keep their own", rates("claude-sonnet-5") === "2/10/0.2" && rates("claude-opus-5") === "5/25/0.5");

  check("sonnet 4.5 accepts temperature", anthropicAcceptsTemperature("claude-sonnet-4-5"));
  check("a dated sonnet 4.5 snapshot accepts it", anthropicAcceptsTemperature("claude-sonnet-4-5-20250929"));
  check("haiku 4.5 accepts it", anthropicAcceptsTemperature("claude-haiku-4-5"));
  check("opus 4.5 accepts it", anthropicAcceptsTemperature("claude-opus-4-5"));
  check("opus 4.7 does not", !anthropicAcceptsTemperature("claude-opus-4-7"));
  check("opus 5 does not", !anthropicAcceptsTemperature("claude-opus-5"));
  check("sonnet 5 does not", !anthropicAcceptsTemperature("claude-sonnet-5"));
  check("an unknown future id does not (omitting is always safe)", !anthropicAcceptsTemperature("claude-something-6"));

  const aiSource = readFileSync("src/lib/ai.ts", "utf8");
  check(
    "all three Anthropic calls gate temperature (webSearchJson's included)",
    (aiSource.match(/anthropicAcceptsTemperature\(model\)/g)?.length ?? 0) === 3
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => { console.error(err); process.exit(1); });
