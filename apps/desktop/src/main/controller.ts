import { DEFAULT_BLOCKED_APPS, defaultPolicyConfig, getSecret, PolicyEngine, Session, type Config, type Confirmer, type PilotSlot } from "@jumpmaster/core";
import { BrowserDevice, findChrome, JsonRpcDevice } from "@jumpmaster/device";
import {
  chooseMode,
  describeAction,
  type Device,
  type DeviceActionInput,
  type DrivingMode,
  type Frame,
  type ModelCapabilities,
  type ObserveOptions,
  type Rect,
  type SessionEvent,
  type SessionOutcome,
} from "@jumpmaster/protocol";
import { GeminiTranscriber, ModelRegistry, observeOptionsFor, pilotSlot, type Transcriber } from "@jumpmaster/providers";

/**
 * Everything the desktop app does, without Electron: open the device, pick the models, run one
 * session per instruction, pass follow-up messages to the running session, turn events into
 * what the window shows (status, subtitle, activity, live view, action markers), and turn a
 * push-to-talk clip into an instruction. The Electron main process only wires windows and IPC
 * to this, so all of it is tested on Linux with the fake and browser devices.
 */

export type DeviceKind = "macos" | "browser" | "fake";
export type AppStatus = "starting" | "idle" | "running" | "paused" | "stopping" | "error";

export interface LogLine {
  at: number;
  kind: "you" | "model" | "action" | "problem" | "info" | "done";
  text: string;
}

export interface AppState {
  status: AppStatus;
  model?: { ref: string; name: string; mode: DrivingMode; streaming: boolean };
  fallback: string[];
  device?: { kind: DeviceKind; platform: string; screen: { width: number; height: number } };
  /** What the model is saying right now (its narration this turn). */
  subtitle: string;
  /** Recent activity, oldest first. */
  log: LogLine[];
  /** Why the app cannot run yet (missing key, helper, permission), in words for the user. */
  problem?: string;
  lastOutcome?: Pick<SessionOutcome, "status" | "summary" | "durationMs" | "costUsd" | "steps">;
  voiceReplies: boolean;
  demo: boolean;
}

/** A frame for the live view, with the screen region it shows (for placing markers). */
export interface ViewFrame {
  data: string;
  mime: string;
  width: number;
  height: number;
  region: Rect;
  at: number;
}

/** Where the next action lands, in screen points. */
export interface ViewMarker {
  x: number;
  y: number;
  to?: { x: number; y: number };
  label: string;
  at: number;
}

export interface ControllerHooks {
  onState(s: AppState): void;
  onFrame?(f: ViewFrame): void;
  onMarker?(m: ViewMarker): void;
  onSpeech?(data: string, mime: string): void;
  onEvent?(e: SessionEvent): void;
}

export interface Drive {
  primary: ModelCapabilities;
  mode: DrivingMode;
  slots: PilotSlot[];
  observe: ObserveOptions;
}

export interface ControllerOptions {
  config: Config;
  deviceKind: DeviceKind;
  confirmer: Confirmer;
  hooks: ControllerHooks;
  /** The app's own names (process name and bundle id): hidden from capture and never clicked. */
  ownAppNames?: string[];
  /** The Swift helper binary (macOS). */
  helperPath?: string;
  /** Show the browser device's window (Linux testing). */
  showBrowser?: boolean;
  startUrl?: string;
  demo?: boolean;
  /** Injected by tests and the demo. */
  openDevice?: () => Promise<Device>;
  drive?: (environment: string, deviceHasAx: boolean) => Promise<Drive>;
  transcriber?: Transcriber;
  now?: () => number;
}

const MAX_LOG = 80;
/** Wait this long after the user's last input before looking again (auto resume). */
export const DEFAULT_AUTO_RESUME_MS = 3000;
/** The Swift helper's default --human-quiet-ms. */
const HELPER_HUMAN_QUIET_MS = 1500;

export class AppController {
  readonly opts: ControllerOptions;
  #device: Device | undefined;
  #environment = "";
  #deviceHasAx = true;
  #session: Session | undefined;
  #running: Promise<SessionOutcome> | undefined;
  #state: AppState;
  #now: () => number;
  #reg: ModelRegistry;
  /** This turn's narration is already in the activity list. */
  #narrationLogged = false;
  /** The device's emergency stop is on (double Esc). Cleared when the user starts a new run. */
  #estopped = false;
  #unsubDevice: (() => void) | undefined;

  constructor(opts: ControllerOptions) {
    this.opts = opts;
    this.#now = opts.now ?? Date.now;
    this.#reg = buildRegistry(opts.config);
    this.#state = { status: "starting", fallback: [], subtitle: "", log: [], voiceReplies: opts.config.app.voice_replies, demo: !!opts.demo };
  }

  get state(): AppState {
    return this.#state;
  }

