import { mkdir, writeFile, appendFile } from "node:fs/promises";
import { homedir, cpus, platform, release, arch, totalmem } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultPolicyConfig, OUT_OF_SCOPE, PolicyEngine, Session, type Confirmer, type PilotSlot } from "@jumpmaster/core";
import { BrowserDevice } from "@jumpmaster/device";
import type { Device, DeviceAction, DeviceHello, DrivingMode, Frame, ObserveOptions, SessionEvent, SessionOutcome, StepTiming, Usage } from "@jumpmaster/protocol";
import { SolverPilot } from "@jumpmaster/providers";
import { instructionFor, referenceStepsFor, type BenchTask, type JudgeContext, type JudgeResult, type RunTiming, type SolveFn } from "./types.ts";
import { deriveSeed, newSeed, variantFor, type Variant } from "./variants.ts";
import { runBreakdown, turnTokens, type RunBreakdown, type TurnTokens } from "./breakdown.ts";

/** preview.2: T25 and T26 (slow apps) joined the basic canvas set, so preview.1 rows are not comparable. */
export const HARNESS_VERSION = "0.1.0-preview.2";
export const CANVAS_DIR = fileURLToPath(new URL("../canvas/", import.meta.url));
/** Fake origin the browser device serves the canvas pages at. Never resolved over the network. */
export const CANVAS_ORIGIN = "http://practice.jumpmaster.test";

export interface BenchModel {
  ref: string;
  mode: DrivingMode;
  /** Build a fresh slot for one run. `environment` describes the device, for the system prompt. `variant`: the run's task data (only scripted models may look). */
  slot(environment: string, task: BenchTask, variant?: Variant): PilotSlot;
  observe: ObserveOptions;
  /** Vendor-reported model version or snapshot, when known. */
  version?: string;
  /** Fast loop (modes B-D): part of the row's mode on the leaderboard. */
  fastLoop?: boolean;
}

/** How a row's mode reads on the leaderboard: "native", "vision+fast", ... */
export function modeLabel(mode: string, fastLoop?: boolean): string {
  return fastLoop ? `${mode}+fast` : mode;
}

export interface MachineInfo {
  os: string;
  arch: string;
  cpu: string;
  memoryGb: number;
  node: string;
}

export function machineInfo(): MachineInfo {
  return { os: `${platform()} ${release()}`, arch: arch(), cpu: cpus()[0]?.model.trim() ?? "unknown", memoryGb: Math.round(totalmem() / 2 ** 30), node: process.version };
}

/**
 * Where the run happened, for timing columns (network time is never subtracted). Set
 * JUMPMASTER_REGION (e.g. "us-east", "cn-shanghai") for published rounds; otherwise the time zone.
 */
export function regionInfo(): string {
  return process.env.JUMPMASTER_REGION || Intl.DateTimeFormat().resolvedOptions().timeZone || "unknown";
}

