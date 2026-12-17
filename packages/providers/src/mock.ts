import { ActionSchema, type Action, type ActionInput, type DrivingMode, type Observation, type Pilot, type PilotEvent, type TurnInput } from "@jumpmaster/protocol";

/**
 * Mock pilots for tests, demos and benchmark self-checks. No network, no keys.
 */

export type ScriptStep =
  | ActionInput[]
  | ((input: TurnInput) => ActionInput[] | Promise<ActionInput[]>)
  | { refuse: string }
  | { error: string }
  | { text: string; actions?: ActionInput[] };

export interface ScriptedPilotOptions {
  ref?: string;
  mode?: DrivingMode;
  /** Simulated model latency per turn. */
  latencyMs?: number;
  /** Tokens reported per turn, for cost tests. */
  usage?: { inputTokens: number; outputTokens: number };
  /** Delay between streamed actions. */
  actionDelayMs?: number;
}

/** Replays a fixed script, one step per turn. Ends with `done` when the script runs out. */
export class ScriptedPilot implements Pilot {
  readonly ref: string;
  readonly mode: DrivingMode;
  readonly inputs: TurnInput[] = [];
  #steps: ScriptStep[];
  #i = 0;
  #opts: ScriptedPilotOptions;

  constructor(steps: ScriptStep[], opts: ScriptedPilotOptions = {}) {
    this.#steps = steps;
    this.#opts = opts;
    this.ref = opts.ref ?? "mock:scripted";
    this.mode = opts.mode ?? "native";
  }

  historyLength(): number {
    return this.inputs.length;
  }

  async *turn(input: TurnInput, signal?: AbortSignal): AsyncGenerator<PilotEvent> {
    this.inputs.push(input);
    const turn = this.#i++;
    if (this.#opts.latencyMs) await sleep(this.#opts.latencyMs, signal);
    if (signal?.aborted) return;
    if (this.#opts.usage) yield { type: "usage", usage: this.#opts.usage };
    const step = this.#steps[turn];
    if (step === undefined) {
      yield { type: "action", callId: `t${turn}_done`, seq: 0, action: { type: "done", success: true, summary: "script finished" } };
      yield { type: "turn_end", reason: "tool_calls" };
      return;
    }
    if (!Array.isArray(step) && typeof step === "object" && "refuse" in step) {
      yield { type: "refusal", message: step.refuse };
      yield { type: "turn_end", reason: "refusal" };
      return;
    }
    if (!Array.isArray(step) && typeof step === "object" && "error" in step) throw new Error(step.error);
    let actions: ActionInput[];
    if (typeof step === "function") actions = await step(input);
    else if (Array.isArray(step)) actions = step;
    else {
      yield { type: "text", text: step.text };
      actions = step.actions ?? [];
    }
    let seq = 0;
    for (const [i, a] of actions.entries()) {
      if (signal?.aborted) return;
      if (i > 0 && this.#opts.actionDelayMs) await sleep(this.#opts.actionDelayMs, signal);
      yield { type: "action", callId: `t${turn}_c${i}`, seq: seq++, action: ActionSchema.parse(a) };
    }
    yield { type: "turn_end", reason: actions.length ? "tool_calls" : "end_turn" };
  }
}

/**
 * Calls a solver with each observation. The solver returns the next actions, or "done".
 * Benchmark tasks ship a reference solver so every task is proven solvable and every judge is
 * proven to pass on a correct run (see packages/bench).
 */
export class SolverPilot implements Pilot {
  readonly ref: string;
  readonly mode: DrivingMode = "text";
  #solve: (obs: Observation, turn: number, input: TurnInput) => ActionInput[] | "done" | Promise<ActionInput[] | "done">;
  #turn = 0;

  /** `solve` also gets the turn input, so scripts can react to a new instruction from the user. */
  constructor(solve: (obs: Observation, turn: number, input: TurnInput) => ActionInput[] | "done" | Promise<ActionInput[] | "done">, ref = "mock:reference") {
    this.#solve = solve;
    this.ref = ref;
  }

  historyLength(): number {
    return this.#turn;
  }

  async *turn(input: TurnInput): AsyncGenerator<PilotEvent> {
    const t = this.#turn++;
    const failed = input.results.find((r) => !r.ok);
    if (failed) {
      yield { type: "action", callId: `s${t}`, seq: 0, action: { type: "done", success: false, summary: `reference solver hit an error: ${failed.text}` } };
      yield { type: "turn_end", reason: "tool_calls" };
      return;
    }
    const next = await this.#solve(input.observation, t, input);
    if (next === "done") {
      yield { type: "action", callId: `s${t}`, seq: 0, action: { type: "done", success: true, summary: "reference solution complete" } };
      yield { type: "turn_end", reason: "tool_calls" };
      return;
    }
    let seq = 0;
    for (const [i, a] of next.entries()) yield { type: "action", callId: `s${t}_${i}`, seq: seq++, action: ActionSchema.parse(a) as Action };
    yield { type: "turn_end", reason: "tool_calls" };
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });
}
