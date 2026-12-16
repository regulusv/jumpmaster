import { z } from "zod";
import { MAX_HOLD_KEY_MS, ModifierSchema } from "./actions.ts";
import { PointSchema, RectSchema, type Point } from "./geometry.ts";

/**
 * Device protocol: what the core asks of a device host (macOS helper, fake device, browser device).
 * Version is negotiated in `hello`. Hosts never call models and never talk to the network.
 */
export const DEVICE_PROTOCOL_VERSION = "1.1.0";

export const DisplayInfoSchema = z.object({
  id: z.string(),
  /** Bounds in logical screen points, in the global desktop coordinate system. */
  bounds: RectSchema,
  /** Physical pixels per point (2 on Retina). */
  scaleFactor: z.number().positive(),
  primary: z.boolean().default(false),
});
export type DisplayInfo = z.infer<typeof DisplayInfoSchema>;

export const DeviceCapabilitiesSchema = z.object({
  accessibilityTree: z.boolean(),
  ocr: z.boolean().default(false),
  elementMarks: z.boolean().default(false),
  secureFieldDetection: z.boolean(),
  humanInputDetection: z.boolean(),
  emergencyStop: z.boolean(),
  appBlocklist: z.boolean(),
  openApp: z.boolean().default(false),
  openUrl: z.boolean().default(false),
  annotations: z.boolean().default(false),
});
export type DeviceCapabilities = z.infer<typeof DeviceCapabilitiesSchema>;

export const DeviceHelloSchema = z.object({
  protocolVersion: z.string(),
  kind: z.string(), // "macos" | "fake" | "browser" | ...
  platform: z.string(), // e.g. "darwin 26.1", "linux headless-chrome 146"
  displays: z.array(DisplayInfoSchema).min(1),
  capabilities: DeviceCapabilitiesSchema,
  permissions: z
    .object({ screenRecording: z.boolean(), accessibility: z.boolean(), inputMonitoring: z.boolean() })
    .partial()
    .default({}),
});
export type DeviceHello = z.infer<typeof DeviceHelloSchema>;

/** One element of the accessibility tree summary. Flat list; `parent` links make a tree. */
export const AxElementSchema = z.object({
  /** Stable for the life of the element where the host can manage it. */
  id: z.string(),
  role: z.string(), // button, textfield, checkbox, link, menuitem, list, listitem, slider, tab, window, statictext, image, group, ...
  label: z.string().default(""),
  value: z.string().optional(),
  bounds: RectSchema, // screen points
  enabled: z.boolean().default(true),
  focused: z.boolean().default(false),
  /** Password / secure text field. Hosts refuse to type here. */
  secure: z.boolean().default(false),
  checked: z.boolean().optional(),
  app: z.string().optional(),
  parent: z.string().optional(),
});
export type AxElement = z.infer<typeof AxElementSchema>;

export const FrameSchema = z.object({
  mime: z.enum(["image/png", "image/jpeg"]),
  /** Base64 image data. Protocol 1.0 carries frames inline; a socket transport is reserved for 1.x. */
  data: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** The screen region (points) this image depicts. image px -> screen: region.x + px * region.width / width */
  region: RectSchema,
  /** True if numbered element marks were drawn on the image. */
  marked: z.boolean().default(false),
});
export type Frame = z.infer<typeof FrameSchema>;

export const ObserveOptionsSchema = z.object({
  displayId: z.string().optional(),
  /** Region to capture (zoom); defaults to the whole display. Screen points. */
  region: RectSchema.optional(),
  frame: z.boolean().default(true),
  maxLongEdge: z.number().int().positive().default(1280),
  maxPixels: z.number().int().positive().optional(),
  format: z.enum(["png", "jpeg"]).default("png"),
  accessibility: z.boolean().default(true),
  /** Max elements in the AX summary. */
  maxElements: z.number().int().positive().default(400),
  marks: z.boolean().default(false),
  ocr: z.boolean().default(false),
});
export type ObserveOptions = z.input<typeof ObserveOptionsSchema>;

export const ObservationSchema = z.object({
  id: z.string(),
  timestamp: z.number(),
  display: DisplayInfoSchema,
  frame: FrameSchema.optional(),
  elements: z.array(AxElementSchema).optional(),
  ocr: z.array(z.object({ text: z.string(), bounds: RectSchema })).optional(),
  cursor: PointSchema,
  focusedApp: z.object({ name: z.string(), id: z.string().optional() }).optional(),
  /** Free-form location, e.g. a URL for the browser device. */
  location: z.string().optional(),
  /** Whether the screen changed since the previous observe() call. */
  changed: z.boolean().default(true),
});
export type Observation = z.infer<typeof ObservationSchema>;

const button = z.enum(["left", "right", "middle"]);
const pt = PointSchema;

