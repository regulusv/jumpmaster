import type { ModelCapabilities } from "@jumpmaster/protocol";
import type { BenchTask } from "./types.ts";

/**
 * Rough cost of one leaderboard round, before spending anything. Deliberately simple and
 * conservative; the real numbers come from the run records.
 *
 * Model: each turn sends one new screenshot plus the element list and tool results, the history
 * is re-sent every turn (cached where the vendor supports it), and the model writes a short reply.
 */
export interface EstimateAssumptions {
  /** Average turns a task takes. */
  turnsPerTask: number;
  /** Image tokens for a 1280x800 screenshot. */
  imageTokens: number;
  /** Element list, tool results and instructions added per turn. */
  textTokensPerTurn: number;
  outputTokensPerTurn: number;
  /** System prompt and tool definitions, sent once and cached. */
  fixedTokens: number;
}

export const DEFAULT_ASSUMPTIONS: EstimateAssumptions = {
  turnsPerTask: 12,
  imageTokens: 1400,
  textTokensPerTurn: 1500,
  outputTokensPerTurn: 300,
  fixedTokens: 4000,
};

export interface CostEstimate {
  model: string;
  perRunUsd: number;
  roundUsd: number;
  runs: number;
  priced: boolean;
  note?: string;
}

export function estimateRound(c: ModelCapabilities, tasks: BenchTask[], runsPerTask = 3, a: EstimateAssumptions = DEFAULT_ASSUMPTIONS): CostEstimate {
  const runs = tasks.length * runsPerTask;
  if (!c.pricing) return { model: c.ref, perRunUsd: 0, roundUsd: 0, runs, priced: false, note: "no pricing in the model descriptor (local model or unknown)" };
  const n = a.turnsPerTask;
  const perTurn = a.textTokensPerTurn + (c.inputModalities.includes("image") ? a.imageTokens : 0);
  const fresh = n * perTurn + a.fixedTokens;
  // History re-sent each turn: turn k re-reads (k-1) earlier turns plus the fixed prefix.
  const reread = (perTurn * n * (n - 1)) / 2 + a.fixedTokens * (n - 1);
  const p = c.pricing;
  const cacheRate = p.cacheReadPerMTok ?? p.inputPerMTok;
  const perRun = (fresh * p.inputPerMTok + reread * cacheRate + n * a.outputTokensPerTurn * p.outputPerMTok) / 1e6;
  return { model: c.ref, perRunUsd: perRun, roundUsd: perRun * runs, runs, priced: true, note: c.status === "verified" ? undefined : "pricing not verified" };
}
