<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/logo-dark.png">
    <img src="assets/readme/logo-light.png" alt="DSH-OCGO" width="480">
  </picture>
</p>

<h1 align="center">dsh-opencode-go</h1>

<p align="center">
  <a href="README.en.md">English</a> · <a href="#-核心特性">核心特性</a> · <a href="#-快速开始">快速开始</a> · <a href="#-侧边栏快捷控制台7-大子页面">控制台</a> · <a href="#️-架构设计与工作原理">架构</a> · <a href="#-常见问题-faq">常见问题</a> · <a href="#-开发与验证">开发与验证</a>
</p>

为 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 量身打造的 **OpenCode Go 专属接入、配额透视与多账号管理插件**。基于 Cordis 微内核架构，在提供完整模型协议转换的同时，补齐**会话内实时额度与模型价格系数、多账号出词前无感容灾、会话级 Prompt 缓存绑定、官方历史用量看板**与**一体化侧边栏控制台**。

> 下方实景截图展示默认 **DSH Native（深色）** 主题；可在「外观」中随时切换为 **OpenCode Go Classic** 暖纸/陶土风主题，两套主题均跟随宿主明暗模式。

![DSH 桌面端实景：左侧边栏 OpenCode Go 入口、左下角侧边栏额度卡与输入栏同心双环用量胶囊](assets/readme/dsh-desktop-overview.png)

---

## ✨ 核心特性

- 🧭 **侧边栏快捷控制台（7 大子页，opt-in）**：开启「侧边栏入口」后，DSH 侧边栏「插件市场」下方出现手绘 `go` 棋石图标入口，点击在主区打开一体化控制台（**概览 / 用量 / 账号 / 模型 / 外观 / 高级 / 关于**），提供 0 账号三步冷启动引导、概览内按账号预览额度与今日用量汇总，与设置页共享同一状态控制器；默认关闭，旧宿主自动回退。
- 🧮 **模型价格系数** 采用统一权重比较模型，叠加网关公布的日期和时段倍率。模型详情展示基础单价、阶梯价及峰谷提示。
- 📊 **5 种会话内用量胶囊 + 独立实景预览 + 双主题 Bento 预览**：在聊天输入区常驻配额指示器，支持 **徽章 / 同心嵌套双环 / 水位填充胶囊 / 双行微进度条 / 极简双环** 5 种形态与独立「显示边框」开关，外观页自带 Native / Classic 微缩 Bento 主题预览与上方独立实景预览条；支持休眠节能、视口防裁切、切号配额预览与一键切号。
- 🛡️ **平级账号池**。最多 20 个账号，每个账号独立启停。新会话和智能体按负载分配，已有会话优先保留原账号，尽量复用缓存。
- 💰 **官方历史用量看板** 按 UTC 日历日汇总今日、近 7 天、30 天或 90 天的请求数、Token、缓存命中率和花费。可按账号查看，并按模型比较输入、输出和缓存读写。
- **Go 实时模型目录** 支持能力识别、价格和倍率展示、批量启停、官方思考档位与容量展示。零价格模型保留「免费」标识。
- ⚡ **安全连通性测试、会话级 Prompt 缓存绑定与单一保存手势**：高级设置内置无密钥「测试连接」延迟探测、人类可读单位换算与单项恢复默认；稳定透传 `x-opencode-session` 路由头最大化命中上下文缓存；除「高级设置」外，所有开关、主题、胶囊样式、账号与模型调整**修改即生效**；「关于」页支持一键复制脱敏 Markdown 诊断摘要。

---

## 🚀 快速开始

仅支持 DSH `0.3.0-rc.1` 和 `0.3.0-rc.2`。升级前如使用 `usagePillStyle: plain`，请改为 `usagePillStyle: badge` 并设置 `usagePillBorder: false`。

### 1. 安装插件

