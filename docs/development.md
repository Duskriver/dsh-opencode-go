# 开发与维护

## 开发与验证

本地开发和发布使用 [`.nvmrc`](../.nvmrc) 指定的 Node.js 26.15.1。在仓库根目录运行 `nvm install` 即可安装并切换版本。CI 在 Node.js 24.22.3 和 26.15.1 上验证构建、测试和插件安装。宿主代码以 Node.js 24 为编译目标，使用 `@types/node` 24.x。

开发依赖锁定 DSH `0.3.0-rc.4` 和 Cordis `4.2.1`。CI 分别在 DSH `0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.4`、`0.4.0-alpha.1`、`0.4.0-alpha.2`、`0.4.0-rc.2` 和 `0.4.1-alpha.1` 上安装并验证打包产物。插件要求 Node.js `^24.22.3 || >=26.13.1`。

DSH 兼容范围按次版本维护。当前支持 0.3.x（从 0.3.0-rc.1 起）和 0.4.x（从 0.4.0-alpha.1 起）。宿主检查 `engines.dsh` 时包含预发布版，npm 的 peer 范围则需要显式覆盖相同主、次、补丁版本的预发布版。例如 `~0.4.1-alpha.1` 覆盖后续 0.4.1 预发布版，不覆盖 0.4.2 的预发布版。CI 从每个宿主的依赖声明读取 Cordis、Loader 和 Schemastery 的版本范围。新增预发布版本时需检查 DSH 和 Cordis 相关 peer 范围，再补充 CI 验证。升级到 0.5 系列前应先验证接口，再同步调整 `engines.dsh`、DSH 的 `peerDependencies` 和客户端版本说明。

类型检查、声明生成和源码检查均使用 TypeScript 7。`rolldown-plugin-dts` 通过 `tsgo` 生成声明，Rolldown 分别打包宿主和客户端的两个入口。`npm run check:types` 检查这两个入口的公开类型，`npm run check:hygiene` 通过 `typescript/sync` 和 `typescript/ast` 检查源码。

```sh
npm ci --strict-peer-deps
npm run verify:built
```

`npm ci` 会自动生成 `lib/`，Git 忽略这个目录。`npm run verify:built` 复用刚生成的构建，执行类型检查、代码分层和双语词条等一致性检查、全量测试、插件加载验证和打包文件清单检查。修改源码后运行 `npm run verify` 会先重新构建。

根目录只保留已发布版本的离线安装包，普通开发提交和 PR 不再逐次刷新 `.tgz`。仅在准备发版提交 / 打 release tag 时，运行以下命令更新并核对根目录 `.tgz`：

```sh
npm run pack:release
npm run check:pack:release
```

`check:pack:release` 会重新构建，核对安装包内的文件清单，并逐字节比对根目录离线包与当前构建产物。

## 合并后复用验证结果

PR 和手动触发的 Verify 都会运行完整测试矩阵和安装检查。PR 通过时，`verify-complete` 的步骤名会记录 PR 编号和实际测试的临时合并提交。

推送到 `main` 后，Verify 会查找引入该提交的已合并 PR，核对最近一次对应的 Verify 运行、成功的汇总步骤、临时合并提交的两个父提交，以及它和主线提交的 Git 文件树。全部匹配时，主线跳过重复的矩阵和安装检查，在汇总中链接到原始运行。主线仍为该提交生成独立的 Verify 记录，供 Publish 校验。

直接推送、缺少记录、文件树变化或 GitHub API 查询失败都会触发全量验证。需要主动重新验证时，可运行 `gh workflow run verify.yml --ref main`。手动运行不会替代 Publish 要求的主线推送记录。

## 发布

