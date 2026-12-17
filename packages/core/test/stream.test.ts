import { describe, expect, it } from "vitest";
import { chooseMode, type SessionEvent } from "@jumpmaster/protocol";
import { GeminiLivePilot, live, ModelRegistry, observeOptionsFor, pilotSlot, RecordedLive } from "@jumpmaster/providers";
import { autoApprove, PolicyEngine, Session } from "../src/index.ts";
import { mailDesktop } from "./helpers.ts";

/** Spec items 8 and 11: streaming driving (mode E) with Gemini Live, replayed. */
const reg = new ModelRegistry();
const caps = reg.resolve("gemini:gemini-3.8-live");

function streamSession(rec: RecordedLive, extra: { fps?: number } = {}) {
  const { dev, sent } = mailDesktop();
  const events: SessionEvent[] = [];
  const speech: string[] = [];
  const frames: string[] = [];
  const slot = pilotSlot({ capabilities: caps, mode: "stream", reasoning: "default", apiKey: "k", environment: "test desktop" });
  const session = new Session({
    device: dev,
    pilots: [{ ...slot, create: () => new GeminiLivePilot({ capabilities: caps, mode: "stream", reasoning: "default", apiKey: "k", environment: "test desktop" }, { connect: rec.connect }) }],
    drivingMode: "stream",
    policy: new PolicyEngine(),
    confirmer: autoApprove,
    observe: observeOptionsFor(caps, "stream"),
    settle: { quietMs: 1, timeoutMs: 10 },
    stream: extra.fps ? { fps: extra.fps } : undefined,
    onEvent: (e) => events.push(e),
    onSpeech: (d) => speech.push(d),
    onObservation: (_o, purpose) => frames.push(purpose),
  });
  return { session, events, speech, frames, dev, sent };
}

