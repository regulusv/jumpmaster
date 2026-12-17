# Changelog

## 0.1.0-dev (app, unreleased)

The Skydive-style app comes first; the benchmark stays as a side feature.

- macOS app (`apps/desktop`, Electron): a floating bar with a live view of what the model sees and a ring where the next action lands, the model's narration as subtitles and speech, the activity list, a text box, hold-to-talk, Stop and Resume, confirmation cards. `⌥Space` shows it. The bar is on the helper's blocklist, so it is never captured or clicked. `pnpm app:demo` runs it with a fake desktop and a replayed model.
- Streaming driving (mode E) with Gemini Live: one connection per task, frames pushed as the screen changes, actions as function calls, narration as speech; resumption after the server's goAway; falls back to a turn-based model when the session fails. Also in the CLI: `jumpmaster run --mode stream`.
- Push-to-talk speech to text (`app.transcriber`, Gemini Flash-Lite by default). New `[app]` config section.
- Fixes from the fifth review: answering a confirmation card or a question with the mouse or keyboard no longer counts as a takeover, and the approved action waits until the helper accepts input again (S1); Stop is also shown while paused (S2); a new instruction clears the helper's emergency stop (S3); a fallback model gets the task and the user's messages (S4); with Gemini Live, what the model was still saying when a turn was dropped no longer leaks into the next turn, its late tool calls are refused, and a silent model ends the turn after 30 s (S5); the helper reports steady mouse movement every 250 ms instead of once (S6). Calls dropped mid-turn are no longer reported as "not executed" (S7). The app waits 3 s after the user's last input before resuming (S9). Helper: a compile error in elementAt, an overflow in element ids, and unlocked observation state (S11).
- Not run on a Mac yet; see docs/mac-checklist.zh-CN.md.

## 0.1.0-preview.1 (unreleased)

First developer preview (milestone M1).

- `jumpmaster` command line: `run`, `models`, `doctor`, `init`, `bench list|verify|estimate|run|report`, `device serve-fake`.
- Model adapters: Anthropic computer toolset, OpenAI computer tool, Gemini Computer Use, and a generic OpenAI-compatible adapter (vision and text modes) for DeepSeek, Qwen, Doubao, Kimi, GLM, OpenRouter, Ollama and LM Studio. Adapters other than the verified ones are tested against recorded responses only.
- Devices: macOS helper (Swift, source only in this preview; build it on your Mac), headless-browser device, fake device, device protocol 1.1.
- Safety floor: blocklist, secure fields, pause on human input, double-Esc emergency stop, confirmation policy.
- Benchmark: 30 tasks (24 practice-canvas, 6 macOS), judges, reference solutions, run records, leaderboard generator.
- Fixes from the M1 code review (before the preview went public):
  - Policy judges every press by the element it lands on (targeted typing, mouse down/up, drops, Enter/Space on a focused button) and re-reads focus before each action in a turn.
  - Secure-field checks cover key chords and key holds on every device; key holds are capped at 5 s; the macOS helper posts input off the main thread and stops on human input or double Esc mid-action.
  - Confirmations no longer approve themselves after 5 s; the countdown is opt-in. `jumpmaster run` refuses the real desktop without the stop switch unless `--allow-no-stop-switch`.
  - Leaderboard places only complete rows from one harness version, hides mock models, rejects duplicate records. T19 and other canvas judges read a reload-proof journal and check the final URL. macOS tasks are scoped to their apps. Benchmark runs turn off server-side model fallback and record the model that answered.
- Benchmark and speed changes confirmed with the design (before the preview went public):
  - Canvas tasks build their data from a seed (names, amounts, order, target). The seed is in every record; `--seed` replays a round; `--seeds-file` runs held-out seeds kept out of the repository. CI checks every reference solution and judge on four seeds.
  - Leaderboard: 95% intervals (bootstrap over tasks), tiers by overlapping intervals instead of ranks, "Solved 3/3" next to "Solved 2/3", speed columns (time per task, step ratio, reaction time) and success-against-cost/time points.
  - Realtime tier: 7 new canvas tasks (reaction, moving pages, interrupt and resume) with time limits, scored in their own column.
  - Fast loop (`--fast-loop`): frames only on change, smallest frame, stable cached prompt, at most 3 actions per reply, rest dropped when the screen drifts. It is its own leaderboard mode.
  - Local reflexes for interactive use: "scroll down", "copy", "switch window" and similar run without a model call, through the policy engine.
  - M02 (Calculator) now checks the result shown in Calculator, not only the model's answer.
- Fixes from the second review (before the preview went public):
  - Every action's landing point is re-checked on the live screen just before it runs. An element that is gone, relabelled, or moved after an earlier action in the same reply stops the reply; policy judges the control really under the point.
  - Realtime tier: reaction and build tasks start their clock at a Start button; more than 2 blind or wrong clicks fail; realtime runs never wait for the screen to settle; the Realtime and Reaction columns stay out of the published table until the deadlines are calibrated with real models.
- Human input and latency (design rev 58, before the preview went public):
  - Human input wins: on `human_input` the core releases every key and mouse button it holds (new device action `release_all`, device protocol 1.1), stops the running action, drops the rest of the reply and tells the model to decide again from the new screen. The browser and fake devices can simulate the user.
  - Every action records six moments (screenshot, request, first model output, action ready, input start, input done) in the run record; `leaderboard.json` has the median of each stage for realtime runs. Adapters report the first streamed output.
  - Realtime tier: new task R08 (human conflict): the user grabs the mouse and changes the screen while the model holds a button; the model must stop, let go, look again and finish. Its 1 s limit is not calibrated.
- Fixes from the third review (before the preview went public):
  - R05 can no longer be passed by clicking Deploy on a timetable: one early click fails, the build takes 4 to 30 s, and the deadline is 10 s.
  - The macOS helper speaks device protocol 1.1 and implements `release_all`, leaving alone a button the user is physically holding; it also lets go before it exits. When a device cannot confirm the release, the command line warns the user in red.
- Where the time and money go (before the six-model round; harness 0.1.0-preview.2):
  - A seventh moment per step: when the app's screen settled after the action, and how long the core waited for it. Each record splits its whole duration into segments along the critical path (capture, perceive, generate, dispatch, app wait, idle, other), with the share spent generating output. A model's own `wait` has a done time: the part while the screen was still changing is app wait, the rest is idle, never output (fourth review Q1); the segments add up to the run's duration and the output share is taken of it (Q2).
  - The speed score takes the app wait out: "Time / task" no longer charges a slow app to the model, and "App wait" is shown on its own. Two new basic canvas tasks with a slow app (T25 save then publish, T26 slow search and update).
  - Tokens per model turn (new input, cache reads, cache writes, output) in every record; the table has "Cost / task (median)".
