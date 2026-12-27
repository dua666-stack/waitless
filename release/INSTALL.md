# Waitless 0.2.4 安装与虚拟机测试说明

## 发布物

- `waitless-0.2.4.tgz`：DSH 插件包，不使用安装脚本时也可以在 DSH 插件管理界面里作为本地插件选择。
- `install.cmd` / `install.ps1`：自动安装到 DSH 的 desktop profile。
- `uninstall.cmd`：卸载插件。
- `README.md`：功能、行为与已知限制。

## 虚拟机环境要求

- Windows 10/11 x64。
- DSH Desktop，当前按 **0.2.2-rc.3** 验证。
- Microsoft Edge WebView2 Runtime。Windows 11 / 新版 Edge 一般已经安装；没有时安装：<https://developer.microsoft.com/microsoft-edge/webview2/>。
- 可访问互联网，用于首次安装时 pnpm 解析依赖，以及抖音扫码和播放。
- 显示缩放 100%～200%；当前在 150% 缩放下按 1.5 倍物理像素渲染。

## 安装步骤

1. 安装 DSH Desktop 后，先启动一次并完全退出。必须从系统托盘退出，确保没有 DeepSeekRuntime 进程。
2. 解压整个 zip。
3. 双击 `install.cmd`。
   - 如果提示找不到 DSH：打开 PowerShell，执行
     `powershell -ExecutionPolicy Bypass -File .install.ps1 -DshRoot "D:\dsh"`
     （把路径替换成包含 `DeepSeekRuntime.exe` 的目录）。
4. 安装脚本会：
   - 把 tarball 复制到 `%USERPROFILE%\.dsh\plugin-packages`；
   - 调用 DSH 自带 CLI：
     `<DSH 目录>\resources\runtime\cli\bin\dsh.cmd plugin --profile desktop add <tarball>`；
   - 备份旧的 `desktop\package.json`；
   - 把 `waitless` 写入 `dsh.profile.bundles`。
5. 启动 DSH。打开任意会话，会话头部点「边等边看」。
6. 第一次需在等待舱里的抖音页面扫码登录；登录态保存在 `%USERPROFILE%\.dsh\waitless\douyin-profile`。

安装脚本日志：`%USERPROFILE%\.dsh\waitless\logs\presetup.log`。

## 手动安装（安装脚本不可用时）

先完全退出 DSH，然后：

```powershell
$cli = "<DSH 目录>\resources\runtime\cli\bin\dsh.cmd"
& $cli plugin --profile desktop add "<解压目录>\waitless-0.2.4.tgz"
```

再用文本编辑器在 `%USERPROFILE%\.dsh\profiles\desktop\package.json` 的 `dsh.profile.bundles` 数组里加入 `"waitless"`，保存后启动 DSH。只安装依赖、不登记 bundle，插件不会被加载。

## 虚拟机测试清单

- [ ] 安装脚本成功；启动 DSH 后会话头部出现「边等边看」。
- [ ] 首次打开抖音，可以扫码登录，推荐流能播放。
- [ ] 150% 缩放下 HUD 与抖音页面文字、视频清晰，不再整体发糊。
- [ ] HUD 能显示聚焦会话标题、当前工具动作、todo 步骤和时间。
- [ ] 工作中 / 等你处理 / 已完成 / 执行失败 / 已取消 / 空闲 状态切换正确。
- [ ] 待处理时视频自动暂停；「回 DSH」能回到会话，DSH 窗口不会被藏到托盘。
- [ ] 刷新按钮正常；等待舱关闭后再次打开能保持原来的登录态和播放状态。
- [ ] 退出 DSH 后再次启动，登录态保留。
- [ ] `uninstall.cmd` 可卸载；重新安装可再次使用。

## 已知限制

- HUD 当前只聚焦一个最需要关注的会话，没有全部会话总览。
- 「回 DSH」只切回当前会话，不会自动跳到另一个待处理会话。
- 后台 job 状态尚未合并；回合结束但后台命令仍在运行时，HUD 可能提前显示已完成。
- 尚无提示音、系统通知、免打扰、自动进入、WebView2 崩溃自动恢复。
- 仅支持 Windows 桌面版 DSH；只接入了抖音。
- WebView2 仍使用 `--no-sandbox`（本地可信页面场景）。

## 卸载

先完全退出 DSH，再双击 `uninstall.cmd`。要同时删除抖音登录资料和插件缓存：

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall -RemoveData
```

## 发布校验

安装包内 `SHA256SUMS.txt` 包含 tarball 与安装脚本的 SHA-256；可在 PowerShell 中用 `Get-FileHash <文件> -Algorithm SHA256` 核对。
