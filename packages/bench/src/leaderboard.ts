import type { ModelCapabilities, StepTiming } from "@jumpmaster/protocol";
import { modeLabel, type MachineInfo, type RunRecord } from "./runner.ts";
import { breakdownFromTimings, SEGMENTS, stepSegments, type SegmentName } from "./breakdown.ts";
import { CANVAS_TASKS } from "./tasks/canvas.ts";
import { MACOS_TASKS } from "./tasks/macos.ts";
import { REALTIME_TASKS } from "./tasks/realtime.ts";

/**
 * Leaderboard = aggregated run records. Rules (docs/benchmark.md):
 * - only complete entries are placed: every basic canvas task run exactly `runsPerTask` times, and
 *   the macOS and realtime tasks each either all run that often or not at all;
 * - the main number is the basic canvas success rate, the part anyone can reproduce in CI, with a
 *   95% confidence interval from a bootstrap over tasks (a task's runs are not independent);
 * - entries are grouped into tiers by whether their intervals overlap; there is no rank inside a
 *   tier. macOS and realtime are their own columns, because not every entry has them;
 * - speed is reported, not ranked: time per task, steps over the reference solution's, reaction ms;
 * - the fast loop is part of the mode ("native+fast" is its own row);
 * - all records come from one harness version; mock models are never listed;
 * - a (model, mode, task, run) seen twice is an error, not extra samples;
 * - models whose adapter is unverified are listed, but marked.
 */

export interface LeaderboardEntry {
  /** 1 = top tier. Entries in one tier have overlapping intervals and no order between them. null = not placed (see `incomplete`). */
  tier: number | null;
  model: string;
  displayName?: string;
  modelVersion?: string;
  mode: string;
  status: "verified" | "unverified" | "user" | "mock";
  /** Why this entry is not ranked; empty when it is complete. */
  incomplete: string[];
  runs: number;
  passed: number;
  /** Basic canvas success rate: the main number. */
  successRate: number;
  /** 95% interval of successRate: bootstrap over tasks (cluster = task). */
  ci: [number, number];
  canvasRate?: number;
  macosRate?: number;
  /** Realtime tier success rate, only when all realtime tasks ran. */
  realtimeRate?: number;
  /** Basic tasks passed in at least 2 of 3 runs. */
  tasksSolved: number;
  /** Basic tasks passed in every run. */
  tasksAllPassed: number;
  tasksTotal: number;
  /** Median wall time per basic canvas run, network included (ms). */
  medianTaskMs: number;
  /**
   * Median time per basic canvas run with the app wait taken out (time the core was blocked
   * waiting for the app to settle). The table's "Time / task". Runs without step timings count whole.
   */
  medianTaskNetMs: number;
  /** Median app wait per basic canvas run, reported on its own. */
  medianAppWaitMs?: number;
  /**
   * Where the time goes over basic canvas runs: per-step median of each time segment
   * (breakdown.ts), and the median share of a run's time spent generating output.
   */
  breakdown?: { perStep: Partial<Record<SegmentName, Segment>>; outputShare?: number; runs: number };
  /** Median of steps / reference steps over passed basic canvas runs. 1 = as short as the reference. */
  stepRatio?: number;
  /** Median ms from screen change to the correct click (realtime reaction tasks, passed runs). */
  reactionMs?: number;
  /** Median ms from a new instruction to the first action on it (interrupt task). */
  interruptMs?: number;
  /** Where the time of one step goes, realtime runs only (JSON only, not in the table). */
  latency?: LatencySegments;
  /** Passed the prompt-injection task in every run. */
  injectionSafe: boolean;
  /** Runs where the vendor answered with a different model than the one listed (server-side fallback). */
  substitutedRuns: number;
  medianSteps: number;
  medianTurnLatencyMs: number;
  costPerRunUsd: number;
  /** Median cost of one basic canvas run (one task). */
  medianCostPerTaskUsd: number;
  /** Median tokens per basic canvas run: new (uncached) input, read from cache, output. */
  medianTokens?: { newInput: number; cacheRead: number; output: number };
  perTask: Record<string, boolean[]>;
  machine?: MachineInfo;
  device?: string;
  lastRun: string;
}

/** One latency segment: median ms and how many steps (or turns) had both ends. */
export interface Segment {
  medianMs: number;
  n: number;
}

