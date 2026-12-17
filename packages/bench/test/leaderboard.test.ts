import { describe, expect, it } from "vitest";
import { ModelRegistry } from "@jumpmaster/providers";
import { assignTiers, buildLeaderboard, CANVAS_TASKS, clusteredInterval, REALTIME_TASKS, estimateRound, latencySegments, LeaderboardError, MACOS_TASKS, plainText, renderMarkdown, spliceReadme, type RunRecord } from "../src/index.ts";

const rec = (model: string, task: string, run: number, pass: boolean, extra: Partial<RunRecord> = {}): RunRecord => ({
  schema: 1, harness: "h1", task, slug: task, surface: task.startsWith("M") ? "macos" : "canvas", category: "forms", model, mode: "native", run, pass,
  reason: pass ? "ok" : "no", status: pass ? "success" : "failure", summary: "", steps: 10, turns: 5, usage: { inputTokens: 0, outputTokens: 0 },
  costUsd: 0.2, medianTurnLatencyMs: 2000, durationMs: 1, confirmations: 0, questions: 0, device: "d", startedAt: "2026-12-16T00:00:00Z",
  machine: { os: "x", arch: "x", cpu: "x", memoryGb: 1, node: "v" }, ...extra,
});

const CANVAS = CANVAS_TASKS.map((t) => t.id);
const MAC = MACOS_TASKS.map((t) => t.id);
/** A full round: every canvas task 3x; `passOf(task, run)` decides each result. */
const round = (model: string, passOf: (task: string, run: number) => boolean, tasks = CANVAS, extra: Partial<RunRecord> = {}) =>
  tasks.flatMap((t) => [1, 2, 3].map((r) => rec(model, t, r, passOf(t, r), extra)));

describe("leaderboard ranking rules (review finding 4)", () => {
  it("ranks only complete rounds; one easy task at 100% is not ranked", () => {
    const board = buildLeaderboard([
      ...round("a:full", (t) => t !== "T05"), // 25/26 tasks pass
      ...[1, 2, 3].map((r) => rec("b:cherry", "T01", r, true)), // one task, 100%
    ]);
    const [a, b] = board.entries;
    expect(a).toMatchObject({ model: "a:full", tier: 1, tasksSolved: 25 });
    expect(a!.successRate).toBeCloseTo(25 / 26);
    expect(b).toMatchObject({ model: "b:cherry", tier: null });
    expect(b!.incomplete.join()).toMatch(/canvas tasks without exactly 3 runs/);
    const md = renderMarkdown(board);
    expect(md).toContain("| 1 | a:full |");
    expect(md).toMatch(/Not placed[\s\S]*b:cherry/);
  });

  it("never lists mock models unless asked, and never ranks them", () => {
    const records = round("mock:reference", () => true);
    expect(buildLeaderboard(records).entries).toEqual([]);
    expect(buildLeaderboard(records).excluded[0]).toMatchObject({ reason: "mock models" });
    expect(buildLeaderboard(records, new Map(), { includeMock: true }).entries[0]).toMatchObject({ tier: null, status: "mock" });
  });

  it("rejects duplicate (task, run) records instead of counting them twice", () => {
    const records = [...round("a:x", () => true), rec("a:x", "T01", 1, true)];
    expect(() => buildLeaderboard(records)).toThrow(LeaderboardError);
  });

  it("uses one harness version: the newest one", () => {
    const old = round("a:x", () => true, CANVAS, { harness: "h0", startedAt: "2026-12-01T00:00:00Z" });
    const cur = round("b:y", () => false, CANVAS, { harness: "h1", startedAt: "2026-12-16T00:00:00Z" });
    const board = buildLeaderboard([...old, ...cur]);
    expect(board.harness).toBe("h1");
    expect(board.entries.map((e) => e.model)).toEqual(["b:y"]);
    expect(board.excluded[0]!.reason).toMatch(/harness h0/);
  });

  it("partial macOS runs make an entry incomplete; full macOS runs are a separate column", () => {
    const partial = buildLeaderboard([...round("a:x", () => true), ...[1, 2, 3].map((r) => rec("a:x", "M01", r, true))]);
    expect(partial.entries[0]!.tier).toBeNull();
    const full = buildLeaderboard([...round("a:x", () => true), ...round("a:x", () => false, MAC)]);
    expect(full.entries[0]).toMatchObject({ tier: 1, successRate: 1, macosRate: 0 });
  });

  it("flags runs a fallback model partly answered", () => {
    const board = buildLeaderboard(round("anthropic:claude-opus-5-5", () => true, CANVAS, { respondedModels: ["claude-opus-5-5", "claude-opus-4-8"] }));
    expect(board.entries[0]!.substitutedRuns).toBe(78);
    expect(renderMarkdown(board)).toMatch(/fallback model/);
  });

  it("splices the README block", () => {
    const readme = "intro\n<!-- leaderboard:start -->\nold\n<!-- leaderboard:end -->\nrest";
    expect(spliceReadme(readme, "NEW\n")).toBe("intro\n<!-- leaderboard:start -->\nNEW\n<!-- leaderboard:end -->\nrest");
    expect(() => spliceReadme("no markers", "x")).toThrow();
  });
});

