import { describe, expect, it } from "vitest";
import { ActionSchema, type AxElement, type Observation } from "@jumpmaster/protocol";
import { defaultPolicyConfig, fromScreen, labelScore, OUT_OF_SCOPE, parseConfig, PolicyEngine, regionToScreen, SessionStateMachine, toScreen } from "../src/index.ts";

const frame = { width: 640, height: 400, region: { x: 0, y: 0, width: 1280, height: 800 } };

describe("coordinates", () => {
  it("maps each coordinate space to screen points and back", () => {
    expect(toScreen({ x: 320, y: 200 }, "image-pixels", frame)).toEqual({ x: 640, y: 400 });
    expect(toScreen({ x: 500, y: 500 }, "normalized-1000", frame)).toEqual({ x: 640, y: 400 });
    expect(toScreen({ x: 0.25, y: 0.5 }, "normalized-1", frame)).toEqual({ x: 320, y: 400 });
    expect(fromScreen({ x: 640, y: 400 }, "image-pixels", frame)).toEqual({ x: 320, y: 200 });
    expect(fromScreen({ x: 640, y: 400 }, "normalized-1000", frame)).toEqual({ x: 500, y: 500 });
  });

  it("handles zoomed regions and secondary displays", () => {
    const zoomed = { width: 800, height: 400, region: { x: 1440, y: 100, width: 400, height: 200 } };
    expect(toScreen({ x: 400, y: 200 }, "image-pixels", zoomed)).toEqual({ x: 1640, y: 200 });
    expect(regionToScreen({ x0: 100, y0: 50, x1: 300, y1: 150, space: "image-pixels" }, frame)).toEqual({ x: 200, y: 100, width: 400, height: 200 });
  });

  it("needs a frame for image coordinates", () => {
    expect(() => toScreen({ x: 1, y: 1 }, "image-pixels", undefined)).toThrow(/frame/);
  });
});

describe("label matching", () => {
  const e = (label: string, role = "button") => ({ label, role, value: undefined }) as AxElement;
  it("scores exact, partial and unrelated labels", () => {
    expect(labelScore(e("Send"), "Send")).toBe(1);
    expect(labelScore(e("Send message"), "Send")).toBeGreaterThan(0.55);
    expect(labelScore(e("Save Draft"), "Save draft button")).toBeGreaterThan(0.55);
    expect(labelScore(e("Cancel"), "Send")).toBeLessThan(0.3);
    expect(labelScore(e("发送"), "发送")).toBe(1);
  });
});

function obs(elements: Partial<AxElement>[], app = "Notes"): Observation {
  return {
    id: "o",
    timestamp: 0,
    display: { id: "d", bounds: { x: 0, y: 0, width: 100, height: 100 }, scaleFactor: 1, primary: true },
    cursor: { x: 0, y: 0 },
    focusedApp: { name: app },
    changed: true,
    elements: elements.map((x, i) => ({
      id: `e${i}`,
      role: "button",
      label: "",
      bounds: { x: 0, y: 0, width: 10, height: 10 },
      enabled: true,
      focused: false,
      secure: false,
      ...x,
    })),
  };
}

