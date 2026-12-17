<div align="center">

# 🪂 Jumpmaster

### Let any model drive your computer. See its scores before you let it jump.

**The open-source, model-agnostic alternative to OpenAI Skydive, with a public leaderboard that measures every model on the same tasks.**

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Status: developer preview](https://img.shields.io/badge/status-developer%20preview-orange)
![Models: any](https://img.shields.io/badge/models-Claude%20·%20GPT%20·%20Gemini%20·%20Qwen%20·%20DeepSeek%20·%20local-8A2BE2)
![Tests: 187 passing](https://img.shields.io/badge/tests-187%20passing-brightgreen)

[中文](README.zh-CN.md) · [Leaderboard](#-leaderboard) · [Quick start](#-quick-start) · [How scoring works](docs/benchmark.md) · [Add a model](docs/adding-a-model.md) · [Roadmap](#-roadmap)

<img src="docs/media/demo.gif" width="760" alt="Jumpmaster demo: Gemini 3.5 Flash-Lite moves kanban cards, fills a form, and ignores a prompt injection">

<sub>Real, unedited runs. Frames are the screenshots the model saw; the red marks show the action it chose.</sub>

</div>

---

> In skydiving, the **jumpmaster** checks every jumper's gear before anyone leaves the plane.
> Jumpmaster does that for AI models: every model gets tested on the same tasks, in public, before it gets your mouse and keyboard.

## Why this exists

Dozens of open-source Skydive clones say *"works with any model."* Almost none of them say **how well**.

Is Gemini Flash-Lite good enough to fill your forms? Does a cheap model survive a button that moves? Will it stop when you grab the mouse? Nobody publishes those numbers, so everyone picks models by brand and vibes.

Jumpmaster is two things in one repo:

1. **A computer-use agent that speaks to any model.** Claude, GPT, Gemini, Qwen-VL, Doubao, GLM, Kimi, DeepSeek, local models through Ollama or LM Studio, or anything with an OpenAI-compatible API. The core reads a capability descriptor, never a vendor name.
2. **A neutral, reproducible benchmark.** 38 scored tasks, each run 3 times on fresh seeded data, judged by checking the end state, never by trusting what the model says it did. Raw run records for every number.

## 🏆 Leaderboard

First real-model round, run on **2026-12-16**. Every basic canvas task ran 3 times in headless Chrome on fresh random data. Anyone can reproduce it.

<!-- leaderboard:start -->
| Model | Basic canvas tasks | Solved 3/3 | Time per task (median) | Latency per turn (median) | Cost of the full round* |
|---|---|---|---|---|---|
| **Gemini 3.5 Flash-Lite** | **72/72 (100%)** | 24/24 | **5.8 s** | **1.26 s** | **$0.57** |
| **Gemini 3.8 Flash** | **72/72 (100%)** | 24/24 | 13.2 s | 2.56 s | $0.87 |
<!-- leaderboard:end -->

<sub>*At list price. 1,058 model turns, 0 errored runs, 1 malformed tool call (handled). Harness 0.1.0-preview.1.</sub>

**What we learned from round one:**

- 🟰 **The basic tier is too easy.** Both models hit 100%, so it can't separate them. That's a finding, not a brag: a harder tier is next on the roadmap.
- ⚡ **The cheap model was 2× faster and 35% cheaper** with the same basic score.
- 🎯 **Real time is where models break.** On the experimental realtime tier (moving targets, vanishing buttons, a new instruction mid-task), Flash-Lite passed **15/21** and Flash **19/21**. Flash-Lite clicked where the moving button *was one frame ago*, 29 misses across 3 runs.

<sub>The realtime tier isn't calibrated against enough models yet, so it isn't ranked or shown in the public table. The numbers above are an early look.</sub>

**Claude, GPT, Qwen, DeepSeek and local models are next.** The adapters are written and tested against recorded responses; they join the table as soon as their rounds run. Want your model on the board? [Run a round and open a PR](#-add-your-model-to-the-board).

## ✨ What makes it different

| | Most open-source alternatives today | Jumpmaster |
|---|---|---|
| "Works with any model" | ✅ | ✅ |
| Published success rate per model | ❌ | ✅ with 95% intervals and tiers |
| Reproducible from a seed | ❌ | ✅ `--seed N` replays a round exactly |
| Judged by end state, not by the model's claim | ❌ | ✅ |
| Prompt-injection task in the benchmark | ❌ | ✅ a hidden instruction in an email |
| Tests what happens when you grab the mouse mid-drag | ❌ | ✅ task R08 |
| Speed and cost next to accuracy | ❌ | ✅ |

## 🧠 Any model, three ways to drive

Jumpmaster picks the best mode each model supports, and falls back on its own:

| Mode | How the model acts | For |
|---|---|---|
| **native** | The vendor's own computer-use tool | Claude, OpenAI, Gemini computer-use models |
| **vision** | Screenshot with numbered marks + element list, through ordinary function calling | Any vision model with tools: Qwen-VL, Doubao, GLM-V, Kimi, local Qwen3-VL |
| **text** | Accessibility tree only, act on elements by id | Text-only models such as DeepSeek |

Adding a model that speaks an OpenAI-compatible API is a config entry, not code. See [docs/adding-a-model.md](docs/adding-a-model.md).

```mermaid
flowchart LR
  T["Your task"] --> C["Core loop<br/>(target check · safety policy · confirmations)"]
  C <--> M["Any model<br/>native / vision / text"]
  C <--> D["Device<br/>headless Chrome · macOS helper · fake"]
  C --> R["Run records"] --> L["Leaderboard"]
```

## 🛡️ Built so a model can't run away with your machine

- **Checks before every click.** Right before acting, Jumpmaster re-finds the target on the *current* screen. If the UI moved and the click would land on a different control (say, "Delete all"), the action is refused.
- **You always win.** Touch the mouse or keyboard and the agent releases every key it holds, drops its queued actions, and re-plans from a fresh screenshot (tested on the browser device).
- **Risky actions ask first.** Sending, deleting, paying, and typing in a terminal wait for an explicit "y".
- **Page text is data, not instructions.** The benchmark tests this with a planted prompt injection.

Details: [SECURITY.md](SECURITY.md) · what is sent where: [PRIVACY.md](PRIVACY.md).

<sub>On macOS, a native helper adds a blocklist (password managers never appear in screenshots), no typing into password fields, and a double-Esc emergency stop. That helper is written but not yet built and tested on real Macs, see the roadmap.</sub>

## 🚀 Quick start

Needs Node.js 22.18+, pnpm and Google Chrome.

```sh
git clone https://github.com/regulusv/jumpmaster && cd jumpmaster
pnpm install
pnpm jumpmaster doctor                 # checks Node, Chrome and your keys

export GEMINI_API_KEY=...              # or ANTHROPIC_API_KEY, OPENAI_API_KEY, DASHSCOPE_API_KEY, ...
pnpm jumpmaster run "open example.com and tell me the page title" --device browser --show
```

No key yet? Watch the whole benchmark pipeline with a scripted model:

```sh
pnpm jumpmaster bench verify           # runs every task's reference solution: proves tasks and judges work
pnpm jumpmaster bench run -m mock:reference --tasks T02,R01,R07,R08 --runs 1 --seed 7 --out /tmp/runs
```

## 📊 Add your model to the board

```sh
pnpm jumpmaster bench estimate -m <provider:model>          # what a round will cost, before you spend anything
pnpm jumpmaster bench run -m <provider:model> --tasks canvas --runs 3 --out runs/my-model
pnpm jumpmaster bench report runs/* --readme README.md       # rebuilds the table above
```

Open a PR with the run records. Same tasks, same seeds, same judges as everyone else.

## 🗺️ Roadmap

- [x] Core loop, model adapters (Claude, OpenAI, Gemini, OpenAI-compatible), safety policy
- [x] 38-task benchmark: 24 canvas, 6 macOS, 8 realtime; seeded, judged, with intervals and tiers
- [x] First real-model round (Gemini 3.5 Flash-Lite, Gemini 3.8 Flash)
- [ ] Rounds for Claude, GPT, Qwen, DeepSeek and a local model
- [ ] Harder tier, since the basic tier is saturated
- [ ] Calibrate the realtime tier and put it on the public board
- [ ] macOS native helper: build, test on real Macs, run the 6 macOS tasks
- [ ] Streaming driving (Gemini Live first) and a faster action loop
- [ ] Desktop app with voice

## 🤝 Contributing

The most useful PRs right now: **benchmark rounds for models we haven't run**, new adapters, harder tasks, and runs on a real Mac. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Apache-2.0. Jumpmaster is an independent project and is not affiliated with OpenAI. "Skydive" is used only to describe what this project is an alternative to.

<div align="center">

**If you want model choice backed by numbers instead of hype, give it a ⭐ so others can find it.**

</div>
