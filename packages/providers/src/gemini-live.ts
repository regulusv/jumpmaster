import {
  Behavior,
  GoogleGenAI,
  Modality,
  type FunctionCall,
  type FunctionResponse,
  type LiveCallbacks,
  type LiveConnectConfig,
  type LiveSendRealtimeInputParameters,
  type LiveServerMessage,
} from "@google/genai";
import type { CoordinateSpace, Frame, Observation, Pilot, PilotEvent, PilotOptions, TurnInput } from "@jumpmaster/protocol";
import { CanonicalParseError, canonicalTools, parseCanonicalCall } from "./shared/canonical-tools.ts";
import { environmentLine, renderElements, screenHeader, systemPrompt } from "./shared/prompt.ts";

/**
 * Gemini Live adapter (driving mode E, streaming). One long WebSocket session per task:
 *
 * - The screen goes in as realtime video frames: the turn's observation, plus frames the session
 *   pushes between turns as the screen changes (pushFrame), at most `maxFps` a second.
 * - The task and notes go in as realtime text; the element list rides along so the model can
 *   target element ids, as in vision mode.
 * - Actions come back as calls to the canonical tools (the same ones vision mode uses), declared
 *   BLOCKING by default so the model waits for each result. Results go back as tool responses,
 *   right after the frame that shows what the action did.
 * - The model speaks (native audio models answer in AUDIO only). Its words come back as an output
 *   transcription, which becomes the narration text; the audio itself goes out as "speech" events.
 * - Session resumption is on: the server sends handles, and when it says it will go away (goAway)
 *   or the socket closes between turns, the next turn reconnects with the latest handle. A socket
 *   that closes in the middle of a turn ends that turn with an error, and the core switches to its
 *   fallback pilot. Context window compression (sliding window) keeps long sessions inside the
 *   context limit.
 *
 * Unverified (no API key here): model id, that BLOCKING is still honored, the usage numbers,
 * reconnecting with a handle, and the exact transcription behaviour. Tests replay recorded
 * server messages through a fake connection.
 */

/** The part of the SDK's live Session this adapter uses; tests inject a fake. */
export interface LiveConnection {
  sendRealtimeInput(p: LiveSendRealtimeInputParameters): void;
  sendToolResponse(p: { functionResponses: FunctionResponse[] }): void;
  close(): void;
}

export type LiveConnector = (args: { model: string; config: LiveConnectConfig; callbacks: LiveCallbacks }) => Promise<LiveConnection>;

export interface GeminiLiveOptions {
  /** Replaces the SDK's WebSocket (tests). */
  connect?: LiveConnector;
  /** A turn with no server message for this long ends with an error (the core falls back). Default 30 s. */
  replyTimeoutMs?: number;
}

type Item =
  | { kind: "message"; message: LiveServerMessage }
  | { kind: "closed"; reason: string }
  | { kind: "error"; message: string }
  | { kind: "timeout" };

export class GeminiLivePilot implements Pilot {
  readonly ref: string;
  readonly mode = "stream" as const;
  #opts: PilotOptions;
  #connect: LiveConnector;
  #space: CoordinateSpace;
  #conn: LiveConnection | undefined;
  #open = false;
  #goingAway = false;
  #handle: string | undefined;
  #queue: Item[] = [];
  #wake: (() => void) | undefined;
  /** Calls the model made that still need a response: id -> name. */
  #pending = new Map<string, string>();
  #task: string | undefined;
  #turns = 0;
  #frames = 0;
  #lastFrameAt = -Infinity;
  #maxFps: number;
  #replyTimeoutMs: number;
  /** We sent input and the model's reply to it has not ended yet (tool call, turn complete or interrupted). */
  #generating = false;
  /**
   * The core dropped the last turn while the model was still replying (the user took over or
   * sent a message). Until that old reply ends, what arrives belongs to it, not to the new
   * turn: its words are dropped, its tool calls are refused, and its turnComplete must not end
   * the new turn (review S5). The live API has no turn ids, so the end of the old reply is the
   * first interrupted / turnComplete / toolCall after the drop.
   */
  #stale = false;

  constructor(opts: PilotOptions, live: GeminiLiveOptions = {}) {
    if (opts.mode !== "stream") throw new Error(`gemini-live adapter drives in stream mode, not ${opts.mode}`);
    this.#opts = opts;
    this.ref = opts.capabilities.ref;
    this.#space = opts.capabilities.coordinateSpace;
    this.#maxFps = opts.capabilities.realtime?.maxFps ?? 1;
    this.#replyTimeoutMs = live.replyTimeoutMs ?? 30_000;
    this.#connect =
      live.connect ??
      (async (args) => {
        const ai = new GoogleGenAI({ apiKey: opts.apiKey, ...(opts.baseUrl ?? opts.capabilities.baseUrl ? { httpOptions: { baseUrl: opts.baseUrl ?? opts.capabilities.baseUrl } } : {}) });
        return ai.live.connect(args);
      });
  }

