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
| **额度** | 当前账号 + 套餐 + 作用域合并为一张 `card: 'tinted'` 主题卡；三档额度放进 `card: 'surface'` 分组卡；账号预览只读额度不切号，多账号时显示预览选择器与「本会话使用 / 设为默认」；显示最近一次自动回退。0 账号时只画 `emptyState`，不再出现空下拉和三条 0% 进度条。 |
| **账号** | 顶部策略卡汇总账号数、作用域、反馈和自动容灾；账号身份从 4 行 `keyValue` 压缩为 `row` + `tag`（旧 App 回退 2 行 `keyValue`）；重命名 / 替换 Key / 删除合并为 `accordion`（旧 App 回退 3 个 `collapsible`）；切换账号会同时 `patch` 重命名草稿。0 账号时只保留提示和默认展开的添加表单。 |
| **分配** | 「自动为子智能体分配账号」、「默认号不参与」与状态 `callout` 放进上卡；参与账号多选、一键勾选/清空和反馈放进下卡。开启开关时若尚未勾选参与账号，会按 Web 端行为自动勾选全部可用账号；不足两个不同 Key 时回退开关并明确提示。 |
| **模型** | 渠道筛选升级为 `segmented`（旧 App 回退 `chips`）、搜索与模型多选放进 `card: 'surface'`；每个模型显示来源与倍率；翻页不再弹 toast。 |

`go-accounts` 复用「账号 + 分配」两页；`go-usage` 是独立的只读历史面板，避免把控制台数据快照撑大。控制台与 `go-accounts` 的瞬时状态按 `sessionId` / 全局作用域隔离，关闭最后一个订阅者时清理该作用域状态。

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
- 正常态不再单独显示一条更新提示，更新时间合并到排行卡页脚（`按 UTC 统计 · 更新于 HH:mm`）；通知行只在加载、出错或空记录时出现。
- KPI 为 2×2 `grid`，请求 / Tokens / 花费三项挂 `metric.trend`；90 天及以上自动降采样到 30 个桶，不足 2 点时不画线。

### 1.5 主题色跟随

根视图保持 `v: 2, accent: 'app'`，并在能驱动原生主题色的位置尽量消费它：

- 顶部摘要卡使用 `style: { card: 'tinted' }`（主题色 10% / 16% 浅底）；
- 账号名 / 套餐使用 `spans`（套餐 `color: 'accent'` + 浅底）；
- 时间范围、统计指标、模型渠道使用 `segmented`（缺能力回退 `chips`）；
- 用量 KPI 使用 `grid(columns: 2)` + `metric.trend`（无 `tone` 时跟随 accent）；
- 0 账号使用 `emptyState`（48dp 圆底图标跟随 accent）；
- 次要说明统一 `tone: 'muted'`，不再写 `color: 'gray'`，避免深色模式对比度校正告警。

宿主侧仍有两处无法从插件 JSON 绕过：切换 ThemePack 时 `app/lib/app.dart` 只设置 `accent.seed`，以及 `DshUiProgressBlock` 正常态使用固定 `DshUiPalette.first` 而非 `colorScheme.primary`。插件侧已把这两处标注为上游修复项；本地不复制宿主主题引擎。

### 1.6 刷新与缓存

- 额度：面板/额度条订阅时立即读一次；有订阅者时每 60 秒刷新；切号、删除、添加、替换 Key 后强制读新账号；预览账号单独缓存。
- 模型：5 分钟缓存；手动刷新强制读取。
- 用量：每个 `(账号, 范围)` 缓存 60 秒；手动刷新强制读取；切范围/账号会取消旧请求的展示（缓存仍按 key 保存）。
- 视图结构：`refresh-quota` / `usage-refresh` 会同时返回 `refresh` 效果，重新读取视图与数据；首次添加账号后若面板仍停留在 0 账号布局，可点「刷新界面」。延后效果不允许 `refresh`，所以添加 / 删除不会伪造该效果。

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
- 视图 v2 的基础门禁仍是 `tabs/keyValue/progress/text/actions/select/toggle/collapsible/form/textField/options/confirm/chips/callout`；缺任意一个就回退 v1 只读摘要。新组件按 `caps.components` 逐项探测：`segmented → chips`、`grid → row`、`accordion → collapsible`、`tag → keyValue`、`divider → 省略`、`emptyState → callout + actions`。`metric.trend` 与 `progress.shape` 是属性级增强，旧 App 自动忽略。用量面板缺 `select/options` 时回退 v1 摘要；`chart` / `table` / `metric` 是 v1 组件。
- 新位置（`composer.tools`、`session.actions`、`chat.panel`、`plugin`）在官方稳定性文档里属于“较新、可能微调”，因此胶囊、strip 和 `features` 面板必须继续作为主入口。
- 面板视图需保持在 32 KiB / 120 节点 / 8 层以内；账号列表最多 20 条，模型每页 8 条，用量表前 8 个模型。
- 删除账号会同时删除该账号凭据；最后一个/环境变量账号由宿主拒绝。

## 5. 验证

- 单测：清单限额与 id 唯一性、v2/v1 视图、视图预算、额度/账号/分配数据、账号稳定 id、Free 模型 Key、`onChange` 只返回 `patch`、延后删除、legacy select、用量范围/失败/导出/降采样、缺失凭据；另覆盖 0/单/多账号布局、按作用域隔离、`focus-account` 草稿 `patch`、一步开启分配池、旧 App 逐组件降级、全视图无 `color: 'gray'`、KPI `grid` + `metric.trend`。
- 机器校验：`npm run typecheck`、`npm run check:hygiene`、`npm run check:dist`、`npm run check:pack`；新增视图用 DSH Go 官方 `sdk/plugin-kit/lib/view-check.js` 复核（仅保留 `accent: 'app'` 预演、语义色和图表 `palette.other` 的预期校正提示）。
- 真机：DSH Go 1.7.x Android/iOS/鸿蒙，本机引擎；浅色/深色 × 多套内置/主题包配色；完整网页版回归；SSH/中转回退。
