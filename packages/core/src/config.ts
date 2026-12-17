import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { z } from "zod";

/**
 * User configuration: one TOML file, shared by the CLI and (later) the settings UI.
 * Default location: ~/.jumpmaster/config.toml (override with JUMPMASTER_CONFIG or --config).
 */

const ModelRef = z.string().regex(/^[a-z0-9][a-z0-9._-]*:.+$/, 'expected "provider:model"');

export const ConfigSchema = z.object({
  pilot: z
    .object({
      model: ModelRef.default("anthropic:claude-opus-5-5"),
      fallback: z.array(ModelRef).default([]),
      mode: z.enum(["auto", "stream", "native", "vision", "text"]).default("auto"),
      reasoning: z.enum(["fast", "default", "thorough"]).default("default"),
      system_prompt: z.string().optional(),
      /** Fast loop (native, vision, text): frames only on change, smallest frame, at most 3 actions per reply. */
      fast_loop: z.boolean().default(false),
    })
    .prefault({}),
  judge: z.object({ model: ModelRef.optional() }).prefault({}),
  /** The desktop app. Its own model choice, so the CLI default can stay turn-based. */
  app: z
    .object({
      /** Streaming first: frames go in as the screen changes, actions come back on one connection. */
      model: ModelRef.default("gemini:gemini-3.8-live"),
      fallback: z.array(ModelRef).default(["gemini:gemini-3.8-flash"]),
      /** Push-to-talk speech to text. */
      transcriber: ModelRef.default("gemini:gemini-3.5-flash-lite"),
      /** Play the model's spoken narration (streaming models only). */
      voice_replies: z.boolean().default(true),
      /** Electron accelerator that shows the bar. Not Ctrl+Space: that switches input sources on macOS. */
      hotkey: z.string().default("Alt+Space"),
    })
    .prefault({}),
  session: z
    .object({
      mode: z.enum(["auto", "step", "guide"]).default("auto"),
      max_steps: z.number().int().positive().default(60),
      max_turns: z.number().int().positive().default(40),
      timeout_s: z.number().positive().default(600),
      max_cost_usd: z.number().positive().optional(),
      /** Opt-in: seconds of silence after which a risky action is approved. 0 (default) = always wait for an answer. */
      confirm_countdown_s: z.number().min(0).default(0),
      auto_resume_s: z.number().min(0).optional(),
      /** Local reflexes: "scroll down", "copy", "switch window"… run without a model call, still through the policy engine. */
      reflexes: z.boolean().default(true),
    })
    .prefault({}),
  policy: z
    .object({
      blocked_apps: z.array(z.string()).optional(),
      extra_blocked_apps: z.array(z.string()).default([]),
      extra_risky_words: z.array(z.string()).default([]),
      scope_apps: z.array(z.string()).default([]),
    })
    .prefault({}),
  device: z
    .object({
      kind: z.enum(["macos", "browser", "fake"]).optional(),
      helper_path: z.string().optional(),
      browser_start_url: z.string().optional(),
      chrome_path: z.string().optional(),
    })
    .prefault({}),
  /** Provider endpoint overrides, keyed by provider id: [providers.deepseek] base_url = "...". */
  providers: z
    .record(z.string(), z.object({ base_url: z.string().url().optional(), api_key_env: z.string().optional() }))
    .default({}),
  /** Extra or overridden capability entries, keyed by "provider:model". Validated by the registry. */
  models: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
  log: z.object({ dir: z.string().optional(), enabled: z.boolean().default(true) }).prefault({}),
});
export type Config = z.infer<typeof ConfigSchema>;

export function defaultConfigPath(): string {
  return process.env.JUMPMASTER_CONFIG ?? join(homedir(), ".jumpmaster", "config.toml");
}

export function jumpmasterHome(): string {
  return process.env.JUMPMASTER_HOME ?? join(homedir(), ".jumpmaster");
}

export async function loadConfig(path = defaultConfigPath()): Promise<{ config: Config; path: string; exists: boolean }> {
  if (!existsSync(path)) return { config: ConfigSchema.parse({}), path, exists: false };
  const raw = parseToml(await readFile(path, "utf8"));
  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`invalid config ${path}:\n${issues}`);
  }
  return { config: parsed.data, path, exists: true };
}

export function parseConfig(toml: string): Config {
  return ConfigSchema.parse(parseToml(toml));
}

export const EXAMPLE_CONFIG = `# Jumpmaster configuration. Keys are read from the environment (or the macOS Keychain), never from this file.

[pilot]
model = "anthropic:claude-opus-5-5"      # provider:model
fallback = ["gemini:gemini-3.8-flash"]  # tried on rate limits, timeouts and refusals
mode = "auto"                            # auto | native | vision | text
reasoning = "default"                    # fast | default | thorough
# fast_loop = false                      # frames only on change, smaller frames, up to 3 actions per reply

[session]
mode = "auto"              # auto | step | guide
max_steps = 60
timeout_s = 600
max_cost_usd = 1.0
# confirm_countdown_s = 0  # 0 = risky actions wait for your answer. N > 0 approves after N silent seconds (opt-in).
# reflexes = true          # "scroll down", "copy", "switch window"… run locally, no model call (still checked by policy)

[policy]
extra_blocked_apps = []
extra_risky_words = []

[device]
# kind = "macos"           # macos | browser | fake (default: macos on a Mac, browser elsewhere)

# Any OpenAI-compatible service: only config, no code.
# [models."myollama:qwen3-vl:8b"]
# adapter = "openai-compatible"
# base_url = "http://localhost:11434/v1"
# input_modalities = ["text", "image"]
# action_interfaces = ["function-calling"]
# coordinate_space = "image-pixels"
`;