  historyLength(): number {
    return this.#turns;
  }

  /** Frames sent so far (turn frames and pushed frames). */
  get framesSent(): number {
    return this.#frames;
  }

  #config(environment: string): LiveConnectConfig {
    const c = this.#opts.capabilities;
    const blocking = c.options.liveBlocking !== false;
    const sys = systemPrompt({ mode: "stream", environment, extra: this.#opts.systemPrompt, space: this.#space });
    const level = c.reasoning?.levels[this.#opts.reasoning];
    return {
      responseModalities: [Modality.AUDIO],
      outputAudioTranscription: {},
      systemInstruction: sys,
      tools: [
        {
          functionDeclarations: canonicalTools("vision").map((t) => ({
            name: t.name,
            description: t.description,
            parametersJsonSchema: t.parameters,
            ...(blocking ? { behavior: Behavior.BLOCKING } : {}),
          })),
        },
      ],
      sessionResumption: this.#handle ? { handle: this.#handle } : {},
      contextWindowCompression: { slidingWindow: {} },
      ...(level && c.reasoning?.param === "thinkingConfig.thinkingLevel" ? { thinkingConfig: { thinkingLevel: level as never } } : {}),
    };
  }

  async #ensureOpen(obs: Observation): Promise<boolean> {
    if (this.#conn && this.#open && !this.#goingAway) return false;
    const resumed = !!this.#handle;
    if (this.#conn) {
      try {
        this.#conn.close();
      } catch {
        // already closed
      }
    }
    this.#queue = [];
    this.#goingAway = false;
    this.#generating = false;
    this.#stale = false;
    this.#conn = await this.#connect({
      model: this.#opts.capabilities.model,
      config: this.#config(this.#opts.environment ?? environmentLine(obs)),
      callbacks: {
        onopen: () => {
          this.#open = true;
        },
        onmessage: (message) => this.#push({ kind: "message", message }),
        onerror: (e) => this.#push({ kind: "error", message: String((e as { message?: string }).message ?? "live socket error") }),
        onclose: (e) => {
          this.#open = false;
          this.#push({ kind: "closed", reason: (e as { reason?: string }).reason || "closed" });
        },
      },
    });
    this.#open = true;
    // Calls from the old connection cannot be answered on a fresh one; a resumed one keeps them.
    if (!resumed) this.#pending.clear();
    return !resumed && this.#turns > 1;
  }

