import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultPolicyConfig, DEFAULT_BLOCKED_APPS, getSecret, PolicyEngine, type Config, type PilotSlot } from "@jumpmaster/core";
import { BrowserDevice, FakeDevice, findChrome, JsonRpcDevice } from "@jumpmaster/device";
import { chooseMode, type Device, type DeviceCapabilities, type DrivingMode, type ModelCapabilities, type ReasoningLevel } from "@jumpmaster/protocol";
import { ModelRegistry, observeOptionsFor, pilotSlot } from "@jumpmaster/providers";
import { FAST_LOOP, type BenchModel } from "@jumpmaster/bench";

/** Wiring shared by `run` and `bench`: config -> registry -> keys -> slots, and device opening. */

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export function buildRegistry(config: Config): ModelRegistry {
  const reg = new ModelRegistry();
  for (const [ref, raw] of Object.entries(config.models)) reg.applyUserEntry(ref, raw);
  for (const m of reg.list()) {
    const p = config.providers[m.provider];
    if (p?.base_url || p?.api_key_env)
      reg.add({ ...m, baseUrl: p.base_url ?? m.baseUrl, apiKeyEnv: p.api_key_env ?? m.apiKeyEnv });
  }
  return reg;
}

export async function apiKeyFor(c: ModelCapabilities): Promise<string | undefined> {
  return c.apiKeyEnv ? getSecret(c.apiKeyEnv) : undefined;
}

export class MissingKeyError extends Error {}

export async function requireKey(c: ModelCapabilities): Promise<string | undefined> {
  const key = await apiKeyFor(c);
  if (c.apiKeyEnv && !key)
    throw new MissingKeyError(
      `${c.ref} needs ${c.apiKeyEnv}. Set it in your environment` +
        (process.platform === "darwin" ? ` or run: security add-generic-password -s jumpmaster -a ${c.apiKeyEnv} -w` : "") +
        ".",
    );
  return key;
}

export interface SlotOptions {
  mode: DrivingMode;
  reasoning: ReasoningLevel;
  environment: string;
  systemPrompt?: string;
  locale?: string;
  /** Fast loop: the prompt asks for at most this many actions per reply. */
  fastLoop?: { maxActionsPerTurn: number };
}

export async function slotFor(c: ModelCapabilities, o: SlotOptions): Promise<PilotSlot> {
  const apiKey = await requireKey(c);
  return pilotSlot({ capabilities: c, mode: o.mode, reasoning: o.reasoning, apiKey, environment: o.environment, systemPrompt: o.systemPrompt, locale: o.locale, fastLoop: o.fastLoop });
}

/** A benchmark entry: one model in one mode. The key is checked up front so a round never half-runs. */
export async function benchModelFor(model: ModelCapabilities, mode: DrivingMode | "auto", reasoning: ReasoningLevel, opts: { fastLoop?: boolean } = {}): Promise<BenchModel> {
  // A leaderboard row must be this model's work alone: no server-side fallback to another model.
  const c: ModelCapabilities = { ...model, options: { ...model.options, serverFallbacks: false } };
  const chosen = chooseMode(c, mode, { deviceHasAx: true }).mode;
  const apiKey = await requireKey(c);
  // The fast loop is part of the mode: its runs are their own leaderboard row ("native+fast").
  const fastLoop = opts.fastLoop ? FAST_LOOP : undefined;
  return {
    ref: c.ref,
    mode: chosen,
    fastLoop: !!fastLoop,
    observe: observeOptionsFor(c, chosen, { fastLoop: !!fastLoop }),
    slot: (environment, _task) => pilotSlot({ capabilities: c, mode: chosen, reasoning, apiKey, environment, fastLoop }),
  };
}

export function policyFrom(config: Config): PolicyEngine {
  const p = config.policy;
  return new PolicyEngine(
    defaultPolicyConfig({
      blockedApps: [...(p.blocked_apps ?? DEFAULT_BLOCKED_APPS), ...p.extra_blocked_apps],
      riskyWords: p.extra_risky_words.length ? [...defaultPolicyConfig().riskyWords, ...p.extra_risky_words] : undefined,
      scopeApps: p.scope_apps,
    }),
  );
}

