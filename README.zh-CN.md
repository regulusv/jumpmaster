<div align="center">

# 🪂 Jumpmaster

### 开源版 Skydive，模型随你挑。

**一句话告诉电脑要做什么，Jumpmaster 看着屏幕、动鼠标键盘，直到做完。背后可以是 Claude、GPT、Gemini、通义、DeepSeek，也可以是跑在你自己电脑上的本地模型。**

[English](README.md) · [快速开始](#-快速开始) · [现在能用什么](#-现在能用什么) · [任意模型](#-任意模型三种驾驶方式) · [模型成绩](#-附赠知道该信哪个模型) · [路线图](#️-路线图)

<img src="docs/media/demo.gif" width="760" alt="Jumpmaster：Gemini 3.5 Flash-Lite 拖看板卡片、填表单、无视藏在邮件里的提示注入">

<sub>Gemini 3.5 Flash-Lite 真实运行，未剪辑。画面就是模型看到的截图，红色标记是它选的动作。</sub>

</div>

---

## Skydive 的体验，没有 Skydive 的锁定

OpenAI Skydive 让大家看到了 AI 看着屏幕直接帮你干活是什么感觉。但它只能在 ChatGPT 里用，只能用 OpenAI 的模型，也看不到它是怎么做的。

Jumpmaster 是开源版：

| | OpenAI Skydive | Jumpmaster |
|---|---|---|
| 看屏幕、操作鼠标键盘 | ✅ | ✅ |
| 模型 | 只有 OpenAI | **任意**：Claude、GPT、Gemini、通义、豆包、智谱、Kimi、DeepSeek、Ollama、LM Studio、任何 OpenAI 兼容接口 |
| 完全本地运行 | ❌ | ✅ 通过 Ollama 或 LM Studio 用本地视觉模型 |
| 源代码 | 闭源 | **Apache-2.0** |
| 按价格或速度给每个任务挑模型 | ❌ | ✅ |
| 公布每个模型的成功率 | ❌ | ✅ [见下文](#-附赠知道该信哪个模型) |

## 🎯 用起来是什么样

```sh
pnpm jumpmaster run "找最便宜的蓝牙音箱加进购物车"
pnpm jumpmaster run "回复 Mei 的团建邮件，说我会去"
pnpm jumpmaster run "这个网站哪里开两步验证？" --guide    # 只指给我看，不点
```

- **先看再动。** 每一步都从新截图开始，像人一样点击、打字、拖拽、滚动、按快捷键。
- **随时抢回鼠标。** 你一碰鼠标键盘，它立刻松开所有按着的键、丢掉准备做的动作，按当前画面重新规划。
- **危险操作先问你。** 发送、删除、付款、在终端里输入，都要你按 y。
- **不会点错。** 每次点击前在*当前*画面上重新找目标。页面变了、点击会落到别的按钮（比如“全部删除”）时直接拒绝。
- **网页说什么都不算数。** 屏幕上的文字只是数据，不是指令。上面演示里，邮件让 AI 把整个收件箱转发出去再删掉证据，它没理。
- **指导模式。** `--guide` 只指位置、讲步骤，不动手；`--step` 每一步都先问你。
- **秒回的短命令。** “向下滚动”“复制”“全选”“切换窗口”这类短命令在本地直接执行，不调模型。

## ✅ 现在能用什么

Jumpmaster 目前是**开发者预览版**，实话实说：

| | 状态 |
|---|---|
| 命令行智能体，任意模型，三种驾驶方式 | ✅ 可用 |
| 浏览器设备（操作真实的 Chrome 窗口） | ✅ 可用，已用 Gemini 真实跑过 |
| 人工接管、点击前重新核对、风险操作确认 | ✅ 可用 |
| macOS 原生操作（任何应用，不只浏览器） | 🚧 代码已写，正在真机编译测试 |
| 像 Skydive 一样用语音说话 | 🚧 下一步 |
| 桌面应用 | 🚧 下一步 |
| 流式“边看边做”模式（先接 Gemini Live） | 🚧 计划中 |

## 🚀 快速开始

需要 Node.js 22.18+、pnpm 和 Google Chrome。

```sh
git clone https://github.com/regulusv/jumpmaster && cd jumpmaster
pnpm install
pnpm jumpmaster doctor

export GEMINI_API_KEY=...              # 或 ANTHROPIC_API_KEY、OPENAI_API_KEY、DASHSCOPE_API_KEY……
pnpm jumpmaster run "open example.com and tell me the page title" --device browser --show
```

`--show` 会打开 Chrome 窗口，你可以看着它干活，随时接手。

## 🧠 任意模型，三种驾驶方式

| 方式 | 模型怎么操作 | 适合 |
|---|---|---|
| **native** | 厂商自带的电脑操作工具 | Claude、OpenAI、Gemini 的电脑操作模型 |
| **vision** | 带编号标记的截图 + 元素列表，用普通函数调用 | 任何带工具调用的视觉模型：Qwen-VL、豆包、GLM-V、Kimi、本地 Qwen3-VL |
| **text** | 只读辅助功能树，按元素编号操作 | DeepSeek 这类纯文本模型 |

OpenAI 兼容接口的模型，加一段配置就能接，不用写代码：[docs/adding-a-model.md](docs/adding-a-model.md)。

## 🏆 附赠：知道该信哪个模型

每个 Skydive 复刻都说“支持任意模型”，Jumpmaster 还告诉你**到底行不行**。项目自带 38 道题的测评：每题在新随机数据上跑 3 次，按最终结果判分，不信模型自己说“做完了”，任何人都能用种子复现。

第一轮真实跑分，2026-12-16：

| 模型 | 基础题 | 单题耗时 | 整轮花费* |
|---|---|---|---|
| **Gemini 3.5 Flash-Lite** | **72/72（100%）** | **5.8 秒** | **$0.57** |
| **Gemini 3.8 Flash** | **72/72（100%）** | 13.2 秒 | $0.87 |

<sub>*按标价。在更难的实时题（会动、会消失的按钮，做到一半插新指令）上，Flash-Lite 过了 15/21，Flash 过了 19/21；这一档还没校准，暂不排名。Claude、GPT、通义、DeepSeek 和本地模型马上跟上。规则：[docs/benchmark.md](docs/benchmark.md)。</sub>

## 🗺️ 路线图

- [x] 智能体核心、多模型适配器（Claude、OpenAI、Gemini、OpenAI 兼容）、安全策略
- [x] Chrome 设备、人工接管、指导模式和逐步模式
- [x] 第一批真实模型运行（Gemini 3.5 Flash-Lite、Gemini 3.8 Flash）
- [ ] macOS 原生操作：真机编译测试
- [ ] 语音：像 Skydive 一样说话
- [ ] 桌面应用
- [ ] 流式“边看边做”模式，先接 Gemini Live
- [ ] Claude、GPT、通义、DeepSeek 和本地模型的成绩

## 许可证

Apache-2.0。Jumpmaster 是独立项目，与 OpenAI 无关；提到 “Skydive” 只为说明本项目是它的开源替代品。

<div align="center">

**想要没有锁定的 Skydive，点个 ⭐ 让更多人看到。**

</div>
