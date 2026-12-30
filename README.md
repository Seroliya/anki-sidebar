# Anki Sidebar

在 **Codex** 或 **DeepSeek Harness（DSH）** 的 Windows 桌面端右侧复习 Anki。写代码时可以收起侧栏，回来时继续当前卡片。牌组、模板、媒体、公式、评分间隔、撤销、FSRS 和同步都由本机 Anki 桌面端处理。

[下载最新版本](https://github.com/Seroliya/anki-sidebar/releases/latest) · [开发与验收](PROJECT.md)

## 怎样打开

| 使用位置 | 打开方式 | 实现方式 |
| --- | --- | --- |
| Codex 桌面端 | 点右栏 **＋**，在新标签页找到「打开」这行，点最右端的 **⋯**，选 **打开 Anki**，再点蓝色按钮 | 本地插件注册会话工具，点击按钮后启动或接管本机 Anki |
| Codex 对话入口 | 在会话中说「打开 Anki 侧栏」，或选择 `anki-sidebar:anki` | 在当前会话右侧的内置浏览器直接连接 Anki |
| DSH 桌面端 | 在会话中按 **Ctrl + Alt + K**，或在右栏点 **+ → Anki** | 注册 DSH 的右栏标签、命令及快捷键 |

无需预先打开 Anki。首次打开会启动本机程序并按原设置加载账户、同步。如果需要选择账户、登录或处理同步冲突，请在 Anki 原生提示中操作。两个客户端共用一个 Anki 主窗口。切换时，在目标侧栏点 **在此继续**。关闭交接前的旧标签不会退出新窗口。

**想保留按钮，点底栏的 × 退出 Anki。** 蓝色按钮会重新出现。关掉整个标签后，可从右栏的 ＋ 重新打开。图中是插件面板，Codex 自己的 ＋ 在面板上方的标签栏。

![Codex 侧栏中的蓝色打开 Anki 按钮](docs/codex-launcher.png)

## 安装

测试环境为 Windows x64、Anki **25.09.4** / Qt 6、DeepSeek Harness **0.4.0-rc.2** 和 Windows 商店版 Codex **26.1218**。Codex 需要本地插件以及 PATH 中的 **Node.js 22.17+**。菜单入口依赖桌面端的 [MCP App 会话入口](https://developers.openai.com/plugins/build/extensions)，对话入口依赖内置浏览器和右栏工具。DSH 使用自带运行时。两种客户端可单独安装。

从 [Releases](https://github.com/Seroliya/anki-sidebar/releases/latest) 下载并解压 `anki-sidebar-1.2.0.zip`，或克隆本仓库。先打开一次 Anki 并完成初始设置，再正常退出 Anki。在解压后的项目根目录打开 PowerShell。

### Codex

保持 Codex 桌面端运行。第一条命令只安装共用 Anki 组件，第二条用桌面端自带的 CLI 注册本地插件。

```powershell
.\scripts\manage.ps1 -BridgeOnly -Action Install
.\scripts\codex.ps1 -Action Install
```

首次安装后，优先在**新建的本地聊天**中打开。右栏 **＋** 会增加标签页，左上角的 **新聊天** 会创建会话。在右栏新标签页里，**⋯** 位于「打开」这一行最右边，在「幻灯片」上方。部分版本将插件列在「更多工具 → 插件和 MCP」中。

**旧聊天停在灰色标志时**，关掉加载中的「打开 Anki」标签，直接在这条聊天里说 **显示 Anki 打开按钮**。这样可以保留上下文，通过内置浏览器使用同一个复习窗口。也可以在新聊天中使用菜单。只在原聊天里反复新建标签可能仍会卡住。

`Ctrl+Alt+K` 仅在 DSH 中有效。纯 CLI、IDE 扩展和外部浏览器没有该侧栏。

### DSH

先启动一次 DSH 完成初始设置，正常退出 DSH 和 Anki，再执行以下命令。它已经包括共用 Anki 组件。

```powershell
.\scripts\manage.ps1 -Action Install
```

重启 DSH 后，在已选择工作区的会话中打开右侧栏。同时安装两个入口时，只需执行完整的 DSH 安装和 `.\scripts\codex.ps1 -Action Install`。

## 复习与退出

| 操作 | 效果 |
| --- | --- |
| 选择牌组 → 开始学习 | 点击卡片区域后，键盘交给 Anki。点击代码或聊天输入框即可继续编码 |
| 空格 | 在题目页显示答案 |
| `1`、`2`、`3`、`4` | 分别选择重来、困难、良好、简单。具体间隔以卡片显示为准 |
| `Ctrl+Z` | 撤销上一次可撤销的 Anki 操作 |
| `E`、`B`、`A` | 编辑、浏览、新增。原生编辑器和浏览器在单独的对话框中打开 |
| 收起侧栏或切换标签 | 暂停显示并保留当前卡片。DSH 会将窗口最小化，Codex 会隐藏窗口 |
| 点底部 **独立窗口** | 恢复原窗口和尺寸，之后关闭侧栏标签不会关闭 Anki。点 **回到侧栏** 可重新停靠 |
| 点 Codex 底部的 **×** | 请求保存并退出整个 Anki，保留「打开 Anki」按钮。也适用于先手动打开、再交给侧栏的 Anki |
| 关闭当前 **Anki 标签的 ×** | 关闭面板并请求退出仍由它停靠的 Anki。若客户端没有发送关闭通知，可在 Anki 中正常退出 |

**只想暂时离开时，请收起侧栏。** 关闭后 Anki 要完成保存、备份和同步。若有编辑或冲突提示，由用户决定如何处理。Codex 的内置浏览器入口为刷新重连保留约 1.4 秒。下次冷启动需要重新加载应用和账户，插件不会预加载 Anki。

## 数据与窗口边界

- 所有评分和编辑都会写入当前 Anki 账户。侧栏只管理窗口，不直接打开 `collection.anki2`，不调用 AnkiConnect，也没有向模型注册读取或代答卡片的接口。AnkiWeb、媒体和其他插件仍按原设置运行。
- DSH 复用桌面 Host 的本地接口。Codex 菜单通过本机标准输入输出通信，不监听端口。对话入口另用仅绑定 `127.0.0.1` 的临时服务，使用随机路径、同源校验和每页连接标识。Anki 端检查命名管道的进程身份，另核验 Codex 消息的签名。安装密钥只保存在本机。
- Codex 的后台标签可能继续报告可见。插件只在目标窗口的底栏位置比对两个色块来判断是否应该显示原生窗口。它不保存截图、不读取页面文字、不记录颜色。保持底栏左下的双色小卡片可见，遮住它时窗口可能暂时收起。
- Windows 中 Anki 仍有自己的焦点和任务切换项。只分享单个 Codex 或 DSH 窗口时，录屏软件可能不包含 Anki。跨屏混合缩放、自定义窗口布局、不同客户端和 Anki 版本需要在目标设备上确认。

## 检查、升级和卸载

```powershell
# 核对 Codex 两端
.\scripts\codex.ps1 -Action Status
.\scripts\manage.ps1 -BridgeOnly -Action Status

# 核对完整 DSH 安装
.\scripts\manage.ps1 -Action Status
```

Codex 应显示 `MarketplaceRegistered`、`Installed`、`Enabled`、`BridgeConfigured` 为 `True`。共用组件应显示 `AnkiEnabled` 和 `AnkiFiles` 为 `True`。DSH 还应显示 `Selected` 和 `DshFiles` 为 `True`。状态检查比较的是磁盘文件，已运行的程序需要重新加载才能使用新版。

升级时重复对应的安装步骤。卸载前关闭相关标签、退出 Anki。如果还要卸载 DSH 入口，也请先退出 DSH。按需选用以下命令。

```powershell
# 移除 Codex 入口和本地市场
.\scripts\codex.ps1 -Action Remove

# 移除 DSH 入口。仍有 Codex 入口时保留共用组件
.\scripts\manage.ps1 -Action Remove

# 只装过 Codex 时，移除入口后可单独移除共用组件
.\scripts\manage.ps1 -BridgeOnly -Action Remove
```

默认 Anki 目录为 `%APPDATA%\Anki2`。如已自定义，向 `manage.ps1` 传入 `-AnkiDirectory` 指向含 `addons21` 的目录，并手动启动相应账户。DSH 和 Codex 的脚本分别支持 `-DshDirectory`、`-CodexCli`。备份位于 `%LOCALAPPDATA%\DSH-Anki\backups` 和 `%LOCALAPPDATA%\DSH-Anki\codex\backups`，可能包含个人设置，请勿分享。

## 常见问题

| 现象 | 建议 |
| --- | --- |
| Codex 已有菜单项，点开只有灰色标志 | 可能是安装前打开的聊天还没载入插件。请在左上角点「新聊天」再试，或在原聊天里说「显示 Anki 打开按钮」 |
| Codex 提示等待侧栏可见 | 把 Anki 标签切到前台，保持在当前会话右边，露出底部两张小卡片。必要时恢复网页默认缩放 |
| Codex 页面已失效 | 从右栏 ＋ 菜单重新打开，或在当前会话中说「打开 Anki 侧栏」。请勿收藏带临时端口的地址 |
| 一直等待 Anki | 检查账户选择、全屏或模态对话框。安装或更新后，在 Anki 的「工具 → 插件」检查「DSH · Anki 侧栏」已启用并重启 Anki |
| 同步后页面偏灰 | 等原生同步提示消失。插件会让当前页面刷新，焦点可以留在编辑器。若仍异常，核对 Anki 版本和共用插件文件 |
| 按键没有作用或评分区不完整 | 点击卡片区再按键，或拉宽右栏。自定义快捷键、输入答案卡和自动前进仍遵循 Anki 设置 |
| 宿主意外退出 | 给 Anki 约 12 秒恢复为独立窗口。不要强制结束正在备份或同步的进程 |