/** Actions with everything resolved to screen points. Only these cross the device protocol. */
export const DeviceActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("click"),
    at: pt,
    button: button.default("left"),
    count: z.number().int().min(1).max(3).default(1),
    modifiers: z.array(ModifierSchema).default([]),
  }),
  z.object({ type: z.literal("move"), at: pt }),
  z.object({
    type: z.literal("drag"),
    from: pt,
    to: pt,
    modifiers: z.array(ModifierSchema).default([]),
    durationMs: z.number().int().min(0).default(300),
  }),
  z.object({ type: z.literal("mouse_down"), button: button.default("left") }),
  z.object({ type: z.literal("mouse_up"), button: button.default("left") }),
  z.object({
    type: z.literal("scroll"),
    at: pt,
    dx: z.number(),
    dy: z.number(), // wheel clicks; positive = down/right
    modifiers: z.array(ModifierSchema).default([]),
  }),
  z.object({ type: z.literal("type"), text: z.string() }),
  z.object({ type: z.literal("key"), keys: z.array(z.string()).min(1), repeat: z.number().int().min(1).default(1) }),
  z.object({ type: z.literal("hold_key"), keys: z.array(z.string()).min(1), durationMs: z.number().int().min(0).max(MAX_HOLD_KEY_MS) }),
  z.object({ type: z.literal("open_app"), name: z.string() }),
  z.object({ type: z.literal("open_url"), url: z.string() }),
  z.object({
    type: z.literal("annotate"),
    shape: z.enum(["circle", "box", "arrow", "label"]),
    rect: RectSchema,
    text: z.string().optional(),
    ttlMs: z.number().int().default(3000),
  }),
  z.object({ type: z.literal("clear_annotations") }),
  /**
   * Release every key and mouse button this host pressed for us and has not released yet. Sent
   * when the user takes over. Hosts accept it even while the user is active or after an emergency
   * stop, since it only lets go. Protocol 1.1; a 1.0 host answers `unsupported`.
   */
  z.object({ type: z.literal("release_all") }),
]);
export type DeviceAction = z.infer<typeof DeviceActionSchema>;
export type DeviceActionInput = z.input<typeof DeviceActionSchema>;

/** Reasons a host refused or failed an action. `secure_field`, `blocked_app`, `estopped`, `human_active` are the host's safety floor. */
export const DeviceErrorCodeSchema = z.enum([
  "secure_field",
  "blocked_app",
  "estopped",
  "human_active",
  "out_of_bounds",
  "unsupported",
  "not_found",
  "permission_denied",
  "internal",
]);
export type DeviceErrorCode = z.infer<typeof DeviceErrorCodeSchema>;

export const DeviceActionResultSchema = z.object({
  ok: z.boolean(),
  code: DeviceErrorCodeSchema.optional(),
  message: z.string().optional(),
  /** Element under the pointer at execution time, if the host checked. */
  element: AxElementSchema.optional(),
});
export type DeviceActionResult = z.infer<typeof DeviceActionResultSchema>;

export const WaitStableOptionsSchema = z.object({
  timeoutMs: z.number().int().positive().default(3000),
  quietMs: z.number().int().positive().default(150),
});
export type WaitStableOptions = z.input<typeof WaitStableOptionsSchema>;
export const WaitStableResultSchema = z.object({ stable: z.boolean(), waitedMs: z.number() });
export type WaitStableResult = z.infer<typeof WaitStableResultSchema>;

export const DeviceEventSchema = z.discriminatedUnion("type", [
  /** Real (non-synthetic) mouse or keyboard input detected. The core pauses. */
  z.object({ type: z.literal("human_input"), kind: z.enum(["mouse", "keyboard"]), at: z.number() }),
  /** Double Esc within one second (or the stop button). Host has already cancelled pending input and locked. */
  z.object({ type: z.literal("emergency_stop"), at: z.number(), source: z.string().default("double_escape") }),
  z.object({ type: z.literal("emergency_stop_cleared"), at: z.number() }),
  z.object({ type: z.literal("screen_changed"), at: z.number() }),
  z.object({ type: z.literal("log"), level: z.enum(["debug", "info", "warn", "error"]), message: z.string() }),
]);
export type DeviceEvent = z.infer<typeof DeviceEventSchema>;

export interface Device {
  hello(): Promise<DeviceHello>;
  observe(options?: ObserveOptions): Promise<Observation>;
  perform(action: DeviceActionInput): Promise<DeviceActionResult>;
  elementAt(point: Point): Promise<AxElement | null>;
  waitForStable(options?: WaitStableOptions): Promise<WaitStableResult>;
  onEvent(listener: (event: DeviceEvent) => void): () => void;
  /** Called by the user (never by a model) to unlock after an emergency stop. */
  clearEmergencyStop(): Promise<void>;
  close(): Promise<void>;
}

/* ---------- JSON-RPC 2.0 framing (newline-delimited JSON over stdio) ---------- */

export const DEVICE_METHODS = [
  "hello",
  "observe",
  "perform",
  "elementAt",
  "waitForStable",
  "clearEmergencyStop",
  "shutdown",
] as const;
export type DeviceMethod = (typeof DEVICE_METHODS)[number];

export const JsonRpcRequestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.number(), z.string()]),
  method: z.string(),
  params: z.unknown().optional(),
});
export const JsonRpcResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.number(), z.string(), z.null()]),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string(), data: z.unknown().optional() }).optional(),
});
export const JsonRpcNotificationSchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.literal("event"),
  params: DeviceEventSchema,
});
export type JsonRpcRequest = z.infer<typeof JsonRpcRequestSchema>;
export type JsonRpcResponse = z.infer<typeof JsonRpcResponseSchema>;