> **0.7.0-alpha.1 预览版** 修复了新版 DSH 加载插件时的密钥校验接口错误，并更新了设置页、图片请求和子智能体会话处理。默认优先使用 WebSocket。握手失败或协议不支持时可回退到 HTTP SSE。发送后状态不明时会停止重试，避免重复计费。请使用本分支提供的安装包。

#### 使用本地安装包

1. 将仓库根目录的 [`dsh-opencode-go-0.7.0-alpha.1.tgz`](dsh-opencode-go-0.7.0-alpha.1.tgz) 保存到本地。
2. **图形界面安装**：打开 DSH（Web / Desktop）或 **DS Bot** → **插件 → 添加插件**（若已装旧版建议先移除，已保存的 API Key 与配置会保留），填入本地 `.tgz` 完整绝对路径，点击 **安装** → **立即启用**，随后**彻底重启客户端或 `dsh web`**。
3. 使用**命令行安装**时，按配置选择 Web 或 Headless 命令，并替换为本地安装包路径。
   ```sh
   dsh plugin --profile web add ./dsh-opencode-go-0.7.0-alpha.1.tgz

   dsh plugin --profile headless add ./dsh-opencode-go-0.7.0-alpha.1.tgz
   ```

![在 DSH 中安装插件](assets/readme/install-via-dsh.gif)

### 2. 首次配置

1. 重启后打开 **设置 → OpenCode Go**，确认版本为 `0.7.0-alpha.1`。
2. 在 **账号** 中点击 **添加账号**，填写名称与 OpenCode Go API Key。
3. *（可选）* 在 **概览** 中打开 **侧边栏入口**，即可在 DSH 左侧栏通过手绘 `go` 图标直达完整 7 子页控制台。
4. 在任意对话的模型选择器中选用 **DSH OpenCode Go** 下的模型，输入区下方即可看到实时用量胶囊。

**Headless 与旧配置升级**

每个账号都需要在 `accounts` 数组中声明，默认列表为空。仅设置顶层 `apiKeyEnv` 的用户，请按 [Headless 示例](examples/headless.patch.yml) 增加账号条目。所有账号共用一个账号池。省略 `enabled` 的条目默认启用，设置 `enabled: false` 可停用该账号。移除外部账号会保留其共享凭据。

## 📱 DSH Go 手机端（0.7.0-alpha.1）

原生面板需要支持完整 v2 组件的最新版 DSH Go。

- 输入框上方常驻一行 **`账号 5h xx% · 周 xx% · 月 xx%`**（账号名 + 三个额度窗口的已用百分比，默认开启；100% 等长数值时自动收紧分隔符以适配 24 字上限）；点按它打开原生控制台。额度条图标使用插件自己的透明单色包标记（原生次级图标观感）。
- **Go 控制台** 提供 **额度 / 账号池 / 模型** 三个页签。
  - **额度** 支持预览不同账号的三档用量，也可以在会话内手动指定账号。
  - **账号池** 支持添加、启停、重命名、替换 Key 和删除账号。
  - 在 **模型** 中点按单个模型切换可见性，或按筛选结果批量启用和停用。
- **「Go 用量」** 原生面板支持切换账号和时间范围，显示请求数、Tokens、缓存命中率、花费四张汇总卡片及按模型明细表。点击刷新可重新获取数据。
- 新增原生入口：输入框加号面板的 **「账号」「用量」**，会话右侧信息栏的 **「Go 账号」「Go 用量」**，以及对话插件页签 / 聊天页面板 / 插件详情页。
- 原生设置页保留 **「额度在输入框常驻显示」** 开关（默认开启）：关闭后只隐藏输入框上方额度条，控制台胶囊、加号面板和网页版用量胶囊都不受影响。
- 原生设置页做了简化：Web 专属的外观/胶囊风格等字段、以及已由原生控制台接管的账号池和模型可见性字段不再显示；连接、代理、超时等运行参数仍可在设置页修改。
- API Key 输入框是**明文**（DSH Go 视图没有密码框）：Key 只在提交时写入主机凭据服务，成功后立即清空、不回显、不写日志；建议在私密环境输入。若希望避开明文输入，可继续使用网页版设置。
- DSH Go 的**完整网页版**（或桌面 DSH）保持原有的全部能力：用量胶囊、侧栏额度卡、设置页、7 页控制台、外观/风格设置都不受影响。
- 需要 **本机引擎 + dsh-go bridge**；SSH / 中转主机暂时没有原生插槽，请从网页版入口使用。

