import { describe, expect, it } from "vitest";
import type { CallResult } from "@jumpmaster/protocol";
import { ScriptedPilot } from "@jumpmaster/providers";
import { autoReject, type Confirmer } from "../src/index.ts";
import { el, mailDesktop, makeSession, pt } from "./helpers.ts";

describe("session: driving loop on the fake device", () => {
  it("runs a task end to end and reports the outcome", async () => {
    const { dev } = mailDesktop();
    const { session, events } = makeSession(dev, [
      [
        { type: "click", target: el("to") },
        { type: "type", text: "ada@example.com" },
        { type: "type", text: "Hello", target: el("subject") },
      ],
      [{ type: "done", success: true, summary: "filled the form" }],
    ]);
    const out = await session.run("Fill in the email");
    expect(out.status).toBe("success");
    expect(out.summary).toBe("filled the form");
    expect(out.steps).toBe(3);
    expect(dev.get("to")!.value).toBe("ada@example.com");
    expect(dev.get("subject")!.value).toBe("Hello");
    expect(events.map((e) => e.type)).toContain("session_end");
    expect(session.state).toBe("done");
  });

  it("verifies targets: snaps to a nearby match and refuses a mismatch", async () => {
    const { dev } = mailDesktop();
    const p = new ScriptedPilot([
      [
        // 6pt left of "Save Draft": snaps.
        { type: "click", target: pt(694, 555), expect: "Save Draft" },
      ],
      [
        // Points at the body but claims it is the Send button: refused, nothing clicked.
        { type: "click", target: pt(300, 300), expect: "Send" },
      ],
    ]);
    const { session } = makeSession(dev, p);
    await session.run("click things");
    const r1 = p.inputs[1]!.results[0]!;
    expect(r1.ok).toBe(true);
    expect(r1.text).toMatch(/snapped/);
    const r2 = p.inputs[2]!.results[0]!;
    expect(r2.ok).toBe(false);
    expect(r2.text).toMatch(/expected "Send" but at that point there is textarea "Message body"/);
    expect(dev.performed.filter((a) => a.type === "click")).toHaveLength(1);
  });

  it("asks before a risky click and respects a decline", async () => {
    const { dev, sent } = mailDesktop();
    const asked: string[] = [];
    const confirmer: Confirmer = {
      confirm: async (req) => {
        asked.push(req.reasons.join(","));
        return false;
      },
    };
    const p = new ScriptedPilot([[{ type: "click", target: el("send") }]]);
    const { session, events } = makeSession(dev, p, { confirmer });
    await session.run("send it");
    expect(asked[0]).toMatch(/clicking "Send"/);
    expect(sent).toHaveLength(0);
    expect(p.inputs[1]!.results[0]!.text).toMatch(/declined/);
    expect(events.some((e) => e.type === "state" && e.to === "confirming")).toBe(true);
  });

  it("sends after approval", async () => {
    const { dev, sent } = mailDesktop();
    const { session } = makeSession(dev, [[{ type: "type", text: "bob@x.org", target: el("to") }, { type: "click", target: el("send") }]]);
    await session.run("send");
    expect(sent).toEqual(["bob@x.org|undefined"]);
  });

  it("policy denies typing into a password field; the host floor also refuses", async () => {
    const { dev } = mailDesktop();
    const p = new ScriptedPilot([[{ type: "type", text: "hunter2", target: el("pw") }]]);
    const { session } = makeSession(dev, p);
    await session.run("log in");
    expect(p.inputs[1]!.results[0]!.text).toMatch(/password field/);
    expect(dev.get("pw")!.value).toBeUndefined();
    // Host floor alone (policy bypassed): focus the field and type directly on the device.
    await dev.perform({ type: "click", at: { x: 130, y: 570 } });
    const r = await dev.perform({ type: "type", text: "hunter2" });
    expect(r).toMatchObject({ ok: false, code: "secure_field" });
  });

  it("blocklisted apps are invisible to the model and cannot be operated", async () => {
    const { dev } = mailDesktop();
    const obs = await dev.observe();
    expect(obs.elements!.some((e) => e.app === "1Password")).toBe(false);
    const r = await dev.perform({ type: "click", at: { x: 1010, y: 110 } });
    expect(r).toMatchObject({ ok: false, code: "blocked_app" });
  });

  it("halts the rest of a batch after a failure and reports halted calls", async () => {
    const { dev } = mailDesktop();
    const p = new ScriptedPilot([
      [
        { type: "click", target: el("nope") },
        { type: "type", text: "should not run" },
      ],
    ]);
    const { session } = makeSession(dev, p);
    await session.run("x");
    const [first, second] = p.inputs[1]!.results as [CallResult, CallResult];
    expect(first.ok).toBe(false);
    expect(first.text).toMatch(/no element #nope/);
    expect(second).toMatchObject({ ok: false, halted: true });
    expect(dev.strayText).toBe("");
  });

  it("guide mode annotates instead of acting", async () => {
    const { dev } = mailDesktop();
    const p = new ScriptedPilot([[{ type: "click", target: el("save") }]]);
    const { session } = makeSession(dev, p, { sessionMode: "guide" });
    await session.run("show me");
    expect(dev.performed.filter((a) => a.type === "click")).toHaveLength(0);
    expect(dev.annotations).toHaveLength(1);
    expect(p.inputs[1]!.results[0]!.text).toMatch(/Guide mode/);
  });

  it("step mode confirms every effectful action", async () => {
    const { dev } = mailDesktop();
    let n = 0;
    const { session } = makeSession(dev, [[{ type: "click", target: el("to") }, { type: "type", text: "a" }]], {
      sessionMode: "step",
      confirmer: { confirm: async () => (n++, true) },
    });
    await session.run("x");
    expect(n).toBe(2);
  });

  it("double Esc from the user is an emergency stop: everything halts and stays locked", async () => {
    const { dev } = mailDesktop();
    const p = new ScriptedPilot(
      [
        [
          { type: "click", target: el("to") },
          { type: "type", text: "one" },
          { type: "type", text: "two" },
          { type: "type", text: "three" },
        ],
      ],
      { actionDelayMs: 30 },
    );
    const { session, events } = makeSession(dev, p);
    setTimeout(() => {
      dev.simulateHumanEscape();
      dev.simulateHumanEscape();
    }, 45);
    const out = await session.run("type things");
    expect(out.status).toBe("estopped");
    expect(session.state).toBe("estopped");
    expect(dev.get("to")!.value ?? "").not.toContain("three");
    // Host stays locked until the user clears it.
    expect(await dev.perform({ type: "click", at: { x: 130, y: 150 } })).toMatchObject({ ok: false, code: "estopped" });
    expect(events.some((e) => e.type === "state" && e.to === "estopped")).toBe(true);
  });

  it("a single Esc from the model is just a key, not a stop", async () => {
    const { dev } = mailDesktop();
    const { session } = makeSession(dev, [[{ type: "key", keys: ["escape"] }, { type: "key", keys: ["escape"] }]]);
    const out = await session.run("x");
    expect(out.status).toBe("success");
    expect(dev.estopped).toBe(false);
  });

  it("human input pauses the session; it resumes with a fresh look", async () => {
    const { dev } = mailDesktop();
    const p = new ScriptedPilot(
      [
        [
          { type: "click", target: el("to") },
          { type: "type", text: "a" },
          { type: "type", text: "b" },
        ],
        [{ type: "done", success: true, summary: "ok" }],
      ],
      { actionDelayMs: 40 },
    );
    const { session, events } = makeSession(dev, p, { autoResumeAfterMs: 60 });
    setTimeout(() => dev.simulateHumanInput("mouse"), 50);
    const out = await session.run("x");
    expect(events.some((e) => e.type === "state" && e.to === "paused")).toBe(true);
    expect(out.status).toBe("success");
    const resumed = p.inputs[1]!;
    expect(resumed.note).toMatch(/interrupted/);
    expect(resumed.note).toMatch(/took over the mouse or keyboard.*decide again/);
    expect(resumed.results).toEqual([]);
  });

  it("a new instruction interrupts and replans", async () => {
    const { dev } = mailDesktop();
    const p = new ScriptedPilot([[{ type: "click", target: el("to") }, { type: "type", text: "x" }, { type: "type", text: "y" }]], { actionDelayMs: 40 });
    const { session } = makeSession(dev, p);
    setTimeout(() => session.sendMessage("no, use the subject field"), 50);
    await session.run("type");
    expect(p.inputs[1]!.instruction).toBe("no, use the subject field");
  });

  it("falls back to the next pilot on refusal", async () => {
    const { dev } = mailDesktop();
    const primary = new ScriptedPilot([{ refuse: "nope" }], { ref: "mock:a" });
    const backup = new ScriptedPilot([[{ type: "done", success: true, summary: "backup did it" }]], { ref: "mock:b" });
    const { session, events } = makeSession(dev, primary, {
      pilots: [
        { ref: "mock:a", create: () => primary, coordinateSpace: "screen-points" },
        { ref: "mock:b", create: () => backup, coordinateSpace: "screen-points" },
      ],
    });
    const out = await session.run("x");
    expect(out.summary).toBe("backup did it");
    expect(events.find((e) => e.type === "pilot_fallback")).toMatchObject({ from: "mock:a", to: "mock:b" });
    expect(backup.inputs[0]!.note).toMatch(/Another model/);
  });

  it("errors without a fallback end the session as error", async () => {
    const { dev } = mailDesktop();
    const { session } = makeSession(dev, [{ error: "boom 500" }]);
    const out = await session.run("x");
    expect(out).toMatchObject({ status: "error", summary: "boom 500" });
  });

  it("enforces step and cost limits", async () => {
    const { dev } = mailDesktop();
    const loop = Array.from({ length: 50 }, () => [{ type: "click" as const, target: el("to") }]);
    const a = makeSession(dev, loop, { maxSteps: 5 });
    expect((await a.session.run("x")).status).toBe("step_limit");

    const priced = new ScriptedPilot(loop, { usage: { inputTokens: 1_000_000, outputTokens: 0 } });
    const c = makeSession(dev, priced, {
      maxCostUsd: 2.5,
      pilots: [{ ref: "p", create: () => priced, coordinateSpace: "screen-points", pricing: { inputPerMTok: 1, outputPerMTok: 0 } }],
    });
    const out = await c.session.run("x");
    expect(out.status).toBe("cost_limit");
    expect(out.costUsd).toBeGreaterThanOrEqual(2.5);
  });

  it("declined confirmation when everything is auto-rejected still finishes", async () => {
    const { dev } = mailDesktop();
    const { session } = makeSession(dev, [[{ type: "click", target: el("send") }]], { confirmer: autoReject });
    const out = await session.run("x");
    expect(out.status).toBe("success");
  });

  it("text-only end of turn finishes the task with the model's text", async () => {
    const { dev } = mailDesktop();
    const { session } = makeSession(dev, [{ text: "The subject field is empty." }]);
    const out = await session.run("what is in the subject?");
    expect(out).toMatchObject({ status: "success", summary: "The subject field is empty." });
  });

  it("a reply streamed in pieces becomes one summary", async () => {
    const { dev } = mailDesktop();
    const pilot = {
      ref: "mock:streamed",
      mode: "native" as const,
      historyLength: () => 0,
      async *turn() {
        yield { type: "text" as const, text: "I opened the email, which warns of unusual sign-in activity" };
        yield { type: "text" as const, text: " and asks you to verify your account." };
        yield { type: "turn_end" as const, reason: "end_turn" as const };
      },
    };
    const { session } = makeSession(dev, pilot as never);
    const out = await session.run("what does it want?");
    expect(out).toMatchObject({ status: "success", summary: "I opened the email, which warns of unusual sign-in activity and asks you to verify your account." });
  });
});
