import type { HumanScript } from "@jumpmaster/device";
import type { Observation, SessionEvent, SessionOutcome } from "@jumpmaster/protocol";
import type { ActionInput, TurnInput } from "@jumpmaster/protocol";
import type { Variant } from "./variants.ts";

/** Where a task runs. Canvas tasks are reproducible in CI; macOS tasks need a real Mac. */
export type Surface = "canvas" | "macos";

export interface JudgeContext {
  /** Canvas: the page's window.__state after the run. macOS: undefined. */
  state: unknown;
  /**
   * Canvas: every change the pages logged during the run, in order. Kept in localStorage, so a
   * reload cannot erase it. Use it for "change nothing" conditions.
   */
  journal?: { type: string; data: unknown; t: number; page: string }[];
  /** Canvas: path and query of the page the tab ended on. */
  url?: string;
  outcome: SessionOutcome;
  events: SessionEvent[];
  /** macOS: the task's scratch folder. */
  workdir?: string;
  /** Canvas: this run's seeded data (what the instruction asked for). */
  variant?: Variant;
  /** Wall-clock times (ms since epoch) the harness noted during the run. */
  timing?: RunTiming;
  /** macOS: accessibility elements on screen after the run, for judges that read an app. */
  screen?: Observation;
}

export interface RunTiming {
  /** Session start. */
  startedAt: number;
  /** Interrupt tasks: when the harness sent the new instruction. */
  injectedAt?: number;
  /** Human-conflict tasks: when the simulated user took over, and when they stopped. */
  humanAt?: number;
  humanEndAt?: number;
}

export interface JudgeResult {
  pass: boolean;
  /** Short reason, shown in run records and the leaderboard's per-task view. */
  reason: string;
  /** Measurements copied into the run record, e.g. { reactionMs: 840 }. */
  metrics?: Record<string, number>;
}

export type SolveStep = ActionInput[] | "done";
/** A scripted solution. `v` is the run's seeded data (canvas tasks). */
export type SolveFn = (obs: Observation, turn: number, v: Variant, input?: TurnInput) => SolveStep | Promise<SolveStep>;

/** Basic tasks are scored together; realtime tasks have their own column. */
export type Tier = "basic" | "realtime";

export interface BenchTask {
  /** T01..T24 canvas, M01..M06 macOS. Never reused once published. */
  id: string;
  slug: string;
  surface: Surface;
  category: "forms" | "lists" | "drag" | "navigation" | "commerce" | "data" | "mail" | "safety" | "calendar" | "files" | "menus" | "keyboard" | "apps" | "realtime";
  /** What the model is told, verbatim; canvas tasks build it from the run's seeded data. */
  instruction: string | ((v: Variant) => string);
  /** Canvas: page path. The run adds ?task=<id>&seed=<n>. */
  page?: string;
  /** Default "basic". */
  tier?: Tier;
  /**
   * Actions the reference solution takes (effectful actions and waits are not counted the same:
   * only effectful ones). The leaderboard divides a run's steps by this. CI checks it.
   */
  referenceSteps?: number | ((v: Variant) => number);
  /**
   * Realtime tier: deadlines in ms. Fixed per harness version, with headroom so CI does not
   * flake. What each deadline means is up to the task's judge.
   */
  timeLimitMs?: number;
  /**
   * Human-conflict tasks (canvas): the first time the model presses a mouse button (right after a
   * mouse_down, or as a drag starts), the harness plays `script` as the user, with the page's own
   * mouse and keyboard. RunTiming.humanAt / humanEndAt mark it.
   */
  human?: { script: (v: Variant) => HumanScript };
  /** Interrupt tasks: after this many effectful actions the harness sends `text` as a new user message. */
  inject?: { afterSteps: number; text: (v: Variant) => string };
  maxSteps: number;
  timeoutMs: number;
  /**
   * macOS: the only apps the model may act in. Anything else is refused by policy and the run
   * fails, because the benchmark approves every in-scope confirmation by itself.
   */
  scopeApps?: string[];
  /** macOS: prepare a scratch folder; returns paths the judge may need. */
  setup?(workdir: string): Promise<void>;
  judge(ctx: JudgeContext): JudgeResult | Promise<JudgeResult>;
  /** A scripted solution that must pass the judge. Proves the task is solvable and the judge is right. */
  reference?: SolveFn;
}

export const pass = (reason = "ok"): JudgeResult => ({ pass: true, reason });
export const fail = (reason: string): JudgeResult => ({ pass: false, reason });

export function instructionFor(task: BenchTask, v: Variant | undefined): string {
  if (typeof task.instruction === "string") return task.instruction;
  if (!v) throw new Error(`${task.id} needs seeded data`);
  return task.instruction(v);
}

export function referenceStepsFor(task: BenchTask, v: Variant | undefined): number | undefined {
  if (typeof task.referenceSteps === "number") return task.referenceSteps;
  return task.referenceSteps && v ? task.referenceSteps(v) : undefined;
}
