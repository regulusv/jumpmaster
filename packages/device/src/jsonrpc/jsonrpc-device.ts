import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import {
  AxElementSchema,
  DEVICE_PROTOCOL_VERSION,
  DeviceActionResultSchema,
  DeviceEventSchema,
  DeviceHelloSchema,
  JsonRpcRequestSchema,
  JsonRpcResponseSchema,
  ObservationSchema,
  WaitStableResultSchema,
  type AxElement,
  type Device,
  type DeviceActionInput,
  type DeviceActionResult,
  type DeviceEvent,
  type DeviceHello,
  type DeviceMethod,
  type Observation,
  type ObserveOptions,
  type Point,
  type WaitStableOptions,
  type WaitStableResult,
} from "@jumpmaster/protocol";
import { DeviceEventEmitter } from "../emitter.ts";

/**
 * Client side of the device protocol: talks newline-delimited JSON-RPC 2.0 to a host process
 * (the Swift macOS helper, or `jumpmaster device serve-fake` in tests).
 */

export class DeviceProtocolError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

export interface JsonRpcDeviceOptions {
  /** Per-call timeout. `observe` gets 3x. */
  timeoutMs?: number;
  onStderr?: (line: string) => void;
}

export class JsonRpcDevice implements Device {
  #out: Writable;
  #pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  #seq = 0;
  #events = new DeviceEventEmitter();
  #closed = false;
  #child: ChildProcess | undefined;
  #timeoutMs: number;

  constructor(input: Readable, output: Writable, opts: JsonRpcDeviceOptions = {}, child?: ChildProcess) {
    this.#out = output;
    this.#child = child;
    this.#timeoutMs = opts.timeoutMs ?? 15_000;
    const rl = createInterface({ input });
    rl.on("line", (line) => this.#onLine(line));
    rl.on("close", () => this.#fail(new Error("device host closed the connection")));
  }

  /** Spawn a host binary and connect to its stdio. */
  static spawn(command: string, args: string[] = [], opts: JsonRpcDeviceOptions = {}): JsonRpcDevice {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    const dev = new JsonRpcDevice(child.stdout!, child.stdin!, opts, child);
    const err = createInterface({ input: child.stderr! });
    err.on("line", (l) => (opts.onStderr ? opts.onStderr(l) : undefined));
    child.on("exit", (code) => dev.#fail(new Error(`device host exited with code ${code}`)));
    child.on("error", (e) => dev.#fail(e));
    return dev;
  }

  async hello(): Promise<DeviceHello> {
    const h = DeviceHelloSchema.parse(await this.#call("hello", { protocolVersion: DEVICE_PROTOCOL_VERSION }));
    const [major] = h.protocolVersion.split(".");
    if (major !== DEVICE_PROTOCOL_VERSION.split(".")[0])
      throw new DeviceProtocolError(-32001, `device protocol ${h.protocolVersion} is not compatible with ${DEVICE_PROTOCOL_VERSION}`);
    return h;
  }

  async observe(options?: ObserveOptions): Promise<Observation> {
    return ObservationSchema.parse(await this.#call("observe", options ?? {}, this.#timeoutMs * 3));
  }

  async perform(action: DeviceActionInput): Promise<DeviceActionResult> {
    return DeviceActionResultSchema.parse(await this.#call("perform", action));
  }

  async elementAt(point: Point): Promise<AxElement | null> {
    const r = await this.#call("elementAt", point);
    return r === null ? null : AxElementSchema.parse(r);
  }

  async waitForStable(options?: WaitStableOptions): Promise<WaitStableResult> {
    return WaitStableResultSchema.parse(await this.#call("waitForStable", options ?? {}, this.#timeoutMs * 2));
  }

  onEvent(listener: (event: DeviceEvent) => void): () => void {
    return this.#events.on(listener);
  }

  async clearEmergencyStop(): Promise<void> {
    await this.#call("clearEmergencyStop", {});
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    try {
      await this.#call("shutdown", {}, 2000);
    } catch {
      // host may already be gone
    }
    this.#closed = true;
    this.#out.end();
    this.#child?.kill();
  }

  #call(method: DeviceMethod, params: unknown, timeoutMs = this.#timeoutMs): Promise<unknown> {
    if (this.#closed) return Promise.reject(new Error("device connection is closed"));
    const id = ++this.#seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new DeviceProtocolError(-32000, `device call ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#out.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  #onLine(line: string): void {
    if (!line.trim()) return;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      return; // hosts may print diagnostics on stdout before the handshake; ignore non-JSON
    }
    const m = msg as { method?: string; id?: unknown };
    if (m.method === "event") {
      const parsed = DeviceEventSchema.safeParse((msg as { params?: unknown }).params);
      if (parsed.success) this.#events.emit(parsed.data);
      return;
    }
    const res = JsonRpcResponseSchema.safeParse(msg);
    if (!res.success || typeof res.data.id !== "number") return;
    const p = this.#pending.get(res.data.id);
    if (!p) return;
    this.#pending.delete(res.data.id);
    clearTimeout(p.timer);
    if (res.data.error) p.reject(new DeviceProtocolError(res.data.error.code, res.data.error.message));
    else p.resolve(res.data.result ?? null);
  }

  #fail(err: Error): void {
    this.#closed = true;
    for (const [, p] of this.#pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.#pending.clear();
  }
}

/**
 * Host side: expose any Device over newline-delimited JSON-RPC on the given streams.
 * Used by the fake host (`jumpmaster device serve-fake`) and as a reference for the Swift helper.
 */
export function serveDevice(device: Device, input: Readable, output: Writable): Promise<void> {
  const write = (obj: unknown) => output.write(`${JSON.stringify(obj)}\n`);
  const off = device.onEvent((e) => write({ jsonrpc: "2.0", method: "event", params: e }));
  const rl = createInterface({ input });
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      off();
      rl.close();
      resolve();
    };
    rl.on("close", finish);
    rl.on("line", async (line) => {
      if (!line.trim()) return;
      let req;
      try {
        req = JsonRpcRequestSchema.parse(JSON.parse(line));
      } catch (e) {
        write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: `parse error: ${String(e)}` } });
        return;
      }
      try {
        const p = req.params as never;
        let result: unknown;
        switch (req.method as DeviceMethod) {
          case "hello":
            result = await device.hello();
            break;
          case "observe":
            result = await device.observe(p);
            break;
          case "perform":
            result = await device.perform(p);
            break;
          case "elementAt":
            result = await device.elementAt(p);
            break;
          case "waitForStable":
            result = await device.waitForStable(p);
            break;
          case "clearEmergencyStop":
            await device.clearEmergencyStop();
            result = null;
            break;
          case "shutdown":
            write({ jsonrpc: "2.0", id: req.id, result: null });
            await device.close();
            finish();
            return;
          default:
            write({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: `unknown method ${req.method}` } });
            return;
        }
        write({ jsonrpc: "2.0", id: req.id, result });
      } catch (e) {
        write({ jsonrpc: "2.0", id: req.id, error: { code: -32603, message: e instanceof Error ? e.message : String(e) } });
      }
    });
  });
}
