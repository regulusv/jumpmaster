import { z } from "zod";
import { CoordinateSpaceSchema } from "./geometry.ts";

/**
 * Capability descriptor. The core picks a driving mode and builds observations from this,
 * never from a vendor name. Users can override or add entries in config.
 */

export const DrivingModeSchema = z.enum([
  "realtime", // A: duplex audio + frames + async function calls (v0.2)
  "stream", // E: one long connection; frames pushed as the screen changes, actions come back on it
  "native", // B: the vendor's own computer-use tool
  "vision", // C: image input + function calling / JSON
  "text", // D: text only, acts on accessibility element ids
]);
export type DrivingMode = z.infer<typeof DrivingModeSchema>;

export const ActionInterfaceSchema = z.enum([
  "anthropic-computer-toolset", // computer_toolset_20260801
  "openai-computer", // Responses API `computer` tool
  "gemini-computer-use", // computer_use tool, desktop environment
  "function-calling", // generic tools / function calling
  "live-function-calling", // function calling on a live (bidirectional streaming) session only
  "json-in-text", // JSON object in the text reply
]);
export type ActionInterface = z.infer<typeof ActionInterfaceSchema>;

export const ReasoningLevelSchema = z.enum(["fast", "default", "thorough"]);
export type ReasoningLevel = z.infer<typeof ReasoningLevelSchema>;

export const ModelCapabilitiesSchema = z.object({
  /** "<provider>:<model>", e.g. "anthropic:claude-opus-5-5". */
  ref: z.string().regex(/^[a-z0-9][a-z0-9._-]*:.+$/),
  provider: z.string(),
  model: z.string(),
  displayName: z.string().optional(),
  /** Adapter that speaks this model's protocol. */
  adapter: z.enum(["anthropic", "openai", "gemini", "gemini-live", "openai-compatible", "mock"]),
  baseUrl: z.string().url().optional(),
  /** Environment variable holding the API key. Absent for local servers. */
  apiKeyEnv: z.string().optional(),

  inputModalities: z.array(z.enum(["text", "image", "audio", "video-frames"])).min(1),
  actionInterfaces: z.array(ActionInterfaceSchema).min(1),
  coordinateSpace: CoordinateSpaceSchema.default("image-pixels"),
  image: z
    .object({
      maxLongEdge: z.number().int().positive(),
      maxPixels: z.number().int().positive().optional(),
      /** What we actually send, to save tokens. Must be <= maxLongEdge. */
      preferredLongEdge: z.number().int().positive().optional(),
      /** Smallest long edge the model still works well with; the fast loop sends this. */
      minLongEdge: z.number().int().positive().optional(),
    })
    .optional(),
  streamingToolArgs: z.boolean().default(false),
  multipleActionsPerTurn: z.boolean().default(false),
  historyRewrite: z.enum(["allowed", "append-only"]).default("allowed"),
  /** Maps fast/default/thorough to the vendor's knob. */
  reasoning: z
    .object({
      param: z.string(), // "output_config.effort" | "reasoning.effort" | "thinking_level" | "none"
      levels: z.object({ fast: z.string(), default: z.string(), thorough: z.string() }),
    })
    .optional(),
  /** How the vendor signals "needs confirmation" or refusal. Informational; adapters implement it. */
  safetySignals: z.array(z.string()).default([]),
  realtime: z
    .object({ transport: z.enum(["websocket", "webrtc"]), maxFps: z.number(), maxSessionSeconds: z.number() })
    .optional(),
  pricing: z
    .object({
      inputPerMTok: z.number().nonnegative(),
      outputPerMTok: z.number().nonnegative(),
      cacheReadPerMTok: z.number().nonnegative().optional(),
      currency: z.literal("USD").default("USD"),
      asOf: z.string(),
    })
    .optional(),
  /** Set when the adapter passed the conformance suite for this model's interface. */
  conformance: z.enum(["passed", "untested"]).default("untested"),
  /** "verified" = checked against vendor docs/SDK types on `asOf`; "unverified" = placeholder to confirm. */
  status: z.enum(["verified", "unverified", "user"]).default("unverified"),
  notes: z.string().optional(),
  /** Vendor-specific switches, e.g. { serverFallbacks: true }. */
  options: z.record(z.string(), z.unknown()).default({}),
});
export type ModelCapabilities = z.infer<typeof ModelCapabilitiesSchema>;
export type ModelCapabilitiesInput = z.input<typeof ModelCapabilitiesSchema>;

const MODE_ORDER: DrivingMode[] = ["realtime", "stream", "native", "vision", "text"];

/** Which driving modes this model can support, best first. */
export function supportedModes(c: ModelCapabilities): DrivingMode[] {
  const out: DrivingMode[] = [];
  const has = (i: ActionInterface) => c.actionInterfaces.includes(i);
  const image = c.inputModalities.includes("image");
  if (c.realtime && c.inputModalities.includes("audio") && image) out.push("realtime");
  if (c.realtime && c.inputModalities.includes("video-frames") && has("live-function-calling")) out.push("stream");
  if (image && (has("anthropic-computer-toolset") || has("openai-computer") || has("gemini-computer-use")))
    out.push("native");
  if (image && (has("function-calling") || has("json-in-text"))) out.push("vision");
  if (has("function-calling") || has("json-in-text")) out.push("text");
  return out.sort((a, b) => MODE_ORDER.indexOf(a) - MODE_ORDER.indexOf(b));
}

export interface ModeChoice {
  mode: DrivingMode;
  /** Human-readable reason when the chosen mode is lower than requested. */
  downgradedFrom?: DrivingMode;
  reason?: string;
}

/**
 * Pick the requested mode, or the best mode at or below it. Realtime is v0.2 and is skipped
 * unless `allowRealtime` is set; streaming (mode E) only when asked for by name or `allowStream`.
 */
export function chooseMode(
  c: ModelCapabilities,
  requested: DrivingMode | "auto" = "auto",
  opts: { allowRealtime?: boolean; allowStream?: boolean; deviceHasAx?: boolean } = {},
): ModeChoice {
  const modes = supportedModes(c).filter(
    (m) =>
      (m !== "realtime" || opts.allowRealtime) &&
      // Streaming is picked when asked for by name (or by the app), never by "auto" in the CLI and benchmark.
      (m !== "stream" || opts.allowStream || requested === "stream") &&
      (m !== "text" || opts.deviceHasAx !== false),
  );
  if (modes.length === 0) {
    throw new Error(
      `${c.ref} supports no driving mode on this device (needs image input or function calling${opts.deviceHasAx === false ? "; text mode needs an accessibility tree" : ""})`,
    );
  }
  if (requested === "auto") return { mode: modes[0]! };
  if (modes.includes(requested)) return { mode: requested };
  const lower = modes.find((m) => MODE_ORDER.indexOf(m) > MODE_ORDER.indexOf(requested));
  if (!lower) throw new Error(`${c.ref} cannot drive in mode "${requested}" or any lower mode`);
  return {
    mode: lower,
    downgradedFrom: requested,
    reason: `${c.ref} lacks what mode "${requested}" needs; using "${lower}"`,
  };
}
