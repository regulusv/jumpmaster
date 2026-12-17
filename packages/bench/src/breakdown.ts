import type { SessionEvent, StepTiming } from "@jumpmaster/protocol";

/**
 * Where a run's time went, in five segments along the critical path (what the run was actually
 * waiting on, so the segments do not overlap and add up):
 *
 * - capture: the screenshot was in hand -> the request went to the model (encoding, prompt).
 *   Once per model turn. The device's own capture time is not in it.
 * - perceive: request -> first model output (network, reading the screenshot and history).
 *   Once per model turn; only for pilots that report their first output.
 * - generate: first output -> the action was ready. For a later action of the same reply: the
 *   previous action was done -> this one was ready, i.e. only the generation the run had to wait
 *   for (output made while an earlier action ran is hidden behind it).
 * - dispatch: the action was ready -> the device finished it (target check, policy, input),
 *   minus any time spent in this span waiting for the app after the previous action.
 * - appWait: the core was blocked waiting for the app to settle after the action.
 *
 * `model` is perceive + generate, and also exists for pilots without a first output (it cannot
 * be split there). Segments the timings cannot show stay undefined; nothing is estimated.
 */
export interface StepSegments {
  turn: number;
  seq: number;
  captureMs?: number;
  perceiveMs?: number;
  generateMs?: number;
  modelMs: number;
  dispatchMs?: number;
  appWaitMs?: number;
}

export const SEGMENTS = ["captureMs", "perceiveMs", "generateMs", "dispatchMs", "appWaitMs"] as const;
export type SegmentName = (typeof SEGMENTS)[number];

const nonNeg = (x: number) => Math.max(0, x);

export function stepSegments(timings: StepTiming[]): StepSegments[] {
  const steps = [...timings].sort((a, b) => a.turn - b.turn || a.actionReadyAt - b.actionReadyAt);
  const out: StepSegments[] = [];
  let prev: StepTiming | undefined;
  for (const s of steps) {
    const sameTurn = prev?.turn === s.turn;
    const seg: StepSegments = { turn: s.turn, seq: s.seq, modelMs: 0 };
    if (!sameTurn) {
      if (s.screenshotAt !== undefined) seg.captureMs = nonNeg(s.requestAt - s.screenshotAt);
      if (s.firstTokenAt !== undefined) {
        seg.perceiveMs = nonNeg(s.firstTokenAt - s.requestAt);
        seg.generateMs = nonNeg(s.actionReadyAt - s.firstTokenAt);
      }
      seg.modelMs = nonNeg(s.actionReadyAt - s.requestAt);
    } else {
      const from = prev!.doneAt ?? prev!.actionReadyAt;
      seg.modelMs = nonNeg(s.actionReadyAt - from);
      if (s.firstTokenAt !== undefined) seg.generateMs = seg.modelMs;
    }
    if (s.doneAt !== undefined) seg.dispatchMs = nonNeg(s.doneAt - s.actionReadyAt - (sameTurn ? (prev!.appWaitMs ?? 0) : 0));
    if (s.appWaitMs !== undefined) seg.appWaitMs = s.appWaitMs;
    out.push(seg);
    prev = s;
  }
  return out;
}

/** One run's five segments, summed, and the share of the time spent generating output. */
export interface RunBreakdown {
  captureMs: number;
  /** Undefined when any turn's first output is unknown (the model time cannot be split). */
  perceiveMs?: number;
  generateMs?: number;
  /** perceive + generate, known for every pilot. */
  modelMs: number;
  dispatchMs: number;
  appWaitMs: number;
  /** capture + model + dispatch + appWait. */
  totalMs: number;
  /** generate / total: how much faster output alone could make the run (the Amdahl check). */
  outputShare?: number;
  steps: number;
}

export function runBreakdown(timings: StepTiming[] | undefined): RunBreakdown | undefined {
  if (!timings?.length) return undefined;
  const segs = stepSegments(timings);
  const sum = (k: keyof StepSegments) => segs.reduce((a, s) => a + ((s[k] as number | undefined) ?? 0), 0);
  // The split is known only if every turn's first step has a first output.
  const split = segs.every((s, i) => (i > 0 && segs[i - 1]!.turn === s.turn) || s.perceiveMs !== undefined);
  const b: RunBreakdown = {
    captureMs: sum("captureMs"),
    modelMs: sum("modelMs"),
    dispatchMs: sum("dispatchMs"),
    appWaitMs: sum("appWaitMs"),
    totalMs: 0,
    steps: segs.length,
  };
  if (split) {
    b.perceiveMs = sum("perceiveMs");
    b.generateMs = sum("generateMs");
  }
  b.totalMs = b.captureMs + b.modelMs + b.dispatchMs + b.appWaitMs;
  if (split && b.totalMs > 0) b.outputShare = Math.round((b.generateMs! / b.totalMs) * 1000) / 1000;
  return b;
}

/** Tokens of one model turn. newInputTokens are input the model read fresh (not from its cache). */
export interface TurnTokens {
  turn: number;
  newInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costUsd: number;
}

/** Tokens per model turn, from the run's usage events (a turn with several calls is summed). */
export function turnTokens(events: SessionEvent[]): TurnTokens[] {
  const byTurn = new Map<number, TurnTokens>();
  for (const e of events) {
    if (e.type !== "usage") continue;
    const turn = e.turn ?? 0;
    const t = byTurn.get(turn) ?? { turn, newInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, costUsd: 0 };
    t.newInputTokens += e.usage.inputTokens;
    t.cacheReadTokens += e.usage.cacheReadTokens ?? 0;
    t.cacheWriteTokens += e.usage.cacheWriteTokens ?? 0;
    t.outputTokens += e.usage.outputTokens;
    t.costUsd = Math.round((t.costUsd + (e.costUsd ?? 0)) * 1e6) / 1e6;
    byTurn.set(turn, t);
  }
  return [...byTurn.values()].sort((a, b) => a.turn - b.turn);
}
