import { describe, expect, it } from "vitest";
import type { Pilot, PilotEvent, TurnInput } from "@jumpmaster/protocol";
import { AnthropicPilot, createPilot, GeminiPilot, HALTED_TEXT, ModelRegistry, OpenAICompatiblePilot, OpenAIPilot } from "../src/index.ts";
import { observation, PNG_B64, replayFetch, sse } from "./replay.ts";

const reg = new ModelRegistry();

async function collect(p: Pilot, input: TurnInput): Promise<PilotEvent[]> {
  const out: PilotEvent[] = [];
  for await (const e of p.turn(input)) out.push(e);
  return out;
}
const actions = (evs: PilotEvent[]) => evs.filter((e): e is Extract<PilotEvent, { type: "action" }> => e.type === "action");

/* ------------------------------------------------------------------------------------------------ */

function anthropicToolUse(index: number, id: string, name: string, input: unknown) {
  const json = JSON.stringify(input);
  const mid = Math.floor(json.length / 2);
  return [
    { event: "content_block_start", data: { type: "content_block_start", index, content_block: { type: "tool_use", id, name, input: {}, toolset_name: "computer", caller: { type: "direct" } } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: json.slice(0, mid) } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: json.slice(mid) } } },
    { event: "content_block_stop", data: { type: "content_block_stop", index } },
  ];
}

function anthropicMessage(blocks: object[], stop: string, extra: object = {}) {
  return sse([
    {
      event: "message_start",
      data: {
        type: "message_start",
        message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1500, output_tokens: 1, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 } },
      },
    },
    ...(blocks as { event: string; data: unknown }[]),
    { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null, ...extra }, usage: { output_tokens: 120 } } },
    { event: "message_stop", data: { type: "message_stop" } },
  ]);
}

