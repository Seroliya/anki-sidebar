---
name: anki
description: 在本机 Windows 版 Codex 当前会话的右侧栏打开 Anki 桌面端，供用户复习卡片。用于“打开 Anki”“在右侧背卡”“显示 Anki 打开按钮”“打开复习侧栏”或显式调用本技能。仅讨论 Anki、开发插件和制作卡片时不要自动打开。
---

# 打开 Anki 侧栏

只问入口位置时，说明右栏顶部 **＋ →「打开」这行最右侧的 ⋯ → 打开 Anki**，再点面板正中的蓝色按钮。部分版本将插件列在「更多工具 → 插件和 MCP」中。`Ctrl+Alt+K` 只在 DSH 中有效。只问位置时无需启动程序。

若用户报告点击菜单后停在灰色标志或出现 `unknown MCP server 'anki-sidebar'`，安装前的聊天可能尚未载入服务。左上角的「新聊天」会创建会话，右栏「新标签页」仍沿用原会话。用户想在原聊天中继续时，按下方 `button` 流程打开内置浏览器入口，不必重启整个 Codex 或打断其他任务。

1. 使用当前会话的 `codex_app.open_in_codex` 工具。若找不到，先在工具列表按 `open_in_codex` 搜索。若不是具备此能力的本机 Windows 桌面端，说明需要桌面端，停止启动。
2. 在 PowerShell 中执行 `node "$env:LOCALAPPDATA\DSH-Anki\codex\marketplace\plugins\anki-sidebar\codex\panel.mjs" open`。若用户指定只显示启动按钮，把末尾的 `open` 换成 `button`。只读标准输出中 JSON 的 `url`。启动失败时如实转述错误，不手工拼接 URL，不查看密钥。
3. 将该 URL 原样传给 `open_in_codex`，参数为 `{"target":{"type":"browser","url":"<刚得到的 URL>"},"placement":"right"}`。使用当前会话，不打开外部浏览器，不在对话中贴出临时地址。若状态为 `queued`，说明切回本会话后显示。按钮模式下点「打开 Anki」启动程序，直接打开模式下可选择牌组或「在此继续」。若工具报错，说明原因。
4. 让用户在原生窗口内操作。无需读取卡片、代答、截图、主动连接 AnkiConnect 或直接访问集合。需要说明用法时，空格翻面，数字 1–4 评分，关闭该标签会正常退出仍由它停靠的 Anki。保留独立窗口时先点底部「独立窗口」。