安装（0.7.0-alpha.1）：下载 [`dsh-opencode-go-0.7.0-alpha.1.tgz`](dsh-opencode-go-0.7.0-alpha.1.tgz)，在 DSH Go 的 **插件 → 添加插件 → 本地路径** 中选择该文件安装并启用，按提示重启引擎即可。

> **单一保存手势**：只有 **高级设置**（网关地址、代理、超时、重试策略等）需要点击底部「保存」；其余开关、外观、模型可见性与容量改动均**即时生效**。

---

## 🧭 侧边栏快捷控制台（7 大子页面）

在 **设置 → OpenCode Go → 概览 → 侧边栏入口** 开启开关（`sidebarEntry`，默认关闭）后，DSH 侧边栏「插件市场」之后将注册带手绘 `go` 棋石图标的 **OpenCode Go** 入口（设置页左侧导航同样使用该图标），点击在主内容区以整页控制台展开：

<p align="center">
  <img src="assets/readme/dsh-sidebar-entry.png" alt="DSH 侧边栏中的 OpenCode Go 手绘 go 入口" width="240">
</p>

| 子页面 | 核心能力 |
| :--- | :--- |
| **概览** | UTC 今日请求、Tokens、缓存命中率和花费，按账号预览三档额度，查看账号池负载与 Go 服务状态 |
| **用量** | 工作区用量汇总和可排序的模型明细表，支持切换账号、时间范围和手动刷新 |
| **账号** | 管理账号池、启停账号、查看各账号三档额度和调度状态、替换凭据 |
| **模型** | 搜索筛选、一键「全部开启 / 全部关闭」、相对价格系数、网关价格明细及上下文窗口与最大输出上限 |
| **外观** | **DSH Native / OpenCode Go Classic** 实时预览切换、额度显示模式、独立实景预览条与 5 种输入栏胶囊形态 + 边框开关、侧边栏额度开关 |
| **高级** | Go 网关地址与传输协议、HTTP(S)/SOCKS5 代理、目录刷新、三类超时控制与重试策略（整页唯一需要「保存/放弃」的分区） |
| **关于** | 版本号、包名、最低宿主版本、侧边栏槽位状态、实时诊断状态（服务/历史/账号数/最近刷新）与 README、版本发布页链接 |

- **优雅兼容旧宿主**：未开启入口或宿主未声明 `sidebar.panellist` 槽位时，不注册侧边栏条目；设置页保留完整能力，输入栏胶囊点击「用量历史」时自动回退至内置用量历史弹窗。开启后关闭开关会先安全退出页面再注销槽位。

---

## 🧮 模型价格系数

所有模型统一按 1,000 个输入、44,000 个缓存读取和 450 个输出 Token 加权。插件按 45,000 个输入上下文 Token 选择阶梯单价。缓存读取单价缺失或为零时，使用输入单价。

加权费用等于网关公布的 Go 基准月额度（`go.monthly_usage.go`）的 1/50,000 时，系数为 `1.00×`。插件再叠加当前生效的 `cost.multipliers`。例如，平时为 `0.30×` 的模型在双倍高峰时段显示 `0.60×`，并以警示色标出。切换账号不会改变系数。

输入栏弹层显示官方 5 小时、每周和每月额度的使用百分比与重置时间。

---

## 📊 会话内额度胶囊与个性化外观

进入 **外观** 页签（控制台或设置页均可，全部即时生效）：

![外观设置：Native/Classic 双主题预览、5 种输入栏胶囊形态与边框开关](assets/readme/appearance-settings.png)

