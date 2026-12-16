import { CANVAS_TASKS } from "./tasks/canvas.ts";
import { MACOS_TASKS } from "./tasks/macos.ts";
import type { BenchTask } from "./types.ts";

export * from "./types.ts";
export * from "./solver-kit.ts";
export * from "./runner.ts";
export * from "./leaderboard.ts";
export * from "./estimate.ts";
export { CANVAS_TASKS } from "./tasks/canvas.ts";
export { MACOS_TASKS, plainText } from "./tasks/macos.ts";

/** The 30 scored tasks: 24 canvas (CI-reproducible) + 6 macOS-native. */
export const ALL_TASKS: BenchTask[] = [...CANVAS_TASKS, ...MACOS_TASKS];

/** Select tasks by id, slug, surface ("canvas"/"macos") or category. Empty filter = all. */
export function selectTasks(filter: string[] = []): BenchTask[] {
  if (!filter.length) return ALL_TASKS;
  const want = new Set(filter.map((f) => f.toLowerCase()));
  return ALL_TASKS.filter((t) => want.has(t.id.toLowerCase()) || want.has(t.slug) || want.has(t.surface) || want.has(t.category));
}
