import { describe, expect, it } from "vitest";
import type { Pilot, PilotEvent, TurnInput } from "@jumpmaster/protocol";
import { ScriptedPilot } from "@jumpmaster/providers";
import { PolicyEngine, Session, type Confirmer } from "../src/index.ts";
import { el, mailDesktop, makeSession } from "./helpers.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Fifth review, S1: the user answers our own card with the mouse or keyboard. */
describe("answering a confirmation or question is not a takeover", () => {
  it("mouse moves and the click on Allow do not pause the run, and the action waits until the device takes input", async () => {
    const { dev, sent } = mailDesktop();
    let lastClickAt = 0;
    const confirmer: Confirmer = {
      confirm: async () => {
        // The user moves to the card and clicks Allow, as on a Mac.
        dev.simulateHumanInput("mouse");
        await sleep(30);
        dev.simulateHumanInput("mouse");
        lastClickAt = Date.now();
        return true;
      },
    };
    const p = new ScriptedPilot([[{ type: "type", text: "bob@x.org", target: el("to") }, { type: "click", target: el("send") }]]);
    const { session, events } = makeSession(dev, p, { confirmer, humanQuietMs: dev.humanQuietMs, autoResumeAfterMs: 50 });
    const out = await session.run("send it");
    expect(out.status).toBe("success");
    expect(sent).toEqual(["bob@x.org|undefined"]);
    expect(events.some((e) => e.type === "human_takeover")).toBe(false);
    expect(events.some((e) => e.type === "state" && e.to === "paused")).toBe(false);
    // The click went out only after the device's quiet window (200 ms here).
    const sendDone = events.find((e) => e.type === "action_result" && e.message === "OK" && e.at > lastClickAt);
    expect(sendDone!.at - lastClickAt).toBeGreaterThanOrEqual(dev.humanQuietMs);
  });

  it("typing an answer to the model's question does not pause the run", async () => {
    const { dev } = mailDesktop();
    const confirmer: Confirmer = {
      confirm: async () => true,
      ask: async () => {
        dev.simulateHumanInput("keyboard");
        await sleep(20);
        dev.simulateHumanInput("keyboard");
        return "the blue one";
      },
    };
    const p = new ScriptedPilot([[{ type: "ask_user", question: "Which one?" }], [{ type: "done", success: true, summary: "ok" }]]);
    const { session, events } = makeSession(dev, p, { confirmer, autoResumeAfterMs: 50 });
    const out = await session.run("pick");
    expect(out.status).toBe("success");
    expect(events.some((e) => e.type === "human_takeover")).toBe(false);
    expect(p.inputs[1]!.results[0]!.text).toContain("the blue one");
  });

  it("input after the card is answered is a takeover again", async () => {
    const { dev } = mailDesktop();
    const p = new ScriptedPilot(
      [[{ type: "click", target: el("send") }, { type: "type", text: "x", target: el("body") }, { type: "type", text: "y", target: el("body") }], [{ type: "done", success: true, summary: "ok" }]],
      { actionDelayMs: 40 },
    );
    let fired = false;
    const { session, events } = makeSession(dev, p, {
      autoResumeAfterMs: 50,
      onEvent: (e) => {
        events.push(e);
        if (e.type === "confirmation" && !fired) {
          fired = true;
          setTimeout(() => dev.simulateHumanInput("mouse"), 5);
        }
      },
    });
    await session.run("send");
    expect(events.some((e) => e.type === "human_takeover")).toBe(true);
  });
});

/** Fifth review, S4: a fallback pilot gets the task, not an empty instruction. */
describe("fallback pilot", () => {
  class Broken implements Pilot {
    readonly ref = "mock:broken";
    readonly mode = "native" as const;
    inputs: TurnInput[] = [];
    historyLength() {
      return this.inputs.length;
    }
    // eslint-disable-next-line require-yield
    async *turn(input: TurnInput): AsyncGenerator<PilotEvent> {
      this.inputs.push(input);
      await sleep(30);
      throw new Error("socket closed");
    }
  }

  it("starts from the task and every message the user sent", async () => {
    const { dev } = mailDesktop();
    const broken = new Broken();
    const backup = new ScriptedPilot([[{ type: "done", success: true, summary: "ok" }]], { ref: "mock:backup" });
    const session = new Session({
      device: dev,
      pilots: [
        { ref: broken.ref, create: () => broken, coordinateSpace: "screen-points" },
        { ref: backup.ref, create: () => backup, coordinateSpace: "screen-points" },
      ],
      drivingMode: "native",
      policy: new PolicyEngine(),
      confirmer: { confirm: async () => true },
      observe: { maxLongEdge: 640 },
      settle: { quietMs: 1, timeoutMs: 10 },
    });
    setTimeout(() => session.sendMessage("and use the work account"), 10);
    const out = await session.run("write to Bob");
    expect(out.status).toBe("success");
    const first = backup.inputs[0]!;
    expect(first.instruction).toBe("write to Bob\nand use the work account");
    expect(first.note).toContain("Another model was working on this task");
  });
});
