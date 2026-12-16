import { z } from "zod";
import { CoordinateSpaceSchema } from "./geometry.ts";

/**
 * Canonical actions. Adapters translate vendor tool calls into these; the core only knows these.
 * See docs/architecture.md "规范动作 / Canonical actions".
 */

export const ModifierSchema = z.enum(["cmd", "ctrl", "alt", "shift", "fn"]);
export type Modifier = z.infer<typeof ModifierSchema>;

/** Where an action lands. Resolved to a screen point by the core's TargetResolver. */
export const TargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("point"), x: z.number(), y: z.number(), space: CoordinateSpaceSchema }),
  z.object({ kind: z.literal("element"), id: z.string().min(1) }),
  z.object({ kind: z.literal("description"), text: z.string().min(1) }),
]);
export type Target = z.infer<typeof TargetSchema>;

/** Optional label of what the model expects to hit, used for verification before clicking. */
const expect = z.string().min(1).optional();
const modifiers = z.array(ModifierSchema).default([]);

export const ClickActionSchema = z.object({
  type: z.literal("click"),
  /** Absent = click where the pointer is. */
  target: TargetSchema.optional(),
  button: z.enum(["left", "right", "middle"]).default("left"),
  count: z.number().int().min(1).max(3).default(1),
  modifiers,
  expect,
});

export const MoveActionSchema = z.object({ type: z.literal("move"), target: TargetSchema, expect });

export const DragActionSchema = z.object({
  type: z.literal("drag"),
  from: TargetSchema,
  to: TargetSchema,
  modifiers,
  expect,
});

export const MouseButtonActionSchema = z.object({
  type: z.enum(["mouse_down", "mouse_up"]),
  button: z.enum(["left", "right", "middle"]).default("left"),
});

export const ScrollActionSchema = z.object({
  type: z.literal("scroll"),
  target: TargetSchema.optional(),
  direction: z.enum(["up", "down", "left", "right"]),
  /** Wheel clicks. Adapters convert pixel amounts at ~100 px per click. */
  amount: z.number().positive().max(100).default(3),
  modifiers,
});

export const TypeActionSchema = z.object({
  type: z.literal("type"),
  text: z.string(),
  /** If given, the core clicks the target first to focus it. */
  target: TargetSchema.optional(),
  expect,
});

export const KeyActionSchema = z.object({
  type: z.literal("key"),
  /** Canonical key names (see keys.ts); pressed together as one chord. */
  keys: z.array(z.string().min(1)).min(1),
  repeat: z.number().int().min(1).max(100).default(1),
});

/**
 * Longest key hold. Hosts run a hold off their event-handling thread and stop it on human input or
 * emergency stop, but a short cap keeps the worst case short too. Adapters clamp to it.
 */
export const MAX_HOLD_KEY_MS = 5_000;

export const HoldKeyActionSchema = z.object({
  type: z.literal("hold_key"),
  keys: z.array(z.string().min(1)).min(1),
  durationMs: z.number().int().min(0).max(MAX_HOLD_KEY_MS),
});

export const WaitActionSchema = z.object({
  type: z.literal("wait"),
  /** Fixed wait. If absent, wait until the screen changes and settles (bounded by maxMs). */
  ms: z.number().int().min(0).max(300_000).optional(),
  maxMs: z.number().int().min(0).max(300_000).default(5_000),
});

export const ScreenshotActionSchema = z.object({ type: z.literal("screenshot") });

export const ZoomActionSchema = z.object({
  type: z.literal("zoom"),
  region: z.object({ x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number(), space: CoordinateSpaceSchema }),
});

export const CursorPositionActionSchema = z.object({ type: z.literal("cursor_position") });

export const OpenAppActionSchema = z.object({ type: z.literal("open_app"), name: z.string().min(1) });
export const OpenUrlActionSchema = z.object({ type: z.literal("open_url"), url: z.string().min(1) });

export const AnnotateActionSchema = z.object({
  type: z.literal("annotate"),
  shape: z.enum(["circle", "box", "arrow", "label"]),
  target: TargetSchema,
  text: z.string().optional(),
});

export const SayActionSchema = z.object({ type: z.literal("say"), text: z.string() });
export const AskUserActionSchema = z.object({ type: z.literal("ask_user"), question: z.string().min(1) });

