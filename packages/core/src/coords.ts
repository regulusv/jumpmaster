import type { CoordinateSpace, Frame, Point, Rect } from "@jumpmaster/protocol";

/** The part of a frame needed to map coordinates. */
export type FrameGeometry = Pick<Frame, "width" | "height" | "region">;

export class CoordinateError extends Error {}

/** Map a point given in a model's coordinate space to screen points. */
export function toScreen(p: Point, space: CoordinateSpace, frame: FrameGeometry | undefined): Point {
  if (space === "screen-points") return { x: p.x, y: p.y };
  if (!frame) throw new CoordinateError(`a ${space} coordinate needs a frame, but the model was not sent one`);
  const { region } = frame;
  let fx: number;
  let fy: number;
  switch (space) {
    case "image-pixels":
      fx = p.x / frame.width;
      fy = p.y / frame.height;
      break;
    case "normalized-1000":
      fx = p.x / 1000;
      fy = p.y / 1000;
      break;
    case "normalized-1":
      fx = p.x;
      fy = p.y;
      break;
  }
  return { x: round2(region.x + fx * region.width), y: round2(region.y + fy * region.height) };
}

/** Inverse of toScreen. Used to tell a model where things are in its own space. */
export function fromScreen(p: Point, space: CoordinateSpace, frame: FrameGeometry | undefined): Point {
  if (space === "screen-points") return { x: p.x, y: p.y };
  if (!frame) throw new CoordinateError(`cannot express ${space} without a frame`);
  const fx = (p.x - frame.region.x) / frame.region.width;
  const fy = (p.y - frame.region.y) / frame.region.height;
  switch (space) {
    case "image-pixels":
      return { x: Math.round(fx * frame.width), y: Math.round(fy * frame.height) };
    case "normalized-1000":
      return { x: Math.round(fx * 1000), y: Math.round(fy * 1000) };
    case "normalized-1":
      return { x: round4(fx), y: round4(fy) };
  }
}

export function regionToScreen(
  r: { x0: number; y0: number; x1: number; y1: number; space: CoordinateSpace },
  frame: FrameGeometry | undefined,
): Rect {
  const a = toScreen({ x: Math.min(r.x0, r.x1), y: Math.min(r.y0, r.y1) }, r.space, frame);
  const b = toScreen({ x: Math.max(r.x0, r.x1), y: Math.max(r.y0, r.y1) }, r.space, frame);
  return { x: a.x, y: a.y, width: Math.max(1, b.x - a.x), height: Math.max(1, b.y - a.y) };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10000) / 10000;