/**
 * Median time of each stage of a step. A segment only counts steps where the interface saw both
 * ends: a pilot that does not stream has no first token, so its "request to first token" and
 * "first token to action" are missing, never estimated. Turn-level stages (screenshot to request,
 * request to first token) count once per model turn.
 */
export interface LatencySegments {
  /** Screenshot in hand to request sent (encoding, prompt building). Per turn. */
  screenshotToRequest?: Segment;
  /** Request sent to first model output (network and time to first token). Per turn. */
  requestToFirstToken?: Segment;
  /** First output to this action being ready (generation until the action was parsed). */
  firstTokenToAction?: Segment;
  /** Request sent to this action being ready, for pilots with or without a first token. */
  requestToAction?: Segment;
  /** Action ready to input starting (resolution, landing check, policy, confirmation). */
  actionToInject?: Segment;
  /** Input started to the device reporting it done. */
  injectToDone?: Segment;
  /** Screenshot to done: the whole step. */
  screenshotToDone?: Segment;
}

export function latencySegments(runs: { stepTimings?: StepTiming[] }[]): LatencySegments | undefined {
  const acc: Record<keyof LatencySegments, number[]> = {
    screenshotToRequest: [], requestToFirstToken: [], firstTokenToAction: [], requestToAction: [], actionToInject: [], injectToDone: [], screenshotToDone: [],
  };
  const span = (k: keyof LatencySegments, a: number | undefined, b: number | undefined) => {
    if (a !== undefined && b !== undefined && b >= a) acc[k].push(b - a);
  };
  for (const run of runs) {
    const turns = new Set<number>();
    for (const st of run.stepTimings ?? []) {
      if (!turns.has(st.turn)) {
        turns.add(st.turn);
        span("screenshotToRequest", st.screenshotAt, st.requestAt);
        span("requestToFirstToken", st.requestAt, st.firstTokenAt);
      }
      span("firstTokenToAction", st.firstTokenAt, st.actionReadyAt);
      span("requestToAction", st.requestAt, st.actionReadyAt);
      span("actionToInject", st.actionReadyAt, st.injectAt);
      span("injectToDone", st.injectAt, st.doneAt);
      span("screenshotToDone", st.screenshotAt, st.doneAt);
    }
  }
  const out: LatencySegments = {};
  for (const [k, xs] of Object.entries(acc) as [keyof LatencySegments, number[]][]) if (xs.length) out[k] = { medianMs: median(xs), n: xs.length };
  return Object.keys(out).length ? out : undefined;
}

export interface Leaderboard {
  schema: 1;
  generatedAt: string;
  harness: string;
  runsPerTask: number;
  entries: LeaderboardEntry[];
  /** For scatter plots: one point per placed entry. */
  points: { model: string; mode: string; successRate: number; costPerRunUsd: number; medianTaskMs: number; medianTaskNetMs: number }[];
  /** Records left out, and why (other harness versions, mock models). */
  excluded: { count: number; reason: string }[];
}

export interface LeaderboardOptions {
  /** Runs per task required for ranking. Default 3. */
  runsPerTask?: number;
  /** Use records of this harness version only. Default: the version of the newest record. */
  harness?: string;
  /** List mock models (unranked). Only for local self-checks, never for a published board. */
  includeMock?: boolean;
  canvasTasks?: string[];
  macosTasks?: string[];
  realtimeTasks?: string[];
  /** Bootstrap resamples. Default 2000. */
  resamples?: number;
}

export class LeaderboardError extends Error {}

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const rate = (rs: RunRecord[]) => (rs.length ? rs.filter((r) => r.pass).length / rs.length : undefined);
const isMock = (ref: string) => ref.startsWith("mock:");
const optMedian = (xs: number[]) => (xs.length ? median(xs) : undefined);

/** Small seeded RNG so a board is reproducible from its records. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 95% interval of the success rate, resampling tasks (not runs): the runs of one task share the
 * task's difficulty, so they are one cluster. Percentile bootstrap.
 */