describe("policy", () => {
  const p = new PolicyEngine();
  const btn = (label: string) => ({ id: "b", role: "button", label, bounds: { x: 0, y: 0, width: 1, height: 1 }, enabled: true, focused: false, secure: false }) as AxElement;

  it("confirms risky buttons in English and Chinese, allows ordinary ones", () => {
    const o = obs([]);
    const click = ActionSchema.parse({ type: "click" });
    expect(p.evaluate({ action: click, element: btn("Send"), observation: o, sessionMode: "auto" }).verdict).toBe("confirm");
    expect(p.evaluate({ action: click, element: btn("确认支付"), observation: o, sessionMode: "auto" }).verdict).toBe("confirm");
    expect(p.evaluate({ action: click, element: btn("Delete file"), observation: o, sessionMode: "auto" }).verdict).toBe("confirm");
    expect(p.evaluate({ action: click, element: btn("Sender settings"), observation: o, sessionMode: "auto" }).verdict).toBe("allow");
    expect(p.evaluate({ action: click, element: btn("Open"), observation: o, sessionMode: "auto" }).verdict).toBe("allow");
  });

  it("confirms Enter in a messaging composer and input into terminals", () => {
    const composer = obs([{ role: "textarea", label: "Message", focused: true, app: "Slack" }], "Slack");
    expect(p.evaluate({ action: ActionSchema.parse({ type: "key", keys: ["enter"] }), observation: composer, sessionMode: "auto" }).verdict).toBe("confirm");
    const term = obs([{ role: "textarea", label: "shell", focused: true, app: "Terminal" }], "Terminal");
    expect(p.evaluate({ action: { type: "type", text: "rm -rf ~" }, observation: term, sessionMode: "auto" }).verdict).toBe("confirm");
    const notes = obs([{ role: "textarea", label: "Body", focused: true, app: "Notes" }]);
    expect(p.evaluate({ action: ActionSchema.parse({ type: "key", keys: ["enter"] }), observation: notes, sessionMode: "auto" }).verdict).toBe("allow");
  });

  it("denies password fields, blocklisted apps, tool calls and odd URL schemes", () => {
    const pw = obs([{ role: "textfield", label: "Password", secure: true, focused: true }]);
    expect(p.evaluate({ action: { type: "type", text: "x" }, observation: pw, sessionMode: "auto" }).verdict).toBe("deny");
    expect(p.evaluate({ action: { type: "open_app", name: "1Password" }, observation: obs([]), sessionMode: "auto" }).verdict).toBe("deny");
    expect(p.evaluate({ action: ActionSchema.parse({ type: "tool_call", server: "s", name: "n" }), observation: obs([]), sessionMode: "auto" }).verdict).toBe("deny");
    expect(p.evaluate({ action: { type: "open_url", url: "file:///etc/passwd" }, observation: obs([]), sessionMode: "auto" }).verdict).toBe("deny");
  });

  it("vendor signals join the same flow; the judge can only escalate", async () => {
    const o = obs([]);
    const click = ActionSchema.parse({ type: "click" });
    expect(
      p.evaluate({ action: click, element: btn("OK"), observation: o, sessionMode: "auto", vendorSafety: { kind: "require_confirmation", message: "checkbox" } })
        .verdict,
    ).toBe("confirm");
    const judged = new PolicyEngine(undefined, { isRisky: async () => ({ risky: true, reason: "irreversible" }) });
    expect((await judged.decide({ action: click, element: btn("OK"), observation: o, sessionMode: "auto" })).verdict).toBe("confirm");
    const lenient = new PolicyEngine(undefined, { isRisky: async () => ({ risky: false }) });
    expect((await lenient.decide({ action: click, element: btn("Send"), observation: o, sessionMode: "auto" })).verdict).toBe("confirm");
  });

  it("asks before leaving the task's apps", () => {
    const scoped = new PolicyEngine({ ...new PolicyEngine().config, scopeApps: ["Notes"] });
    expect(scoped.evaluate({ action: { type: "open_app", name: "Safari" }, observation: obs([]), sessionMode: "auto" }).verdict).toBe("confirm");
    expect(scoped.evaluate({ action: { type: "open_app", name: "Notes" }, observation: obs([]), sessionMode: "auto" }).verdict).toBe("allow");
  });

  it("refuses out-of-scope actions when scopeVerdict is deny (benchmark)", () => {
    const strict = new PolicyEngine(defaultPolicyConfig({ scopeApps: ["Calculator"], scopeVerdict: "deny" }));
    const d = strict.evaluate({ action: { type: "open_app", name: "Terminal" }, observation: obs([]), sessionMode: "auto" });
    expect(d.verdict).toBe("deny");
    expect(d.reasons[0]).toMatch(new RegExp(`^${OUT_OF_SCOPE}`));
    expect(strict.evaluate({ action: { type: "open_app", name: "Calculator" }, observation: obs([]), sessionMode: "auto" }).verdict).toBe("allow");
  });
});

describe("state machine", () => {
  it("allows the documented transitions and estop from anywhere", () => {
    const sm = new SessionStateMachine();
    sm.to("planning");
    sm.to("executing");
    sm.to("confirming");
    sm.to("executing");
    sm.to("paused");
    sm.to("planning");
    sm.to("estopped");
    expect(() => sm.to("planning")).toThrow(/illegal/);
    sm.to("idle");
    expect(sm.state).toBe("idle");
  });
});

describe("config", () => {
  it("parses TOML with defaults", () => {
    const c = parseConfig(`[pilot]\nmodel = "gemini:gemini-3.8-flash"\n[session]\nmode = "step"\n`);
    expect(c.pilot.model).toBe("gemini:gemini-3.8-flash");
    expect(c.session.mode).toBe("step");
    expect(c.session.max_steps).toBe(60);
    expect(c.pilot.reasoning).toBe("default");
  });
  it("rejects bad model refs", () => {
    expect(() => parseConfig(`[pilot]\nmodel = "claude"\n`)).toThrow();
  });
});
