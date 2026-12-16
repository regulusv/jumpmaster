import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, normalize, resolve, sep } from "node:path";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from "playwright-core";
import {
  DEVICE_PROTOCOL_VERSION,
  DeviceActionSchema,
  ObserveOptionsSchema,
  WaitStableOptionsSchema,
  type AxElement,
  type Device,
  type DeviceActionInput,
  type DeviceActionResult,
  type DeviceEvent,
  type DeviceHello,
  type Modifier,
  type Observation,
  type ObserveOptions,
  type Point,
  type WaitStableOptions,
  type WaitStableResult,
  keysAllowedInSecureField,
} from "@anydive/protocol";
import { DeviceEventEmitter } from "../emitter.ts";
import { fitWithin } from "../raster.ts";
import {
  activeIsSecure,
  collectElements,
  drawAnnotation,
  drawMarks,
  removeMarks,
  setOverlayHidden,
  waitQuiet,
  type PageAxElement,
} from "./page-scripts.ts";

/**
 * Headless-browser device (Playwright). Runs the practice-canvas benchmark tasks on any OS and in CI.
 * The page is the whole "screen". Accessibility summary comes from the DOM.
 */

export interface BrowserDeviceOptions {
  /** Chrome/Chromium binary. Defaults to $ANYDIVE_CHROME, then common install paths. */
  executablePath?: string;
  headless?: boolean;
  width?: number;
  height?: number;
  /** Serve local directories at fake origins, e.g. { "http://practice.anydive.test": "/path/to/pages" }. */
  sites?: Record<string, string>;
  startUrl?: string;
  /** Hostnames treated like blocklisted apps: never operated. */
  blockedHosts?: string[];
  /** Block all network access except `sites` (default true: benchmark runs are hermetic). */
  offline?: boolean;
}

const CHROME_PATHS = [
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
];

export function findChrome(): string | undefined {
  const env = process.env.ANYDIVE_CHROME;
  if (env && existsSync(env)) return env;
  return CHROME_PATHS.find((p) => existsSync(p));
}

const KEY_MAP: Record<string, string> = {
  enter: "Enter",
  escape: "Escape",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  space: "Space",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  capslock: "CapsLock",
  insert: "Insert",
  // The practice canvas behaves like a Mac app: cmd maps to Meta on macOS and Control elsewhere.
  cmd: "ControlOrMeta",
  ctrl: "Control",
  alt: "Alt",
  shift: "Shift",
  fn: "Fn",
};

export function toPlaywrightKey(k: string): string {
  if (KEY_MAP[k]) return KEY_MAP[k];
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(k)) return k.toUpperCase();
  if (k.length === 1) return /[a-z]/.test(k) ? `Key${k.toUpperCase()}` : k;
  return k;
}

