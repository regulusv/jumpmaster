import { describe, expect, it } from "vitest";
import { FAST_LOOP_DEFAULT_EDGE, ModelRegistry, observeOptionsFor, pilotSlot, systemPrompt } from "../src/index.ts";

/** Spec item 4: the fast loop's model-side settings. */
describe("fast loop: frames and prompt", () => {
  const reg = new ModelRegistry();
  const opus = reg.resolve("anthropic:claude-opus-5-5");

  it("uses the smallest frame the descriptor allows", () => {
    const normal = observeOptionsFor(opus, "native");
    const fast = observeOptionsFor(opus, "native", { fastLoop: true });
    expect(fast.maxLongEdge).toBeLessThanOrEqual(Math.min(normal.maxLongEdge!, FAST_LOOP_DEFAULT_EDGE));
    const small = observeOptionsFor({ ...opus, image: { ...opus.image, maxLongEdge: 1568, preferredLongEdge: 1280, minLongEdge: 768 } }, "vision", { fastLoop: true });
    expect(small.maxLongEdge).toBe(768);
    expect(observeOptionsFor(opus, "text", { fastLoop: true }).frame).toBe(false);
  });

  it("adds one fixed line to the system prompt, so the cached prefix stays the same every turn", () => {
    const a = systemPrompt({ mode: "native", environment: "macOS, 1440x900 screen", fastLoop: { maxActionsPerTurn: 3 } });
    const b = systemPrompt({ mode: "native", environment: "macOS, 1440x900 screen", fastLoop: { maxActionsPerTurn: 3 } });
    expect(a).toBe(b);
    expect(a).toMatch(/at most 3 actions/);
    expect(systemPrompt({ mode: "native", environment: "macOS, 1440x900 screen" })).not.toMatch(/Fast loop/);
  });

  it("knows which pilots may skip an unchanged frame", () => {
    expect(pilotSlot({ capabilities: opus, mode: "native", reasoning: "default", apiKey: "x" }).framesOptional).toBe(true);
    expect(pilotSlot({ capabilities: opus, mode: "vision", reasoning: "default", apiKey: "x" }).framesOptional).toBe(true);
    // Gemini's and OpenAI's native computer-use replies carry a screenshot every time.
    const gemini = reg.resolve("gemini:gemini-3.8-flash");
    expect(pilotSlot({ capabilities: gemini, mode: "native", reasoning: "default", apiKey: "x" }).framesOptional).toBe(false);
    expect(pilotSlot({ capabilities: gemini, mode: "vision", reasoning: "default", apiKey: "x" }).framesOptional).toBe(true);
  });
});
