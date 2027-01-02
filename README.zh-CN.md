<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/logo-dark.png">
    <img src="assets/readme/logo-light.png" alt="DSH-OCGO" width="480">
  </picture>
</p>

<h1 align="center">dsh-opencode-go</h1>

<p align="center">
  <a href="README.md">English</a> &#124; <strong>简体中文</strong>
</p>

<p align="center">
  <a href="#安装与配置">安装与配置</a> · <a href="#主要功能">主要功能</a> · <a href="#体验升级">体验升级</a>
</p>

在 [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness) 中使用 **OpenCode Go** 模型。聊天时就能查看剩余额度、切换账号，也可以按模型查看用量和花费。

## 安装与配置

准备好 **DSH 0.3.x**（从 0.3.0-rc.1 起）或 **DSH 0.4.x**（从 0.4.0-alpha.1 起），以及 **OpenCode Console API Key**。

1. 下载 [dsh-opencode-go-0.8.0.tgz](dsh-opencode-go-0.8.0.tgz)，无需解压。
2. 在 DSH 桌面端、网页版或 DS Bot 中打开 **插件 → 添加插件**，填入安装包的完整本地路径。点击 **安装 → 立即启用**，然后完全退出并重启客户端或 `dsh web`。
3. 打开 **设置 → OpenCode Go → 常规**，点击 **添加账号**，填写账号名称和 API Key。如果没有 Go 订阅，请先[切换至 Console 余额](#只有-console-余额没有-go-订阅)。
4. 回到对话，在模型选择器的 **DSH OpenCode Go** 分组中选择模型，即可开始聊天。默认会在输入栏旁显示额度。

**升级旧版**时，先在插件列表移除旧版，再按上面的步骤安装。已保存的账号和设置会保留。已有账号的旧配置会保留智能路由。可在账号管理中取消勾选不想参与调度的账号。

<details>
<summary>查看安装演示</summary>

![在 DSH 中通过本地路径安装插件](assets/readme/install-via-dsh.gif)

</details>

<details>
<summary>在 DSH Go 手机端安装</summary>

在 **插件 → 添加插件 → 本地路径** 中选择下载的安装包，安装并启用后按提示重启引擎。点按输入框上方的额度条，即可管理账号和模型。

原生面板需要新版 DSH Go 和本机引擎。使用 SSH 或中转主机时，请打开网页版。手机原生面板会明文显示正在输入的 API Key，建议在私密环境操作。

</details>

<details>
<summary>通过命令行安装 Web 或 Headless 版</summary>

通过 npm 安装 DSH 时，请使用 Node.js 24.22.3 或更新的 24.x 版本，或 26.13.1 及以上版本。DSH 桌面版自带运行环境。

在安装包所在目录，按需运行其中一条命令。

```sh
dsh plugin --profile web add ./dsh-opencode-go-0.8.0.tgz
dsh plugin --profile headless add ./dsh-opencode-go-0.8.0.tgz
```

Headless 用户请参考[账号与默认模型配置示例](examples/headless.patch.yml)。若旧配置只设置了 `apiKeyEnv`，请按示例补充 `accounts`。

</details>

<details>
<summary>控制新模型是否自动启用</summary>

**设置 → OpenCode Go → 模型 → 自动启用新模型** 默认开启。关闭后，新加入目录的模型需手动启用。每次切换前，插件都会刷新目录并保留当前目录中所有模型的开关状态，包括搜索或筛选后看不到的模型。刷新失败时，开关保持原状。

例如，关闭期间新增了模型 B。重新开启时，如果 B 仍在目录中，它会保持关闭。如果 B 已经下架，之后再上架时就会按新模型处理。手动设置过的模型始终保留你的选择。

插件会单独记录关闭时的模型 ID。只有手动选择才会写入 `modelVisibility`。如果官方后来弃用了某个模型，除非你明确启用过它，否则它会从选择器中隐藏。

**部署时只显示指定模型**

新建配置档时，可以在 `cordis.patch.yml` 中关闭自动启用，并列出允许显示的模型。将示例 ID 换成你要启用的模型 ID。

```yaml
- id: opencode-go
  config:
    autoEnableNewModels: false
    knownModelIds: []
    modelVisibility:
      deepseek-v4.1-flash: true
```

这里的 `knownModelIds: []` 表示不保留任何默认启用的模型。若要保留现有模型，请直接在界面中关闭开关。此设置只控制对话选择器，不限制通过模型 ID 直接调用。

</details>

## 主要功能

### 只有 Console 余额，没有 Go 订阅

在 **设置 → OpenCode Go → 高级 → 网关模式** 选择 **Console 余额** 并保存，然后添加或选择账号，从新目录选择付费模型。DSH Go 用户可在插件控制台的「设置」中切换。

**网关对所有账号和会话生效。Console 仅支持单账号。** 所有会话都从选中账号的余额按量扣费，不消耗 Go 套餐。若还没选过单账号，先到「常规 → 账号管理」选择一个。余额不足或请求失败时不会自动换号。

Console 隐藏免费模型和套餐额度，保留「用量」中的官方消费记录。切回 **Go 订阅** 后恢复套餐目录、原来的账号模式和账号池勾选。两个网关共用同一个单账号选择。在 Console 下新增的账号默认不加入智能路由，需要时可在切回 Go 后手动勾选。插件不会自动切换网关。

### 通过配置文件使用自定义网关

已有的自定义地址会继续生效。需要修改时，在 [DSH 配置文件](examples/headless.patch.yml) 的 `opencode-go` 条目下设置 `config.baseURL`。只填写可信地址，插件会向该地址发送 API Key。

界面仅提供 **Go 订阅** 和 **Console 余额**。主动切换到其中之一会替换原地址。修改代理或重置其他高级设置会保留自定义地址。

自定义网关和 Go 共用账号模式及账号池，通过 HTTP 请求模型列表和推理接口。额度显示需要兼容的 `/usage` 接口，第三方网关无法读取官方消费记录。

### 选择账号模式

打开 **设置 → OpenCode Go → 常规 → 账号管理**。最多可添加 20 个账号。

- **单账号**。首次添加账号时默认选中它。所有对话和子智能体只使用选中的账号，不会自动换号。输入栏中切换账号会影响所有会话的后续请求。删除当前账号后，需要重新选择。
- **智能路由**。勾选允许使用的账号。新对话和子智能体会分散到不同账号，已有对话尽量沿用原账号。付费模型优先使用套餐还有额度的账号。遇到限流、额度不足或凭据异常时，插件会在可以安全重试的情况下尝试其他账号。输入栏中切换账号仅影响当前对话。

**Go 套餐用完后**，两种模式都会继续向网关发送请求。若在 [OpenCode Console](https://opencode.ai/docs/console/go/#usage-beyond-limits) 开启了「使用余额」（Use balance）且余额充足，付费模型会按量扣费。否则网关可能拒绝请求。免费模型不受套餐额度限制。

两种模式分别记住选择。已发送的请求可以继续完成。侧边栏和用量看板中的账号选择只影响查看内容。

## 模型上下文与默认思考强度

在 **设置 → OpenCode Go → 模型** 的选中模型详情里，可以按模型调整两项配置：

- **默认思考强度**（概览页签）：为支持思考强度的模型指定默认档位，通过 DSH 原生模型元数据（`defaultEffort`）生效；留空使用服务商默认，对话中仍可临时切换。
- **有效上下文**（自定义预算页签）：以 `K` 为单位（支持直接输入 `200`、`200K`、`0.5M` 或点选快捷档位）收紧该模型上报给 DSH 的本地有效上下文窗口（用于上下文计量与自动压缩基准）；留空使用目录值，且不影响上游模型真实推理上限。DSH 自动压缩比例与余量策略由 DSH 自身的压缩配置统一管理，本插件不跨插件改写。当前版本**不含**最大输出覆盖和按模型代理，DSH Go 原生面板也暂未加入这些输入。

模型列表的 **排序/筛选** 支持把 **已自定义**（包含自定义有效上下文或默认思考强度）与 **近 7 天、已弃用** 叠加，并可与 **全部 / 已开 / 已关** 和搜索组合。每个选项的数量会随当前搜索与其他条件更新。

进入模型页时，右侧详情默认显示 **概览**：模型能力（含默认思考强度）、计费参考和当前预算摘要放在同一屏；需要修改有效上下文时切到 **自定义预算** 页签。模型偏好收进标题栏的 **偏好** 弹层，切换页签不会丢失尚未保存的预算草稿。

在 **设置 → OpenCode Go → 外观 → 侧边栏** 开启 **侧边栏入口**，就能从左侧打开控制台。

![DSH 桌面端的侧边栏额度卡和聊天输入栏](assets/readme/dsh-desktop-overview.png)

- **随时看额度**。点击输入栏旁的额度指示器，查看 5 小时、每周和每月的额度使用比例及重置时间。
- **查用量和花费**。输入框下方状态条实时汇总当前任务（主会话、子智能体、智能体团队与上下文压缩）的 Token 与预估费用，支持展示高峰倍率额外费用、统计缺口提示以及弹层内逐层钻取子分支；在「用量」里还可按账号查看今天、近 7 天、30 天或 90 天的官方请求数、Token、缓存命中率和花费，切换查看账号不影响当前对话。
- **挑选模型与默认思考强度**。比较价格、上下文长度和最大输出，按需显示或隐藏模型。支持调节思考强度的模型可以在模型详情里设置持久化的默认档位（写入配置并走 DSH 原生默认值），也可以在对话中临时切档。
- **自定义外观**。界面跟随 DSH 主题，输入栏可选五种额度样式。在「外观 → 自定义」中，可以拖动侧边栏模块调整顺序、切换三种额度布局，或只保留三档额度条。额度卡也可浮出并在窗口内移动。

## 体验升级

- **多图对话更顺畅**。大图会自动缩小。图片太多时，优先保留最近的图片，原附件和聊天记录不变。如果需要模型重新查看较早的图片，可以再发一次。
- **长对话减少重复上传**。支持 WebSocket 续接的模型（包括官方 Go 网关满足条件的 Chat Completions 模型）可以只发送新增内容。
- **系统指令分段更清楚**。修复了标题和后续指令挤在同一段的问题，保留原有段落间隔。

## 排查连接超时

遇到 `UND_ERR_CONNECT_TIMEOUT` 时，先检查到网关或代理的网络连接。这个错误本身无法说明模型过载。WebSocket 为优先传输方式：官方 Go 网关满足条件的 Chat Completions 模型可通过 Responses WebSocket 增量续接，不兼容请求使用原生 HTTP。依赖 HTTP 拦截的第三方插件可手动选择 HTTP。

插件不会主动读取 Windows 系统代理。代理地址留空时沿用宿主网络设置。如需代理，在 **设置 → OpenCode Go → 高级 → 代理地址** 填入 HTTP(S) 或 SOCKS5 地址，测试连接后保存。测试只访问模型目录，成功后还需验证实际对话。

启动 DSH 前设置 `DSH_GO_TIMING=1` 可查看[分阶段诊断日志](docs/development.md#推理协议和-websocket-增量传输)。

## 从源码构建

开发时，建议使用 `.nvmrc` 指定的 Node.js 版本，在仓库根目录运行 `npm ci`。该命令会按 `package-lock.json` 锁定的版本安装依赖，并自动编译插件。构建完成后，可运行 `npm run check:dist` 验证构建产物。

## 延伸阅读

- [上下文预算与回放用量](docs/context-budget.zh.md)：`max_tokens` 如何按回放 usage 估算与夹紧、修剪工具结果后的 400001 故障复盘与长会话排障（[English](docs/context-budget.en.md)）。
 - [按模型模型预算与代理：需求与方案评估](docs/model-budgets-and-proxy.zh.md)：#195 与 #194 的背景、完整方案、风险和待确认项。

[版本发布](https://github.com/Duskriver/dsh-opencode-go/releases) · [反馈问题](https://github.com/Duskriver/dsh-opencode-go/issues) · [MIT 许可证](LICENSE)
