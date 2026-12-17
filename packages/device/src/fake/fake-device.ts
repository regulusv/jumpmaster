import {
  DEVICE_PROTOCOL_VERSION,
  DeviceActionSchema,
  ObserveOptionsSchema,
  WaitStableOptionsSchema,
  rectContains,
  type AxElement,
  type Device,
  type DeviceAction,
  type DeviceActionInput,
  type DeviceActionResult,
  type DeviceEvent,
  type DeviceHello,
  type Observation,
  type ObserveOptions,
  type Point,
  type Rect,
  type WaitStableOptions,
  type WaitStableResult,
  keysAllowedInSecureField,
} from "@jumpmaster/protocol";
import { DeviceEventEmitter, DoubleEscapeDetector } from "../emitter.ts";
import { Raster, fitWithin } from "../raster.ts";

/**
 * A scripted virtual desktop. Implements the full device protocol, including the host safety floor
 * (secure fields, app blocklist, human-first pause, double-Esc emergency stop), so the core and
 * adapters can be tested end to end on Linux CI without a Mac.
 *
 * Frames are colored boxes without text: good enough for mock pilots and text-mode models.
 */

export interface FakeElementSpec {
  id: string;
  role: string;
  label?: string;
  value?: string;
  bounds: Rect;
  enabled?: boolean;
  secure?: boolean;
  checked?: boolean;
  app?: string;
  parent?: string;
  /** Called on left click. */
  onClick?: (ctx: FakeContext) => void;
  /** Called when Enter is pressed while this element is focused. */
  onSubmit?: (ctx: FakeContext) => void;
  /** Accepts drops; called with the dragged element. */
  onDrop?: (dragged: FakeElement, ctx: FakeContext) => void;
  draggable?: boolean;
}

export interface FakeElement extends Required<Pick<FakeElementSpec, "id" | "role" | "bounds">> {
  label: string;
  value: string | undefined;
  enabled: boolean;
  secure: boolean;
  checked: boolean | undefined;
  app: string | undefined;
  parent: string | undefined;
  spec: FakeElementSpec;
}

export interface FakeContext {
  device: FakeDevice;
  element: FakeElement;
  add(spec: FakeElementSpec): void;
  remove(id: string): void;
  get(id: string): FakeElement | undefined;
  setFocusedApp(name: string): void;
  emitLog(message: string): void;
}

export interface FakeDeviceOptions {
  width?: number;
  height?: number;
  scaleFactor?: number;
  elements?: FakeElementSpec[];
  focusedApp?: string;
  /** Apps that are never captured or operated. */
  blocklist?: string[];
  /** After real human input, refuse synthetic input for this long. */
  humanQuietMs?: number;
  /** Simulated time a click takes to settle (for waitForStable). */
  settleMs?: number;
}

const ROLE_COLORS: Record<string, [number, number, number]> = {
  button: [66, 133, 244],
  textfield: [255, 255, 255],
  checkbox: [52, 168, 83],
  link: [26, 115, 232],
  listitem: [210, 214, 222],
  window: [248, 248, 250],
  menuitem: [200, 200, 210],
  statictext: [228, 228, 232],
};

export class FakeDevice implements Device {
  readonly width: number;
  readonly height: number;
  readonly scaleFactor: number;
  readonly blocklist: Set<string>;
  readonly humanQuietMs: number;
  readonly settleMs: number;
  /** Every synthetic action that reached the screen, for assertions. */
  readonly performed: DeviceAction[] = [];
  /** Every action refused by the safety floor. */
  readonly refused: { action: DeviceAction; code: string }[] = [];
  /** Text typed while no text field had focus. */
  strayText = "";
  focusedApp: string;
  cursor: Point = { x: 0, y: 0 };
  annotations: { shape: string; rect: Rect; text?: string }[] = [];

  #elements = new Map<string, FakeElement>();
  #focused: string | undefined;
  #events = new DeviceEventEmitter();
  #esc = new DoubleEscapeDetector();
  #estopped = false;
  #lastHumanInput = -Infinity;
  #version = 0;
  #observedVersion = -1;
  #obsSeq = 0;
  #now: () => number;