1. 同步更新 `package.json`、`package-lock.json`、`src/client/build-info.ts` 和中英文 README 中的版本号及安装包路径。已发布的版本请保留原有内容，使用新版本号打包。
2. 在发版提交上运行 `npm run pack:release`、`npm run check:pack:release` 和 `npm run verify:built`，提交版本号变更与新版离线包。通过 PR 合入 `main`，等待该提交的 Verify 全部通过。普通开发 PR 仅在临时目录打包验证，当 PR 变更版本号或根目录 `.tgz` 时 Verify 会自动执行 `--verify-tracked`，发布流水线也会再次校验根目录离线包与当前构建逐字节一致。
3. 在该提交上创建与版本一致的 `vX.Y.Z` 标签。先将同一份 `.tgz` 上传到 GitHub Release 草稿，再发布正式版本。Publish 会核对附件摘要和该提交在 `main` 上的 Verify 结果，然后将已验证的离线包发布到 npm。
4. 如需重试，可重新运行 Publish，或执行 `gh workflow run publish.yml --ref vX.Y.Z`。已发布的版本仅在 npm 上的文件摘要一致时跳过。分支、预发布版本和缺少安装包的 Release 均无法发布。

## 架构设计与工作原理

<p align="center">
  <img src="../assets/readme/architecture.svg" width="100%" alt="dsh-opencode-go 架构与出词前无感容灾流程图">
</p>

宿主和浏览器通过 DSH Typert RPC 通信。Web 用 `followSession` 订阅会话账号和切换提示，DSH Go 在宿主内监听同一份状态。目录和实时额度各有一份共享缓存。详见[会话和额度同步](state-sync.md)。

**直接集成适配器的项目**可将原有的账号回调迁入 `OpencodeGoAdapterOptions.accountRouter`。路由器共用一个 `GoAccountHealth` 实例，在 `settle(event)` 中读取账号和可选的 `event.notice`。只用默认路由时可省略 `accountRouter`。模型目录的状态字段和网关探测结果都在返回值顶层。

```text
src/
├── index.ts              宿主插件入口，装配服务和适配器
├── host/
│   ├── accounts/         账号命令、会话绑定、凭据健康状态和负载均衡
│   ├── llm/              目录、推理参数、图片、容灾、传输、消息转换和历史回放
│   ├── dsh-go/           DSH Go 手机端控制台和用量面板
│   ├── config.ts         宿主设置与校验
│   ├── migrations.ts     旧配置清理和网关地址迁移
│   ├── route-sync.ts     凭据探测和模型路由热更新
│   ├── usage.ts          实时额度
│   ├── analytics.ts      历史用量读取与聚合
│   ├── transport.ts      代理、响应体读取和错误诊断
│   └── redaction.ts      凭据和网址脱敏
├── shared/               跨端契约、设置范围、额度消耗倍率、格式化
└── client/
    ├── index.ts          浏览器入口，注册设置页与宿主界面组件
    ├── remotes.ts        挂载远程服务、校验响应和订阅会话
    ├── pages/            控制台导航、概览、用量和关于页面
    ├── settings/         控制台和设置页共用的账号、模型、外观及高级设置
    ├── models/           模型目录缓存
    ├── usage/            实时额度缓存、用量胶囊、侧边栏额度卡和历史看板
    ├── i18n/             中英文文案
    ├── theme/            宿主主题订阅与配色
    └── format.ts         日期和数值格式化
```

### 为什么需要 `x-opencode-session`？

OpenCode Go 网关支持基于会话粘性的 Prompt Cache 复用。插件会将 DSH 对话 ID 规范化为稳定的 `x-opencode-session` 请求头：常见可打印 ASCII ID **原样透传**，仅当包含非常规字符或命中保留前缀时做 `sha256 + base64url` 单向散列（两种形式均不含对话正文），便于网关复用提示缓存。实际命中率与首字延迟取决于网关和模型。

## 推理协议和 WebSocket 增量传输

排查延迟时，在启动 DSH 前设置环境变量 `DSH_GO_TIMING=1`，查看宿主日志中的 `llm-opencode-go timing`。每次账号尝试记录模型、传输方式、连接复用、结果和各阶段相对起点的毫秒数。握手耗时为 `open - connect`，等待首帧为 `frame - wsSend`，HTTP 等待响应头为 `headers - httpSend`，首字为 `text`。未经过的阶段不记录。默认关闭，不记录请求正文、会话 ID、凭据或响应内容。明确的推理服务过载不会触发插件切号或 HTTP 重发。

