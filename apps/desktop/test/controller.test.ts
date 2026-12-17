import { describe, expect, it } from "vitest";
import { autoApprove, parseConfig } from "@jumpmaster/core";
import { FakeDevice } from "@jumpmaster/device";
import type { SessionEvent } from "@jumpmaster/protocol";
import { GeminiTranscriber, TRANSCRIBE_PROMPT } from "@jumpmaster/providers";
import { AppController, type AppState, type ViewFrame, type ViewMarker } from "../src/main/controller.ts";
import { demoDevice, demoDrive, demoTranscriber } from "../src/main/demo.ts";

function demoApp(delayMs = 20) {
  const states: AppState[] = [];
  const frames: ViewFrame[] = [];
  const markers: ViewMarker[] = [];
  const speech: string[] = [];
  const events: SessionEvent[] = [];
  const dev = demoDevice() as FakeDevice;
  const app = new AppController({
    config: parseConfig(""),
    deviceKind: "fake",
    confirmer: autoApprove,
    demo: true,
    openDevice: async () => dev,
    drive: demoDrive(delayMs),
    transcriber: demoTranscriber,
    hooks: {
      onState: (s) => states.push(s),
      onFrame: (f) => frames.push(f),
      onMarker: (m) => markers.push(m),
      onSpeech: (d) => speech.push(d),
      onEvent: (e) => events.push(e),
    },
  });
  return { app, dev, states, frames, markers, speech, events };
}

describe("desktop app controller", () => {
  it("starts on the streaming model by default, with a turn-based fallback", async () => {
    const { app, frames } = demoApp();
    await app.init();
    expect(app.state.status).toBe("idle");
    expect(app.state.model).toMatchObject({ ref: "gemini:gemini-3.8-live", mode: "stream", streaming: true });
    expect(app.state.fallback).toEqual(["gemini:gemini-3.8-flash"]);
    // A first frame for the live view before anything runs.
    expect(frames.length).toBe(1);
    expect(frames[0]!.region.width).toBe(1280);
  });

  it("runs a typed instruction end to end: activity, narration, markers, live frames", async () => {
    const { app, dev, frames, markers, states } = demoApp(150);
    await app.init();
    app.submit("write a shopping list note and save it");
    expect(app.state.status).toBe("running");
    const out = await app.settled();
    expect(out?.status).toBe("success");
    expect(app.state.status).toBe("idle");
    expect(app.state.lastOutcome?.summary).toContain("shopping list");
    const kinds = app.state.log.map((l) => l.kind);
    expect(kinds[0]).toBe("you");
    expect(kinds).toContain("action");
    expect(kinds.at(-1)).toBe("done");
    expect(app.state.log.filter((l) => l.kind === "model").map((l) => l.text)).toContain("Saving the note.");
    // The model's subtitle was shown while it worked.
    expect(states.some((s) => s.subtitle === "Now the items.")).toBe(true);
    // Markers where the actions landed, in screen points (the Save button's centre).
    expect(markers.some((m) => m.label === "click" && Math.abs(m.x - 1000) < 2 && Math.abs(m.y - 657) < 2)).toBe(true);
    // The live view kept getting frames during the run.
    expect(frames.length).toBeGreaterThan(3);
    expect(dev.get("title")?.value).toBe("Shopping list");
  });

  it("sends a message typed during a run to the running session instead of starting another", async () => {
    const { app, events } = demoApp(200);
    await app.init();
    app.submit("write a note");
    await new Promise((r) => setTimeout(r, 100));
    app.submit("call it Groceries instead");
    await app.settled();
    expect(events.filter((e) => e.type === "session_start")).toHaveLength(1);
    expect(events.some((e) => e.type === "user_message" && e.text === "call it Groceries instead")).toBe(true);
  });

  it("stops a run when asked", async () => {
    const { app } = demoApp(300);
    await app.init();
    app.submit("write a note");
    await new Promise((r) => setTimeout(r, 100));
    app.stop();
    const out = await app.settled();
    expect(out?.status).toBe("stopped");
    expect(app.state.status).toBe("idle");
  });

  it("pauses when the user takes over and says so", async () => {
    const { app, dev } = demoApp(250);
    await app.init();
    app.submit("write a note");
    await new Promise((r) => setTimeout(r, 120));
    dev.simulateHumanInput();
    await app.settled();
    expect(app.state.log.some((l) => l.text.startsWith("You took over"))).toBe(true);
  });

  it("turns a push-to-talk clip into an instruction", async () => {
    const { app } = demoApp();
    await app.init();
    const text = await app.transcribe({ data: "UklGRg==", mime: "audio/wav" });
    expect(text).toBe("Write a shopping list note and save it");
    expect(app.state.log[0]).toMatchObject({ kind: "you", text });
    await app.settled();
  });

  it("explains a missing API key instead of failing on the first instruction", async () => {
    const prev = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const app = new AppController({ config: parseConfig(""), deviceKind: "fake", confirmer: autoApprove, openDevice: async () => demoDevice(), hooks: { onState: () => {} } });
      await app.init();
      expect(app.state.status).toBe("error");
      expect(app.state.problem).toMatch(/GEMINI_API_KEY/);
      app.submit("anything");
      expect(app.running).toBe(false);
    } finally {
      if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
    }
  });

  it("refuses the real desktop without the stop switch", async () => {
    const dev = demoDevice();
    const hello = dev.hello.bind(dev);
    dev.hello = async () => {
      const h = await hello();
      return { ...h, capabilities: { ...h.capabilities, emergencyStop: false } };
    };
    const app = new AppController({ config: parseConfig(""), deviceKind: "macos", confirmer: autoApprove, openDevice: async () => dev, hooks: { onState: () => {} } });
    await app.init();
    expect(app.state.status).toBe("error");
    expect(app.state.problem).toMatch(/Input Monitoring/);
  });
});

describe("speech to text", () => {
  it("sends the clip inline with the transcription prompt", async () => {
    const reqs: unknown[] = [];
    const t = new GeminiTranscriber({ apiKey: "k", generate: async (req) => (reqs.push(req), { text: "  open safari \n" }) });
    expect(await t.transcribe({ data: "AAA", mime: "audio/wav" })).toBe("open safari");
    expect(JSON.stringify(reqs[0])).toContain(TRANSCRIBE_PROMPT.slice(0, 30));
    expect(JSON.stringify(reqs[0])).toContain('"mimeType":"audio/wav"');
  });

  it("after an emergency stop, the next instruction clears it and runs (review S3)", async () => {
    const { app, dev } = demoApp(150);
    await app.init();
    app.submit("write a shopping list note and save it");
    await new Promise((r) => setTimeout(r, 120));
    dev.triggerEmergencyStop("double_escape");
    const first = await app.settled();
    expect(first?.status).toBe("estopped");
    expect(app.state.log.some((l) => l.text.includes("Emergency stop"))).toBe(true);
    app.submit("write a shopping list note and save it");
    const second = await app.settled();
    expect(second?.status).toBe("success");
    expect(app.state.log.some((l) => l.text.includes("Emergency stop cleared"))).toBe(true);
  });
});