describe("intervals, tiers and speed (spec items 2 and 3)", () => {
  const REAL = REALTIME_TASKS.map((t) => t.id);

  it("bootstraps over tasks: all-pass gives [1, 1], mixed tasks give a real interval", () => {
    expect(clusteredInterval(CANVAS.map(() => 1))).toEqual([1, 1]);
    const ci = clusteredInterval(CANVAS.map((_, i) => (i % 2 ? 1 : 0)));
    expect(ci[0]).toBeGreaterThan(0.2);
    expect(ci[0]).toBeLessThan(0.5);
    expect(ci[1]).toBeGreaterThan(0.5);
    expect(ci[1]).toBeLessThan(0.8);
    // reproducible from the records
    expect(clusteredInterval([0, 1, 1, 0, 1])).toEqual(clusteredInterval([0, 1, 1, 0, 1]));
  });

  it("puts overlapping intervals in one tier and starts a new tier when they separate", () => {
    const e = (successRate: number, lo: number, hi: number) => ({ successRate, ci: [lo, hi] as [number, number] });
    expect(assignTiers([e(0.9, 0.8, 1), e(0.85, 0.75, 0.95), e(0.5, 0.4, 0.6), e(0.45, 0.35, 0.55), e(0.1, 0, 0.2)])).toEqual([1, 1, 2, 2, 3]);
  });

  it("entries with overlapping intervals share a tier; a clearly worse one drops a tier", () => {
    const board = buildLeaderboard([
      ...round("a:best", (t) => t !== "T05"),
      ...round("b:close", (t) => t !== "T05" && t !== "T06"),
      ...round("c:weak", (t) => Number(t.slice(1)) % 3 === 0),
    ]);
    const tier = Object.fromEntries(board.entries.map((x) => [x.model, x.tier]));
    expect(tier).toEqual({ "a:best": 1, "b:close": 1, "c:weak": 2 });
    const md = renderMarkdown(board);
    expect(md).toMatch(/\| 1 \| a:best \|[\s\S]*\| 1 \| b:close \|[\s\S]*\| 2 \| c:weak \|/);
    expect(md).toContain("95% CI");
  });

  it("counts tasks solved 2 of 3 and 3 of 3 separately", () => {
    const board = buildLeaderboard(round("a:x", (t, r) => !(t === "T01" && r === 3) && t !== "T02"));
    expect(board.entries[0]).toMatchObject({ tasksSolved: 25, tasksAllPassed: 24, tasksTotal: 26 });
  });

  it("reports speed: median time per task, step ratio against the reference, cost and time points", () => {
    const board = buildLeaderboard(round("a:x", () => true, CANVAS, { durationMs: 4000, steps: 6, referenceSteps: 3 }));
    expect(board.entries[0]).toMatchObject({ medianTaskMs: 4000, stepRatio: 2 });
    expect(board.points).toEqual([{ model: "a:x", mode: "native", successRate: 1, costPerRunUsd: expect.closeTo(0.2), medianTaskMs: 4000, medianTaskNetMs: 4000 }]);
    expect(renderMarkdown(board)).toContain("| 4.0s | – | 2.0× |");
  });

  it("the fast loop is part of the mode: its runs form their own row", () => {
    const board = buildLeaderboard([...round("a:x", () => true), ...round("a:x", () => false, CANVAS, { fastLoop: true })]);
    expect(board.entries.map((e) => `${e.mode} ${e.tier}`)).toEqual(["native 1", "native+fast 2"]);
  });

  it("realtime is its own column; partial realtime runs make the entry incomplete", () => {
    const rt = (pass: boolean, extra: Partial<RunRecord> = {}) =>
      round("a:x", () => pass, REAL, { tier: "realtime", metrics: { reactionMs: 800, interruptMs: 2500 }, ...extra });
    const full = buildLeaderboard([...round("a:x", () => true), ...rt(true)]);
    expect(full.entries[0]).toMatchObject({ tier: 1, realtimeRate: 1, reactionMs: 800, interruptMs: 2500, successRate: 1, tasksTotal: 26 });
    // Not calibrated yet: the published table leaves the realtime columns out unless asked.
    expect(renderMarkdown(full)).not.toContain("Reaction");
    expect(renderMarkdown(full, "en", { realtime: true })).toContain("| 100% | 800 ms |");
    const partial = buildLeaderboard([...round("a:x", () => true), ...rt(true).filter((r) => r.task !== "R07")]);
    expect(partial.entries[0]!.tier).toBeNull();
    expect(partial.entries[0]!.incomplete.join()).toMatch(/realtime tasks partly run \(missing R07\)/);
  });

  it("latency segments: medians per stage over realtime runs; stages the interface cannot see stay empty", () => {
    // Streaming pilot: turn 1 has two actions; turn-level stages count once.
    const streaming = [
      { callId: "a", seq: 0, turn: 1, action: "click", screenshotAt: 0, requestAt: 20, firstTokenAt: 420, actionReadyAt: 500, injectAt: 510, doneAt: 560 },
      { callId: "b", seq: 1, turn: 1, action: "type", screenshotAt: 0, requestAt: 20, firstTokenAt: 420, actionReadyAt: 700, injectAt: 720, doneAt: 900 },
    ];
    // Non-streaming pilot: no first token; a refused action has no inject or done.
    const blocking = [{ callId: "c", seq: 0, turn: 1, action: "click", screenshotAt: 0, requestAt: 40, actionReadyAt: 1040 }];
    expect(latencySegments([{ stepTimings: streaming }])).toEqual({
      screenshotToRequest: { medianMs: 20, n: 1 },
      requestToFirstToken: { medianMs: 400, n: 1 },
      firstTokenToAction: { medianMs: 180, n: 2 },
      requestToAction: { medianMs: 580, n: 2 },
      actionToInject: { medianMs: 15, n: 2 },
      injectToDone: { medianMs: 115, n: 2 },
      screenshotToDone: { medianMs: 730, n: 2 },
    });
    const seg = latencySegments([{ stepTimings: blocking }])!;
    expect(seg.requestToFirstToken).toBeUndefined();
    expect(seg.firstTokenToAction).toBeUndefined();
    expect(seg.injectToDone).toBeUndefined();
    expect(seg.requestToAction).toEqual({ medianMs: 1000, n: 1 });
    expect(latencySegments([{}])).toBeUndefined();
    // On the board: realtime runs only, and only when the realtime tier is complete.
    const rt = round("a:x", () => true, REAL, { tier: "realtime", stepTimings: streaming });
    const board = buildLeaderboard([...round("a:x", () => true, CANVAS, { stepTimings: blocking }), ...rt]);
    expect(board.entries[0]!.latency?.requestToFirstToken).toEqual({ medianMs: 400, n: REAL.length * 3 });
    expect(buildLeaderboard(round("a:x", () => true)).entries[0]!.latency).toBeUndefined();
  });
});

describe("estimate and helpers", () => {
  it("estimates a round from the model's pricing", () => {
    const e = estimateRound(new ModelRegistry().resolve("anthropic:claude-opus-5-5"), CANVAS_TASKS, 3);
    expect(e.runs).toBe(78);
    expect(e.roundUsd).toBeGreaterThan(1);
    expect(e.roundUsd).toBeLessThan(200);
  });

  it("reads TextEdit RTF as plain text for the macOS judges", () => {
    const rtf = "{\\rtf1\\ansi\\ansicpg1252\\cocoartf2822\n{\\fonttbl\\f0\\fswiss\\fcharset0 Helvetica;}\n{\\colortbl;\\red255\\green255\\blue255;}\n\\pard\\tx560\\f0\\fs24 \\cf0 Hello from Jumpmaster}";
    expect(plainText(rtf)).toBe("Hello from Jumpmaster");
  });
});
