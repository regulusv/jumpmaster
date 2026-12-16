import type { DrivingMode, ModelCapabilities, ObserveOptions, Pilot, PilotOptions } from "@anydive/protocol";
import { AnthropicPilot } from "./anthropic.ts";
import { GeminiPilot } from "./gemini.ts";
import { OpenAIPilot } from "./openai.ts";
import { OpenAICompatiblePilot } from "./openai-compatible.ts";

export { AnthropicPilot, mapComputerMember, HALTED_TEXT } from "./anthropic.ts";
export { OpenAIPilot, mapOpenAIAction } from "./openai.ts";
export { GeminiPilot, mapGeminiCall } from "./gemini.ts";
export { OpenAICompatiblePilot } from "./openai-compatible.ts";
export { ScriptedPilot, SolverPilot, type ScriptStep, type ScriptedPilotOptions } from "./mock.ts";
export { ModelRegistry, BUILTIN_MODELS } from "./registry.ts";
export { canonicalTools, parseCanonicalCall, extractJsonActions, CanonicalParseError } from "./shared/canonical-tools.ts";
export { systemPrompt, renderElements } from "./shared/prompt.ts";

/**
 * Create a pilot for a model. The adapter is chosen from the capability descriptor and the driving
 * mode, never from the vendor name: a Claude model asked to drive in "vision" mode uses the
 * generic adapter only if its descriptor routes it there.
 */
export function createPilot(options: PilotOptions): Pilot {
  const c: ModelCapabilities = options.capabilities;
  if (options.mode === "realtime") throw new Error("realtime (mode A) adapters arrive in v0.2");
  if (options.mode === "native") {
    if (c.actionInterfaces.includes("anthropic-computer-toolset")) return new AnthropicPilot(options);
    if (c.actionInterfaces.includes("openai-computer")) return new OpenAIPilot(options);
    if (c.actionInterfaces.includes("gemini-computer-use")) return new GeminiPilot(options);
    throw new Error(`${c.ref} has no native computer-use interface`);
  }
  if (c.adapter === "mock") throw new Error("mock models are created by tests directly");
  // Vision/text go through the generic Chat Completions adapter. OpenAI and Gemini expose
  // compatible endpoints; Claude is driven only through its native toolset.
  const compatBase: Record<string, string> = {
    openai: "https://api.openai.com/v1",
    gemini: "https://generativelanguage.googleapis.com/v1beta/openai/",
  };
  if (c.adapter === "openai-compatible") return new OpenAICompatiblePilot(options);
  if (compatBase[c.adapter])
    return new OpenAICompatiblePilot({ ...options, baseUrl: options.baseUrl ?? compatBase[c.adapter], capabilities: { ...c, coordinateSpace: c.adapter === "gemini" ? "normalized-1000" : c.coordinateSpace } });
  throw new Error(`${c.ref}: no ${options.mode}-mode adapter; use mode "native"`);
}

/** What a session needs to drive a model: shaped like core's PilotSlot (providers does not import core). */
export interface ModelSlot {
  ref: string;
  create(): Pilot;
  pricing?: { inputPerMTok: number; outputPerMTok: number; cacheReadPerMTok?: number };
  coordinateSpace: ModelCapabilities["coordinateSpace"];
}

export function pilotSlot(options: PilotOptions): ModelSlot {
  const c = options.capabilities;
  const coordinateSpace = options.mode !== "native" && c.adapter === "gemini" ? "normalized-1000" : c.coordinateSpace;
  return { ref: c.ref, create: () => createPilot(options), pricing: c.pricing, coordinateSpace };
}

/**
 * Observation settings per model and mode. Native and vision pilots get a screenshot sized to the
 * model's preferred edge plus the element list; vision also gets numbered marks; text gets no image.
 */
export function observeOptionsFor(c: ModelCapabilities, mode: DrivingMode): ObserveOptions {
  const max = c.image?.maxLongEdge ?? 1280;
  return {
    frame: mode !== "text",
    maxLongEdge: Math.min(c.image?.preferredLongEdge ?? max, max),
    maxPixels: c.image?.maxPixels,
    accessibility: true,
    marks: mode === "vision",
    format: "png",
  };
}