- **5 种输入栏额度样式 + 独立边框开关**：支持 **徽章（默认）**、**同心嵌套双环**、**水位填充胶囊**、**双行微进度条**、**极简双环** 5 种形态实时预览；独立的 **显示边框** 开关可自由搭配任意形态（开启带外框线与底色，关闭呈极简无边框透明风格）。
- **额度显示模式**。自动模式只在使用 DSH OpenCode Go 模型时展示。常驻模式在其他模型下也展示。关闭后，胶囊停止请求额度。可见时每分钟刷新，页面转入后台时暂停。侧栏和胶囊共享同一账号的读数。
- **会话账号同步**。手动切号、临时借号或容灾后重新绑定时，宿主会推送新的会话状态。即使关闭胶囊，侧栏也能继续跟随当前会话。连接恢复时会重新读取完整快照。
- **侧边栏独立额度卡片（默认停靠）**：左下角默认显示三档进度条卡片（收起为紧凑图标）；未配置 Key 时卡片和图标都提供「去配置账号」并直达「设置 → OpenCode Go」概览，不展示空进度条，配置完成后自动恢复额度。卡片标题旁的按钮可把看板浮出到 DSH 窗口内：按住标题栏空白处或标题即可直接拖动移动（支持方向键微调），拖动左右边缘可静默调节宽度（260–480px，高度始终跟随内容自适应），点击折叠按钮或双击标题栏可收起为单行精简悬浮胶囊。再点停靠按钮即可收回侧边栏；浮出时原位留空，位置、宽度与折叠状态仅保存在本机并在重载后恢复。窗口放不下浮窗时会自动停靠并保留状态，宿主未声明 `shell.overlay` 时保持停靠并隐藏浮动按钮。关闭路径：**设置 → OpenCode Go → 外观 → 在侧边栏显示额度**。
- **双主题统一体系（Native / Classic）**：**DSH Native（默认）**通过宿主公开语义 token 自动跟随 DSH 与第三方主题，并保持控件边界的 WCAG 1.4.11（≥ 3:1）对比度；**OpenCode Go Classic** 保留暖纸 / 炭灰表面与陶土强调色，同样随宿主明暗模式切换。

---

## 🛡️ 账号池与会话调度

在 **设置 → OpenCode Go → 概览** 或侧栏控制台的 **账号** 页签中，最多可管理 20 个账号。以下功能适用于当前源码构建。旧版安装包仍使用原来的路由规则。

![账号池示例，含进行中的请求、冷却状态和三档额度](assets/readme/account-pool.png)

- **账号启停**。升级后，旧配置中未明确停用的账号都会接收日常请求，包括原来的备用账号。停用账号会保留凭据，全部停用会暂停调度。同一把 Key 只计一次。
- **分配新会话**。普通会话与子智能体共用启用的账号。优先选择进行中请求较少的账号，再比较最近 5 分钟的活跃会话数。各账号都有新鲜额度读数时，再比较三档窗口中最高的已用比例。同等条件下轮询。
- **保护缓存**。同一会话尽量沿用原账号，仍可手动指定。插件在本机缓存最多 4096 条会话绑定的哈希值，重启后尝试恢复。侧栏预览不会切号。侧栏的平均剩余额度按已启用、已配置的不同 Key 等权计算，不同账号实际可用量可能不同。
- **失败处理**。短期限流可临时借用其他账号，额度耗尽或凭据失效时，成功接手的账号成为新绑定。已输出、已产生正用量、已取消或无法确认是否已执行的请求不会换号重放。所有账号均不可用时，交由宿主处理重试。

---

## 💰 官方历史用量看板

从侧边栏控制台的 **用量** 页签打开整页视图（开启侧边栏入口时，从侧栏额度卡或输入栏胶囊点击「用量历史」也会直达该页并保留当前选中账号；未开启入口或旧宿主时自动回退至内置弹窗）。

