# Waitless · 抖音等待舱

Waitless（等待舱）是 DSH 桌面版插件：在会话头部点「边等边看」，DSH 的主内容区切换为等待舱页面，会话画面收起；等待舱用 Windows WebView2 打开**真实抖音网页**，顶部是一条 AI 状态栏。出现需要你处理的事件或本轮结束时暂停当前视频，点「回 DSH」切回会话。DSH 的左侧栏和窗口框架保留，页面内容仍完整嵌在 DSH 窗口内。

- 项目主页：<https://github.com/dua666-stack/waitless>
- 安装包：<https://github.com/dua666-stack/waitless/releases/latest>（也随仓库提供：`dist/waitless-0.2.4-win-x64.zip`）

当前版本按 DSH Desktop **0.2.2-rc.3 Windows 版**的 Client/Host 接口实现。

## 当前能做到什么

- 打开 `https://www.douyin.com/`，推荐流、搜索、评论、点赞、登录、播放器都是抖音自己的页面。
- helper 以 Per-Monitor DPI aware 运行，按 DSH 窗口所在显示器的 DPI 同时缩放 HUD 和 WebView2；在 150% 缩放下按 1.5 倍物理像素渲染，不会被系统把 1x 画面二次放大。WebView2 启用 GPU 加速，仅保留 `--no-sandbox`。
- 使用独立持久化 WebView2 Profile，首次在等待舱里扫码登录，退出 DSH 再打开仍保留登录态。
- 顶部状态栏按待处理 > 运行中 > 刚结束的优先级聚焦一个会话，显示会话标题、当前动作（如「正在运行命令 · npm test」）、todo 步骤（如 `1/3`）和已运行时间。
- 状态来自所有 DSH 会话的 `running`、`pendingInteraction`、`completionUnread` 聚合；标题来自会话列表；当前动作和步骤来自该会话的事件窗口（`tool/call`、`tool/result`、`todo/write`、`turn/end`）。
- 工作、等你处理、已完成、执行失败、已取消、空闲六类状态使用不同颜色和文案；失败与取消在已加载事件窗口的会话上区分。
- 出现新的待处理请求，或当前运行从「工作中」落到结束时，注入脚本暂停当前可见且在播放的 `<video>`。
- 点「去处理 / 回 DSH」后 helper 先留在原位，等 Client 真正切回会话并卸载等待页后再隐藏；这样按钮消失的瞬间，DSH 标题栏关闭键不会暴露在同一次点击/双击的落点上。HUD 显示聚焦会话的标题与进度，待处理会话请在 DSH 侧栏点选。再次点击会话头部按钮可恢复原来的抖音页面和播放进度。
- 等待舱是 DSH 主面板里的无边框覆盖层，尺寸跟随 DSH 中央栏；拖动侧栏、缩放或移动 DSH 窗口时会重新对齐。
- 刷新按钮重新加载当前抖音页面；HUD 的红色错误提示会显示加载失败状态码。

## 安装到 DSH

等待舱包含原生 helper，发布包已经预编译好，安装时不需要重新编译。

### 方式一：使用发布包安装脚本（推荐）

发布压缩包内包含 `install.cmd` 和 `install.ps1`：

1. 先启动一次 DSH 并完全退出，让 desktop profile 完成初始化。
2. 解压发布包，双击 `install.cmd`。
3. 脚本会调用 DSH 自带 CLI 安装插件，并把 `waitless` 加入 desktop profile 的 `dsh.profile.bundles`。按提示重新启动 DSH。

如果 DSH 装在自定义位置，可打开 PowerShell 执行：

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -DshRoot "D:\dsh"
```

### 方式二：DSH CLI 手动安装

先完全退出 DSH，再执行：

```powershell
$cli = "<DSH 安装目录>\resources\runtime\cli\bin\dsh.cmd"
& $cli plugin --profile desktop add "<解压目录>\waitless-0.2.4.tgz"
```

然后把 `"waitless"` 加入 `%USERPROFILE%\.dsh\profiles\desktop\package.json` 的 `dsh.profile.bundles`。只安装依赖、不登记 bundle，DSH 不会加载它。

### 方式三：DSH 插件管理界面

当前 DSH 版本如果提供本地插件安装入口，可以直接选择 `waitless-0.2.4.tgz`；没有该入口时使用方式一。

### 卸载

完全退出 DSH 后双击发布包里的 `uninstall.cmd`。需要同时删除抖音登录资料时使用：

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall -RemoveData
```

### 首次使用

1. 打开任意会话，会话头部操作区出现「边等边看」。
2. 点击后会话页面收起，DSH 主内容区切换为等待舱（顶部 AI 状态栏 + 下方抖音网页）；首次需在这个抖音页面扫码登录。
3. 登录态保存在 `$DSH_HOME/waitless/douyin-profile`，原生程序暂存在 `$DSH_HOME/waitless/bin`。
4. 出现滑块或登录验证时，直接在等待舱页面里操作；插件不读取、不导出、不写日志记录 Cookie。
5. 点等待舱顶栏的「回 DSH」或点击左侧任一会话，都会切回会话并收起等待舱。

