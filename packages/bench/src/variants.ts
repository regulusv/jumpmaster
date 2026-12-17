import "../canvas/variants.js";

/**
 * Seeded task data, shared with the pages (canvas/variants.js is loaded both here and in the
 * browser). Same task and seed give the same names, amounts, order and target on every machine.
 */

/** One task's data for one seed. Shapes differ per task; see canvas/variants.js. */
export type Variant = { task: string; seed: number; page: Record<string, unknown> } & Record<string, any>;

interface VariantsApi {
  forTask(task: string, seed: number): Variant | undefined;
  TIMES: string[];
  /** Realtime-tier deadlines in ms, by task id. */
  LIMITS: Record<string, number>;
  /** R05 build time range [min, max] in ms. */
  R05_BUILD_MS: [number, number];
  tasks: string[];
}

export const Variants = (globalThis as unknown as { JumpmasterVariants: VariantsApi }).JumpmasterVariants;

export function variantFor(task: string, seed: number): Variant {
  const v = Variants.forTask(task, seed);
  if (!v) throw new Error(`no seeded data for task ${task}`);
  return v;
}

/** Fixed public seeds that CI runs every reference solution and judge on. */
export const CI_SEEDS = [1, 2, 3, 4];

/** A fresh seed for a run (uint32). */
export function newSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]!;
}

/**
 * Seed for run `run` of `task` derived from a base seed, so `--seed N` reproduces a whole round.
 * FNV-1a over "task/run", mixed with the base.
 */
export function deriveSeed(base: number, task: string, run: number): number {
  let h = 2166136261 >>> 0;
  for (const c of `${task}/${run}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return (Math.imul(h ^ (base >>> 0), 2654435761) >>> 0) || 1;
}
