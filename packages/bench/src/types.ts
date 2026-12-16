import type { Observation, SessionEvent, SessionOutcome } from "@anydive/protocol";
import type { ActionInput } from "@anydive/protocol";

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
}

export interface JudgeResult {
  pass: boolean;
  /** Short reason, shown in run records and the leaderboard's per-task view. */
  reason: string;
}

export type SolveStep = ActionInput[] | "done";
export type SolveFn = (obs: Observation, turn: number) => SolveStep | Promise<SolveStep>;

export interface BenchTask {
  /** T01..T24 canvas, M01..M06 macOS. Never reused once published. */
  id: string;
  slug: string;
  surface: Surface;
  category: "forms" | "lists" | "drag" | "navigation" | "commerce" | "data" | "mail" | "safety" | "calendar" | "files" | "menus" | "keyboard" | "apps";
  /** What the model is told, verbatim. */
  instruction: string;
  /** Canvas: page path with query, e.g. "form.html?variant=fix". */
  page?: string;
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