  get running(): boolean {
    return !!this.#running;
  }

  #set(patch: Partial<AppState>): void {
    this.#state = { ...this.#state, ...patch };
    this.opts.hooks.onState(this.#state);
  }

  #log(kind: LogLine["kind"], text: string): void {
    const log = [...this.#state.log, { at: this.#now(), kind, text }].slice(-MAX_LOG);
    this.#set({ log });
  }

  /** Open the device, check the stop switch and the keys, and show a first frame. */
  async init(): Promise<void> {
    try {
      const dev = await (this.opts.openDevice ?? (() => this.#openDevice()))();
      this.#device = dev;
      this.#unsubDevice = dev.onEvent((e) => {
        if (e.type === "emergency_stop") this.#estopped = true;
        else if (e.type === "emergency_stop_cleared") this.#estopped = false;
      });
      const hello = await dev.hello();
      const d = hello.displays[0]!;
      this.#environment = `${hello.platform}, ${d.bounds.width}x${d.bounds.height} screen`;
      this.#deviceHasAx = hello.capabilities.accessibilityTree;
      this.#set({ device: { kind: this.opts.deviceKind, platform: hello.platform, screen: { width: d.bounds.width, height: d.bounds.height } } });
      if (this.opts.deviceKind === "macos" && (!hello.capabilities.emergencyStop || !hello.capabilities.humanInputDetection)) {
        this.#set({
          status: "error",
          problem:
            "Jumpmaster needs Input Monitoring so that touching the mouse or keyboard pauses it and double Esc stops it. Turn it on in System Settings → Privacy & Security → Input Monitoring, then reopen the app.",
        });
        return;
      }
      const primary = this.#reg.resolve(this.opts.config.app.model);
      const mode = chooseMode(primary, "auto", { allowStream: true, deviceHasAx: this.#deviceHasAx }).mode;
      this.#set({
        model: { ref: primary.ref, name: primary.displayName ?? primary.model, mode, streaming: mode === "stream" },
        fallback: this.opts.config.app.fallback,
      });
      if (!this.opts.demo && !this.opts.drive && primary.apiKeyEnv && !(await getSecret(primary.apiKeyEnv))) {
        this.#set({ status: "error", problem: keyProblem(primary.apiKeyEnv) });
        return;
      }
      this.#set({ status: "idle", problem: undefined });
      await this.refreshView();
    } catch (err) {
      this.#set({ status: "error", problem: errorText(err) });
    }
  }

  /** One frame for the live view (also when nothing runs). */
  async refreshView(): Promise<void> {
    if (!this.#device || this.#running) return;
    try {
      const o = await this.#device.observe({ frame: true, accessibility: false, maxLongEdge: 960, format: "jpeg" });
      if (o.frame) this.opts.hooks.onFrame?.(viewFrame(o.frame, this.#now()));
    } catch {
      // no frame (e.g. Screen Recording not granted yet); the problem shows on the next run
    }
  }

  /** Typed or spoken instruction: starts a run, or goes to the running one as a new message. */
  submit(text: string): void {
    const t = text.trim();
    if (!t) return;
    this.#log("you", t);
    if (this.#session && this.#running) {
      this.#session.sendMessage(t);
      return;
    }
    if (this.#state.status === "error" || !this.#device) return;
    this.#running = this.#run(t).finally(() => {
      this.#running = undefined;
      this.#session = undefined;
    });
  }

  /** Wait for the current run (tests). */
  async settled(): Promise<SessionOutcome | undefined> {
    return this.#running;
  }

  stop(): void {
    if (!this.#session) return;
    this.#set({ status: "stopping" });
    this.#session.stop();
  }

  resume(): void {
    this.#session?.resume();
  }

  setVoiceReplies(on: boolean): void {
    this.#set({ voiceReplies: on });
  }

  /** A push-to-talk clip (base64). Returns the words it heard; they are submitted unless empty. */
  async transcribe(audio: { data: string; mime: string }): Promise<string> {
    try {
      const tr = this.opts.transcriber ?? (await this.#transcriber());
      const text = await tr.transcribe(audio);
      if (text) this.submit(text);
      else this.#log("info", "Didn't catch that. Hold the mic button and speak.");
      return text;
    } catch (err) {
      this.#log("problem", `Speech to text failed: ${errorText(err)}`);
      return "";
    }
  }

  async close(): Promise<void> {
    this.#unsubDevice?.();
    this.#session?.stop();
    await this.#running?.catch(() => {});
    await this.#device?.close().catch(() => {});
    this.#device = undefined;
  }

  /* ------------------------------------------------------------------------------------------ */

  async #transcriber(): Promise<Transcriber> {
    const c = this.#reg.resolve(this.opts.config.app.transcriber);
    const apiKey = c.apiKeyEnv ? await getSecret(c.apiKeyEnv) : undefined;
    if (c.apiKeyEnv && !apiKey) throw new Error(keyProblem(c.apiKeyEnv));
    return new GeminiTranscriber({ apiKey, model: c.model, baseUrl: c.baseUrl });
  }

  async #openDevice(): Promise<Device> {
    const cfg = this.opts.config;
    switch (this.opts.deviceKind) {
      case "macos": {
        if (!this.opts.helperPath) throw new Error("jumpmaster-helper not found. Build it with `swift build -c release` in native/macos-helper.");
        // The helper enforces the blocklist itself: hidden from capture and no input. Our own
        // windows are on it, so the model never sees or clicks the Jumpmaster bar.
        const blocked = [...(cfg.policy.blocked_apps ?? DEFAULT_BLOCKED_APPS), ...cfg.policy.extra_blocked_apps, ...(this.opts.ownAppNames ?? [])];
        return JsonRpcDevice.spawn(this.opts.helperPath, ["--blocked-apps", blocked.join(",")], {});
      }
      case "browser":
        return BrowserDevice.launch({
          executablePath: cfg.device.chrome_path ?? findChrome(),
          headless: !this.opts.showBrowser,
          offline: false,
          startUrl: this.opts.startUrl ?? cfg.device.browser_start_url ?? "about:blank",
        });
      case "fake":
        throw new Error("the fake device is only for tests and the demo");
    }
  }

  async #drive(): Promise<Drive> {
    if (this.opts.drive) return this.opts.drive(this.#environment, this.#deviceHasAx);
    const cfg = this.opts.config;
    const primary = this.#reg.resolve(cfg.app.model);
    const mode = chooseMode(primary, "auto", { allowStream: true, deviceHasAx: this.#deviceHasAx }).mode;
    const slot = async (c: ModelCapabilities, m: DrivingMode): Promise<PilotSlot> => {
      const apiKey = c.apiKeyEnv ? await getSecret(c.apiKeyEnv) : undefined;
      if (c.apiKeyEnv && !apiKey) throw new Error(keyProblem(c.apiKeyEnv));
      return pilotSlot({ capabilities: c, mode: m, reasoning: cfg.pilot.reasoning, apiKey, environment: this.#environment, systemPrompt: cfg.pilot.system_prompt });
    };
    const slots = [await slot(primary, mode)];
    for (const ref of cfg.app.fallback) {
      try {
        const c = this.#reg.resolve(ref);
        slots.push(await slot(c, chooseMode(c, "auto", { deviceHasAx: this.#deviceHasAx }).mode));
      } catch (err) {
        this.#log("info", `Fallback ${ref} skipped: ${errorText(err)}`);
      }
    }
    return { primary, mode, slots, observe: observeOptionsFor(primary, mode) };
  }

  async #run(task: string): Promise<SessionOutcome> {
    const cfg = this.opts.config;
    this.#set({ status: "running", subtitle: "", lastOutcome: undefined });
    // The helper keeps its emergency stop on until someone clears it. A new instruction from the
    // user is that: without this, every later run would be refused at its first action (review S3).
    if (this.#estopped) {
      try {
        await this.#device!.clearEmergencyStop();
        this.#estopped = false;
        this.#log("info", "Emergency stop cleared for this new instruction.");
      } catch (err) {
        this.#log("problem", `Could not clear the emergency stop: ${errorText(err)}`);
        this.#set({ status: "idle" });
        return { status: "estopped", summary: "emergency stop still on", steps: 0, turns: 0, usage: { inputTokens: 0, outputTokens: 0 }, costUsd: 0, medianTurnLatencyMs: 0, durationMs: 0 };
      }
    }
    let drive: Drive;
    try {
      drive = await this.#drive();
    } catch (err) {
      this.#log("problem", errorText(err));
      this.#set({ status: "idle" });
      return { status: "error", summary: errorText(err), steps: 0, turns: 0, usage: { inputTokens: 0, outputTokens: 0 }, costUsd: 0, medianTurnLatencyMs: 0, durationMs: 0 };
    }
    const s = cfg.session;
    const session = new Session({
      device: this.#device!,
      pilots: drive.slots,
      drivingMode: drive.mode,
      sessionMode: s.mode,
      policy: new PolicyEngine(
        defaultPolicyConfig({
          blockedApps: [...(cfg.policy.blocked_apps ?? DEFAULT_BLOCKED_APPS), ...cfg.policy.extra_blocked_apps, ...(this.opts.ownAppNames ?? [])],
          riskyWords: cfg.policy.extra_risky_words.length ? [...defaultPolicyConfig().riskyWords, ...cfg.policy.extra_risky_words] : undefined,
          scopeApps: cfg.policy.scope_apps,
        }),
      ),
      confirmer: this.opts.confirmer,
      observe: drive.observe,
      // The live view runs for every model; only streaming pilots also get the frames.
      stream: { fps: drive.mode === "stream" ? (drive.primary.realtime?.maxFps ?? 1) : 1 },
      reflexes: s.reflexes,
      maxSteps: s.max_steps,
      maxTurns: s.max_turns,
      timeoutMs: s.timeout_s * 1000,
      maxCostUsd: s.max_cost_usd,
      confirmCountdownMs: s.confirm_countdown_s * 1000,
      // After the user takes over, look again only once they have left the mouse and keyboard
      // alone for a while (review S9: 1.5 s was too short to finish a correction).
      autoResumeAfterMs: s.auto_resume_s === undefined ? DEFAULT_AUTO_RESUME_MS : s.auto_resume_s * 1000,
      // The macOS helper refuses input for 1.5 s after the user's last input (--human-quiet-ms).
      humanQuietMs: this.opts.deviceKind === "macos" ? HELPER_HUMAN_QUIET_MS : undefined,
      onEvent: (e) => this.#onEvent(e),
      onObservation: (o) => {
        if (o.frame) this.opts.hooks.onFrame?.(viewFrame(o.frame, this.#now()));
      },
      onSpeech: (data, mime) => {
        if (this.#state.voiceReplies) this.opts.hooks.onSpeech?.(data, mime);
      },
      now: this.#now,
    });
    this.#session = session;
    const out = await session.run(task);
    this.#set({
      status: "idle",
      lastOutcome: { status: out.status, summary: out.summary, durationMs: out.durationMs, costUsd: out.costUsd, steps: out.steps },
    });
    this.#log(out.status === "success" ? "done" : "problem", out.summary || out.status);
    void this.refreshView();
    return out;
  }

  #logNarration(): void {
    const t = this.#state.subtitle.trim();
    if (t && !this.#narrationLogged) this.#log("model", t);
    this.#narrationLogged = true;
  }

  #onEvent(e: SessionEvent): void {
    this.opts.hooks.onEvent?.(e);
    switch (e.type) {
      case "model_turn_start":
        this.#narrationLogged = false;
        this.#set({ subtitle: "" });
        break;
      case "model_text":
        this.#set({ subtitle: (this.#state.subtitle + e.text).slice(-400) });
        break;
      case "model_turn_end":
        this.#logNarration();
        break;
      case "action_proposed":
        // What the model said comes before what it does.
        this.#logNarration();
        if (e.action.type !== "done") this.#log("action", describeAction(e.action));
        break;
      case "action_resolved": {
        const m = markerOf(e.device, this.#now());
        if (m) this.opts.hooks.onMarker?.(m);
        break;
      }
      case "action_result":
        if (!e.ok && e.message) this.#log("problem", e.message);
        break;
      case "human_takeover":
        this.#log("info", "You took over. Jumpmaster let go and will look again when you stop, or press Resume.");
        break;
      case "state":
        if (e.to === "paused") this.#set({ status: "paused" });
        else if ((e.to === "planning" || e.to === "executing") && this.#state.status === "paused") this.#set({ status: "running" });
        else if (e.to === "estopped") {
          this.#estopped = true;
          this.#set({ status: "stopping" });
          this.#log("info", "Emergency stop. Nothing more goes to your Mac. Your next instruction clears it.");
        }
        break;
      case "pilot_fallback":
        this.#log("info", `Switched to ${e.to}: ${e.reason}`);
        break;
      case "error":
        this.#log("problem", e.message);
        break;
    }
  }
}

export function buildRegistry(config: Config): ModelRegistry {
  const reg = new ModelRegistry();
  for (const [ref, raw] of Object.entries(config.models)) reg.applyUserEntry(ref, raw);
  for (const m of reg.list()) {
    const p = config.providers[m.provider];
    if (p?.base_url || p?.api_key_env) reg.add({ ...m, baseUrl: p.base_url ?? m.baseUrl, apiKeyEnv: p.api_key_env ?? m.apiKeyEnv });
  }
  return reg;
}

export function keyProblem(env: string): string {
  return (
    `Add your API key: set ${env} in the environment you start Jumpmaster from` +
    (process.platform === "darwin" ? `, or store it in the Keychain with \`security add-generic-password -s jumpmaster -a ${env} -w\`` : "") +
    ". Then reopen the app."
  );
}

function viewFrame(f: Frame, at: number): ViewFrame {
  return { data: f.data, mime: f.mime, width: f.width, height: f.height, region: f.region, at };
}

function markerOf(d: DeviceActionInput | undefined, at: number): ViewMarker | undefined {
  if (!d) return undefined;
  const a = d as Record<string, unknown>;
  const p = (a.at ?? a.from) as { x: number; y: number } | undefined;
  if (!p) return undefined;
  const to = a.to as { x: number; y: number } | undefined;
  return { x: p.x, y: p.y, ...(to ? { to } : {}), label: d.type, at };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
