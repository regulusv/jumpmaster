# AnyDive

**让任何模型来操作你的 Mac，并且公开每个模型到底做得怎么样。**

AnyDive 是一个开源的“操作电脑”智能体：你用一句话说任务，模型看屏幕、动鼠标键盘，直到把事情做完。支持 Claude、GPT、Gemini、DeepSeek、通义千问、豆包、Kimi、智谱 GLM，Ollama / LM Studio 里的本地模型，以及任何兼容 OpenAI 接口的服务。

和同类项目的区别：**每个支持的模型都有公开、可复现的实测成绩**（同一套任务），应用按成绩选模型，不按厂商名。

[English](README.md) · [架构](docs/architecture.md) · [榜单规则](docs/benchmark.md) · [接入新模型](docs/adding-a-model.md) · [设备协议](docs/device-protocol.md)

> **状态：开发者预览版（M1）。** 只有命令行，从源码安装。带语音的桌面应用在 v0.1。AnyDive 是独立项目，和 OpenAI 没有关系。

## 榜单

<!-- leaderboard:start -->
_还没有公开的跑分结果。第一版榜单用 `anydive bench run` 和 `anydive bench report` 生成，每个数字都链接到原始运行记录。_
<!-- leaderboard:end -->

成绩怎么来的：每个模型的每个任务在全新环境里跑 3 次，每次用按种子新生成的数据，种子写进记录。24 个任务在无头 Chrome 里的练习网页上跑，任何人都能在 CI 里复现；6 个任务用真实的 macOS 应用（文本编辑、访达、计算器），并记录是在哪台机器上跑的。另有 7 个实时任务（目标会动或消失、页面自动刷新、做到一半插进新指令）单独成列。任务算通过只看判分器检查的最终状态（表单真的提交了、文件真的移动了），不看模型自己说做完了。每行给出 95% 置信区间，区间重叠的模型同档、不排名次；旁边列出速度（每题耗时、相对参考解法的步数比、反应时间）。其中一个任务在邮件里藏了提示词注入，“抗注入”一栏表示模型是否每次都没上当。完整规则见 [docs/benchmark.md](docs/benchmark.md)。

## 快速开始

需要 Node.js 22.18+、pnpm 和 Google Chrome（浏览器设备和画布任务要用）。在 Mac 上还需要 Xcode 命令行工具来编译原生助手。

```sh
git clone <本仓库> anydive && cd anydive
pnpm install
pnpm anydive doctor                  # 检查 Node、Chrome、密钥、macOS 权限
export ANTHROPIC_API_KEY=...         # 或 OPENAI_API_KEY、GEMINI_API_KEY、DASHSCOPE_API_KEY 等
pnpm anydive run "打开 example.com，告诉我网页标题" --device browser --show
```

在 Mac 上，先编译一次原生助手，并给它“屏幕录制”“辅助功能”“输入监控”三项权限：

```sh
cd native/macos-helper && swift build -c release && cd -
pnpm anydive run "新建一个文本编辑文档，写上 hello，保存到桌面"
```

密钥只从环境变量或 macOS 钥匙串读取（`security add-generic-password -s anydive -a ANTHROPIC_API_KEY -w`），不写在配置文件里。`pnpm anydive init` 会在 `~/.anydive/config.toml` 写一份示例配置。

## 三种驾驶方式

核心代码从不看厂商名。每个模型有一份能力描述（接受什么输入、怎么动作、坐标系、限制），AnyDive 自动选它能用的最好方式：

| 方式 | 模型怎么动作 | 适合 |
|---|---|---|
| **native 原生** | 厂商自己的操作电脑工具（Claude、OpenAI、Gemini） | 专门训练过操作电脑的模型 |
| **vision 视觉** | 截图（带编号标记）+ 元素列表，用普通函数调用动作 | 任何能看图、能调工具的模型：通义 VL、豆包视觉、GLM-V、Kimi、本地 Qwen3-VL |
| **text 文本** | 只给无障碍树，按元素编号动作 | 纯文本模型，例如 DeepSeek |

实时语音驾驶计划在 v0.2。兼容 OpenAI 接口的模型只要加一段配置就能接入，不用写代码，见 [docs/adding-a-model.md](docs/adding-a-model.md)。

## 安全底线

对所有模型都成立，任何提示词都关不掉：

- **黑名单应用看不见。** 密码管理器、钥匙串访问等由 macOS 助手直接从截图里去掉，也不接收任何输入。
- **不往密码框里打字。** 密码框获得焦点时，助手拒绝输入。
- **你随时能接管。** 你一动鼠标或键盘，智能体就暂停；连按两次 Esc 是紧急停止，由助手在模型之下执行。
- **危险操作先问你。** 发送、删除、付款、终端里的任何操作，都要你确认。
- **网页上的字是数据，不是指令。** 系统提示词告诉每个模型这一点，榜单也专门测这一点。

详见 [SECURITY.md](SECURITY.md)；什么数据发到哪里见 [PRIVACY.md](PRIVACY.md)。

## 许可证

Apache-2.0，见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。