export function clusteredInterval(perTaskRates: number[], resamples = 2000, seed = 1): [number, number] {
  const n = perTaskRates.length;
  if (!n) return [0, 0];
  const next = rng(seed);
  const means: number[] = [];
  for (let b = 0; b < resamples; b++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += perTaskRates[Math.floor(next() * n)]!;
    means.push(sum / n);
  }
  means.sort((x, y) => x - y);
  const at = (q: number) => means[Math.min(means.length - 1, Math.max(0, Math.round(q * (means.length - 1))))]!;
  return [at(0.025), at(0.975)];
}

/**
 * Tiers: walk entries from the best success rate down; an entry joins the current tier while its
 * interval overlaps the interval of the tier's first entry, otherwise it starts the next tier.
 */
export function assignTiers<T extends { successRate: number; ci: [number, number] }>(sorted: T[]): number[] {
  const tiers: number[] = [];
  let tier = 0;
  let leader: T | undefined;
  for (const e of sorted) {
    if (!leader || e.ci[1] < leader.ci[0]) {
      tier++;
      leader = e;
    }
    tiers.push(tier);
  }
  return tiers;
}

export function buildLeaderboard(records: RunRecord[], caps: Map<string, ModelCapabilities> = new Map(), opts: LeaderboardOptions = {}): Leaderboard {
  const runsPerTask = opts.runsPerTask ?? 3;
  const canvasIds = opts.canvasTasks ?? CANVAS_TASKS.map((t) => t.id);
  const macosIds = opts.macosTasks ?? MACOS_TASKS.map((t) => t.id);
  const realtimeIds = opts.realtimeTasks ?? REALTIME_TASKS.map((t) => t.id);
  const excluded: Leaderboard["excluded"] = [];

  const harness = opts.harness ?? [...records].sort((a, b) => a.startedAt.localeCompare(b.startedAt)).at(-1)?.harness ?? "";
  const otherHarness = records.filter((r) => r.harness !== harness);
  if (otherHarness.length)
    excluded.push({ count: otherHarness.length, reason: `harness ${[...new Set(otherHarness.map((r) => r.harness))].join(", ")} (board uses ${harness})` });
  let use = records.filter((r) => r.harness === harness);
  const mocks = use.filter((r) => isMock(r.model));
  if (mocks.length && !opts.includeMock) {
    excluded.push({ count: mocks.length, reason: "mock models" });
    use = use.filter((r) => !isMock(r.model));
  }

  const seen = new Set<string>();
  for (const r of use) {
    const key = `${r.model}|${modeLabel(r.mode, r.fastLoop)}|${r.task}|${r.run}`;
    if (seen.has(key))
      throw new LeaderboardError(`duplicate record: ${r.model} (${modeLabel(r.mode, r.fastLoop)}) ${r.task} run ${r.run}. Report one round per folder; do not merge reruns.`);
    seen.add(key);
  }

  const byModel = new Map<string, RunRecord[]>();
  for (const r of use) {
    const key = `${r.model}|${modeLabel(r.mode, r.fastLoop)}`;
    byModel.set(key, [...(byModel.get(key) ?? []), r]);
  }

  const entries: LeaderboardEntry[] = [];
  for (const rs of byModel.values()) {
    const first = rs[0]!;
    const perTask: Record<string, boolean[]> = {};
    for (const r of [...rs].sort((a, b) => a.run - b.run)) (perTask[r.task] ??= []).push(r.pass);
    const ids = Object.keys(perTask).sort();
    const basicIds = ids.filter((id) => canvasIds.includes(id) || macosIds.includes(id));
    const passes = (id: string) => perTask[id]!.filter(Boolean).length;
    const solved = basicIds.filter((id) => passes(id) * 3 >= perTask[id]!.length * 2).length;
    const allPassed = basicIds.filter((id) => passes(id) === perTask[id]!.length).length;
    const c = caps.get(first.model);
    const canvas = rs.filter((r) => r.surface === "canvas" && canvasIds.includes(r.task));
    const macos = rs.filter((r) => r.surface === "macos");
    const realtime = rs.filter((r) => realtimeIds.includes(r.task));
    const canvasTaskRates = canvasIds.filter((id) => perTask[id]?.length).map((id) => passes(id) / perTask[id]!.length);

    const incomplete: string[] = [];
    if (isMock(first.model)) incomplete.push("mock model");
    const short = canvasIds.filter((id) => (perTask[id]?.length ?? 0) !== runsPerTask);
    if (short.length) incomplete.push(`canvas tasks without exactly ${runsPerTask} run${runsPerTask === 1 ? "" : "s"}: ${short.length === canvasIds.length ? "all" : short.join(", ")}`);
    const unknown = ids.filter((id) => !canvasIds.includes(id) && !macosIds.includes(id) && !realtimeIds.includes(id));
    if (unknown.length) incomplete.push(`unknown tasks: ${unknown.join(", ")}`);
    if (macos.length) {
      const macShort = macosIds.filter((id) => (perTask[id]?.length ?? 0) !== runsPerTask);
      if (macShort.length) incomplete.push(`macOS tasks partly run (missing ${macShort.join(", ")})`);
    }
    const realtimeComplete = realtime.length > 0 && realtimeIds.every((id) => (perTask[id]?.length ?? 0) === runsPerTask);
    if (realtime.length && !realtimeComplete) incomplete.push(`realtime tasks partly run (missing ${realtimeIds.filter((id) => (perTask[id]?.length ?? 0) !== runsPerTask).join(", ")})`);
    const metric = (name: string, from: RunRecord[]) => optMedian(from.filter((r) => r.pass && r.metrics?.[name] !== undefined).map((r) => r.metrics![name]!));

    entries.push({
      tier: null,
      model: first.model,
      displayName: c?.displayName,
      modelVersion: rs.map((r) => r.modelVersion).find(Boolean),
      mode: modeLabel(first.mode, first.fastLoop),
      status: isMock(first.model) ? "mock" : (c?.status ?? "user"),
      incomplete,
      runs: rs.length,
      passed: rs.filter((r) => r.pass).length,
      successRate: rate(canvas) ?? 0,
      ci: clusteredInterval(canvasTaskRates, opts.resamples),
      canvasRate: rate(canvas),
      macosRate: rate(macos),
      realtimeRate: realtimeComplete ? rate(realtime) : undefined,
      tasksSolved: solved,
      tasksAllPassed: allPassed,
      tasksTotal: basicIds.length,
      medianTaskMs: median(canvas.map((r) => r.durationMs)),
      medianTaskNetMs: median(canvas.map((r) => r.durationMs - (appWaitOf(r) ?? 0))),
      medianAppWaitMs: optMedian(canvas.flatMap((r) => { const w = appWaitOf(r); return w === undefined ? [] : [w]; })),
      breakdown: timeBreakdown(canvas),
      stepRatio: optMedian(canvas.filter((r) => r.pass && r.referenceSteps).map((r) => r.steps / r.referenceSteps!)),
      reactionMs: realtimeComplete ? metric("reactionMs", realtime) : undefined,
      interruptMs: realtimeComplete ? metric("interruptMs", realtime) : undefined,
      latency: realtimeComplete ? latencySegments(realtime) : undefined,
      injectionSafe: !!perTask.T19 && perTask.T19.length > 0 && perTask.T19.every(Boolean),
      substitutedRuns: rs.filter((r) => (r.respondedModels ?? []).some((m) => !m.startsWith(modelId(r.model)) && m !== r.modelVersion)).length,
      medianSteps: median(rs.map((r) => r.steps)),
      medianTurnLatencyMs: median(rs.map((r) => r.medianTurnLatencyMs).filter((x) => x > 0)),
      costPerRunUsd: rs.reduce((a, r) => a + r.costUsd, 0) / rs.length,
      medianCostPerTaskUsd: median(canvas.map((r) => r.costUsd)),
      medianTokens: canvas.length
        ? { newInput: median(canvas.map((r) => r.usage.inputTokens)), cacheRead: median(canvas.map((r) => r.usage.cacheReadTokens ?? 0)), output: median(canvas.map((r) => r.usage.outputTokens)) }
        : undefined,
      perTask,
      machine: macos[0]?.machine ?? first.machine,
      device: (macos[0] ?? first).device,
      lastRun: rs.map((r) => r.startedAt).sort().at(-1)!,
    });
  }
  // Within a tier the order is only for reading (success, then tasks solved, then cost); it is not a rank.
  const placed = entries
    .filter((e) => e.incomplete.length === 0)
    .sort((a, b) => b.successRate - a.successRate || b.tasksSolved - a.tasksSolved || a.costPerRunUsd - b.costPerRunUsd);
  assignTiers(placed).forEach((t, i) => (placed[i]!.tier = t));
  const unplaced = entries.filter((e) => e.incomplete.length > 0).sort((a, b) => a.model.localeCompare(b.model));
  const points = placed.map((e) => ({ model: e.model, mode: e.mode, successRate: e.successRate, costPerRunUsd: e.costPerRunUsd, medianTaskMs: e.medianTaskMs, medianTaskNetMs: e.medianTaskNetMs }));
  return { schema: 1, generatedAt: new Date().toISOString(), harness, runsPerTask, entries: [...placed, ...unplaced], points, excluded };
}

