import OpenAI from "openai";
import {
  ActionSchema,
  parseKeyCombo,
  type Action,
  type Frame,
  type Modifier,
  type Pilot,
  type PilotEvent,
  type PilotOptions,
  type TurnInput,
  type VendorSafetySignal,
} from "@jumpmaster/protocol";
import { environmentLine, systemPrompt } from "./shared/prompt.ts";

/**
 * OpenAI adapter (driving mode B): Responses API with the GA `computer` tool.
 *
 * - A `computer_call` carries one `action` or a batch in `actions`; each call is answered with one
 *   `computer_call_output` holding a screenshot.
 * - `pending_safety_checks` go through the core's confirmation flow; approved checks are echoed
 *   back as `acknowledged_safety_checks`.
 * - store: false and the history is kept here (append-only), so screenshots are not retained by the
 *   vendor beyond what its API policy requires for a stateless request.
 * - Failures have no field on computer_call_output; they are reported in a text message.
 */

type Item = Record<string, unknown> & { type: string };

function dataUrl(f: Frame): string {
  return `data:${f.mime};base64,${f.data}`;
}

const MODS: Record<string, Modifier> = { shift: "shift", ctrl: "ctrl", control: "ctrl", alt: "alt", option: "alt", meta: "cmd", cmd: "cmd", super: "cmd", command: "cmd" };

function mods(keys: unknown): Modifier[] {
  if (!Array.isArray(keys)) return [];
  return keys.map((k) => MODS[String(k).toLowerCase()]).filter((m): m is Modifier => !!m);
}

/** Map one Responses API computer action to canonical actions. Exported for conformance tests. */
export function mapOpenAIAction(a: Record<string, unknown>): Action[] {
  const p = (x: unknown, y: unknown) => ({ kind: "point" as const, x: Number(x), y: Number(y), space: "image-pixels" as const });
  switch (a.type) {
    case "click": {
      const b = String(a.button ?? "left");
      if (b === "back") return [ActionSchema.parse({ type: "key", keys: ["cmd", "["] })];
      if (b === "forward") return [ActionSchema.parse({ type: "key", keys: ["cmd", "]"] })];
      return [ActionSchema.parse({ type: "click", target: p(a.x, a.y), button: b === "wheel" ? "middle" : b, modifiers: mods(a.keys) })];
    }
    case "double_click":
      return [ActionSchema.parse({ type: "click", target: p(a.x, a.y), count: 2, modifiers: mods(a.keys) })];
    case "drag": {
      const path = Array.isArray(a.path) ? (a.path as { x: number; y: number }[]) : [];
      if (path.length < 2) throw new Error("drag needs a path with at least two points");
      const s = path[0]!;
      const e = path[path.length - 1]!;
      return [ActionSchema.parse({ type: "drag", from: p(s.x, s.y), to: p(e.x, e.y), modifiers: mods(a.keys) })];
    }
    case "keypress": {
      const keys = Array.isArray(a.keys) ? (a.keys as string[]) : [];
      if (keys.length === 0) throw new Error("keypress needs keys");
      return [ActionSchema.parse({ type: "key", keys: parseKeyCombo(keys) })];
    }
    case "move":
      return [ActionSchema.parse({ type: "move", target: p(a.x, a.y) })];
    case "screenshot":
      return [{ type: "screenshot" }];
    case "scroll": {
      const out: Action[] = [];
      const sx = Number(a.scroll_x ?? 0);
      const sy = Number(a.scroll_y ?? 0);
      const amt = (v: number) => Math.max(1, Math.min(100, Math.round(Math.abs(v) / 100)));
      if (sy) out.push(ActionSchema.parse({ type: "scroll", target: p(a.x, a.y), direction: sy > 0 ? "down" : "up", amount: amt(sy), modifiers: mods(a.keys) }));
      if (sx) out.push(ActionSchema.parse({ type: "scroll", target: p(a.x, a.y), direction: sx > 0 ? "right" : "left", amount: amt(sx), modifiers: mods(a.keys) }));
      if (out.length === 0) out.push(ActionSchema.parse({ type: "move", target: p(a.x, a.y) }));
      return out;
    }
    case "type":
      return [{ type: "type", text: String(a.text ?? "") }];
    case "wait":
      return [ActionSchema.parse({ type: "wait", ms: 1500 })];
    default:
      throw new Error(`unknown computer action "${String(a.type)}"`);
  }
}

export class OpenAIPilot implements Pilot {
  readonly ref: string;
  readonly mode = "native" as const;
  #client: OpenAI;
  #opts: PilotOptions;
  #history: Item[] = [];
  #pending: { callId: string; checks: { id: string; code?: string | null; message?: string | null }[] }[] = [];
  #instructions: string | undefined;