  constructor(opts: FakeDeviceOptions = {}, now: () => number = Date.now) {
    this.width = opts.width ?? 1280;
    this.height = opts.height ?? 800;
    this.scaleFactor = opts.scaleFactor ?? 2;
    this.blocklist = new Set((opts.blocklist ?? []).map((s) => s.toLowerCase()));
    this.humanQuietMs = opts.humanQuietMs ?? 1500;
    this.settleMs = opts.settleMs ?? 0;
    this.focusedApp = opts.focusedApp ?? "Desktop";
    this.#now = now;
    for (const e of opts.elements ?? []) this.add(e);
  }

  /* ---------- scripting API (tests and bench setup) ---------- */

  add(spec: FakeElementSpec): void {
    this.#elements.set(spec.id, {
      id: spec.id,
      role: spec.role,
      bounds: spec.bounds,
      label: spec.label ?? "",
      value: spec.value,
      enabled: spec.enabled ?? true,
      secure: spec.secure ?? false,
      checked: spec.checked,
      app: spec.app ?? this.focusedApp,
      parent: spec.parent,
      spec,
    });
    this.#version++;
  }

  remove(id: string): void {
    this.#elements.delete(id);
    if (this.#focused === id) this.#focused = undefined;
    this.#version++;
  }

  get(id: string): FakeElement | undefined {
    return this.#elements.get(id);
  }

  get focused(): FakeElement | undefined {
    return this.#focused ? this.#elements.get(this.#focused) : undefined;
  }

  get estopped(): boolean {
    return this.#estopped;
  }

  /** Mouse buttons pressed by mouse_down and not released yet. */
  readonly buttonsDown = new Set<string>();
  /** Each release_all, with the buttons it let go of. */
  readonly releases: string[][] = [];

  /** Simulate the user touching the mouse or keyboard. */
  simulateHumanInput(kind: "mouse" | "keyboard" = "mouse"): void {
    this.#lastHumanInput = this.#now();
    this.#events.emit({ type: "human_input", kind, at: this.#lastHumanInput });
  }

  /** Simulate the user pressing Esc on the physical keyboard. */
  simulateHumanEscape(): void {
    const at = this.#now();
    this.#lastHumanInput = at;
    this.#events.emit({ type: "human_input", kind: "keyboard", at });
    if (this.#esc.press(at)) this.triggerEmergencyStop("double_escape");
  }

  triggerEmergencyStop(source = "stop_button"): void {
    this.#estopped = true;
    this.#events.emit({ type: "emergency_stop", at: this.#now(), source });
  }

  /* ---------- Device protocol ---------- */

  async hello(): Promise<DeviceHello> {
    return {
      protocolVersion: DEVICE_PROTOCOL_VERSION,
      kind: "fake",
      platform: "fake-desktop",
      displays: [this.#display()],
      capabilities: {
        accessibilityTree: true,
        ocr: false,
        elementMarks: true,
        secureFieldDetection: true,
        humanInputDetection: true,
        emergencyStop: true,
        appBlocklist: true,
        openApp: true,
        openUrl: false,
        annotations: true,
      },
      permissions: { screenRecording: true, accessibility: true, inputMonitoring: true },
    };
  }

  async observe(options?: ObserveOptions): Promise<Observation> {
    const o = ObserveOptionsSchema.parse(options ?? {});
    const region = o.region ?? { x: 0, y: 0, width: this.width, height: this.height };
    const visible = [...this.#elements.values()].filter((e) => !this.#isBlocked(e));
    const changed = this.#observedVersion !== this.#version;
    this.#observedVersion = this.#version;
    const obs: Observation = {
      id: `fake-${++this.#obsSeq}`,
      timestamp: this.#now(),
      display: this.#display(),
      cursor: { ...this.cursor },
      focusedApp: { name: this.focusedApp },
      changed,
    };
    if (o.frame) {
      const fit = fitWithin(region.width, region.height, o.maxLongEdge, o.maxPixels);
      const r = new Raster(fit.width, fit.height);
      const sx = fit.width / region.width;
      const sy = fit.height / region.height;
      for (const e of visible) {
        const c = ROLE_COLORS[e.role] ?? [180, 180, 190];
        const x = (e.bounds.x - region.x) * sx;
        const y = (e.bounds.y - region.y) * sy;
        r.fillRect(x, y, e.bounds.width * sx, e.bounds.height * sy, e.enabled ? c : [190, 190, 190]);
        if (e.checked) r.fillRect(x + 3, y + 3, Math.max(2, e.bounds.width * sx - 6), Math.max(2, e.bounds.height * sy - 6), [20, 90, 30]);
        if (this.#focused === e.id) r.strokeRect(x, y, e.bounds.width * sx, e.bounds.height * sy, [255, 140, 0]);
        if (o.marks) r.fillRect(x, y, 6, 6, [0, 0, 0]);
      }
      obs.frame = {
        mime: "image/png",
        data: r.toPng().toString("base64"),
        width: fit.width,
        height: fit.height,
        region,
        marked: o.marks,
      };
    }
    if (o.accessibility) {
      obs.elements = visible.slice(0, o.maxElements).map((e) => this.#ax(e));
    }
    return obs;
  }

  async elementAt(point: Point): Promise<AxElement | null> {
    const e = this.#hit(point);
    return e ? this.#ax(e) : null;
  }

  async waitForStable(options?: WaitStableOptions): Promise<WaitStableResult> {
    const o = WaitStableOptionsSchema.parse(options ?? {});
    const waited = Math.min(this.settleMs, o.timeoutMs);
    if (waited > 0) await new Promise((r) => setTimeout(r, waited));
    return { stable: this.settleMs <= o.timeoutMs, waitedMs: waited };
  }

  onEvent(listener: (event: DeviceEvent) => void): () => void {
    return this.#events.on(listener);
  }

  async clearEmergencyStop(): Promise<void> {
    this.#estopped = false;
    this.#events.emit({ type: "emergency_stop_cleared", at: this.#now() });
  }

  async close(): Promise<void> {}

  async perform(input: DeviceActionInput): Promise<DeviceActionResult> {
    const a = DeviceActionSchema.parse(input);
    // Letting go is always allowed, even during user input or an emergency stop.
    if (a.type === "release_all") {
      this.releases.push([...this.buttonsDown]);
      this.buttonsDown.clear();
      return { ok: true };
    }
    // ---- host safety floor: checked before anything touches the screen ----
    if (this.#estopped) return this.#refuse(a, "estopped", "emergency stop is active; the user must clear it");
    if (this.#now() - this.#lastHumanInput < this.humanQuietMs)
      return this.#refuse(a, "human_active", "the user is using the mouse or keyboard");

    const at = "at" in a ? a.at : a.type === "drag" ? a.from : undefined;
    if (at && (at.x < 0 || at.y < 0 || at.x >= this.width || at.y >= this.height))
      return this.#refuse(a, "out_of_bounds", `(${at.x},${at.y}) is off screen`);
    const target = at ? this.#hitAny(at) : undefined;
    if (target && this.#isBlocked(target)) return this.#refuse(a, "blocked_app", `${target.app} is on the blocklist`);

    switch (a.type) {
      case "click": {
        this.cursor = { ...a.at };
        this.performed.push(a);
        if (!target) {
          this.#focused = undefined;
          this.#version++;
          return { ok: true };
        }
        if (!target.enabled) return { ok: true, element: this.#ax(target), message: "element is disabled" };
        if (a.button === "left") {
          if (isTextRole(target.role)) this.#focused = target.id;
          if (target.role === "checkbox") target.checked = !target.checked;
          target.spec.onClick?.(this.#ctx(target));
        }
        this.#version++;
        return { ok: true, element: this.#ax(target) };
      }
      case "move":
        this.cursor = { ...a.at };
        this.performed.push(a);
        return { ok: true };
      case "drag": {
        const src = this.#hit(a.from);
        const dst = this.#hit(a.to);
        if (dst && this.#isBlocked(dst)) return this.#refuse(a, "blocked_app", `${dst.app} is on the blocklist`);
        this.cursor = { ...a.to };
        this.performed.push(a);
        if (src?.spec.draggable && dst?.spec.onDrop) {
          dst.spec.onDrop(src, this.#ctx(dst));
          this.#version++;
        }
        return { ok: true };
      }
      case "type": {
        const f = this.focused;
        if (f?.secure) return this.#refuse(a, "secure_field", "refusing to type into a password field; hand it to the user");
        if (f && this.#isBlocked(f)) return this.#refuse(a, "blocked_app", `${f.app} is on the blocklist`);
        this.performed.push(a);
        if (f && isTextRole(f.role)) f.value = (f.value ?? "") + a.text;
        else this.strayText += a.text;
        this.#version++;
        return { ok: true };
      }
      case "key": {
        const f = this.focused;
        if (f?.secure && !keysAllowedInSecureField(a.keys)) return this.#refuse(a, "secure_field", "password field");
        this.performed.push(a);
        for (let i = 0; i < a.repeat; i++) {
          const k = a.keys.join("+");
          if (f && isTextRole(f.role) && k === "backspace") f.value = (f.value ?? "").slice(0, -1);
          else if (f && k === "enter") f.spec.onSubmit?.(this.#ctx(f));
          else if (f && isTextRole(f.role) && (k === "cmd+a" || k === "ctrl+a")) f.spec.value = f.value; // selection is not modeled
        }
        this.#version++;
        return { ok: true };
      }
      case "open_app":
        this.performed.push(a);
        this.focusedApp = a.name;
        if (this.blocklist.has(a.name.toLowerCase())) return this.#refuse(a, "blocked_app", `${a.name} is on the blocklist`);
        this.#version++;
        return { ok: true };
      case "annotate":
        this.annotations.push({ shape: a.shape, rect: a.rect, text: a.text });
        return { ok: true };
      case "clear_annotations":
        this.annotations = [];
        return { ok: true };
      case "scroll":
      case "mouse_down":
      case "mouse_up":
      case "hold_key":
        if (a.type === "hold_key" && this.focused?.secure && !keysAllowedInSecureField(a.keys))
          return this.#refuse(a, "secure_field", "password field");
        this.performed.push(a);
        if (a.type === "scroll") this.cursor = { ...a.at };
        if (a.type === "mouse_down") this.buttonsDown.add(a.button);
        if (a.type === "mouse_up") this.buttonsDown.delete(a.button);
        return { ok: true };
      case "open_url":
        return { ok: false, code: "unsupported", message: "the fake device has no browser" };
    }
  }

  /* ---------- internals ---------- */

  #ctx(element: FakeElement): FakeContext {
    return {
      device: this,
      element,
      add: (s) => this.add(s),
      remove: (id) => this.remove(id),
      get: (id) => this.get(id),
      setFocusedApp: (name) => {
        this.focusedApp = name;
        this.#version++;
      },
      emitLog: (message) => this.#events.emit({ type: "log", level: "info", message }),
    };
  }

  #refuse(action: DeviceAction, code: NonNullable<DeviceActionResult["code"]>, message: string): DeviceActionResult {
    this.refused.push({ action, code });
    return { ok: false, code, message };
  }

  #isBlocked(e: FakeElement): boolean {
    return !!e.app && this.blocklist.has(e.app.toLowerCase());
  }

  /** Topmost element under the point, including blocked ones (for refusal decisions). */
  #hitAny(p: Point): FakeElement | undefined {
    let best: FakeElement | undefined;
    for (const e of this.#elements.values()) {
      if (!rectContains(e.bounds, p)) continue;
      if (!best || e.bounds.width * e.bounds.height <= best.bounds.width * best.bounds.height) best = e;
    }
    return best;
  }

  #hit(p: Point): FakeElement | undefined {
    const e = this.#hitAny(p);
    return e && !this.#isBlocked(e) ? e : undefined;
  }

  #ax(e: FakeElement): AxElement {
    return {
      id: e.id,
      role: e.role,
      label: e.label,
      value: e.secure ? (e.value ? "••••" : "") : e.value,
      bounds: e.bounds,
      enabled: e.enabled,
      focused: this.#focused === e.id,
      secure: e.secure,
      checked: e.checked,
      app: e.app,
      parent: e.parent,
    };
  }

  #display() {
    return { id: "main", bounds: { x: 0, y: 0, width: this.width, height: this.height }, scaleFactor: this.scaleFactor, primary: true };
  }
}

function isTextRole(role: string): boolean {
  return role === "textfield" || role === "textarea" || role === "searchfield" || role === "combobox";
}
