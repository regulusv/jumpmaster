# Changelog

## 0.1.0-preview.1 (unreleased)

First developer preview (milestone M1).

- `anydive` command line: `run`, `models`, `doctor`, `init`, `bench list|verify|estimate|run|report`, `device serve-fake`.
- Model adapters: Anthropic computer toolset, OpenAI computer tool, Gemini Computer Use, and a generic OpenAI-compatible adapter (vision and text modes) for DeepSeek, Qwen, Doubao, Kimi, GLM, OpenRouter, Ollama and LM Studio. Adapters other than the verified ones are tested against recorded responses only.
- Devices: macOS helper (Swift, source only in this preview; build it on your Mac), headless-browser device, fake device, device protocol 1.0.
- Safety floor: blocklist, secure fields, pause on human input, double-Esc emergency stop, confirmation policy.
- Benchmark: 30 tasks (24 practice-canvas, 6 macOS), judges, reference solutions, run records, leaderboard generator.
- Fixes from the M1 code review (before the preview went public):
  - Policy judges every press by the element it lands on (targeted typing, mouse down/up, drops, Enter/Space on a focused button) and re-reads focus before each action in a turn.
  - Secure-field checks cover key chords and key holds on every device; key holds are capped at 5 s; the macOS helper posts input off the main thread and stops on human input or double Esc mid-action.
  - Confirmations no longer approve themselves after 5 s; the countdown is opt-in. `anydive run` refuses the real desktop without the stop switch unless `--allow-no-stop-switch`.
  - Leaderboard ranks only complete rows from one harness version, hides mock models, rejects duplicate records. T19 and other canvas judges read a reload-proof journal and check the final URL. macOS tasks are scoped to their apps. Benchmark runs turn off server-side model fallback and record the model that answered.