export type DeviceKind = "macos" | "browser" | "fake";

/**
 * On the real desktop the human must be able to take over: moving the mouse pauses the agent and
 * double-Esc stops it. Both need the helper's event tap (Input Monitoring). Returns why a run must
 * not start, or undefined when it may. The browser and fake devices are sandboxes and always pass.
 */
export function stopSwitchProblem(kind: DeviceKind, caps: Pick<DeviceCapabilities, "emergencyStop" | "humanInputDetection">): string | undefined {
  if (kind !== "macos") return undefined;
  const missing = [!caps.emergencyStop && "emergency stop (double Esc)", !caps.humanInputDetection && "pause when you touch the mouse or keyboard"].filter(Boolean);
  if (!missing.length) return undefined;
  return (
    `refusing to drive the real desktop without ${missing.join(" and ")}. ` +
    "Grant Input Monitoring to jumpmaster-helper (System Settings → Privacy & Security → Input Monitoring) and check with `jumpmaster doctor`, " +
    "or pass --allow-no-stop-switch if you accept that only Ctrl+C in this terminal can stop it."
  );
}

export function defaultDeviceKind(config: Config): DeviceKind {
  return config.device.kind ?? (process.platform === "darwin" ? "macos" : "browser");
}

/** Where the Swift helper is: config, then the repo build, then PATH. */
export function helperPath(config: Config): string | undefined {
  if (config.device.helper_path) return config.device.helper_path;
  const built = join(REPO_ROOT, "native", "macos-helper", ".build", "release", "jumpmaster-helper");
  if (existsSync(built)) return built;
  for (const dir of (process.env.PATH ?? "").split(":")) if (dir && existsSync(join(dir, "jumpmaster-helper"))) return join(dir, "jumpmaster-helper");
  return undefined;
}

export interface OpenDeviceOptions {
  kind: DeviceKind;
  url?: string;
  show?: boolean;
  onStderr?: (line: string) => void;
}

export async function openDevice(config: Config, o: OpenDeviceOptions): Promise<Device> {
  switch (o.kind) {
    case "fake":
      return demoDesktop();
    case "browser":
      return BrowserDevice.launch({
        executablePath: config.device.chrome_path ?? findChrome(),
        headless: !o.show,
        offline: false,
        startUrl: o.url ?? config.device.browser_start_url ?? "about:blank",
      });
    case "macos": {
      if (process.platform !== "darwin") throw new Error("the macOS device only runs on a Mac. Use --device browser or --device fake here.");
      const bin = helperPath(config);
      if (!bin) throw new Error("jumpmaster-helper not found. Build it with `swift build -c release` in native/macos-helper, or set device.helper_path.");
      // The helper enforces the blocklist itself (hidden from capture, no input), below the core.
      const blocked = [...(config.policy.blocked_apps ?? DEFAULT_BLOCKED_APPS), ...config.policy.extra_blocked_apps];
      return JsonRpcDevice.spawn(bin, ["--blocked-apps", blocked.join(",")], { onStderr: o.onStderr });
    }
  }
}

/** A tiny scripted desktop for trying the CLI without a Mac or a browser. */
export function demoDesktop(): FakeDevice {
  const notes: string[] = [];
  return new FakeDevice({
    focusedApp: "Notes",
    elements: [
      { id: "win", role: "window", label: "Notes", bounds: { x: 80, y: 60, width: 900, height: 600 } },
      { id: "title", role: "textfield", label: "Title", bounds: { x: 100, y: 100, width: 500, height: 28 } },
      { id: "body", role: "textarea", label: "Note body", bounds: { x: 100, y: 140, width: 860, height: 420 } },
      { id: "save", role: "button", label: "Save note", bounds: { x: 860, y: 600, width: 100, height: 32 }, onClick: (ctx) => notes.push(String(ctx.get("title")?.value ?? "")) },
      { id: "trash", role: "button", label: "Delete note", bounds: { x: 740, y: 600, width: 110, height: 32 } },
    ],
  });
}
