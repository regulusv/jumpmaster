import { ModelCapabilitiesSchema, type ModelCapabilities, type ModelCapabilitiesInput } from "@jumpmaster/protocol";

/**
 * Built-in capability descriptors. `status: "verified"` means the fields were checked against the
 * vendor's docs or SDK types on `asOf`; "unverified" entries are best guesses to confirm before a
 * leaderboard run (see docs/adding-a-model.md). Users can override any field in config.
 */

const AS_OF = "2026-12-16";

const anthropic = (model: string, displayName: string, price: [number, number, number] | undefined, extra: Partial<ModelCapabilitiesInput> = {}): ModelCapabilitiesInput => ({
  ref: `anthropic:${model}`,
  provider: "anthropic",
  model,
  displayName,
  adapter: "anthropic",
  apiKeyEnv: "ANTHROPIC_API_KEY",
  inputModalities: ["text", "image"],
  actionInterfaces: ["anthropic-computer-toolset"],
  coordinateSpace: "image-pixels",
  // Toolset limit: 2576 px long edge and 4784 visual tokens (~3.75 MP). The API rejects, not resizes.
  image: { maxLongEdge: 2576, maxPixels: 3_750_000, preferredLongEdge: 1280 },
  streamingToolArgs: false,
  multipleActionsPerTurn: true,
  historyRewrite: "append-only",
  reasoning: { param: "output_config.effort", levels: { fast: "low", default: "medium", thorough: "high" } },
  safetySignals: ["stop_reason=refusal"],
  pricing: price ? { inputPerMTok: price[0], outputPerMTok: price[1], cacheReadPerMTok: price[2], currency: "USD", asOf: AS_OF } : undefined,
  conformance: "passed",
  status: "verified",
  ...extra,
});

const openai = (model: string, extra: Partial<ModelCapabilitiesInput> = {}): ModelCapabilitiesInput => ({
  ref: `openai:${model}`,
  provider: "openai",
  model,
  adapter: "openai",
  apiKeyEnv: "OPENAI_API_KEY",
  inputModalities: ["text", "image"],
  actionInterfaces: ["openai-computer", "function-calling"],
  coordinateSpace: "image-pixels",
  image: { maxLongEdge: 2048, preferredLongEdge: 1280 },
  multipleActionsPerTurn: true,
  historyRewrite: "append-only",
  reasoning: { param: "reasoning.effort", levels: { fast: "low", default: "medium", thorough: "high" } },
  safetySignals: ["pending_safety_checks"],
  conformance: "passed",
  status: "unverified",
  notes: "Model name is listed in openai@7.75.0 types; computer-tool support and pricing not yet confirmed.",
  ...extra,
});

const gemini = (model: string, extra: Partial<ModelCapabilitiesInput> = {}): ModelCapabilitiesInput => ({
  ref: `gemini:${model}`,
  provider: "gemini",
  model,
  adapter: "gemini",
  apiKeyEnv: "GEMINI_API_KEY",
  inputModalities: ["text", "image"],
  actionInterfaces: ["gemini-computer-use", "function-calling"],
  coordinateSpace: "normalized-1000",
  image: { maxLongEdge: 3072, preferredLongEdge: 1280 },
  multipleActionsPerTurn: true,
  historyRewrite: "append-only",
  reasoning: { param: "thinkingConfig.thinkingLevel", levels: { fast: "LOW", default: "MEDIUM", thorough: "HIGH" } },
  safetySignals: ["safety_decision"],
  conformance: "passed",
  status: "unverified",
  ...extra,
});

const compat = (
  provider: string,
  model: string,
  baseUrl: string,
  apiKeyEnv: string | undefined,
  vision: boolean,
  extra: Partial<ModelCapabilitiesInput> = {},
): ModelCapabilitiesInput => ({
  ref: `${provider}:${model}`,
  provider,
  model,
  adapter: "openai-compatible",
  baseUrl,
  apiKeyEnv,
  inputModalities: vision ? ["text", "image"] : ["text"],
  actionInterfaces: ["function-calling", "json-in-text"],
  coordinateSpace: "image-pixels",
  image: vision ? { maxLongEdge: 1920, preferredLongEdge: 1280 } : undefined,
  multipleActionsPerTurn: true,
  historyRewrite: "allowed",
  conformance: "passed",
  status: "unverified",
  ...extra,
});

