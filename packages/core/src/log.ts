import { createWriteStream, mkdirSync, type WriteStream } from "node:fs";
import { join } from "node:path";
import type { SessionEvent } from "@jumpmaster/protocol";

/** Append-only JSONL event log. Never contains image data (events carry none by construction). */
export class JsonlLogger {
  readonly path: string;
  #stream: WriteStream;

  constructor(dir: string, sessionId: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.path = join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${sessionId.slice(0, 8)}.jsonl`);
    this.#stream = createWriteStream(this.path, { flags: "a", mode: 0o600 });
  }

  write = (e: SessionEvent): void => {
    this.#stream.write(`${JSON.stringify(redact(e))}\n`);
  };

  close(): Promise<void> {
    return new Promise((r) => this.#stream.end(r));
  }
}

/** Typed text can contain secrets the user dictated; logs keep only its length. */
export function redact(e: SessionEvent): SessionEvent {
  if (e.type === "action_proposed" && e.action.type === "type")
    return { ...e, action: { ...e.action, text: `<${e.action.text.length} chars>` } };
  if (e.type === "action_resolved" && e.device?.type === "type") return { ...e, device: { ...e.device, text: `<${e.device.text.length} chars>` } };
  return e;
}
