# Third-party notices

## Microsoft Edge WebView2 SDK

`native/win-x64/Microsoft.Web.WebView2.Core.dll` and
`native/win-x64/WebView2Loader.dll` are redistributable files from the
Microsoft Edge WebView2 SDK (assembly version 1.0.4370.26). Their license and
redistribution notice ship next to them as `WebView2-LICENSE.txt` and
`WebView2-NOTICE.txt`.

## Design references

- [mby2006/dsh-douyin](https://github.com/mby2006/dsh-douyin) (MIT, package
  `dsh-douyin-webview`): reference for launching an owned Windows WebView2
  helper, persistent profile staging outside the workspace, DSH window title
  handshake, and start-up flags.
- [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness):
  DSH plugin, Slot, and session-status contracts.

The plugin does not bundle source from these projects. It includes the
Microsoft WebView2 runtime files only, as listed above.
