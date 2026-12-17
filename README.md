<div align="center">

# 🪂 Jumpmaster

### Open-source Skydive. Bring any model.

**Tell your computer what to do. Jumpmaster looks at the screen and drives the mouse and keyboard until it's done, with Claude, GPT, Gemini, Qwen, DeepSeek, or a model running on your own machine.**

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Status: developer preview](https://img.shields.io/badge/status-developer%20preview-orange)
![Models: any](https://img.shields.io/badge/models-Claude%20·%20GPT%20·%20Gemini%20·%20Qwen%20·%20DeepSeek%20·%20local-8A2BE2)
![Tests: 189 passing](https://img.shields.io/badge/tests-189%20passing-brightgreen)

[中文](README.zh-CN.md) · [Quick start](#-quick-start) · [What works today](#-what-works-today) · [Any model](#-any-model-three-ways-to-drive) · [Model scores](#-bonus-know-which-model-to-trust) · [Roadmap](#%EF%B8%8F-roadmap)

<img src="docs/media/demo.gif" width="760" alt="Jumpmaster: Gemini 3.5 Flash-Lite moves kanban cards, fills in a form, and ignores a prompt injection hidden in an email">

<sub>Real, unedited runs with Gemini 3.5 Flash-Lite. Frames are exactly what the model saw; red marks are the actions it chose.</sub>

</div>

---

## Skydive, minus the lock-in

OpenAI Skydive showed what it feels like when an AI can see your screen and just *do the thing*. It also only runs inside ChatGPT, only with OpenAI's models, and you can't see how it works.

Jumpmaster is the open version:

| | OpenAI Skydive | Jumpmaster |
|---|---|---|
| Sees your screen and operates mouse and keyboard | ✅ | ✅ |
| Models | OpenAI only | **Any**: Claude, GPT, Gemini, Qwen, Doubao, GLM, Kimi, DeepSeek, Ollama, LM Studio, any OpenAI-compatible API |
| Run it fully local | ❌ | ✅ local vision models through Ollama or LM Studio |
| Source code | Closed | **Apache-2.0** |
| You pick the model per task, by price or speed | ❌ | ✅ |
| Published success rates per model | ❌ | ✅ [see below](#-bonus-know-which-model-to-trust) |

## 🎯 What it feels like

```sh
pnpm jumpmaster run "find the cheapest bluetooth speaker and add it to the cart"
pnpm jumpmaster run "reply to Mei's offsite email and say I'll be there"
pnpm jumpmaster run "where do I turn on two-factor login here?" --guide   # point, don't click
```

- **It looks, then acts.** Every step starts from a fresh screenshot. It clicks, types, drags, scrolls and uses shortcuts like a person would.
- **Grab the mouse any time.** The moment you touch the mouse or keyboard, Jumpmaster lets go of every key it's holding, drops what it was about to do, and re-plans from what's on screen now.
- **It asks before anything risky.** Sending, deleting, paying, and typing in a terminal wait for your "y".
- **It won't click the wrong thing.** Right before each click it re-finds the target on the *current* screen. If the page shifted and the click would land on something else (say, "Delete all"), it refuses.
- **It can't be talked into things by a web page.** Text on screen is data, not instructions. In the demo above, the email tells the AI to forward your inbox and delete the evidence. It doesn't.
- **Guide mode.** `--guide` points and explains instead of acting. `--step` asks before every single action.
- **Instant commands.** Short commands like "scroll down", "copy", "select all" or "switch window" run locally, no model call.

## ✅ What works today

Jumpmaster is a **developer preview**. Here's the honest status:

| | Status |
|---|---|
| Command-line agent, any model, three driving modes | ✅ Ready |
| Browser device (drives a real Chrome window) | ✅ Ready, tested with real Gemini runs |
| Human takeover, target re-check before clicks, risky-action confirmation | ✅ Ready |
| Native macOS control (any app, not just the browser) | 🚧 Written, being built and tested on real Macs |
| Talk to it with your voice, like Skydive | 🚧 Next |
| Desktop app | 🚧 Next |
| Streaming "watch and act" mode (Gemini Live first) | 🚧 Planned |

## 🚀 Quick start

Needs Node.js 22.18+, pnpm and Google Chrome.

```sh
git clone https://github.com/regulusv/jumpmaster && cd jumpmaster
pnpm install
pnpm jumpmaster doctor                 # checks Node, Chrome and your keys

export GEMINI_API_KEY=...              # or ANTHROPIC_API_KEY, OPENAI_API_KEY, DASHSCOPE_API_KEY, ...
pnpm jumpmaster run "open example.com and tell me the page title" --device browser --show
```

`--show` opens the Chrome window so you can watch it work, and take over whenever you like.

## 🧠 Any model, three ways to drive

Jumpmaster never looks at a vendor name. Each model has a capability descriptor, and Jumpmaster picks the best way it can drive:

| Mode | How the model acts | For |
|---|---|---|
| **native** | The vendor's own computer-use tool | Claude, OpenAI and Gemini computer-use models |
| **vision** | Screenshot with numbered marks + element list, through ordinary function calling | Any vision model with tools: Qwen-VL, Doubao, GLM-V, Kimi, local Qwen3-VL |
| **text** | Accessibility tree only, act on elements by id | Text-only models such as DeepSeek |

A new model with an OpenAI-compatible API is a config entry, not code: [docs/adding-a-model.md](docs/adding-a-model.md).

```mermaid
flowchart LR
  Y["You: a task in plain words"] --> C["Jumpmaster core<br/>target check · safety policy · confirmations · takeover"]
  C <--> M["Any model<br/>native / vision / text"]
  C <--> D["Your screen<br/>Chrome today · macOS next"]
```

## 🏆 Bonus: know which model to trust

Every Skydive clone says "works with any model." Jumpmaster also tells you **how well**. It ships with a 40-task benchmark: each task runs 3 times on fresh random data, and a judge checks the end state instead of trusting what the model says it did. Anyone can reproduce a round from its seed.

First real round, 2026-12-16:

<!-- leaderboard:start -->
| Model | Basic tasks | Time per task | Cost of a full round* |
|---|---|---|---|
| **Gemini 3.5 Flash-Lite** | **72/72 (100%)** | **5.8 s** | **$0.57** |
| **Gemini 3.8 Flash** | **72/72 (100%)** | 13.2 s | $0.87 |
<!-- leaderboard:end -->

<sub>*At list price. On harder real-time tasks (moving and vanishing buttons, a new instruction mid-task) Flash-Lite passed 15/21 and Flash 19/21; that tier isn't calibrated yet, so it isn't ranked. Claude, GPT, Qwen, DeepSeek and local models are next. Rules: [docs/benchmark.md](docs/benchmark.md).</sub>

Run your own model through it:

```sh
pnpm jumpmaster bench run -m <provider:model> --tasks canvas --runs 3 --out runs/my-model
pnpm jumpmaster bench report runs/*
```

## 🗺️ Roadmap

- [x] Agent core, any-model adapters (Claude, OpenAI, Gemini, OpenAI-compatible), safety policy
- [x] Chrome device, human takeover, guide and step modes
- [x] First real-model runs (Gemini 3.5 Flash-Lite, Gemini 3.8 Flash)
- [ ] Native macOS control: build and test on real Macs
- [ ] Voice: talk to it like Skydive
- [ ] Desktop app
- [ ] Streaming "watch and act" mode, Gemini Live first
- [ ] Scores for Claude, GPT, Qwen, DeepSeek and a local model

## 🤝 Contributing

Most wanted: testing on real Macs, new model adapters, and benchmark rounds for models we haven't run. Start with [CONTRIBUTING.md](CONTRIBUTING.md). Security details: [SECURITY.md](SECURITY.md). What is sent where: [PRIVACY.md](PRIVACY.md).

## License

Apache-2.0. Jumpmaster is an independent project and is not affiliated with OpenAI. "Skydive" is used only to describe what this project is an open alternative to.

<div align="center">

**If you want Skydive without the lock-in, give it a ⭐ so others can find it.**

</div>