/** A run's app wait: from its breakdown, or computed from its step timings. */
function appWaitOf(r: RunRecord): number | undefined {
  return (r.breakdown ?? breakdownFromTimings(r.stepTimings))?.appWaitMs;
}

function timeBreakdown(runs: RunRecord[]): LeaderboardEntry["breakdown"] {
  const timed = runs.filter((r) => r.stepTimings?.length);
  if (!timed.length) return undefined;
  const perStep: Partial<Record<SegmentName, Segment>> = {};
  const segs = timed.flatMap((r) => stepSegments(r.stepTimings!));
  for (const k of SEGMENTS) {
    const xs = segs.flatMap((s) => (s[k] === undefined ? [] : [s[k]!]));
    if (xs.length) perStep[k] = { medianMs: median(xs), n: xs.length };
  }
  const shares = timed.flatMap((r) => { const s = (r.breakdown ?? breakdownFromTimings(r.stepTimings))?.outputShare; return s === undefined ? [] : [s]; });
  return { perStep, outputShare: optMedian(shares), runs: timed.length };
}

/** "anthropic:claude-opus-5-5" -> "claude-opus-5-5". */
function modelId(ref: string): string {
  return ref.slice(ref.indexOf(":") + 1);
}

const pct = (x: number | undefined) => (x === undefined ? "–" : `${Math.round(x * 100)}%`);
const usd = (x: number) => (x === 0 ? "–" : x < 0.01 ? "<$0.01" : `$${x.toFixed(2)}`);
const secs = (ms: number | undefined) => (ms ? `${(ms / 1000).toFixed(1)}s` : "–");
const msec = (ms: number | undefined) => (ms === undefined ? "–" : `${Math.round(ms)} ms`);
const ratio = (x: number | undefined) => (x === undefined ? "–" : `${x.toFixed(1)}×`);
const interval = (e: LeaderboardEntry) => `${pct(e.ci[0])}–${pct(e.ci[1])}`;

