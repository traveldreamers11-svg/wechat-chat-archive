# 聊天导出助手 1.2.0 · 独立直读版

**独立直读、离线密钥、多账号分开、会话预览、本机头像与增量归档。** 主窗口只有「本机微信」和「已有文件」两个来源，WeFlow 服务连接、授权、端口检测与恢复入口已从界面、preload 和主进程移除。手动「读取微信会话」只读扫描当前 `Weixin.exe` 的 WCDB 密钥并解密 SQLCipher 4/WAL；读取后的会话列表、头像和最近 30 条预览以 Windows DPAPI 加密保存，重新打开直接显示，只有再次手动点「重新读取本机微信」才刷新，不会后台自动扫微信。每次成功读取还会把该账号的数据库密钥单独用 DPAPI 加密保存，之后微信退出、未登录或登录另一账号时，该账号标签显示「离线可用」，可直接解密本机数据库并增量导出文字和结构化记录；数据库盐值改变则离线密钥自动失效，需要重新登录读取。多个账号按账号标签分开显示、各自维护选中与导出目录；只有「仅预览缓存」账号不可导出。默认开启增量同步，每个账号独立维护同一个 SQLite 仓库及同一个可读文件。实现、REA 证据和真机结果见 [独立直读实现与验证](docs/独立直读实现与验证.md)。

Windows 界面采用 Electron、React、TypeScript，复用 WeFlow-Lite v1.2.1 的公开源码。数据库解密、密钥扫描、消息解析和图片解码在 `native_wechat/` 中独立实现，仅依赖 Python 标准库、Windows 自带 CNG 和 `zstandard`。原归档、OCR、语音与信息清单仍由 Python 后台运行。

**平台状态（本次提交）**　独立微信直读、DPAPI 读取缓存/离线密钥、Windows 进程取钥和真实微信真机验证目前只在 **Windows x64** 完成。`native_wechat/win_crypto.py`、`winmem.py`、`key_cache.py` 使用 Windows CNG、DPAPI 与 Win32 进程 API，macOS 尚不能直接读取微信或使用这些缓存。Mac 可用于检查 Electron/React 界面、已有文件转换和跨平台归档逻辑，或作为下一阶段 macOS 取钥适配的基础；不要将当前版本当作已支持 Mac 直读的发布版。

**真机结果**　2026-12-26：当前登录账号的 20/40 个数据库密钥通过校验，16,001 条主库消息全部可解析，85 个有消息会话可列出。界面实测 84/85 个会话有本地头像；首屏 10 行均渲染头像；点击会话显示最近 30 条预览。增量归档首轮写入 1,405 条，第二次同步回执为「累计 1,405 条消息 · 本次新增 0 条 · 更新 0 条 · 共 2 个文件」，同一 `index.html` 字节完全一致，目录始终只有 `index.html` 与 `wechat_archive.sqlite3`。图片 V2 解码器已用真实媒体验证，但微信进程未长期驻留图片密钥，且增量模式目前优先维护文字与占位附件；需要媒体附件时关闭「增量同步」使用完全导出。

![选择会话、时间范围和图片附件的界面示例，使用合成数据](docs/session-selection.png)

## 独立直读本机微信

1. 登录电脑微信并保持运行。首次从源码运行请先准备 Python 3.12 x64、`zstandard` 与构建脚本列出的依赖；若只是开发调试，先运行 `npm --prefix weflow run studio:build`，再按下方说明启动 `studio:start`。
2. 打开助手先读取 `%APPDATA%\ChatExportStudio\native-catalog\account-*.dpapi`（会话/预览/头像）及 `keys-*.dpapi`（数据库密钥，单独 DPAPI 加密），若有缓存立即显示。要更新时选择「本机微信」手动点「读取微信会话/重新读取本机微信」。助手先读微信 `%APPDATA%\Tencent\xwechat\config\51a1fffea11325a1e4104c6b3de47af7.ini` 的文件保存位置，再检查 Windows 已知「文档」目录（兼容 OneDrive 重定向）、`%USERPROFILE%\Documents\xwechat_files`、`%USERPROFILE%\xwechat_files`；`WECHAT_NATIVE_ROOT` 可指向 `xwechat_files` 或其父目录。确认账号目录下存在 `db_storage\message` 与 `db_storage\contact` 后，从 `Weixin.exe` 可读内存识别 WCDB 配置对象并用数据库首页 HMAC-SHA512 验证密钥；成功后仅写入通过验证的数据库密钥缓存。密钥从不出现在日志、目录缓存或导出目录。
3. 对已验证的数据库逐页校验 HMAC、解密 AES-256-CBC，并把当前 WAL 世代中到最后一个提交边界为止的页面叠加到快照。只处理临时副本；不打开微信原库写入，也不修改微信进程。首次保存离线密钥必须在当前微信中成功登录读取一次；之后该账号可离线导出。数据库重建（salt 改变）会使旧离线密钥自动失效，此时重新登录读取即可。
4. 点击会话会选中并弹出最近 30 条消息预览，可滚动查看发送人、时间和正文；预览只在本机，完整内容仍按所选格式导出。头像由解密后的 `head_image.head_image` 读取并转为内嵌 data URI，缺失时显示姓名首字。勾选单聊、群聊或公众号会话，选择格式；消息日期按本机时区处理，分组里的发送者前缀会被去除并按 `Name2Id` 还原姓名。
5. 图片消息会经 `message_resource.db` 的 `packed_info` 映射到本地 `.dat`，V1/V2 使用 AES-ECB + 尾部 XOR 解码。V2 图片 AES 密钥独立于数据库密钥；只有微信进程当前仍保留它时才可自动获取，否则图片以 `[图片]` 占位并报告未导出数量。

