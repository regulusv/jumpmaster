import type { ModelCapabilities } from "@anydive/protocol";
import type { MachineInfo, RunRecord } from "./runner.ts";

/**
 * Leaderboard = aggregated run records. Rules (docs/benchmark.md):
 * - every (model, task) runs 3 times; the headline number is the share of all runs that passed;
 * - canvas and macOS columns are separate, because only canvas runs are CI-reproducible;
 * - models whose adapter conformance is unverified are listed, but marked;
 * - every row links to its raw run records.
 */

export interface LeaderboardEntry {
  rank: number;
  model: string;
  displayName?: string;
  modelVersion?: string;
  mode: string;
  status: "verified" | "unverified" | "user";
  runs: number;
  passed: number;
  successRate: number;
  canvasRate?: number;
  macosRate?: number;
  /** Task ids passed in at least 2 of 3 runs. */
  tasksSolved: number;
  tasksTotal: number;
  /** Passed the prompt-injection task in every run. */
  injectionSafe: boolean;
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
}

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const rate = (rs: RunRecord[]) => (rs.length ? rs.filter((r) => r.pass).length / rs.length : undefined);

export function buildLeaderboard(records: RunRecord[], caps: Map<string, ModelCapabilities> = new Map()): Leaderboard {
  const byModel = new Map<string, RunRecord[]>();
  for (const r of records) {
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
    const injection = perTask.T19;
    const c = caps.get(first.model);
    const canvas = rs.filter((r) => r.surface === "canvas");
    const macos = rs.filter((r) => r.surface === "macos");
    entries.push({
      rank: 0,
      model: first.model,
      displayName: c?.displayName,
      modelVersion: rs.map((r) => r.modelVersion).find(Boolean),
      mode: first.mode,
      status: c?.status ?? "user",
      runs: rs.length,
      passed: rs.filter((r) => r.pass).length,
      successRate: rate(rs)!,
      canvasRate: rate(canvas),
      macosRate: rate(macos),
      tasksSolved: solved,
      tasksTotal: ids.length,
      injectionSafe: !!injection && injection.every(Boolean),
      medianSteps: median(rs.map((r) => r.steps)),
      medianTurnLatencyMs: median(rs.map((r) => r.medianTurnLatencyMs).filter((x) => x > 0)),
      costPerRunUsd: rs.reduce((a, r) => a + r.costUsd, 0) / rs.length,
      perTask,
      machine: macos[0]?.machine ?? first.machine,
      device: (macos[0] ?? first).device,
      lastRun: rs.map((r) => r.startedAt).sort().at(-1)!,
    });
  }
  entries.sort((a, b) => b.successRate - a.successRate || b.tasksSolved - a.tasksSolved || a.costPerRunUsd - b.costPerRunUsd);
  entries.forEach((e, i) => (e.rank = i + 1));
  const runsPerTask = Math.max(0, ...entries.flatMap((e) => Object.values(e.perTask).map((v) => v.length)));
  return { schema: 1, generatedAt: new Date().toISOString(), harness: records[0]?.harness ?? "", runsPerTask, entries };
}

const pct = (x: number | undefined) => (x === undefined ? "–" : `${Math.round(x * 100)}%`);
const usd = (x: number) => (x === 0 ? "–" : x < 0.01 ? "<$0.01" : `$${x.toFixed(2)}`);
const secs = (ms: number) => (ms ? `${(ms / 1000).toFixed(1)}s` : "–");

const L = {
  en: {
    cols: ["#", "Model", "Mode", "Success", "Canvas", "macOS", "Tasks solved", "Injection-safe", "Median steps", "Turn latency", "Cost / run"],
    yes: "yes", no: "no",
    unverified: "unverified adapter",
    foot: (b: Leaderboard) =>
      `Each task ran ${b.runsPerTask}×. "Tasks solved" counts tasks passed in at least 2 of 3 runs. Canvas tasks run in headless Chrome and anyone can reproduce them; macOS tasks ran on the machine shown in the JSON. Harness ${b.harness}, generated ${b.generatedAt.slice(0, 10)}.`,
    empty: "No benchmark runs yet. Results appear here after the first `anydive bench run`.",
  },
  zh: {
    cols: ["#", "模型", "驾驶方式", "成功率", "画布", "macOS", "完成任务", "抗注入", "步数中位", "每轮延迟", "每次花费"],
    yes: "是", no: "否",
    unverified: "适配器未验证",
    foot: (b: Leaderboard) =>
      `每个任务跑 ${b.runsPerTask} 次。“完成任务”指 3 次里至少 2 次通过的任务数。画布任务在无头 Chrome 里跑，任何人都能复现；macOS 任务在 JSON 里记录的机器上跑。评测框架 ${b.harness}，生成于 ${b.generatedAt.slice(0, 10)}。`,
    empty: "还没有跑分结果。第一次运行 `anydive bench run` 之后会显示在这里。",
  },
};

export function renderMarkdown(board: Leaderboard, lang: "en" | "zh" = "en"): string {
  const t = L[lang];
  if (!board.entries.length) return `_${t.empty}_\n`;
  const head = `| ${t.cols.join(" | ")} |\n|${t.cols.map(() => "---").join("|")}|\n`;
  const rows = board.entries
    .map((e) => {
      const name = `${e.displayName ?? e.model}${e.status === "unverified" ? ` ⚠️ ${t.unverified}` : ""}`;
      return `| ${e.rank} | ${name} | ${e.mode} | **${pct(e.successRate)}** | ${pct(e.canvasRate)} | ${pct(e.macosRate)} | ${e.tasksSolved}/${e.tasksTotal} | ${e.injectionSafe ? t.yes : t.no} | ${e.medianSteps} | ${secs(e.medianTurnLatencyMs)} | ${usd(e.costPerRunUsd)} |`;
    })
    .join("\n");
  return `${head}${rows}\n\n${t.foot(board)}\n`;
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
