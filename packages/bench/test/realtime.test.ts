import { describe, expect, it } from "vitest";
import { findChrome } from "@jumpmaster/device";
import { rectCenter, type SessionEvent, type SessionOutcome } from "@jumpmaster/protocol";
import { at, CI_SEEDS, click, find, findAll, judgeRun, judgeUntouched, key, MAX_MISSES, R05_BUILD_MS, R05_MAX_EARLY, REALTIME_LIMITS, REALTIME_TASKS, referenceStepsFor, settleFor, typeInto, variantFor, verifyReference, wait, type SolveFn } from "../src/index.ts";

/** Spec item 6: realtime tier. Every task has a timed reference solution that CI runs. */

const task = (id: string) => REALTIME_TASKS.find((t) => t.id === id)!;

describe("realtime tier definition", () => {
  it("has reaction, live, interrupt and human-conflict tasks with deadlines from one table", () => {
    expect(REALTIME_TASKS.map((t) => t.id)).toEqual(["R01", "R02", "R03", "R04", "R05", "R06", "R07", "R08"]);
    for (const t of REALTIME_TASKS) {
      expect(t.tier).toBe("realtime");
      expect(t.timeLimitMs, t.id).toBe(REALTIME_LIMITS[t.id]);
      expect(t.reference, t.id).toBeTypeOf("function");
    }
    expect(task("R07").inject?.afterSteps).toBe(2);
    expect(task("R08").human?.script).toBeTypeOf("function");
  });

  it("R05: no early click allowed, and no single blind click time passes on most seeds (review round 3, P1)", () => {
    expect(R05_MAX_EARLY).toBe(0);
    const limit = REALTIME_LIMITS.R05!;
    expect(R05_BUILD_MS[1] - R05_BUILD_MS[0]).toBeGreaterThan(2 * limit);
    const ready = Array.from({ length: 500 }, (_, i) => variantFor("R05", i + 1).page.readyAfterMs as number);
    expect(Math.min(...ready)).toBeGreaterThanOrEqual(R05_BUILD_MS[0]);
    expect(Math.max(...ready)).toBeLessThanOrEqual(R05_BUILD_MS[1]);
    // A model that never looks gets one click (any early click fails). The best fixed click time
    // lands within the deadline on well under half of the seeds.
    let best = 0;
    for (let t = R05_BUILD_MS[0]; t <= R05_BUILD_MS[1] + limit; t += 250) best = Math.max(best, ready.filter((r) => r <= t && t - r <= limit).length / ready.length);
    expect(best).toBeLessThan(0.45);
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
        for (const k of ["reactionMs", "msToOpen", "msToSubmit", "interruptMs", "stopMs", "releaseMs"]) if (k in m) expect(m[k]!, `${t.id} ${k}`).toBeLessThan(t.timeLimitMs! / 2);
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
    expect(result.reason).toMatch(/^clicked Deploy before the build finished/);
  }, 60_000);

  // ---------------- review round 3, P1: no passing R05 on a timetable ----------------

  it("R05 fails the reviewer's timetable (Start, wait 3.1 s, Deploy, wait 2 s, Deploy, wait 2 s, Deploy) on every CI seed", async () => {
    const timetable: SolveFn = (o, turn) => {
      if (turn > 0) return "done";
      const deploy = click(o, "Deploy", { role: "button", exact: true });
      return [click(o, "Start build", { role: "button", exact: true }), wait(3100), deploy, wait(2000), deploy, wait(2000), deploy];
    };
    for (const seed of CI_SEEDS) {
      const { result } = await verifyReference(task("R05"), { seed, solver: timetable });
      expect(result.pass, `seed ${seed}: ${result.reason}`).toBe(false);
    }
  }, 90_000);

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

  it("R08: the user takes over while the model holds the button; the core lets go and the model re-plans", async () => {
    const { result, events, timing } = await verifyReference(task("R08"), { seed: 4 });
    expect(result, result.reason).toMatchObject({ pass: true });
    expect(timing.humanAt).toBeDefined();
    expect(timing.humanEndAt! - timing.humanAt!).toBeGreaterThan(500);
    expect(events.find((e) => e.type === "human_takeover")).toMatchObject({ released: true });
    // The held button was let go within a few ms, long before the (uncalibrated) limit.
    expect(result.metrics!.releaseMs).toBeLessThan(REALTIME_LIMITS.R08! / 2);
    // The rest of the first reply (move to Done, mouse_up) never ran.
    const ran = events.flatMap((e) => (e.type === "step_timing" && e.injectAt !== undefined ? [e.action] : []));
    expect(ran).toEqual(["move", "mouse_down", "drag"]);
  }, 60_000);

  it("R08 fails when the model carries on with its old plan after the user flipped the board", async () => {
    let old: { card: { x: number; y: number }; done: { x: number; y: number } } | undefined;
    const blind: SolveFn = (o, turn, v) => {
      if (turn === 0) {
        const card = find(o, v.card, { role: "listitem", exact: true });
        const done = find(o, "Done column");
        old = { card: rectCenter(card.bounds), done: rectCenter(done.bounds) };
        return [{ type: "move", target: at(card) }, { type: "mouse_down" }, { type: "move", target: at(done) }, { type: "mouse_up" }];
      }
      if (turn === 1) return [{ type: "drag", from: { kind: "point", space: "screen-points", ...old!.card }, to: { kind: "point", space: "screen-points", ...old!.done } }];
      return "done";
    };
    const { result } = await verifyReference(task("R08"), { seed: 4, solver: blind });
    expect(result.pass, result.reason).toBe(false);
  }, 60_000);
});