- **官方数据源** 宿主从 OpenCode Console 拉取每日 CSV，按 UTC 日历日筛选并汇总。花费使用 `cost_micro_cents` 精确相加，1 亿单位等于 1 美元。实际扣款以账单为准。
- **独立查看账号与隐私边界**：默认展示当前主账号所属工作区（含该工作区其他客户端调用），切换查看账号不影响正在进行的对话账号；仅在打开、切换或手动刷新时按需请求（Host 端 30 秒短缓存，不后台轮询）。API Key 始终留在 Host 侧，常规视图仅向浏览器返回聚合统计值。

---

## 推理协议和 WebSocket 增量传输

本预览版锁定 `@opencode/ai@0.0.0-dev-1450`。插件从 Go 的 `/models` 读取协议、能力、价格、倍率和上下文上限。推理采用 Chat Completions、Responses、Anthropic Messages、Google Generate Content 或 Google Interactions。旧对话保留可读内容和可恢复的签名，无法恢复的私有字段会被忽略。已下线渠道的历史会话不会自动切换到付费 Go 请求。

在桌面端 **高级设置 → 传输协议** 选择后点击 **保存**。选择 **放弃** 可撤销未保存的更改。DSH Go 原生设置使用同一项 `transport`。新安装和未设置此项的旧配置默认使用 `websocket`。已保存的 `http` 选择会保留。

| 设置值 | 请求行为 |
| --- | --- |
| `websocket`（默认） | 对有稳定会话 ID、使用官方 Go OpenAI 端点的 Responses 和 Chat Completions 模型优先使用 WebSocket，包括符合条件的 DeepSeek、GLM 和 Kimi。Messages、Gemini、自定义网关和无稳定会话 ID 的请求直接使用 HTTP。 |
| `http` | 始终按目录声明的原生协议使用 HTTP SSE，每轮发送完整上下文。 |

WebSocket 使用 Responses 帧和 `store: false`。SDK 检查上下文前缀，匹配时用 `previous_response_id` 续接。编辑或压缩历史后，前缀不再匹配时会发送完整上下文。连接按会话、账号及凭据版本、模型、端点和代理隔离。握手上限为 15 秒，使用满 45 分钟后在下次请求时轮换，空闲 10 分钟后释放。HTTP、HTTPS 和 SOCKS5 代理与 HTTP 请求共用配置，代理失败不会改为直连。

握手失败、确认未发出，或网关在首帧明确拒绝 WebSocket、模型协议或续接时，插件会用完整上下文自动回退到模型原生 HTTP 协议，最多一次。仅在没有输出、工具调用和正用量时才允许换号。发送后状态不明时，插件停止自动重放，请先核对本轮是否已执行。取消请求会关闭相应连接。

运行 `npm test -- tests/host/websocket.spec.ts --reporter=verbose` 可在本地复现三轮传输对比。测试只统计模拟网关收到的 JSON 请求体字节数，不含传输头、TLS 或压缩开销。它不衡量真实网关的首字延迟，也不会消耗 Go 额度。

在本版测试中，初始用户消息为 16 KiB 的 ASCII 文本。HTTP SSE 三轮请求体依次为 16,618、16,820 和 17,022 字节。WebSocket 三轮依次为 16,629、283 和 283 字节。一次握手后复用两次，共两次增量上传，未发生回退或重复请求。

---

## ⚙️ 模型自定义与高级设置

### 模型目录与思考档位

在 **模型** 中管理 Go 目录里的模型。

- **显示开关与一键批量操作**：未过时模型默认开启、过时模型默认关闭；支持按名称/ID 搜索、按「近 7 天发布 / 过时模型」筛选，并通过 **全部开启 / 全部关闭** 对当前视图一键原子生效（自动跳过配置缺失项）。
- **价格与容量**　详情页展示网关声明的上下文窗口、最大输出、价格和分时倍率。旧版的 `modelLimits` 覆盖项已停用，升级后会从可写配置中移除。
- **思考档位**　DSH 按原顺序显示 Go `/models` 声明的 `reasoning.effort`，包括 `none`。未选择档位时由网关决定。仅声明开关或预算的模型沿用网关默认行为。如果旧对话保存了已下线的档位或自定义预算，请在模型选择器中重新选择默认值或当前档位。
- **请求输出**　调用方未指定输出额度时，默认最多使用 65,536 tokens，并将这个默认预留告知 DSH。实际请求受模型最大输出和剩余上下文限制。

