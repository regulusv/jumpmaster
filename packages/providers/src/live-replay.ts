import type { LiveCallbacks, LiveConnectConfig, LiveServerMessage } from "@google/genai";
import type { LiveConnection, LiveConnector } from "./gemini-live.ts";

/**
 * A stand-in for a Gemini Live WebSocket that replays recorded server messages. Each time the
 * client asks for a reply (realtime text, or tool responses), the next batch is delivered a few
 * milliseconds later. Used by the conformance tests, the core's streaming tests and the desktop
 * app's offline demo. Everything the client sent is kept in `sent`.
 */
export class RecordedLive {
  readonly sent: ({ realtime: Record<string, unknown> } | { tool: Record<string, unknown> })[] = [];
  readonly connects: { model: string; config: LiveConnectConfig }[] = [];
  closed = 0;
  #batches: LiveServerMessage[][];
  #cb: LiveCallbacks | undefined;
  #scheduled = false;

  readonly delayMs: number;

  constructor(batches: LiveServerMessage[][], delayMs = 5) {
    this.#batches = [...batches];
    this.delayMs = delayMs;
  }

  get remaining(): number {
    return this.#batches.length;
  }

  readonly connect: LiveConnector = async ({ model, config, callbacks }) => {
    this.connects.push({ model, config });
    this.#cb = callbacks;
    setTimeout(() => {
      callbacks.onopen?.();
      callbacks.onmessage({ setupComplete: {} } as LiveServerMessage);
    }, 0);
    const conn: LiveConnection = {
      sendRealtimeInput: (p) => {
        this.sent.push({ realtime: p as Record<string, unknown> });
        if (p.text !== undefined) this.#reply();
      },
      sendToolResponse: (p) => {
        this.sent.push({ tool: p as unknown as Record<string, unknown> });
        this.#reply();
      },
      close: () => {
        this.closed++;
      },
    };
    return conn;
  };

  /** Simulate the server closing the socket. */
  drop(reason = "session expired"): void {
    this.#cb?.onclose?.({ reason } as CloseEvent);
  }

  #reply(): void {
    if (this.#scheduled) return;
    this.#scheduled = true;
    setTimeout(() => {
      this.#scheduled = false;
      const batch = this.#batches.shift() ?? [{ serverContent: { turnComplete: true } } as LiveServerMessage];
      const cb = this.#cb;
      for (const m of batch) cb?.onmessage(m);
    }, this.delayMs);
  }
}

/** Shorthands for recorded messages. */
export const live = {
  say: (text: string): LiveServerMessage => ({ serverContent: { outputTranscription: { text } } }) as LiveServerMessage,
  audio: (data = "AAAA"): LiveServerMessage => ({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data } }] } } }) as LiveServerMessage,
  call: (id: string, name: string, args: Record<string, unknown>): LiveServerMessage => ({ toolCall: { functionCalls: [{ id, name, args }] } }) as LiveServerMessage,
  usage: (prompt: number, response: number): LiveServerMessage => ({ usageMetadata: { promptTokenCount: prompt, responseTokenCount: response } }) as LiveServerMessage,
  handle: (h: string): LiveServerMessage => ({ sessionResumptionUpdate: { newHandle: h, resumable: true } }) as LiveServerMessage,
  goAway: (): LiveServerMessage => ({ goAway: { timeLeft: "5s" } }) as LiveServerMessage,
  end: (): LiveServerMessage => ({ serverContent: { turnComplete: true } }) as LiveServerMessage,
};
