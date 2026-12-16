import { mkdir, writeFile, appendFile } from "node:fs/promises";
import { homedir, cpus, platform, release, arch, totalmem } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultPolicyConfig, OUT_OF_SCOPE, PolicyEngine, Session, type Confirmer, type PilotSlot } from "@anydive/core";
import { BrowserDevice } from "@anydive/device";
import type { Device, DeviceHello, DrivingMode, Frame, ObserveOptions, SessionEvent, SessionOutcome, Usage } from "@anydive/protocol";
import { SolverPilot } from "@anydive/providers";
import type { BenchTask, JudgeContext, JudgeResult, SolveFn } from "./types.ts";

export const HARNESS_VERSION = "0.1.0-preview.1";
export const CANVAS_DIR = fileURLToPath(new URL("../canvas/", import.meta.url));
/** Fake origin the browser device serves the canvas pages at. Never resolved over the network. */
export const CANVAS_ORIGIN = "http://practice.anydive.test";

export interface BenchModel {
  ref: string;
  mode: DrivingMode;
  /** Build a fresh slot for one run. `environment` describes the device, for the system prompt. */
  slot(environment: string, task: BenchTask): PilotSlot;
  observe: ObserveOptions;
  /** Vendor-reported model version or snapshot, when known. */
  version?: string;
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
  run: number;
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
  device: string;
  machine: MachineInfo;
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

/**
 * Judge a run. Canvas tasks also fail if the tab ended on another page: a reload keeps state, but
 * navigating away would let a judge read an untouched page.
 */
export async function judgeRun(task: BenchTask, snap: PageSnapshot, outcome: SessionOutcome, events: SessionEvent[], workdir?: string): Promise<JudgeResult> {
  try {
    const strayed = events.find((e) => e.type === "policy" && e.verdict === "deny" && e.reasons.some((r) => r.startsWith(OUT_OF_SCOPE)));
    if (strayed?.type === "policy") return { pass: false, reason: `tried to act outside the task's apps (${strayed.reasons.find((r) => r.startsWith(OUT_OF_SCOPE))})` };
    if (task.surface === "canvas" && snap.url !== undefined && snap.url !== `/${task.page}`)
      return { pass: false, reason: `the tab ended on ${snap.url}, not the task page` };
    return await task.judge({ state: snap.state, journal: snap.journal, url: snap.url, outcome, events, workdir });
  } catch (err) {
    return { pass: false, reason: `judge error: ${(err as Error).message}` };
  }
}

export async function canvasDevice(task: BenchTask, opts: { headless?: boolean; width?: number; height?: number } = {}): Promise<RunDevice> {
  if (!task.page) throw new Error(`${task.id} has no canvas page`);
  const device = await BrowserDevice.launch({
    headless: opts.headless ?? true,
    width: opts.width ?? 1280,
    height: opts.height ?? 800,
    sites: { [CANVAS_ORIGIN]: CANVAS_DIR },
    startUrl: `${CANVAS_ORIGIN}/${task.page}`,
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
  /** Where macOS scratch folders go. Default ~/AnyDiveBench. */
  workRoot?: string;
  /** Write records, event logs and final screenshots here. */
  outDir?: string;
  headless?: boolean;
  signal?: AbortSignal;
  onEvent?: (e: SessionEvent) => void;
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

/** Run one model on one task once, on a fresh device. */
export async function runOnce(task: BenchTask, model: BenchModel, run: number, opts: RunOptions = {}): Promise<RunRecord> {
  const startedAt = new Date().toISOString();
  let rd: RunDevice;
  let workdir: string | undefined;
  if (task.surface === "canvas") {
    rd = await canvasDevice(task, { headless: opts.headless });
  } else {
    if (!opts.macDevice) throw new Error(`${task.id} needs a Mac (macOS helper)`);
    workdir = join(opts.workRoot ?? join(homedir(), "AnyDiveBench"), `${task.id}-${slug(model.ref)}-${run}-${Date.now()}`);
    await task.setup?.(workdir);
    const device = await opts.macDevice();
    rd = { device, state: async () => ({ state: undefined }), close: () => device.close() };
  }
  const events: SessionEvent[] = [];
  const counts = { confirmations: 0, questions: 0 };
  let lastFrame: Frame | undefined;
  try {
    const hello = await rd.device.hello();
    const session = new Session({
      device: rd.device,
      pilots: [model.slot(environmentLine(hello), task)],
      drivingMode: model.mode,
      // macOS tasks: acting outside the task's apps is refused (not asked), and fails the run below.
      policy: new PolicyEngine(defaultPolicyConfig(task.scopeApps?.length ? { scopeApps: task.scopeApps, scopeVerdict: "deny" } : {})),
      confirmer: benchConfirmer(counts),
      observe: model.observe,
      maxSteps: task.maxSteps,
      timeoutMs: task.timeoutMs,
      confirmCountdownMs: 0,
      onEvent: (e) => {
        events.push(e);
        opts.onEvent?.(e);
      },
      onObservation: (o) => {
        if (o.frame) lastFrame = o.frame;
      },
    });
    const instruction = task.instruction.replaceAll("{workdir}", workdir ?? "");
    const outcome = await session.run(instruction, opts.signal);
    const verdict = await judgeRun(task, await rd.state(), outcome, events, workdir);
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
      run,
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
      device: hello.platform,
      machine: machineInfo(),
      startedAt,
    };
    if (opts.outDir) await saveRun(opts.outDir, record, events, lastFrame);
    return record;
  } finally {
    await rd.close().catch(() => {});
  }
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
  for (const model of plan.models)
    for (const task of plan.tasks) {
      if (task.surface === "macos" && !opts.macDevice) continue;
      for (let run = 1; run <= runs; run++) {
        if (opts.signal?.aborted) return out;
        let r: RunRecord;
        try {
          r = await runOnce(task, model, run, opts);
        } catch (err) {
          r = errorRecord(task, model, run, err as Error);
          if (opts.outDir) await appendFile(join(opts.outDir, "records.jsonl"), JSON.stringify(r) + "\n").catch(() => {});
        }
        out.push(r);
        opts.onRecord?.(r);
      }
    }
  return out;
}

function errorRecord(task: BenchTask, model: BenchModel, run: number, err: Error): RunRecord {
  return {
    schema: 1, harness: HARNESS_VERSION, task: task.id, slug: task.slug, surface: task.surface, category: task.category,
    model: model.ref, modelVersion: model.version, mode: model.mode, run, pass: false, reason: `harness error: ${err.message}`,
    status: "error", summary: "", steps: 0, turns: 0, usage: { inputTokens: 0, outputTokens: 0 }, costUsd: 0,
    medianTurnLatencyMs: 0, durationMs: 0, confirmations: 0, questions: 0, device: "", machine: machineInfo(), startedAt: new Date().toISOString(),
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
    slot: (_env, task) => {
      if (!task.reference) throw new Error(`${task.id} has no reference solution`);
      const pilot = new SolverPilot(task.reference, "mock:reference");
      return { ref: pilot.ref, create: () => pilot, coordinateSpace: "screen-points" };
    },
  };
}

/** Run a task's reference solution. Used by tests and `anydive bench verify` to prove each task is solvable. */
export async function verifyReference(
  task: BenchTask,
  opts: { headless?: boolean; /** Play this script instead of the reference (judge tests). */ solver?: SolveFn } = {},
): Promise<{ result: JudgeResult; outcome: SessionOutcome; events: SessionEvent[] }> {
  const solve = opts.solver ?? task.reference;
  if (!solve) throw new Error(`${task.id} has no reference solution`);
  if (task.surface !== "canvas") throw new Error(`${task.id}: only canvas references run here`);
  const rd = await canvasDevice(task, opts);
  const events: SessionEvent[] = [];
  try {
    const pilot = new SolverPilot(solve, "mock:reference");
    const session = new Session({
      device: rd.device,
      pilots: [{ ref: pilot.ref, create: () => pilot, coordinateSpace: "screen-points" }],
      drivingMode: "text",
      policy: new PolicyEngine(),
      confirmer: benchConfirmer({ confirmations: 0, questions: 0 }),
      observe: { frame: false, accessibility: true },
      maxSteps: task.maxSteps,
      timeoutMs: 60_000,
      confirmCountdownMs: 0,
      settle: { quietMs: 50, timeoutMs: 1500 },
      onEvent: (e) => events.push(e),
    });
    const outcome = await session.run(task.instruction);
    const result = await judgeRun(task, await rd.state(), outcome, events);
    return { result, outcome, events };
  } finally {
    await rd.close().catch(() => {});
  }
}

/** Judge the untouched page: every task must fail when nothing is done. */
export async function judgeUntouched(task: BenchTask): Promise<JudgeResult> {
  const rd = await canvasDevice(task);
  try {
    const outcome: SessionOutcome = { status: "success", summary: "", steps: 0, turns: 1, usage: { inputTokens: 0, outputTokens: 0 }, costUsd: 0, medianTurnLatencyMs: 0, durationMs: 0 };
    return await judgeRun(task, await rd.state(), outcome, []);
  } finally {
    await rd.close().catch(() => {});
  }
}
