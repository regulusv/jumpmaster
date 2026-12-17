import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Command, InvalidArgumentError } from "commander";
import { jumpmasterHome, defaultConfigPath, EXAMPLE_CONFIG, JsonlLogger, loadConfig, Session, type Config } from "@jumpmaster/core";
import { serveDevice, findChrome } from "@jumpmaster/device";
import { chooseMode, supportedModes, type DrivingMode, type ReasoningLevel, type SessionEvent } from "@jumpmaster/protocol";
import {
  ALL_TASKS,
  buildLeaderboard,
  CI_SEEDS,
  estimateRound,
  FAST_LOOP,
  HARNESS_VERSION,
  instructionFor,
  machineInfo,
  parseRecords,
  referenceModel,
  renderMarkdown,
  runBench,
  selectTasks,
  spliceReadme,
  Variants,
  verifyReference,
  type RunRecord,
} from "@jumpmaster/bench";
import { observeOptionsFor } from "@jumpmaster/providers";
import {
  apiKeyFor,
  benchModelFor,
  buildRegistry,
  defaultDeviceKind,
  demoDesktop,
  helperPath,
  MissingKeyError,
  openDevice,
  stopSwitchProblem,
  policyFrom,
  REPO_ROOT,
  slotFor,
  type DeviceKind,
} from "./assemble.ts";
import { bold, dim, green, printEvent, red, ttyConfirmer, yellow } from "./tty.ts";

const VERSION = HARNESS_VERSION;

const choice = <T extends string>(values: readonly T[]) => (v: string): T => {
  if (!values.includes(v as T)) throw new InvalidArgumentError(`expected one of: ${values.join(", ")}`);
  return v as T;
};
const int = (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new InvalidArgumentError("expected a positive integer");
  return n;
};
const collect = (v: string, prev: string[]) => [...prev, v];
const seedArg = (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new InvalidArgumentError("expected an integer seed (0 to 4294967295)");
  return n;
};