describe("anthropic adapter (computer_toolset_20260801)", () => {
  const caps = reg.resolve("anthropic:claude-opus-5-5");

  it("maps a streamed batch, then answers every call with toolset_name and halts after a failure", async () => {
    const { fetch, requests } = replayFetch([
      anthropicMessage(
        [
          { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
          { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Filling the form." } } },
          { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
          ...anthropicToolUse(1, "toolu_A", "left_click", { coordinate: [640, 400], text: "shift" }),
          ...anthropicToolUse(2, "toolu_B", "type", { text: "Ada" }),
          ...anthropicToolUse(3, "toolu_C", "key", { text: "ctrl+s" }),
        ],
        "tool_use",
      ),
      anthropicMessage(
        [
          { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
          { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Done." } } },
          { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
        ],
        "end_turn",
      ),
    ]);
    const p = new AnthropicPilot({ capabilities: caps, mode: "native", reasoning: "default", apiKey: "k", fetch });
    const t1 = await collect(p, { instruction: "Type Ada and save", observation: observation(), results: [] });
    // The first stream event is reported once, for latency segments; then the text.
    expect(t1[0]).toEqual({ type: "first_token" });
    expect(t1.filter((e) => e.type === "first_token")).toHaveLength(1);
    expect(t1[1]).toEqual({ type: "text", text: "Filling the form." });
    const a = actions(t1);
    expect(a.map((x) => x.callId)).toEqual(["toolu_A", "toolu_B", "toolu_C"]);
    expect(a[0]!.action).toMatchObject({ type: "click", target: { kind: "point", x: 640, y: 400, space: "image-pixels" }, modifiers: ["shift"] });
    expect(a[2]!.action).toMatchObject({ type: "key", keys: ["ctrl", "s"] });
    expect(t1.find((e) => e.type === "usage")).toMatchObject({ usage: { inputTokens: 1500, outputTokens: 120, cacheReadTokens: 1000 } });
    expect(t1.at(-1)).toEqual({ type: "turn_end", reason: "tool_calls" });

    const r1 = requests[0]!.body;
    expect(r1.tools).toEqual([{ type: "computer_toolset_20260801" }]);
    expect(r1.output_config).toEqual({ effort: "medium" });
    expect(r1.thinking).toBeUndefined();
    expect(r1.messages[0].content[0]).toEqual({ type: "text", text: "Type Ada and save" });
    expect(r1.messages[0].content[1].type).toBe("image");
    expect(requests[0]!.headers["anthropic-beta"]).toContain("server-side-fallback-2026-07-01");
    expect(r1.fallbacks).toBe("default");

    const t2 = await collect(p, {
      observation: observation(),
      results: [
        { callId: "toolu_A", ok: true, text: "OK" },
        { callId: "toolu_B", ok: false, text: "Refused by the computer (secure_field): password" },
        { callId: "toolu_C", ok: false, halted: true, text: "Not executed" },
      ],
    });
    expect(t2.at(-1)).toEqual({ type: "turn_end", reason: "end_turn" });
    const r2 = requests[1]!.body;
    // Assistant content replayed unchanged, including toolset_name on tool_use blocks.
    expect(r2.messages[1].role).toBe("assistant");
    expect(r2.messages[1].content.filter((b: any) => b.type === "tool_use").every((b: any) => b.toolset_name === "computer")).toBe(true);
    const results = r2.messages[2].content;
    expect(results.map((b: any) => b.tool_use_id)).toEqual(["toolu_A", "toolu_B", "toolu_C"]);
    expect(results.every((b: any) => b.toolset_name === "computer")).toBe(true);
    expect(results[0]).toMatchObject({ content: [{ type: "text", text: "OK" }] });
    expect(results[1]).toMatchObject({ is_error: true });
    expect(results[2].is_error).toBe(true);
    // Exact text required by the API for calls after a failure (plus the fresh screenshot on the last result).
    expect(results[2].content[0]).toEqual({ type: "text", text: HALTED_TEXT });
    expect(results[2].content[1].type).toBe("image");
  });

  it("answers screenshot and zoom with images and maps every member", async () => {
    const { fetch, requests } = replayFetch([
      anthropicMessage(
        [
          ...anthropicToolUse(0, "t1", "screenshot", {}),
          ...anthropicToolUse(1, "t2", "zoom", { region: [0, 0, 100, 50] }),
          ...anthropicToolUse(2, "t3", "left_click_drag", { start_coordinate: [1, 2], coordinate: [3, 4] }),
          ...anthropicToolUse(3, "t4", "scroll", { scroll_direction: "down", scroll_amount: 5, coordinate: [10, 10] }),
          ...anthropicToolUse(4, "t5", "hold_key", { text: "shift", duration: 0.5 }),
          ...anthropicToolUse(5, "t6", "wait", { duration: 2 }),
          ...anthropicToolUse(6, "t7", "triple_click", { coordinate: [5, 5] }),
          ...anthropicToolUse(7, "t8", "cursor_position", {}),
          ...anthropicToolUse(8, "t9", "teleport", {}),
        ],
        "tool_use",
      ),
      anthropicMessage([], "end_turn"),
    ]);
    const p = new AnthropicPilot({ capabilities: caps, mode: "native", reasoning: "fast", apiKey: "k", fetch });
    const t1 = await collect(p, { instruction: "x", observation: observation(), results: [] });
    const a = actions(t1).map((e) => e.action);
    expect(a.map((x) => x.type)).toEqual(["screenshot", "zoom", "drag", "scroll", "hold_key", "wait", "click", "cursor_position"]);
    expect(a[3]).toMatchObject({ direction: "down", amount: 5 });
    expect(a[4]).toMatchObject({ durationMs: 500 });
    expect(a[6]).toMatchObject({ count: 3 });
    expect(t1.find((e) => e.type === "invalid")).toMatchObject({ callId: "t9" });
    expect(requests[0]!.body.output_config).toEqual({ effort: "low" });
    const frame = observation().frame!;
    await collect(p, {
      observation: observation(),
      results: ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9"].map((id) => ({
        callId: id,
        ok: id !== "t9",
        text: id === "t8" ? "X=1, Y=2" : id === "t9" ? "unknown member" : "OK",
        image: id === "t1" || id === "t2" ? frame : undefined,
      })),
    });
    const res = requests[1]!.body.messages[2].content;
    expect(res[0].content[0].type).toBe("image");
    expect(res[1].content[0].type).toBe("image");
    expect(res[7].content[0]).toEqual({ type: "text", text: "X=1, Y=2" });
  });

  it("surfaces refusals so the core can fall back", async () => {
    const { fetch } = replayFetch([anthropicMessage([], "refusal", { stop_details: { type: "refusal", category: "cyber", explanation: "declined" } })]);
    const p = new AnthropicPilot({ capabilities: reg.resolve("anthropic:claude-haiku-5-5"), mode: "native", reasoning: "default", apiKey: "k", fetch });
    const evs = await collect(p, { instruction: "x", observation: observation(), results: [] });
    expect(evs.some((e) => e.type === "refusal")).toBe(true);
    expect(evs.at(-1)).toEqual({ type: "turn_end", reason: "refusal" });
  });
});

/* ------------------------------------------------------------------------------------------------ */

function openaiResponse(output: any[], usage = { input_tokens: 2000, output_tokens: 50, input_tokens_details: { cached_tokens: 500 } }) {
  return sse([
    ...output.map((item, i) => ({ event: "response.output_item.done", data: { type: "response.output_item.done", output_index: i, item, sequence_number: i } })),
    { event: "response.completed", data: { type: "response.completed", sequence_number: 99, response: { id: "resp_1", object: "response", status: "completed", output, usage } } },
  ]);
}

describe("openai adapter (Responses API computer tool)", () => {
  const caps = reg.resolve("openai:gpt-6.2-sol");

  it("expands batched actions, routes safety checks, and acknowledges them after approval", async () => {
    const call = {
      type: "computer_call",
      id: "cu_1",
      call_id: "call_1",
      status: "completed",
      actions: [
        { type: "click", button: "left", x: 100, y: 200, keys: ["SHIFT"] },
        { type: "type", text: "hello" },
        { type: "keypress", keys: ["CTRL", "S"] },
        { type: "scroll", x: 10, y: 10, scroll_x: 0, scroll_y: 300 },
        { type: "drag", path: [{ x: 1, y: 1 }, { x: 5, y: 5 }, { x: 9, y: 9 }] },
        { type: "double_click", x: 3, y: 4, keys: null },
      ],
      pending_safety_checks: [{ id: "sc_1", code: "malicious_instructions", message: "Screen text asks to send money" }],
    };
    const { fetch, requests } = replayFetch([
      openaiResponse([{ type: "reasoning", id: "rs_1", summary: [], encrypted_content: "enc" }, call]),
      openaiResponse([{ type: "message", id: "m1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "All done", annotations: [] }] }]),
    ]);
    const p = new OpenAIPilot({ capabilities: caps, mode: "native", reasoning: "thorough", apiKey: "k", fetch });
    const t1 = await collect(p, { instruction: "do it", observation: observation(), results: [] });
    // Latency segments: one first_token, before any action.
    expect(t1.filter((e) => e.type === "first_token")).toHaveLength(1);
    expect(t1.findIndex((e) => e.type === "first_token")).toBeLessThan(Math.max(0, t1.findIndex((e) => e.type === "action")));
    const a = actions(t1);
    expect(a.map((x) => x.action.type)).toEqual(["click", "type", "key", "scroll", "drag", "click"]);
    expect(a.every((x) => x.callId === "call_1")).toBe(true);
    expect(a[0]!.action).toMatchObject({ modifiers: ["shift"], target: { x: 100, y: 200, space: "image-pixels" } });
    expect(a[2]!.action).toMatchObject({ keys: ["ctrl", "s"] });
    expect(a[3]!.action).toMatchObject({ direction: "down", amount: 3 });
    expect(a[4]!.action).toMatchObject({ from: { x: 1 }, to: { x: 9 } });
    expect(a[0]!.safety).toMatchObject({ kind: "require_confirmation", message: "Screen text asks to send money" });
    expect(t1.find((e) => e.type === "usage")).toMatchObject({ usage: { inputTokens: 1500, cacheReadTokens: 500, outputTokens: 50 } });

    const r1 = requests[0]!.body;
    expect(r1.tools).toEqual([{ type: "computer" }]);
    expect(r1.store).toBe(false);
    expect(r1.reasoning).toEqual({ effort: "high" });
    expect(r1.input[0].content[1]).toMatchObject({ type: "input_image" });

    const t2 = await collect(p, { observation: observation(), results: [{ callId: "call_1", ok: true, text: "OK", acknowledgedSafety: true }] });
    expect(t2.find((e) => e.type === "text")).toEqual({ type: "text", text: "All done" });
    expect(t2.at(-1)).toEqual({ type: "turn_end", reason: "end_turn" });
    const input2 = requests[1]!.body.input;
    const out = input2.find((i: any) => i.type === "computer_call_output");
    expect(out.call_id).toBe("call_1");
    expect(out.output).toEqual({ type: "computer_screenshot", image_url: `data:image/png;base64,${PNG_B64}` });
    expect(out.acknowledged_safety_checks).toEqual([{ id: "sc_1", code: "malicious_instructions", message: "Screen text asks to send money" }]);
    // Reasoning items are replayed so the model keeps its chain across stateless requests.
    expect(input2.some((i: any) => i.type === "reasoning" && i.encrypted_content === "enc")).toBe(true);
  });

  it("reports failures in text because computer_call_output has no error field", async () => {
    const call = { type: "computer_call", id: "cu", call_id: "c9", status: "completed", action: { type: "click", button: "left", x: 1, y: 1 }, pending_safety_checks: [] };
    const { fetch, requests } = replayFetch([openaiResponse([call]), openaiResponse([])]);
    const p = new OpenAIPilot({ capabilities: caps, mode: "native", reasoning: "default", apiKey: "k", fetch });
    await collect(p, { instruction: "x", observation: observation(), results: [] });
    await collect(p, { observation: observation(), results: [{ callId: "c9", ok: false, text: "expected Save but found Cancel" }] });
    const msg = requests[1]!.body.input.find((i: any) => i.type === "message" && i.role === "user" && JSON.stringify(i).includes("Action results"));
    expect(JSON.stringify(msg)).toContain("expected Save but found Cancel");
    expect(requests[1]!.body.input.find((i: any) => i.type === "computer_call_output").acknowledged_safety_checks).toBeUndefined();
  });
});

/* ------------------------------------------------------------------------------------------------ */

describe("gemini adapter (computer_use, desktop)", () => {
  const caps = reg.resolve("gemini:gemini-3.8-flash");

  it("maps normalized calls, routes safety_decision, replays model parts and acknowledges", async () => {
    const chunk1 = {
      candidates: [
        {
          content: {
            role: "model",
            parts: [
              { text: "Clicking the checkbox." },
              { functionCall: { id: "fc1", name: "click", args: { x: 500, y: 250, intent: "accept", safety_decision: { decision: "require_confirmation", explanation: "Must check check-box." } } }, thoughtSignature: "sig-1" },
            ],
          },
        },
      ],
    };
    const chunk2 = {
      candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "type", args: { text: "hi", press_enter: true, x: 100, y: 100 } } }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 3000, candidatesTokenCount: 40, thoughtsTokenCount: 60, cachedContentTokenCount: 1000 },
    };
    const { fetch, requests } = replayFetch([
      sse([{ data: chunk1 }, { data: chunk2 }]),
      sse([{ data: { candidates: [{ content: { role: "model", parts: [{ text: "Finished." }] }, finishReason: "STOP" }] } }]),
    ]);
    const p = new GeminiPilot({ capabilities: caps, mode: "native", reasoning: "default", apiKey: "k", fetch });
    const t1 = await collect(p, { instruction: "accept terms", observation: observation(), results: [] });
    // Latency segments: one first_token, before any action.
    expect(t1.filter((e) => e.type === "first_token")).toHaveLength(1);
    expect(t1.findIndex((e) => e.type === "first_token")).toBeLessThan(Math.max(0, t1.findIndex((e) => e.type === "action")));
    const a = actions(t1);
    expect(a[0]!.action).toMatchObject({ type: "click", target: { kind: "point", x: 500, y: 250, space: "normalized-1000" } });
    expect(a[0]!.safety).toMatchObject({ kind: "require_confirmation", message: "Must check check-box." });
    expect(a.slice(1).map((x) => x.action.type)).toEqual(["click", "type", "key"]);
    expect(a[3]!.action).toMatchObject({ keys: ["enter"] });
    expect(new Set(a.slice(1).map((x) => x.callId)).size).toBe(1);
    expect(t1.find((e) => e.type === "usage")).toMatchObject({ usage: { inputTokens: 2000, outputTokens: 100, cacheReadTokens: 1000 } });

    const body1 = JSON.stringify(requests[0]!.body);
    expect(body1).toContain("ENVIRONMENT_DESKTOP");
    expect(requests[0]!.url).toContain("gemini-3.8-flash:streamGenerateContent");

    const typeCall = a[1]!.callId;
    await collect(p, {
      observation: observation(),
      results: [
        { callId: "fc1", ok: true, text: "OK", acknowledgedSafety: true },
        { callId: typeCall, ok: true, text: "OK" },
      ],
    });
    const body2 = requests[1]!.body;
    const contents = body2.contents;
    expect(contents[1].role).toBe("model");
    expect(JSON.stringify(contents[1])).toContain("sig-1");
    const responses = contents[2].parts.map((p: any) => p.functionResponse);
    expect(responses[0]).toMatchObject({ id: "fc1", name: "click", response: { output: "OK", safety_acknowledgement: true } });
    expect(responses[1].name).toBe("type");
    expect(responses[1].parts[0].inlineData.mimeType).toBe("image/png");
  });

  it("retries a rate-limited request instead of failing the run", async () => {
    const saved = GeminiPilot.retry;
    GeminiPilot.retry = { attempts: 3, initialDelay: 0.01, maxDelay: 0.02 };
    try {
      const limited = () =>
        new Response(JSON.stringify({ error: { code: 429, message: "Resource has been exhausted (e.g. check quota).", status: "RESOURCE_EXHAUSTED" } }), {
          status: 429,
          headers: { "content-type": "application/json" },
        });
      const { fetch, requests } = replayFetch([
        limited,
        sse([{ data: { candidates: [{ content: { role: "model", parts: [{ text: "Done." }] }, finishReason: "STOP" }] } }]),
      ]);
      const p = new GeminiPilot({ capabilities: new ModelRegistry().resolve("gemini:gemini-3.8-flash"), mode: "native", reasoning: "default", apiKey: "k", fetch });
      const events = await collect(p, { instruction: "hi", observation: observation(), results: [] });
      expect(requests).toHaveLength(2);
      expect(events.at(-1)).toMatchObject({ type: "turn_end", reason: "end_turn" });
    } finally {
      GeminiPilot.retry = saved;
    }
  });

  it("accepts the earlier action names", async () => {
    const { mapGeminiCall } = await import("../src/gemini.ts");
    expect(mapGeminiCall("click_at", { x: 1, y: 2 })[0]).toMatchObject({ type: "click" });
    expect(mapGeminiCall("key_combination", { keys: "control+c" })[0]).toMatchObject({ keys: ["ctrl", "c"] });
    expect(mapGeminiCall("scroll_document", { direction: "up" })[0]).toMatchObject({ direction: "up", amount: 3 });
    expect(mapGeminiCall("hotkey", { keys: ["Meta", "v"] })[0]).toMatchObject({ keys: ["cmd", "v"] });
    expect(mapGeminiCall("default_agent_api:click_at", { x: 1, y: 2 })[0]).toMatchObject({ type: "click" });
    expect(() => mapGeminiCall("open_web_browser", {})).toThrow();
  });
});

/* ------------------------------------------------------------------------------------------------ */

function chatChunks(deltas: object[], usage?: object) {
  const events = deltas.map((d, i) => ({
    data: { id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta: d, finish_reason: i === deltas.length - 1 ? "tool_calls" : null }] },
  }));
  if (usage) events.push({ data: { id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: [], usage } as never });
  return sse(events, { done: true });
}

describe("openai-compatible adapter (vision and text modes)", () => {
  it("text mode: element-id tools, streamed per call, results as tool messages", async () => {
    const caps = reg.resolve("deepseek:deepseek-chat");
    const { fetch, requests } = replayFetch([
      chatChunks(
        [
          { role: "assistant", content: "" },
          { tool_calls: [{ index: 0, id: "call_a", type: "function", function: { name: "type_text", arguments: '{"text":"Ada",' } }] },
          { tool_calls: [{ index: 0, function: { arguments: '"element":"e1"}' } }] },
          { tool_calls: [{ index: 1, id: "call_b", type: "function", function: { name: "click", arguments: '{"element":"e2","expect":"Save"}' } }] },
        ],
        { prompt_tokens: 900, completion_tokens: 30, prompt_cache_hit_tokens: 400 },
      ),
      chatChunks([{ tool_calls: [{ index: 0, id: "call_c", type: "function", function: { name: "done", arguments: '{"success":true,"summary":"saved"}' } }] }]),
    ]);
    const p = createPilot({ capabilities: caps, mode: "text", reasoning: "default", apiKey: "k", fetch });
    expect(p).toBeInstanceOf(OpenAICompatiblePilot);
    const t1 = await collect(p, { instruction: "Enter Ada and save", observation: observation({ frame: undefined }), results: [] });
    // Latency segments: one first_token, before any action.
    expect(t1.filter((e) => e.type === "first_token")).toHaveLength(1);
    expect(t1.findIndex((e) => e.type === "first_token")).toBeLessThan(Math.max(0, t1.findIndex((e) => e.type === "action")));
    const a = actions(t1);
    expect(a.map((x) => x.action)).toMatchObject([
      { type: "type", text: "Ada", target: { kind: "element", id: "e1" } },
      { type: "click", target: { kind: "element", id: "e2" }, expect: "Save" },
    ]);
    expect(t1.find((e) => e.type === "usage")).toMatchObject({ usage: { inputTokens: 500, cacheReadTokens: 400 } });
    const r1 = requests[0]!.body;
    expect(r1.tools.map((t: any) => t.function.name)).toContain("press_keys");
    expect(JSON.stringify(r1.tools)).not.toContain('"x"'); // no coordinates in text mode
    expect(typeof r1.messages[1].content).toBe("string"); // no image in text mode
    expect(r1.messages[1].content).toContain('[e2] button "Save"');

    const t2 = await collect(p, { observation: observation({ frame: undefined }), results: [{ callId: "call_a", ok: true, text: "OK" }, { callId: "call_b", ok: false, text: "declined" }] });
    expect(actions(t2)[0]!.action).toMatchObject({ type: "done", summary: "saved" });
    const msgs = requests[1]!.body.messages;
    expect(msgs.filter((m: any) => m.role === "tool").map((m: any) => [m.tool_call_id, m.content])).toEqual([
      ["call_a", "OK"],
      ["call_b", "failed: declined"],
    ]);
  });

  it("vision mode with JSON in text: parses actions and keeps only the latest screenshot", async () => {
    const caps = reg.resolve("ollama:qwen3-vl:8b");
    const { fetch, requests } = replayFetch([
      chatChunks([{ content: 'I will click Save.\n```json\n{"actions":[{"action":"click","x":40,"y":50,"expect":"Save"}]}\n```' }]),
      chatChunks([{ content: '```json\n{"action":"done","success":true,"summary":"ok"}\n```' }]),
    ]);
    const p = createPilot({ capabilities: caps, mode: "vision", reasoning: "default", fetch });
    const t1 = await collect(p, { instruction: "save", observation: observation(), results: [] });
    expect(actions(t1)[0]!.action).toMatchObject({ type: "click", target: { kind: "point", x: 40, y: 50, space: "image-pixels" }, expect: "Save" });
    expect(t1.find((e) => e.type === "text")).toEqual({ type: "text", text: "I will click Save." });
    expect(requests[0]!.body.tools).toBeUndefined();
    expect(requests[0]!.body.stream_options).toBeUndefined(); // ollama entry disables usage streaming
    await collect(p, { observation: observation(), results: [{ callId: "a1_0", ok: true, text: "OK" }] });
    const msgs = requests[1]!.body.messages;
    const images = JSON.stringify(msgs).match(/"type":"image_url"/g) ?? [];
    expect(images.length).toBe(1);
    expect(JSON.stringify(msgs)).toContain("[earlier screenshot removed]");
  });
});

describe("registry", () => {
  it("resolves unknown models of a known provider by inheriting its endpoint", () => {
    const r = new ModelRegistry();
    const m = r.resolve("deepseek:deepseek-v4");
    expect(m.baseUrl).toBe("https://api.deepseek.com/v1");
    expect(m.status).toBe("unverified");
  });

  it("applies user overrides from config", () => {
    const r = new ModelRegistry();
    const m = r.applyUserEntry("myllm:vl-7b", {
      adapter: "openai-compatible",
      base_url: "http://localhost:8000/v1",
      input_modalities: ["text", "image"],
      action_interfaces: ["json-in-text"],
      coordinate_space: "normalized-1000",
    });
    expect(m).toMatchObject({ baseUrl: "http://localhost:8000/v1", coordinateSpace: "normalized-1000", status: "user" });
  });

  it("refuses to route Claude through a compatibility shim", () => {
    expect(() => createPilot({ capabilities: reg.resolve("anthropic:claude-opus-5-5"), mode: "vision", reasoning: "default" })).toThrow(/native/);
  });
});
