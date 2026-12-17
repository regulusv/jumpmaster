import OpenAI from "openai";
import type { CoordinateSpace, Pilot, PilotEvent, PilotOptions, TurnInput } from "@jumpmaster/protocol";
import {
  CanonicalParseError,
  canonicalTools,
  extractJsonActions,
  jsonInTextInstructions,
  parseCanonicalCall,
} from "./shared/canonical-tools.ts";
import { environmentLine, renderElements, screenHeader, systemPrompt } from "./shared/prompt.ts";

/**
 * OpenAI-compatible adapter (driving modes C and D): Chat Completions with function calling,
 * falling back to JSON in the reply text. Covers DeepSeek, Qwen, Doubao, Kimi, GLM, OpenRouter,
 * Ollama, LM Studio, vLLM — anything that speaks /chat/completions.
 *
 * Mode C (vision): screenshot (optionally with numbered marks) + element list; targets are points
 * in the model's coordinate space or element ids. Mode D (text): element list only; targets are ids.
 * Only the latest screenshot stays in history (these models allow history rewrites).
 */

type ChatMsg = Record<string, unknown> & { role: string };

export class OpenAICompatiblePilot implements Pilot {
  readonly ref: string;
  readonly mode: "vision" | "text";
  #client: OpenAI;
  #opts: PilotOptions;
  #messages: ChatMsg[] = [];
  #pending: string[] = [];
  #useTools: boolean;
  #space: CoordinateSpace;
  #turn = 0;

