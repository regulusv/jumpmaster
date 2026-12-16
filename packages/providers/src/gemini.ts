import { GoogleGenAI, type Content, type Part } from "@google/genai";
import {
  ActionSchema,
  parseKeyCombo,
  type Action,
  type Pilot,
  type PilotEvent,
  type PilotOptions,
  type TurnInput,
  type VendorSafetySignal,
} from "@jumpmaster/protocol";
import { environmentLine, systemPrompt } from "./shared/prompt.ts";

/**
 * Gemini adapter (driving mode B): generateContent with the computer_use tool in the desktop
 * environment. Coordinates are 0-999 on each axis of the screenshot.
 *
 * - `safety_decision` in a call's args goes through the core's confirmation flow; approved calls
 *   answer with `safety_acknowledgement: true`.
 * - Model content (with thought signatures) is replayed unchanged.
 * - Both the current action names (click, type, hotkey, ...) and the earlier ones
 *   (click_at, type_text_at, key_combination, ...) are accepted.
 */

const N = "normalized-1000" as const;

function pt(args: Record<string, unknown>, xk = "x", yk = "y") {
  const x = Number(args[xk]);
  const y = Number(args[yk]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
  return { kind: "point" as const, x, y, space: N };
}

/** Map one predefined computer-use function call to canonical actions. Exported for conformance tests. */
export function mapGeminiCall(rawName: string, args: Record<string, unknown>): Action[] {
  // Flash-Lite sometimes namespaces the call, e.g. "default_agent_api:type" (seen 2026-12-16).
  const name = rawName.slice(rawName.lastIndexOf(":") + 1);
  const target = pt(args);
  const click = (button: "left" | "right" | "middle", count: number) => {
    if (!target) throw new Error(`${name} needs x and y`);
    return [ActionSchema.parse({ type: "click", target, button, count })];
  };
  switch (name) {
    case "click":
    case "click_at":
      return click("left", 1);
    case "double_click":
      return click("left", 2);
    case "triple_click":
      return click("left", 3);
    case "right_click":
      return click("right", 1);
    case "middle_click":
      return click("middle", 1);
    case "mouse_down":
      return [ActionSchema.parse({ type: "mouse_down" })];
    case "mouse_up":
      return [ActionSchema.parse({ type: "mouse_up" })];
    case "move":
    case "hover_at":
      if (!target) throw new Error(`${name} needs x and y`);
      return [ActionSchema.parse({ type: "move", target })];
    case "type":
    case "type_text_at": {
      const out: Action[] = [];
      if (target) out.push(ActionSchema.parse({ type: "click", target }));
      if (args.clear_before_typing === true) {
        out.push(ActionSchema.parse({ type: "key", keys: ["cmd", "a"] }), ActionSchema.parse({ type: "key", keys: ["backspace"] }));
      }
      out.push(ActionSchema.parse({ type: "type", text: String(args.text ?? "") }));
      if (args.press_enter === true) out.push(ActionSchema.parse({ type: "key", keys: ["enter"] }));
      return out;
    }
    case "drag_and_drop": {
      const from = pt(args, "start_x", "start_y") ?? target;
      const to = pt(args, "end_x", "end_y") ?? pt(args, "destination_x", "destination_y");
      if (!from || !to) throw new Error("drag_and_drop needs start and end coordinates");
      return [ActionSchema.parse({ type: "drag", from, to })];
    }
    case "wait":
      return [ActionSchema.parse({ type: "wait", ms: Math.round(Number(args.seconds ?? 1) * 1000) })];
    case "wait_5_seconds":
      return [ActionSchema.parse({ type: "wait", ms: 5000 })];
    case "press_key":
    case "key_down":
      return [ActionSchema.parse({ type: "key", keys: parseKeyCombo(String(args.key ?? "")) })];
    case "key_up":
      return [];
    case "hotkey":
    case "key_combination": {
      const keys = args.keys;
      return [ActionSchema.parse({ type: "key", keys: parseKeyCombo(Array.isArray(keys) ? (keys as string[]) : String(keys ?? "")) })];
    }
    case "take_screenshot":
      return [{ type: "screenshot" }];
    case "scroll":
    case "scroll_at":
    case "scroll_document": {
      const px = Number(args.magnitude_in_pixels ?? args.magnitude ?? 300);
      return [
        ActionSchema.parse({
          type: "scroll",
          direction: String(args.direction ?? "down"),
          amount: Math.max(1, Math.min(100, Math.round(px / 100))),
          target,
        }),
      ];
    }
    case "navigate":
      return [ActionSchema.parse({ type: "open_url", url: String(args.url ?? "") })];
    case "go_back":
      return [ActionSchema.parse({ type: "key", keys: ["cmd", "["] })];
    case "go_forward":
      return [ActionSchema.parse({ type: "key", keys: ["cmd", "]"] })];
    case "open_app":
      return [ActionSchema.parse({ type: "open_app", name: String(args.app_name ?? args.name ?? "") })];
    default:
      throw new Error(`unknown computer-use function "${name}"`);
  }
}

export class GeminiPilot implements Pilot {
  /**
   * Retries for 408/429/5xx (the SDK does none unless asked). Free-tier keys hit per-minute
   * limits often; without this one 429 ends the run as a harness error. Waits 5, 10, 20, 40,
   * 60 s (about 2 min in all), which covers a per-minute window but not a used-up daily quota.
   * Tests may lower the delays.
   */
  static retry = { attempts: 6, initialDelay: 5, maxDelay: 60 };
  readonly ref: string;
  readonly mode = "native" as const;
  #ai: GoogleGenAI;
  #opts: PilotOptions;
  #contents: Content[] = [];
  #pending: { id?: string; callId: string; name: string }[] = [];
  #system: string | undefined;
  #turn = 0;

  constructor(opts: PilotOptions) {
    this.#opts = opts;
    this.ref = opts.capabilities.ref;
    const baseUrl = opts.baseUrl ?? opts.capabilities.baseUrl;
    this.#ai = new GoogleGenAI({
      apiKey: opts.apiKey ?? "missing",
      httpOptions: {
        ...(baseUrl ? { baseUrl } : {}),
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
        retryOptions: { ...GeminiPilot.retry },
      } as never,
    });
  }

  historyLength(): number {
    return this.#contents.length;
  }

  get contents(): readonly Content[] {
    return this.#contents;
  }

  #userParts(input: TurnInput): Part[] {
    const parts: Part[] = [];
    const frame = input.observation.frame;
    const byId = new Map(input.results.map((r) => [r.callId, r]));
    this.#pending.forEach((p, i) => {
      const r = byId.get(p.callId);
      const last = i === this.#pending.length - 1;
      const response: Record<string, unknown> = !r
        ? { error: "Not executed: interrupted." }
        : r.halted
          ? { error: "Not executed: an earlier action in this turn failed." }
          : !r.ok
            ? { error: r.text }
            : { output: r.text || "OK" };
      if (input.observation.location) response.url = input.observation.location;
      if (r?.acknowledgedSafety !== undefined) response.safety_acknowledgement = true;
      const shot = r?.ok && r.image ? r.image : last ? frame : undefined;
      parts.push({
        functionResponse: {
          ...(p.id ? { id: p.id } : {}),
          name: p.name,
          response,
          ...(shot ? { parts: [{ inlineData: { mimeType: shot.mime, data: shot.data } }] } : {}),
        },
      } as Part);
    });
    const hadPending = this.#pending.length > 0;
    this.#pending = [];
    const text = [
      input.instruction ? (this.#contents.length === 0 ? input.instruction : `New instruction from the user: ${input.instruction}`) : "",
      input.note ?? "",
    ]
      .filter(Boolean)
      .join("\n\n");
    if (text) parts.push({ text });
    if (!hadPending && frame) parts.push({ inlineData: { mimeType: frame.mime, data: frame.data } });
    if (parts.length === 0) parts.push({ text: "Continue." });
    return parts;
  }

  async *turn(input: TurnInput, signal?: AbortSignal): AsyncGenerator<PilotEvent> {
    const caps = this.#opts.capabilities;
    this.#turn++;
    this.#system ??= systemPrompt({
      mode: "native",
      environment: this.#opts.environment ?? environmentLine(input.observation),
      extra: this.#opts.systemPrompt,
      fastLoop: this.#opts.fastLoop,
    });
    this.#contents.push({ role: "user", parts: this.#userParts(input) });
    const level = caps.reasoning?.levels[this.#opts.reasoning];
    const stream = await this.#ai.models.generateContentStream({
      model: caps.model,
      contents: this.#contents,
      config: {
        systemInstruction: this.#system,
        tools: [{ computerUse: { environment: "ENVIRONMENT_DESKTOP" } } as never],
        ...(level ? { thinkingConfig: { thinkingLevel: level } as never } : {}),
        ...(this.#opts.maxOutputTokens ? { maxOutputTokens: this.#opts.maxOutputTokens } : {}),
        abortSignal: signal,
      },
    });

    const modelParts: Part[] = [];
    const calls: { id?: string; callId: string; name: string }[] = [];
    let usage: Record<string, number | undefined> | undefined;
    let finish: string | undefined;
    let blockReason: string | undefined;
    let seq = 0;
    let n = 0;
    let first = false;
    for await (const chunk of stream) {
      if (!first && chunk.candidates?.[0]?.content?.parts?.length) {
        first = true;
        yield { type: "first_token" };
      }
      if (chunk.usageMetadata) usage = chunk.usageMetadata as never;
      if (chunk.promptFeedback?.blockReason) blockReason = String(chunk.promptFeedback.blockReason);
      const cand = chunk.candidates?.[0];
      if (cand?.finishReason) finish = String(cand.finishReason);
      for (const part of cand?.content?.parts ?? []) {
        modelParts.push(part);
        if (part.text && !part.thought && part.text.trim()) yield { type: "text", text: part.text };
        const fc = part.functionCall;
        if (fc?.name) {
          const callId = fc.id ?? `${fc.name}-${this.#turn}-${n++}`;
          calls.push({ id: fc.id, callId, name: fc.name });
          const args = { ...(fc.args ?? {}) } as Record<string, unknown>;
          const sd = args.safety_decision as { decision?: string; explanation?: string } | undefined;
          delete args.safety_decision;
          const safety: VendorSafetySignal | undefined =
            sd && sd.decision && sd.decision !== "regular" && sd.decision !== "allowed"
              ? { kind: sd.decision === "blocked" ? "blocked" : "require_confirmation", message: sd.explanation ?? sd.decision }
              : undefined;
          try {
            const actions = mapGeminiCall(fc.name, args);
            if (actions.length === 0) yield { type: "action", callId, seq: seq++, action: { type: "wait", ms: 0, maxMs: 0 } };
            for (const action of actions) yield { type: "action", callId, seq: seq++, action, ...(safety ? { safety } : {}) };
          } catch (e) {
            yield { type: "invalid", callId, message: e instanceof Error ? e.message : String(e) };
          }
        }
      }
    }
    this.#contents.push({ role: "model", parts: modelParts });
    this.#pending = calls;
    if (usage) {
      const cached = Number(usage.cachedContentTokenCount ?? 0);
      yield {
        type: "usage",
        usage: {
          inputTokens: Number(usage.promptTokenCount ?? 0) - cached,
          outputTokens: Number(usage.candidatesTokenCount ?? 0) + Number(usage.thoughtsTokenCount ?? 0),
          cacheReadTokens: cached,
        },
      };
    }
    if (blockReason || finish === "SAFETY" || finish === "PROHIBITED_CONTENT" || finish === "BLOCKLIST") {
      yield { type: "refusal", message: `blocked by provider (${blockReason ?? finish})` };
      yield { type: "turn_end", reason: "refusal" };
      return;
    }
    yield { type: "turn_end", reason: calls.length ? "tool_calls" : finish === "MAX_TOKENS" ? "max_tokens" : "end_turn" };
  }
}
