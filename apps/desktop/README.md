# Jumpmaster for macOS (app)

A floating bar: say or type what you want done, and Jumpmaster looks at the screen and does it. Move the mouse to take over; press Esc twice to stop everything.

```
┌ Electron main ──────────────────────────────┐     ┌ jumpmaster-helper (Swift) ┐
│ index.ts   window, hotkey, IPC, confirm     │     │ capture, accessibility,   │
│ controller.ts  (no Electron: tested on Linux)│────▶│ input, human input, Esc×2 │
│   Session (core) + pilots (providers)       │ RPC └───────────────────────────┘
└──────────────▲──────────────────────────────┘
               │ preload bridge (window.jumpmaster)
┌ renderer (React) ───────────────────────────┐
│ live view + markers, subtitle, activity,    │
│ text box, hold-to-talk, Stop / Resume       │
└─────────────────────────────────────────────┘
```

- **Model.** `gemini:gemini-3.8-live` by default, in streaming mode: one Live API connection per task, a frame pushed whenever the screen changes (at most 1/s), actions back as function calls, narration as speech and subtitles. Falls back to `gemini:gemini-3.8-flash` (turn-based computer use) if the live session fails. Change both under `[app]` in `~/.jumpmaster/config.toml`.
- **Voice.** Hold the mic button and speak; the clip is transcribed (`app.transcriber`, Gemini Flash-Lite by default) and sent like typed text. While a task runs, anything you say or type goes to it as a new instruction.
- **Live view.** What the model sees, about once a second during a run, with a ring where the next action lands.
- **Your windows stay out.** The bar is on the helper's blocklist: it is not captured and never clicked.

## Run

```sh
pnpm install
pnpm app:demo          # no key, no Mac needed: fake desktop + replayed model
pnpm app               # the real thing (macOS, needs the helper and a key)
```

`pnpm app` builds and starts the app in development mode. Start it from a terminal that has Screen Recording, Accessibility and Input Monitoring (System Settings → Privacy & Security); macOS asks for the microphone on first use.

Environment switches: `JUMPMASTER_DEMO=1`, `JUMPMASTER_DEVICE=browser` (drive a Chrome window, for Linux), `JUMPMASTER_URL`, `JUMPMASTER_SHOW_BROWSER=1`, `JUMPMASTER_HELPER=/path/to/jumpmaster-helper`, `JUMPMASTER_SNAPSHOT=out.png` (demo run, save pictures of the bar, quit).

## Status

Preview. Tested on Linux: the controller (9 tests), the streaming adapter against recorded messages, and the demo under Xvfb. **Not yet run on a Mac**; see [docs/mac-checklist.zh-CN.md](../../docs/mac-checklist.zh-CN.md). Not done yet: packaging (signed dmg), the settings screen, the model picker by benchmark score, sending your voice straight into the live session (today it goes through speech to text first).
