# WeFlow-Lite 1.2.1 启动故障诊断

2026-12-25 · Windows x64 · 仅限本机复测，未上传诊断文件

后续的普通启动、内置计时、Windows 便携版和微信 4.2.1.11 对照见[微信版本与启动复测](微信版本与启动复测.md)。

## 可以确认的结果

本机用提供的便携压缩包重新解压、核对文件，再用默认配置正常启动。主窗口能响应，页面显示「环境异常」，数据服务未就绪。相同时间段没有找到与 1.2.1 对应的 Windows 应用崩溃事件。此时助手还没发出会话或导出请求，也未到选择微信账号的步骤。重新输入集成凭据解决不了这一阶段的故障。

| 本地时间 / 条件 | 观察 |
| --- | --- |
| 隔离的首次启动 | 约 28.7 秒后启动握手失败，诊断号 `927324307257265`。重试后该握手通过，数据进程检查失败。 |
| 默认配置、原程序目录，09:50:57 启动 | 09:51:24 记录运行组件检查和启动握手完成，启动数据进程用时 3662.29 毫秒。 |
| 同一轮首个失败 | `startup_data_host_parent`，24.12 毫秒，`531034942779526`。 |
| 连带结果 | `startup_data_host_handshake`，99.31 毫秒，`531034942779526`。`startup_attempt` 总计 27137.23 毫秒，界面码 `871895616215737`。 |
| 后续状态 | `runtime_state` 持续报告 `unavailable`，窗口仍响应。 |

本机为 Windows 11 专业版 Insider Preview 26H2 26340.10280，微信 4.2.1.53，VC++ x64 14.50.35719。检查期间未发现与本次故障匹配的 Defender、Code Integrity 或 AppLocker 阻止记录。另一台电脑能用同版工具导出 276 条消息、24 张图片，微信版本 4.2.1.11，来自使用者反馈，尚无其 Windows 版本和对照日志。

**判断与未决项**　失败发生在原生数据进程初始化期间。公开界面将多种检查失败统一显示为「环境异常」。现有信息无法确认是哪一项底层检查，也不足以确认 Windows 预览版或微信版本差异是根因。未改动微信、系统防护、登录状态或运行组件，不建议凭此降级微信。

## 复测范围