export const BUILTIN_MODELS: ModelCapabilitiesInput[] = [
  // --- Anthropic: computer_toolset_20260801 (checked against @anthropic-ai/sdk 1.21.0 types and the computer-use docs) ---
  anthropic("claude-opus-5-5", "Claude Opus 5.5", [4, 20, 0.2], { options: { serverFallbacks: true } }),
  anthropic("claude-sonnet-5-5", "Claude Sonnet 5.5", [2, 10, 0.1], { options: { serverFallbacks: true } }),
  anthropic("claude-fable-5-2", "Claude Fable 5.2", [8, 40, 0.2], {
    options: { serverFallbacks: true },
    reasoning: { param: "output_config.effort", levels: { fast: "low", default: "high", thorough: "xhigh" } },
  }),
  anthropic("claude-haiku-5-5", "Claude Haiku 5.5", [0.1, 0.5, 0.01], {
    status: "unverified",
    notes: "Computer toolset support on Haiku 5.5 not confirmed; cache-read price is an estimate.",
  }),

  // --- OpenAI: Responses API `computer` tool ---
  openai("gpt-6.1-terra", { displayName: "GPT-6.1 Terra", notes: "The model behind OpenAI Skydive. Pricing not confirmed." }),
  openai("gpt-6.2-sol", { displayName: "GPT-6.2 Sol" }),
  openai("gpt-6.2-astra", { displayName: "GPT-6.2 Astra" }),

  // --- Google: computer_use tool, desktop environment, 0-1000 coordinates ---
  gemini("gemini-3.8-flash", {
    displayName: "Gemini 3.8 Flash",
    status: "verified",
    notes: "Name from the computer-use docs example (2026-11). Paid list price through 2026-12-31; it doubles on 2027-01-01. Free tier costs nothing.",
    pricing: { inputPerMTok: 0.75, outputPerMTok: 3.75, cacheReadPerMTok: 0.075, currency: "USD", asOf: AS_OF },
  }),
  gemini("gemini-4-argon", { displayName: "Gemini 4 Argon" }),
  gemini("gemini-3.5-flash-lite", {
    displayName: "Gemini 3.5 Flash-Lite",
    status: "verified",
    notes: "Verified by a full canvas run with a real key (2026-12-16). Paid list price. Free tier costs nothing.",
    pricing: { inputPerMTok: 0.3, outputPerMTok: 2.5, cacheReadPerMTok: 0.03, currency: "USD", asOf: AS_OF },
  }),
  // Streaming (mode E): one Live API session per task, frames pushed as the screen changes.
  gemini("gemini-3.8-live", {
    displayName: "Gemini 3.8 Live",
    adapter: "gemini-live",
    inputModalities: ["text", "image", "audio", "video-frames"],
    actionInterfaces: ["live-function-calling"],
    image: { maxLongEdge: 1536, preferredLongEdge: 1024 },
    multipleActionsPerTurn: false,
    reasoning: undefined,
    safetySignals: [],
    realtime: { transport: "websocket", maxFps: 1, maxSessionSeconds: 120 },
    conformance: "untested",
    status: "unverified",
    notes:
      "Name from the Live API capabilities guide (2026-11). Answers in audio only; the words come back as a transcription. At most 1 frame/s; audio+video sessions last 2 minutes unless resumed. Adapter tested only with recorded messages. No list price recorded.",
  }),

  // --- OpenAI-compatible: vision (mode C) and text-only (mode D). Base URLs and names are placeholders to confirm. ---
  compat("deepseek", "deepseek-chat", "https://api.deepseek.com/v1", "DEEPSEEK_API_KEY", false, { displayName: "DeepSeek (chat)" }),
  compat("qwen", "qwen3-vl-plus", "https://dashscope.aliyuncs.com/compatible-mode/v1", "DASHSCOPE_API_KEY", true, {
    displayName: "Qwen3-VL Plus",
    coordinateSpace: "normalized-1000",
    notes: "Coordinate convention assumed 0-1000; confirm before benchmarking.",
  }),
  compat("doubao", "doubao-seed-1-6-vision", "https://ark.cn-beijing.volces.com/api/v3", "ARK_API_KEY", true, {
    displayName: "Doubao Seed vision",
    coordinateSpace: "normalized-1000",
  }),
  compat("kimi", "kimi-latest", "https://api.moonshot.cn/v1", "MOONSHOT_API_KEY", true, { displayName: "Kimi" }),
  compat("zhipu", "glm-4.5v", "https://open.bigmodel.cn/api/paas/v4", "ZHIPUAI_API_KEY", true, { displayName: "GLM-4.5V", coordinateSpace: "normalized-1000" }),
  compat("openrouter", "openrouter/auto", "https://openrouter.ai/api/v1", "OPENROUTER_API_KEY", true, { displayName: "OpenRouter (auto)" }),
  compat("ollama", "qwen3-vl:8b", "http://localhost:11434/v1", undefined, true, {
    displayName: "Ollama Qwen3-VL 8B (local)",
    actionInterfaces: ["json-in-text", "function-calling"],
    options: { streamUsage: false },
  }),
  compat("lmstudio", "local-model", "http://localhost:1234/v1", undefined, true, { displayName: "LM Studio (local)" }),

  // --- Mock (tests, demos, benchmark self-checks) ---
  {
    ref: "mock:scripted",
    provider: "mock",
    model: "scripted",
    adapter: "mock",
    inputModalities: ["text", "image"],
    actionInterfaces: ["function-calling"],
    coordinateSpace: "screen-points",
    conformance: "passed",
    status: "verified",
    pricing: { inputPerMTok: 0, outputPerMTok: 0, currency: "USD", asOf: AS_OF },
  },
];

