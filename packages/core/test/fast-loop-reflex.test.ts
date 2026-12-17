import { describe, expect, it } from "vitest";
import { ActionSchema, normalizeKey } from "@jumpmaster/protocol";
import { ScriptedPilot } from "@jumpmaster/providers";
import { matchReflex, REFLEX_NAMES } from "../src/index.ts";
import { el, mailDesktop, makeSession } from "./helpers.ts";

/** Spec items 4 (fast loop) and 5 (local reflexes). */

describe("local reflexes: matching", () => {
  it("maps short whole-message commands to actions, in English and Chinese", () => {
    expect(matchReflex("scroll down")).toMatchObject({ name: "scroll down", actions: [{ type: "scroll", direction: "down" }] });
    expect(matchReflex("  Please copy.  ")).toMatchObject({ name: "copy", actions: [{ type: "key", keys: ["cmd", "c"] }] });
    expect(matchReflex("向下滚动")?.name).toBe("scroll down");
    expect(matchReflex("请切换窗口")?.name).toBe("switch window");
    expect(matchReflex("粘贴")?.name).toBe("paste");
  });

  it("leaves anything that needs judgement to the model", () => {
    for (const t of ["save it as report.txt", "copy the second paragraph", "scroll down to the pricing table", "把这段复制到邮件里", ""]) expect(matchReflex(t)).toBeUndefined();
  });

  it("every reflex is a valid action with valid keys", () => {
    for (const name of REFLEX_NAMES) {
      const r = matchReflex(name)!;
      expect(r, name).toBeDefined();
      for (const a of r.actions) {
        expect(ActionSchema.safeParse(a).success, name).toBe(true);
        if (a.type === "key") for (const k of a.keys) expect(normalizeKey(k), `${name}: ${k}`).toBe(k);
      }
    }
  });
});

describe("local reflexes: in a session", () => {
  it("runs a reflex without calling the model", async () => {
    const { dev } = mailDesktop();
    const p = new ScriptedPilot([]);
    const { session, events } = makeSession(dev, p, { reflexes: true });
    const out = await session.run("scroll down");
    expect(out).toMatchObject({ status: "success", summary: "Done locally: scroll down." });
    expect(p.inputs).toHaveLength(0);
    expect(dev.performed.map((a) => a.type)).toEqual(["scroll"]);
    expect(events.some((e) => e.type === "reflex")).toBe(true);
  });

  it("is off unless turned on: the message goes to the model", async () => {
    const { dev } = mailDesktop();
    const p = new ScriptedPilot([]);
    const { session } = makeSession(dev, p);
    await session.run("scroll down");
    expect(p.inputs).toHaveLength(1);
    expect(dev.performed).toHaveLength(0);
  });

  it("still goes through the policy engine: no paste into a password field", async () => {
    const { dev } = mailDesktop();
    await dev.perform({ type: "click", at: { x: 130, y: 570 }, button: "left", count: 1 });
    expect(dev.focused?.id).toBe("pw");
    const p = new ScriptedPilot([]);
    const { session } = makeSession(dev, p, { reflexes: true });
    const out = await session.run("paste");
    expect(out.status).toBe("failure");
    expect(out.summary).toMatch(/password field/);
    expect(dev.performed.filter((a) => a.type === "key")).toHaveLength(0);
    expect(p.inputs).toHaveLength(0);
  });
});

describe("fast loop", () => {
  const FAST = { maxActionsPerTurn: 3 };

  it("runs at most 3 actions per reply and tells the model the rest was not run", async () => {
    const { dev } = mailDesktop();
    const p = new ScriptedPilot([
      [
        { type: "type", text: "a", target: el("to") },
        { type: "type", text: "b", target: el("subject") },
        { type: "type", text: "c", target: el("body") },
        { type: "click", target: el("save") },
        { type: "click", target: el("save") },
      ],
    ]);
    const { session } = makeSession(dev, p, { fastLoop: FAST });
    await session.run("fill it in");
    const results = p.inputs[1]!.results;
    expect(results.slice(0, 3).every((r) => r.ok)).toBe(true);
    expect(results.slice(3).every((r) => !r.ok && /at most 3 actions/.test(r.text))).toBe(true);
    expect(dev.performed.filter((a) => a.type === "type")).toHaveLength(3);
    // "Save Draft" was never clicked.
    expect(dev.performed.filter((a) => a.type === "click" && a.at.y >= 540)).toHaveLength(0);
  });

  it("does not send an unchanged screen again", async () => {
    const { dev } = mailDesktop();
    const p = new ScriptedPilot([[{ type: "wait", ms: 1 }], [{ type: "wait", ms: 1 }]]);
    const pilots = [{ ref: p.ref, create: () => p, coordinateSpace: "screen-points" as const, framesOptional: true }];
    const { session } = makeSession(dev, p, { fastLoop: FAST, pilots });
    await session.run("look");
    expect(p.inputs[0]!.observation.frame).toBeDefined();
    expect(p.inputs[1]!.observation.frame).toBeUndefined();
    expect(p.inputs[1]!.note).toMatch(/has not changed/);
  });

  it("always sends frames to a model that needs them (framesOptional unset)", async () => {
    const { dev } = mailDesktop();
    const p = new ScriptedPilot([[{ type: "wait", ms: 1 }], [{ type: "wait", ms: 1 }]]);
    const { session } = makeSession(dev, p, { fastLoop: FAST });
    await session.run("look");
    expect(p.inputs[1]!.observation.frame).toBeDefined();
  });

  it("drops the rest of a reply when the screen no longer matches what the model saw", async () => {
    const { dev } = mailDesktop([
      { id: "popup", role: "button", label: "Open Safari", bounds: { x: 600, y: 140, width: 90, height: 24 }, onClick: () => void (dev.focusedApp = "Safari") },
    ]);
    const p = new ScriptedPilot([
      [
        { type: "click", target: el("popup") },
        { type: "type", text: "secret plan", target: el("body") },
      ],
    ]);
    const { session } = makeSession(dev, p, { fastLoop: FAST });
    await session.run("go");
    const [first, second] = p.inputs[1]!.results;
    expect(first!.ok).toBe(true);
    expect(second!.ok).toBe(false);
    expect(second!.text).toMatch(/Safari came to the front instead of Mail.*rest of your reply was dropped/);
    expect(dev.get("body")!.value ?? "").toBe("");
  });

  it("without the fast loop, a long reply runs in full", async () => {
    const { dev } = mailDesktop();
    const p = new ScriptedPilot([
      [
        { type: "type", text: "a", target: el("to") },
        { type: "type", text: "b", target: el("subject") },
        { type: "type", text: "c", target: el("body") },
        { type: "click", target: el("save") },
      ],
    ]);
    const { session } = makeSession(dev, p);
    await session.run("fill it in");
    expect(p.inputs[1]!.results.every((r) => r.ok)).toBe(true);
  });
});
