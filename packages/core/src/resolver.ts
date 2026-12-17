import {
  distanceToRect,
  rectCenter,
  rectContains,
  type AxElement,
  type Device,
  type Observation,
  type Point,
  type Target,
} from "@jumpmaster/protocol";
import { CoordinateError, toScreen } from "./coords.ts";

/**
 * Target resolution: turn a model's target (point / element id / description) into a screen point,
 * and check it against the accessibility tree before anything is clicked.
 *
 * - match: click
 * - slightly off but a matching element is nearby: snap to it
 * - no match: refuse, and tell the model what is actually there
 */

export interface Grounder {
  /** Turn a description into a screen point (e.g. a UI-grounding model). */
  locate(description: string, observation: Observation): Promise<Point | null>;
}

export interface ResolveContext {
  /** The observation the model's coordinates refer to (the one sent at the start of the turn). */
  observation: Observation;
  device: Device;
  grounder?: Grounder;
  /** Snap radius in screen points. */
  snapRadius?: number;
}

export type Resolution =
  | { ok: true; point: Point; element?: AxElement; snapped?: boolean; note?: string }
  | { ok: false; message: string; element?: AxElement };

export function normalizeLabel(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[\s\p{P}\p{S}]+/gu, " ")
    .trim();
}

/** 0..1 similarity between an element and an expected label. */
export function labelScore(element: Pick<AxElement, "label" | "value" | "role">, expected: string): number {
  const want = normalizeLabel(expected);
  if (!want) return 0;
  const cands = [element.label, element.value ?? ""].map(normalizeLabel).filter(Boolean);
  let best = 0;
  for (const have of cands) {
    if (have === want) return 1;
    if (have.includes(want) || want.includes(have)) best = Math.max(best, 0.8 * (Math.min(have.length, want.length) / Math.max(have.length, want.length)) + 0.2);
    const wt = new Set(want.split(" "));
    const ht = new Set(have.split(" "));
    const inter = [...wt].filter((t) => ht.has(t)).length;
    if (inter > 0) best = Math.max(best, (inter / Math.max(wt.size, ht.size)) * 0.9);
    // Every expected word appears in the label ("Send" in "Send message").
    if (inter === wt.size) best = Math.max(best, 0.7 + 0.3 * (wt.size / ht.size));
  }
  // Role words in the expectation ("Save button") count a little.
  if (best > 0 && want.includes(normalizeLabel(element.role))) best = Math.min(1, best + 0.1);
  return best;
}

export function describeElement(e: AxElement | null | undefined): string {
  if (!e) return "nothing (empty area)";
  const label = e.label ? ` "${e.label.length > 60 ? `${e.label.slice(0, 60)}…` : e.label}"` : "";
  return `${e.role}${label}${e.enabled ? "" : " (disabled)"}`;
}

const MATCH = 0.55;

export async function resolveTarget(target: Target, expect: string | undefined, ctx: ResolveContext): Promise<Resolution> {
  const elements = ctx.observation.elements ?? [];
  switch (target.kind) {
    case "element": {
      const el = elements.find((e) => e.id === target.id);
      if (!el) return { ok: false, message: `there is no element #${target.id} on screen any more` };
      const point = rectCenter(el.bounds);
      if (expect && labelScore(el, expect) < MATCH && !el.label)
        return { ok: true, point, element: el, note: `#${target.id} has no label to verify against "${expect}"` };
      return { ok: true, point, element: el };
    }
    case "description": {
      const ranked = elements
        .filter((e) => e.enabled && e.role !== "statictext")
        .map((e) => ({ e, s: labelScore(e, target.text) }))
        .sort((a, b) => b.s - a.s);
      const best = ranked[0];
      if (best && best.s >= MATCH) return { ok: true, point: rectCenter(best.e.bounds), element: best.e };
      if (ctx.grounder) {
        const p = await ctx.grounder.locate(target.text, ctx.observation);
        if (p) return { ok: true, point: p, element: (await ctx.device.elementAt(p)) ?? undefined, note: "located by grounder" };
      }
      return { ok: false, message: `could not find "${target.text}" on screen` };
    }
    case "point": {
      let point: Point;
      try {
        point = toScreen(target, target.space, ctx.observation.frame);
      } catch (e) {
        return { ok: false, message: e instanceof CoordinateError ? e.message : String(e) };
      }
      const d = ctx.observation.display.bounds;
      if (point.x < d.x || point.y < d.y || point.x >= d.x + d.width || point.y >= d.y + d.height)
        return { ok: false, message: `(${target.x},${target.y}) is outside the screenshot` };
      const under = await ctx.device.elementAt(point);
      if (!expect) return { ok: true, point, element: under ?? undefined };
      if (under && labelScore(under, expect) >= MATCH) return { ok: true, point, element: under };
      // Snap: nearest matching element within the radius.
      const radius = ctx.snapRadius ?? 24;
      const near = elements
        .filter((e) => e.enabled && labelScore(e, expect) >= MATCH)
        .map((e) => ({ e, d: distanceToRect(e.bounds, point) }))
        .filter((x) => x.d <= radius)
        .sort((a, b) => a.d - b.d)[0];
      if (near) {
        return {
          ok: true,
          point: rectContains(near.e.bounds, point) ? point : rectCenter(near.e.bounds),
          element: near.e,
          snapped: true,
          note: `snapped ${Math.round(near.d)}pt to ${describeElement(near.e)}`,
        };
      }
      // If the element under the point is unlabeled and the model's expectation can't be checked,
      // accept rather than block on missing accessibility data.
      if (under && !under.label && !under.value) return { ok: true, point, element: under, note: `could not verify "${expect}"` };
      return {
        ok: false,
        element: under ?? undefined,
        message: `expected "${expect}" but at that point there is ${describeElement(under)}; not clicked`,
      };
    }
  }
}
