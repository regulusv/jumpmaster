import type { Action } from "./actions.ts";
import type { DrivingMode } from "./capabilities.ts";
import type { DeviceAction } from "./device.ts";
import type { Usage } from "./pilot.ts";

export const SESSION_STATES = [
  "idle",
  "listening",
  "planning",
  "executing",
  "confirming",
  "paused",
  "done",
  "estopped",
] as const;
export type SessionState = (typeof SESSION_STATES)[number];

export type PolicyVerdict = "allow" | "confirm" | "deny";

/**
 * Session events. Written to the local JSONL log. Never contains image data.
 */
export type SessionEvent =
  | { type: "session_start"; at: number; sessionId: string; task: string; pilot: string; mode: DrivingMode; device: string }
  | { type: "mode_downgrade"; at: number; from: DrivingMode; to: DrivingMode; reason: string }
  | { type: "state"; at: number; from: SessionState; to: SessionState; reason?: string }
  | { type: "observation"; at: number; observationId: string; elements: number; frame?: { width: number; height: number } }
  | { type: "model_turn_start"; at: number; turn: number }
  | { type: "model_turn_end"; at: number; turn: number; latencyMs: number; firstActionMs?: number; reason: string }
  | { type: "model_text"; at: number; text: string }
  | { type: "action_proposed"; at: number; callId: string; seq: number; action: Action }
  | { type: "action_resolved"; at: number; callId: string; seq: number; device?: DeviceAction; note?: string }
  | { type: "policy"; at: number; callId: string; seq: number; verdict: PolicyVerdict; reasons: string[] }
  | { type: "confirmation"; at: number; callId: string; seq: number; approved: boolean; by: string }
  | { type: "action_result"; at: number; callId: string; seq: number; ok: boolean; message?: string; ms: number }
  | { type: "usage"; at: number; usage: Usage; costUsd?: number; model?: string }
  | { type: "pilot_fallback"; at: number; from: string; to: string; reason: string }
  | { type: "user_message"; at: number; text: string }
  /** A local reflex ran instead of a model turn (interactive use only). */
  | { type: "reflex"; at: number; text: string; name: string }
  /** Where one action's time went (see StepTiming). Sent after the action's result. */
  | ({ type: "step_timing"; at: number } & StepTiming)
  /**
   * The user touched the mouse or keyboard: the core released every key and button it held
   * (`released` false when the device could not confirm it), stopped the running action and
   * dropped the rest of the reply.
   */
  | { type: "human_takeover"; at: number; released: boolean }
  | { type: "refusal"; at: number; message: string }
  | { type: "error"; at: number; message: string }
  | { type: "session_end"; at: number; outcome: SessionOutcome };

export interface SessionOutcome {
  status: "success" | "failure" | "stopped" | "estopped" | "step_limit" | "timeout" | "cost_limit" | "error" | "refused";
  summary: string;
  steps: number;
  turns: number;
  usage: Usage;
  costUsd: number;
  /** Median model latency per turn, ms. */
  medianTurnLatencyMs: number;
  durationMs: number;
}

/**
 * Six moments of one action, in the session's clock (ms since epoch). A moment the interface
 * cannot see is left out, never estimated: no first token from a pilot that does not stream it,
 * no inject or done for an action that never reached the device.
 * - screenshotAt: the turn's observation (screenshot) was in hand
 * - requestAt: the turn's request went to the model
 * - firstTokenAt: the first model output arrived (shared by all actions of the turn)
 * - actionReadyAt: this action was parsed and handed to the core
 * - injectAt: the core started sending input for it to the device (after resolution and policy)
 * - doneAt: the device finished it
 */
export interface StepTiming {
  callId: string;
  seq: number;
  turn: number;
  action: string;
  screenshotAt?: number;
  requestAt: number;
  firstTokenAt?: number;
  actionReadyAt: number;
  injectAt?: number;
  doneAt?: number;
}
