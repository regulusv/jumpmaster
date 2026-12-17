/**
 * Push-to-talk recording and playback of the model's voice, in the page (Chromium's echo
 * cancellation applies). Recording: mono Float32 at the context rate, resampled to 16 kHz and
 * sent as a WAV. Playback: 16-bit PCM chunks (Gemini Live sends 24 kHz) queued back to back.
 */

export class Recorder {
  #ctx: AudioContext | undefined;
  #stream: MediaStream | undefined;
  #node: ScriptProcessorNode | undefined;
  #chunks: Float32Array[] = [];
  level = 0;

  async start(): Promise<void> {
    this.#chunks = [];
    this.#stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    this.#ctx = new AudioContext();
    const src = this.#ctx.createMediaStreamSource(this.#stream);
    // ScriptProcessor is deprecated but needs no extra module file; a clip is a few seconds.
    this.#node = this.#ctx.createScriptProcessor(4096, 1, 1);
    this.#node.onaudioprocess = (e) => {
      const d = e.inputBuffer.getChannelData(0);
      this.#chunks.push(new Float32Array(d));
      let peak = 0;
      for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]!));
      this.level = peak;
    };
    src.connect(this.#node);
    this.#node.connect(this.#ctx.destination);
  }

  /** Stop and return the clip as base64 WAV, or undefined if it was too short to hold a word. */
  async stop(): Promise<{ data: string; mime: string } | undefined> {
    const rate = this.#ctx?.sampleRate ?? 48000;
    this.#node?.disconnect();
    this.#stream?.getTracks().forEach((t) => t.stop());
    await this.#ctx?.close();
    this.#ctx = undefined;
    this.level = 0;
    const total = this.#chunks.reduce((a, c) => a + c.length, 0);
    if (total < rate * 0.3) return undefined;
    const all = new Float32Array(total);
    let o = 0;
    for (const c of this.#chunks) {
      all.set(c, o);
      o += c.length;
    }
    return { data: toBase64(wav(resample(all, rate, 16000), 16000)), mime: "audio/wav" };
  }
}

export function resample(x: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return x;
  const n = Math.floor((x.length * to) / from);
  const out = new Float32Array(n);
  const k = from / to;
  for (let i = 0; i < n; i++) {
    // Average over the source span (a cheap low-pass) to avoid aliasing.
    const a = Math.floor(i * k);
    const b = Math.min(x.length, Math.max(a + 1, Math.floor((i + 1) * k)));
    let s = 0;
    for (let j = a; j < b; j++) s += x[j]!;
    out[i] = s / (b - a);
  }
  return out;
}

export function wav(x: Float32Array, rate: number): Uint8Array {
  const buf = new ArrayBuffer(44 + x.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + x.length * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, x.length * 2, true);
  for (let i = 0; i < x.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i]!)) * 0x7fff, true);
  return new Uint8Array(buf);
}

function toBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export class Speaker {
  #ctx: AudioContext | undefined;
  #at = 0;

  /** Queue one chunk. `mime` like "audio/pcm;rate=24000" (16-bit little-endian mono). */
  play(data: string, mime: string): void {
    const rate = Number(/rate=(\d+)/.exec(mime)?.[1] ?? 24000);
    if (!mime.startsWith("audio/pcm")) return;
    this.#ctx ??= new AudioContext();
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const n = Math.floor(bytes.length / 2);
    const v = new DataView(bytes.buffer);
    const buf = this.#ctx.createBuffer(1, n, rate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < n; i++) ch[i] = v.getInt16(i * 2, true) / 0x8000;
    const src = this.#ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.#ctx.destination);
    this.#at = Math.max(this.#at, this.#ctx.currentTime);
    src.start(this.#at);
    this.#at += buf.duration;
  }

  /** Drop what is queued (the user stopped the run). */
  stop(): void {
    void this.#ctx?.close();
    this.#ctx = undefined;
    this.#at = 0;
  }
}