export const DoneActionSchema = z.object({
  type: z.literal("done"),
  success: z.boolean().default(true),
  summary: z.string().default(""),
});

/** v0.2: pass-through to an MCP tool. Denied by the default policy in v0.1. */
export const ToolCallActionSchema = z.object({
  type: z.literal("tool_call"),
  server: z.string(),
  name: z.string(),
  args: z.record(z.string(), z.unknown()).default({}),
});

export const ActionSchema = z.discriminatedUnion("type", [
  ClickActionSchema,
  MoveActionSchema,
  DragActionSchema,
  MouseButtonActionSchema,
  ScrollActionSchema,
  TypeActionSchema,
  KeyActionSchema,
  HoldKeyActionSchema,
  WaitActionSchema,
  ScreenshotActionSchema,
  ZoomActionSchema,
  CursorPositionActionSchema,
  OpenAppActionSchema,
  OpenUrlActionSchema,
  AnnotateActionSchema,
  SayActionSchema,
  AskUserActionSchema,
  DoneActionSchema,
  ToolCallActionSchema,
]);
export type Action = z.infer<typeof ActionSchema>;
export type ActionInput = z.input<typeof ActionSchema>;
export type ActionType = Action["type"];
export type ActionOf<T extends ActionType> = Extract<Action, { type: T }>;

/** Parse and apply defaults. Throws a ZodError on invalid input. */
export function action(input: ActionInput): Action {
  return ActionSchema.parse(input);
}

/** Actions that change something on the screen (as opposed to perception / expression / control). */
export const EFFECTFUL_ACTIONS: ReadonlySet<ActionType> = new Set<ActionType>([
  "click",
  "move",
  "drag",
  "mouse_down",
  "mouse_up",
  "scroll",
  "type",
  "key",
  "hold_key",
  "open_app",
  "open_url",
  "tool_call",
]);

export function describeAction(a: Action): string {
  const t = (tg: Target | undefined): string =>
    !tg
      ? ""
      : tg.kind === "point"
        ? `(${Math.round(tg.x)},${Math.round(tg.y)} ${tg.space})`
        : tg.kind === "element"
          ? `#${tg.id}`
          : `"${tg.text}"`;
  switch (a.type) {
    case "click":
      return `${a.count > 1 ? `${a.count}x ` : ""}${a.button} click ${t(a.target)}${a.modifiers.length ? ` +${a.modifiers.join("+")}` : ""}`;
    case "move":
      return `move ${t(a.target)}`;
    case "drag":
      return `drag ${t(a.from)} -> ${t(a.to)}`;
    case "mouse_down":
    case "mouse_up":
      return `${a.type} ${a.button}`;
    case "scroll":
      return `scroll ${a.direction} x${a.amount} ${t(a.target)}`;
    case "type":
      return `type ${JSON.stringify(a.text.length > 40 ? `${a.text.slice(0, 40)}…` : a.text)}${a.target ? ` into ${t(a.target)}` : ""}`;
    case "key":
      return `key ${a.keys.join("+")}${a.repeat > 1 ? ` x${a.repeat}` : ""}`;
    case "hold_key":
      return `hold ${a.keys.join("+")} ${a.durationMs}ms`;
    case "wait":
      return a.ms !== undefined ? `wait ${a.ms}ms` : "wait for change";
    case "screenshot":
      return "screenshot";
    case "zoom":
      return `zoom ${a.region.x0},${a.region.y0}-${a.region.x1},${a.region.y1}`;
    case "cursor_position":
      return "cursor position";
    case "open_app":
      return `open app ${a.name}`;
    case "open_url":
      return `open ${a.url}`;
    case "annotate":
      return `annotate ${a.shape} ${t(a.target)}${a.text ? ` "${a.text}"` : ""}`;
    case "say":
      return `say ${JSON.stringify(a.text)}`;
    case "ask_user":
      return `ask ${JSON.stringify(a.question)}`;
    case "done":
      return `done (${a.success ? "success" : "failure"})${a.summary ? `: ${a.summary}` : ""}`;
    case "tool_call":
      return `tool ${a.server}.${a.name}`;
  }
}
