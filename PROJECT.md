# Anki Sidebar 项目说明

## 背景与边界

目标是在等待编码任务、读代码或调试时，能在 Codex 或 DSH 当前会话右侧短暂复习，再把焦点交还给代码。主窗口复用本机 Anki 的牌组浏览、概览、复习和菜单。添加、编辑、浏览、统计及同步对话框继续由 Anki 管理。用户操作真实生效，本项目不向模型提供读取卡片、答案或评分的接口。

验证基线为 Windows x64、[DeepSeek Harness 0.4.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.2)、Windows 商店版 Codex 26.1218（随附 CLI 0.180.0-alpha.5.1）、Node 22.17 和 Anki 25.09.4 / Qt 6。GenUI 0.23.0 与 DSH 侧栏可以同时加载。安装脚本只管理 Anki 侧栏，不管理其他插件、客户端版本或 Anki 账户。

## 架构与工作流

| 位置 | 责任 |
| --- | --- |
| `package.json`、`cordis.patch.yml`、`assets/icon.svg` | DSH 本地扩展包、Host 组件、Client 入口和图标 |
| `lib/client.js` | 在 DSH 自带的 React 和模块系统中注册 `anki` 标签、`anki.open` 命令及引导入口。测量内容区、处理遮挡和生命周期。默认键位为 `Ctrl+Alt+K` |
| `lib/host.js`、`lib/protocol.js` | 桌面 Host 的 `POST /api/dsh-anki/panel`。校验输入、串行处理、区分标签、按需启动本机 Anki、访问本地命名管道 |
| `codex/marketplace.json`、`codex/plugin.json`、`codex/skills/anki/SKILL.md` | Codex 本地插件市场、插件描述和 `anki-sidebar:anki` 技能 |
| `codex/mcp.json`、`mcp.mjs`、`mcp-client.js` | 在右栏菜单注册「打开 Anki」，向 MCP Apps 沙箱提供完整界面，用标准输入输出与本机 Node 服务通信 |
| `codex/panel.mjs` | 按需启动回环服务，管理单个侧栏的文档连接、签名和退出。复用 Host 的启动器与命令队列 |
| `codex/panel.html`、`panel.css`、`client.js` | 实际右栏页面，测量物理像素、渲染状态、独立窗口与退出按钮、提供可见性标记 |
| `anki_addon/__init__.py`、`dock.py` | 在账户和同步钩子中处理启动、进度与退出。用 Qt 主线程管理 `QLocalServer`、停靠、缩放和恢复 |
| `anki_addon/protocol.py`、`win32.py` | 再次校验协议，核对管道客户端进程和桌面程序路径，定位 DSH 客户区、换算物理像素、维护窗口层级 |
| `scripts/manage.ps1`、`scripts/codex.ps1`、`scripts/build.ps1` | DSH 与共享插件管理、本地 Codex 市场管理、版本检查与确定性打包 |
| `tests/` | 前端、Host、几何协议、Windows 安装回归和离线 Anki 测试账户 |

### DSH 和共用窗口管理

1. 当前标签可见时，前端按 DSH 客户区发送 `[x,y,w,h,viewportWidth,viewportHeight]`。用 `ResizeObserver` 和可见性事件处理尺寸、折叠、遮挡。每个显示周期使用一个新标识。前端不转发复习按键。
2. Host 只允许 `place`、`cover`、`release`、`detach`、`quit`。每个请求只保留预定义字段。前端不能指定启动路径、进程号、启动标识、SQL 或操作系统命令。Host 发送自身和父进程 ID。首次显示且管道尚未就绪时启动 Anki，启动等待约 35 秒，后台心跳不会重复启动。
3. DSH 启动 Anki 时生成单次 UUID，经子进程环境变量 `DSH_ANKI_LAUNCH` 传入。插件加载时即可监听并暂存经验证的位置。日常独立启动则在 `profile_did_open` 开始监听。启动的前 5 秒，客户端约每 55 毫秒重试连接。账户恢复原始几何后立即停靠，已连接时常规心跳约为 1.8 秒，Qt 每 45 毫秒跟随窗口。
4. Qt 端记录原始几何、窗口标志、最小尺寸和缩放。按客户区两条边计算实际像素，兼容负坐标与非整数缩放。窗口只停在 DSH 内容区，不使用全局置顶。窄栏分开调节牌组、概览、卡片和评分区的显示比例。
5. `sync_will_start` 到 `sync_did_finish` 期间允许停靠主窗口。仅将当前 `ProgressDialog` 居中到侧栏。Anki 25.09 在失去焦点后会暂缓显示进度，`align_progress` 在原生 100 毫秒延迟后，可用 `_win`、`_show_timer`、`_showWin` 被动显示原生进度。升级 Anki 时需复验这些内部接口。其他模态窗口保持原样，插件不处理登录或冲突选择。
6. 短暂遮挡用 `cover`。收起、切页或卸载用 `release`，还原后最小化。`detach` 恢复独立窗口并激活。Host 失联时由本机窗口检测和约 12 秒的心跳超时兜底。账户关闭前先恢复原始窗口，保持原生句柄。
7. `sidebarRight.registerCloseHandler` 区分关闭标签和普通卸载。只有最近接管的会话与标签可请求 `quit`。Host 核对活动或刚收起的标签，Anki 再核对 Host 进程、主窗口归属和最小化状态。管道尚未出现时，Host 在启动期限内用本次 UUID 重试关闭。重新停靠可撤回等待中的退出请求。Qt 先应答，再等待同步、进度或确认框结束，调用原生的 `closeAllWindows` 与 `close`，保留编辑器取消退出的能力。独立窗口不跟随标签退出。

