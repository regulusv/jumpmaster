<div align="center">

# 🪂 Jumpmaster

## Let any AI drive your computer.
### An open-source alternative to OpenAI Skydive that works with *every* model.

**Say what you want. Watch Claude, GPT, Gemini, Qwen, DeepSeek, or a model on your own machine see your screen and do it, with your mouse and keyboard. Grab the mouse any time and you're back in charge.**

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Status: developer preview](https://img.shields.io/badge/status-developer%20preview-orange)
![Models: any](https://img.shields.io/badge/models-Claude%20·%20GPT%20·%20Gemini%20·%20Qwen%20·%20DeepSeek%20·%20local-8A2BE2)
![Tests: 229 passing](https://img.shields.io/badge/tests-229%20passing-brightgreen)

[中文](README.zh-CN.md) · [Quick start](#-quick-start) · [Mac app](#-the-mac-app-alpha) · [What works today](#-what-works-today) · [Any model](#-any-model-four-ways-to-drive) · [Model scores](#-bonus-know-which-model-to-trust) · [Roadmap](#%EF%B8%8F-roadmap)

<img src="docs/media/demo.gif" width="760" alt="Jumpmaster: Gemini 3.5 Flash-Lite moves kanban cards, fills in a form, and ignores a prompt injection hidden in an email">

<sub>Real, unedited runs with Gemini 3.5 Flash-Lite. Frames are exactly what the model saw; red marks are the actions it chose. The whole form took 21 seconds and cost one cent.</sub>

</div>

---

## The idea is great. The lock-in isn't.

OpenAI Skydive showed what it feels like when an AI looks at your screen and just *does the thing*. It also only runs inside ChatGPT, only with OpenAI's models, and you can't look inside.

**Jumpmaster is an open alternative.** Same idea, your choice of brain:

| | OpenAI Skydive | Jumpmaster |
|---|---|---|
| Sees your screen, drives mouse and keyboard | ✅ | ✅ |
| Models | OpenAI only | **Any**: Claude, GPT, Gemini, Qwen, Doubao, GLM, Kimi, DeepSeek, Ollama, LM Studio, any OpenAI-compatible API |
| Fully local, nothing leaves your machine | ❌ | ✅ local vision models through Ollama or LM Studio |
| Source code | Closed | **Apache-2.0** |
| Pick a cheap, fast model for easy jobs and a strong one for hard ones | ❌ | ✅ |
| Published success rate for each model | ❌ | ✅ [see below](#-bonus-know-which-model-to-trust) |

## 🎯 What it feels like

```sh
pnpm jumpmaster run "find the cheapest bluetooth speaker and add it to the cart"
pnpm jumpmaster run "reply to Mei's offsite email and say I'll be there"
pnpm jumpmaster run "where do I turn on two-factor login here?" --guide   # point, don't click
```

- 👀 **It looks, then acts.** Every step starts from a fresh screenshot. It clicks, types, drags, scrolls and uses shortcuts like a person would.
- ✋ **Grab the mouse any time.** The moment you touch the mouse or keyboard, Jumpmaster lets go of every key it holds, drops what it was about to do, and re-plans from what's on screen now.
- 🛑 **It asks before anything risky.** Sending, deleting, paying, and typing in a terminal wait for your OK.
- 🎯 **It won't click the wrong thing.** Right before each click it re-finds the target on the *current* screen. If the page shifted and the click would land on something else (say, "Delete all"), it refuses.
- 🧱 **A web page can't hijack it.** Text on screen is data, not instructions. In the demo above, the email orders the AI to forward your whole inbox and delete the evidence. It just tells you what the email says.
- 🧭 **Guide mode.** `--guide` points and explains instead of acting. `--step` asks before every single action.
- ⚡ **Instant commands.** "Scroll down", "copy", "select all", "switch window" run locally, with no model call.

## 🖥️ The Mac app (alpha)

<p align="center">
<img src="docs/media/app-running.png" width="300" alt="Jumpmaster Mac app while working: live view of the screen, the model's narration, and a Stop button">
&nbsp;&nbsp;
<img src="docs/media/app-done.png" width="300" alt="Jumpmaster Mac app after finishing: the task, each action, and a summary">
</p>

A small floating bar, summoned with ⌥Space. Type or hold the mic button and talk; watch a live view of what it sees, with a ring where it's about to click; hear and read what it's doing; hit Stop or just grab the mouse. By default it drives with **Gemini Live**, a model that streams over one long connection instead of waiting for a screenshot round-trip each step.

<sub>Screenshots are from the built-in demo mode (`pnpm app:demo`: a fake desktop and a replayed model, no key needed). The app is brand new and is being tested on real Macs right now. Voice confirmations, Stop and the double-Esc emergency stop are not verified on a Mac yet.</sub>

## ✅ What works today

Jumpmaster is a **developer preview**. Here's exactly where things stand:

| | Status |
|---|---|
| Command-line agent, any model | ✅ Ready |
| Driving Chrome (a real browser window) | ✅ Ready, tested with real Gemini runs |
| Human takeover, click re-check, confirmation before risky actions | ✅ Ready, covered by tests |
| Mac app: floating bar, live view, push-to-talk voice | 🧪 Alpha, being tested on real Macs |
| Driving any Mac app (native helper) | 🧪 Alpha, being tested on real Macs |
| Streaming mode with Gemini Live | 🧪 Experimental, built against the docs, not yet run against the live API |
| Talk back and forth like Skydive (live voice conversation) | 🚧 Next |
| Signed, one-click Mac installer | 🚧 Next |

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

Want to see the Mac app without a key? `pnpm app:demo`. On a real Mac, follow [docs/mac-checklist.zh-CN.md](docs/mac-checklist.zh-CN.md) to build the native helper and grant permissions.

## 🧠 Any model, four ways to drive

Jumpmaster never looks at a vendor name. Each model has a capability descriptor, and Jumpmaster picks the best way it can drive:

| Mode | How the model acts | For |
|---|---|---|
| **stream** | One long live connection: the model watches frames and calls actions as it goes | Gemini Live (experimental) |
| **native** | The vendor's own computer-use tool | Claude, OpenAI and Gemini computer-use models |
| **vision** | Screenshot with numbered marks + element list, through ordinary function calling | Any vision model with tools: Qwen-VL, Doubao, GLM-V, Kimi, local Qwen3-VL |
| **text** | Accessibility tree only, act on elements by id | Text-only models such as DeepSeek |

A new model with an OpenAI-compatible API is a config entry, not code: [docs/adding-a-model.md](docs/adding-a-model.md).

```mermaid
flowchart LR
  Y["You: type or say a task"] --> C["Jumpmaster core<br/>click re-check · safety policy · confirmations · takeover"]
  C <--> M["Any model<br/>stream / native / vision / text"]
  C <--> D["Your screen<br/>Chrome · macOS"]
```

## 🏆 Bonus: know which model to trust

Plenty of computer-use agents say "works with any model." Jumpmaster also tells you **how well**. It ships with a 40-task benchmark: each task runs 3 times on fresh random data, and a judge checks the end state instead of trusting what the model says it did. Anyone can replay a round from its seeds.

First real round, 2026-12-16 ([raw records](results/2026-12-16-gemini/)):

<!-- leaderboard:start -->
| Model | Basic tasks | Time per task | Cost of a full round* |
|---|---|---|---|
| **Gemini 3.5 Flash-Lite** | **72/72 (100%)** | **5.8 s** | **$0.57** |
| **Gemini 3.8 Flash** | **72/72 (100%)** | 13.2 s | $0.87 |
<!-- leaderboard:end -->

<sub>*At list price. On harder real-time tasks (moving and vanishing buttons, a new instruction mid-task) Flash-Lite passed 15/21 and Flash 19/21; that tier isn't calibrated yet, so it isn't ranked. Claude, GPT, Qwen, DeepSeek and local models are next. Rules: [docs/benchmark.md](docs/benchmark.md).</sub>

Put your own model through it:

```sh
pnpm jumpmaster bench run -m <provider:model> --tasks canvas --runs 3 --out runs/my-model
pnpm jumpmaster bench report runs/*
```

## 🗺️ Roadmap

- [x] Agent core, any-model adapters (Claude, OpenAI, Gemini, OpenAI-compatible), safety policy
- [x] Chrome driving, human takeover, guide and step modes
- [x] First real-model runs (Gemini 3.5 Flash-Lite, Gemini 3.8 Flash)
- [x] Mac app alpha: floating bar, live view, push-to-talk, Gemini Live streaming
- [ ] Mac app verified end to end on real Macs
- [ ] Live voice conversation, like Skydive
- [ ] Signed Mac installer
- [ ] Scores for Claude, GPT, Qwen, DeepSeek and a local model

## 🤝 Contributing

Most wanted: **testing on real Macs**, new model adapters, and benchmark rounds for models we haven't run. Start with [CONTRIBUTING.md](CONTRIBUTING.md). Security: [SECURITY.md](SECURITY.md). What is sent where: [PRIVACY.md](PRIVACY.md).

## License

Apache-2.0.

Jumpmaster is an independent open-source project. It is not affiliated with, endorsed by, or sponsored by OpenAI. Skydive, ChatGPT and OpenAI are trademarks of OpenAI. They are mentioned only to describe what this project is an alternative to. All other product names and trademarks belong to their owners.

<div align="center">

**Any model. Your screen. No lock-in. If that's what you want too, drop a ⭐ so others find it.**

</div>
