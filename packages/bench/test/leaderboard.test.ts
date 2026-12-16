import { describe, expect, it } from "vitest";
import { ModelRegistry } from "@anydive/providers";
import { buildLeaderboard, CANVAS_TASKS, estimateRound, LeaderboardError, MACOS_TASKS, plainText, renderMarkdown, spliceReadme, type RunRecord } from "../src/index.ts";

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
      ...round("a:full", (t) => t !== "T05"), // 23/24 tasks pass
      ...[1, 2, 3].map((r) => rec("b:cherry", "T01", r, true)), // one task, 100%
    ]);
    const [a, b] = board.entries;
    expect(a).toMatchObject({ model: "a:full", rank: 1, tasksSolved: 23 });
    expect(a!.successRate).toBeCloseTo(23 / 24);
    expect(b).toMatchObject({ model: "b:cherry", rank: null });
    expect(b!.incomplete.join()).toMatch(/canvas tasks without exactly 3 runs/);
    const md = renderMarkdown(board);
    expect(md).toContain("| 1 | a:full |");
    expect(md).toMatch(/Not ranked[\s\S]*b:cherry/);
  });

  it("never lists mock models unless asked, and never ranks them", () => {
    const records = round("mock:reference", () => true);
    expect(buildLeaderboard(records).entries).toEqual([]);
    expect(buildLeaderboard(records).excluded[0]).toMatchObject({ reason: "mock models" });
    expect(buildLeaderboard(records, new Map(), { includeMock: true }).entries[0]).toMatchObject({ rank: null, status: "mock" });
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
    expect(partial.entries[0]!.rank).toBeNull();
    const full = buildLeaderboard([...round("a:x", () => true), ...round("a:x", () => false, MAC)]);
    expect(full.entries[0]).toMatchObject({ rank: 1, successRate: 1, macosRate: 0 });
  });

  it("flags runs a fallback model partly answered", () => {
    const board = buildLeaderboard(round("anthropic:claude-opus-5-5", () => true, CANVAS, { respondedModels: ["claude-opus-5-5", "claude-opus-4-8"] }));
    expect(board.entries[0]!.substitutedRuns).toBe(72);
    expect(renderMarkdown(board)).toMatch(/fallback model/);
  });

  it("splices the README block", () => {
    const readme = "intro\n<!-- leaderboard:start -->\nold\n<!-- leaderboard:end -->\nrest";
    expect(spliceReadme(readme, "NEW\n")).toBe("intro\n<!-- leaderboard:start -->\nNEW\n<!-- leaderboard:end -->\nrest");
    expect(() => spliceReadme("no markers", "x")).toThrow();
  });
});

describe("estimate and helpers", () => {
  it("estimates a round from the model's pricing", () => {
    const e = estimateRound(new ModelRegistry().resolve("anthropic:claude-opus-5-5"), CANVAS_TASKS, 3);
    expect(e.runs).toBe(72);
    expect(e.roundUsd).toBeGreaterThan(1);
    expect(e.roundUsd).toBeLessThan(200);
  });

  it("reads TextEdit RTF as plain text for the macOS judges", () => {
    const rtf = "{\\rtf1\\ansi\\ansicpg1252\\cocoartf2822\n{\\fonttbl\\f0\\fswiss\\fcharset0 Helvetica;}\n{\\colortbl;\\red255\\green255\\blue255;}\n\\pard\\tx560\\f0\\fs24 \\cf0 Hello from AnyDive}";
    expect(plainText(rtf)).toBe("Hello from AnyDive");
  });
});
