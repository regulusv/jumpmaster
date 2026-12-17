import { CANVAS_TASKS } from "./tasks/canvas.ts";
import { MACOS_TASKS } from "./tasks/macos.ts";
import { REALTIME_TASKS } from "./tasks/realtime.ts";
import type { BenchTask } from "./types.ts";

export * from "./types.ts";
export * from "./solver-kit.ts";
export * from "./runner.ts";
export * from "./breakdown.ts";
export * from "./leaderboard.ts";
export * from "./estimate.ts";
export * from "./variants.ts";
export { CANVAS_TASKS } from "./tasks/canvas.ts";
export { MACOS_TASKS, plainText, calculatorJudge, calculatorReadouts } from "./tasks/macos.ts";

export { REALTIME_TASKS, REALTIME_LIMITS, MAX_MISSES, R05_MAX_EARLY, R05_BUILD_MS } from "./tasks/realtime.ts";

/**
 * Every task: the 32 basic ones (26 canvas, CI-reproducible, + 6 macOS-native) and the 8 realtime
 * ones (canvas, scored in their own column).
 */
export const ALL_TASKS: BenchTask[] = [...CANVAS_TASKS, ...MACOS_TASKS, ...REALTIME_TASKS];

/** Select tasks by id, slug, surface ("canvas"/"macos") or category. Empty filter = all. */
export function selectTasks(filter: string[] = []): BenchTask[] {
  if (!filter.length) return ALL_TASKS;
  const want = new Set(filter.map((f) => f.toLowerCase()));
  return ALL_TASKS.filter((t) => want.has(t.id.toLowerCase()) || want.has(t.slug) || want.has(t.surface) || want.has(t.category) || want.has(t.tier ?? "basic"));
}