  #push(item: Item): void {
    this.#queue.push(item);
    this.#wake?.();
  }

  async #next(signal?: AbortSignal): Promise<Item | undefined> {
    const deadline = Date.now() + this.#replyTimeoutMs;
    while (!this.#queue.length) {
      if (signal?.aborted) return undefined;
      const left = deadline - Date.now();
      if (left <= 0) return { kind: "timeout" };
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.#wake = undefined;
          signal?.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, left);
        this.#wake = done;
        signal?.addEventListener("abort", done, { once: true });
      });
    }
    return this.#queue.shift();
  }

  /** A tool call from a reply the core already dropped: refuse it now, so a BLOCKING model is not left waiting. */
  #refuseStale(calls: FunctionCall[]): void {
    const responses = calls
      .filter((fc) => fc.id)
      .map((fc) => ({ id: fc.id!, name: fc.name ?? "", response: { error: "not executed: the user interrupted this reply. Follow the newest message instead." } }));
    if (!responses.length) return;
    try {
      this.#conn?.sendToolResponse({ functionResponses: responses });
    } catch {
      // the socket is closing; the next turn reconnects
    }
  }

  #sendFrame(frame: Frame): void {
    this.#conn!.sendRealtimeInput({ video: { data: frame.data, mimeType: frame.mime } });
    this.#frames++;
    this.#lastFrameAt = Date.now();
  }

  pushFrame(frame: Frame): void {
    if (!this.#conn || !this.#open || this.#goingAway) return;
    if (Date.now() - this.#lastFrameAt < 1000 / this.#maxFps) return;
    try {
      this.#sendFrame(frame);
    } catch {
      // the socket is closing; the next turn reconnects
    }
  }

  async close(): Promise<void> {
    this.#open = false;
    try {
      this.#conn?.close();
    } catch {
      // already closed
    }
    this.#conn = undefined;
  }

  async *turn(input: TurnInput, signal?: AbortSignal): AsyncGenerator<PilotEvent> {
    this.#turns++;
    if (input.instruction && !this.#task) this.#task = input.instruction;
    const obs = input.observation;
    const restarted = await this.#ensureOpen(obs);
    const conn = this.#conn!;
    // The previous turn was dropped while the model was still replying.
    if (this.#generating) this.#stale = true;

    const list = renderElements(obs, this.#space, 120);
    const screen = [screenHeader(obs), list ? `Elements:\n${list}` : ""].filter(Boolean).join("\n");
    // The frame first, so the results and text that follow are read against it.
    if (obs.frame) this.#sendFrame(obs.frame);

    const byId = new Map(input.results.map((r) => [r.callId, r]));
    const responses: FunctionResponse[] = [];
    for (const [id, name] of this.#pending) {
      const r = byId.get(id);
      // No result: the core dropped that turn. Some of its actions may have run; the note says which (review S7).
      const output = !r ? "interrupted: see the next message for which of your actions had already run" : r.halted ? "not executed: an earlier action failed" : r.ok ? r.text || "OK" : `failed: ${r.text}`;
      responses.push({ id, name, response: r && !r.halted && r.ok ? { output } : { error: output } });
    }
    this.#pending.clear();
    const text = [
      restarted && this.#task ? `The connection was restarted. Your task: ${this.#task}` : "",
      input.instruction ? (this.#turns === 1 ? `Task: ${input.instruction}` : `New instruction from the user: ${input.instruction}`) : "",
      input.note ?? "",
      responses.length ? "" : `Current screen. ${screen}`,
    ]
      .filter(Boolean)
      .join("\n\n");
    if (responses.length) {
      // The screen after the actions rides on the last response.
      const last = responses.at(-1)!;
      last.response = { ...last.response, screen };
      conn.sendToolResponse({ functionResponses: responses });
      if (text) conn.sendRealtimeInput({ text });
    } else {
      conn.sendRealtimeInput({ text });
    }
    this.#generating = true;

    let first = false;
    const firstToken = function* (): Generator<PilotEvent> {
      if (!first) {
        first = true;
        yield { type: "first_token" };
      }
    };
    let seq = 0;
    for (;;) {
      const item = await this.#next(signal);
      if (!item) return; // aborted: the core discards the turn and answers the open calls next turn
      if (item.kind === "error") {
        yield { type: "turn_end", reason: "error" };
        throw new Error(`Gemini Live: ${item.message}`);
      }
      if (item.kind === "closed") {
        yield { type: "turn_end", reason: "error" };
        throw new Error(`Gemini Live session closed: ${item.reason}`);
      }
      if (item.kind === "timeout") {
        yield { type: "turn_end", reason: "error" };
        throw new Error(`Gemini Live: no reply within ${Math.round(this.#replyTimeoutMs / 1000)}s`);
      }
      const m = item.message;
      if (m.sessionResumptionUpdate?.resumable && m.sessionResumptionUpdate.newHandle) this.#handle = m.sessionResumptionUpdate.newHandle;
      if (m.goAway) this.#goingAway = true;
      if (m.usageMetadata) {
        const u = m.usageMetadata;
        const cached = Number(u.cachedContentTokenCount ?? 0);
        yield {
          type: "usage",
          usage: {
            inputTokens: Math.max(0, Number(u.promptTokenCount ?? 0) - cached),
            outputTokens: Number(u.responseTokenCount ?? 0) + Number(u.thoughtsTokenCount ?? 0),
            cacheReadTokens: cached,
          },
        };
      }
      const sc = m.serverContent;
      for (const id of m.toolCallCancellation?.ids ?? []) this.#pending.delete(id);
      if (this.#stale) {
        // Still the dropped reply: nothing of it reaches the core.
        const old = m.toolCall?.functionCalls ?? [];
        if (old.length) this.#refuseStale(old);
        if (old.length || sc?.interrupted || sc?.turnComplete) this.#stale = false;
        continue;
      }
      // interrupted here means our own newer input cut the model short; its answer to that input follows.
      if (sc?.outputTranscription?.text) {
        yield* firstToken();
        yield { type: "text", text: sc.outputTranscription.text };
      }
      for (const part of sc?.modelTurn?.parts ?? []) {
        if (part.thought) continue;
        yield* firstToken();
        if (part.text) yield { type: "text", text: part.text };
        else if (part.inlineData?.data && part.inlineData.mimeType?.startsWith("audio/")) yield { type: "speech", data: part.inlineData.data, mime: part.inlineData.mimeType };
      }
      const calls: FunctionCall[] = m.toolCall?.functionCalls ?? [];
      if (calls.length) {
        this.#generating = false;
        yield* firstToken();
        for (const fc of calls) {
          const id = fc.id ?? `call_${this.#turns}_${seq}`;
          const name = fc.name ?? "";
          this.#pending.set(id, name);
          try {
            const actions = parseCanonicalCall(name, fc.args ?? {}, this.#space);
            for (const action of actions) yield { type: "action", callId: id, seq: seq++, action };
          } catch (e) {
            yield { type: "invalid", callId: id, message: e instanceof CanonicalParseError || e instanceof Error ? e.message : String(e) };
          }
        }
        yield { type: "turn_end", reason: "tool_calls" };
        return;
      }
      if (sc?.turnComplete) {
        this.#generating = false;
        yield { type: "turn_end", reason: "end_turn" };
        return;
      }
    }
  }
}
