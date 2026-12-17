import { describe, expect, it } from "vitest";
import { findChrome } from "@jumpmaster/device";
import type { SessionEvent, StepTiming } from "@jumpmaster/protocol";
import { breakdownFromTimings, buildLeaderboard, CANVAS_TASKS, renderMarkdown, runBreakdown, stepSegments, turnTokens, verifyReference, type RunBreakdown, type RunRecord } from "../src/index.ts";

/** Latency teardown, items 1-3: time segments, app wait out of the speed score, token split. */

// Turn 1 (streaming): two actions. Turn 2: one action.
const T: StepTiming[] = [
  // The 350 ms wait for A ran after B was ready and before B went to the device.
  { callId: "a", seq: 0, turn: 1, action: "click", screenshotAt: 0, requestAt: 30, firstTokenAt: 430, actionReadyAt: 530, injectAt: 560, doneAt: 600, settledAt: 900, settled: true, appWaitMs: 350, appWaitAt: 630 },
  // Ready 20 ms after A was done; waited for before the next turn's screenshot.
  { callId: "b", seq: 1, turn: 1, action: "type", screenshotAt: 0, requestAt: 30, firstTokenAt: 430, actionReadyAt: 620, injectAt: 1000, doneAt: 1100, settledAt: 1300, settled: true, appWaitMs: 400, appWaitAt: 1120 },
  { callId: "c", seq: 0, turn: 2, action: "click", screenshotAt: 1550, requestAt: 1600, firstTokenAt: 2100, actionReadyAt: 2300, injectAt: 2320, doneAt: 2400 },
];
const timing = (t: StepTiming): SessionEvent => ({ type: "step_timing", at: t.doneAt ?? t.actionReadyAt, ...t });
// The same run as the session logs it: it starts 100 ms before the first screenshot is in hand,
// turn 1's reply ends 10 ms after B, and the run ends 80 ms after turn 2's reply.
const E: SessionEvent[] = [
  { type: "session_start", at: -100, sessionId: "s", task: "t", pilot: "p", mode: "native", device: "d" },
  { type: "model_turn_start", at: 30, turn: 1, screenshotAt: 0 },
  timing(T[0]!),
  { type: "model_turn_end", at: 1110, turn: 1, latencyMs: 500, firstTokenAt: 430, reason: "end" },
  timing(T[1]!),
  { type: "model_turn_start", at: 1600, turn: 2, screenshotAt: 1550 },
  { type: "model_turn_end", at: 2420, turn: 2, latencyMs: 700, firstTokenAt: 2100, reason: "end" },
  timing(T[2]!),
  { type: "session_end", at: 2500, outcome: { status: "success", summary: "", steps: 3, turns: 2, usage: { inputTokens: 0, outputTokens: 0 }, costUsd: 0, medianTurnLatencyMs: 0, durationMs: 2600 } },
];
const SEG_SUM = (b: RunBreakdown) => b.captureMs + b.modelMs + b.dispatchMs + b.appWaitMs + b.idleMs + b.otherMs;