describe("streaming mode (E)", () => {
  it("is chosen only when asked for, and only for live models", () => {
    expect(() => chooseMode(caps, "auto")).toThrow(); // a live model has no turn-based mode
    expect(chooseMode(caps, "stream").mode).toBe("stream");
    expect(chooseMode(caps, "auto", { allowStream: true }).mode).toBe("stream");
    const flash = reg.resolve("gemini:gemini-3.8-flash");
    expect(chooseMode(flash, "stream").mode).toBe("native");
    expect(observeOptionsFor(caps, "stream")).toMatchObject({ frame: true, format: "jpeg", accessibility: true });
  });

  it("drives a task over one live connection: frame, text, tool calls, tool responses", async () => {
    const rec = new RecordedLive([
      [live.handle("h1"), live.say("Typing the address."), live.audio("UklGRg"), live.call("c1", "type_text", { element: "to", text: "ana@example.com" }), live.usage(1200, 30)],
      [live.say("Saving the draft."), live.call("c2", "click", { element: "save", expect: "Save Draft" })],
      [live.call("c3", "done", { success: true, summary: "Draft saved." }), live.end()],
    ]);
    const { session, events, speech } = streamSession(rec);
    const out = await session.run("address the draft to ana@example.com and save it");
    expect(out.status).toBe("success");
    expect(out.summary).toContain("Draft saved");
    // One connection for the whole task, closed at the end.
    expect(rec.connects).toHaveLength(1);
    expect(rec.closed).toBe(1);
    const cfg = rec.connects[0]!.config;
    expect(cfg.responseModalities).toEqual(["AUDIO"]);
    expect(cfg.sessionResumption).toEqual({});
    const names = (cfg.tools as { functionDeclarations: { name: string; behavior?: string }[] }[])[0]!.functionDeclarations;
    expect(names.map((f) => f.name)).toContain("click");
    expect(names.every((f) => f.behavior === "BLOCKING")).toBe(true);
    // The first turn: a frame, then the task with the element list.
    expect(Object.keys(rec.sent[0]!)).toEqual(["realtime"]);
    expect((rec.sent[0] as { realtime: { video?: { mimeType: string } } }).realtime.video).toBeDefined();
    const task = (rec.sent[1] as { realtime: { text: string } }).realtime.text;
    expect(task).toMatch(/^Task: address the draft/);
    expect(task).toContain("[to] textfield");
    // Later turns: the frame after the action, then the tool response carrying the screen.
    const tools = rec.sent.filter((s): s is { tool: { functionResponses: { id: string; response: Record<string, unknown> }[] } } => "tool" in s);
    // `done` ends the run; nothing is sent back for it.
    expect(tools.map((t) => t.tool.functionResponses[0]!.id)).toEqual(["c1", "c2"]);
    expect(tools[0]!.tool.functionResponses[0]!.response.output).toBe("OK");
    expect(String(tools[0]!.tool.functionResponses[0]!.response.screen)).toContain("[save] button");
    // Narration from the transcription, audio to the app, usage counted, first output timed.
    expect(events.filter((e) => e.type === "model_text").map((e) => (e as { text: string }).text)).toEqual(["Typing the address.", "Saving the draft."]);
    expect(speech).toEqual(["UklGRg"]);
    expect(out.usage.inputTokens).toBe(1200);
    const t = events.find((e) => e.type === "step_timing") as SessionEvent & { firstTokenAt?: number };
    expect(t.firstTokenAt).toBeDefined();
  });

  it("reports a refused action back on the same connection", async () => {
    const rec = new RecordedLive([
      [live.call("c1", "type_text", { element: "pw", text: "hunter2" })],
      [live.call("c2", "done", { success: false, summary: "Needs the user." })],
    ]);
    const { session } = streamSession(rec);
    const out = await session.run("log in");
    expect(out.status).toBe("failure");
    const tool = rec.sent.find((s) => "tool" in s) as { tool: { functionResponses: { response: Record<string, unknown> }[] } };
    expect(String(tool.tool.functionResponses[0]!.response.error)).toMatch(/password|secure/i);
  });

  it("reconnects with the resumption handle after the server says it will go away", async () => {
    const rec = new RecordedLive([
      [live.handle("h7"), live.goAway(), live.call("c1", "click", { element: "subject" })],
      [live.call("c2", "done", { success: true, summary: "ok" })],
    ]);
    const { session } = streamSession(rec);
    await session.run("click the subject");
    expect(rec.connects).toHaveLength(2);
    expect(rec.connects[1]!.config.sessionResumption).toEqual({ handle: "h7" });
  });

  it("fails the turn when the socket closes mid-turn, so the core can fall back", async () => {
    const rec = new RecordedLive([[live.say("working")]], 5);
    const { session, events } = streamSession(rec);
    setTimeout(() => rec.drop("deadline exceeded"), 40);
    const out = await session.run("do something");
    expect(out.status).toBe("error");
    expect(out.summary).toMatch(/closed: deadline exceeded/);
    expect(events.some((e) => e.type === "model_text")).toBe(true);
  });

  it("pushes changed frames between turns while the model works", async () => {
    // A slow reply leaves time for the pump.
    const rec = new RecordedLive([[live.call("c1", "click", { element: "subject" })], [live.call("c2", "done", { success: true, summary: "ok" })]], 450);
    const { session, frames } = streamSession(rec, { fps: 10 });
    await session.run("click the subject");
    expect(frames.filter((f) => f === "stream").length).toBeGreaterThan(2);
  });

  /** Fifth review S5: what the model was still saying when the core dropped a turn stays out of the next one. */
  describe("a dropped reply", () => {
    async function pilotAndScreen(rec: RecordedLive) {
      const { dev } = mailDesktop();
      const pilot = new GeminiLivePilot({ capabilities: caps, mode: "stream", reasoning: "default", apiKey: "k", environment: "test desktop" }, { connect: rec.connect });
      const observation = await dev.observe(observeOptionsFor(caps, "stream"));
      return { pilot, observation };
    }
    async function drain(gen: AsyncGenerator<import("@jumpmaster/protocol").PilotEvent>) {
      const out: import("@jumpmaster/protocol").PilotEvent[] = [];
      for await (const e of gen) out.push(e);
      return out;
    }

    it("its late tool call is refused and its words are dropped", async () => {
      const rec = new RecordedLive(
        [
          [live.say("Clicking save."), live.call("c_old", "click", { element: "save" })],
          [live.say("Using the subject field."), live.call("c1", "done", { success: true, summary: "ok" })],
        ],
        40,
      );
      const { pilot, observation } = await pilotAndScreen(rec);
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 10);
      expect(await drain(pilot.turn({ instruction: "save the draft", observation, results: [] }, ac.signal))).toEqual([]);
      const second = await drain(pilot.turn({ instruction: "no, use the subject field", observation, results: [] }));
      const texts = second.filter((e) => e.type === "text").map((e) => (e as { text: string }).text);
      expect(texts).toEqual(["Using the subject field."]);
      const actions = second.filter((e) => e.type === "action").map((e) => (e as { callId: string }).callId);
      expect(actions).toEqual(["c1"]);
      // The old call got an answer at once, so a BLOCKING model is not left waiting for it.
      const refused = rec.sent.find((s) => "tool" in s) as { tool: { functionResponses: { id: string; response: { error?: string } }[] } };
      expect(refused.tool.functionResponses[0]).toMatchObject({ id: "c_old", response: { error: expect.stringContaining("interrupted") } });
      await pilot.close();
    });

    it("its turnComplete does not end the next turn", async () => {
      const rec = new RecordedLive([[live.say("Old words."), live.end()], [live.call("c1", "done", { success: true, summary: "ok" })]], 20);
      const { pilot, observation } = await pilotAndScreen(rec);
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 5);
      await drain(pilot.turn({ instruction: "save", observation, results: [] }, ac.signal));
      await new Promise((r) => setTimeout(r, 60)); // the old reply arrives between turns
      const second = await drain(pilot.turn({ instruction: "stop, do this instead", observation, results: [] }));
      expect(second.filter((e) => e.type === "text")).toEqual([]);
      expect(second.find((e) => e.type === "action")).toMatchObject({ callId: "c1" });
      expect(second.at(-1)).toEqual({ type: "turn_end", reason: "tool_calls" });
      await pilot.close();
    });

    it("a model that goes silent ends the turn with an error", async () => {
      const rec = new RecordedLive([[live.say("Thinking…")]], 5);
      const { dev } = mailDesktop();
      const pilot = new GeminiLivePilot(
        { capabilities: caps, mode: "stream", reasoning: "default", apiKey: "k", environment: "test desktop" },
        { connect: rec.connect, replyTimeoutMs: 80 },
      );
      const observation = await dev.observe(observeOptionsFor(caps, "stream"));
      await expect(drain(pilot.turn({ instruction: "save", observation, results: [] }))).rejects.toThrow(/no reply/);
      await pilot.close();
    });
  });
});