/** TOML uses snake_case; descriptors use camelCase. Converts nested tables too (image, pricing, options stay as given). */
function camelKeys(v: unknown, depth = 0): unknown {
  if (Array.isArray(v) || v === null || typeof v !== "object" || depth > 2) return v;
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>).map(([k, x]) => [k === "options" ? k : k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase()), k === "options" ? x : camelKeys(x, depth + 1)]),
  );
}

export class ModelRegistry {
  #models = new Map<string, ModelCapabilities>();

  constructor(entries: ModelCapabilitiesInput[] = BUILTIN_MODELS) {
    for (const e of entries) this.add(e);
  }

  add(entry: ModelCapabilitiesInput): ModelCapabilities {
    const parsed = ModelCapabilitiesSchema.parse(entry);
    this.#models.set(parsed.ref, parsed);
    return parsed;
  }

  /**
   * Merge a user config entry ([models."provider:model"] in snake_case) over a built-in one,
   * or register a new model when the ref is unknown.
   */
  applyUserEntry(ref: string, raw: Record<string, unknown>): ModelCapabilities {
    const camel = camelKeys(raw) as Record<string, unknown>;
    const base = this.#models.get(ref);
    const [provider, ...rest] = ref.split(":");
    const merged = {
      ...(base ?? {
        provider,
        model: rest.join(":"),
        adapter: "openai-compatible",
        inputModalities: ["text"],
        actionInterfaces: ["function-calling"],
      }),
      ...camel,
      ref,
      status: "user",
    };
    return this.add(merged as ModelCapabilitiesInput);
  }

  get(ref: string): ModelCapabilities | undefined {
    return this.#models.get(ref);
  }

  /** Resolve a ref. Unknown models of a known OpenAI-compatible provider inherit its endpoint. */
  resolve(ref: string): ModelCapabilities {
    const hit = this.#models.get(ref);
    if (hit) return hit;
    const [provider, ...rest] = ref.split(":");
    const model = rest.join(":");
    if (!provider || !model) throw new Error(`model ref must look like "provider:model", got "${ref}"`);
    const sibling = [...this.#models.values()].find((m) => m.provider === provider);
    if (!sibling) throw new Error(`unknown provider "${provider}" in "${ref}". Add it under [models."${ref}"] in your config.`);
    return this.add({
      ...sibling,
      ref,
      model,
      displayName: undefined,
      pricing: undefined,
      status: "unverified",
      notes: `Not in the built-in registry; inherited endpoint and capabilities from ${sibling.ref}.`,
    });
  }

  list(): ModelCapabilities[] {
    return [...this.#models.values()];
  }
}