### 分组高级设置（唯一需要点击保存的分区）

进入 **高级** 页签调整网络、超时与重试参数（修改后点击底部「保存」生效）：

- **连接与代理**：配置 Go 网关地址和传输协议，并支持 **HTTP / HTTPS / SOCKS5** 代理（如 `socks5://127.0.0.1:7890`），保存后即时作用于对话、额度查询、历史统计与模型发现。
- **缓存与超时**：精细调整目录刷新间隔、流空闲超时（`streamIdleTimeoutMs`）、请求准备超时（`requestPreparationTimeoutMs`）与整轮请求总超时（`requestTimeoutMs`）。
- **请求重试策略**：为 Go 路由提供可配置的重试策略（默认标准模式，最大退避 / `Retry-After` 上限 **`30,000 ms`** 以容纳网关常见限流等待）；支持在「高级设置」中热更新重试模式、最大重试次数与退避上限。
- **一键恢复默认**：底部「恢复参数默认值」清空高级设置自定义覆盖，不影响已保存的账号与密钥。

支持视觉输入的模型仍可接收图片。插件沿用 DSH 的默认图片尺寸和编码策略，不再额外限制单次请求的图片数量或总大小。

---

## 🛠️ 架构设计与工作原理

<p align="center">
  <img src="./assets/readme/architecture.svg" width="100%" alt="dsh-opencode-go 架构与出词前无感容灾流程图">
</p>

宿主和浏览器通过 DSH Typert RPC 通信。Web 用 `followSession` 订阅会话账号和切换提示，DSH Go 在宿主内监听同一份状态。目录和实时额度各有一份共享缓存。详见[会话和额度同步](docs/state-sync.md)。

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
├── shared/               跨端契约、设置范围、价格系数、格式化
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

---

## ❓ 常见问题 (FAQ)

<details>
<summary><strong>Q: 为什么按包名安装后版本仍是旧版（如 0.4.0），或在 DS Bot 中设置面板高度塌陷？</strong></summary>

若 npm 仓库暂未同步最新源码，直接按包名 `dsh-opencode-go` 安装可能拿到旧版。请使用上文 **使用本地安装包** 下载仓库根目录的 [`dsh-opencode-go-0.7.0-alpha.1.tgz`](dsh-opencode-go-0.7.0-alpha.1.tgz)，在插件列表移除旧版（不会清空已保存 Key 与设置）后通过本地 `.tgz` 路径重新安装启用，并**彻底退出重启客户端 / `dsh web`**。
</details>

<details>
<summary><strong>为什么部分模型没有价格系数？</strong></summary>

付费模型需要有效单价和正数的 Go 基准月额度才能计算系数。所有阶梯价格均为零的模型显示「免费」。如果模型选择器中没有角标，请检查外观设置中的倍率开关。
</details>

<details>
<summary><strong>Q: 侧边栏没有出现 OpenCode Go 入口？</strong></summary>

侧边栏入口默认关闭（opt-in）。请前往 **设置 → OpenCode Go → 概览** 开启「侧边栏入口」开关（立即生效）。若客户端未声明 `sidebar.panellist` 槽位（旧版或无侧边栏外壳），入口不会注册，可继续使用设置页与输入栏胶囊内的用量历史弹窗。
</details>

<details>
<summary><strong>Q: 为什么聊天输入区没有出现用量胶囊？</strong></summary>

默认「自动」模式仅在当前对话选中 **DSH OpenCode Go** 模型时显示；若希望使用其他厂商模型时也常驻查看配额，请在 **外观 → 额度显示** 中切为「常驻」（立即生效），并确认已配置有效 API Key。
</details>

