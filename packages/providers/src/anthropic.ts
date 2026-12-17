import Anthropic from "@anthropic-ai/sdk";
import {
  ActionSchema,
  MAX_HOLD_KEY_MS,
  parseKeyCombo,
  type Action,
  type CallResult,
  type Frame,
  type Modifier,
  type Pilot,
  type PilotEvent,
  type PilotOptions,
  type TurnInput,
} from "@jumpmaster/protocol";
import { environmentLine, systemPrompt } from "./shared/prompt.ts";

/**
 * Anthropic adapter (driving mode B): Messages API with the `computer_toolset_20260801` toolset.
 *
 * Vendor rules handled here:
 * - The toolset entry has no name and no display size; calls are tool_use blocks named after the
 *   member (left_click, type, ...) with toolset_name "computer". Several per turn; run in order.
 * - Every tool_result echoes toolset_name "computer". Every tool_use gets a result.
 * - After a failure, later calls get is_error with the exact text below.
 * - Coordinates are pixels of the screenshots we return; screenshots must already fit the limits.
 * - History is append-only (preserved thinking): assistant content is replayed unchanged and old
 *   screenshots are never pruned client-side.
 * - stop_reason "refusal" is surfaced so the core can switch to a fallback model.
 */

export const HALTED_TEXT = "Not executed: an earlier computer action in this turn failed.";
const TOOLSET = "computer";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

type Block = Record<string, unknown> & { type: string };
type Msg = { role: "user" | "assistant"; content: Block[] | string };

function imageBlock(f: Frame): Block {
  return { type: "image", source: { type: "base64", media_type: f.mime, data: f.data } };
}

function modifiersFrom(text: unknown): Modifier[] {
  if (typeof text !== "string" || !text.trim()) return [];
  return parseKeyCombo(text).filter((k): k is Modifier => ["cmd", "ctrl", "alt", "shift", "fn"].includes(k));
}

function pt(v: unknown): { x: number; y: number } | undefined {
  return Array.isArray(v) && v.length >= 2 && typeof v[0] === "number" && typeof v[1] === "number" ? { x: v[0], y: v[1] } : undefined;
}

/** Map one toolset member call to canonical actions. Exported for conformance tests. */
export function mapComputerMember(name: string, input: Record<string, unknown>): Action[] {
  const at = pt(input.coordinate);
  const target = at ? { kind: "point" as const, x: at.x, y: at.y, space: "image-pixels" as const } : undefined;
  // `text` holds modifier keys only for pointer members; for type/key it is the payload.
  const mods = () => modifiersFrom(input.text);
  switch (name) {
    case "screenshot":
      return [{ type: "screenshot" }];
    case "zoom": {
      const r = input.region;
      if (!Array.isArray(r) || r.length !== 4) throw new Error("zoom needs region [x0, y0, x1, y1]");
      return [ActionSchema.parse({ type: "zoom", region: { x0: r[0], y0: r[1], x1: r[2], y1: r[3], space: "image-pixels" } })];
    }
    case "left_click":
    case "right_click":
    case "middle_click":
    case "double_click":
    case "triple_click": {
      const button = name === "right_click" ? "right" : name === "middle_click" ? "middle" : "left";
      const count = name === "double_click" ? 2 : name === "triple_click" ? 3 : 1;
      return [ActionSchema.parse({ type: "click", target, button, count, modifiers: mods() })];
    }
    case "left_click_drag": {
      const from = pt(input.start_coordinate);
      if (!from || !at) throw new Error("left_click_drag needs start_coordinate and coordinate");
      return [
        ActionSchema.parse({
          type: "drag",
          from: { kind: "point", x: from.x, y: from.y, space: "image-pixels" },
          to: target,
          modifiers: mods(),
        }),
      ];
    }
    case "mouse_move":
      if (!target) throw new Error("mouse_move needs coordinate");
      return [ActionSchema.parse({ type: "move", target })];
    case "left_mouse_down":
      return [ActionSchema.parse({ type: "mouse_down", button: "left" })];
    case "left_mouse_up":
      return [ActionSchema.parse({ type: "mouse_up", button: "left" })];
    case "cursor_position":
      return [{ type: "cursor_position" }];
    case "scroll":
      return [
        ActionSchema.parse({
          type: "scroll",
          direction: input.scroll_direction,
          amount: Math.max(1, Math.min(100, Math.round(Number(input.scroll_amount ?? 3)))),
          target,
          modifiers: mods(),
        }),
      ];
    case "type":
      if (typeof input.text !== "string") throw new Error("type needs text");
      return [{ type: "type", text: input.text }];
    case "key":
      if (typeof input.text !== "string") throw new Error("key needs text");
      return [ActionSchema.parse({ type: "key", keys: parseKeyCombo(input.text), repeat: Number(input.repeat ?? 1) })];
    case "hold_key":
      if (typeof input.text !== "string") throw new Error("hold_key needs text");
      return [ActionSchema.parse({ type: "hold_key", keys: parseKeyCombo(input.text), durationMs: Math.min(MAX_HOLD_KEY_MS, Math.round(Number(input.duration ?? 1) * 1000)) })];
    case "wait":
      return [ActionSchema.parse({ type: "wait", ms: Math.round(Number(input.duration ?? 1) * 1000) })];
    default:
      throw new Error(`unknown computer toolset member "${name}"`);
  }
}