  constructor(opts: PilotOptions) {
    if (opts.mode !== "vision" && opts.mode !== "text") throw new Error(`openai-compatible adapter drives in vision or text mode, not ${opts.mode}`);
    this.#opts = opts;
    this.ref = opts.capabilities.ref;
    this.mode = opts.mode;
    this.#useTools = opts.capabilities.actionInterfaces[0] === "function-calling";
    this.#space = opts.mode === "text" ? "screen-points" : opts.capabilities.coordinateSpace;
    this.#client = new OpenAI({
      apiKey: opts.apiKey ?? "not-needed",
      baseURL: opts.baseUrl ?? opts.capabilities.baseUrl,
      fetch: opts.fetch,
      maxRetries: 2,
    });
  }

  historyLength(): number {
    return this.#messages.length;
  }

  get messages(): readonly ChatMsg[] {
    return this.#messages;
  }

  #observationContent(input: TurnInput, lead: string): unknown[] | string {
    const obs = input.observation;
    const list = renderElements(obs, this.#space, this.mode === "text" ? 300 : 120);
    const text = [lead, screenHeader(obs), list ? `Elements:\n${list}` : "No accessibility elements available."].filter(Boolean).join("\n\n");
    if (this.mode === "text" || !obs.frame) return text;
    return [
      { type: "text", text },
      { type: "image_url", image_url: { url: `data:${obs.frame.mime};base64,${obs.frame.data}` } },
    ];
  }

  /** Replace earlier screenshots with a placeholder to bound token use. */
  #dropOldImages(): void {
    for (const m of this.#messages) {
      if (m.role !== "user" || !Array.isArray(m.content)) continue;
      m.content = (m.content as Record<string, unknown>[]).map((c) => (c.type === "image_url" ? { type: "text", text: "[earlier screenshot removed]" } : c));
    }
  }

  async *turn(input: TurnInput, signal?: AbortSignal): AsyncGenerator<PilotEvent> {
    const caps = this.#opts.capabilities;
    this.#turn++;
    if (this.#messages.length === 0) {
      const sys = systemPrompt({
        mode: this.mode,
        environment: this.#opts.environment ?? environmentLine(input.observation),
        extra: [this.#useTools ? "" : jsonInTextInstructions(this.mode), this.#opts.systemPrompt ?? ""].filter(Boolean).join("\n\n"),
        space: this.#space,
        fastLoop: this.#opts.fastLoop,
      });
      this.#messages.push({ role: "system", content: sys });
    }
    // Results for the previous turn's calls.
    const byId = new Map(input.results.map((r) => [r.callId, r]));
    const resultLines: string[] = [];
    for (const id of this.#pending) {
      const r = byId.get(id);
      const text = !r ? "not executed (interrupted)" : r.halted ? "not executed: an earlier action failed" : r.ok ? r.text || "OK" : `failed: ${r.text}`;
      if (this.#useTools) this.#messages.push({ role: "tool", tool_call_id: id, content: text });
      else resultLines.push(`${id}: ${text}`);
    }
    this.#pending = [];
    this.#dropOldImages();
    const lead = [
      input.instruction ? (this.#messages.length <= 1 ? `Task: ${input.instruction}` : `New instruction from the user: ${input.instruction}`) : "",
      resultLines.length ? `Results:\n${resultLines.join("\n")}` : "",
      input.note ?? "",
      "Current screen:",
    ]
      .filter(Boolean)
      .join("\n\n");
    this.#messages.push({ role: "user", content: this.#observationContent(input, lead) });

    const level = caps.reasoning?.levels[this.#opts.reasoning];
    const streamUsage = caps.options.streamUsage !== false;
    const req: Record<string, unknown> = {
      model: caps.model,
      messages: this.#messages,
      stream: true,
      ...(streamUsage ? { stream_options: { include_usage: true } } : {}),
      ...(this.#opts.maxOutputTokens ? { max_tokens: this.#opts.maxOutputTokens } : {}),
      ...(level && caps.reasoning?.param === "reasoning_effort" ? { reasoning_effort: level } : {}),
    };
    if (this.#useTools) {
      req.tools = canonicalTools(this.mode).map((t) => ({ type: "function", function: t }));
      req.tool_choice = "auto";
    }
    const stream = (await this.#client.chat.completions.create(req as never, { signal })) as unknown as AsyncIterable<Record<string, any>>;

    let text = "";
    let finish: string | undefined;
    const calls: { id: string; name: string; args: string }[] = [];
    let emitted = 0;
    let seq = 0;
    const self = this;
    function* emitReady(upTo: number): Generator<PilotEvent> {
      while (emitted < upTo) {
        const c = calls[emitted++]!;
        let args: unknown;
        try {
          args = c.args ? JSON.parse(c.args) : {};
        } catch {
          yield { type: "invalid", callId: c.id, message: `arguments for ${c.name} were not valid JSON` };
          continue;
        }
        try {
          for (const action of parseCanonicalCall(c.name, args, self.#space)) yield { type: "action", callId: c.id, seq: seq++, action };
        } catch (e) {
          yield { type: "invalid", callId: c.id, message: e instanceof CanonicalParseError || e instanceof Error ? e.message : String(e) };
        }
      }
    }

    let usage: Record<string, any> | undefined;
    let first = false;
    for await (const chunk of stream) {
      if (chunk.usage) usage = chunk.usage;
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finish = choice.finish_reason;
      const d = choice.delta ?? {};
      if (!first && ((typeof d.content === "string" && d.content) || d.tool_calls?.length || d.reasoning_content)) {
        first = true;
        yield { type: "first_token" };
      }
      if (typeof d.content === "string") text += d.content;
      for (const tc of d.tool_calls ?? []) {
        const idx = typeof tc.index === "number" ? tc.index : calls.length;
        if (!calls[idx]) {
          // A new call starts: the previous ones are complete and can run now (streamed execution).
          yield* emitReady(idx);
          calls[idx] = { id: tc.id ?? `call_${this.#turn}_${idx}`, name: "", args: "" };
        }
        if (tc.id) calls[idx]!.id = tc.id;
        if (tc.function?.name) calls[idx]!.name += tc.function.name;
        if (tc.function?.arguments) calls[idx]!.args += tc.function.arguments;
      }
    }
    yield* emitReady(calls.length);

    if (this.#useTools) {
      const msg: ChatMsg = { role: "assistant", content: text || null };
      if (calls.length) msg.tool_calls = calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.args || "{}" } }));
      this.#messages.push(msg);
      this.#pending = calls.map((c) => c.id);
      if (text.trim()) yield { type: "text", text };
    } else {
      this.#messages.push({ role: "assistant", content: text });
      const found = extractJsonActions(text);
      found.forEach((f, i) => calls.push({ id: `a${this.#turn}_${i}`, name: f.name, args: JSON.stringify(f.args) }));
      this.#pending = calls.map((c) => c.id);
      const prose = text.replace(/```[\s\S]*?```/g, "").trim();
      if (prose) yield { type: "text", text: prose };
      yield* emitReady(calls.length);
    }

    if (usage) {
      const cached = Number(usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? 0);
      yield {
        type: "usage",
        usage: { inputTokens: Number(usage.prompt_tokens ?? 0) - cached, outputTokens: Number(usage.completion_tokens ?? 0), cacheReadTokens: cached },
      };
    }
    if (finish === "content_filter") {
      yield { type: "refusal", message: "blocked by the provider's content filter" };
      yield { type: "turn_end", reason: "refusal" };
      return;
    }
    // A JSON-in-text model that wrote no action is asked once more instead of ending the task.
    if (!this.#useTools && calls.length === 0 && text.trim()) {
      yield { type: "invalid", message: "no JSON action found in the reply" };
    }
    yield { type: "turn_end", reason: calls.length ? "tool_calls" : finish === "length" ? "max_tokens" : "end_turn" };
  }
}
