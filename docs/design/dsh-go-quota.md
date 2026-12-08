# Issue #130 / #134 · DSH Go 原生控制台方案（0.6.1）

> 目标：DSH Go 原生界面里提供完整的额度、账号、子智能体分配与用量历史入口；原生设置页只保留运行参数。DSH Go 的**完整网页版**仍保留与桌面 DSH 一致的插件 UI。

## 1. 原生界面

### 1.1 入口与面板

`package.json` 的 `dshGo` 清单声明：

| 位置 | 条目 | 打开 |
| --- | --- | --- |
| `composer.actions` | `Go 控制台` | `panel:go-console` |
| `composer.strip` | `go-quota` | `panel:go-console` |
| `composer.tools` | `账号` / `用量` | `go-accounts` / `go-usage` |
| `session.actions` | `Go 账号` / `Go 用量` | `panel:go-accounts` / `panel:go-usage` |
| `panels` | `go-console` | `features`、`plugin`、`chat.panel` |
| `panels` | `go-accounts` | `session.tab`、`chat.panel` |
| `panels` | `go-usage` | `features`、`session.tab` |

`composer.strip` 仍是常驻输入框上方的一行：`账号 5h xx% · 周 xx% · 月 xx%`，总长受 24 字限制；点按打开 `go-console` 的额度页。额度条不写固定 `icon`，由 App 回退到插件自己的头像。

`go-console`、`go-accounts`、`go-usage` 是三个独立面板。旧 App 不认识 `composer.tools` / `session.actions` / `chat.panel` 时自动忽略；胶囊、额度条、`features` 里的控制台与用量面板仍然可用，不需要 `minApp` 一刀切。

### 1.2 控制台页签

| 页签 | 行为 |
| --- | --- |
| **额度** | 默认/会话账号的三档额度、相对重置时间、80% 警告 / 100% 限流色、刷新；账号预览选择器只读额度不切号，可直接「切换到此账号」；显示最近一次自动回退。 |
| **账号** | 用下拉选择要编辑的账号，下方是详情：切换 / 设为默认 / 本会话使用、套餐、重命名、替换 Key、上移/下移、删除；添加账号表单（名称、明文 Key、套餐、是否加入分配池）。环境变量账号只读。 |
| **分配** | 「自动为子智能体分配账号」、「默认号不参与」、参与账号多选、一键勾选可用账号；状态提示覆盖未配置两个不同 Key、未选参与账号、全部冷却和未就绪。 |
| **模型** | Go / Free 渠道筛选、搜索、每页 8 个多选开关、全部开启/关闭、刷新目录；每个模型显示来源与倍率。 |

`go-accounts` 复用「账号 + 分配」两页；`go-usage` 是独立的只读历史面板，避免把控制台数据快照撑大。

### 1.3 账号与数据安全

- 面板数据中的账号值使用稳定、非敏感的 id：自有账号用 UUID，环境变量账号固定为 `legacy`；**不出现 `apiKeyEnv`、Key 或分析 `source`**。
- API Key 只在表单提交时进入宿主处理函数，由现有 `GoAccountManager` 写入凭据服务；不回显、不写入数据快照、不写日志。v2 视图没有密码框，输入框是明文，界面固定显示提示。
- 删除账号、替换 Key、添加账号使用延后效果（`pending/result`），避免凭据服务超过 3 秒时效果被 App 丢弃。
- 账号切换区分「默认账号」与「本会话账号」：`session.tab` / `chat.panel` 带 `sessionId` 时显示「本会话使用」并优先会话选择；`features` 为空时只显示「设为默认」，改变默认账号。

### 1.4 用量历史面板

`go-usage` 通过 `opencodeGoAnalytics.read()` 读取官方 Console 导出，只展示聚合：

- 范围：今日 / 7 天 / 30 天 / 90 天；
- KPI：请求、Tokens、缓存命中率、实际花费；
- 趋势：按 tokens / requests / cost 切换，最多 30 个桶（90 天自动降采样）；
- 模型排行：前 8 个模型；
- 刷新与重试；小 CSV 可复制（≤ 8000 字），超过时提示回网页版导出；
- 失败按 `missing-credential` / `invalid-proxy` / `permission-denied` / `upstream` / `network` / `timeout` 等映射为本地化提示，不泄露底层错误文本。

### 1.5 刷新与缓存

- 额度：面板/额度条订阅时立即读一次；有订阅者时每 60 秒刷新；切号、删除、添加、替换 Key 后强制读新账号；预览账号单独缓存。
- 模型：5 分钟缓存；手动刷新强制读取。
- 用量：每个 `(账号, 范围)` 缓存 60 秒；手动刷新强制读取；切范围/账号会取消旧请求的展示（缓存仍按 key 保存）。

## 2. 原生设置简化

DSH Go 原生设置页来自 Config schema；以下字段继续 `.hidden()`（只影响原生表单，Web 设置页不受影响）：

- 仅 Web 生效：`sidebarEntry`、`usageDisplay`、`showSidebarQuota`、`showModelMultiplier`、`usagePillStyle`、`usagePillBorder`、`appearanceTheme`；
- 已移到原生控制台：`accounts`、`autoSwitch`、`autoAssignSubagents`、`excludeDefaultFromSubagentPool`、`modelVisibility`；
- 高级/Web 专属编辑器：`modelLimits`、`retryPolicy`。

原生设置页保留：`enabled`、`freeEnabled`、`goPlan`、`baseURL`、`freeBaseURL`、`proxyURL`、刷新周期、超时、图片限制，以及 **「额度在输入框常驻显示」**（`showComposerQuota`，默认开启）。

## 3. 完整网页版（DSH Go 内置 Web / 桌面 DSH）

- 桌面 / App 网页模式不注入 `__dshGoIsland`，全部 Web UI 保留。
- DSH Go 原生界面的 WebView 岛屿会注入 `window.__dshGoIsland`；客户端检测到后注销 `conversation.input.right`、`sidebar.footer.action`、`settings.section`、`main` / `sidebar.panellist`，避免重复的网页额度胶囊、侧栏卡和旧 Web 控制台。
- 完整网页模式没有该标记，不做隐藏。

## 4. 兼容与边界

- 原生面板/strip 依赖 `dsh-go-bridge` + 本机引擎；SSH / 中转主机没有原生插槽，继续使用网页版。
- 视图 v2 需要 `tabs/keyValue/progress/text/actions/select/toggle/collapsible/form/textField/options/confirm/chips/callout`；缺任意一个就回退 v1 只读摘要。用量面板缺 `select/options` 时回退 v1 摘要；`chart` / `table` / `metric` 是 v1 组件。
- 新位置（`composer.tools`、`session.actions`、`chat.panel`、`plugin`）在官方稳定性文档里属于“较新、可能微调”，因此胶囊、strip 和 `features` 面板必须继续作为主入口。
- 面板视图需保持在 32 KiB / 120 节点 / 8 层以内；账号列表最多 20 条，模型每页 8 条，用量表前 8 个模型。
- 删除账号会同时删除该账号凭据；最后一个/环境变量账号由宿主拒绝。

## 5. 验证

- 单测：清单限额与 id 唯一性、v2/v1 视图、视图预算、额度/账号/分配数据、账号稳定 id、Free 模型 Key、`onChange` 只返回 `patch`、延后删除、legacy select、用量范围/失败/导出/降采样、缺失凭据。
- 机器校验：`npm run typecheck`、`npm run check:hygiene`、`npm run check:dist`、`npm run check:pack`。
- 真机：DSH Go 1.7.x Android/iOS/鸿蒙，本机引擎；完整网页版回归；SSH/中转回退。
