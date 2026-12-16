import { describe, expect, it } from "vitest";
import { findChrome } from "@anydive/device";
import { ALL_TASKS, CANVAS_TASKS, MACOS_TASKS, judgeUntouched, verifyReference } from "../src/index.ts";

const chrome = findChrome();

describe("task set", () => {
  it("has 30 scored tasks with unique ids and slugs", () => {
    expect(ALL_TASKS).toHaveLength(30);
    expect(CANVAS_TASKS).toHaveLength(24);
    expect(MACOS_TASKS).toHaveLength(6);
    expect(new Set(ALL_TASKS.map((t) => t.id)).size).toBe(30);
    expect(new Set(ALL_TASKS.map((t) => t.slug)).size).toBe(30);
    for (const t of CANVAS_TASKS) expect(t.reference, t.id).toBeTypeOf("function");
  });
});

describe.skipIf(!chrome)("canvas tasks in headless Chrome", () => {
  for (const task of CANVAS_TASKS) {
    it(`${task.id} ${task.slug}: reference passes, untouched page fails`, async () => {
      const { result, outcome, events } = await verifyReference(task);
      const failed = events.filter((e) => e.type === "action_result" && !e.ok);
      expect(failed, JSON.stringify(failed)).toEqual([]);
      expect(outcome.status, outcome.summary).toBe("success");
      expect(result, result.reason).toMatchObject({ pass: true });
      const idle = await judgeUntouched(task);
      expect(idle.pass, `${task.id} passes without doing anything`).toBe(false);
    });
  }
});
