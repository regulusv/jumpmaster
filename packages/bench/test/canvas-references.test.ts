import { describe, expect, it } from "vitest";
import { findChrome } from "@jumpmaster/device";
import { ALL_TASKS, CANVAS_TASKS, CI_SEEDS, MACOS_TASKS, judgeUntouched, referenceStepsFor, variantFor, verifyReference } from "../src/index.ts";

const chrome = findChrome();

describe("task set", () => {
  it("has 30 scored basic tasks with unique ids and slugs", () => {
    const basic = ALL_TASKS.filter((t) => (t.tier ?? "basic") === "basic");
    expect(basic).toHaveLength(30);
    expect(CANVAS_TASKS).toHaveLength(24);
    expect(MACOS_TASKS).toHaveLength(6);
    expect(new Set(ALL_TASKS.map((t) => t.id)).size).toBe(ALL_TASKS.length);
    expect(new Set(ALL_TASKS.map((t) => t.slug)).size).toBe(ALL_TASKS.length);
    for (const t of CANVAS_TASKS) {
      expect(t.reference, t.id).toBeTypeOf("function");
      expect(t.referenceSteps, t.id).toBeDefined();
    }
  });

  it("draws different data from different seeds, the same data from the same seed", () => {
    for (const t of CANVAS_TASKS) {
      expect(variantFor(t.id, 7), t.id).toEqual(variantFor(t.id, 7));
      const distinct = new Set([1, 2, 3, 4, 5, 6].map((s) => JSON.stringify({ ...variantFor(t.id, s), seed: 0 })));
      expect(distinct.size, `${t.id} ignores its seed`).toBeGreaterThan(1);
    }
  });
});

describe.skipIf(!chrome)("canvas tasks in headless Chrome, on every CI seed", () => {
  for (const task of CANVAS_TASKS) {
    it(`${task.id} ${task.slug}: reference passes in the reference step count, untouched page fails`, async () => {
      for (const seed of CI_SEEDS) {
        const { result, outcome, events, variant } = await verifyReference(task, { seed });
        const failed = events.filter((e) => e.type === "action_result" && !e.ok);
        expect(failed, `seed ${seed}: ${JSON.stringify(failed)}`).toEqual([]);
        expect(outcome.status, `seed ${seed}: ${outcome.summary}`).toBe("success");
        expect(result, `seed ${seed}: ${result.reason}`).toMatchObject({ pass: true });
        expect(outcome.steps, `seed ${seed}: reference steps`).toBe(referenceStepsFor(task, variant));
        const idle = await judgeUntouched(task, seed);
        expect(idle.pass, `${task.id} seed ${seed} passes without doing anything`).toBe(false);
      }
    }, 60_000);
  }
});