| 诊断字段 | 如何解读 |
| --- | --- |
| `api`、`configuredTransport`、`actualTransport` | 目录协议、配置偏好、最后实际使用的协议。准备阶段失败时为 `unsent`。原有 `transport` 保留完整路径，包括 `websocket→http`。 |
| `transportReason` | `configured` 按配置选择，`model-protocol` 模型协议要求 HTTP，`no-stable-session` 无稳定会话或辅助请求，`custom-endpoint` 非官方端点，`request-compatibility` Chat 请求参数无法等价映射到 Responses，`ws-fallback` 本轮回退，`circuit-open` 命中短熔断。 |
| `proxyConfigured` | 仅表示插件是否显式配置代理。留空沿用宿主网络设置，不能据此判断流量一定直连。插件不会主动读取 Windows 系统代理。 |
| `phase`、`networkCode` | 最后观察到的阶段和可识别的 HTTP 网络错误码。阶段包括准备 `prepare`、连接 `connect`、WebSocket 写入前 `send`、等待帧 `wait-frame`、等待 HTTP 响应头 `wait-headers`、接收响应 `stream`。只记录已知网络错误码。多个地址同码时保留该码，仅当所有路径均明确建连失败时才标记为连接阶段。普通 `ETIMEDOUT` 需要 `syscall=connect` 才能判定为建连超时。 |
| `httpStatus` | 最后一次 HTTP 请求的状态码，未收到响应头时省略。WebSocket 握手不计入。 |
| `responseLifecycle`、`outputStarted`、`positiveUsage` | 是否观察到 Responses 的 created、queued 或 in_progress 事件，是否已进入输出阶段，是否观察到正用量块或错误响应中的正用量信号。这些信号不能单独证明计费。 |
| `accountAttempt`、`httpAttempts`、`wsSendAttempts` | 单次适配器调用中的账号尝试序号（从 1 开始），以及该账号尝试内调用 fetch 和 WebSocket 写入的次数。握手不算写入，宿主重新调用适配器时重新计数。 |
| `ms.total`、`outcome` | 本次账号尝试耗时（毫秒）及结果，不含宿主重试间隔。`ms` 中各时间点取阶段首次出现的偏移量，跨多次发送时不能据此计算最后一次发送的耗时。 |

例如，`phase=connect` 且 `networkCode=UND_ERR_CONNECT_TIMEOUT` 表示连接建立超时，可先检查网关和代理连通性。`phase=wait-headers` 只表示 fetch 已开始且尚未收到响应头，无法判断 POST 是否送达。诊断开关不改变重试决策。

排查大请求时，`wsIncremental` 和 `wsFrameBytes` 分别表示 SDK 最后生成的 WebSocket 消息是否使用增量续接及其字节数。`wsSentBytes` 累计本次账号尝试中成功提交给 WebSocket 的字节数，包括重试，跳过发送的消息不计入。`httpBytes` 是最后一次交给 fetch 的请求体字节数。收到网关关闭码时记录 `wsCloseCode`；`wsFrames` 和 `wsLastEvent` 分别记录收到帧数与最后协议事件类型名；发生同协议全量自愈、单次 HTTP 回退或命中网关短熔断时记录 `wsFallback`、`wsFullRetry` 与 `wsCircuitOpen`。这些字段不含正文或凭据，字节数不含协议开销，无法证明服务端已收到请求。

本预览版锁定 `@opencode/ai@0.0.0-dev-1608`。插件从 Go 的 `/models` 读取协议、能力、价格、倍率和上下文上限。推理采用 Chat Completions、Responses、Anthropic Messages、Google Generate Content 或 Google Interactions。旧对话保留可读内容和可恢复的签名，无法恢复的私有字段会被忽略。已下线渠道的历史会话不会自动切换到付费 Go 请求。

在桌面端 **高级设置 → 传输协议** 选择后点击 **保存**。选择 **放弃** 可撤销未保存的更改。DSH Go 原生设置使用同一项 `transport`。新安装和未设置此项的旧配置默认使用 `websocket`。已保存的 `http` 选择会保留。

| 设置值 | 请求行为 |
| --- | --- |
| `websocket`（默认） | 对有稳定会话 ID、使用官方 Go 端点的原生 Responses（含 `compatible-responses`）模型，以及官方 Go 网关且请求参数可由 Responses 等价表达的 Chat Completions 模型优先使用 WebSocket。Chat Completions 通过 Responses 帧增量续接，HTTP 路径与回退仍使用原生 Chat Completions。Messages、Gemini、自定义网关、不兼容的 Chat 参数（如 `stop`、输出预算低于 16、无法等价表达的思考预算或关闭思考语义）和无稳定会话 ID 的请求直接使用原生 HTTP。依赖 HTTP 拦截的第三方插件可手动选择 `http`。 |
| `http` | 始终按目录声明的原生协议使用 HTTP SSE，每轮发送完整上下文。 |

