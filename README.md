<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/logo-dark.png">
    <img src="assets/readme/logo-light.png" alt="DSH-OCGO" width="480">
  </picture>
</p>

<h1 align="center">dsh-opencode-go</h1>

<p align="center">
  <a href="README.en.md">English</a> · <a href="#安装与配置">安装与配置</a> · <a href="#主要功能">主要功能</a> · <a href="#体验升级">体验升级</a>
</p>

在 [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness) 中使用 **OpenCode Go** 模型。聊天时就能查看剩余额度、切换账号，也可以按模型查看用量和花费。

## 安装与配置

准备好 **DSH 0.3.x**（从 0.3.0-rc.1 起）和 **OpenCode Go API Key**。

1. 下载 [dsh-opencode-go-0.7.7-pre.tgz](dsh-opencode-go-0.7.7-pre.tgz)，无需解压。
2. 在 DSH 桌面端、网页版或 DS Bot 中打开 **插件 → 添加插件**，填入安装包的完整本地路径。点击 **安装 → 立即启用**，然后完全退出并重启客户端或 `dsh web`。
3. 打开 **设置 → OpenCode Go → 常规**，点击 **添加账号**，填写账号名称和 API Key。
4. 回到对话，在模型选择器的 **DSH OpenCode Go** 分组中选择模型，即可开始聊天。默认会在输入栏旁显示额度。

**升级旧版**时，先在插件列表移除旧版，再按上面的步骤安装。已保存的账号和设置会保留。升级后请检查账号池，停用不想参与日常对话的账号。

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
dsh plugin --profile web add ./dsh-opencode-go-0.7.7-pre.tgz
dsh plugin --profile headless add ./dsh-opencode-go-0.7.7-pre.tgz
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

## 模型上下文与自动压缩比例（0.7.7-pre 预览）

在 **设置 → OpenCode Go → 模型** 的选中模型详情里，可以使用 **自定义模型预算**：

- **有效上下文**：以 `K` 为单位（支持直接输入 `200`、`200K`、`0.5M` 或点选快捷档位）收紧该模型在 DSH 本地显示与自动压缩中使用的有效上下文窗口；留空使用目录值，且不影响上游模型真实推理上限。
- **自动压缩比例**：为该模型设置 DSH 内置自动压缩的触发比例（支持 `50% / 60% / 70% / 80% / 90%` 快捷档位）；留空跟随 DSH 全局值。

修改后点击 **保存预算** 生效。卡片用分段进度条展示保留区、预计触发点与安全余量；当目标触发点高于 DSH 默认余量上限时，保存会同步调整该模型的 `headroomTokens`（并保护摘要输出预算），使设定比例所见即所得；恢复默认时一并清理。没有可编辑的 DSH 自动压缩配置时，比例输入会停用并说明原因。本预览**不含**最大输出覆盖和按模型代理，DSH Go 原生面板也暂未加入这些输入。

模型列表的 **排序/筛选** 支持把 **已自定义** 与 **近 7 天、已弃用** 叠加，并可与 **全部 / 已开 / 已关** 和搜索组合。每个选项的数量会随当前搜索与其他条件更新；自动压缩配置不可读时，“已自定义”只统计已保存的自定义上下文并显示提示。

进入模型页时，右侧详情默认显示 **概览**：模型能力、计费参考和当前预算摘要放在同一屏；需要修改时切到 **自定义预算** 页签。模型偏好收进标题栏的 **偏好** 弹层，切换页签不会丢失尚未保存的预算草稿。

在 **设置 → OpenCode Go → 外观 → 侧边栏** 开启 **侧边栏入口**，就能从左侧打开控制台。

![DSH 桌面端的侧边栏额度卡和聊天输入栏](assets/readme/dsh-desktop-overview.png)

- **随时看额度**。点击输入栏旁的额度指示器，查看 5 小时、每周和每月的额度使用比例及重置时间。
- **管理多个账号**。最多添加 20 个账号。新对话和子智能体会分散到不同账号，已有对话优先沿用原账号。遇到限流时，插件可自动换用其他可用账号，你也可以手动切换。
- **查用量和花费**。在「用量」里按账号查看今天、近 7 天、30 天或 90 天的请求数、Token、缓存命中率和花费。查看其他账号的报表不会切换当前对话的账号。
- **挑选模型**。比较价格、上下文长度和最大输出，按需显示或隐藏模型。支持调节思考强度的模型可以在对话中选档。
- **记住思考强度**。桌面和 Web 端默认在本客户端按模型记住手动选择的档位，切换模型或重新打开主会话时恢复。选 Default 恢复服务商默认值，Off 会单独记住。恢复时 DSH 会同步更新新会话的默认选择。在「模型」里可关闭记忆或清除全部记忆。清除不会改写已有会话。完整刷新模型目录后清理已下架的模型。
- **自定义外观**。可选两套主题、五种额度样式，也可以把侧边栏额度卡拖到窗口内悬浮显示。

## 体验升级

- **多图对话更顺畅**。大图会自动缩小。图片太多时，优先保留最近的图片，原附件和聊天记录不变。如果需要模型重新查看较早的图片，可以再发一次。
- **长对话减少重复上传**。支持续接的模型可以只发送新增内容。连接中断后，如果无法确认上一条消息是否已执行，插件会暂停自动重发，降低重复计费风险。
- **系统指令分段更清楚**。修复了标题和后续指令挤在同一段的问题，保留原有段落间隔。

## 延伸阅读

- [上下文预算与回放用量](docs/context-budget.zh.md)：`max_tokens` 如何按回放 usage 估算与夹紧、修剪工具结果后的 400001 故障复盘与长会话排障（[English](docs/context-budget.en.md)）。
 - [按模型模型预算与代理：需求与方案评估](docs/model-budgets-and-proxy.zh.md)：#195 与 #194 的背景、完整方案、风险和待确认项。

[版本发布](https://github.com/Duskriver/dsh-opencode-go/releases) · [反馈问题](https://github.com/Duskriver/dsh-opencode-go/issues) · [MIT 许可证](LICENSE)