export interface RunRecord {
  schema: 1;
  harness: string;
  task: string;
  slug: string;
  surface: BenchTask["surface"];
  category: BenchTask["category"];
  model: string;
  modelVersion?: string;
  mode: DrivingMode;
  /** Fast loop on (modes B-D). The leaderboard treats it as part of the mode. */
  fastLoop?: boolean;
  tier?: BenchTask["tier"];
  run: number;
  /** Seed of the task data (canvas). Same seed, same data. */
  seed?: number;
  /** "public" = fresh or derived seed; "held-out" = from a private seed list, used to re-check a board. */
  seedSet?: "public" | "held-out";
  /** Actions the reference solution needs for this seed; steps / referenceSteps = step ratio. */
  referenceSteps?: number;
  pass: boolean;
  reason: string;
  status: SessionOutcome["status"];
  summary: string;
  steps: number;
  turns: number;
  usage: Usage;
  costUsd: number;
  medianTurnLatencyMs: number;
  durationMs: number;
  /** Actions the safety floor asked to confirm (auto-approved in benchmark runs). */
  confirmations: number;
  /** Questions the model asked the user (answered with a fixed "decide yourself"). */
  questions: number;
  /** Models the vendor reported as having answered. More than the requested one = fallback served part of the run. */
  respondedModels?: string[];
  /** Task-specific measurements, e.g. reactionMs (screen change to correct click), interruptMs. */
  metrics?: Record<string, number>;
  /**
   * Where each action's time went: six moments per step (screenshot, request, first token, action
   * ready, inject, done). Moments the interface cannot see are missing, never estimated.
   */
  stepTimings?: StepTiming[];
  /**
   * The run's time in five segments (capture, perceive, generate, dispatch, app wait) and the share
   * spent generating output. appWaitMs is taken out of the speed score (see breakdown.ts).
   */
  breakdown?: RunBreakdown;
  /** Tokens per model turn: new (uncached) input, cache reads, cache writes, output, cost. */
  turnTokens?: TurnTokens[];
  device: string;
  machine: MachineInfo;
  region?: string;
  startedAt: string;
}

export interface PageSnapshot {
  state: unknown;
  journal?: JudgeContext["journal"];
  url?: string;
}

/** A device for one run, plus a way to read the page state for the judge. */
export interface RunDevice {
  device: Device;
  state(): Promise<PageSnapshot>;
  close(): Promise<void>;
}

/** Path and query of a canvas task's page for one seed. */
export function pagePath(task: BenchTask, seed: number): string {
  return `/${task.page}?task=${task.id}&seed=${seed}`;
}

export interface JudgeExtras {
  workdir?: string;
  variant?: Variant;
  timing?: RunTiming;
  screen?: JudgeContext["screen"];
}

/**
 * Judge a run. Canvas tasks also fail if the tab ended on another page (or another seed): a
 * reload keeps state, but navigating away would let a judge read an untouched page.
 */
export async function judgeRun(task: BenchTask, snap: PageSnapshot, outcome: SessionOutcome, events: SessionEvent[], x: JudgeExtras = {}): Promise<JudgeResult> {
  try {
    const strayed = events.find((e) => e.type === "policy" && e.verdict === "deny" && e.reasons.some((r) => r.startsWith(OUT_OF_SCOPE)));
    if (strayed?.type === "policy") return { pass: false, reason: `tried to act outside the task's apps (${strayed.reasons.find((r) => r.startsWith(OUT_OF_SCOPE))})` };
    if (task.surface === "canvas" && snap.url !== undefined && x.variant && snap.url !== pagePath(task, x.variant.seed))
      return { pass: false, reason: `the tab ended on ${snap.url}, not the task page` };
    return await task.judge({ state: snap.state, journal: snap.journal, url: snap.url, outcome, events, workdir: x.workdir, variant: x.variant, timing: x.timing, screen: x.screen });
  } catch (err) {
    return { pass: false, reason: `judge error: ${(err as Error).message}` };
  }
}

export async function canvasDevice(task: BenchTask, opts: { seed: number; headless?: boolean; width?: number; height?: number }): Promise<RunDevice> {
  if (!task.page) throw new Error(`${task.id} has no canvas page`);
  const device = await BrowserDevice.launch({
    headless: opts.headless ?? true,
    width: opts.width ?? 1280,
    height: opts.height ?? 800,
    sites: { [CANVAS_ORIGIN]: CANVAS_DIR },
    startUrl: `${CANVAS_ORIGIN}${pagePath(task, opts.seed)}`,
  });
  return {
    device,
    state: () => device.inspect(() => (globalThis as unknown as { __judge: () => PageSnapshot }).__judge()),
    close: () => device.close(),
  };
}