function modifiersToKeys(mods: Modifier[]): string[] {
  return mods.map((m) => toPlaywrightKey(m));
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

export class BrowserDevice implements Device {
  readonly browser: Browser;
  readonly context: BrowserContext;
  readonly page: Page;
  readonly width: number;
  readonly height: number;
  readonly blockedHosts: Set<string>;
  #cdp: CDPSession;
  #events = new DeviceEventEmitter();
  #obsSeq = 0;
  #lastFrameHash = "";
  #cursor: Point = { x: 0, y: 0 };
  #version: string;

  private constructor(browser: Browser, context: BrowserContext, page: Page, cdp: CDPSession, opts: BrowserDeviceOptions) {
    this.browser = browser;
    this.context = context;
    this.page = page;
    this.#cdp = cdp;
    this.width = opts.width ?? 1280;
    this.height = opts.height ?? 800;
    this.blockedHosts = new Set(opts.blockedHosts ?? []);
    this.#version = browser.version();
  }

  static async launch(opts: BrowserDeviceOptions = {}): Promise<BrowserDevice> {
    const executablePath = opts.executablePath ?? findChrome();
    if (!executablePath)
      throw new Error("No Chrome/Chromium found. Install Google Chrome or set ANYDIVE_CHROME to the browser binary.");
    const browser = await chromium.launch({
      executablePath,
      headless: opts.headless ?? true,
      args: ["--no-sandbox", "--disable-dev-shm-usage", "--font-render-hinting=none", "--disable-gpu", "--disable-component-update", "--disable-background-networking", "--no-first-run"],
    });
    const width = opts.width ?? 1280;
    const height = opts.height ?? 800;
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      locale: "en-US",
      timezoneId: "UTC",
      reducedMotion: "reduce",
    });
    const sites = opts.sites ?? {};
    const offline = opts.offline ?? true;
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      const dir = sites[url.origin];
      if (dir) {
        const rel = normalize(decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname)).replace(/^([/\\])+/, "");
        const root = resolve(dir);
        const file = resolve(root, rel);
        if (!file.startsWith(root + sep)) return route.fulfill({ status: 403 });
        try {
          const body = await readFile(file);
          return route.fulfill({ status: 200, body, contentType: MIME[extname(file)] ?? "application/octet-stream" });
        } catch {
          return route.fulfill({ status: 404, body: "not found" });
        }
      }
      if (offline || url.protocol === "file:") return route.abort("blockedbyclient");
      return route.continue();
    });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const dev = new BrowserDevice(browser, context, page, cdp, opts);
    if (opts.startUrl) await page.goto(opts.startUrl);
    return dev;
  }

  async hello(): Promise<DeviceHello> {
    return {
      protocolVersion: DEVICE_PROTOCOL_VERSION,
      kind: "browser",
      platform: `${process.platform} headless-chrome ${this.#version}`,
      displays: [this.#display()],
      capabilities: {
        accessibilityTree: true,
        ocr: false,
        elementMarks: true,
        secureFieldDetection: true,
        humanInputDetection: false,
        emergencyStop: false,
        appBlocklist: this.blockedHosts.size > 0,
        openApp: false,
        openUrl: true,
        annotations: true,
      },
      permissions: {},
    };
  }

  async observe(options?: ObserveOptions): Promise<Observation> {
    const o = ObserveOptionsSchema.parse(options ?? {});
    const region = o.region ?? { x: 0, y: 0, width: this.width, height: this.height };
    let elements: AxElement[] | undefined;
    if (o.accessibility || o.marks) {
      const raw = (await this.page.evaluate(collectElements, { max: o.maxElements })) as PageAxElement[];
      const app = this.#app();
      elements = raw.map((e) => ({ ...e, app }));
    }
    const obs: Observation = {
      id: `browser-${++this.#obsSeq}`,
      timestamp: Date.now(),
      display: this.#display(),
      cursor: { ...this.#cursor },
      focusedApp: { name: this.#app() },
      location: this.page.url(),
      changed: true,
    };
    if (o.frame) {
      // Upscale zoom regions up to 2x so small text becomes legible; never upscale full frames.
      const upscale = o.region ? 2 : 1;
      const fit = fitWithin(region.width * upscale, region.height * upscale, o.maxLongEdge, o.maxPixels);
      const scale = (fit.width / region.width) * 1;
      if (o.marks && elements) {
        await this.page.evaluate(
          drawMarks,
          elements.filter((e) => e.role !== "statictext").map((e) => ({ id: e.id, x: e.bounds.x, y: e.bounds.y })),
        );
      }
      await this.page.evaluate(setOverlayHidden, true);
      try {
        const shot = (await this.#cdp.send("Page.captureScreenshot", {
          format: o.format,
          ...(o.format === "jpeg" ? { quality: 80 } : {}),
          clip: { x: region.x, y: region.y, width: region.width, height: region.height, scale },
          captureBeyondViewport: false,
        })) as { data: string };
        const hash = createHash("sha1").update(shot.data).digest("hex");
        obs.changed = hash !== this.#lastFrameHash;
        if (!o.region) this.#lastFrameHash = hash;
        obs.frame = {
          mime: o.format === "jpeg" ? "image/jpeg" : "image/png",
          data: shot.data,
          width: Math.round(region.width * scale),
          height: Math.round(region.height * scale),
          region,
          marked: o.marks,
        };
      } finally {
        await this.page.evaluate(setOverlayHidden, false);
        if (o.marks) await this.page.evaluate(removeMarks);
      }
    }
    if (o.accessibility) obs.elements = elements;
    return obs;
  }

  async elementAt(point: Point): Promise<AxElement | null> {
    const e = (await this.page.evaluate(collectElements, { max: 1, point })) as PageAxElement | null;
    return e ? { ...e, app: this.#app() } : null;
  }

  async waitForStable(options?: WaitStableOptions): Promise<WaitStableResult> {
    const o = WaitStableOptionsSchema.parse(options ?? {});
    try {
      await this.page.waitForLoadState("domcontentloaded", { timeout: o.timeoutMs });
      return await this.page.evaluate(waitQuiet, { quietMs: o.quietMs, timeoutMs: o.timeoutMs });
    } catch {
      return { stable: false, waitedMs: o.timeoutMs };
    }
  }

  onEvent(listener: (event: DeviceEvent) => void): () => void {
    return this.#events.on(listener);
  }

  async clearEmergencyStop(): Promise<void> {}

  async close(): Promise<void> {
    await this.browser.close().catch(() => {});
  }

  async perform(input: DeviceActionInput): Promise<DeviceActionResult> {
    const a = DeviceActionSchema.parse(input);
    if (this.blockedHosts.has(this.#host())) return { ok: false, code: "blocked_app", message: `${this.#host()} is blocked` };
    const inBounds = (p: Point) => p.x >= 0 && p.y >= 0 && p.x < this.width && p.y < this.height;
    const m = this.page.mouse;
    const k = this.page.keyboard;
    try {
      switch (a.type) {
        case "click": {
          if (!inBounds(a.at)) return { ok: false, code: "out_of_bounds", message: `(${a.at.x},${a.at.y}) is outside the page` };
          const element = await this.elementAt(a.at);
          const mods = modifiersToKeys(a.modifiers);
          for (const mk of mods) await k.down(mk);
          await m.click(a.at.x, a.at.y, { button: a.button, clickCount: a.count });
          for (const mk of mods.reverse()) await k.up(mk);
          this.#cursor = { ...a.at };
          return { ok: true, element: element ?? undefined };
        }
        case "move":
          if (!inBounds(a.at)) return { ok: false, code: "out_of_bounds", message: "outside the page" };
          await m.move(a.at.x, a.at.y, { steps: 4 });
          this.#cursor = { ...a.at };
          return { ok: true };
        case "drag": {
          if (!inBounds(a.from) || !inBounds(a.to)) return { ok: false, code: "out_of_bounds", message: "outside the page" };
          const mods = modifiersToKeys(a.modifiers);
          for (const mk of mods) await k.down(mk);
          await m.move(a.from.x, a.from.y);
          await m.down();
          const steps = Math.max(8, Math.round(a.durationMs / 16));
          await m.move(a.to.x, a.to.y, { steps });
          await m.up();
          for (const mk of mods.reverse()) await k.up(mk);
          this.#cursor = { ...a.to };
          return { ok: true };
        }
        case "mouse_down":
          await m.down({ button: a.button });
          return { ok: true };
        case "mouse_up":
          await m.up({ button: a.button });
          return { ok: true };
        case "scroll": {
          await m.move(a.at.x, a.at.y);
          const mods = modifiersToKeys(a.modifiers);
          for (const mk of mods) await k.down(mk);
          await m.wheel(a.dx * 100, a.dy * 100);
          for (const mk of mods.reverse()) await k.up(mk);
          this.#cursor = { ...a.at };
          return { ok: true };
        }
        case "type":
          // Host safety floor: never type into a password field.
          if (await this.page.evaluate(activeIsSecure))
            return { ok: false, code: "secure_field", message: "refusing to type into a password field; hand it to the user" };
          await k.type(a.text, { delay: 5 });
          return { ok: true };
        case "key": {
          const combo = a.keys.map(toPlaywrightKey).join("+");
          if (!keysAllowedInSecureField(a.keys) && (await this.page.evaluate(activeIsSecure)))
            return { ok: false, code: "secure_field", message: "refusing to type into a password field" };
          for (let i = 0; i < a.repeat; i++) await k.press(combo);
          return { ok: true };
        }
        case "hold_key": {
          if (!keysAllowedInSecureField(a.keys) && (await this.page.evaluate(activeIsSecure)))
            return { ok: false, code: "secure_field", message: "refusing to type into a password field" };
          const keys = a.keys.map(toPlaywrightKey);
          for (const x of keys) await k.down(x);
          await new Promise((r) => setTimeout(r, a.durationMs));
          for (const x of keys.reverse()) await k.up(x);
          return { ok: true };
        }
        case "open_url": {
          const url = new URL(a.url);
          if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, code: "unsupported", message: "only http(s) URLs" };
          if (this.blockedHosts.has(url.host)) return { ok: false, code: "blocked_app", message: `${url.host} is blocked` };
          await this.page.goto(a.url, { waitUntil: "domcontentloaded" });
          return { ok: true };
        }
        case "open_app":
          return { ok: false, code: "unsupported", message: "the browser device cannot open native apps" };
        case "annotate":
          await this.page.evaluate(drawAnnotation, { shape: a.shape, rect: a.rect, text: a.text, ttlMs: a.ttlMs });
          return { ok: true };
        case "clear_annotations":
          await this.page.evaluate(() => {
            for (const el of Array.from(document.querySelectorAll("[data-anydive-overlay]"))) el.remove();
          });
          return { ok: true };
      }
    } catch (err) {
      return { ok: false, code: "internal", message: err instanceof Error ? err.message.split("\n")[0] : String(err) };
    }
  }

  /** Benchmark-only escape hatch for judges. Not part of the device protocol; models never reach it. */
  async inspect<T>(fn: () => T | Promise<T>): Promise<T> {
    return (await this.page.evaluate(fn)) as T;
  }

  #host(): string {
    try {
      return new URL(this.page.url()).host;
    } catch {
      return "";
    }
  }

  #app(): string {
    return this.#host() || "browser";
  }

  #display() {
    return { id: "viewport", bounds: { x: 0, y: 0, width: this.width, height: this.height }, scaleFactor: 1, primary: true };
  }
}