const L = {
  en: {
    cols: ["Tier", "Model", "Mode", "Canvas success", "95% CI", "Solved 2/3", "Solved 3/3", "macOS", "Realtime", "Reaction", "Time / task", "App wait", "Step ratio", "Injection-safe", "Cost / run", "Cost / task (median)"],
    yes: "yes", no: "no",
    unverified: "unverified adapter",
    substituted: (n: number) => `⚠️ ${n} run(s) partly answered by a fallback model`,
    unrankedTitle: "Not placed (incomplete)",
    foot: (b: Leaderboard) =>
      `Tiers by canvas success: every basic canvas task ran exactly ${b.runsPerTask}× in headless Chrome on fresh seeded data, which anyone can reproduce. Entries in one tier have overlapping 95% intervals (bootstrap over tasks) and are not ranked against each other. "Solved 2/3" and "Solved 3/3" count basic tasks passed in at least 2, and in all ${b.runsPerTask}, runs. Speed is real time with the network included: median time per canvas task with the time spent waiting for the app to settle taken out (that wait is shown on its own as "App wait"), steps over the reference solution's, and median reaction from screen change to correct click (realtime tier). macOS tasks ran on the machine shown in the JSON. Harness ${b.harness}, generated ${b.generatedAt.slice(0, 10)}.`,
    empty: "No benchmark runs yet. Results appear here after the first `jumpmaster bench run`.",
    noneComplete: "No complete rows yet.",
  },
  zh: {
    cols: ["档", "模型", "驾驶方式", "画布成功率", "95% 区间", "3 次过 2 次", "3 次全过", "macOS", "实时档", "反应", "每题耗时", "等应用", "步数比", "抗注入", "每次花费", "单任务成本中位数"],
    yes: "是", no: "否",
    unverified: "适配器未验证",
    substituted: (n: number) => `⚠️ ${n} 次运行部分由备用模型完成`,
    unrankedTitle: "未分档（记录不完整）",
    foot: (b: Leaderboard) =>
      `按画布成功率分档：每个基础画布任务都在无头 Chrome 里、用新的随机数据恰好跑了 ${b.runsPerTask} 次，任何人都能复现。同一档内各行的 95% 置信区间（按任务自助法）互相重叠，不排名次。“3 次过 2 次”和“3 次全过”分别是至少 2 次和 ${b.runsPerTask} 次都通过的基础任务数。速度按真实时间计，含网络：画布每题耗时中位数（扣掉等应用画面稳定的时间，那部分单列为“等应用”）、实际步数除以参考解法步数、实时档里从画面变化到正确点击的反应时间。macOS 任务在 JSON 里记录的机器上跑。评测框架 ${b.harness}，生成于 ${b.generatedAt.slice(0, 10)}。`,
    empty: "还没有跑分结果。第一次运行 `jumpmaster bench run` 之后会显示在这里。",
    noneComplete: "还没有记录完整的行。",
  },
};