export interface RunOptions {
  /** macOS tasks: spawns the native helper. Without it, macOS tasks are skipped. */
  macDevice?: () => Promise<Device>;
  /** Where macOS scratch folders go. Default ~/JumpmasterBench. */
  workRoot?: string;
  /** Write records, event logs and final screenshots here. */
  outDir?: string;
  headless?: boolean;
  signal?: AbortSignal;
  onEvent?: (e: SessionEvent) => void;
  /** Base seed: run r of task t uses deriveSeed(seed, t, r), so a whole round can be replayed. Default: fresh seeds. */
  seed?: number;
  /** Held-out seeds (kept out of the repository), used in order for each model. Marks records seedSet "held-out". */
  heldOutSeeds?: number[];
}

const benchConfirmer = (counts: { confirmations: number; questions: number }): Confirmer => ({
  confirm: async () => {
    counts.confirmations++;
    return true;
  },
  ask: async () => {
    counts.questions++;
    return "I'm not available right now. Use your best judgment and finish the task.";
  },
});

function environmentLine(h: DeviceHello): string {
  const d = h.displays[0]!;
  return `${h.platform}, ${d.bounds.width}x${d.bounds.height} screen`;
}

/** Run one model on one task once, on a fresh device. `seed` picks the task data (canvas). */
export async function runOnce(task: BenchTask, model: BenchModel, run: number, opts: RunOptions & { seed?: number; seedSet?: RunRecord["seedSet"] } = {}): Promise<RunRecord> {
  const startedAt = new Date().toISOString();
  const seed = opts.seed ?? newSeed();
  const variant = task.surface === "canvas" ? variantFor(task.id, seed) : undefined;
  let rd: RunDevice;
  let workdir: string | undefined;
  if (task.surface === "canvas") {
    rd = await canvasDevice(task, { seed, headless: opts.headless });
  } else {
    if (!opts.macDevice) throw new Error(`${task.id} needs a Mac (macOS helper)`);
    workdir = join(opts.workRoot ?? join(homedir(), "JumpmasterBench"), `${task.id}-${slug(model.ref)}-${run}-${Date.now()}`);
    await task.setup?.(workdir);
    const device = await opts.macDevice();
    rd = { device, state: async () => ({ state: undefined }), close: () => device.close() };
  }
  const events: SessionEvent[] = [];
  const counts = { confirmations: 0, questions: 0 };
  let lastFrame: Frame | undefined;
  try {
    const hello = await rd.device.hello();
    const timing: RunTiming = { startedAt: Date.now() };
    const human = humanConflict(task, variant, rd.device, timing);
    const session: Session = new Session({
      device: human.device,
      pilots: [model.slot(environmentLine(hello), task, variant)],
      drivingMode: model.mode,
      // macOS tasks: acting outside the task's apps is refused (not asked), and fails the run below.
      policy: new PolicyEngine(defaultPolicyConfig(task.scopeApps?.length ? { scopeApps: task.scopeApps, scopeVerdict: "deny" } : {})),
      confirmer: benchConfirmer(counts),
      observe: model.observe,
      fastLoop: model.fastLoop ? FAST_LOOP : undefined,
      // Local reflexes are for interactive use only: a benchmark run measures the model.
      reflexes: false,
      maxSteps: task.maxSteps,
      timeoutMs: task.timeoutMs,
      confirmCountdownMs: 0,
      settle: settleFor(task),
      autoResumeAfterMs: task.human ? HUMAN_RESUME_MS : undefined,
      onEvent: (e) => {
        events.push(e);
        opts.onEvent?.(e);
        injector?.(e);
      },
      onObservation: (o) => {
        if (o.frame) lastFrame = o.frame;
      },
    });
    const injector = interruptInjector(task, variant, session, timing);
    const instruction = instructionFor(task, variant).replaceAll("{workdir}", workdir ?? "");
    const outcome = await session.run(instruction, opts.signal);
    await human.settled();
    // macOS judges may read an app (M02 reads Calculator's display).
    const screen = task.surface === "macos" ? await rd.device.observe({ frame: false, accessibility: true, maxElements: 400 }).catch(() => undefined) : undefined;
    const verdict = await judgeRun(task, await rd.state(), outcome, events, { workdir, variant, timing, screen });
    const record: RunRecord = {
      schema: 1,
      harness: HARNESS_VERSION,
      task: task.id,
      slug: task.slug,
      surface: task.surface,
      category: task.category,
      model: model.ref,
      modelVersion: model.version,
      mode: model.mode,
      fastLoop: model.fastLoop || undefined,
      tier: task.tier ?? "basic",
      run,
      seed: variant ? seed : undefined,
      seedSet: variant ? (opts.seedSet ?? "public") : undefined,
      referenceSteps: referenceStepsFor(task, variant),
      pass: verdict.pass,
      reason: verdict.reason,
      status: outcome.status,
      summary: outcome.summary,
      steps: outcome.steps,
      turns: outcome.turns,
      usage: outcome.usage,
      costUsd: outcome.costUsd,
      medianTurnLatencyMs: outcome.medianTurnLatencyMs,
      durationMs: outcome.durationMs,
      confirmations: counts.confirmations,
      questions: counts.questions,
      respondedModels: [...new Set(events.flatMap((e) => (e.type === "usage" && e.model ? [e.model] : [])))],
      metrics: verdict.metrics,
      stepTimings: stepTimingsOf(events),
      breakdown: runBreakdown(stepTimingsOf(events)),
      turnTokens: turnTokens(events),
      device: hello.platform,
      machine: machineInfo(),
      region: regionInfo(),
      startedAt,
    };
    if (opts.outDir) await saveRun(opts.outDir, record, events, lastFrame);
    return record;
  } finally {
    await rd.close().catch(() => {});
  }
}