- 输入包 `WeFlow-Lite-1.2.1-x64.zip`，349321913 字节。压缩测试通过，47 个文件逐一与提供的压缩包内容比对无差异。可执行文件版本 1.2.1.0，Windows 报告未签名。文件一致性只证明与提供的包相符，不能独立证明发行来源。
- ZIP 的 SHA-256 为 `804A0DA311D6FFB6019185EA84B378019B1D082F12E9108621A1E43B92393867`。
- EXE 的 SHA-256 为 `EC938E0DB22515D32EE0F54E211A3E4CC584352ABFDBB8AA69444DA807F4E2DA`。
- `resources/app.asar` 的 SHA-256 为 `ABD48251525FE46A4BF93B76D901C746F8221A6863014EC04A4FC14D7C1323C5`。
- 另取[上游 v1.2.1 标签](https://github.com/hicccc77/WeFlow/tree/v1.2.1)的干净代码，提交 `03c80780951826e8a1ab534b4dab5b21a4d5560a`。Node 24.24.0、pnpm 11.5.2 按锁文件安装，生成 7 个协议文件，605 项测试全部通过，三组类型检查及桌面编译通过，验证两个沙盒预加载入口。逐字节对照本地编译的 16 个输出文件，其中 15 个与便携包相同，含渲染入口、样式和预加载代码。`out/main/index.js` 不同，未据此推断原因。没有用自行编译文件替换发行包内容。
- 对照版本 1.6.0 两次留下事件 1000，`alpha-data-host.exe` 在 `alpha_sqlcipher_readonly.dll` 中出现 `0xc0000409`。1.7.0 的既有日志是约 240 秒启动握手超时。1.4.1 未通过握手，1.5.0 观察约两分钟仍在启动。各版本的现象分开处理。可对照上游的 [1.2.1 握手报告](https://github.com/hicccc77/WeFlow/issues/1273)、[1.6.0 崩溃报告](https://github.com/hicccc77/WeFlow/issues/1314)与 [1.7.0 启动报告](https://github.com/hicccc77/WeFlow/issues/1340)。这些报告不能替代本机证据。

## 从源码追踪到的边界

| 公开代码 | 能确认的行为 |
| --- | --- |
| [运行组件启动](https://github.com/hicccc77/WeFlow/blob/v1.2.1/apps/desktop/src/main/lite-runtime-service.ts#L267-L295) 与 [启动阶段](https://github.com/hicccc77/WeFlow/blob/v1.2.1/apps/desktop/src/main/startup-diagnostics.ts#L5-L15) | 运行组件检查、启动握手、数据进程初始化和引擎就绪分开记录。 |
| [引擎客户端](https://github.com/hicccc77/WeFlow/blob/v1.2.1/apps/desktop/src/main/engine-client.ts#L262-L389) 与 [主进程](https://github.com/hicccc77/WeFlow/blob/v1.2.1/apps/desktop/src/main/index.ts#L1081-L1092) | 引擎就绪后才有可供集成中心使用的数据服务。 |
| [错误组件](https://github.com/hicccc77/WeFlow/blob/v1.2.1/apps/desktop/src/renderer/src/components/OnboardingWizard.tsx#L264-L269) 与 [诊断测试](https://github.com/hicccc77/WeFlow/blob/v1.2.1/apps/desktop/src/renderer/src/diagnostics.test.ts#L31-L48) | 多种安全检查失败共用相同提示，界面未披露内部原因。 |
| [集成适配层](https://github.com/hicccc77/WeFlow/blob/v1.2.1/apps/desktop/src/main/integration-engine.ts#L31-L34) 与 [本地服务](https://github.com/hicccc77/WeFlow/blob/v1.2.1/apps/desktop/src/main/integration-service.ts#L174-L284) | 公开代码转交请求和整理返回值。实际数据读取、解析、解码及原生导出由 Engine / DataHost 执行。对应实现未包含在本次取得的公开代码中。 |
| [授权设置](https://github.com/hicccc77/WeFlow/blob/v1.2.1/apps/desktop/src/renderer/src/features/integration/IntegrationPage.tsx) | 本机应用需要得到会话范围和操作权限。助手使用「会话列表」和「后台聊天导出」。授权与运行组件启动是两个阶段。 |

对未改动源码单独执行 `npm run dev`，启动脚本返回 1，明确要求安装经过验证的 Lite 运行组件。可参见[原版构建启动脚本](https://github.com/hicccc77/WeFlow/blob/v1.2.1/tools/lite-desktop.mjs)。独立编译通过只覆盖公开代码。仅修改 React 界面、重装助手或更换授权信息，均不能修复此次原生启动失败。助手保留原包的正常启动入口，提供无须凭据的端口和启动状态检查，本地导入可以独立运行。

## REA 证据与覆盖范围

采用 reverse-engineer-anything 7.2.0 做发行包结构核对，以下为本地证据索引。源码行号和 Windows 运行记录分别核对，未把静态扫描结果当作实际执行证明。

| 证据 | 覆盖与限制 |
| --- | --- |
| `ev_de35f836ba3b357f175976bfe043c33cb39be21a3b23e9526c8c26ae9d8dc019` | 1.2.1 ASAR 文件清单。 |
| `ev_aeb40d0bde6c979e3853c0d42594e5dd908bab186946657e63bf9134ed51cf23` | `package.json`、`out/main/index.js`、`out/preload/index.js`，1091 项未选。73 条 IPC 操作中 71 条发送、2 条监听，静态扫描未能成对确认主进程处理器。可见 get-backend-status、retry-backend、integration:status、integration:configure 等接口。 |
| `ev_5bfea06c4c3da1fe96b2b9dfee749db4f37353229c67f4cae6344a31f7178b13` | `out/renderer/assets/index-rm9CowF7.js` 和 `out/main/chunks/diagnostic-state-sPc3S2Zi.js`，1092 项未选。两个文件语法扫描完成，存在分析限制，未证明运行语义。 |
| `ev_06ee0eac2434aa2a56f8ece096c7d9b92fd118022e93013bbef62dc66a4496bc` | 1.6.0 公开界面结构对照，73 条动态 IPC 记录，不能推导 1.2.1 的原生实现。 |

## 可直接提交给上游的脱敏报告

> Windows 11 Insider Preview 26340.10280 x64，微信 4.2.1.53，WeFlow-Lite 1.2.1 x64 便携版。重新解压，以普通用户直接打开 WeFlow-Lite.exe，无须连接其他软件即可重现。窗口能响应，约 27 秒后显示「环境异常」。运行组件检查、启动握手、数据进程启动均通过。首个失败为 startup_data_host_parent，24.12 ms，531034942779526，随后 startup_data_host_handshake 失败，启动诊断号 871895616215737。未进入账号选择。换独立配置和默认配置均有此现象。该时间段没有对应的 Application Error 事件。请协助确认此版本支持的系统构建范围、这两个诊断号对应的处理建议，以及是否已有修复版本。

这份摘要没有附带聊天、账号、路径、令牌或进程转储。尚未向上游发送。
