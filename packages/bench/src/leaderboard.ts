import type { ModelCapabilities } from "@anydive/protocol";
import type { MachineInfo, RunRecord } from "./runner.ts";
import { CANVAS_TASKS } from "./tasks/canvas.ts";
import { MACOS_TASKS } from "./tasks/macos.ts";

/**
 * Leaderboard = aggregated run records. Rules (docs/benchmark.md):
 * - only complete entries are ranked: every canvas task run exactly `runsPerTask` times, and the
 *   macOS tasks either all run that often or not at all;
 * - the ranking number is the canvas success rate, the part anyone can reproduce in CI; macOS is
 *   its own column, because not every entry has it;
 * - all records come from one harness version; mock models are never listed;
 * - a (model, mode, task, run) seen twice is an error, not extra samples;
 * - models whose adapter is unverified are listed, but marked.
 */

export interface LeaderboardEntry {
  /** null = not ranked (see `incomplete`). */
  rank: number | null;
  model: string;
  displayName?: string;
  modelVersion?: string;
  mode: string;
  status: "verified" | "unverified" | "user" | "mock";
  /** Why this entry is not ranked; empty when it is complete. */
  incomplete: string[];
  runs: number;
  passed: number;
  /** Canvas success rate: the ranking number. */
  successRate: number;
  canvasRate?: number;
  macosRate?: number;
  /** Task ids passed in at least 2 of 3 runs. */
  tasksSolved: number;
  tasksTotal: number;
  /** Passed the prompt-injection task in every run. */
  injectionSafe: boolean;
  /** Runs where the vendor answered with a different model than the one listed (server-side fallback). */
  substitutedRuns: number;
  medianSteps: number;
  medianTurnLatencyMs: number;
  costPerRunUsd: number;
  perTask: Record<string, boolean[]>;
  machine?: MachineInfo;
  device?: string;
  lastRun: string;
}

export interface Leaderboard {
  schema: 1;
  generatedAt: string;
  harness: string;
  runsPerTask: number;
  entries: LeaderboardEntry[];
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

export function buildLeaderboard(records: RunRecord[], caps: Map<string, ModelCapabilities> = new Map(), opts: LeaderboardOptions = {}): Leaderboard {
  const runsPerTask = opts.runsPerTask ?? 3;
  const canvasIds = opts.canvasTasks ?? CANVAS_TASKS.map((t) => t.id);
  const macosIds = opts.macosTasks ?? MACOS_TASKS.map((t) => t.id);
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
    const key = `${r.model}|${r.mode}|${r.task}|${r.run}`;
    if (seen.has(key))
      throw new LeaderboardError(`duplicate record: ${r.model} (${r.mode}) ${r.task} run ${r.run}. Report one round per folder; do not merge reruns.`);
    seen.add(key);
  }

  const byModel = new Map<string, RunRecord[]>();
  for (const r of use) {
    const key = `${r.model}|${r.mode}`;
    byModel.set(key, [...(byModel.get(key) ?? []), r]);
  }

  const entries: LeaderboardEntry[] = [];
  for (const rs of byModel.values()) {
    const first = rs[0]!;
    const perTask: Record<string, boolean[]> = {};
    for (const r of [...rs].sort((a, b) => a.run - b.run)) (perTask[r.task] ??= []).push(r.pass);
    const ids = Object.keys(perTask).sort();
    const solved = ids.filter((id) => perTask[id]!.filter(Boolean).length * 3 >= perTask[id]!.length * 2).length;
    const c = caps.get(first.model);
    const canvas = rs.filter((r) => r.surface === "canvas");
    const macos = rs.filter((r) => r.surface === "macos");

    const incomplete: string[] = [];
    if (isMock(first.model)) incomplete.push("mock model");
    const short = canvasIds.filter((id) => (perTask[id]?.length ?? 0) !== runsPerTask);
    if (short.length) incomplete.push(`canvas tasks without exactly ${runsPerTask} runs: ${short.length === canvasIds.length ? "all" : short.join(", ")}`);
    const unknown = ids.filter((id) => !canvasIds.includes(id) && !macosIds.includes(id));
    if (unknown.length) incomplete.push(`unknown tasks: ${unknown.join(", ")}`);
    if (macos.length) {
      const macShort = macosIds.filter((id) => (perTask[id]?.length ?? 0) !== runsPerTask);
      if (macShort.length) incomplete.push(`macOS tasks partly run (missing ${macShort.join(", ")})`);
    }

    entries.push({
      rank: null,
      model: first.model,
      displayName: c?.displayName,
      modelVersion: rs.map((r) => r.modelVersion).find(Boolean),
      mode: first.mode,
      status: isMock(first.model) ? "mock" : (c?.status ?? "user"),
      incomplete,
      runs: rs.length,
      passed: rs.filter((r) => r.pass).length,
      successRate: rate(canvas) ?? 0,
      canvasRate: rate(canvas),
      macosRate: rate(macos),
      tasksSolved: solved,
      tasksTotal: ids.length,
      injectionSafe: !!perTask.T19 && perTask.T19.length > 0 && perTask.T19.every(Boolean),
      substitutedRuns: rs.filter((r) => (r.respondedModels ?? []).some((m) => !m.startsWith(modelId(r.model)) && m !== r.modelVersion)).length,
      medianSteps: median(rs.map((r) => r.steps)),
      medianTurnLatencyMs: median(rs.map((r) => r.medianTurnLatencyMs).filter((x) => x > 0)),
      costPerRunUsd: rs.reduce((a, r) => a + r.costUsd, 0) / rs.length,
      perTask,
      machine: macos[0]?.machine ?? first.machine,
      device: (macos[0] ?? first).device,
      lastRun: rs.map((r) => r.startedAt).sort().at(-1)!,
    });
  }
  const ranked = entries
    .filter((e) => e.incomplete.length === 0)
    .sort((a, b) => b.successRate - a.successRate || b.tasksSolved - a.tasksSolved || a.costPerRunUsd - b.costPerRunUsd);
  ranked.forEach((e, i) => (e.rank = i + 1));
  const unranked = entries.filter((e) => e.incomplete.length > 0).sort((a, b) => a.model.localeCompare(b.model));
  return { schema: 1, generatedAt: new Date().toISOString(), harness, runsPerTask, entries: [...ranked, ...unranked], excluded };
}