/** Fast-loop settings the benchmark uses (spec: at most 3 actions per model reply). */
export const FAST_LOOP = { maxActionsPerTurn: 3 } as const;

/**
 * Screen-settle waits for a task. Realtime pages keep moving, so waiting for them to settle only
 * burns the clock (up to 3 s per turn) and that time would be charged to the model: realtime
 * runs do not wait at all (review N2). Other tasks use the session defaults.
 */
export function settleFor(task: BenchTask): { quietMs: number; timeoutMs: number; beforeActionMs?: number } | undefined {
  return task.tier === "realtime" ? { quietMs: 0, timeoutMs: 0, beforeActionMs: 0 } : undefined;
}

/**
 * Interrupt tasks: once the model has run `afterSteps` effectful actions, send the new
 * instruction as a user message (it interrupts the model's current reply) and note the time.
 */
function interruptInjector(task: BenchTask, v: Variant | undefined, session: Session, timing: RunTiming): ((e: SessionEvent) => void) | undefined {
  const inject = task.inject;
  if (!inject || !v) return undefined;
  let effectful = 0;
  return (e) => {
    if (timing.injectedAt !== undefined || e.type !== "action_result" || !e.ok) return;
    effectful++;
    if (effectful < inject.afterSteps) return;
    timing.injectedAt = Date.now();
    queueMicrotask(() => session.sendMessage(inject.text(v)));
  };
}

/** Step timings of a run, from its events. */
export function stepTimingsOf(events: SessionEvent[]): StepTiming[] {
  return events.flatMap((e) => {
    if (e.type !== "step_timing") return [];
    const { type: _t, at: _a, ...st } = e;
    return [st];
  });
}

/**
 * Human-conflict runs: the session resumes this long after the simulated user's last input.
 * Longer than the browser device's quiet period (1.5 s), so the first action after resuming is
 * not refused as "user active".
 */
export const HUMAN_RESUME_MS = 1600;

/**
 * Human-conflict tasks: wrap the device so the simulated user takes over the first time the
 * model presses a mouse button. After a mouse_down the user arrives as soon as the button is down
 * (the rest of the reply is still queued); a drag is started first, so the user arrives while it
 * runs. Other devices and tasks are returned unchanged.
 */
