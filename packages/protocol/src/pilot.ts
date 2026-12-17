import type { Action } from "./actions.ts";
import type { DrivingMode, ModelCapabilities, ReasoningLevel } from "./capabilities.ts";
import type { Frame, Observation } from "./device.ts";

/**
 * Pilot adapter interface: "observation in, action events out".
 * Adapters do not know sessions, devices or UI. They keep the vendor-specific history.
 */
export const PILOT_API_VERSION = "1.0.0";

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

/** A vendor's own "this needs a human" signal attached to a call. */
export interface VendorSafetySignal {
  kind: "require_confirmation" | "blocked";
  message: string;
  /** Opaque data the adapter needs to acknowledge the check on the next turn. */
  token?: unknown;
}

export type PilotEvent =
  /** One canonical action. Several may share a callId (a vendor call that expands into a sequence). */
  | { type: "action"; callId: string; seq: number; action: Action; safety?: VendorSafetySignal }
  /** Narration or a final answer from the model. */
  | { type: "text"; text: string }
  /** `model`: the model the vendor says actually answered (differs from the requested one after a server-side fallback). */
  | { type: "usage"; usage: Usage; model?: string }
  | { type: "refusal"; message: string; category?: string }
  /** Model output could not be parsed into actions; the core reports this back on the next turn. */
  | { type: "invalid"; callId?: string; message: string }
  | { type: "turn_end"; reason: "tool_calls" | "end_turn" | "max_tokens" | "refusal" | "error" }
  /**
   * The first piece of model output arrived on the stream (text, thinking, or a tool call). Once
   * per turn. Adapters that cannot see it (non-streaming) do not send it; nothing is estimated.
   */
  | { type: "first_token" }
  /** Spoken narration (a streaming pilot's audio), for the app to play. Never logged. */
  | { type: "speech"; data: string; mime: string };

export interface CallResult {
  callId: string;
  ok: boolean;
  /** Set when the call was never executed because an earlier action in the same turn failed. */
  halted?: boolean;
  /** Error or info text for the model ("OK", "X=512, Y=384", "refused: password field"). */
  text: string;
  /** Image result for screenshot / zoom calls. */
  image?: Frame;
  /** The user confirmed the vendor safety signal attached to this call. */
  acknowledgedSafety?: unknown;
}

export interface TurnInput {
  /** New instruction from the user (first turn, or an interruption that redirects the task). */
  instruction?: string;
  /** Fresh observation after the previous turn's actions settled. */
  observation: Observation;
  /** Results for every call the previous turn emitted, in order. */
  results: CallResult[];
  /** Extra context for the model (e.g. "the user paused you and resumed"). */
  note?: string;
}

export interface PilotOptions {
  capabilities: ModelCapabilities;
  mode: DrivingMode;
  reasoning: ReasoningLevel;
  apiKey?: string;
  /** Overrides the base URL (local servers, proxies). */
  baseUrl?: string;
  /** Injected for conformance tests: replays recorded vendor responses. */
  fetch?: typeof globalThis.fetch;
  /** System prompt additions from config. */
  systemPrompt?: string;
  maxOutputTokens?: number;
  locale?: string;
  /** One line describing the device, e.g. "macOS 26.1, 1512x982 screen". */
  environment?: string;
  /**
   * Fast loop (modes B-D): short replies, at most `maxActionsPerTurn` actions, frames only when the
   * screen changed. The system prompt says so once; it stays byte-stable so caches keep hitting.
   */
  fastLoop?: { maxActionsPerTurn: number };
}

export interface Pilot {
  readonly ref: string;
  readonly mode: DrivingMode;
  turn(input: TurnInput, signal?: AbortSignal): AsyncIterable<PilotEvent>;
  /** Approximate size of the vendor history, for cost display. */
  historyLength(): number;
  /**
   * Streaming pilots (mode E): take a frame between turns, as the screen changes. The pilot keeps
   * its own rate limit; frames it cannot use are dropped.
   */
  pushFrame?(frame: Frame): void;
  /** Close a long-lived connection. Called when the session ends or switches pilots. */
  close?(): Promise<void>;
}

export type PilotFactory = (options: PilotOptions) => Pilot;
