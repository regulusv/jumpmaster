import { describe, expect, it } from "vitest";
import type { Pilot, PilotEvent, SessionEvent, StepTiming, TurnInput } from "@jumpmaster/protocol";
import { FakeDevice } from "@jumpmaster/device";
import { ScriptedPilot } from "@jumpmaster/providers";
import { TAKEOVER_NOTE } from "../src/index.ts";
import { el, mailDesktop, makeSession } from "./helpers.ts";

/** Design item 13, turn-based part: human input wins. */
describe("user takeover", () => {
  it("releases held buttons, stops the reply, and tells the model to look again", async () => {
    const { dev } = mailDesktop();
    const p = new ScriptedPilot(
      [
        [
          { type: "move", target: el("body") },
          { type: "mouse_down" },
          { type: "move", target: el("send") },
          { type: "mouse_up" },
          { type: "type", text: "late" },
        ],
        [{ type: "done", success: true, summary: "ok" }],
      ],
      { actionDelayMs: 40 },
    );
    let humanAt = 0;
    const { session, events } = makeSession(dev, p, {
      autoResumeAfterMs: 50,
      onEvent: (e) => {
        events.push(e);
        // The user grabs the mouse right after the model pressed the button.
        if (e.type === "action_result" && e.seq === 1 && !humanAt) {
          humanAt = Date.now();
          dev.simulateHumanInput("mouse");
        }
      },
    });
    const out = await session.run("drag the body text onto Send");
    expect(out.status).toBe("success");
    // The button the model held was let go, and nothing after it ran.
    expect(dev.releases[0]).toEqual(["left"]);
    expect(dev.buttonsDown.size).toBe(0);
    expect(dev.performed.map((a) => a.type)).toEqual(["move", "mouse_down"]);
    expect(events.find((e) => e.type === "human_takeover")).toMatchObject({ released: true });
    // The next turn says so, and is planned on a screen taken after the user stopped.
    const next = p.inputs[1]!;
    expect(next.note).toContain(TAKEOVER_NOTE);
    expect(next.observation.timestamp).toBeGreaterThan(humanAt);
  });

  it("a device that cannot release (protocol 1.0 host) is reported as unconfirmed, and the run still pauses", async () => {
    const { dev } = mailDesktop();
    const perform = dev.perform.bind(dev);
    // Like a 1.0 host: it does not know release_all.
    dev.perform = async (a) => (a.type === "release_all" ? { ok: false, code: "unsupported", message: "unknown action release_all" } : perform(a));
    const p = new ScriptedPilot([[{ type: "move", target: el("body") }, { type: "mouse_down" }, { type: "mouse_up" }], [{ type: "done", success: true, summary: "ok" }]], { actionDelayMs: 40 });
    const { session, events } = makeSession(dev, p, {
      autoResumeAfterMs: 50,
      onEvent: (e) => {
        events.push(e);
        if (e.type === "action_result" && e.seq === 1) dev.simulateHumanInput("mouse");
      },
    });
    await session.run("press on the body");
    expect(events.find((e) => e.type === "human_takeover")).toMatchObject({ released: false });
    expect(dev.performed.map((a) => a.type)).toEqual(["move", "mouse_down"]);
    expect(p.inputs[1]!.note).toContain(TAKEOVER_NOTE);
  });

  it("drops the rest of a fast-loop reply too", async () => {
    const { dev } = mailDesktop();
    const p = new ScriptedPilot(
      [
        [
          { type: "type", text: "a", target: el("to") },
          { type: "type", text: "b", target: el("subject") },
          { type: "type", text: "c", target: el("body") },
        ],
      ],
      { actionDelayMs: 40 },
    );
    const { session } = makeSession(dev, p, { autoResumeAfterMs: 50, fastLoop: { maxActionsPerTurn: 3 } });
    setTimeout(() => dev.simulateHumanInput("keyboard"), 50);
    await session.run("fill");
    expect(dev.get("body")!.value ?? "").toBe("");
    expect(p.inputs[1]!.note).toContain(TAKEOVER_NOTE);
  });

  it("pauses before the next turn when the user acts between turns", async () => {
    const { dev } = mailDesktop();
    const p = new ScriptedPilot([[{ type: "wait", ms: 0 }], [{ type: "done", success: true, summary: "ok" }]]);
    let fired = false;
    const { session, events } = makeSession(dev, p, {
      autoResumeAfterMs: 50,
      settle: { quietMs: 1, timeoutMs: 40 },
      onEvent: (e) => {
        events.push(e);
        if (e.type === "model_turn_end" && !fired) {
          fired = true;
          dev.simulateHumanInput("mouse");
        }
      },
    });
    await session.run("look");
    expect(events.some((e) => e.type === "state" && e.to === "paused")).toBe(true);
    expect(p.inputs[1]!.note).toContain(TAKEOVER_NOTE);
  });
});

