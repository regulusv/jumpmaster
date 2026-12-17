import { existsSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, globalShortcut, ipcMain, screen, session as electronSession, systemPreferences } from "electron";
import { JsonlLogger, jumpmasterHome, loadConfig, type Confirmer } from "@jumpmaster/core";
import { AppController, type DeviceKind } from "./controller.ts";
import { demoDevice, demoDrive, demoTranscriber } from "./demo.ts";

/**
 * Electron main process: one floating bar window, IPC to the controller, the global hotkey.
 *
 * Environment switches (for trying it out and for tests):
 *   JUMPMASTER_DEMO=1          fake desktop + replayed model, no key and no Mac needed
 *   JUMPMASTER_DEVICE=browser  drive a Chrome window instead of the Mac (Linux testing)
 *   JUMPMASTER_URL=...         start page for the browser device
 *   JUMPMASTER_SHOW_BROWSER=1  show the browser device's window
 *   JUMPMASTER_HELPER=...      path to jumpmaster-helper (default: the repo's release build)
 *   JUMPMASTER_SNAPSHOT=x.png  demo only: run the demo task, save a picture of the bar, quit
 */

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, "..", "..", "..", "..");
const isMac = process.platform === "darwin";
const demo = process.env.JUMPMASTER_DEMO === "1" || !!process.env.JUMPMASTER_SNAPSHOT;

function deviceKind(): DeviceKind {
  if (demo) return "fake";
  const k = process.env.JUMPMASTER_DEVICE as DeviceKind | undefined;
  if (k === "macos" || k === "browser") return k;
  return isMac ? "macos" : "browser";
}

function helperPath(): string | undefined {
  const candidates = [process.env.JUMPMASTER_HELPER, join(REPO_ROOT, "native", "macos-helper", ".build", "release", "jumpmaster-helper")];
  return candidates.find((p): p is string => !!p && existsSync(p));
}

/** The names macOS knows this app by: the helper hides these windows and never clicks them. */
function ownAppNames(): string[] {
  const names = new Set([app.getName(), "Jumpmaster"]);
  // Unpackaged runs show up as "Electron".
  if (!app.isPackaged) {
    names.add("Electron");
    names.add("com.github.Electron");
  }
  return [...names];
}

// Headless snapshots (CI, Linux under Xvfb) have no GPU.
if (process.env.JUMPMASTER_SNAPSHOT) app.disableHardwareAcceleration();

let win: BrowserWindow | undefined;
let controller: AppController | undefined;
let seq = 0;
const pendingConfirm = new Map<number, (ok: boolean) => void>();
const pendingAsk = new Map<number, (answer: string | undefined) => void>();

