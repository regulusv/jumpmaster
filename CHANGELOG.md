# Changelog

## 0.1.0-preview.1 (unreleased)

First developer preview (milestone M1).

- `anydive` command line: `run`, `models`, `doctor`, `init`, `bench list|verify|estimate|run|report`, `device serve-fake`.
- Model adapters: Anthropic computer toolset, OpenAI computer tool, Gemini Computer Use, and a generic OpenAI-compatible adapter (vision and text modes) for DeepSeek, Qwen, Doubao, Kimi, GLM, OpenRouter, Ollama and LM Studio. Adapters other than the verified ones are tested against recorded responses only.
- Devices: macOS helper (Swift, source only in this preview; build it on your Mac), headless-browser device, fake device, device protocol 1.0.
- Safety floor: blocklist, secure fields, pause on human input, double-Esc emergency stop, confirmation policy.
- Benchmark: 30 tasks (24 practice-canvas, 6 macOS), judges, reference solutions, run records, leaderboard generator.