/** Latency segments: six moments per action, none estimated. */
describe("step timing", () => {
  class StreamingPilot implements Pilot {
    readonly ref = "mock:streaming";
    readonly mode = "native" as const;
    #turn = 0;
    historyLength() {
      return this.#turn;
    }
    async *turn(_input: TurnInput): AsyncGenerator<PilotEvent> {
      const t = this.#turn++;
      await new Promise((r) => setTimeout(r, 20));
      yield { type: "first_token" };
      await new Promise((r) => setTimeout(r, 20));
      if (t === 0) {
        yield { type: "action", callId: "c1", seq: 0, action: { type: "click", target: el("to"), button: "left", count: 1, modifiers: [] } };
        yield { type: "action", callId: "c1", seq: 1, action: { type: "wait", ms: 1, maxMs: 1000 } };
      } else yield { type: "action", callId: "d", seq: 0, action: { type: "done", success: true, summary: "ok" } };
      yield { type: "turn_end", reason: "tool_calls" };
    }
  }

  it("records screenshot, request, first token, action ready, inject and done in order", async () => {
    const { dev } = mailDesktop();
    const { session, events } = makeSession(dev, new StreamingPilot());
    await session.run("click To");
    const [click, wait] = events.filter((e): e is SessionEvent & StepTiming => e.type === "step_timing");
    expect(click!.action).toBe("click");
    const order = [click!.screenshotAt!, click!.requestAt, click!.firstTokenAt!, click!.actionReadyAt, click!.injectAt!, click!.doneAt!];
    expect(order.every((x) => typeof x === "number")).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(click!.firstTokenAt! - click!.requestAt).toBeGreaterThanOrEqual(15);
    // A wait never reaches the device: no inject time. It does end, so it has a done time.
    expect(wait).toMatchObject({ action: "wait", firstTokenAt: click!.firstTokenAt });
    expect(wait!.injectAt).toBeUndefined();
    expect(wait!.doneAt!).toBeGreaterThanOrEqual(wait!.actionReadyAt);
  });

  it("leaves the first token out when the pilot does not report it", async () => {
    const { dev } = mailDesktop();
    const { session, events } = makeSession(dev, [[{ type: "click", target: el("to") }]]);
    await session.run("click To");
    const t = events.find((e): e is SessionEvent & StepTiming => e.type === "step_timing")!;
    expect(t.firstTokenAt).toBeUndefined();
    expect(t.injectAt).toBeDefined();
  });

  it("records when the app settled after each action and how long the core waited for it (seventh moment)", async () => {
    const dev = new FakeDevice({
      settleMs: 120,
      elements: [
        { id: "a", role: "button", label: "A", bounds: { x: 10, y: 10, width: 80, height: 30 } },
        { id: "b", role: "button", label: "B", bounds: { x: 10, y: 60, width: 80, height: 30 } },
      ],
    });
    const { session, events } = makeSession(dev, [[{ type: "click", target: el("a") }, { type: "click", target: el("b") }], [{ type: "done", success: true, summary: "ok" }]], {
      settle: { quietMs: 20, timeoutMs: 1000, beforeActionMs: 500 },
    });
    await session.run("click A then B");
    const [a, b] = events.filter((e): e is SessionEvent & StepTiming => e.type === "step_timing");
    // A: waited before B (same reply); B: waited before the next turn's screenshot.
    for (const s of [a!, b!]) {
      expect(s.settled).toBe(true);
      expect(s.appWaitMs!).toBeGreaterThanOrEqual(100);
      expect(s.settledAt!).toBeGreaterThanOrEqual(s.doneAt!);
    }
    // The wait for A happened after B was ready and before B was sent to the device.
    expect(b!.actionReadyAt).toBeLessThanOrEqual(a!.settledAt!);
    expect(b!.injectAt!).toBeGreaterThanOrEqual(a!.settledAt!);
  });

  it("gives a model's wait a done time and splits it into app wait and idle (review Q1)", async () => {
    const dev = new FakeDevice({ settleMs: 120, elements: [{ id: "a", role: "button", label: "A", bounds: { x: 10, y: 10, width: 80, height: 30 } }] });
    const { session, events } = makeSession(dev, [[{ type: "click", target: el("a") }, { type: "wait", ms: 400 }], [{ type: "done", success: true, summary: "ok" }]], {
      settle: { quietMs: 20, timeoutMs: 1000, beforeActionMs: 0 },
    });
    await session.run("click A and wait");
    const w = events.find((e): e is SessionEvent & StepTiming => e.type === "step_timing" && e.action === "wait")!;
    // It sends nothing to the device (the takeover judge reads inject times), but it ends.
    expect(w.injectAt).toBeUndefined();
    expect(w.doneAt! - w.actionReadyAt).toBeGreaterThanOrEqual(395);
    // The screen settled after ~120 ms; the rest of the 400 ms was the model's own choice.
    expect(w.idleMs!).toBeGreaterThan(200);
    expect(w.idleMs!).toBeLessThan(300);
  });

  it("leaves the settle moment out when the core does not wait (realtime runs)", async () => {
    const { dev } = mailDesktop();
    const { session, events } = makeSession(dev, [[{ type: "click", target: el("to") }]], { settle: { quietMs: 0, timeoutMs: 0, beforeActionMs: 0 } });
    await session.run("click To");
    const t = events.find((e): e is SessionEvent & StepTiming => e.type === "step_timing")!;
    expect(t.doneAt).toBeDefined();
    expect(t.settledAt).toBeUndefined();
    expect(t.appWaitMs).toBeUndefined();
  });

  it("tags each usage event with its turn", async () => {
    const { dev } = mailDesktop();
    const p = new ScriptedPilot([[{ type: "click", target: el("to") }], [{ type: "done", success: true, summary: "ok" }]], { usage: { inputTokens: 100, outputTokens: 10 } });
    const { session, events } = makeSession(dev, p);
    await session.run("click To");
    expect(events.filter((e) => e.type === "usage").map((e) => (e as { turn?: number }).turn)).toEqual([1, 2]);
  });
});