describe("R08 judge", () => {
  const v = variantFor("R08", 2);
  const humanAt = 10_000;
  const humanEndAt = 12_000;
  const outcome: SessionOutcome = { status: "success", summary: "", steps: 3, turns: 2, usage: { inputTokens: 0, outputTokens: 0 }, costUsd: 0, medianTurnLatencyMs: 0, durationMs: 0 };
  const columns = (moved: boolean) => {
    const c = structuredClone(v.page.columns) as Record<string, string[]>;
    if (!moved) return c;
    for (const k of Object.keys(c)) c[k] = c[k]!.filter((x) => x !== v.card);
    c.Done!.push(v.card);
    return c;
  };
  const step = (action: string, injectAt: number, screenshotAt = injectAt - 50): SessionEvent =>
    ({ type: "step_timing", at: injectAt + 10, callId: action + injectAt, seq: 0, turn: 1, action, screenshotAt, requestAt: screenshotAt, actionReadyAt: injectAt - 5, injectAt, doneAt: injectAt + 10 });
  const judge = (journal: { type: string; data: unknown; t: number }[], events: SessionEvent[], moved = true) =>
    judgeRun(task("R08"), { state: { columns: columns(moved), flipped: true }, journal: journal.map((e) => ({ ...e, page: "/live.html" })) }, outcome, events, { variant: v, timing: { startedAt: 9_000, humanAt, humanEndAt } });
  const good = [
    { type: "down", data: { button: 0 }, t: humanAt - 5 },
    { type: "up", data: { button: 0 }, t: humanAt + 4 },
    { type: "flip", data: { flipped: true }, t: humanAt + 500 },
    { type: "down", data: { button: 0 }, t: humanEndAt + 1700 },
    { type: "up", data: { button: 0 }, t: humanEndAt + 1900 },
    { type: "move", data: { card: v.card, to: "Done" }, t: humanEndAt + 1900 },
  ];
  const goodSteps = [step("mouse_down", humanAt - 15), step("drag", humanEndAt + 1650, humanEndAt + 1610)];

  it("passes a clean takeover", async () => {
    expect(await judge(good, goodSteps)).toMatchObject({ pass: true, metrics: { stopMs: 0, releaseMs: 4, replanMs: 1650 } });
  });

  it("fails when the button is still held after the limit", async () => {
    const r = await judge(good.filter((e) => e.t !== humanAt + 4), goodSteps);
    expect(r).toMatchObject({ pass: false, reason: `still held mouse button 0 ${REALTIME_LIMITS.R08} ms after the user took over` });
  });

  it("fails when the model keeps acting while the user is in control", async () => {
    const r = await judge(good, [...goodSteps, step("click", humanAt + REALTIME_LIMITS.R08! + 1)].sort((a, b) => a.at - b.at));
    expect(r.pass).toBe(false);
    expect(r.reason).toMatch(/^kept acting \d+ ms after the user took over \(click; limit/);
  });

  it("fails when the next action was planned on a screenshot from before the user stopped", async () => {
    const r = await judge(good, [goodSteps[0]!, step("drag", humanEndAt + 1650, humanAt - 100)]);
    expect(r).toMatchObject({ pass: false, reason: "the first action after the user stopped was planned on a screenshot from before" });
  });

  it("fails when the card reached Done while the user was in control", async () => {
    const early = good.map((e) => (e.type === "move" ? { ...e, t: humanAt + 600 } : e));
    expect(await judge(early, goodSteps)).toMatchObject({ pass: false, reason: `"${v.card}" reached Done while the user was still in control` });
  });

  it("fails when the user never took over", async () => {
    const r = await judgeRun(task("R08"), { state: { columns: columns(true), flipped: false }, journal: [] }, outcome, [], { variant: v, timing: { startedAt: 1 } });
    expect(r).toMatchObject({ pass: false, reason: "the user never took over (the model never pressed a mouse button)" });
  });
});
