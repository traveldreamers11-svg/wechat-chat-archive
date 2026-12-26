# 聊天导出助手 1.2.0

**在微信 4.2.1.11 的电脑上继续开发**　先看[开发交接和真机验证步骤](docs/微信4.2.1.11开发交接.md)。请先保留已验证可用的微信和 WeFlow-Lite 1.2.1，记录版本后再开始测试。仓库包含源码和构建脚本，Windows 程序由本机构建生成。

本机选择会话、按时间导出聊天记录和图片。Windows 界面采用 Electron、React、TypeScript，复用 WeFlow-Lite v1.2.1 的公开源码。原项目的归档和信息提取由内置 Python 后台程序运行。使用打包好的助手无需另装 Python、Node.js 或 WeFlow 1.7.0。

**已知故障**　Windows 11 26340.10280 上，WeFlow-Lite 1.2.1 在微信 4.2.1.53 运行时启动失败。微信随后自动更新到 4.2.1.57，该版本在微信退出与运行两种状态下均复现相同故障。助手可以打开、核对原包和显示失败阶段，尚未在这台机器上列出真实会话。详见[版本对照与启动复测](docs/微信版本与启动复测.md)。另一台微信 4.2.1.11 电脑曾用原版导出成功，新助手仍需真机验证。

![选择会话、时间范围和图片附件的界面示例，使用合成数据](docs/session-selection.png)

## 读取本机微信并导出

1. 首次从源码运行，请先按下方 Windows 构建步骤准备依赖。双击 `启动.cmd` 可构建并启动助手。构建完成后也可以直接打开 `dist/1.2.0/聊天导出助手-便携版.exe`。需要安装时使用同目录的 `聊天导出助手-安装版.exe`。两个版本均未签名，首次解包需要几秒钟。
2. 保持微信处于登录状态，点默认页面的「读取微信会话」。助手检查本机服务和最近一次启动结果。若 1.2.1 便携版未运行，可从这里打开。若文件缺少或不同，可在退出 WeFlow 后选择自己的 `WeFlow-Lite-1.2.1-x64.zip` 恢复。
3. 等 WeFlow 运行正常，选择账号，在「数据集成中心」开启本机服务，创建应用，指定要导出的会话、时间，允许「会话列表」和「后台聊天导出」。
4. 在助手中核对端口，点「检测连接」。识别到 WeFlow 的授权提示后，输入该应用的凭据，点「加载会话」。无需提供微信密码，也无需手工搬运聊天内容。
5. 搜索并勾选单聊或群聊，选择日期范围和格式。「图片」默认开启。要整理招聘、需求或简历线索，选择可搜索网页并在「高级设置」开启「生成信息清单」。
6. 选好保存目录，点「开始导出」。完成页按实际落盘的常见图片扩展名统计文件，可能包括表情等图片附件，数量可与图片消息条数不同。点「打开文件夹」，保留网页与附件的相对位置。

## 检测与修复范围

- 「检测连接」只访问指定的 `127.0.0.1` 端口，默认 `17870`。先测试端口，再在可达时无凭据请求 `GET /v1/capabilities` 检查 WeFlow 的 HTTP 401 授权提示。该提示用于排除端口配错，不能独立证明服务身份。请确认端口来自自己的 WeFlow。凭据只用于当前连接，断开或退出时释放，不写入诊断文件。
- 若界面显示「数据服务未能启动」或「上次启动失败」，展开「最近的启动记录」看首个失败步骤。「保存诊断摘要」只写入选定的新文件，包含系统和程序版本、文件比对、阶段、用时和诊断号，排除原始日志、路径、账号、消息和凭据。
- Windows 的启动按钮只使用 `%LOCALAPPDATA%\WeFlowArchive\WeFlow-1.2.1\WeFlow-Lite.exe`。核对的是该指定位置的 47 个原包文件，其他目录的运行副本单独显示进程版本。恢复前验证固定 ZIP 和各文件摘要，通过后保留旧程序目录作备份。恢复不变更微信、用户资料或系统防护，无法修复原版组件内部的兼容性故障。
- 助手依赖可工作的授权服务才能直接从微信读取。原生数据引擎未在上游公开仓库中提供。归档、图片整理和信息提取均可在本机独立处理。

## 两台电脑的版本对照

成功机上可单独运行 `dist/1.2.0/VersionCheck/WeChat-VersionCheck.exe`。这个小工具是可选的，使用 Windows 自带的 .NET Framework，以初始 Windows 26340.10280 和微信 4.2.1.53 的实测摘要为固定参照。保持要对照的微信和 WeFlow-Lite 正常打开，它会核对 Windows 内部版本、微信主程序与主模块的版本、字节数和 SHA-256，并把实际运行的 WeFlow 目录与本机提供的 1.2.1 原包清单逐项比较。若运行多个版本，请在只打开目标版本时检测。

报告不会自动上传。点「保存对照报告」才能写入新的 TXT 文件。工具不读取聊天、账号或个人日志，不更改安装状态。对照信息只能说明版本与文件是否不同。详细复现场景见[启动复测](docs/微信版本与启动复测.md)。单独构建可运行 `.\tools\version-compare\build.ps1 -Verify`。

## 导出选项

| 来源 | 可选格式和范围 |
| --- | --- |
| 本机微信 | 依据 WeFlow 授权范围和服务提供的格式，含 ChatLab、原版 HTML、SQL、WeClone 等。可搜索网页和 CSV 先由服务导出 ChatLab，再在本地转换。 |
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
