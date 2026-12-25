# 微信聊天归档 · 内嵌 WeFlow-Lite 源码版

Windows x64。准备 Node.js 24、pnpm 11、带 py 启动器的 Python 3.12 及 Windows 中文 OCR。双击「启动.cmd」，按 1 运行仓库中的 Electron 桌面源码。首次运行需要联网下载依赖及官方运行组件。按 2 可直接处理已有 ChatLab JSON。

在导出中心选群，选择 ChatLab JSON，勾选图片和语音。保持导出任务窗口打开，收到任务完成通知后会逐个调用 picker.py、archive.py 生成本地归档。可以在消息 JSON 旁的「原文件名-聊天归档」查看 index.html 和信息清单.html。保留配套的 media-manifest.json 和媒体目录。

Whisper 在本机转写普通话，OCR 读取图片。工具会尝试读取消息里的微信公众号公开文章。私人导出和归档请放在仓库外。

## 源码与许可

weflow/ 包含 [hicccc77/WeFlow v1.2.1](https://github.com/hicccc77/WeFlow/tree/03c80780951826e8a1ab534b4dab5b21a4d5560a) 桌面源码、协议、构建工具和原作者说明。修改了主进程导出完成处理，增加归档桥接、Windows 启动与本地分析。该改编按 [CC BY-NC-SA 4.0](weflow/LICENSE) 发布，限非商业使用，保留署名并以相同方式共享。

底层私有运行组件由上游单独发行。prepare-weflow.ps1 使用本机缓存或下载固定版本的官方压缩包，核对 SHA-256 后仅提取 runtime-payload。该目录和构建产物由 Git 忽略。组件可用性取决于上游发布及其运行验证。第三方依赖各自遵循其原始许可。
