import type { DrivingMode, ModelCapabilities, ObserveOptions, Pilot, PilotOptions } from "@jumpmaster/protocol";
import { AnthropicPilot } from "./anthropic.ts";
import { GeminiPilot } from "./gemini.ts";
import { GeminiLivePilot } from "./gemini-live.ts";
import { OpenAIPilot } from "./openai.ts";
import { OpenAICompatiblePilot } from "./openai-compatible.ts";

export { AnthropicPilot, mapComputerMember, HALTED_TEXT } from "./anthropic.ts";
export { OpenAIPilot, mapOpenAIAction } from "./openai.ts";
export { GeminiPilot, mapGeminiCall } from "./gemini.ts";
export { GeminiLivePilot, type LiveConnection, type LiveConnector } from "./gemini-live.ts";
export { RecordedLive, live } from "./live-replay.ts";
export { GeminiTranscriber, TRANSCRIBE_PROMPT, type Transcriber } from "./transcribe.ts";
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
  if (options.mode === "stream") {
    if (c.adapter === "gemini-live") return new GeminiLivePilot(options);
    throw new Error(`${c.ref} has no streaming adapter`);
  }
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
  /** The adapter accepts a turn without a new screenshot (fast loop skips unchanged frames). */
  framesOptional?: boolean;
}

/**
 * Adapters that can take a turn without a new screenshot. OpenAI's computer_call_output and
 * Gemini's computer-use function responses carry a screenshot every time, so they always get one.
 */
function framesOptional(options: PilotOptions): boolean {
  const c = options.capabilities;
  if (options.mode === "native") return c.actionInterfaces.includes("anthropic-computer-toolset");
  // A streaming pilot answers every result with the frame that shows it.
  if (options.mode === "stream") return false;
  return true;
}

export function pilotSlot(options: PilotOptions): ModelSlot {
  const c = options.capabilities;
  const coordinateSpace = options.mode !== "native" && (c.adapter === "gemini" || c.adapter === "gemini-live") ? "normalized-1000" : c.coordinateSpace;
  return { ref: c.ref, create: () => createPilot(options), pricing: c.pricing, coordinateSpace, framesOptional: framesOptional(options) };
}

/** Fast-loop frame size when a descriptor gives no minLongEdge. A guess, not measured per model. */
export const FAST_LOOP_DEFAULT_EDGE = 1024;

/**
 * Observation settings per model and mode. Native and vision pilots get a screenshot sized to the
 * model's preferred edge plus the element list; vision also gets numbered marks; text gets no image.
 */
export function observeOptionsFor(c: ModelCapabilities, mode: DrivingMode, opts: { fastLoop?: boolean } = {}): ObserveOptions {
  const max = c.image?.maxLongEdge ?? 1280;
  const preferred = Math.min(c.image?.preferredLongEdge ?? max, max);
  // Fast loop: the smallest frame the descriptor allows. Without minLongEdge, 1024 at most.
  const edge = opts.fastLoop ? Math.min(c.image?.minLongEdge ?? Math.min(preferred, FAST_LOOP_DEFAULT_EDGE), preferred) : preferred;
  return {
    frame: mode !== "text",
    maxLongEdge: edge,
    maxPixels: c.image?.maxPixels,
    accessibility: true,
    marks: mode === "vision",
    // Live video frames go over a WebSocket at up to 1/s: JPEG keeps them small.
    format: mode === "stream" ? "jpeg" : "png",
  };
}
