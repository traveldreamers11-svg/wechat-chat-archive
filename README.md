# 微信聊天归档 · Windows x64

将 WeFlow-Lite 导出的 ChatLab JSON 转成可搜索的本地 HTML 归档。支持按发送人、时间和关键词筛选，显示图片和链接，用 faster-whisper 转写普通话语音，用 Windows OCR 识别海报，并按招聘、需求、简历及其他信息提取候选消息。

## 使用

1. 安装带 py 启动器的 Python 3.12，启用 Windows 中文 OCR。自行从 [WeFlow-Lite 项目](https://github.com/hicccc77/WeFlow)获取导出程序。微信会话读取和导出由该独立项目完成。
2. 双击「启动.cmd」。选 1 尝试启动本机约定目录下的 WeFlow-Lite 1.2.1 或打开下载页。已有导出文件可直接选 2。
3. 在 WeFlow 中选择 ChatLab JSON、图片和语音。保留 media-manifest.json 和媒体目录，选择消息 JSON。若提示选择附件清单，可手动指定。
4. 打开导出文件旁的「原文件名-聊天归档」目录。index.html 用于搜索，信息清单.html 用于分类复核。移动时请复制整个目录。

首次运行需联网下载依赖及语音模型。语音识别在本机完成，程序会尝试联网读取消息中的微信公众号文章。无法获取正文时仅依据消息内容分类。请在仓库外保存私人导出数据，使用前核对原消息和识别结果。

第三方项目分别适用各自许可，详见 [WeFlow](https://github.com/hicccc77/WeFlow) 和 [faster-whisper](https://github.com/SYSTRAN/faster-whisper)。