默认 `$DSH_HOME` 是 `%USERPROFILE%\.dsh`。卸载插件时可一并删除 `$DSH_HOME/waitless`。

## 当前边界

- 仅支持 Windows 桌面版 DSH，依赖系统已安装的 Microsoft Edge WebView2 Runtime。
- 失败/取消需要会话事件窗口里存在 `turn/end` 原因；从未打开、没有事件绑定的后台会话只能按「本轮完成」显示，可能漏掉失败区分。
- HUD 只聚焦最需要关注的一个会话，不列出全部会话或待处理请求正文；动作和步骤对该会话的已加载事件窗口计算，后台未打开会话只能显示通用状态。
- 从等待舱返回不会自动切换会话；HUD 聚焦的待处理或失败会话若不在当前会话，需要从 DSH 侧栏进入。
- 审批和提问仍在 DSH 原始交互卡片里完成，等待舱不提供越过原卡片的快捷通过入口。
- 它打开的是抖音网页版，不等同于抖音官方桌面客户端；客户端独有的功能不在网页里。
- 若 DSH 窗口最小化，等待舱随 DSH 隐藏；恢复后按主面板区域重新对齐。

## 开发与验证

```bash
cd <插件源码目录>/waitless
node test/client-smoke.cjs
node test/host-smoke.mjs
```

测试覆盖：

- Client 状态桥聚合（`running` / `pendingInteraction` / `completionUnread`）、聚焦会话标题/工具动作/todo 步骤、失败与取消识别、雷达桥随等待舱启停、头部入口切换到 `waitless` 主面板、布局坐标发送、打开/复用/410 回退到新开等待舱、标题握手恢复、心跳清理。
- Host 路由的本地回环、`Sec-Fetch-Site`、自定义请求头、JSON 校验和 UUID 校验；`layout` 坐标和 `return` 返回请求的协议处理。
- Host 对聚焦字段的 URL 编码以及原生进程管理器和 helper 之间的 `attached` / `ready` / `radar` / `show` / `hide` / `close` 协议；独立测试宿主验证了带后缀标题下的窗口发现、按主面板坐标定位/显隐、返回时 helper 延迟隐藏以及重复返回被忽略。

已实际运行并编译 C# helper。当前开发沙盒不允许 WebView2 浏览器进程完整启动（controller 创建报 `E_UNEXPECTED`），真实抖音页面加载和登录需在 DSH Desktop 宿主中验证；静态 HUD 部分验证了状态切换、返回时延迟隐藏，以及 150% 缩放下 HUD 与窗口坐标缩放。

### 排障日志

- Host 日志：`$DSH_HOME/waitless/logs/plugin.log`，记录打开请求、helper 启动/退出、stdout/stderr、路由错误、返回/隐藏步骤的 `client-trace` 以及每 15 秒一次的 `host-alive` 心跳。
- Helper 日志：`$DSH_HOME/waitless/logs/helper.log`，记录窗口查找、Profile/WebView2 初始化、导航结果和异常堆栈。
- 客户端打开失败时会在页面顶部弹出具体错误信息，停留 15 秒，点击可关闭。
- 只更新 helper 时，Host 会在下次打开时按文件时间重新暂存；修改 Host 或 Client JS 后需要重启 DSH。

### 重新编译 helper

需要 Windows 自带的 .NET Framework 4.x C# 编译器和随包附带的 WebView2 SDK 文件：

```powershell
powershell -ExecutionPolicy Bypass -File native/build.ps1
```

### 开发用环境变量

| 变量 | 用途 |
|---|---|
| `DSH_WAITLESS_BIN` | 覆盖 helper 暂存目录 |
| `DSH_WAITLESS_PROFILE` | 覆盖抖音 WebView2 Profile 目录 |
| `DSH_WAITLESS_HELPER` | 指定 helper 可执行文件，测试时可用桩程序 |
| `DSH_WAITLESS_DEV_ANY_OWNER` | 仅测试：跳过 DSH 进程名校验 |
| `DSH_WAITLESS_DEV_OWNER` | 仅测试：跳过标题握手，直接指定 owner HWND |
| `DSH_WAITLESS_DEV_NO_WEBVIEW` | 仅测试：只显示 HUD，不创建 WebView2 |

生产启动不会设置任何 `DEV_*` 变量。

## 结构

| 文件 | 作用 |
|---|---|
| `index.js` | Host 路由 `/waitless/api/*`、请求校验、上报入口 |
| `native-panel.js` | helper 暂存、启动、stdin/stdout 协议、面板生命周期 |
| `client.js` | Client 状态桥、会话头部按钮、标题握手、等待舱调用 |
| `native/WaitlessDouyin.cs` | WebView2 窗口、HUD、导航白名单、暂停脚本 |
| `native/win-x64/` | 预编译 helper、WebView2 SDK DLL、微软许可文件 |
| `cordis.patch.yml` | Bundle 配置层，插入 `id: waitless` |
| `release/` | Windows 发布包所用的安装/卸载脚本与安装说明 |