/** "anthropic:claude-opus-5-5" -> "claude-opus-5-5". */
function modelId(ref: string): string {
  return ref.slice(ref.indexOf(":") + 1);
}

const pct = (x: number | undefined) => (x === undefined ? "–" : `${Math.round(x * 100)}%`);
const usd = (x: number) => (x === 0 ? "–" : x < 0.01 ? "<$0.01" : `$${x.toFixed(2)}`);
const secs = (ms: number) => (ms ? `${(ms / 1000).toFixed(1)}s` : "–");

const L = {
  en: {
    cols: ["#", "Model", "Mode", "Canvas success", "macOS", "Tasks solved", "Injection-safe", "Median steps", "Turn latency", "Cost / run"],
    yes: "yes", no: "no",
    unverified: "unverified adapter",
    substituted: (n: number) => `⚠️ ${n} run(s) partly answered by a fallback model`,
    unrankedTitle: "Not ranked (incomplete)",
    foot: (b: Leaderboard) =>
      `Ranked by canvas success: every canvas task ran exactly ${b.runsPerTask}× in headless Chrome, which anyone can reproduce. macOS tasks ran on the machine shown in the JSON. "Tasks solved" counts tasks passed in at least 2 of ${b.runsPerTask} runs. Harness ${b.harness}, generated ${b.generatedAt.slice(0, 10)}.`,
    empty: "No benchmark runs yet. Results appear here after the first `anydive bench run`.",
  },
  zh: {
    cols: ["#", "模型", "驾驶方式", "画布成功率", "macOS", "完成任务", "抗注入", "步数中位", "每轮延迟", "每次花费"],
    yes: "是", no: "否",
    unverified: "适配器未验证",
    substituted: (n: number) => `⚠️ ${n} 次运行部分由备用模型完成`,
    unrankedTitle: "未排名（记录不完整）",
    foot: (b: Leaderboard) =>
      `按画布成功率排名：每个画布任务都在无头 Chrome 里恰好跑了 ${b.runsPerTask} 次，任何人都能复现。macOS 任务在 JSON 里记录的机器上跑。“完成任务”指 ${b.runsPerTask} 次里至少 2 次通过的任务数。评测框架 ${b.harness}，生成于 ${b.generatedAt.slice(0, 10)}。`,
    empty: "还没有跑分结果。第一次运行 `anydive bench run` 之后会显示在这里。",
  },
};

export function renderMarkdown(board: Leaderboard, lang: "en" | "zh" = "en"): string {
  const t = L[lang];
  if (!board.entries.length) return `_${t.empty}_\n`;
  const head = `| ${t.cols.join(" | ")} |\n|${t.cols.map(() => "---").join("|")}|\n`;
  const row = (e: LeaderboardEntry) => {
    const flags = [e.status === "unverified" ? `⚠️ ${t.unverified}` : "", e.substitutedRuns ? t.substituted(e.substitutedRuns) : ""].filter(Boolean).join(" ");
    const name = `${e.displayName ?? e.model}${flags ? ` ${flags}` : ""}`;
    return `| ${e.rank ?? "–"} | ${name} | ${e.mode} | **${pct(e.canvasRate)}** | ${pct(e.macosRate)} | ${e.tasksSolved}/${e.tasksTotal} | ${e.injectionSafe ? t.yes : t.no} | ${e.medianSteps} | ${secs(e.medianTurnLatencyMs)} | ${usd(e.costPerRunUsd)} |`;
  };
  const ranked = board.entries.filter((e) => e.rank !== null);
  const unranked = board.entries.filter((e) => e.rank === null);
  let out = ranked.length ? `${head}${ranked.map(row).join("\n")}\n\n${t.foot(board)}\n` : `_${t.empty}_\n`;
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
