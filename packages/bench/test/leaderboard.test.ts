import { describe, expect, it } from "vitest";
import { ModelRegistry } from "@anydive/providers";
import { buildLeaderboard, CANVAS_TASKS, estimateRound, plainText, renderMarkdown, spliceReadme, type RunRecord } from "../src/index.ts";

const rec = (model: string, task: string, run: number, pass: boolean, extra: Partial<RunRecord> = {}): RunRecord => ({
  schema: 1, harness: "test", task, slug: task, surface: task.startsWith("M") ? "macos" : "canvas", category: "forms", model, mode: "native", run, pass,
  reason: pass ? "ok" : "no", status: pass ? "success" : "failure", summary: "", steps: 10, turns: 5, usage: { inputTokens: 0, outputTokens: 0 },
  costUsd: 0.2, medianTurnLatencyMs: 2000, durationMs: 1, confirmations: 0, questions: 0, device: "d", startedAt: "2026-12-16T00:00:00Z",
  machine: { os: "x", arch: "x", cpu: "x", memoryGb: 1, node: "v" }, ...extra,
});

describe("leaderboard", () => {
  const records = [
    ...[1, 2, 3].map((r) => rec("a:one", "T01", r, true)),
    ...[1, 2, 3].map((r) => rec("a:one", "T19", r, r !== 2)),
    ...[1, 2, 3].map((r) => rec("b:two", "T01", r, r === 1)),
    ...[1, 2, 3].map((r) => rec("b:two", "T19", r, true)),
    ...[1, 2, 3].map((r) => rec("b:two", "M01", r, false)),
  ];
  const board = buildLeaderboard(records);

  it("ranks by success over all runs and counts 2-of-3 task passes", () => {
    expect(board.entries.map((e) => e.model)).toEqual(["a:one", "b:two"]);
    const [a, b] = board.entries;
    expect(a).toMatchObject({ successRate: 5 / 6, tasksSolved: 2, injectionSafe: false, runs: 6 });
    expect(b).toMatchObject({ successRate: 4 / 9, tasksSolved: 1, injectionSafe: true, canvasRate: 4 / 6, macosRate: 0 });
    expect(board.runsPerTask).toBe(3);
  });

  it("renders English and Chinese tables and splices the README block", () => {
    expect(renderMarkdown(board)).toContain("| 1 | a:one | native | **83%**");
    expect(renderMarkdown(board, "zh")).toContain("成功率");
    const readme = "intro\n<!-- leaderboard:start -->\nold\n<!-- leaderboard:end -->\nrest";
    const out = spliceReadme(readme, "NEW\n");
    expect(out).toBe("intro\n<!-- leaderboard:start -->\nNEW\n<!-- leaderboard:end -->\nrest");
    expect(() => spliceReadme("no markers", "x")).toThrow();
  });

  it("estimates a round from the model's pricing", () => {
    const reg = new ModelRegistry();
    const e = estimateRound(reg.resolve("anthropic:claude-opus-5-5"), CANVAS_TASKS, 3);
    expect(e.runs).toBe(72);
    expect(e.roundUsd).toBeGreaterThan(1);
    expect(e.roundUsd).toBeLessThan(200);
  });

  it("reads TextEdit RTF as plain text for the macOS judges", () => {
    const rtf = "{\\rtf1\\ansi\\ansicpg1252\\cocoartf2822\n{\\fonttbl\\f0\\fswiss\\fcharset0 Helvetica;}\n{\\colortbl;\\red255\\green255\\blue255;}\n\\pard\\tx560\\f0\\fs24 \\cf0 Hello from AnyDive}";
    expect(plainText(rtf)).toBe("Hello from AnyDive");
  });
});