官方 Go 推理端点的 SSE 使用 HTTP/1.1，避免部分 Node 版本协商 HTTP/2 后出现的流重置（#220）。模型目录和额度查询沿用原连接策略。自定义网关保留运行时的协议选择。

插件将 SDK 判定可重试的 HTTP 网络故障交给 DSH 处理，不在插件内重复发送推理请求。收到有效输出前断线归为 `TRANSPORT`，产生文本、推理内容或工具调用后断流归为 `STREAM_CLOSED`，可在高级设置关闭流中断重试。证书校验失败和明确标记为送达不确定的请求默认不重试。

标准模式采用 OpenCode 的常规退避参数，默认最多重试 10 次，从 2 秒开始按指数增长，随机浮动 20%。DSH 对所有可重试错误共用同一上限，默认最多等待 10 秒。若上游指定的 `Retry-After` 超出上限，DSH 会停止重试。需要等待更长时间时，可调高高级设置中的最大重试间隔。设置最大重试次数为 0 可关闭标准模式重试。

WebSocket 使用 Responses 帧和 `store: false`。SDK 检查上下文前缀，匹配时用 `previous_response_id` 续接。编辑或压缩历史后，前缀不再匹配时会发送完整上下文。Chat Completions 模型经官方 Go 网关使用 Responses WebSocket 时保留原生模型 ID、provider 与端点，实际执行协议为 Responses；回退到 Chat HTTP 后按 Chat Completions 重新转换历史，只保留跨协议兼容的公开文本、reasoning 与工具历史，不携带不兼容的私有重放字段。连接按会话、账号及凭据版本、模型、端点和代理隔离。握手上限为 15 秒，空闲或深度思考期间每 25 秒发送 WebSocket PING 保活并主动清理无响应的空闲死连接；使用满 45 分钟后在下次请求时轮换，空闲 10 分钟后释放。切换会话账号时会排空在途请求后再关闭旧连接，不中断正在生成的回复。HTTP、HTTPS 和 SOCKS5 代理与 HTTP 请求共用配置，代理失败不会改为直连。

当增量续接点失效（如 `previous_response_not_found`）且无输出或用量证据时，插件优先在 WebSocket 同协议内执行一次全量重放以保留前缀缓存；对于 Chat Completions 模型在 Responses WebSocket 上收到明确的 `[invalid_value] Invalid value for 'messages[n].content'` 协议转换拒绝且无输出、执行证据与送达风险时，插件不进行无意义的 WS 全量重试，也不触发熔断，而是单次回退到原生 Chat HTTP 并从原始历史重新准备上下文；下一次独立请求仍按正常策略尝试 WebSocket。同一跨协议路径收到与检查点、历史无关的独立参数校验错误（如 `temperature`）且无输出或执行证据时，插件直接返回参数错误，不进行 WS 全量重试、HTTP 回退或熔断；与历史或检查点关联的字段仍沿用保守的检查点恢复策略。若握手失败或网关返回全局不支持错误（`websocket_not_supported`、`unsupported_transport`、`unsupported_protocol`），插件会回退到模型原生 HTTP 协议并触发 2 分钟的网关级短熔断（配置/代理变更或冷却结束后自动恢复）；但 Chat Completions 模型跨协议 WS 的 `unsupported_protocol` 仅回退当前请求到原生 Chat HTTP 且不触发网关熔断，下层全局错误与原生 Responses 路径仍按原规则熔断；若触发单轮容量或瞬时限制（`1009`、单帧超过 32 MiB、`first_frame_timeout`、`websocket_connection_limit_reached`、`unsupported_model` 或并发请求冲突），仅当前回合安全回退到 HTTP 而不熔断整个网关。`response.created` 之后若收到无输出与用量证据的错误帧（如 503/400）会透出网关真实错误；模型已开始输出后断连则报 `STREAM_CLOSED` 并附关闭码（默认开启自动重试，亦可在高级设置中关闭改为手动续写）；输出后收到的确定性拒绝（如 401/402 凭据或额度错误、内容拦截等）会直接透出原错误码，且不触发换号或重试。仅在没有输出、工具调用和正用量时才允许换号。发送后状态不明时，插件停止自动重放，请先核对本轮是否已执行。取消请求会关闭相应连接。