export class AnthropicPilot implements Pilot {
  readonly ref: string;
  readonly mode = "native" as const;
  #client: Anthropic;
  #opts: PilotOptions;
  #messages: Msg[] = [];
  /** tool_use ids of the last committed assistant turn that still need results. */
  #pending: string[] = [];
  #system: string | undefined;

  constructor(opts: PilotOptions) {
    this.#opts = opts;
    this.ref = opts.capabilities.ref;
    this.#client = new Anthropic({
      apiKey: opts.apiKey ?? null,
      baseURL: opts.baseUrl ?? opts.capabilities.baseUrl ?? null,
      fetch: opts.fetch,
      maxRetries: 2,
    } as ConstructorParameters<typeof Anthropic>[0]);
  }

  historyLength(): number {
    return this.#messages.length;
  }

  /** Build the next user message. Exported shape is checked by conformance tests via lastRequest. */
  #userContent(input: TurnInput): Block[] {
    const content: Block[] = [];
    const byId = new Map(input.results.map((r) => [r.callId, r]));
    const frame = input.observation.frame;
    if (this.#pending.length > 0) {
      let failed = false;
      this.#pending.forEach((id, i) => {
        const r: CallResult | undefined = byId.get(id);
        const last = i === this.#pending.length - 1;
        const block: Block = { type: "tool_result", tool_use_id: id, toolset_name: TOOLSET };
        if (!r || r.halted || (failed && !r.ok)) {
          block.is_error = true;
          block.content = HALTED_TEXT;
        } else if (!r.ok) {
          failed = true;
          block.is_error = true;
          block.content = [{ type: "text", text: r.text || "failed" }];
        } else {
          const parts: Block[] = [];
          if (r.image) parts.push(imageBlock(r.image));
          else parts.push({ type: "text", text: r.text || "OK" });
          block.content = parts;
        }
        // The batch may not end with a screenshot: attach the fresh screen to the last result.
        if (last && frame && !(r?.image && r.ok)) {
          const c = Array.isArray(block.content) ? (block.content as Block[]) : [{ type: "text", text: String(block.content) }];
          block.content = [...c, imageBlock(frame)];
        }
        content.push(block);
      });
      this.#pending = [];
    } else if (frame) {
      content.push(imageBlock(frame));
    }
    const text = [input.instruction ? (this.#messages.length === 0 ? input.instruction : `New instruction from the user: ${input.instruction}`) : "", input.note ?? ""]
      .filter(Boolean)
      .join("\n\n");
    if (text) {
      // Instruction first on the opening turn, after the results otherwise.
      if (this.#messages.length === 0) content.unshift({ type: "text", text });
      else content.push({ type: "text", text });
    }
    if (content.length === 0) content.push({ type: "text", text: "Continue." });
    return content;
  }

  async *turn(input: TurnInput, signal?: AbortSignal): AsyncGenerator<PilotEvent> {
    const caps = this.#opts.capabilities;
    this.#system ??= systemPrompt({
      mode: "native",
      environment: this.#opts.environment ?? environmentLine(input.observation),
      extra: this.#opts.systemPrompt,
      fastLoop: this.#opts.fastLoop,
    });
    this.#messages.push({ role: "user", content: this.#userContent(input) });

    const effort = caps.reasoning?.levels[this.#opts.reasoning];
    const params: Record<string, unknown> = {
      model: caps.model,
      max_tokens: this.#opts.maxOutputTokens ?? 16000,
      system: this.#system,
      tools: [{ type: "computer_toolset_20260801" }],
      messages: this.#messages,
      cache_control: { type: "ephemeral" },
      ...(effort ? { output_config: { effort } } : {}),
    };
    const useFallbacks = caps.options.serverFallbacks === true;
    const stream = useFallbacks
      ? this.#client.beta.messages.stream({ ...params, betas: [FALLBACK_BETA], fallbacks: "default" } as never, { signal })
      : this.#client.messages.stream(params as never, { signal });

    const blocks = new Map<number, { type: string; id?: string; name?: string; toolset?: string | null; json: string; text: string }>();
    let seq = 0;
    let first = false;
    for await (const ev of stream as AsyncIterable<Record<string, any>>) {
      if (!first && (ev.type === "content_block_start" || ev.type === "content_block_delta")) {
        first = true;
        yield { type: "first_token" };
      }
      if (ev.type === "content_block_start") {
        const b = ev.content_block;
        blocks.set(ev.index, { type: b.type, id: b.id, name: b.name, toolset: b.toolset_name, json: "", text: b.type === "text" ? (b.text ?? "") : "" });
      } else if (ev.type === "content_block_delta") {
        const b = blocks.get(ev.index);
        if (!b) continue;
        if (ev.delta.type === "input_json_delta") b.json += ev.delta.partial_json;
        else if (ev.delta.type === "text_delta") b.text += ev.delta.text;
      } else if (ev.type === "content_block_stop") {
        const b = blocks.get(ev.index);
        if (!b) continue;
        if (b.type === "text" && b.text.trim()) yield { type: "text", text: b.text };
        if (b.type === "tool_use" && b.id) {
          let parsed: Record<string, unknown> = {};
          try {
            parsed = b.json ? JSON.parse(b.json) : {};
          } catch {
            yield { type: "invalid", callId: b.id, message: "tool input was not valid JSON" };
            continue;
          }
          if (b.toolset !== TOOLSET) {
            yield { type: "invalid", callId: b.id, message: `unexpected tool ${b.name}` };
            continue;
          }
          try {
            for (const action of mapComputerMember(b.name ?? "", parsed)) yield { type: "action", callId: b.id, seq: seq++, action };
          } catch (e) {
            yield { type: "invalid", callId: b.id, message: e instanceof Error ? e.message : String(e) };
          }
        }
      }
    }
    const final = (await (stream as { finalMessage(): Promise<Record<string, any>> }).finalMessage()) as {
      content: Block[];
      stop_reason: string | null;
      stop_details?: { category?: string; explanation?: string } | null;
      usage: Record<string, number | null | undefined>;
      model?: string;
    };
    // Commit only complete turns; content is replayed unchanged (thinking blocks included).
    this.#messages.push({ role: "assistant", content: final.content });
    this.#pending = final.content.filter((b) => b.type === "tool_use").map((b) => String(b.id));
    const u = final.usage;
    yield {
      type: "usage",
      usage: {
        inputTokens: Number(u.input_tokens ?? 0),
        outputTokens: Number(u.output_tokens ?? 0),
        cacheReadTokens: Number(u.cache_read_input_tokens ?? 0),
        cacheWriteTokens: Number(u.cache_creation_input_tokens ?? 0),
      },
      // With server-side fallbacks the response names the model that actually answered.
      model: final.model,
    };
    if (final.stop_reason === "refusal") {
      yield { type: "refusal", message: final.stop_details?.explanation ?? "the model declined", category: final.stop_details?.category };
      yield { type: "turn_end", reason: "refusal" };
      return;
    }
    yield {
      type: "turn_end",
      reason: final.stop_reason === "tool_use" ? "tool_calls" : final.stop_reason === "max_tokens" ? "max_tokens" : "end_turn",
    };
  }

  /** For conformance tests and debugging: the conversation as it would be sent next. */
  get messages(): readonly Msg[] {
    return this.#messages;
  }
}