<details>
<summary><strong>Q: 长会话偶尔报 400 错误怎么办？</strong></summary>

通常是当前上下文加上输出预算超过了模型上下文窗口。建议在会话中运行 `/compact` 压缩历史。明确的上下文超限错误会由插件交还给 DSH 原生恢复机制处理。
</details>

<details>
<summary><strong>Q: 单账号高并发派发 subagent 时遇到 429 限流怎么办？</strong></summary>

在 **账号池** 中启用多个拥有独立额度的账号，新的智能体会自动分散到不同账号。DSH 仍控制智能体并发上限，网关也可能在多个 Key 间共享限额。Go 路由的宿主重试退避上限默认为 `30,000 ms`，可在 **高级设置 → 请求重试** 中调整。
</details>

<details>
<summary><strong>Q: 插件会向第三方上传我的对话或密钥吗？</strong></summary>

对话请求与额度查询发往配置的模型网关。模型发现只读取能力与价格，不携带对话正文或密钥。宿主使用所选账号的 Key 请求官方 Console 每日 CSV。浏览器收到用量汇总和按提供商、模型分组的明细，不包含成员字段。
</details>

---

## 📦 更新与卸载

### 通过 `.tgz` 离线升级（npm 未同步新版时推荐）

下载最新 [`dsh-opencode-go-0.7.0-alpha.1.tgz`](dsh-opencode-go-0.7.0-alpha.1.tgz) 到本地，先移除旧包再安装本地路径（保留已存 Key 与配置）：

```sh
dsh plugin --profile web remove dsh-opencode-go
dsh plugin --profile web add /path/to/dsh-opencode-go-0.7.0-alpha.1.tgz
```

*图形界面用户可在 **插件** 页移除旧版后通过本地 `.tgz` 路径安装启用，操作完毕请彻底重启客户端或 `dsh web`。*

### 通过 npm 在线更新与卸载

以下命令分别用于更新和卸载。Headless 用户将 `web` 换成 `headless`。

```sh
dsh plugin --profile web update dsh-opencode-go --latest

dsh plugin --profile web remove dsh-opencode-go
```

---

## 🧪 开发与验证

开发依赖锁定 DSH `0.3.0-rc.2` 和 Cordis `4.2.0`。CI 分别在 DSH `0.3.0-rc.1` 和 `0.3.0-rc.2` 上安装并验证打包产物。运行这两版 DSH CLI 需要 Node.js `^24.22.3 || >=26.13.1`。

```sh
npm ci --strict-peer-deps
npm run verify
```

`npm ci` 会自动生成 `lib/`，Git 忽略这个目录。单独构建可运行 `npm run compile`。`npm run verify` 包含类型检查、代码分层和双语词条等一致性检查、重新构建、全量测试和插件加载验证。

根目录只保留当前版本的离线安装包。修改源码或其他随包发布的文件后，运行以下命令，连同源码一起提交更新的 `.tgz`。

```sh
npm run pack:release
npm run check:pack
```

`check:pack` 会重新构建，核对安装包内的文件清单，并逐个比对文件内容。

---

## 📚 项目链接

- 📦 [版本发布](https://github.com/Duskriver/dsh-opencode-go/releases)
- 🐛 [提交 Issue 与建议](https://github.com/Duskriver/dsh-opencode-go/issues)
- 📄 [MIT 开源许可证](LICENSE)

适配器、设置界面和消息转换代码源自 DeepSeek Harness。GitHub 图标来自 Simple Icons（CC0 1.0）。第三方依赖的许可证与署名随安装包发布，位于 `lib/vendor-licenses.txt`。

---

## ⭐ Star History

<a href="https://www.star-history.com/?repos=duskriver%2Fdsh-opencode-go&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=duskriver/dsh-opencode-go&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=duskriver/dsh-opencode-go&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=duskriver/dsh-opencode-go&type=date&legend=top-left" />
 </picture>
</a>
