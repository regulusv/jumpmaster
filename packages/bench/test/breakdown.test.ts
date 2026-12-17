import { describe, expect, it } from "vitest";
import { findChrome } from "@jumpmaster/device";
import type { SessionEvent, StepTiming } from "@jumpmaster/protocol";
import { buildLeaderboard, CANVAS_TASKS, renderMarkdown, runBreakdown, stepSegments, stepTimingsOf, turnTokens, verifyReference, type RunRecord } from "../src/index.ts";

/** Latency teardown, items 1-3: five segments, app wait out of the speed score, token split. */

// Turn 1 (streaming): two actions. Turn 2: one action.
const T: StepTiming[] = [
  { callId: "a", seq: 0, turn: 1, action: "click", screenshotAt: 0, requestAt: 30, firstTokenAt: 430, actionReadyAt: 530, injectAt: 560, doneAt: 600, settledAt: 900, settled: true, appWaitMs: 350 },
  // Ready 20 ms after A was done; the 350 ms wait for A happened between ready and inject.
  { callId: "b", seq: 1, turn: 1, action: "type", screenshotAt: 0, requestAt: 30, firstTokenAt: 430, actionReadyAt: 620, injectAt: 1000, doneAt: 1100, settledAt: 1300, settled: true, appWaitMs: 400 },
  { callId: "c", seq: 0, turn: 2, action: "click", screenshotAt: 1550, requestAt: 1600, firstTokenAt: 2100, actionReadyAt: 2300, injectAt: 2320, doneAt: 2400 },
];

describe("five segments along the critical path", () => {
  it("splits each step without overlap", () => {
    expect(stepSegments(T)).toEqual([
      { turn: 1, seq: 0, captureMs: 30, perceiveMs: 400, generateMs: 100, modelMs: 500, dispatchMs: 70, appWaitMs: 350 },
      // Only the 20 ms the run waited for B's output counts as generation; A's app wait is not dispatch.
      { turn: 1, seq: 1, generateMs: 20, modelMs: 20, dispatchMs: 130, appWaitMs: 400 },
      { turn: 2, seq: 0, captureMs: 50, perceiveMs: 500, generateMs: 200, modelMs: 700, dispatchMs: 100 },
    ]);
  });

  it("sums a run and gives the output share; the last action without a settle wait has no app wait", () => {
    const b = runBreakdown(T)!;
    expect(b).toMatchObject({ captureMs: 80, perceiveMs: 900, generateMs: 320, modelMs: 1220, dispatchMs: 300, appWaitMs: 750, totalMs: 2350, steps: 3 });
    expect(b.outputShare).toBeCloseTo(320 / 2350, 3);
  });

  it("does not split model time it cannot see: no first token, no perceive/generate, no output share", () => {
    const blocking = T.map(({ firstTokenAt: _f, ...s }) => s);
    const b = runBreakdown(blocking)!;
    expect(b.perceiveMs).toBeUndefined();
    expect(b.generateMs).toBeUndefined();
    expect(b.outputShare).toBeUndefined();
    expect(b.modelMs).toBe(1220);
    expect(runBreakdown([])).toBeUndefined();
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
  const records = CANVAS_TASKS.flatMap((t, i) => [1, 2, 3].map((r) => rec(t.id, r, { stepTimings: T, breakdown: runBreakdown(T), costUsd: i === 0 ? 3 : 0.1 })));

  it("reports time per task without the app wait, the wait on its own, the five segments and the median cost", () => {
    const e = buildLeaderboard(records).entries[0]!;
    expect(e.medianTaskMs).toBe(5000);
    expect(e.medianAppWaitMs).toBe(750);
    expect(e.medianTaskNetMs).toBe(4250);
    expect(e.breakdown!.perStep.appWaitMs).toEqual({ medianMs: 375, n: 2 * records.length });
    expect(e.breakdown!.perStep.generateMs!.medianMs).toBe(100);
    expect(e.breakdown!.outputShare).toBeCloseTo(0.136, 3);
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
      const b = runBreakdown(stepTimingsOf(events))!;
      expect(b.appWaitMs).toBeGreaterThan(1000);
      // The scripted reference has no first token: model time is not split, nothing estimated.
      expect(b.outputShare).toBeUndefined();
    }, 60_000);
  }
});