### 增量导出如何设置

1. 在「导出设置 → 写入方式」保持「增量同步」开启（新安装默认开启），选择保存位置。助手会在 `保存位置\微信增量归档\<账号标识>` 下为该账号创建并持续使用独立归档目录；另一个账号使用另一子目录，不会混在一个文件。
2. 选择单聊/群聊与格式后点「开始导出」。首轮把所选会话全部写入 `wechat_archive.sqlite3`，随后从累计仓库原位重写同一个可读输出，例如 `index.html`、`聊天记录.xlsx` 或 `聊天记录.json`。完成回执区分「本次新增」「更新」「累计」。
3. 以后再次打开助手、重新读取并导出相同或更多会话，只插入新消息、更新变化消息；不会新建时间目录，不会重复追加旧消息。增量模式忽略时间范围，始终补全所选会话历史；同一输出格式每次原位更新，不会生成副本。
4. 多账号：手动读取当前登录账号后，在上方账号标签间切换。「当前已解锁」和「离线可用」账号均可选并分别导出；「仅预览缓存」账号需要切到该微信登录并重新读取一次，成功后保存离线密钥，之后即使退出登录也可导出。每次导出只允许一个账号。
5. 需要一次性独立快照或尝试图片等附件时，关闭「增量同步」再导出。该模式保留原来的时间目录与附件流程。

增量仓库只有本机明文 SQLite，可由其他本机工具只读查询：`conversations` 存会话元数据，`messages` 以稳定消息键去重并保存正文/发送人/时间/链接，`sync_runs` 记录每次新增/更新/未变计数。不要把含私人内容的归档目录提交到仓库。

离线密钥缓存 `keys-<hash>.dpapi` 使用独立 DPAPI 熵和当前 Windows 用户保护；每次使用前对当前数据库首页重算 HMAC，盐值变化即拒绝使用。它等同于该账号聊天数据库的访问权，请保持 Windows 登录安全、锁屏和磁盘加密。离线模式支持文字、链接和结构化记录；图片、语音、视频等附件仍受各自密钥/解码能力限制。

## 两台电脑的版本对照

成功机上可单独运行 `dist/1.2.0/VersionCheck/WeChat-VersionCheck.exe`。这个小工具是可选的，使用 Windows 自带的 .NET Framework，以初始 Windows 26340.10280 和微信 4.2.1.53 的实测摘要为固定参照。保持要对照的微信和 WeFlow-Lite 正常打开，它会核对 Windows 内部版本、微信主程序与主模块的版本、字节数和 SHA-256，并把实际运行的 WeFlow 目录与本机提供的 1.2.1 原包清单逐项比较。若运行多个版本，请在只打开目标版本时检测。

报告不会自动上传。点「保存对照报告」才能写入新的 TXT 文件。工具不读取聊天、账号或个人日志，不更改安装状态。对照信息只能说明版本与文件是否不同。详细复现场景见[启动复测](docs/微信版本与启动复测.md)。单独构建可运行 `.\tools\version-compare\build.ps1 -Verify`。

## 导出选项

| 来源 | 可选格式和范围 |
| --- | --- |
| 本机微信（默认增量） | 维护固定 `微信增量归档` 目录中的累计 SQLite 仓库，并原位更新 HTML、Excel、TXT、JSON、CSV 或 Markdown 同一文件；文字与结构化消息，媒体先占位。 |
| 本机微信（关闭增量） | 每次新建时间目录的独立完全导出，可选 HTML、Excel、TXT、JSON、CSV、Markdown；媒体附件按当前可用能力处理。 |
| 已有 ChatLab JSON / JSONL 或兼容的消息 JSON | 可搜索 HTML、Excel、TXT、消息 JSON、CSV、Markdown，支持选择图片、语音、视频、表情和文件。 |
| 已有 UTF-8 TXT | 上述本地格式，仅处理文件中的文字。 |