describe("segments along the critical path", () => {
  it("splits each step without overlap", () => {
    expect(stepSegments(T)).toEqual([
      { turn: 1, seq: 0, captureMs: 30, perceiveMs: 400, generateMs: 100, modelMs: 500, dispatchMs: 70, appWaitMs: 350 },
      // Only the 20 ms the run waited for B's output counts as generation; A's app wait is not dispatch.
      { turn: 1, seq: 1, generateMs: 20, modelMs: 20, dispatchMs: 130, appWaitMs: 400 },
      { turn: 2, seq: 0, captureMs: 50, perceiveMs: 500, generateMs: 200, modelMs: 700, dispatchMs: 100 },
    ]);
  });

  it("still reads records from before the wait start was logged", () => {
    const old = T.map(({ appWaitAt: _w, ...s }) => s);
    expect(stepSegments(old).map((s) => s.dispatchMs)).toEqual([70, 130, 100]);
  });

  it("adds up to the whole run: the reply's tail is generation, the rest is 'other' (review Q2)", () => {
    const b = runBreakdown(E)!;
    expect(b).toMatchObject({ captureMs: 80, perceiveMs: 900, generateMs: 350, modelMs: 1250, dispatchMs: 300, appWaitMs: 750, idleMs: 0, otherMs: 220, totalMs: 2600, steps: 3 });
    expect(SEG_SUM(b)).toBe(b.totalMs);
    // The output share is taken of the whole run, not of the segments the steps show.
    expect(b.outputShare).toBeCloseTo(350 / 2600, 3);
  });

  it("counts a turn without actions as model time", () => {
    const extra: SessionEvent[] = [
      { type: "model_turn_start", at: 2430, turn: 3, screenshotAt: 2425 },
      { type: "model_turn_end", at: 2480, turn: 3, latencyMs: 60, firstTokenAt: 2450, reason: "end" },
    ];
    const b = runBreakdown([...E.slice(0, -1), ...extra, E.at(-1)!])!;
    expect(b).toMatchObject({ captureMs: 85, perceiveMs: 920, generateMs: 380, otherMs: 165, totalMs: 2600 });
  });

  it("does not split model time it cannot see: no first token, no perceive/generate, no output share", () => {
    const blocking = E.map((e) => {
      if (e.type === "step_timing") { const { firstTokenAt: _f, ...s } = e; return s; }
      if (e.type === "model_turn_end") { const { firstTokenAt: _f, ...s } = e; return s; }
      return e;
    }) as SessionEvent[];
    const b = runBreakdown(blocking)!;
    expect(b.perceiveMs).toBeUndefined();
    expect(b.generateMs).toBeUndefined();
    expect(b.outputShare).toBeUndefined();
    expect(b.modelMs).toBe(1250);
    expect(SEG_SUM(b)).toBe(b.totalMs);
    expect(runBreakdown([])).toBeUndefined();
  });

  it("splits a model's own wait into app wait and idle, never output (review Q1)", () => {
    // One reply: type, wait 5000 (the screen went still after 1000), click.
    const W: StepTiming[] = [
      { callId: "t", seq: 0, turn: 1, action: "type", screenshotAt: 0, requestAt: 10, firstTokenAt: 60, actionReadyAt: 100, injectAt: 110, doneAt: 200 },
      { callId: "w", seq: 1, turn: 1, action: "wait", screenshotAt: 0, requestAt: 10, firstTokenAt: 60, actionReadyAt: 210, doneAt: 5210, idleMs: 4000 },
      { callId: "c", seq: 2, turn: 1, action: "click", screenshotAt: 0, requestAt: 10, firstTokenAt: 60, actionReadyAt: 5230, injectAt: 5240, doneAt: 5300 },
    ];
    const [, w, c] = stepSegments(W);
    expect(w).toMatchObject({ appWaitMs: 1000, idleMs: 4000, generateMs: 10 });
    expect(w!.dispatchMs).toBeUndefined();
    // The click was ready 20 ms after the wait ended: that is all the output the run waited for.
    expect(c).toMatchObject({ generateMs: 20, modelMs: 20, dispatchMs: 70 });
    const b = breakdownFromTimings(W)!;
    expect(b).toMatchObject({ captureMs: 10, perceiveMs: 50, generateMs: 70, appWaitMs: 1000, idleMs: 4000, dispatchMs: 170, otherMs: 0, totalMs: 5300 });
  });
});

