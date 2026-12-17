import { describe, expect, it } from "vitest";
import type { ActionInput, SessionEvent } from "@jumpmaster/protocol";
import { ActionSchema } from "@jumpmaster/protocol";
import { PolicyEngine, type Confirmer } from "../src/index.ts";
import { el, mailDesktop, makeSession } from "./helpers.ts";

/** Review findings 1 and 2: confirmation must follow where an action lands, with the focus of the moment. */

const rejectAll = (asked: string[]): Confirmer => ({
  confirm: async (req) => {
    asked.push(req.reasons.join("; "));
    return false;
  },
});

const verdicts = (events: SessionEvent[]) =>
  events.filter((e): e is Extract<SessionEvent, { type: "policy" }> => e.type === "policy").map((e) => e.verdict);

function desktop() {
  return mailDesktop([
    { id: "term", role: "textarea", label: "shell", app: "Terminal", bounds: { x: 1000, y: 300, width: 300, height: 200 } },
  ]);
}

async function runTurn(actions: ActionInput[]) {
  const { dev, sent } = desktop();
  const asked: string[] = [];
  const { session, events } = makeSession(dev, [actions], { confirmer: rejectAll(asked) });
  await session.run("test");
  return { dev, sent, asked, events };
}

describe("policy follows the landing element (finding 1)", () => {
  it("a targeted type on the Send button asks first, and a decline sends nothing", async () => {
    const { sent, asked } = await runTurn([{ type: "type", text: "x", target: el("send") }]);
    expect(asked.join()).toMatch(/clicking "Send"/);
    expect(sent).toEqual([]);
  });

  it("mouse_down over Send asks; the matching mouse_up does not ask twice", async () => {
    const { dev } = desktop();
    const asked: string[] = [];
    const approveAll: Confirmer = { confirm: async (r) => (asked.push(r.reasons.join()), true) };
    const { session } = makeSession(
      dev,
      [[{ type: "move", target: el("send") }, { type: "mouse_down", button: "left" }, { type: "mouse_up", button: "left" }]],
      { confirmer: approveAll },
    );
    await session.run("press send");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/pressing "Send"/);
  });

  it("mouse_up over Send without an approved press asks", async () => {
    const { asked } = await runTurn([{ type: "move", target: el("send") }, { type: "mouse_up", button: "left" }]);
    expect(asked.join()).toMatch(/releasing on "Send"/);
  });

  it("Enter or Space on a focused risky button asks", () => {
    const p = new PolicyEngine();
    const send = { id: "s", role: "button", label: "Send", bounds: { x: 0, y: 0, width: 10, height: 10 }, enabled: true, focused: true, secure: false };
    const obs = { id: "o", timestamp: 0, display: { id: "d", bounds: { x: 0, y: 0, width: 100, height: 100 }, scaleFactor: 1, primary: true }, elements: [send], cursor: { x: 0, y: 0 }, changed: true };
    for (const keys of [["enter"], ["space"]]) {
      const d = p.evaluate({ action: ActionSchema.parse({ type: "key", keys }), observation: obs, sessionMode: "auto" });
      expect(d.verdict).toBe("confirm");
    }
  });

  it("dropping onto a risky target asks", () => {
    const p = new PolicyEngine();
    const file = { id: "f", role: "listitem", label: "report.pdf", bounds: { x: 0, y: 0, width: 10, height: 10 }, enabled: true, focused: false, secure: false };
    const trash = { ...file, id: "t", role: "button", label: "Delete" };
    const obs = { id: "o", timestamp: 0, display: { id: "d", bounds: { x: 0, y: 0, width: 100, height: 100 }, scaleFactor: 1, primary: true }, elements: [], cursor: { x: 0, y: 0 }, changed: true };
    const action = ActionSchema.parse({ type: "drag", from: { kind: "element", id: "f" }, to: { kind: "element", id: "t" } });
    expect(p.evaluate({ action, element: file, dropElement: trash, observation: obs, sessionMode: "auto" }).verdict).toBe("confirm");
  });
});

describe("policy sees focus changes inside one turn (finding 2)", () => {
  it("click a password field, then type: denied by policy before the host is asked", async () => {
    const { dev, events } = await runTurn([{ type: "click", target: el("pw") }, { type: "type", text: "hunter2" }]);
    expect(verdicts(events)).toEqual(["allow", "deny"]);
    expect(dev.performed.some((a) => a.type === "type")).toBe(false);
  });

  it("click a password field, then paste with cmd+v: denied", async () => {
    const { events } = await runTurn([{ type: "click", target: el("pw") }, { type: "key", keys: ["cmd", "v"] }]);
    expect(verdicts(events)).toEqual(["allow", "deny"]);
  });

  it("click the terminal, then type: asks", async () => {
    const { asked, events } = await runTurn([{ type: "click", target: el("term") }, { type: "type", text: "ls" }]);
    expect(verdicts(events)).toEqual(["allow", "confirm"]);
    expect(asked.join()).toMatch(/terminal/);
  });

  it("click the message body, then press Enter: asks", async () => {
    const { asked } = await runTurn([{ type: "click", target: el("body") }, { type: "key", keys: ["enter"] }]);
    expect(asked.join()).toMatch(/composer/);
  });
});