### Codex 的右栏入口

入口共用前端和窗口控制器。菜单路径由 Codex 提供，DSH 的标签注册和键位接口仅在 DSH 内使用。

Windows 版 26.1218.14179.0 的路径为右栏「＋」→「打开」一行最右侧的「⋯」→「打开 Anki」。菜单发现与会话加载分别进行。安装前已打开的会话可能在全局列表中看到新入口，调用时仍返回 `unknown MCP server 'anki-sidebar'`。此时界面停留在灰色标志，插件代码尚未运行。右栏的新标签页沿用同一会话。左上角新建本地聊天可加载服务，旧会话可用技能的 `button` 模式保留上下文。不必重启其他工作中的会话。

1. [本地插件](https://developers.openai.com/plugins/build/plugins)安装为 `anki-sidebar@anki-local`。安装后 `plugin.json` 和 `mcp.json` 都在插件根目录，两者均须声明 Agent Plugins 的 `$schema`，界面元数据放在 `extensions["com.openai"].interface`。缺少 MCP schema 时，CLI 可能仍报告安装成功且技能可用，但不加载菜单。
2. 菜单通过 [thread 入口](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#thread-entrypoint)调用 `open_anki({})`。`resources/read` 提供包含脚本、样式和图标的 `text/html;profile=mcp-app` 文档。页面只接收父窗口的 MCP Apps 消息，握手后从工具结果的 `_meta` 获取当前视图标识和底栏配色。点蓝色按钮才创建窗口控制器。`anki_window` 仅处理已登记的会话，两个工具都声明为 `app` 可见。底栏 × 执行 `quit`，保留按钮。`ui/resource-teardown` 或非缓存 `pagehide` 发送一次 `end`，退出并注销视图。宿主强制销毁视图且未投递通知时依靠窗口租期解除停靠。

对话入口运行 `node panel.mjs open`，把返回的 URL 交给 `codex_app.open_in_codex`，目标为 `browser`，位置为 `right`。`button` 参数在点击前只显示启动按钮。每次调用创建一个独立的 Node 进程，绑定随机本机回环端口和高熵路径。页面通过同源 POST 发送限定的窗口操作。每个文档有独立的连接标识，旧文档不能再发命令。服务限制 Host、Origin、Fetch Metadata、请求长度、资源路径及 CSP。

浏览器入口用 `EventSource` 长连接区分后台标签与文档销毁。连接断开约 1.4 秒后请求退出，以容许刷新。导航离开或浏览器崩溃也可能被识别为关闭。未显示的 `open` 页面约 2 分钟后失效。显式请求的 `button` 可等待隐藏会话重新显示，最长 24 小时，桌面进程退出后停止等待。关闭最后一个文档后为冷启动撤销保留约 38 秒。

### Codex 窗口定位与安全

1. Codex 当前版本的后台标签可能持续渲染并报告可见。使用 `ResizeObserver` 测量内容区，乘 `devicePixelRatio` 得到物理像素。窗口以宿主客户区右下角为基准，留出 40 CSS 像素底栏。Qt 约每 180 毫秒核对底栏双色标记，仅在两个预期点属于目标窗口时取色。每个侧栏由进程号确定配色，JS 与 Python 的色值和 CSS 中心点必须同步修改。没有截图存储、全屏查找或输入钩子。标记被挡住时暂停显示，失去对齐后允许恢复独立窗口。
2. Codex 使用 v2 封包，对内部 v1 命令原始字节做 HMAC-SHA256 校验。密钥只在安装器、本机 Node 端和 Qt 端使用。Qt 再核对实际管道客户端、安装时记录的 Node 路径以及 WindowsApps 下指定发布者的 Codex 映像。普通 Node 客户端无权直接使用 v1。DSH 保持原 v1 映像检查。
3. 同一时间只管理一个主窗口。由宿主和调用进程共同确定归属。新宿主默认收到 `occupied`，点「在此继续」才提出 `take`。一方接管后，不响应旧宿主的收起、脱离或退出请求。编辑器的关闭回调仅在用户同意时运行，等待回调期间不会阻塞其他宿主，重新停靠会使旧回调失效。

## 设计决策

- 复用 Anki 原生调度器和编辑器。直接并发操作 `collection.anki2` 会与 Anki 的数据库锁、撤销栈和同步记录发生冲突。本插件没有第二个集合连接。读写效果由桌面端操作和离线复核共同验证。
- Anki 25.09 在 `sync_did_finish` 后调用 `reset()`。窗口未获得焦点时，它会把有待刷新内容的主视图透明度降至 0.3。同步完成钩子只记录刷新需求。等右栏可见、进度和模态窗口结束，在下一帧调用当前页面的 `refresh_if_needed()`。不模拟点击、不抢焦点，也不直接覆盖卡片 CSS。
- 关闭标签会卸载当前 Anki 账户并退出应用。下一次从侧栏启动时按原流程加载，未增加常驻预加载进程。需要反复快速切换时收起侧栏即可。
- DSH 使用公开的右侧栏扩展点，安装到 `desktop` 配置。无需修改 `app.asar`，也不需要给 Electron 页面开放 Node 或文件系统权限。真实窗口与 DSH 内容区对齐，避免跨进程 `SetParent` 对 DPI 和窗口退出顺序的影响。
- DSH 不新增 HTTP 端口。Codex 仅在面板生命周期内提供回环服务。Qt 限制同一用户访问并核对命名管道客户端 PID 及映像路径。这些检查不能防御已控制本机账户的其他软件。Anki 网络、同步和其他插件的行为由它们各自的设置决定。
- 一个 Anki 主窗口对应一个可见的停靠位置。Anki 作为独立进程保有自己的键盘焦点、任务切换项和对话框。单窗口录屏、多个虚拟桌面、跨屏和多个 DSH 窗口需要按目标设备复验。

## 本地开发与部署

源目录可以移动，运行时副本与源码分开。用户安装和卸载步骤见 [README](README.md)。更新前退出 Anki。Codex 只需共用组件和本地市场，DSH 完整安装也会安装共用组件。`manage.ps1 -Action Stage` 只更新已经验证的 DSH 本地链接包，不改变运行中宿主的依赖或配置，下次启动加载。DSH 脚本默认以 `DSH_HOME` 或 `%USERPROFILE%\.dsh` 为根目录，调用桌面安装包自带的 `resources\runtime\cli\bin\dsh.cmd`。

```powershell
.\scripts\manage.ps1 -Action Install
.\scripts\manage.ps1 -Action Status
$cli = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"
& $cli --version
& $cli plugin --profile desktop list --depth 0
```

DSH 包固定在 `%LOCALAPPDATA%\DSH-Anki\plugin`，由 `desktop` 配置以 `link:` 引入。Anki 侧固定在 `%APPDATA%\Anki2\addons21\dsh_anki_sidebar`。安装脚本只复制清单中的运行文件。安装状态的四个布尔项均应为 `True`。

Codex 通过桌面安装目录的 `resources\codex.exe` 注册 `%LOCALAPPDATA%\DSH-Anki\codex\marketplace`，插件由 CLI 复制到用户插件缓存，`skills/list` 应报告 `anki-sidebar:anki` 已启用。更新使用 `plugin add` 重装本地来源。`bridge.json` 与市场目录并列，永远不要提交或复制到发布包。更换 Node 安装路径后需要重新运行 Codex 安装器。

## 测试与发布

单元测试无需联网、模型密钥或真实卡片。Node 22+ 和 Python 3.11+ 可直接运行。安装回归使用单独的用户目录、`DSH_HOME` 和 `Anki2`，依赖 DSH 实际 CLI。运行安装回归前退出目标 DSH 安装目录中的桌面进程，也可以指定独立测试安装目录。

```powershell
npm test
python -B -m unittest discover -s tests -p 'test_*.py'
.\tests\install.ps1 -DshDirectory "$env:LOCALAPPDATA\Programs\DeepSeek Harness"
.\tests\install-codex.ps1
.\scripts\build.ps1
```

桌面端验收使用 Anki 自带环境。先退出日常 Anki，确保只有测试账户在监听管道。`create` 仅首次使用，已存在的目录不会被覆盖。`run` 会复制当前源码中的 Anki 插件，无需给日常账户装入测试数据。确认窗口标题为「DSH 测试 - Anki」后才能执行写入测试。不要把账户登录到 AnkiWeb。

```powershell
$py = "$env:LOCALAPPDATA\AnkiProgramFiles\.venv\Scripts\python.exe"
$env:PYTHONUTF8 = '1'
& $py tests\sandbox.py create
& $py tests\sandbox.py run
# 退出上一个测试窗口后，可用真实进度对话框模拟 12 秒启动同步
& $py tests\sandbox.py run-sync 12
# 在测试窗口正常退出后再读数据库
& $py tests\sandbox.py inspect
```

测试目录为 `%TEMP%\dsh-anki-review-fixture`，有 `.disposable-dsh-anki` 标记。`run-sync` 仅替换测试进程首次自动同步调用，触发原生同步钩子和进度界面，不连接 AnkiWeb。输出中的 `sync+` 从同步开始计时，`inside True` 表示进度窗完整位于主窗口内。检查脚本只以只读模式打开该测试目录中的集合。需要重新验证时，应先关闭测试实例，再将已确认的测试目录移开。

### 验收标准

- 验证右栏菜单时先检查全局 `mcpServerStatus/list`，再用 `threadId` 检查会话内的工具列表。新会话里要能调用 `open_anki({})`、读取 `ui://` 资源、关闭并重开。工具发现、渲染及原生停靠分别验收。安装前已打开的会话若没有加载服务，验证技能能直接打开按钮。点击前不应访问 Anki，底部 × 后应重新显示按钮，关闭整个标签后可从菜单重新打开。
- Windows 会锁定进程的工作目录。浏览器服务和 MCP 服务都使用用户主目录，静态资源按模块路径读取。在隔离配置中让两个入口保持打开并重复安装，确认市场和缓存可更新，原页面仍能加载。
- 用技能在 Codex 右栏打开内置浏览器标签。看见牌组、侧栏底部的独立窗口入口和退出按钮。切换标签后原生窗口不挡住新页面，返回时卡面保持。刷新不重新启动，关闭最后管理窗口的标签会正常退出。在同步中关页也要验证。
- 在 Codex 与 DSH 之间双向接管，验证同一个主窗口进程和当前题目，关闭旧标签不影响接管方。测试两个 Codex 标签、打开独立窗口后关闭标签、用户取消编辑退出及普通 Node 请求。隐藏的标签不能抢走独立 Anki。

- DSH 正常创建空白会话，右栏新标签和快捷键都能打开 Anki。关闭旧标签不会误收起新标签，独立窗口可来回切换。折叠、拖宽窄、全屏、恢复后卡面和作答状态保持。
- 同步时打开侧栏，应先看到停靠的主窗口和原生进度，底栏提示正在同步，完成后自动恢复评分提示。同步时点标签 `×`，应先关标签，待同步完成再正常退出。等待期间重新打开，应保留同一进程。登录、冲突及编辑提示不应被自动接受。
- 验证灰屏时保持 DSH 输入框聚焦，不点击 Anki。`run-sync` 模拟同步完成后应输出 `opacity 1 refresh pending False active False`，牌组和计数正常显示。只有焦点仍在 Anki 外时，这项验证才有意义。
- 复习时点标签 `×` 后，测试进程应正常退出，重新打开保留已提交评分。收起和切页仅暂停。切到「独立窗口」后关标签，Anki 仍可单独使用。
- 在「编程复习」的 6 张样卡上验证公式、空格翻面、`3` 评分和 `Ctrl+Z` 撤销。再各提交一次 `1–4`。在答案页切回 DSH 输入 `3`，Anki 仍停留在答案页。不要发送草稿。
- 编辑一张测试笔记并加 `[DSH-QA]`，在浏览器核对。添加一张正面含 `[DSH-ADD]` 的问答卡。退出后应有 7 张卡、7 条笔记、4 次作答，四种评分及两个标记各出现一次，`integrity ok`。
- 在停靠状态下退出 Anki 能完整关闭进程，DSH 提供重新连接入口。普通 Node 管道请求被拒绝。安装、重复安装、卸载、重装需保留其他插件。发布包排除账户数据、配置、密钥、缓存及应用二进制。

## 兼容与回退

从 DSH 0.2 系列升级时，要检查用户是否固定了旧版 `preset-standard`。旧的 `delegation` 块可能使 0.4 无法创建会话。与目标版本自带的 `standard.patch.yml` 对比，按版本替换对应的子代理声明，保留用户自定义模型、权限、提示词及其他配置。该迁移与侧栏安装彼此独立。

- 退出相关应用后，用 [README 中的命令](README.md#检查升级和卸载)卸载入口。仍有 Codex 入口时，DSH 卸载保留共用组件。回到已验证的版本时，用对应发行包重新安装，检查主程序、共用插件和协议版本一致。
- 如需回退客户端，先备份现有会话及设置，按差异恢复依赖、锁文件和必要配置，避免用旧快照覆盖新会话。不要直接覆盖 Codex 的整个 `config.toml`。
- 备份和临时测试目录可能含本机数据，不能随项目发布。更新适配时同时调整两端版本、协议测试、验收基线和发行说明。
