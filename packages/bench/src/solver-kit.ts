import type { ActionInput, AxElement, Observation, Target, TurnInput } from "@jumpmaster/protocol";
import type { SolveFn } from "./types.ts";
import type { Variant } from "./variants.ts";

/** Helpers for writing reference solutions against the accessibility summary. */

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

export interface FindOptions {
  role?: string | string[];
  exact?: boolean;
  /** Pick the n-th match (0-based) when several match. */
  nth?: number;
}

export function findAll(obs: Observation, label: string | RegExp, opts: FindOptions = {}): AxElement[] {
  const roles = opts.role === undefined ? undefined : Array.isArray(opts.role) ? opts.role : [opts.role];
  const els = (obs.elements ?? []).filter((e) => !roles || roles.includes(e.role));
  if (label instanceof RegExp) return els.filter((e) => label.test(e.label));
  const want = norm(label);
  const exact = els.filter((e) => norm(e.label) === want);
  if (exact.length || opts.exact) return exact;
  return els.filter((e) => norm(e.label).includes(want));
}

export function find(obs: Observation, label: string | RegExp, opts: FindOptions = {}): AxElement {
  const all = findAll(obs, label, opts);
  const hit = all[opts.nth ?? 0];
  if (!hit) {
    const seen = (obs.elements ?? []).map((e) => `${e.role}:"${e.label}"`).slice(0, 60).join(", ");
    throw new Error(`reference solver: no element ${String(label)}${opts.role ? ` (${String(opts.role)})` : ""}. Visible: ${seen}`);
  }
  return hit;
}

export const at = (e: AxElement): Target => ({ kind: "element", id: e.id });

export const click = (obs: Observation, label: string | RegExp, opts?: FindOptions & { count?: number; button?: "left" | "right" }): ActionInput => ({
  type: "click",
  target: at(find(obs, label, opts)),
  count: opts?.count ?? 1,
  button: opts?.button ?? "left",
});

export const typeInto = (obs: Observation, label: string | RegExp, text: string, opts?: FindOptions): ActionInput => ({
  type: "type",
  text,
  target: at(find(obs, label, opts)),
});

export const type = (text: string): ActionInput => ({ type: "type", text });
export const key = (keys: string, repeat = 1): ActionInput => ({ type: "key", keys: keys.split("+"), repeat });
export const drag = (from: AxElement, to: AxElement): ActionInput => ({ type: "drag", from: at(from), to: at(to) });
export const done = (summary = "done"): ActionInput => ({ type: "done", success: true, summary });

/**
 * A reference solution as a list of turns. Each turn sees a fresh observation.
 * After the last turn the solver reports done.
 */
export function turns(...steps: ((obs: Observation, v: Variant, input?: TurnInput) => ActionInput[])[]): SolveFn {
  return (obs, turn, v, input) => {
    const step = steps[turn];
    return step ? step(obs, v, input) : "done";
  };
}

export const wait = (ms: number): ActionInput => ({ type: "wait", ms });
export const scroll = (e: AxElement, direction: "up" | "down", amount: number): ActionInput => ({ type: "scroll", target: at(e), direction, amount });
/** A regular expression that matches `s` literally. */
export const lit = (s: string, flags = ""): RegExp => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