已有文件可直接拖入，附件请保留配套媒体目录与清单。优先读取 `会话.json.media-manifest.json`、`会话.media-manifest.json`，再查找 `media-manifest.json`，也可从会话详情手动关联。缺失或无法匹配的附件会在处理结果中提示。未下载、已过期或来源未提供的图片无法凭占位文字恢复。

- 支持多会话、搜索、按类型筛选、按住 Shift 连选。「全选」只作用于当前筛选结果。Ctrl / ⌘ + O 选择文件，Ctrl / ⌘ + Enter 开始导出。
- 时间按本机时区计算，自定义日期包含起止当天。默认保存到文档目录下的「聊天导出」。任务在独立临时目录写入，完成后再移到新文件夹。同名结果自动编号，取消时清理本次临时文件。
- 原始消息文件、聊天内容、语音和图片均可能含有个人信息。归档文件没有额外加密，请选用自己有权限的设备和目录。导出记录仅显示本次运行最近 50 项。
- 在「高级设置」中按需开启语音转写、信息清单、图片 OCR 和公众号正文。离线检索和纯文字分类无需联网。首次本机语音转写会下载 faster-whisper small 模型，Windows 图片识别依赖系统语言包。开启公众号正文后会联网请求对应的微信公众号文章。信息清单使用关键词与规则，结果需结合原文复核。

## 代码和构建

`weflow/` 保留 [hicccc77/WeFlow v1.2.1](https://github.com/hicccc77/WeFlow/tree/v1.2.1) 的完整公开文件树。`apps/desktop/src/main/studio.ts` 是新主进程入口，`src/main/studio/` 处理任务与诊断，`src/preload/studio.ts` 限定窗口可用的操作，`src/renderer/src/features/export/studio/` 是新界面。`archive_worker.py` 通过标准输入输出管道连接 `archive.py`、`insights.py`、`viewer.html` 和 `ocr.ps1`。

原仓库的两个入口仍可使用。`.\启动.cmd --embedded` 调用 `embedded.cmd`，使用原有的内嵌桌面和导出完成后自动归档流程，另需 pnpm 11 及可用的上游组件。`.\启动.cmd --import` 打开旧的 ChatLab 文件选择器。详情见[交接说明](docs/微信4.2.1.11开发交接.md)。

原上游的 `npm run dev` 与 `npm run package` 依赖外部提供的运行组件。公开仓库未包含 Engine / DataHost 的完整实现。本项目使用单独的 `studio:*` 命令，未把私有组件或用户的便携 ZIP 打进程序和源码包。

### Windows x64

开发机需 Python 3.12 x64、`py` 启动器、含 npm 的 Node.js。用 PowerShell 在项目根目录运行。

```powershell
.\build-windows.ps1
```

脚本在 `.build` 内准备 Node 24.24.0、pnpm 11.5.2 和独立 Python 环境，使用上游锁文件。`-Verify` 会额外运行全套自动化检查，需有本机 Chrome，也可设置 `STUDIO_BROWSER=msedge`。若项目解压路径较长，脚本会在 `%LOCALAPPDATA%\ChatExportBuild\deps` 下使用项目独立的短依赖目录，避免 NSIS 找不到模板。首次构建或从旧脚本升级时请运行普通构建，准备好依赖及打包工具缓存后可用 `-Offline -Verify`。产物在 `dist/1.2.0` 和 `weflow/apps/desktop/release-studio`。如需仅调试新窗口，完成首次构建后运行 `npm --prefix weflow run studio:build` 和 `npm --prefix weflow run studio:start`。

### macOS 开发

在目标 Mac 上安装同架构的 Python 3.12 和 Node.js 24，运行 `bash build-macos.command`。脚本按当前架构生成 `dist/聊天导出助手-mac-arm64.zip` 或 `dist/聊天导出助手-mac-x64.zip`。`启动.command` 会优先打开已有应用。窗口保留原生控制区，使用 macOS 目录和 ⌘ 快捷键，隐藏 Windows 专用 OCR。可用 `bash build-macos.command --verify` 运行带 Chrome 的测试。

macOS 只完成兼容性设计、脚本语法和部分依赖可用性检查。仍需在 Mac 实机构建、试跑，正式分发前需考虑签名和公证。未验证 Mac 原生 WeFlow 实时会话服务。

## 记录与许可

- [验证报告](docs/验证报告.md) · [界面和插图](docs/界面资产.md) · [WeFlow 诊断](docs/WeFlow-1.2.1-诊断.md)
- 原项目为 [traveldreamers11-svg/wechat-chat-archive](https://github.com/traveldreamers11-svg/wechat-chat-archive)。WeFlow 及其改编部分依照 [CC BY-NC-SA 4.0](weflow/LICENSE) 保留署名、非商业使用及相同方式共享。详见[随程序附带的说明](weflow/apps/desktop/resources/studio/NOTICE.txt)。其他第三方库适用各自许可。