插件在 SDK 计算增量后按 UTF-8 检查单条消息。超过 32 MiB 时，插件跳过本次 WebSocket 写入，改用 HTTP 发送完整上下文。实测 Go 的 WebSocket 网关还对同一连接的累计会话上下文设置了 32 MiB 上限，即使本轮只追加少量文字也可能超限。如果在收到任何响应之前，网关以 `1009` 关闭连接，插件会回退 HTTP 一次。收到响应后再断线不会自动重发。HTTP 回退不会建立 WebSocket 续接点，长会话后续仍可能需要全量上传。

插件保留历史图片。图片以 Base64 内嵌时，体积通常增加约三分之一。实测 Go 的 `deepseek-v4.1-flash` 每次请求最多接受 999 张图片，HTTP 网关报告请求体上限为 64 MiB。不同模型或网关的限制可能变化。遇到 HTTP 413 或图片数量超限时，请减少附件、缩小图片或压缩会话后重试。

运行 `npm test -- tests/host/websocket.spec.ts --reporter=verbose` 可在本地复现三轮传输对比。测试只统计模拟网关收到的 JSON 请求体字节数，不含传输头、TLS 或压缩开销。它不衡量真实网关的首字延迟，也不会消耗 Go 额度。

在本版测试中，初始用户消息为 16 KiB 的 ASCII 文本。HTTP SSE 三轮请求体依次为 16,618、16,820 和 17,022 字节。WebSocket 三轮依次为 16,629、283 和 283 字节。一次握手后复用两次，共两次增量上传，未发生回退或重复请求。

## 图片处理

WebSocket 和 HTTP 都会自动处理用户附件和工具返回的图片，旧会话也适用。插件保留 DSH 中的原附件和会话记录，仅调整模型收到的内容。

- **单图处理**采用 [OpenCode 的 Photon 编码策略](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/image/photon-normalize.ts)。宽高各不超过 2000 像素，单图 Base64 不超过 5 MiB。符合限制的大幅不透明 PNG 会尝试转成较小的 JPEG。超限时按比例缩放，透明图优先使用 PNG。压缩可能影响小字和细线。
- **历史图片预算**按顺序累计每次出现的内嵌图片。WebSocket 超过 25 MiB 时回落至 15 MiB 以内，HTTP 超过 50 MiB 时回落至 30 MiB 以内。预留空间用于文字、工具定义和协议字段。插件从最旧的图片开始用文字提示替换，回退到 HTTP 时从原历史按 HTTP 预算重新选择图片。模型无法直接看到已省略的图片，必要时可用工具重新读取或请用户重新提供。
- **超限恢复**仅在网关明确拒绝图片数量或请求体大小、尚无输出和正用量时缩减图片重试，最多四次。回退到 HTTP 后，本次请求的缩减重试继续走 HTTP。诊断日志中的 `imageRecoveries` 记录恢复次数。
- **限制复用**仅在协议、模型和端点相同时复用网关明确给出的整次请求图片数量上限。针对新增图片、单条消息或单轮对话的限制只用于本次重试。只有缩减后仍带图且重试成功，才会在当前会话的对应路由保存推测的数量限制和字节预算，会话压缩后清除。

## 模型额度消耗倍率

所有模型统一按 1,000 个输入、44,000 个缓存读取和 450 个输出 Token 估算典型单轮消耗。插件按 45,000 个输入上下文 Token 选择阶梯单价。缓存读取单价缺失或为零时，使用输入单价。

加权费用等于网关公布的 Go 基准月额度（`go.monthly_usage.go`）的 1/50,000 时，倍率为 `1.00×`（约对应满月 5 万轮）。插件再叠加当前生效的 `cost.multipliers`。例如，平时为 `0.30×` 的模型在双倍高峰时段显示 `0.60×`，并以警示色标出。切换账号不会改变倍率。

输入栏弹层显示官方 5 小时、每周和每月额度的使用百分比与重置时间。
