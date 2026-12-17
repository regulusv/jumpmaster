import { GoogleGenAI } from "@google/genai";

/**
 * Speech to text for push-to-talk (the "stt" slot). The app records a short clip and gets text
 * back, which then goes to the session like a typed instruction. Any driving model works with it.
 */
export interface Transcriber {
  readonly ref: string;
  /** `data` is base64; `mime` e.g. "audio/wav". Returns the words, or "" when nothing was said. */
  transcribe(audio: { data: string; mime: string }, signal?: AbortSignal): Promise<string>;
}

export const TRANSCRIBE_PROMPT =
  "Transcribe what the speaker says, in the language they speak. Output only their words, with normal punctuation. If there is no speech, output nothing.";

type Generate = (req: { model: string; contents: unknown; config: Record<string, unknown> }) => Promise<{ text?: string }>;

/**
 * Gemini as the transcriber: one generateContent call with the clip inline. Not a dedicated
 * speech model: about a second per short clip (estimate, not measured). Unverified here (no key).
 */
export class GeminiTranscriber implements Transcriber {
  readonly ref: string;
  #model: string;
  #generate: Generate;

  constructor(opts: { apiKey?: string; model?: string; baseUrl?: string; generate?: Generate }) {
    this.#model = opts.model ?? "gemini-3.5-flash-lite";
    this.ref = `gemini:${this.#model}`;
    this.#generate =
      opts.generate ??
      ((req) => new GoogleGenAI({ apiKey: opts.apiKey, ...(opts.baseUrl ? { httpOptions: { baseUrl: opts.baseUrl } } : {}) }).models.generateContent(req as never));
  }

  async transcribe(audio: { data: string; mime: string }, signal?: AbortSignal): Promise<string> {
    const res = await this.#generate({
      model: this.#model,
      contents: [{ role: "user", parts: [{ inlineData: { mimeType: audio.mime, data: audio.data } }, { text: TRANSCRIBE_PROMPT }] }],
      config: { temperature: 0, ...(signal ? { abortSignal: signal } : {}) },
    });
    return (res.text ?? "").trim();
  }
}
