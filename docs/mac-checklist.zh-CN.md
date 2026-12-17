# 今晚在 Mac 上编译和实测（清单）

目标：在你的 Mac 上跑起 Jumpmaster 应用，打字或说一句话，它看着屏幕去操作。按顺序做，哪一步卡住就把终端里的输出整段贴回来，后面的步骤先不用做。

预计 30 到 45 分钟。需要：macOS 14 以上、Apple 芯片、Gemini 的 API key。

## 1. 准备（约 5 分钟）

```sh
xcode-select --install          # 已装过会提示 already installed
node -v                         # 要 22.18 以上；没有就 brew install node
corepack enable && corepack prepare pnpm@12.29.0 --activate
```

## 2. 取代码（约 2 分钟）

从项目文件下载 `jumpmaster/jumpmaster.bundle`，然后：

```sh
git clone ~/Downloads/jumpmaster.bundle jumpmaster && cd jumpmaster
git log --oneline -1            # 应该是最新提交（我在回复里写了编号）
pnpm install
ls apps/desktop/node_modules/electron/dist   # 应该有 Electron.app
```

如果最后一行是空的：`node apps/desktop/node_modules/electron/install.js`

## 3. 先看不用 key 的演示（约 2 分钟）

```sh
pnpm app:demo
```

应该在屏幕右上角弹出一个深色小窗：上面是“实时画面”（一个假的笔记应用），下面是活动列表。在输入框打任意一句话回车，它会回放一段录好的操作：写标题、写内容、点保存，画面上有蓝色圆圈标出点在哪，结尾是绿色的“✓”。这一步不碰你的真实桌面。

请记下：窗口在不在、能不能打字、有没有报错。

## 4. 编译 Swift 助手（约 5 分钟，最可能出错的一步）

```sh
cd native/macos-helper && swift build -c release; cd ../..
```

这段 Swift 代码之前从没编译过。有报错就把整段输出贴回来，我改好再发新的 bundle。

## 5. 放 key

二选一：

```sh
export GEMINI_API_KEY=你的key                                   # 只对当前终端有效
security add-generic-password -s jumpmaster -a GEMINI_API_KEY -w   # 存进钥匙串，会让你输入 key
```

注意变量名是 `GEMINI_API_KEY`（云端环境里叫 `GEMINI_API`，Mac 上不是这个名字）。

## 6. 系统权限

系统设置 → 隐私与安全性，给**你用的终端**（Terminal 或 iTerm）打开下面三项，打开后**完全退出终端再重开**：

- 屏幕录制
- 辅助功能
- 输入监控

```sh
pnpm jumpmaster doctor          # 三项都应该是绿色
```

## 7. 先用命令行试一次（约 3 分钟）

先打开“文本编辑”并新建一个空白文档，然后：

```sh
pnpm jumpmaster run --model gemini:gemini-3.8-live --mode stream --fallback gemini:gemini-3.8-flash -v "在文本编辑里输入 hello from jumpmaster"
```

请记下：成功还是失败、最后一行的耗时、有没有出现 `pilot_fallback`（说明 Live 没连上，换成了 3.8 Flash）。

## 8. 正式试应用（约 15 分钟）

```sh
pnpm app
```

第一次会问麦克风权限，点允许。下面每一项记一句“行 / 不行 + 看到了什么”：

1. **打字。** 按 ⌥空格 呼出窗口（或直接点窗口），输入“打开备忘录，新建一条备忘录，写上 今天买牛奶”，回车。看：它会不会自己切到备忘录并打字；窗口里的实时画面有没有跟着变；有没有蓝圈；有没有听到它说话、看到字幕。
2. **焦点。** 第 1 项里，回车之后备忘录（或你要操作的应用）是不是在最前面。如果活动列表里出现 “Electron is on the blocklist” 或 “Jumpmaster is on the blocklist”，说明我们的窗口抢了焦点，请告诉我。
3. **自己的窗口不进画面。** 实时画面里应该看不到 Jumpmaster 这个小窗。
4. **按住说话和确认卡。** 按住麦克风按钮说“把刚才那条备忘录删掉”，松开。看：活动列表第一行是不是你说的话（转写对不对）。删除前应该弹出黄色的“Allow this?”确认卡。把鼠标移过去点 Allow：卡片应该一直留着等你点，点完约 1.5 秒后它才删（等系统重新接受输入），中间不应该变成“You have control”。
5. **接管。** 让它做一件长一点的事（例如“打开 Safari，搜索今天的天气”），中途动一下鼠标。看：状态应变成“You have control”，底部同时有 Resume 和 Stop 两个按钮；你停手约 3 秒后它接着做，或者点 Resume 让它马上接着做。
6. **停止按钮。** 做事时点红色 Stop。再试一次：先动鼠标让它变成“You have control”，再点 Stop，应该直接结束。
7. **中途改主意。** 做事时在输入框打一句新的话回车，看它是否改做新的事。打字本身也算你在动键盘，所以它可能先停一两秒再接着做，这是正常的。
8. **急停（放在最后做）。** 再让它做事，中途连按两下 Esc。看：是否立刻停下，活动列表出现 “Emergency stop”。然后再给它一条新指令：活动列表应出现 “Emergency stop cleared”，并且正常开始做。如果新指令一直被拒绝（活动列表反复出现 estopped），请退出应用（⌘Q）再重新 `pnpm app`，并把这个情况告诉我。

## 9. 把这些发回来

- 第 4 步的编译输出（如果有错）
- 每一项的“行 / 不行”
- 启动 `pnpm app` 的终端里所有 `[jumpmaster]`、`[page]` 开头的行
- 事件日志：终端里会打印 `event log: ~/.jumpmaster/logs/....jsonl`，把这个文件发我（里面没有截图，打字内容只记长度）

## 已知没验证的地方

- Swift 助手从没编译过；macOS 上的人工输入检测、急停也没实测过。
- `gemini-3.8-live` 这个模型名、阻塞式函数调用、断线续连、用量数字，都只按文档写、用录制数据测过。
- 浮动窗用的是不抢焦点的 panel 类型，真的不抢焦点要在 Mac 上看（第 2 项）。
- 麦克风转写用的是 Gemini 3.5 Flash-Lite 的普通接口，不是语音直连 Live（下一步再做）。