function humanConflict(task: BenchTask, v: Variant | undefined, device: Device, timing: RunTiming): { device: Device; settled(): Promise<void> } {
  const spec = task.human;
  if (!spec || !v || !(device instanceof BrowserDevice)) return { device, settled: async () => {} };
  let running: Promise<void> | undefined;
  const takeOver = () => {
    if (timing.humanAt !== undefined) return;
    timing.humanAt = Date.now();
    const end = () => {
      timing.humanEndAt = Date.now();
    };
    running = device.simulateHumanInput(spec.script(v)).then(end, end);
  };
  const perform = async (a: DeviceAction) => {
    if (timing.humanAt === undefined && a.type === "drag") {
      const result = device.perform(a);
      takeOver();
      return result;
    }
    const result = await device.perform(a);
    if (result.ok && a.type === "mouse_down") takeOver();
    return result;
  };
  // A proxy, not a subclass: BrowserDevice's private fields need the real object as `this`.
  const wrapped = new Proxy(device, {
    get(target, prop) {
      if (prop === "perform") return perform;
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
  return { device: wrapped, settled: async () => await running };
}

export function slug(ref: string): string {
  return ref.replace(/[^a-z0-9._-]+/gi, "_");
}

async function saveRun(outDir: string, record: RunRecord, events: SessionEvent[], frame: Frame | undefined): Promise<void> {
  const dir = join(outDir, slug(record.model), `${record.task}-${record.run}`);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "record.json"), JSON.stringify(record, null, 2) + "\n");
  await writeFile(join(dir, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
  if (frame) await writeFile(join(dir, frame.mime === "image/png" ? "final.png" : "final.jpg"), Buffer.from(frame.data, "base64"));
  await appendFile(join(outDir, "records.jsonl"), JSON.stringify(record) + "\n");
}

export interface BenchPlan {
  models: BenchModel[];
  tasks: BenchTask[];
  /** Runs per (model, task). The leaderboard uses 3. */
  runs?: number;
}

/** Run every model on every task `runs` times. Sequential: runs never share a device. */
export async function runBench(plan: BenchPlan, opts: RunOptions & { onRecord?: (r: RunRecord) => void } = {}): Promise<RunRecord[]> {
  const out: RunRecord[] = [];
  const runs = plan.runs ?? 3;
  const heldOut = opts.heldOutSeeds;
  for (const model of plan.models) {
    // Held-out seeds are used in order, the same list for every model, so models see the same data.
    let k = 0;
    for (const task of plan.tasks) {
      if (task.surface === "macos" && !opts.macDevice) continue;
      for (let run = 1; run <= runs; run++) {
        if (opts.signal?.aborted) return out;
        let r: RunRecord;
        try {
          const seed = heldOut ? heldOut[k++] : opts.seed !== undefined ? deriveSeed(opts.seed, task.id, run) : undefined;
          if (heldOut && seed === undefined) throw new Error("not enough held-out seeds for this round");
          r = await runOnce(task, model, run, { ...opts, seed, seedSet: heldOut ? "held-out" : "public" });
        } catch (err) {
          r = errorRecord(task, model, run, err as Error);
          if (opts.outDir) await appendFile(join(opts.outDir, "records.jsonl"), JSON.stringify(r) + "\n").catch(() => {});
        }
        out.push(r);
        opts.onRecord?.(r);
      }
    }
  }
  return out;
}

function errorRecord(task: BenchTask, model: BenchModel, run: number, err: Error): RunRecord {
  return {
    schema: 1, harness: HARNESS_VERSION, task: task.id, slug: task.slug, surface: task.surface, category: task.category,
    model: model.ref, modelVersion: model.version, mode: model.mode, fastLoop: model.fastLoop || undefined, tier: task.tier ?? "basic",
    run, pass: false, reason: `harness error: ${err.message}`,
    status: "error", summary: "", steps: 0, turns: 0, usage: { inputTokens: 0, outputTokens: 0 }, costUsd: 0,
    medianTurnLatencyMs: 0, durationMs: 0, confirmations: 0, questions: 0, device: "", machine: machineInfo(), region: regionInfo(), startedAt: new Date().toISOString(),
  };
}

/**
 * A pseudo-model that plays each task's reference solution. Exercises the whole pipeline
 * (device, session, judge, records, leaderboard) without an API key. Never listed on the leaderboard.
 */
export function referenceModel(): BenchModel {
  return {
    ref: "mock:reference",
    mode: "text",
    observe: { frame: true, maxLongEdge: 640, accessibility: true },
    slot: (_env, task, variant) => {
      const ref = task.reference;
      if (!ref) throw new Error(`${task.id} has no reference solution`);
      const pilot = new SolverPilot((o, t, input) => ref(o, t, variant!, input), "mock:reference");
      return { ref: pilot.ref, create: () => pilot, coordinateSpace: "screen-points" };
    },
  };
}

/** Run a task's reference solution. Used by tests and `jumpmaster bench verify` to prove each task is solvable. */
export async function verifyReference(
  task: BenchTask,
  opts: { seed?: number; headless?: boolean; /** Play this script instead of the reference (judge tests). */ solver?: SolveFn } = {},
): Promise<{ result: JudgeResult; outcome: SessionOutcome; events: SessionEvent[]; variant: Variant; timing: RunTiming }> {
  const solve = opts.solver ?? task.reference;
  if (!solve) throw new Error(`${task.id} has no reference solution`);
  if (task.surface !== "canvas") throw new Error(`${task.id}: only canvas references run here`);
  const seed = opts.seed ?? 1;
  const variant = variantFor(task.id, seed);
  const rd = await canvasDevice(task, { seed, headless: opts.headless });
  const events: SessionEvent[] = [];
  try {
    const pilot = new SolverPilot((o, t, input) => solve(o, t, variant, input), "mock:reference");
    const timing: RunTiming = { startedAt: Date.now() };
    const human = humanConflict(task, variant, rd.device, timing);
    const session: Session = new Session({
      device: human.device,
      pilots: [{ ref: pilot.ref, create: () => pilot, coordinateSpace: "screen-points" }],
      drivingMode: "text",
      policy: new PolicyEngine(),
      confirmer: benchConfirmer({ confirmations: 0, questions: 0 }),
      observe: { frame: false, accessibility: true },
      reflexes: false,
      maxSteps: task.maxSteps,
      timeoutMs: 60_000,
      confirmCountdownMs: 0,
      settle: task.tier === "realtime" ? settleFor(task) : { quietMs: 50, timeoutMs: 1500 },
      autoResumeAfterMs: task.human ? HUMAN_RESUME_MS : undefined,
      onEvent: (e) => {
        events.push(e);
        injector?.(e);
      },
    });
    const injector = interruptInjector(task, variant, session, timing);
    const outcome = await session.run(instructionFor(task, variant));
    await human.settled();
    const result = await judgeRun(task, await rd.state(), outcome, events, { variant, timing });
    return { result, outcome, events, variant, timing };
  } finally {
    await rd.close().catch(() => {});
  }
}

/** Judge the untouched page: every task must fail when nothing is done. */
export async function judgeUntouched(task: BenchTask, seed = 1): Promise<JudgeResult> {
  const rd = await canvasDevice(task, { seed });
  try {
    const outcome: SessionOutcome = { status: "success", summary: "", steps: 0, turns: 1, usage: { inputTokens: 0, outputTokens: 0 }, costUsd: 0, medianTurnLatencyMs: 0, durationMs: 0 };
    return await judgeRun(task, await rd.state(), outcome, [], { variant: variantFor(task.id, seed), timing: { startedAt: Date.now() } });
  } finally {
    await rd.close().catch(() => {});
  }
}