describe("tokens per model turn", () => {
  it("splits new input, cache reads and cache writes per turn", () => {
    const ev = (turn: number, inputTokens: number, cacheReadTokens: number, costUsd: number): SessionEvent => ({ type: "usage", at: 0, turn, usage: { inputTokens, outputTokens: 50, cacheReadTokens, cacheWriteTokens: 10 }, costUsd });
    expect(turnTokens([ev(1, 3000, 0, 0.01), ev(2, 400, 2900, 0.004), ev(2, 100, 0, 0.001)])).toEqual([
      { turn: 1, newInputTokens: 3000, cacheReadTokens: 0, cacheWriteTokens: 10, outputTokens: 50, costUsd: 0.01 },
      { turn: 2, newInputTokens: 500, cacheReadTokens: 2900, cacheWriteTokens: 20, outputTokens: 100, costUsd: 0.005 },
    ]);
  });
});

describe("leaderboard: app wait out of the speed score, median cost per task", () => {
  const rec = (task: string, run: number, extra: Partial<RunRecord>): RunRecord => ({
    schema: 1, harness: "h1", task, slug: task, surface: "canvas", category: "forms", model: "a:x", mode: "native", run, pass: true,
    reason: "ok", status: "success", summary: "", steps: 3, turns: 2, usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 4000 },
    costUsd: 0.1, medianTurnLatencyMs: 1000, durationMs: 5000, confirmations: 0, questions: 0, device: "d", startedAt: "2026-12-17T00:00:00Z",
    machine: { os: "x", arch: "x", cpu: "x", memoryGb: 1, node: "v" }, ...extra,
  });
  const records = CANVAS_TASKS.flatMap((t, i) => [1, 2, 3].map((r) => rec(t.id, r, { stepTimings: T, breakdown: runBreakdown(E), costUsd: i === 0 ? 3 : 0.1 })));

  it("reports time per task without the app wait, the wait on its own, the five segments and the median cost", () => {
    const e = buildLeaderboard(records).entries[0]!;
    expect(e.medianTaskMs).toBe(5000);
    expect(e.medianAppWaitMs).toBe(750);
    expect(e.medianTaskNetMs).toBe(4250);
    expect(e.breakdown!.perStep.appWaitMs).toEqual({ medianMs: 375, n: 2 * records.length });
    expect(e.breakdown!.perStep.generateMs!.medianMs).toBe(100);
    expect(e.breakdown!.outputShare).toBeCloseTo(0.135, 3);
    // One expensive task moves the mean, not the median.
    expect(e.medianCostPerTaskUsd).toBe(0.1);
    expect(e.costPerRunUsd).toBeGreaterThan(0.1);
    expect(e.medianTokens).toEqual({ newInput: 1000, cacheRead: 4000, output: 100 });
    const md = renderMarkdown(buildLeaderboard(records));
    expect(md).toContain("| Time / task | App wait |");
    expect(md).toContain("| 4.3s | 0.8s |");
    expect(md).toMatch(/Cost \/ task \(median\) \|\n/);
    expect(md).toMatch(/\| \$0\.10 \|\n/);
  });

  it("counts a run without step timings whole", () => {
    const e = buildLeaderboard(records.map(({ stepTimings: _s, breakdown: _b, ...r }) => r)).entries[0]!;
    expect(e.medianTaskNetMs).toBe(5000);
    expect(e.medianAppWaitMs).toBeUndefined();
    expect(e.breakdown).toBeUndefined();
  });
});

describe.skipIf(!findChrome())("slow-app tasks report their wait as app wait", () => {
  for (const id of ["T25", "T26"]) {
    it(`${id}: seconds of app wait, apart from the model's time`, async () => {
      const task = CANVAS_TASKS.find((t) => t.id === id)!;
      const { result, events } = await verifyReference(task, { seed: 2 });
      expect(result.pass, result.reason).toBe(true);
      const b = runBreakdown(events)!;
      expect(b.appWaitMs).toBeGreaterThan(1000);
      expect(b.captureMs + b.modelMs + b.dispatchMs + b.appWaitMs + b.idleMs + b.otherMs).toBe(b.totalMs);
      // The scripted reference has no first token: model time is not split, nothing estimated.
      expect(b.outputShare).toBeUndefined();
    }, 60_000);
  }
});
