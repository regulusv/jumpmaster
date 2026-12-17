<div align="center">

# 🪂 Jumpmaster

### 任何模型都能操作你的电脑。放它上手之前，先看它的成绩。

**开源、可接任意模型的 OpenAI Skydive 替代品，自带公开榜单：所有模型跑同一套任务，成绩摆在台面上。**

[English](README.md) · [榜单](#-榜单) · [快速开始](#-快速开始) · [评分规则](docs/benchmark.md) · [接入新模型](docs/adding-a-model.md) · [路线图](#️-路线图)

<img src="docs/media/demo.gif" width="760" alt="Jumpmaster 演示：Gemini 3.5 Flash-Lite 拖看板卡片、填表、无视提示注入">

<sub>真实运行，未剪辑。画面就是模型看到的截图，红色标记是它选的动作。</sub>

</div>

---

> 跳伞时，**Jumpmaster（跳伞长）** 会在每个人离开飞机前检查装备。
> Jumpmaster 对 AI 模型做同样的事：把鼠标键盘交给它之前，先在同一套任务上公开考一遍。

## 为什么做这个

几十个开源 Skydive 复刻都说“支持任意模型”，但几乎没人告诉你**到底行不行**。

Gemini Flash-Lite 能不能帮你填表？便宜模型点得中会动的按钮吗？你一抓鼠标它会不会停？没人公布这些数字，大家只能凭品牌和感觉选模型。

Jumpmaster 一个仓库做两件事：

1. **能接任何模型的电脑操作智能体。** Claude、GPT、Gemini、通义 Qwen-VL、豆包、智谱 GLM、Kimi、DeepSeek，Ollama / LM Studio 本地模型，或任何 OpenAI 兼容接口。核心只看能力描述，不看厂商名。
2. **中立、可复现的榜单。** 38 道计分任务，每题在新的随机数据上跑 3 次，按最终状态判分，从不相信模型自己说“做完了”。每个数字都有原始运行记录。

## 🏆 榜单

第一轮真实模型跑分，**2026-12-16**。每道基础画布题在无头 Chrome 里用新随机数据跑 3 次，任何人都能复现。

| 模型 | 基础画布题 | 3 次全过 | 单题耗时中位数 | 每回合延迟中位数 | 整轮花费* |
|---|---|---|---|---|---|
| **Gemini 3.5 Flash-Lite** | **72/72（100%）** | 24/24 | **5.8 秒** | **1.26 秒** | **$0.57** |
| **Gemini 3.8 Flash** | **72/72（100%）** | 24/24 | 13.2 秒 | 2.56 秒 | $0.87 |

<sub>*按官方标价估算。共 1,058 个模型回合，0 次报错运行，1 次格式错误的工具调用（已兼容）。Harness 0.1.0-preview.1。</sub>

**第一轮的发现：**

- 🟰 **基础题太简单了。** 两个模型都 100%，分不出高下。这是发现不是炫耀，下一步加难题档。
- ⚡ **便宜模型快 2 倍、省约 35%**，基础题成绩一样。
- 🎯 **实时场景才是模型的软肋。** 在实验性的实时档（会动的目标、会消失的按钮、做到一半插入新指令）里，Flash-Lite 过了 **15/21**，Flash 过了 **19/21**。Flash-Lite 总是点在按钮“上一帧”的位置，3 次共落空 29 下。

<sub>实时档还没用足够多的模型校准，暂不排名、不进公开表格，上面是抢先看。</sub>

**Claude、GPT、通义、DeepSeek 和本地模型马上跟上。** 适配器已写好并用录制响应测过，跑完一轮就上榜。想让你的模型上榜？[跑一轮发 PR](#-让你的模型上榜)。

## ✨ 和别家有什么不同

| | 现有多数开源替代品 | Jumpmaster |
|---|---|---|
| 支持任意模型 | ✅ | ✅ |
| 公布每个模型的成功率 | ❌ | ✅ 带 95% 区间和分档 |
| 用种子精确复现 | ❌ | ✅ `--seed N` |
| 按最终状态判分 | ❌ | ✅ |
| 榜单含提示注入题 | ❌ | ✅ 邮件里藏了一条恶意指令 |
| 测试“拖到一半用户抢鼠标” | ❌ | ✅ R08 题 |
| 速度、花费和准确率并列 | ❌ | ✅ |

## 🧠 任意模型，三种驾驶方式

| 方式 | 模型怎么操作 | 适合 |
|---|---|---|
| **native** | 厂商自带的电脑操作工具 | Claude、OpenAI、Gemini 的电脑操作模型 |
| **vision** | 带编号标记的截图 + 元素列表，用普通函数调用 | 任何带工具调用的视觉模型：Qwen-VL、豆包、GLM-V、Kimi、本地 Qwen3-VL |
| **text** | 只读辅助功能树，按元素编号操作 | DeepSeek 这类纯文本模型 |

OpenAI 兼容接口的模型，加一段配置就能接，不用写代码。

## 🛡️ 安全底线

- **每次点击前重新核对。** 界面变了、点击会落到别的控件（比如“全部删除”）时直接拒绝。
- **人永远优先。** 你一碰鼠标键盘，智能体就松开所有按着的键、丢掉排队的动作、按新截图重新规划（已在浏览器设备上测试）。
- **风险操作先问你。** 发送、删除、付款、在终端里输入，都要你明确按 y。
- **网页里的文字只是数据，不是指令。** 榜单里专门有一道提示注入题。

<sub>macOS 原生助手还会加：黑名单应用（如密码管理器）不出现在截图里、密码框里不打字、连按两次 Esc 急停。助手代码已写好，但还没在真 Mac 上编译实测，见路线图。</sub>

## 🚀 快速开始

需要 Node.js 22.18+、pnpm 和 Google Chrome。

```sh
git clone https://github.com/regulusv/jumpmaster && cd jumpmaster
pnpm install
pnpm jumpmaster doctor

export GEMINI_API_KEY=...              # 或 ANTHROPIC_API_KEY、OPENAI_API_KEY、DASHSCOPE_API_KEY……
pnpm jumpmaster run "open example.com and tell me the page title" --device browser --show
```

没有 key？用脚本模型把整条跑分流程走一遍：

```sh
pnpm jumpmaster bench verify
pnpm jumpmaster bench run -m mock:reference --tasks T02,R01,R07,R08 --runs 1 --seed 7 --out /tmp/runs
```

## 📊 让你的模型上榜

```sh
pnpm jumpmaster bench estimate -m <provider:model>          # 先估花费
pnpm jumpmaster bench run -m <provider:model> --tasks canvas --runs 3 --out runs/my-model
pnpm jumpmaster bench report runs/* --readme README.md
```

带上运行记录发 PR。同样的题、同样的种子、同样的判分器。

## 🗺️ 路线图

- [x] 核心循环、模型适配器（Claude、OpenAI、Gemini、OpenAI 兼容）、安全策略
- [x] 38 题榜单：24 画布、6 macOS、8 实时；种子化、自动判分、区间和分档
- [x] 第一轮真实模型跑分（Gemini 3.5 Flash-Lite、Gemini 3.8 Flash）
- [ ] Claude、GPT、通义、DeepSeek 和一个本地模型的跑分
- [ ] 难题档（基础档已经饱和）
- [ ] 校准实时档并放进公开榜单
- [ ] macOS 原生助手：编译、真机测试、跑 6 道 macOS 题
- [ ] 流式驾驶（先接 Gemini Live）和更快的动作循环
- [ ] 带语音的桌面应用

## 许可证

Apache-2.0。Jumpmaster 是独立项目，与 OpenAI 无关；提到 “Skydive” 只为说明本项目是它的替代品。

<div align="center">

**如果你也想按数字而不是按宣传选模型，点个 ⭐ 让更多人看到。**

</div>
