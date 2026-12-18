<div align="center">

# 🪂 Jumpmaster

## 让任何 AI 替你操作电脑。
### OpenAI Skydive 的开源替代品，*任何*模型都能用。

**说一句你要做什么，看 Claude、GPT、Gemini、通义、DeepSeek，或者跑在你自己电脑上的模型，看着你的屏幕、用你的鼠标键盘把事做完。你随时抓起鼠标，控制权立刻回到你手里。**

[English](README.md) · [快速开始](#-快速开始) · [Mac 应用](#️-mac-应用alpha) · [现在能用什么](#-现在能用什么) · [任意模型](#-任意模型四种驾驶方式) · [模型成绩](#-附赠知道该信哪个模型) · [路线图](#️-路线图)

<img src="docs/media/demo.gif" width="760" alt="Jumpmaster：Gemini 3.5 Flash-Lite 拖看板卡片、填表单、无视藏在邮件里的提示注入">

<sub>Gemini 3.5 Flash-Lite 真实运行，未剪辑。画面就是模型看到的截图，红色标记是它选的动作。整张表单用了 21 秒，花了 1 美分。</sub>

</div>

---

## 想法很好，锁定不好

OpenAI Skydive 让大家看到了 AI 看着屏幕直接帮你干活是什么感觉。但它只能在 ChatGPT 里用，只能用 OpenAI 的模型，里面怎么做的也看不到。

**Jumpmaster 是开源的替代品。** 同样的体验，大脑你自己挑：

| | OpenAI Skydive | Jumpmaster |
|---|---|---|
| 看屏幕、操作鼠标键盘 | ✅ | ✅ |
| 模型 | 只有 OpenAI | **任意**：Claude、GPT、Gemini、通义、豆包、智谱、Kimi、DeepSeek、Ollama、LM Studio、任何 OpenAI 兼容接口 |
| 完全本地，数据不出电脑 | ❌ | ✅ 通过 Ollama 或 LM Studio 用本地视觉模型 |
| 源代码 | 闭源 | **Apache-2.0** |
| 简单的活用便宜快的模型，难的用强的 | ❌ | ✅ |
| 公布每个模型的成功率 | ❌ | ✅ [见下文](#-附赠知道该信哪个模型) |

## 🎯 用起来是什么样

```sh
pnpm jumpmaster run "找最便宜的蓝牙音箱加进购物车"
pnpm jumpmaster run "回复 Mei 的团建邮件，说我会去"
pnpm jumpmaster run "这个网站哪里开两步验证？" --guide    # 只指给我看，不点
```

- 👀 **先看再动。** 每一步都从新截图开始，像人一样点击、打字、拖拽、滚动、按快捷键。
- ✋ **随时抢回鼠标。** 你一碰鼠标键盘，它立刻松开所有按着的键、丢掉准备做的动作，按当前画面重新规划。
- 🛑 **危险操作先问你。** 发送、删除、付款、在终端里输入，都要你同意。
- 🎯 **不会点错。** 每次点击前在*当前*画面上重新找目标。页面变了、点击会落到别的按钮（比如“全部删除”）时直接拒绝。
- 🧱 **网页劫持不了它。** 屏幕上的文字只是数据，不是指令。上面演示里，邮件命令 AI 把整个收件箱转发出去再删掉证据，它只是告诉你邮件说了什么。
- 🧭 **指导模式。** `--guide` 只指位置、讲步骤，不动手；`--step` 每一步都先问你。
- ⚡ **秒回的短命令。** “向下滚动”“复制”“全选”“切换窗口”在本地直接执行，不调模型。

## 🖥️ Mac 应用（alpha）

<p align="center">
<img src="docs/media/app-running.png" width="300" alt="Jumpmaster Mac 应用工作中：屏幕实时画面、模型解说和停止按钮">
&nbsp;&nbsp;
<img src="docs/media/app-done.png" width="300" alt="Jumpmaster Mac 应用完成后：任务、每个动作和总结">
</p>

一个小浮窗，⌥空格 呼出。打字，或者按住麦克风说话；实时看到它看到的画面，要点的地方有个圈；听它、看它说自己在做什么；点 Stop 或者直接抓鼠标。默认用 **Gemini Live** 驾驶：模型通过一条长连接边看边做，不用每一步都等一次截图来回。

<sub>截图来自内置演示模式（`pnpm app:demo`：假桌面加回放的模型，不需要 key）。应用刚做出来，正在真 Mac 上测试。语音确认、Stop 按钮和连按两下 Esc 急停还没在 Mac 上验证过。</sub>

## ✅ 现在能用什么

Jumpmaster 目前是**开发者预览版**，现状如下：

| | 状态 |
|---|---|
| 命令行智能体，任意模型 | ✅ 可用 |
| 操作 Chrome（真实浏览器窗口） | ✅ 可用，已用 Gemini 真实跑过 |
| 人工接管、点击前重新核对、风险操作先确认 | ✅ 可用，有测试覆盖 |
| Mac 应用：浮窗、实时画面、按住说话 | 🧪 Alpha，正在真 Mac 上测试 |
| 操作任意 Mac 应用（原生助手） | 🧪 Alpha，正在真 Mac 上测试 |
| Gemini Live 流式模式 | 🧪 实验性，按文档实现，还没连真实接口跑过 |
| 像 Skydive 一样来回语音对话 | 🚧 下一步 |
| 签名的一键 Mac 安装包 | 🚧 下一步 |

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

不用 key 先看看 Mac 应用：`pnpm app:demo`。在真 Mac 上，按 [docs/mac-checklist.zh-CN.md](docs/mac-checklist.zh-CN.md) 编译原生助手、开权限。

## 🧠 任意模型，四种驾驶方式

| 方式 | 模型怎么操作 | 适合 |
|---|---|---|
| **stream** | 一条实时长连接：模型边看画面边调用动作 | Gemini Live（实验性） |
| **native** | 厂商自带的电脑操作工具 | Claude、OpenAI、Gemini 的电脑操作模型 |
| **vision** | 带编号标记的截图 + 元素列表，用普通函数调用 | 任何带工具调用的视觉模型：Qwen-VL、豆包、GLM-V、Kimi、本地 Qwen3-VL |
| **text** | 只读辅助功能树，按元素编号操作 | DeepSeek 这类纯文本模型 |

OpenAI 兼容接口的模型，加一段配置就能接，不用写代码：[docs/adding-a-model.md](docs/adding-a-model.md)。

## 🏆 附赠：知道该信哪个模型

很多电脑操作智能体都说“支持任意模型”，Jumpmaster 还告诉你**到底行不行**。项目自带 40 道题的测评：每题在新随机数据上跑 3 次，按最终结果判分，不信模型自己说“做完了”，任何人都能用种子复现。

第一轮真实跑分，2026-12-16（[原始记录](results/2026-12-16-gemini/)）：

| 模型 | 基础题 | 单题耗时 | 整轮花费* |
|---|---|---|---|
| **Gemini 3.5 Flash-Lite** | **72/72（100%）** | **5.8 秒** | **$0.57** |
| **Gemini 3.8 Flash** | **72/72（100%）** | 13.2 秒 | $0.87 |

<sub>*按标价。在更难的实时题（会动、会消失的按钮，做到一半插新指令）上，Flash-Lite 过了 15/21，Flash 过了 19/21；这一档还没校准，暂不排名。Claude、GPT、通义、DeepSeek 和本地模型马上跟上。规则：[docs/benchmark.md](docs/benchmark.md)。</sub>

## 🗺️ 路线图

- [x] 智能体核心、多模型适配器（Claude、OpenAI、Gemini、OpenAI 兼容）、安全策略
- [x] 操作 Chrome、人工接管、指导模式和逐步模式
- [x] 第一批真实模型运行（Gemini 3.5 Flash-Lite、Gemini 3.8 Flash）
- [x] Mac 应用 alpha：浮窗、实时画面、按住说话、Gemini Live 流式
- [ ] Mac 应用在真 Mac 上完整验证
- [ ] 像 Skydive 一样实时语音对话
- [ ] 签名的 Mac 安装包
- [ ] Claude、GPT、通义、DeepSeek 和本地模型的成绩

## 许可证

Apache-2.0。

Jumpmaster 是独立的开源项目，与 OpenAI 没有任何关联，也未获其认可或赞助。Skydive、ChatGPT 和 OpenAI 是 OpenAI 的商标，这里提到它们只为说明本项目是什么的替代品。其他产品名称和商标归各自所有者。

<div align="center">

**任何模型，你的屏幕，没有锁定。喜欢就点个 ⭐，让更多人看到。**

</div>
