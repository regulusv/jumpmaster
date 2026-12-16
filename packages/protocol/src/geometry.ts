import { z } from "zod";

export const PointSchema = z.object({ x: z.number(), y: z.number() });
export type Point = z.infer<typeof PointSchema>;

export const SizeSchema = z.object({ width: z.number().nonnegative(), height: z.number().nonnegative() });
export type Size = z.infer<typeof SizeSchema>;

export const RectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});
export type Rect = z.infer<typeof RectSchema>;

/**
 * How a model expresses a coordinate.
 * - `image-pixels`: pixels of the (possibly downscaled) frame that was sent to the model.
 * - `normalized-1000`: 0..999 (or 0..1000) on each axis of the frame (Gemini).
 * - `normalized-1`: 0..1 on each axis of the frame.
 * - `screen-points`: logical screen points (only used by the core internally and by devices).
 */
export const CoordinateSpaceSchema = z.enum(["image-pixels", "normalized-1000", "normalized-1", "screen-points"]);
export type CoordinateSpace = z.infer<typeof CoordinateSpaceSchema>;

export function rectCenter(r: Rect): Point {
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

export function rectContains(r: Rect, p: Point): boolean {
  return p.x >= r.x && p.y >= r.y && p.x < r.x + r.width && p.y < r.y + r.height;
}

/** Distance from a point to the nearest edge of a rect (0 when inside). */
export function distanceToRect(r: Rect, p: Point): number {
  const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.width));
  const dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.height));
  return Math.hypot(dx, dy);
}
