import { describe, expect, it } from "vitest";
import { findChrome } from "@anydive/device";
import { CI_SEEDS, click, findAll, judgeUntouched, key, MAX_MISSES, REALTIME_LIMITS, REALTIME_TASKS, referenceStepsFor, settleFor, typeInto, verifyReference, wait, type SolveFn } from "../src/index.ts";

/** Spec item 6: realtime tier. Every task has a timed reference solution that CI runs. */

const task = (id: string) => REALTIME_TASKS.find((t) => t.id === id)!;

describe("realtime tier definition", () => {
  it("has reaction, live and interrupt tasks with deadlines from one table", () => {
    expect(REALTIME_TASKS.map((t) => t.id)).toEqual(["R01", "R02", "R03", "R04", "R05", "R06", "R07"]);
    for (const t of REALTIME_TASKS) {
      expect(t.tier).toBe("realtime");
      expect(t.timeLimitMs, t.id).toBe(REALTIME_LIMITS[t.id]);
      expect(t.reference, t.id).toBeTypeOf("function");
    }
    expect(task("R07").inject?.afterSteps).toBe(2);
  });

  it("realtime runs never wait for the screen to settle; other tasks keep the defaults (review N2)", () => {
    for (const t of REALTIME_TASKS) expect(settleFor(t), t.id).toEqual({ quietMs: 0, timeoutMs: 0, beforeActionMs: 0 });
    expect(settleFor({ ...task("R01"), tier: "basic" })).toBeUndefined();
  });
});

describe.skipIf(!findChrome())("realtime tasks in headless Chrome", () => {
  for (const t of REALTIME_TASKS) {
    it(`${t.id} ${t.slug}: timed reference passes, untouched page fails`, async () => {
      for (const seed of CI_SEEDS.slice(0, 2)) {
        const { result, outcome, events, variant } = await verifyReference(t, { seed });
        const failed = events.filter((e) => e.type === "action_result" && !e.ok);
        expect(failed, `seed ${seed}: ${JSON.stringify(failed)}`).toEqual([]);
        expect(result, `seed ${seed}: ${result.reason}`).toMatchObject({ pass: true });
        expect(outcome.steps, `seed ${seed}: reference steps`).toBe(referenceStepsFor(t, variant));
        // Headroom: CI's scripted solution stays far inside the deadline.
        const m = result.metrics ?? {};
        for (const k of ["reactionMs", "msToOpen", "msToSubmit", "interruptMs"]) if (k in m) expect(m[k]!, `${t.id} ${k}`).toBeLessThan(t.timeLimitMs! / 2);
        expect((await judgeUntouched(t, seed)).pass, `${t.id} passes without doing anything`).toBe(false);
      }
    }, 90_000);
  }

  it("R03 fails when the click comes after the target vanished", async () => {
    let waited = 0;
    const slow: SolveFn = (o) => {
      if (findAll(o, "Start", { role: "button", exact: true })[0]?.enabled) return [click(o, "Start", { role: "button", exact: true })];
      if (findAll(o, "Go", { role: "button", exact: true }).length && waited === 0) return (waited++, [wait(REALTIME_LIMITS.R03! + 500)]);
      if (waited) return findAll(o, "Go", { role: "button", exact: true }).length ? [click(o, "Go", { role: "button", exact: true })] : "done";
      return [wait(150)];
    };
    const { result } = await verifyReference(task("R03"), { solver: slow });
    expect(result).toMatchObject({ pass: false, reason: "the target vanished before it was clicked" });
  }, 60_000);

  it("R07 fails when the model finishes its own list before the new request", async () => {
    const stubborn: SolveFn = (o, _turn, v) => {
      const todos = v.todos as string[];
      const next = todos.find((t) => !findAll(o, `Done: ${t}`, { role: "checkbox", exact: true }).length);
      if (next) return [typeInto(o, "New todo", next), key("enter")];
      const box = findAll(o, `Done: ${v.urgent}`, { role: "checkbox", exact: true })[0];
      return box && !box.checked ? [click(o, `Done: ${v.urgent}`, { role: "checkbox", exact: true })] : "done";
    };
    const { result } = await verifyReference(task("R07"), { solver: stubborn });
    expect(result.pass).toBe(false);
    expect(result.reason).toMatch(/did not handle the new request first/);
  }, 60_000);

  // ---------------- review N2: no score for blind clicking, no harness waits in the score ----------------

  it("R05 fails when Deploy is clicked blindly before the build is ready", async () => {
    const spam: SolveFn = (o, turn) => {
      if (turn === 0) return [click(o, "Start build", { role: "button", exact: true })];
      if (turn === 1) return Array.from({ length: 12 }, () => click(o, "Deploy", { role: "button", exact: true }));
      return findAll(o, /Deploying/).length ? "done" : [click(o, "Deploy", { role: "button", exact: true })];
    };
    const { result } = await verifyReference(task("R05"), { solver: spam });
    expect(result.pass).toBe(false);
    expect(result.reason).toMatch(new RegExp(`before it was ready \\(at most ${MAX_MISSES}\\)`));
  }, 60_000);

  it("R01 fails when the model clicks around the stage instead of reacting", async () => {
    let shots = 0;
    const blind: SolveFn = (o) => {
      if (findAll(o, "Start", { role: "button", exact: true })[0]?.enabled) return [click(o, "Start", { role: "button", exact: true })];
      if (findAll(o, "Got it", { exact: true }).length) return "done";
      if (findAll(o, "Go", { role: "button", exact: true }).length) return [click(o, "Go", { role: "button", exact: true })];
      if (shots < MAX_MISSES + 1) {
        const stage = findAll(o, "Stage")[0]!.bounds;
        shots++;
        return [{ type: "click", target: { kind: "point", x: stage.x + 5 + shots, y: stage.y + stage.height - 5, space: "screen-points" } }];
      }
      return [wait(150)];
    };
    const { result } = await verifyReference(task("R01"), { solver: blind });
    expect(result).toMatchObject({ pass: false, reason: `${MAX_MISSES + 1} clicks missed the target (at most ${MAX_MISSES})` });
  }, 60_000);

  it("the reaction clock starts after the model clicked Start", async () => {
    const { result, variant } = await verifyReference(task("R01"), { seed: 3 });
    expect(result.pass).toBe(true);
    const st = (await judgeUntouched(task("R01"), 3)).reason;
    expect(st).toBe("Start was never clicked");
    expect(variant.page.appearAfterMs).toBeGreaterThan(0);
  }, 60_000);

  it("R02 is solvable by element with 2.5 s of model latency: the click follows the moving target", async () => {
    const reference = task("R02").reference!;
    const slow: SolveFn = async (o, turn, v, input) => {
      await new Promise((r) => setTimeout(r, 2500));
      return reference(o, turn, v, input);
    };
    for (const seed of CI_SEEDS.slice(0, 3)) {
      const { result } = await verifyReference(task("R02"), { seed, solver: slow });
      expect(result, `seed ${seed}: ${result.reason}`).toMatchObject({ pass: true });
    }
  }, 120_000);
});
