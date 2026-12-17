import type { SessionEvent, StepTiming } from "@jumpmaster/protocol";

/**
 * Where a run's time went. Segments follow the critical path (what the run was actually waiting
 * on), so they do not overlap:
 *
 * - capture: the screenshot was in hand -> the request went to the model (encoding, prompt).
 *   Once per model turn. The device's own capture time is not in it (that is "other").
 * - perceive: request -> first model output (network, reading the screenshot and history).
 *   Once per model turn; only for pilots that report their first output.
 * - generate: the model was producing output and the run had nothing else to do: first output
 *   -> the action was ready, the gaps between actions of one reply, and the tail of the reply
 *   after its last action. Output made while an action ran is hidden behind that action.
 * - dispatch: the action was ready -> the device finished it (target check, policy, input),
 *   minus any time inside that span spent waiting for the app.
 * - appWait: the core was blocked waiting for the app's screen to settle, after an action or
 *   during a `wait` the model asked for while the screen was still changing.
 * - idle: the rest of a model's `wait`, after the screen had already gone still. That is the
 *   model's choice, not the app's, so it is not taken out of the speed score.
 * - other (run totals only): everything else between the start and end of the run, such as the
 *   device taking screenshots between turns, reflexes, and pauses while the user had control.
 *
 * `model` is perceive + generate, and also exists for pilots without a first output (it cannot
 * be split there). Segments the timings cannot show stay undefined; nothing is estimated.
 * At run level the segments add up to the run's whole duration (totalMs).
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
  idleMs?: number;
}

export const SEGMENTS = ["captureMs", "perceiveMs", "generateMs", "dispatchMs", "appWaitMs", "idleMs"] as const;
export type SegmentName = (typeof SEGMENTS)[number];

const nonNeg = (x: number) => Math.max(0, x);

interface Interval { from: number; to: number }
const overlap = (a: Interval, b: Interval) => nonNeg(Math.min(a.to, b.to) - Math.max(a.from, b.from));

/** The app-wait and idle spans of one step: its own `wait` (if it is one) and the settle after it. */
function waitSpans(s: StepTiming): { appWait: Interval[]; idle: Interval[] } {
  const appWait: Interval[] = [];
  const idle: Interval[] = [];
  if (s.action === "wait" && s.doneAt !== undefined) {
    const cut = s.doneAt - (s.idleMs ?? 0);
    if (cut > s.actionReadyAt) appWait.push({ from: s.actionReadyAt, to: cut });
    if (s.doneAt > cut) idle.push({ from: Math.max(cut, s.actionReadyAt), to: s.doneAt });
  }
  if (s.appWaitMs !== undefined && s.appWaitAt !== undefined) appWait.push({ from: s.appWaitAt, to: s.appWaitAt + s.appWaitMs });
  return { appWait, idle };
}

const length = (xs: Interval[]) => xs.reduce((a, x) => a + (x.to - x.from), 0);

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
    const own = waitSpans(s);
    if (s.action === "wait" && s.doneAt !== undefined) {
      seg.idleMs = length(own.idle);
    } else if (s.doneAt !== undefined) {
      // Take out the settle wait for the previous action that ran inside this action's span.
      const span = { from: s.actionReadyAt, to: s.doneAt };
      let blocked = 0;
      if (prev && prev.appWaitAt !== undefined) blocked = waitSpans(prev).appWait.reduce((a, w) => a + overlap(span, w), 0);
      else if (sameTurn) blocked = prev!.appWaitMs ?? 0; // records from before appWaitAt existed
      seg.dispatchMs = nonNeg(s.doneAt - s.actionReadyAt - blocked);
    }
    const app = length(own.appWait) + (s.appWaitAt === undefined ? (s.appWaitMs ?? 0) : 0);
    if (app > 0 || s.appWaitMs !== undefined || s.action === "wait") seg.appWaitMs = app;
    out.push(seg);
    prev = s;
  }
  return out;
}

/** One run's segments, summed over the whole run, and the share of it spent generating output. */
export interface RunBreakdown {
  captureMs: number;
  /** Undefined when any turn's first output is unknown (the model time cannot be split). */
  perceiveMs?: number;
  generateMs?: number;
  /** perceive + generate, known for every pilot. */
  modelMs: number;
  dispatchMs: number;
  appWaitMs: number;
  idleMs: number;
  otherMs: number;
  /** The run's whole duration: capture + model + dispatch + appWait + idle + other. */
  totalMs: number;
  /** generate / total: how much faster output alone could make the run (the Amdahl check). */
  outputShare?: number;
  steps: number;
}

type Label = "appWait" | "idle" | "dispatch" | "capture" | "perceive" | "generate" | "model";
/** Where spans overlap, the earlier label wins: waiting for the app hides everything else. */
const PRIORITY: Label[] = ["appWait", "idle", "dispatch", "capture", "perceive", "generate", "model"];

