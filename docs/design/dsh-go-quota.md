# Issue #130 · DSH Go 原生控制台方案（0.5.4-pre）

> 目标：手机端 DSH Go 使用本插件时，**一个统一入口**（输入框上方的「Go 控制台」胶囊）完成额度查看、账号/API Key 管理、模型开关；原生设置页只保留必要的运行参数。DSH Go 的**完整网页版**仍保留与桌面 DSH 完全一致的插件 UI。

## 1. 原生界面（DSH Go）

### 1.1 统一入口

- `package.json` 的 `dshGo` 清单保留一个 `composer.actions` 胶囊：`Go 控制台`，静态 `open` 效果打开 `panel:go-console`。
- 面板 `go-console` 使用视图 v2；在支持 v2 的 App 上渲染完整控制台，旧 App 自动回退为 v1 摘要（额度、账号、模型只读列表）。
- 面板位置：`features`（「全部功能」内可选入口）；聊天页只保留「Go 控制台」胶囊这一个主动线，避免和 App 自身「插件」胶囊/弹层重复。

### 1.2 控制台内容（v2 页签）

| 页签 | 行为 |
| --- | --- |
| 额度 | 默认/会话账号的 5 小时、每周、每月已用百分比，进度条，80% 警告色、100%/限流危险色；相对重置倒计时；刷新按钮；30 秒宿主缓存。 |
| 账号 | 「当前账号」下拉选择（选项含名称+套餐，切换即生效）；当前套餐下拉；自动容灾 toggle；「添加账号」折叠区（名称 + API Key + 套餐表单）；「删除当前账号」折叠区（说明 + confirm）。 |
| 模型 | 搜索框（250ms onChange）；多选 options 每页 8 个模型，勾选即开关；上一页/下一页；全部开启/全部关闭按当前筛选范围；刷新目录。 |

**交互原则：** 不再使用带行的 `list` 承担“点一下切换”的语义——`list` 行带动作时 App 会自动画出 `>`，暗示“第二层展开”，与实际切换/开关不符。v2 中：切换账号用 `select`，模型开关用 `options` 多选，布尔配置用 `toggle`，真正可展开的“添加账号/删除账号”才用 `collapsible`，`>` 只表示展开。整个页面用三个 `tabs` 收纳，避免所有功能区纵向堆叠。

### 1.3 API Key 安全

- v2 视图没有密码框，API Key 输入框是**明文**；页面固定显示提示，建议用户在私密环境输入。
- Key 只在表单提交时进入宿主处理函数，由现有 `GoAccountManager` 写入凭据服务；**不回显、不写入面板数据、不写日志**。成功后表单立即清空。
- 宿主仍做长度/套餐校验；App 侧校验只用于交互提示。
- 若用户不接受明文输入，可继续在 `设置 › 引擎参数 › 插件` 的网页版设置中管理 Key（完整 Web 模式）。

## 2. 原生设置简化

DSH Go 原生设置页来自 Config schema；应用 `.hidden()` meta 隐藏以下字段（**只影响原生表单**，Web 自定义设置页仍保留全部控件）：

- 仅 Web 生效：`sidebarEntry`、`usageDisplay`、`showSidebarQuota`、`showModelMultiplier`、`usagePillStyle`、`usagePillBorder`、`appearanceTheme`；
- 已移到原生控制台：`accounts`、`autoSwitch`、`modelVisibility`；
- 高级/Web 专属编辑器：`modelLimits`、`retryPolicy`。

原生设置页保留：`enabled`、`freeEnabled`、`goPlan`、`baseURL`、`freeBaseURL`、`proxyURL`、刷新周期、超时、图片限制等运行参数。

## 3. 完整网页版（DSH Go 内置 Web / 桌面 DSH）

- 桌面 / App 网页模式不注入 DSH Go island 标记，因此全部 Web UI 保留：输入栏用量胶囊、侧栏额度卡、设置分区、7 页控制台、外观/风格设置。
- DSH Go 原生界面里的 WebView 岛屿会注入 `window.__dshGoIsland`（`island.js` 在页面加载后注入）；客户端检测到该标记后**注销**本插件的 `conversation.input.right`、`sidebar.footer.action`、`settings.section` 与 `main`/`sidebar.panellist`，避免原生 UI 里再出现重复的网页额度胶囊、旧的 7 页 Web 控制台或 Web 风格设置。
- 原生设置页仍通过 App 的插件配置页（`设置 › 引擎参数 › 插件` / 插件详情「设置」）提供连接、代理、超时、图片限制等运行参数；账号/Key/模型开关统一在「Go 控制台」页面。
- 完整网页模式没有该标记，不做任何隐藏。

## 4. 兼容与边界

- 原生控制台依赖 `dsh-go-bridge` + 本机引擎；SSH/中转主机没有原生插槽，继续使用网页版入口。
- 视图 v2 需要 App 支持 `form/textField/select/progress` 等组件；不支持时回退 v1 只读摘要，不影响 Web 模式。
- 协议只用 dsh-Go v1 的既有位置；新位置/新组件仍按 `caps` 降级。
- 删除账号会同时删除该账号凭据（`GoAccountManager` 现有行为）；最后一个/环境变量账号由宿主拒绝，界面显示失败提示。

## 5. 验证

- 单测：控制台 view v2/v1、数据快照不含 Key/ref、账号切换/套餐/自动容灾、添加账号、模型开关、额度错误、WebView island 检测。
- 机器校验：`node sdk/plugin-kit/bin/check.mjs .` 通过（胶囊 1 · 面板 1）；v2 视图通过 panel 预算检查。
- 真机：App 本机引擎安装 0.5.4-pre → 胶囊打开控制台 → 添加账号/Key → 切换 → 模型开关 → 刷新额度；DSH Go 网页模式确认胶囊/侧栏卡/风格设置仍在。
