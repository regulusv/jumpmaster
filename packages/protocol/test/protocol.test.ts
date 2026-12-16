import { describe, expect, it } from "vitest";
import {
  ActionSchema,
  DeviceActionSchema,
  keysAllowedInSecureField,
  MAX_HOLD_KEY_MS,
  chooseMode,
  describeAction,
  ModelCapabilitiesSchema,
  normalizeKey,
  parseKeyCombo,
  supportedModes,
  UnknownKeyError,
} from "../src/index.ts";

describe("keys", () => {
  it("normalizes vendor vocabularies to canonical names", () => {
    expect(normalizeKey("Return")).toBe("enter");
    expect(normalizeKey("KP_Enter")).toBe("enter");
    expect(normalizeKey("ENTER")).toBe("enter");
    expect(normalizeKey("BackSpace")).toBe("backspace");
    expect(normalizeKey("super")).toBe("cmd");
    expect(normalizeKey("META")).toBe("cmd");
    expect(normalizeKey("Control")).toBe("ctrl");
    expect(normalizeKey("ArrowLeft")).toBe("left");
    expect(normalizeKey("Page_Down")).toBe("pagedown");
    expect(normalizeKey("F12")).toBe("f12");
    expect(normalizeKey("A")).toBe("a");
    expect(normalizeKey("KeyS")).toBe("s");
    expect(normalizeKey("minus")).toBe("-");
  });

  it("parses combos from strings and arrays", () => {
    expect(parseKeyCombo("ctrl+shift+t")).toEqual(["ctrl", "shift", "t"]);
    expect(parseKeyCombo("cmd+Return")).toEqual(["cmd", "enter"]);
    expect(parseKeyCombo(["CTRL", "C"])).toEqual(["ctrl", "c"]);
    expect(parseKeyCombo("+")).toEqual(["+"]);
    expect(parseKeyCombo("ctrl++")).toEqual(["ctrl", "+"]);
  });

  it("rejects unknown names", () => {
    expect(() => normalizeKey("Hyperdrive")).toThrow(UnknownKeyError);
  });
});

describe("actions", () => {
  it("applies defaults", () => {
    const a = ActionSchema.parse({ type: "click", target: { kind: "point", x: 1, y: 2, space: "image-pixels" } });
    expect(a).toMatchObject({ button: "left", count: 1, modifiers: [] });
    expect(describeAction(a)).toBe("left click (1,2 image-pixels)");
  });

  it("rejects malformed actions", () => {
    expect(() => ActionSchema.parse({ type: "click", count: 9 })).toThrow();
    expect(() => ActionSchema.parse({ type: "teleport" })).toThrow();
  });
});

describe("capabilities and modes", () => {
  const base = {
    ref: "x:y",
    provider: "x",
    model: "y",
    adapter: "openai-compatible" as const,
  };

  it("picks the best mode and downgrades with a reason", () => {
    const vision = ModelCapabilitiesSchema.parse({ ...base, inputModalities: ["text", "image"], actionInterfaces: ["function-calling"] });
    expect(supportedModes(vision)).toEqual(["vision", "text"]);
    expect(chooseMode(vision).mode).toBe("vision");
    const down = chooseMode(vision, "native");
    expect(down).toMatchObject({ mode: "vision", downgradedFrom: "native" });
    expect(down.reason).toContain("native");
  });

  it("text-only models need an accessibility tree", () => {
    const text = ModelCapabilitiesSchema.parse({ ...base, inputModalities: ["text"], actionInterfaces: ["json-in-text"] });
    expect(chooseMode(text).mode).toBe("text");
    expect(() => chooseMode(text, "auto", { deviceHasAx: false })).toThrow(/accessibility/);
  });

  it("native computer-use tools rank first", () => {
    const native = ModelCapabilitiesSchema.parse({
      ...base,
      adapter: "anthropic",
      inputModalities: ["text", "image"],
      actionInterfaces: ["anthropic-computer-toolset"],
    });
    expect(chooseMode(native).mode).toBe("native");
  });
});

describe("keyboard safety helpers (review findings 6 and 7)", () => {
  it("only navigation keys may reach a password field", () => {
    expect(keysAllowedInSecureField(["tab"])).toBe(true);
    expect(keysAllowedInSecureField(["shift", "tab"])).toBe(true);
    expect(keysAllowedInSecureField(["enter"])).toBe(true);
    expect(keysAllowedInSecureField(["a"])).toBe(false);
    expect(keysAllowedInSecureField(["shift", "a"])).toBe(false);
    expect(keysAllowedInSecureField(["cmd", "v"])).toBe(false);
    expect(keysAllowedInSecureField(["space"])).toBe(false);
  });
  it("caps hold_key at a few seconds", () => {
    expect(MAX_HOLD_KEY_MS).toBeLessThanOrEqual(5_000);
    expect(ActionSchema.safeParse({ type: "hold_key", keys: ["shift"], durationMs: MAX_HOLD_KEY_MS }).success).toBe(true);
    expect(ActionSchema.safeParse({ type: "hold_key", keys: ["shift"], durationMs: MAX_HOLD_KEY_MS + 1 }).success).toBe(false);
    expect(DeviceActionSchema.safeParse({ type: "hold_key", keys: ["shift"], durationMs: 300_000 }).success).toBe(false);
  });
});