  constructor(opts: PilotOptions) {
    this.#opts = opts;
    this.ref = opts.capabilities.ref;
    this.#client = new OpenAI({
      apiKey: opts.apiKey ?? "missing",
      baseURL: opts.baseUrl ?? opts.capabilities.baseUrl,
      fetch: opts.fetch,
      maxRetries: 2,
    });
  }

  historyLength(): number {
    return this.#history.length;
  }

  get history(): readonly Item[] {
    return this.#history;
  }

  #inputItems(input: TurnInput): Item[] {
    const items: Item[] = [];
    const frame = input.observation.frame;
    const byId = new Map(input.results.map((r) => [r.callId, r]));
    const problems: string[] = [];
    for (const p of this.#pending) {
      const r = byId.get(p.callId);
      const shot = r?.ok && r.image ? r.image : frame;
      if (!shot) throw new Error("the OpenAI computer tool needs a screenshot for every call");
      const item: Item = { type: "computer_call_output", call_id: p.callId, output: { type: "computer_screenshot", image_url: dataUrl(shot) } };
      if (r?.acknowledgedSafety !== undefined && p.checks.length) item.acknowledged_safety_checks = p.checks;
      items.push(item);
      if (!r) problems.push(`${p.callId}: not executed (interrupted)`);
      else if (r.halted) problems.push(`${p.callId}: not executed because an earlier action failed`);
      else if (!r.ok) problems.push(`${p.callId}: failed: ${r.text}`);
      else if (r.text && r.text !== "OK") problems.push(`${p.callId}: ${r.text}`);
    }
    const hadPending = this.#pending.length > 0;
    this.#pending = [];
    const text = [
      input.instruction ? (this.#history.length === 0 ? input.instruction : `New instruction from the user: ${input.instruction}`) : "",
      problems.length ? `Action results:\n${problems.join("\n")}` : "",
      input.note ?? "",
    ]
      .filter(Boolean)
      .join("\n\n");
    if (text || !hadPending) {
      const content: Item[] = [];
      if (text) content.push({ type: "input_text", text });
      if (!hadPending && frame) content.push({ type: "input_image", image_url: dataUrl(frame), detail: "original" });
      if (content.length === 0) content.push({ type: "input_text", text: "Continue." });
      items.push({ type: "message", role: "user", content });
    }
    return items;
  }

  async *turn(input: TurnInput, signal?: AbortSignal): AsyncGenerator<PilotEvent> {
    const caps = this.#opts.capabilities;
    this.#instructions ??= systemPrompt({
      mode: "native",
      environment: this.#opts.environment ?? environmentLine(input.observation),
      extra: this.#opts.systemPrompt,
      fastLoop: this.#opts.fastLoop,
    });
    this.#history.push(...this.#inputItems(input));
    const effort = caps.reasoning?.levels[this.#opts.reasoning];
    const stream = (await this.#client.responses.create(
      {
        model: caps.model,
        instructions: this.#instructions,
        input: this.#history,
        tools: [{ type: "computer" }],
        store: false,
        include: ["reasoning.encrypted_content"],
        truncation: "auto",
        stream: true,
        ...(effort ? { reasoning: { effort } } : {}),
        ...(this.#opts.maxOutputTokens ? { max_output_tokens: this.#opts.maxOutputTokens } : {}),
      } as never,
      { signal },
    )) as unknown as AsyncIterable<Record<string, any>>;

    let seq = 0;
    let final: Record<string, any> | undefined;
    let first = false;
    for await (const ev of stream) {
      // Any output event (item added or done, a text, reasoning or argument delta), not lifecycle events.
      if (!first && typeof ev.type === "string" && (/^response\.(output_|reasoning|content_part|function_call|computer_call)/.test(ev.type) || ev.type.endsWith(".delta"))) {
        first = true;
        yield { type: "first_token" };
      }
      if (ev.type === "response.output_item.done") {
        const item = ev.item as Record<string, any>;
        if (item.type === "computer_call") {
          const checks = (item.pending_safety_checks ?? []) as { id: string; code?: string; message?: string }[];
          const safety: VendorSafetySignal | undefined = checks.length
            ? { kind: "require_confirmation", message: checks.map((c) => c.message ?? c.code ?? c.id).join("; "), token: checks }
            : undefined;
          const raw = (Array.isArray(item.actions) && item.actions.length ? item.actions : item.action ? [item.action] : []) as Record<string, unknown>[];
          try {
            for (const a of raw)
              for (const action of mapOpenAIAction(a)) yield { type: "action", callId: item.call_id, seq: seq++, action, ...(safety ? { safety } : {}) };
          } catch (e) {
            yield { type: "invalid", callId: item.call_id, message: e instanceof Error ? e.message : String(e) };
          }
        } else if (item.type === "message") {
          for (const c of item.content ?? []) {
            if (c.type === "output_text" && c.text?.trim()) yield { type: "text", text: c.text };
            if (c.type === "refusal") yield { type: "refusal", message: c.refusal ?? "refused" };
          }
        }
      } else if (ev.type === "response.completed" || ev.type === "response.incomplete") {
        final = ev.response;
      } else if (ev.type === "response.failed" || ev.type === "error") {
        throw new Error(`OpenAI response failed: ${ev.response?.error?.message ?? ev.message ?? "unknown error"}`);
      }
    }
    if (!final) throw new Error("OpenAI stream ended without a completed response");
    const output = (final.output ?? []) as Item[];
    this.#history.push(...output.map(stripStatus));
    this.#pending = output
      .filter((i) => i.type === "computer_call")
      .map((i) => ({ callId: String(i.call_id), checks: (i.pending_safety_checks as never[]) ?? [] }));
    const u = final.usage ?? {};
    const cached = Number(u.input_tokens_details?.cached_tokens ?? 0);
    yield {
      type: "usage",
      usage: { inputTokens: Number(u.input_tokens ?? 0) - cached, outputTokens: Number(u.output_tokens ?? 0), cacheReadTokens: cached },
    };
    const refused = output.some((i) => i.type === "message" && (i.content as Item[] | undefined)?.some((c) => c.type === "refusal"));
    if (refused && this.#pending.length === 0) {
      yield { type: "turn_end", reason: "refusal" };
      return;
    }
    yield {
      type: "turn_end",
      reason: this.#pending.length ? "tool_calls" : final.status === "incomplete" ? "max_tokens" : "end_turn",
    };
  }
}

/** Output items can be replayed as input; drop server-only fields that input rejects. */
function stripStatus(i: Item): Item {
  if (i.type === "message" || i.type === "computer_call" || i.type === "reasoning") {
    const { status: _s, ...rest } = i;
    return rest as Item;
  }
  return i;
}