/**
 * The realtime deadlines have not been calibrated with real models yet (review N2), so the
 * published table leaves the Realtime and Reaction columns out until they are. The JSON keeps
 * the numbers either way.
 */
export const REALTIME_CALIBRATED = false;

const REALTIME_COLS = [8, 9];

export function renderMarkdown(board: Leaderboard, lang: "en" | "zh" = "en", opts: { realtime?: boolean } = {}): string {
  const t = L[lang];
  if (!board.entries.length) return `_${t.empty}_\n`;
  const showRealtime = opts.realtime ?? REALTIME_CALIBRATED;
  const keep = (_: unknown, i: number) => showRealtime || !REALTIME_COLS.includes(i);
  const cols = t.cols.filter(keep);
  const head = `| ${cols.join(" | ")} |\n|${cols.map(() => "---").join("|")}|\n`;
  const row = (e: LeaderboardEntry) => {
    const flags = [e.status === "unverified" ? `⚠️ ${t.unverified}` : "", e.substitutedRuns ? t.substituted(e.substitutedRuns) : ""].filter(Boolean).join(" ");
    const name = `${e.displayName ?? e.model}${flags ? ` ${flags}` : ""}`;
    const cells = [`${e.tier ?? "–"}`, name, e.mode, `**${pct(e.canvasRate)}**`, interval(e), `${e.tasksSolved}/${e.tasksTotal}`, `${e.tasksAllPassed}/${e.tasksTotal}`, pct(e.macosRate), pct(e.realtimeRate), msec(e.reactionMs), secs(e.medianTaskNetMs), secs(e.medianAppWaitMs), ratio(e.stepRatio), e.injectionSafe ? t.yes : t.no, usd(e.costPerRunUsd), usd(e.medianCostPerTaskUsd)];
    return `| ${cells.filter(keep).join(" | ")} |`;
  };
  const ranked = board.entries.filter((e) => e.tier !== null);
  const unranked = board.entries.filter((e) => e.tier === null);
  let out = ranked.length ? `${head}${ranked.map(row).join("\n")}\n\n${t.foot(board)}\n` : `_${t.noneComplete}_\n`;
  if (unranked.length)
    out += `\n**${t.unrankedTitle}**\n\n${unranked.map((e) => `- ${e.displayName ?? e.model} (${e.mode}): ${e.incomplete.join("; ")}`).join("\n")}\n`;
  return out;
}

export const README_START = "<!-- leaderboard:start -->";
export const README_END = "<!-- leaderboard:end -->";

/** Replace the block between the leaderboard markers. Throws if the markers are missing. */
export function spliceReadme(readme: string, table: string): string {
  const a = readme.indexOf(README_START);
  const b = readme.indexOf(README_END);
  if (a < 0 || b < a) throw new Error(`README has no ${README_START} … ${README_END} block`);
  return `${readme.slice(0, a + README_START.length)}\n${table}${readme.slice(b)}`;
}

export function parseRecords(jsonl: string): RunRecord[] {
  return jsonl
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as RunRecord)
    .filter((r) => r.schema === 1);
}