interface TurnSpan { requestAt: number; screenshotAt?: number; firstTokenAt?: number; endAt: number }

/**
 * Paint the run's timeline with the segment of each moment and add them up. Works from the
 * session's events (turn starts and ends, step timings); with step timings alone (older records)
 * the turns are rebuilt from the steps, and turns without actions are not seen.
 */
export function runBreakdown(events: SessionEvent[]): RunBreakdown | undefined {
  const steps: StepTiming[] = [];
  const turns = new Map<number, Partial<TurnSpan>>();
  let runStart: number | undefined;
  let runEnd: number | undefined;
  for (const e of events) {
    if (e.type === "session_start") runStart = e.at;
    else if (e.type === "session_end") runEnd = e.at;
    else if (e.type === "model_turn_start") turns.set(e.turn, { ...turns.get(e.turn), requestAt: e.at, screenshotAt: e.screenshotAt });
    else if (e.type === "model_turn_end") turns.set(e.turn, { ...turns.get(e.turn), endAt: e.at, firstTokenAt: e.firstTokenAt });
    else if (e.type === "step_timing") {
      const { type: _t, at: _a, ...s } = e;
      steps.push(s);
    }
  }
  for (const s of steps) {
    const t = turns.get(s.turn) ?? {};
    t.requestAt ??= s.requestAt;
    t.screenshotAt ??= s.screenshotAt;
    t.firstTokenAt ??= s.firstTokenAt;
    turns.set(s.turn, t);
  }
  // A turn without its end event (older records) ends at its last action.
  for (const [n, t] of turns) if (t.endAt === undefined) t.endAt = Math.max(-Infinity, ...steps.filter((s) => s.turn === n).map((s) => s.actionReadyAt));
  if (!turns.size) return undefined;

  const spans: { from: number; to: number; label: Label }[] = [];
  const add = (from: number | undefined, to: number | undefined, label: Label) => {
    if (from !== undefined && to !== undefined && to > from) spans.push({ from, to, label });
  };
  let split = true;
  for (const t of turns.values()) {
    if (t.requestAt === undefined) continue;
    const end = t.endAt ?? t.requestAt;
    add(t.screenshotAt, t.requestAt, "capture");
    if (t.firstTokenAt !== undefined) {
      add(t.requestAt, t.firstTokenAt, "perceive");
      add(t.firstTokenAt, end, "generate");
    } else if (end > t.requestAt) {
      split = false;
      add(t.requestAt, end, "model");
    }
  }
  for (const s of steps) {
    if (s.action !== "wait") add(s.actionReadyAt, s.doneAt, "dispatch");
    const w = waitSpans(s);
    for (const x of w.appWait) add(x.from, x.to, "appWait");
    for (const x of w.idle) add(x.from, x.to, "idle");
  }
  if (!spans.length && runStart === undefined) return undefined;
  const lo = runStart ?? Math.min(...spans.map((x) => x.from));
  const hi = runEnd ?? Math.max(...spans.map((x) => x.to));

  const totals: Record<Label | "other", number> = { appWait: 0, idle: 0, dispatch: 0, capture: 0, perceive: 0, generate: 0, model: 0, other: 0 };
  const cuts = [...new Set([lo, hi, ...spans.flatMap((x) => [x.from, x.to])])].filter((x) => x >= lo && x <= hi).sort((a, b) => a - b);
  const rank = (l: Label) => PRIORITY.indexOf(l);
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i]!;
    const b = cuts[i + 1]!;
    let best: Label | undefined;
    for (const x of spans) if (x.from <= a && x.to >= b && (best === undefined || rank(x.label) < rank(best))) best = x.label;
    totals[best ?? "other"] += b - a;
  }
  const b: RunBreakdown = {
    captureMs: totals.capture,
    modelMs: totals.perceive + totals.generate + totals.model,
    dispatchMs: totals.dispatch,
    appWaitMs: totals.appWait,
    idleMs: totals.idle,
    otherMs: totals.other,
    totalMs: hi - lo,
    steps: steps.length,
  };
  if (split) {
    b.perceiveMs = totals.perceive;
    b.generateMs = totals.generate;
    if (b.totalMs > 0) b.outputShare = Math.round((totals.generate / b.totalMs) * 1000) / 1000;
  }
  return b;
}

/** The breakdown of a run record that kept only its step timings. */
export function breakdownFromTimings(timings: StepTiming[] | undefined): RunBreakdown | undefined {
  if (!timings?.length) return undefined;
  return runBreakdown(timings.map((t) => ({ type: "step_timing" as const, at: t.doneAt ?? t.actionReadyAt, ...t })));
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