/** Held-out seeds: integers separated by spaces, commas or new lines; # starts a comment. Kept out of the repository. */
export function parseSeedsFile(text: string): number[] {
  const seeds = text
    .split("\n")
    .map((l) => l.replace(/#.*/, ""))
    .join(" ")
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((x) => seedArg(x));
  if (!seeds.length) throw new Error("the seeds file has no seeds");
  return seeds;
}

async function config(path?: string): Promise<Config> {
  return (await loadConfig(path)).config;
}

export async function main(argv: string[]): Promise<number> {
  let code = 0;
  const program = new Command()
    .name("jumpmaster")
    .description("Let any model drive your computer. Every model has public, reproducible scores.")
    .version(VERSION)
    .option("-c, --config <path>", "config file", defaultConfigPath())
    .showHelpAfterError();

  // ---------------- run ----------------
  program
    .command("run")
    .description("Give a model a task and let it drive")
    .argument("<task...>", "what to do, in plain words")
    .option("-m, --model <ref>", "model, e.g. anthropic:claude-opus-5-5 (default from config)")
    .option("--fallback <ref>", "fallback model (repeatable)", collect, [])
    .option("--mode <mode>", "auto | stream | native | vision | text (stream: one live connection, e.g. gemini:gemini-3.8-live)", choice(["auto", "stream", "native", "vision", "text"] as const))
    .option("--reasoning <level>", "fast | default | thorough", choice(["fast", "default", "thorough"] as const))
    .option("-d, --device <kind>", "macos | browser | fake", choice(["macos", "browser", "fake"] as const))
    .option("--url <url>", "browser device: start page")
    .option("--show", "browser device: show the window")
    .option("--step", "confirm every action")
    .option("--guide", "point and explain instead of acting")
    .option("--max-steps <n>", "stop after this many actions", int)
    .option("--fast-loop", "frames only on change, smaller frames, up to 3 actions per reply (native, vision, text)")
    .option("--no-reflexes", "send every message to the model, even \"scroll down\" or \"copy\"")
    .option("-y, --yes", "approve every confirmation (careful)")
    .option("--allow-no-stop-switch", "macOS: run even if the helper can't detect your input or double-Esc (careful)")
    .option("-v, --verbose", "print timings")
    .action(async (words: string[], o) => {
      code = await runCommand(words.join(" "), o, program.opts().config);
    });

  // ---------------- models ----------------
  program
    .command("models")
    .description("List known models, their driving modes and whether a key is set")
    .option("--json", "machine-readable output")
    .action(async (o: { json?: boolean }) => {
      const reg = buildRegistry(await config(program.opts().config));
      const rows = await Promise.all(
        reg.list().map(async (m) => ({
          ref: m.ref,
          name: m.displayName ?? m.model,
          modes: supportedModes(m).filter((x) => x !== "realtime"),
          status: m.status,
          key: m.apiKeyEnv ? ((await apiKeyFor(m)) ? "set" : `missing ${m.apiKeyEnv}`) : "not needed",
          price: m.pricing ? `$${m.pricing.inputPerMTok}/$${m.pricing.outputPerMTok} per MTok` : "",
        })),
      );
      if (o.json) return void console.log(JSON.stringify(rows, null, 2));
      for (const r of rows)
        console.log(`${bold(r.ref.padEnd(38))} ${r.modes.join(",").padEnd(20)} ${(r.status === "verified" ? green : yellow)(r.status.padEnd(10))} ${r.key.startsWith("missing") ? dim(r.key) : r.key}  ${dim(r.price)}`);
      console.log(dim("\nunverified = adapter not yet checked against the vendor's live API; names and prices may be wrong."));
    });

  // ---------------- doctor ----------------
  program
    .command("doctor")
    .description("Check this machine: Node, browser, config, keys, macOS helper and permissions")
    .action(async () => {
      code = await doctor(program.opts().config);
    });

  // ---------------- config ----------------
  program
    .command("init")
    .description("Write an example config file")
    .option("--force", "overwrite an existing file")
    .action(async (o: { force?: boolean }) => {
      const path = resolve(program.opts().config);
      if (existsSync(path) && !o.force) {
        console.log(`${path} already exists (use --force to overwrite).`);
        return;
      }
      await mkdir(join(path, ".."), { recursive: true });
      await writeFile(path, EXAMPLE_CONFIG, { mode: 0o600 });
      console.log(`Wrote ${path}`);
    });

  // ---------------- bench ----------------
  const bench = program.command("bench").description("Benchmark models on the public task set");
  bench
    .command("list")
    .description("List the scored tasks (32 basic, 8 realtime); instructions shown for seed 1")
    .action(() => {
      for (const t of ALL_TASKS) {
        const label = t.tier === "realtime" ? "realtime" : t.surface;
        console.log(`${bold(t.id)} ${t.slug.padEnd(22)} ${dim(label.padEnd(8))} ${instructionFor(t, Variants.forTask(t.id, 1))}`);
      }
    });
  bench
    .command("verify")
    .description("Run each canvas task's reference solution on several seeds (no model, no key): proves tasks and judges work")
    .argument("[tasks...]", "task ids, slugs, categories or tiers")
    .option("--seed <n>", "seed to verify (repeatable; default the CI seeds)", (v: string, prev: number[]) => [...prev, seedArg(v)], [] as number[])
    .option("--seeds-file <file>", "verify the seeds in this file (e.g. the held-out seeds, before a review round)")
    .action(async (filter: string[], o: { seed: number[]; seedsFile?: string }) => {
      const tasks = selectTasks(filter).filter((t) => t.surface === "canvas");
      const seeds = o.seedsFile ? parseSeedsFile(await readFile(o.seedsFile, "utf8")) : o.seed.length ? o.seed : CI_SEEDS;
      let bad = 0;
      for (const t of tasks)
        for (const seed of seeds) {
          const { result } = await verifyReference(t, { seed });
          console.log(`${result.pass ? green("✓") : red("✗")} ${t.id} ${t.slug} ${dim(`seed ${seed}`)} ${result.pass ? "" : red(result.reason)}`);
          if (!result.pass) bad++;
        }
      code = bad ? 1 : 0;
    });
  bench
    .command("estimate")
    .description("Estimate what a leaderboard round costs, before running it")
    .option("-m, --model <ref>", "model (repeatable)", collect, [])
    .option("--runs <n>", "runs per task", int, 3)
    .option("--tasks <list>", "comma-separated task filter")
    .action(async (o: { model: string[]; runs: number; tasks?: string }) => {
      const reg = buildRegistry(await config(program.opts().config));
      const tasks = selectTasks(o.tasks?.split(",") ?? []);
      const models = o.model.length ? o.model.map((r) => reg.resolve(r)) : reg.list().filter((m) => m.pricing);
      let total = 0;
      for (const m of models) {
        const e = estimateRound(m, tasks, o.runs);
        total += e.roundUsd;
        console.log(`${m.ref.padEnd(40)} ${e.priced ? `$${e.roundUsd.toFixed(2)}`.padStart(9) : "      n/a"}  ${dim(`${e.runs} runs, ~$${e.perRunUsd.toFixed(3)}/run${e.note ? `; ${e.note}` : ""}`)}`);
      }
      console.log(bold(`total ≈ $${total.toFixed(2)}`) + dim("  (rough: 12 turns per task, history cached; real costs are in the run records)"));
    });
  bench
    .command("run")
    .description("Run models on tasks; writes run records you can publish")
    .requiredOption("-m, --model <ref>", "model (repeatable); add @mode to pick a mode, e.g. qwen:qwen3-vl-plus@vision. mock:reference replays the reference solutions (no key)", collect, [])
    .option("--tasks <list>", "comma-separated task ids, slugs, categories, canvas/macos, or basic/realtime")
    .option("--runs <n>", "runs per task", int, 3)
    .option("--reasoning <level>", "fast | default | thorough", choice(["fast", "default", "thorough"] as const), "default")
    .option("--fast-loop", "drive with the fast loop; its runs are their own leaderboard row (e.g. native+fast)")
    .option("--seed <n>", "base seed: replays a round's data exactly (default: fresh seeds, recorded per run)", seedArg)
    .option("--seeds-file <file>", "held-out seeds for a review round, used in order for each model (keep this file out of the repository)")
    .option("--out <dir>", "output folder", join("runs", new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")))
    .option("--mac", "also run the macOS tasks (needs the helper and permissions)")
    .option("--show", "show the browser window")
    .action(async (o: BenchRunOpts) => {
      code = await benchRun(o, program.opts().config);
    });
  bench
    .command("report")
    .description("Build the leaderboard from run folders")
    .argument("<dirs...>", "folders containing records.jsonl")
    .option("--json <file>", "write leaderboard JSON here")
    .option("--readme <file>", "update the table between the leaderboard markers in this README")
    .option("--lang <lang>", "en | zh", choice(["en", "zh"] as const), "en")
    .option("--with-realtime", "show the Realtime and Reaction columns (their deadlines are not calibrated with real models yet)")
    .action(async (dirs: string[], o: { json?: string; readme?: string; lang: "en" | "zh"; withRealtime?: boolean }) => {
      const records: RunRecord[] = [];
      for (const d of dirs) records.push(...parseRecords(await readFile(join(d, "records.jsonl"), "utf8")));
      const reg = buildRegistry(await config(program.opts().config));
      const board = buildLeaderboard(records, new Map(reg.list().map((m) => [m.ref, m])));
      for (const x of board.excluded) console.error(dim(`left out ${x.count} record(s): ${x.reason}`));
      const md = renderMarkdown(board, o.lang, { realtime: o.withRealtime });
      if (o.json) await writeFile(o.json, JSON.stringify(board, null, 2) + "\n");
      if (o.readme) await writeFile(o.readme, spliceReadme(await readFile(o.readme, "utf8"), md));
      console.log(md);
    });

  // ---------------- device ----------------
  const device = program.command("device").description("Device hosts (for development)");
  device
    .command("serve-fake")
    .description("Serve the demo fake device over stdio JSON-RPC (device protocol 1.1)")
    .action(async () => {
      await serveDevice(demoDesktop(), process.stdin, process.stdout);
    });

  try {
    await program.parseAsync(argv);
  } catch (err) {
    console.error(red(err instanceof MissingKeyError ? err.message : `error: ${(err as Error).message}`));
    return 1;
  }
  return code;
}

interface RunOpts {
  model?: string;
  fallback: string[];
  mode?: DrivingMode | "auto";
  reasoning?: ReasoningLevel;
  device?: DeviceKind;
  url?: string;
  show?: boolean;
  step?: boolean;
  guide?: boolean;
  maxSteps?: number;
  fastLoop?: boolean;
  /** commander: --no-reflexes sets this to false. */
  reflexes?: boolean;
  yes?: boolean;
  allowNoStopSwitch?: boolean;
  verbose?: boolean;
}

async function runCommand(task: string, o: RunOpts, configPath: string): Promise<number> {
  const cfg = await config(configPath);
  const reg = buildRegistry(cfg);
  const primary = reg.resolve(o.model ?? cfg.pilot.model);
  const fallbacks = (o.fallback.length ? o.fallback : cfg.pilot.fallback).map((r) => reg.resolve(r));
  const kind = o.device ?? defaultDeviceKind(cfg);
  const dev = await openDevice(cfg, { kind, url: o.url, show: o.show, onStderr: (l) => o.verbose && console.error(dim(`[helper] ${l}`)) });
  const logger = cfg.log.enabled ? new JsonlLogger(cfg.log.dir ?? join(jumpmasterHome(), "logs"), `${Date.now()}`) : undefined;
  try {
    const hello = await dev.hello();
    const stopProblem = stopSwitchProblem(kind, hello.capabilities);
    if (stopProblem && !o.allowNoStopSwitch) {
      console.error(red(`✗ ${stopProblem}`));
      return 2;
    }
    if (stopProblem) console.log(yellow(`! running without a stop switch (--allow-no-stop-switch): only Ctrl+C here stops it`));
    const d = hello.displays[0]!;
    const environment = `${hello.platform}, ${d.bounds.width}x${d.bounds.height} screen`;
    const choiceMade = chooseMode(primary, o.mode ?? cfg.pilot.mode, { deviceHasAx: hello.capabilities.accessibilityTree });
    if (choiceMade.downgradedFrom) console.log(yellow(`↓ ${primary.ref}: ${choiceMade.downgradedFrom} → ${choiceMade.mode} (${choiceMade.reason})`));
    const mode = choiceMade.mode;
    const reasoning = o.reasoning ?? cfg.pilot.reasoning;
    // Fast loop for native, vision and text driving (the streaming interface is separate, M2).
    const fastLoop = (o.fastLoop ?? cfg.pilot.fast_loop) ? FAST_LOOP : undefined;
    const slotOpts = { mode, reasoning, environment, systemPrompt: cfg.pilot.system_prompt, fastLoop };
    const slots = [await slotFor(primary, slotOpts)];
    for (const f of fallbacks) {
      // A streaming primary falls back to an ordinary turn-based model in its own best mode.
      if (mode === "stream") {
        try {
          const m = chooseMode(f, "auto", { deviceHasAx: hello.capabilities.accessibilityTree }).mode;
          slots.push(await slotFor(f, { ...slotOpts, mode: m, fastLoop: undefined }));
        } catch (err) {
          console.log(yellow(`skipping fallback ${f.ref}: ${(err as Error).message}`));
        }
        continue;
      }
      if (!supportedModes(f).includes(mode)) {
        console.log(yellow(`skipping fallback ${f.ref}: it cannot drive in ${mode} mode`));
        continue;
      }
      try {
        slots.push(await slotFor(f, slotOpts));
      } catch (err) {
        console.log(yellow(`skipping fallback ${f.ref}: ${(err as Error).message}`));
      }
    }
    const s = cfg.session;
    const session = new Session({
      device: dev,
      pilots: slots,
      drivingMode: mode,
      sessionMode: o.guide ? "guide" : o.step ? "step" : s.mode,
      policy: policyFrom(cfg),
      confirmer: ttyConfirmer({ yes: o.yes }),
      observe: observeOptionsFor(primary, mode, { fastLoop: !!fastLoop }),
      fastLoop,
      stream: mode === "stream" ? { fps: primary.realtime?.maxFps ?? 1 } : undefined,
      reflexes: o.reflexes !== false && s.reflexes,
      maxSteps: o.maxSteps ?? s.max_steps,
      maxTurns: s.max_turns,
      timeoutMs: s.timeout_s * 1000,
      maxCostUsd: s.max_cost_usd,
      confirmCountdownMs: s.confirm_countdown_s * 1000,
      autoResumeAfterMs: s.auto_resume_s === undefined ? undefined : s.auto_resume_s * 1000,
      onEvent: (e: SessionEvent) => {
        logger?.write(e);
        printEvent(e, o.verbose);
      },
    });
    let interrupts = 0;
    const onSigint = () => {
      if (++interrupts > 1) process.exit(130);
      console.log(yellow("\nstopping… (Ctrl+C again to quit now)"));
      session.stop();
    };
    process.on("SIGINT", onSigint);
    const outcome = await session.run(task);
    process.off("SIGINT", onSigint);
    const ok = outcome.status === "success";
    console.log(
      `${ok ? green("✓") : red("✗")} ${outcome.status}: ${outcome.summary}\n` +
        dim(`${outcome.steps} actions · ${outcome.turns} turns · ${(outcome.durationMs / 1000).toFixed(1)}s · $${outcome.costUsd.toFixed(3)}${logger ? ` · log ${logger.path}` : ""}`),
    );
    return ok ? 0 : 1;
  } finally {
    await logger?.close();
    await dev.close().catch(() => {});
  }
}

interface BenchRunOpts {
  model: string[];
  tasks?: string;
  runs: number;
  reasoning: ReasoningLevel;
  fastLoop?: boolean;
  seed?: number;
  seedsFile?: string;
  out: string;
  mac?: boolean;
  show?: boolean;
}

async function benchRun(o: BenchRunOpts, configPath: string): Promise<number> {
  if (o.seed !== undefined && o.seedsFile) throw new Error("use --seed or --seeds-file, not both");
  const cfg = await config(configPath);
  const reg = buildRegistry(cfg);
  const models = [];
  for (const spec of o.model) {
    const [ref, mode] = spec.split("@") as [string, DrivingMode | undefined];
    if (ref === "mock:reference") {
      models.push(referenceModel());
      continue;
    }
    models.push(await benchModelFor(reg.resolve(ref), mode ?? "auto", o.reasoning, { fastLoop: o.fastLoop }));
  }
  const tasks = selectTasks(o.tasks?.split(",") ?? []);
  if (!o.mac && tasks.some((t) => t.surface === "macos")) console.log(dim("macOS tasks skipped (add --mac on a Mac with the helper built)."));
  if (o.mac && process.platform !== "darwin") throw new Error("--mac needs a Mac");
  const bin = o.mac ? helperPath(cfg) : undefined;
  if (o.mac && !bin) throw new Error("jumpmaster-helper not found; build native/macos-helper first");
  await mkdir(o.out, { recursive: true });
  const perModel = tasks.filter((t) => o.mac || t.surface === "canvas").length * o.runs;
  const n = models.length * perModel;
  const heldOutSeeds = o.seedsFile ? parseSeedsFile(await readFile(o.seedsFile, "utf8")) : undefined;
  if (heldOutSeeds && heldOutSeeds.length < perModel)
    throw new Error(`the seeds file has ${heldOutSeeds.length} seeds; this round needs ${perModel} (one per task run)`);
  console.log(`${n} runs → ${o.out}${heldOutSeeds ? dim(" (held-out seeds)") : o.seed !== undefined ? dim(` (base seed ${o.seed})`) : ""}`);
  const ac = new AbortController();
  process.on("SIGINT", () => ac.abort());
  const records = await runBench(
    { models, tasks, runs: o.runs },
    {
      outDir: o.out,
      seed: o.seed,
      heldOutSeeds,
      headless: !o.show,
      signal: ac.signal,
      macDevice: bin
        ? async () => {
            // The benchmark never runs on the real desktop without a working stop switch.
            const dev = await openDevice(cfg, { kind: "macos" });
            const problem = stopSwitchProblem("macos", (await dev.hello()).capabilities);
            if (problem) {
              await dev.close().catch(() => {});
              throw new Error(problem.replace(/,? or pass --allow-no-stop-switch.*$/, "."));
            }
            return dev;
          }
        : undefined,
      onRecord: (r) => console.log(`${r.pass ? green("✓") : red("✗")} ${r.model} ${r.task} #${r.run} ${dim(`seed ${r.seed ?? "–"} · ${r.status} · ${r.steps} steps · ${(r.durationMs / 1000).toFixed(1)}s · $${r.costUsd.toFixed(3)}`)} ${r.pass ? "" : dim(r.reason)}`),
    },
  );
  // Local summary of this round. Mock models are listed (unranked) so self-checks show up; the
  // published board comes from `bench report`, which never lists them.
  const board = buildLeaderboard(records, new Map(reg.list().map((m) => [m.ref, m])), { runsPerTask: o.runs, includeMock: true });
  await writeFile(join(o.out, "leaderboard.json"), JSON.stringify(board, null, 2) + "\n");
  console.log("\n" + renderMarkdown(board, "en", { realtime: true }));
  return 0;
}

async function doctor(configPath: string): Promise<number> {
  let problems = 0;
  const ok = (m: string) => console.log(`${green("✓")} ${m}`);
  const warn = (m: string) => console.log(`${yellow("!")} ${m}`);
  const bad = (m: string) => (problems++, console.log(`${red("✗")} ${m}`));
  const mi = machineInfo();
  ok(`Jumpmaster ${VERSION} · Node ${mi.node} · ${mi.os} ${mi.arch}`);
  const [maj, min] = process.versions.node.split(".").map(Number) as [number, number];
  if (maj < 22 || (maj === 22 && min < 18)) bad("Node 22.18+ is required");
  let cfg: Config | undefined;
  try {
    const loaded = await loadConfig(configPath);
    cfg = loaded.config;
    loaded.exists ? ok(`config ${loaded.path}`) : warn(`no config at ${loaded.path} (defaults in use; \`jumpmaster init\` writes one)`);
  } catch (err) {
    bad(`config: ${(err as Error).message}`);
  }
  cfg ??= (await loadConfig(join(REPO_ROOT, "does-not-exist.toml"))).config;
  const chrome = cfg.device.chrome_path ?? findChrome();
  chrome ? ok(`browser device: ${chrome}`) : warn("no Chrome/Chromium found: the browser device and canvas benchmark need one (set JUMPMASTER_CHROME)");
  const reg = buildRegistry(cfg);
  try {
    const m = reg.resolve(cfg.pilot.model);
    (await apiKeyFor(m)) || !m.apiKeyEnv ? ok(`pilot ${m.ref}: key found`) : bad(`pilot ${m.ref}: ${m.apiKeyEnv} is not set`);
    if (m.status !== "verified") warn(`pilot ${m.ref} adapter is ${m.status}`);
  } catch (err) {
    bad(`pilot: ${(err as Error).message}`);
  }
  if (process.platform === "darwin") {
    const bin = helperPath(cfg);
    if (!bin) bad("macOS helper not built (cd native/macos-helper && swift build -c release)");
    else {
      ok(`macOS helper ${bin}`);
      try {
        const dev = await openDevice(cfg, { kind: "macos" });
        const h = await dev.hello();
        const p = h.permissions;
        p?.screenRecording ? ok("Screen Recording permission") : bad("Screen Recording permission missing (System Settings → Privacy & Security)");
        p?.accessibility ? ok("Accessibility permission") : bad("Accessibility permission missing (System Settings → Privacy & Security)");
        p?.inputMonitoring ? ok("Input Monitoring permission (human-input pause, double-Esc stop)") : bad("Input Monitoring permission missing: no pause-on-touch or double-Esc stop, so `jumpmaster run` refuses the real desktop");
        const stop = stopSwitchProblem("macos", h.capabilities);
        if (p?.inputMonitoring && stop) bad(`helper event tap not running: ${stop}`);
        await dev.close();
      } catch (err) {
        bad(`macOS helper failed: ${(err as Error).message}`);
      }
    }
  } else warn("not a Mac: only the browser and fake devices are available here");
  console.log(problems ? red(`${problems} problem(s)`) : green("all good"));
  return problems ? 1 : 0;
}