function send(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

/** Let the app the user was in stay frontmost: the helper refuses input while our own app is. */
function yieldFocus(): void {
  if (!isMac || !win) return;
  app.hide();
  setTimeout(() => win?.showInactive(), 120);
}

const confirmer: Confirmer = {
  confirm: (req, signal) =>
    new Promise<boolean>((resolveAnswer) => {
      const id = ++seq;
      pendingConfirm.set(id, resolveAnswer);
      send("confirm", { id, description: req.description, reasons: req.reasons, countdownMs: req.countdownMs });
      win?.showInactive();
      signal.addEventListener(
        "abort",
        () => {
          if (pendingConfirm.delete(id)) {
            send("confirm-cancel", id);
            resolveAnswer(false);
          }
        },
        { once: true },
      );
    }),
  ask: (question, signal) =>
    new Promise<string | undefined>((resolveAnswer) => {
      const id = ++seq;
      pendingAsk.set(id, resolveAnswer);
      send("ask", { id, question });
      win?.showInactive();
      signal.addEventListener(
        "abort",
        () => {
          if (pendingAsk.delete(id)) {
            send("confirm-cancel", id);
            resolveAnswer(undefined);
          }
        },
        { once: true },
      );
    }),
};

function createWindow(): BrowserWindow {
  const area = screen.getPrimaryDisplay().workArea;
  const width = 460;
  const height = Math.min(700, area.height - 40);
  const w = new BrowserWindow({
    width,
    height,
    x: area.x + area.width - width - 20,
    y: area.y + 20,
    minWidth: 380,
    minHeight: 420,
    show: false,
    title: "Jumpmaster",
    alwaysOnTop: true,
    // A non-activating panel on macOS: typing into the bar does not take focus from the app the
    // user wants operated (like Spotlight). Unverified until it runs on a Mac.
    ...(isMac ? { type: "panel", vibrancy: "hud", visualEffectState: "active", titleBarStyle: "hiddenInset", backgroundColor: "#00000000" } : { backgroundColor: "#15171c" }),
    webPreferences: {
      preload: join(here, "..", "preload", "index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  if (isMac) w.setAlwaysOnTop(true, "floating");
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  if (process.env.ELECTRON_RENDERER_URL) void w.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void w.loadFile(join(here, "..", "renderer", "index.html"));
  w.once("ready-to-show", () => w.show());
  // Page errors go to the terminal the app was started from.
  w.webContents.on("preload-error", (_e, path, err) => console.error(`[jumpmaster] preload ${path}: ${err.message}`));
  w.webContents.on("console-message", (e) => {
    const { level, message } = e as unknown as { level: string; message: string };
    if (level === "error" || level === "warning") console.error(`[page] ${message}`);
  });
  w.webContents.on("render-process-gone", (_e, d) => console.error(`[jumpmaster] page crashed: ${d.reason}`));
  return w;
}

function toggle(): void {
  if (!win) return;
  if (win.isVisible() && win.isFocused()) {
    win.hide();
    return;
  }
  win.show();
  win.focus();
  send("focus-input", null);
  void controller?.refreshView();
}

async function main(): Promise<void> {
  await app.whenReady();
  const { config } = await loadConfig(process.env.JUMPMASTER_CONFIG);

  // Microphone for push-to-talk: ask macOS once, and let our own page use it.
  if (isMac) await systemPreferences.askForMediaAccess("microphone").catch(() => false);
  electronSession.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "media"));

  win = createWindow();
  const kind = deviceKind();
  // One event log per app launch (no images; typed text kept as its length only).
  const logger = config.log.enabled ? new JsonlLogger(config.log.dir ?? join(jumpmasterHome(), "logs"), `app-${process.pid}`) : undefined;
  if (logger) console.error(`[jumpmaster] event log: ${logger.path}`);
  app.on("will-quit", () => void logger?.close());
  controller = new AppController({
    config,
    deviceKind: kind,
    confirmer,
    demo,
    ownAppNames: ownAppNames(),
    helperPath: helperPath(),
    showBrowser: process.env.JUMPMASTER_SHOW_BROWSER === "1",
    startUrl: process.env.JUMPMASTER_URL,
    ...(demo ? { openDevice: async () => demoDevice(), drive: demoDrive(), transcriber: demoTranscriber } : {}),
    hooks: {
      onState: (s) => send("state", s),
      onFrame: (f) => send("frame", f),
      onMarker: (m) => send("marker", m),
      onSpeech: (data, mime) => send("speech", { data, mime }),
      onEvent: (e) => logger?.write(e),
    },
  });

  ipcMain.handle("get-state", () => controller!.state);
  ipcMain.handle("submit", (_e, text: string) => {
    const startsRun = !controller!.running;
    controller!.submit(String(text));
    if (startsRun) yieldFocus();
  });
  ipcMain.handle("stop", () => controller!.stop());
  ipcMain.handle("resume", () => controller!.resume());
  ipcMain.handle("refresh-view", () => controller!.refreshView());
  ipcMain.handle("voice-replies", (_e, on: boolean) => controller!.setVoiceReplies(!!on));
  ipcMain.handle("transcribe", async (_e, audio: { data: string; mime: string }) => {
    const startsRun = !controller!.running;
    const text = await controller!.transcribe(audio);
    if (text && startsRun) yieldFocus();
    return text;
  });
  ipcMain.handle("confirm-answer", (_e, id: number, ok: boolean) => {
    pendingConfirm.get(id)?.(!!ok);
    pendingConfirm.delete(id);
    yieldFocus();
  });
  ipcMain.handle("ask-answer", (_e, id: number, answer: string | undefined) => {
    pendingAsk.get(id)?.(answer || undefined);
    pendingAsk.delete(id);
    yieldFocus();
  });

  const hotkey = config.app.hotkey;
  if (!globalShortcut.register(hotkey, toggle)) console.error(`[jumpmaster] could not register ${hotkey}; another app may own it`);

  await controller.init();

  if (process.env.JUMPMASTER_SNAPSHOT) {
    const out = process.env.JUMPMASTER_SNAPSHOT;
    await new Promise((r) => setTimeout(r, 800));
    controller.submit("Write a shopping list note and save it");
    // Mid-run, then after the run.
    await new Promise((r) => setTimeout(r, 2300));
    writeFileSync(out.replace(/\.png$/, "-running.png"), (await win.webContents.capturePage()).toPNG());
    await controller.settled();
    await new Promise((r) => setTimeout(r, 600));
    writeFileSync(out, (await win.webContents.capturePage()).toPNG());
    app.quit();
  }
}

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  void controller?.close();
});
app.on("window-all-closed", () => app.quit());

main().catch((err) => {
  console.error(err);
  app.exit(1);
});
