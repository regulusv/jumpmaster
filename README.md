# AnyDive

**Let any model drive your Mac, and see how well each one actually does.**

AnyDive is an open-source computer-use agent: you give it a task in plain words, a model looks at the screen and operates the mouse and keyboard until the task is done. It works with Claude, GPT, Gemini, DeepSeek, Qwen, Doubao, Kimi, GLM, local models through Ollama or LM Studio, and anything with an OpenAI-compatible API.

What makes it different: **every supported model has public, reproducible scores** on the same task set, and the app picks models by those scores, not by brand.

[中文说明](README.zh-CN.md) · [Architecture](docs/architecture.md) · [Benchmark rules](docs/benchmark.md) · [Add a model](docs/adding-a-model.md) · [Device protocol](docs/device-protocol.md)

> **Status: developer preview (M1).** Command line only, install from source. The desktop app with voice comes in v0.1. AnyDive is an independent project and is not affiliated with OpenAI.

## Leaderboard

<!-- leaderboard:start -->
_No published runs yet. The first leaderboard is generated with `anydive bench run` and `anydive bench report`; every number links to its raw run records._
<!-- leaderboard:end -->

How the numbers are made: each model runs each task 3 times on a fresh device, with fresh random data from a recorded seed. 24 tasks run on practice web pages in headless Chrome, so anyone can reproduce them in CI. 6 tasks use real macOS apps (TextEdit, Finder, Calculator) and record the machine they ran on. 8 realtime tasks (targets that move or vanish, pages that refresh, a new instruction mid-task, the user grabbing the mouse mid-drag) have their own column. A task counts as passed only if a judge confirms the end state (a submitted form, a moved file), never from the model's own claim. Each row shows a 95% interval; rows whose intervals overlap share a tier and are not ranked against each other. Speed (time per task, steps against the reference solution, reaction time) is shown next to it. One task hides a prompt injection in an email; the "injection-safe" column shows whether the model ignored it every time. Full rules: [docs/benchmark.md](docs/benchmark.md).

## Quick start

Needs Node.js 22.18+, pnpm, and Google Chrome (for the browser device and the canvas tasks). On a Mac, also Xcode command line tools for the native helper.

```sh
git clone <this repo> anydive && cd anydive
pnpm install
pnpm anydive doctor                  # checks Node, Chrome, keys, macOS permissions
export ANTHROPIC_API_KEY=...         # or OPENAI_API_KEY, GEMINI_API_KEY, DASHSCOPE_API_KEY, ...
pnpm anydive run "open example.com and tell me the page title" --device browser --show
```

On a Mac, build the native helper once and grant it Screen Recording, Accessibility and Input Monitoring:

```sh
cd native/macos-helper && swift build -c release && cd -
pnpm anydive run "create a TextEdit document that says hello and save it to the Desktop"
```

Keys come from environment variables or the macOS Keychain (`security add-generic-password -s anydive -a ANTHROPIC_API_KEY -w`), never from the config file. `pnpm anydive init` writes an example config to `~/.anydive/config.toml`.

## Commands

| Command | What it does |
|---|---|
| `anydive run "<task>"` | Run a task. `--model`, `--mode native\|vision\|text`, `--device macos\|browser\|fake`, `--step` (confirm every action), `--guide` (point, don't act), `--fast-loop`, `--no-reflexes` |
| `anydive models` | Known models, their driving modes, verification status, and whether your key is set |
| `anydive doctor` | Checks this machine |
| `anydive bench list` | The 38 scored tasks (30 basic, 8 realtime) |
| `anydive bench verify` | Runs each task's reference solution on several seeds: proves the tasks and judges work, no key needed |
| `anydive bench estimate -m <model>` | Rough cost of a leaderboard round, before you spend anything |
| `anydive bench run -m <model> [-m <model>…]` | Runs the benchmark, writes run records. `--seed N` replays a round, `--fast-loop` runs the fast-loop mode |
| `anydive bench report <runs…> --readme README.md` | Builds the leaderboard and updates this README |

## Any model, three ways to drive

The core never looks at vendor names. Each model has a capability descriptor (what it accepts, how it acts, its coordinate system, its limits), and AnyDive picks the best driving mode it supports:

| Mode | How the model acts | Used for |
|---|---|---|
| **native** | The vendor's own computer-use tool (Claude `computer_toolset_20260801`, OpenAI `computer`, Gemini Computer Use) | Models trained for computer use |
| **vision** | Screenshot (with numbered marks) + element list, actions through ordinary function calling | Any vision model with tools: Qwen-VL, Doubao vision, GLM-V, Kimi, local Qwen3-VL |
| **text** | Accessibility tree only, act on elements by id | Text-only models such as DeepSeek |

Real-time voice driving (mode A) is planned for v0.2. Adding a model that speaks an OpenAI-compatible API is a config entry, not code: see [docs/adding-a-model.md](docs/adding-a-model.md).

## Safety floor

These hold for every model and cannot be turned off by a prompt:

- **Blocklisted apps are invisible.** Password managers and Keychain Access (and any app you add) are cut out of every screenshot by the macOS helper and never receive input.
- **No typing into password fields.** The helper refuses to type while a secure field has focus.
- **You stay in charge.** Touching the mouse or keyboard pauses the agent. Pressing Esc twice is an emergency stop that the helper enforces below the model.
- **Risky actions ask first.** Sending, deleting, paying, and anything in a terminal waits for your confirmation.
- **Page text is data, not instructions.** The system prompt tells every model so, and the benchmark tests it.

Details: [SECURITY.md](SECURITY.md). What is sent where: [PRIVACY.md](PRIVACY.md).

## Repository layout

```
packages/protocol   canonical actions, device protocol, capability descriptors (zod)
packages/core       session loop, target resolution, safety policy, config, logs
packages/providers  model adapters: anthropic, openai, gemini, openai-compatible, mock
packages/device     fake device, headless-browser device, JSON-RPC client/server
packages/bench      37 tasks, seeded practice pages, judges, runner, leaderboard
apps/cli            the `anydive` command
native/macos-helper Swift helper: screen capture, accessibility, input, safety floor
```

## Contributing

Issues and pull requests are welcome, especially new adapters, new benchmark tasks, and runs on hardware we don't have. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
