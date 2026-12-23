# 按模型调整模型预算与代理：需求与方案评估

> 状态：完整方案仍为调研稿、未定案；**0.7.7-pre 已实现其中“有效上下文 + 自动压缩比例”的最小预览**（见第 0 节）。
>
> 记录日期：2026-12-22
>
> 代码基线：`main` @ `0137975`（`v0.7.6`）。本地 DSH 为 `0.3.0-rc.4`，插件声明支持 `0.3.0-rc.1` 至 `<0.4.0`。

## 0. 0.7.7-pre 实现记录（2026-12-22）

本预览版只实现了 #195 的一部分，范围刻意收窄：

- **有效上下文**：插件设置新增 `modelContextWindows`（按模型 ID 存正整数，最小不低于 8,192 或目录值）。有效值取目录上下文与覆盖值的较小者，用于 DSH 本地模型信息（上下文计量、自动压缩与切模型判断）；上游请求的 `max_tokens` 保护与网关 400/5xx 诊断仍锚定模型真实目录上下文，避免因本地软窗口误截断上游推理或误报超窗。
- **自动压缩比例与余量协同**：Web 卡片通过宿主 RPC 读写 DSH `compaction-basic.modelPolicies` 中 `provider: dsh-opencode-go` 对应模型的 `thresholdRatio` 与按需协同的 `headroomTokens`。当目标比例对应的触发阈值会被 DSH 默认安全余量（65,536）提前截断时，保存会同步把该模型的 `headroomTokens` 调整到 `W − floor(W × ratio)`，并在未显式设置全局/单模型摘要 `maxTokens` 时固定 `maxTokens` 防止摘要预算缩水；恢复默认时一并清理自动写入的字段，保留其他模型、provider 和手工字段。
- **校验与预览**：前端同时校验 `thresholdRatio > retainRatio` 与触发阈值大于保留上下文（兼容 `retainTokens`），按 DSH 公式 `floor(min(W × ratio, W − H))` 显示预计触发 token。
- **未包含**：最大输出覆盖、按模型代理、DSH Go 原生面板、旧 `modelLimits` 值恢复。
- **兼容范围**：需要 DSH 提供 `compaction-basic` 和 `configEditor`；缺失或歧义时上下文仍可设置，压缩比例输入禁用。
- **模型筛选**：模型页的“排序/筛选”支持把“已自定义”与“近 7 天、已弃用”叠加，并可与“全部 / 已开 / 已关”和搜索组合。计数按当前搜索与其他已选条件联动；自动压缩配置不可读时只统计已保存的自定义上下文并显示提示。
- **模型详情层次**：标题区展示目录计数与操作，模型偏好收进“偏好”弹层；右侧详情拆为“概览”和“自定义预算”页签。概览列出模型能力、计费参考与当前预算摘要；预算页签保留编辑、保存和恢复默认。切换页签不会丢失未保存草稿，预算页签显示“已自定义 / 未保存”标记。

**已并入 0.7.7-pre 的修复**：客户端补上 `remote.opencodeGoCompaction` 命名空间注入（之前读取时报 `cannot get property "remote.opencodeGoCompaction" without inject`）；模型筛选/排序按钮改为固定宽度并为长摘要加省略与完整 `title`。

## 1. 需求来源

### 1.1 #195：按模型调整上下文、最大输出和压缩比例

上游 issue：[Duskriver/dsh-opencode-go#195](https://github.com/Duskriver/dsh-opencode-go/issues/195)（作者 iscelor，创建于 2026-12-21）。

原始诉求可概括为：

> 希望按模型设置有效上下文、最大输出和自动压缩触发比例。例如模型标称 1M，但可以设成 200K 上下文、32K 输出，并在约 60% 时压缩。默认不设置时保持现在的行为不变。

作者给的理由不是“目录不准”，而是**实际可用窗口不一定等于标称窗口**：1M 模型在长上下文里可能更早出现信息漏检、推理发散或回答质量下降；不同模型适合的工作区间也不同。

维护者 HXHndj 的回复（2026-12-22）：

> 收到！之前为了简化插件配置把自定义功能给砍掉了，考虑下一个版本增加

这意味着本需求有历史背景：`0.6.x` 曾提供 `modelLimits`，可覆盖 `contextWindow`、`maxTokens` 和 `thinkingBudgets`；`0.7.0` 删除了这套配置。见第 3 节。

### 1.2 #194：按模型使用代理

上游 issue：[Duskriver/dsh-opencode-go#194](https://github.com/Duskriver/dsh-opencode-go/issues/194)（作者 leoxiaofei，创建于 2026-12-21）。

原始诉求：

> 目前有配置代理地址的功能，能否增加只有特定模型才走代理的功能？

另有一条“同求”的评论。维护者回复（2026-12-22）：“收到！考虑在下一个版本增加这个功能”。

### 1.3 上游进展

截至记录时，两条 issue 都仍为 OPEN，时间线上没有关联的 PR、设计讨论或实现。本次调研只能基于需求文字和当前代码，不代表维护者已经选定了实现方式。

## 2. 目标、成功标准与非目标

### 2.1 建议的成功标准

1. 不设置任何新字段时，模型目录、请求预算、自动压缩和代理行为与 `v0.7.6` 完全一致。
2. 可以按模型分别覆盖**有效上下文、最大输出、自动压缩比例、是否使用全局代理**；设置持久化，可在界面恢复默认。
3. DSH 看到的模型能力与自动压缩计量使用同一套有效窗口 `W_eff`；上游请求 `max_tokens` 保护与网关 400/5xx 诊断则按第 0 节当前实现保持锚定目录真实上限，避免因本地软窗口误截断或误判超窗（早期调研曾评估是否同时收紧请求预算，已在 `0.7.7-pre` 解耦）。
4. 每个模型的代理规则在 HTTP、WebSocket、连接复用、HTTP 回退与失败检查中一致生效；模型之间的连接不能错误复用。
5. 设置页能解释真实效果和约束，而不是只收集三个数字。特别是压缩比例必须显示 DSH 实际会采用的触发阈值。

### 2.2 暂不包含

- 多个代理地址、每模型独立凭据或按账号分代理；本需求只讨论“是否对某个模型使用现有代理地址”。
- 插件自己实现摘要压缩。DSH 已有 `dsh-compaction-basic`，重复实现会与 DSH 的上下文计量、检查点和切换模型逻辑冲突。
- 自动推荐“最佳上下文”或自动调参；第一版只接受用户显式设置。
- 恢复 `0.7.0` 之前已经丢失的配置值，或恢复 `thinkingBudgets` 等旧功能。
- 第一版顺带重做 DSH Go 原生控制台。Web 设置是首选入口，移动端面板另行评估（见 5.4）。

### 2.3 术语（本文建议口径，仍需确认）

| 记号 | 含义 | 建议口径 |
| --- | --- | --- |
| `W` | 有效上下文窗口 | 与 DSH `contextWindow` / 模型目录一致：**输入 + 输出的总预算**，不是“输入 200K 后还能再输出 32K” |
| `O` | 最大输出 | 一次普通回复的默认输出上限，不是保证每次都能输出这么多；剩余窗口不足时仍会夹紧 |
| `H` | `headroomTokens` | DSH 压缩策略为输出预留之外额外保留的余量，默认 `65,536` |
| `r` | 压缩触发比例 | DSH `thresholdRatio`，`0 < r <= 1`；UI 可用百分数表示 |
| `T` | 实际触发阈值 | `floor(min(W × r, W − O − H))`，DSH 的 `thresholdTokens` |

## 3. 当前实现：与两个需求相关的部分

### 3.1 设置与历史字段

- 宿主配置在 [`src/host/config.ts`](../src/host/config.ts#L47-L93) 中由 Schemastery 定义；当前只有全局 `proxyURL`，没有按模型的预算或代理字段。
- `0.7.0` 清理旧字段时，[`removeRetiredSettings()`](../src/host/migrations.ts#L15-L22) 会从已保存的配置中删除 `modelLimits`。插件启动时还会通过配置编辑器把已保存配置里的这些字段移除。因此**旧覆盖值已经被清掉**，不能依赖复活旧字段找回用户原有设置。
- `src/shared/contracts.ts` 的 `OpencodeGoConfig` 是 Web 设置表单和宿主配置共用的契约；新增字段需要同时改 schema、类型、预设状态和客户端控制器。

### 3.2 模型信息和请求预算

- 适配器目前只在 `LlmResolvedModelInfo.context.contextWindow` 中上报目录里的 `contextWindow`，没有上报 `defaultMaxTokens`。见 [`adapter.ts`](../src/host/llm/adapter.ts#L237-L246)。
- 每次模型请求在 [`request.ts`](../src/host/llm/request.ts#L63-L87) 中计算：

  ```text
  estimated = contextBudget(options).tokens
  room = max(minRoom, model.contextWindow − estimated − 4096)
  max_tokens = min(requestedMaxTokens ?? model.maxTokens, room)
  ```

  其中 `contextBudget()` 会优先使用历史里最近一次由本插件产生的回复所记录的 usage 作为锚点，避免长会话估算低估；细节见 [`context-budget.zh.md`](context-budget.zh.md)。
- 这两层是分开的：如果只改模型信息里的窗口而不改请求预算，DSH 的上下文计量会按新窗口触发压缩，但插件仍可向上游送出更大的请求；反过来只改请求夹紧，DSH 仍会按旧窗口到很晚才压缩。
- `maxTokens` 目前还受协议下限影响：Responses/WebSocket 路径至少保留 16 token；标题请求还有自己的输出预留。这些约束在引入按模型覆盖时不能丢。
- 模型信息变化后，如果需要让 DSH 的模型缓存/选择器刷新，还必须检查 [`route-sync.ts`](../src/host/route-sync.ts) 用于判断何时发布 `llm/models-updated` 的 settings key 是否包含新字段。

### 3.3 自动压缩：它属于 DSH，不属于本插件

本机 DSH `0.3.0-rc.4` 中：

- `dsh-base` 默认挂载 `compaction-basic`（插件 id 恰好也是 `compaction-basic`）；`command-compact` 提供 `/compact`。
- `dsh-compaction-basic` 的默认策略为：`thresholdRatio = 0.8`、`headroomTokens = 65536`、`retainRatio = 0.16`。按它解析出的压力阈值是：

  ```text
  thresholdTokens = floor(min(W × thresholdRatio, W − O − headroomTokens))
  ```

  其中 `O` 取自最新请求头的 `maxTokens`；如果调用方没带，再看适配器的 `defaultMaxTokens`，否则为 0。
- 它原生支持 `modelPolicies`：按精确的 `{ provider, model }` 覆盖 `thresholdRatio`、`headroomTokens`、`retainRatio`、`retainTokens`、`maxTokens`（摘要输出预算）、摘要目标等。`provider` 必须是 `dsh-opencode-go`。
- `0.3.0-rc.1` 和 `0.3.0-rc.2` 的 npm 包中也能检索到 `modelPolicies` / `thresholdRatio` / `headroomTokens` 字段；本次对旧版只做了静态字段核对，未做行为验证。
- `compaction-basic` 的配置是在构造时解析的，未声明为 Settings 的 volatile 字段；DSH 的 `settings` 表单只暴露 volatile 字段。因此它不能像本插件自己的设置一样直接通过 `ConfigForm` 改。
- DSH 提供宿主服务 `ctx.configEditor`：可读取 profile 配置并调用 `edit()` 把整份配置写回 profile patch（或 home patch），再经 Loader 协调。它要求调用方保留想保留的整个配置块并处理失败；改完会走配置重载路径，**重载是否会影响正在生成的回复需要单独验证**。

#### 一个关键数字例子

假设用户设置 `W = 200,000`、`O = 32,000`、`r = 0.6`，并且按正规做法把 `O` 作为该模型的默认输出上限告诉 DSH。DSH 默认 `H = 65,536` 时：

```text
T = floor(min(200000 × 0.6, 200000 − 32000 − 65536))
  = floor(min(120000, 102464))
  = 102,464   // 约 51.2%
```

也就是说，这时填 60% 和 80% 都会在约 102K 触发。要把“约 60% 触发”真正兑现成 120K，需要同时让该模型的 `W − O − H` 不小于 120K（也就是把该模型的有效余量压到 48K 以下）。

此外，DSH 对 `modelPolicies[].maxTokens` 有继承关系：只在该模型策略里设置 `headroomTokens` 而没有全局 `maxTokens` 时，摘要输出预算会跟着该值变小。若为压缩比例改余量，必须同时保证摘要输出预算仍然合理，并避免影响其他模型。

### 3.4 代理：现有实现是“全局一个地址”

- 全局字段 `proxyURL` 见 [`config.ts`](../src/host/config.ts#L80-L84)。它的说明明确覆盖“对话、模型目录与额度查询”。
- HTTP 请求通过 `transport.forProxy(config.proxyURL)` 取 fetch 实现；模型目录、额度、用量、连接探测也使用同一全局代理。未设置时走直连。
- `ProxyTransport` 当前只维护**一个** `current` dispatcher；请求切换到另一个地址（或直连）时会 retire 旧 dispatcher。见 [`transport.ts`](../src/host/transport.ts#L34-L63)。同进程里同时存在直连与代理请求时，这个结构会反复创建/关闭连接，且可能影响留存的 WebSocket/连接。
- WebSocket 连接由 `Inference` 管理，代理地址参与连接 key 和降级状态：
  - `networkKey` 包含 `config.proxyURL`（[`inference.ts`](../src/host/llm/inference.ts#L660-L666)）。
  - WS 连接 key 包含 `config.proxyURL`（[`inference.ts`](../src/host/llm/inference.ts#L925-L939)），连接时也取 `config.proxyURL`。
  - 失败回退 HTTP 后的粘性标记按网络 key 记录。
- [`adapter.ts`](../src/host/llm/adapter.ts#L48-L53) 的 `assertGoNetwork()` 和 [`failover.ts`](../src/host/llm/failover.ts) 也会比较 `proxyURL` 判断一条已准备/已尝试的请求是否仍属于同一网络。
- 目录、额度、用量和探测都不带“哪个模型”的上下文：目录是一次列出全部模型，额度是账号级。**按模型代理无法自然覆盖这些请求**，只能继续用全局代理或走直连。

### 3.5 已有前端入口

- 设置页在 `ModelEditor.tsx` 中做成“左模型列表 + 右选中模型详情”的双栏（[`ModelEditor.tsx`](../src/client/settings/ModelEditor.tsx#L212-L253)）；右侧当前只有只读的 `ModelDetails`（目录上下文、最大输出、价格等）。
- 高级设置页有全局 base URL、传输协议、代理地址和探测按钮（[`Advanced.tsx`](../src/client/settings/Advanced.tsx#L187-L237)）。
- `src/client/settings/controller.ts` 用 `ConfigForm` 读写插件自己的设置；模型显隐、自动启用等立即保存，其他字段为暂存后保存。
- Web 客户端通过 `src/shared/rpc.ts` / `src/host/remotes.ts` / `src/client/remotes.ts` 这一套 Typert RPC 和宿主通信。`configEditor` 是宿主端服务，**不能在浏览器里直接调用**。

## 4. 建议方案（供评估，不是已决定的实现）

### 4.1 模型覆盖表与有效预算

建议新增一份按模型 ID 的覆盖表，暂称 `modelOverrides`（不要直接复活已被迁移删除、语义也不完整的旧 `modelLimits`）。每个模型可包含：

```text
modelOverrides: {
  [modelId]: {
    contextWindow?: number,   // 有效上下文覆盖
    maxTokens?: number,       // 最大输出覆盖
  }
}
```

压缩比例建议不重复存在这张表里，理由见 4.2；代理是否使用建议另存在同一份覆盖表的 `proxy` 字段或独立结构，按 4.3 的交互决定。

#### 上下文

- 有效值 `W_eff = min(目录 contextWindow, 用户设置)`；目录未提供上限时允许用户填一个正整数，目录限制仍是最终上游硬上限。
- 用户设置**只允许收紧**，不能超过目录值。目录值后来变小（模型降级）时，以更小的目录值为准；用户覆盖仍保留，目录恢复后重新生效。
- 模型中暂时下架时建议保留覆盖记录，重新出现时恢复生效；不在刷新目录时静默删除。
- 修改 `W_eff` 会直接影响 DSH 读到的 `LlmResolvedModelInfo.context.contextWindow`（上下文进度条、自动压缩基准与切模型判断）；上游请求保护 `room` 与网关 400 诊断在 `0.7.7-pre` 中保持使用目录真实上限，不因本地软窗口干扰上游模型能力。

#### 最大输出

- 有效值 `O_eff = min(目录 maxTokens, 用户设置)`；留空维持当前行为（适配器不额外声明 `defaultMaxTokens`）。
- 建议把用户设置的 `O_eff` 通过 `defaultMaxTokens` 交给 DSH，使请求头、Token 计量和压缩计算知道它；普通对话请求仍受剩余窗口夹紧（`min(O_eff, room)`），因此它是**上限，不是下限**。
- 是否连 DSH 显式给了自己 `maxTokens` 的标题/摘要请求也压到 `O_eff`，需要确认。当前 DSH 压缩摘要的默认预算是 65,536；若机械压到 32,000 可能影响摘要质量。我倾向只把该值作为普通回复的默认上限，辅助请求保留 DSH 自己的预算。
- 该选择会反过来进入 3.3 的压缩公式（`O` 变大时，DSH 会因输出预留而更早压缩或要求更小余量），所以界面的“实际触发点”必须按最终契约计算，而不是只按百分比。

#### 验证与边界

- 所有 token 输入都须为正整数；做上限检查；`W_eff` 必须为 `O_eff` 和必要的协议下限留出空间；具体最小差需结合 DSH 压缩的 `W − O − H > 0` 与插件 `CONTEXT_MARGIN = 4096` 验证。
- 比例按整数百分比输入，内部转换成 `0 < r <= 1` 的小数；DSH 还要求保留预算（默认 `retainRatio = 0.16`）小于阈值比例，否则配置校验失败。
- 如果用户只改小上下文/输出、不填比例，也可能让 DSH 当前默认余量不再合法（例如 `W − O` 不超过默认余量）。这种情况保存时必须报可理解的错误，或者由插件为该模型自动补齐压缩策略；不能在 DSH 里留下一个一使用就报错的模型。
- 错误显示在具体字段旁，不能只给全局保存失败；保存失败不能悄悄改成另一个成功值。

### 4.2 压缩比例：把 DSH 现有策略接进来

#### 方案 A：插件托管 `compaction-basic.modelPolicies`（推荐，但耦合最重）

1. 通过宿主 `ctx.configEditor.configuration()` 找到唯一的 `@deepseek-ai/dsh-compaction-basic` 条目；没有或找不到就禁用比例输入并说明原因，不擅自换压缩器。
2. 读取当前策略（含全局值和其他手工 `modelPolicies`），只为 `provider: 'dsh-opencode-go'` 的当前模型计算改动。
3. 写回时保留所有其他模型、其他 provider、其他字段；用 `configEditor.edit()` 提交。因为 DSH 的 patch 是整块替换语义，不能只往 `modelPolicies` 里塞一个条目而丢掉现有配置。
4. 若要让“填 60% 就约 60% 触发”，需把该模型的 `thresholdRatio` 设为目标，并在 DSH 的 `W − O − H` 先于比例生效时，**只为该模型**调整 `headroomTokens`（目标是 `T = floor(W_eff × r)`），同时显式处理继承自 headroom 的摘要 `maxTokens`，不能让它悄悄从 65,536 降到 48K。
5. 用户清除比例时，只删除本功能为该模型添加的阈值/余量覆盖；恢复 DSH 全局默认或用户手工策略。不得覆盖用户自己写的无关 `modelPolicies`；发现无法安全合并（例如同模型的手工 headroom 与需要值冲突）时明确报错。
6. 界面同时显示 `T` 的实际 token 数（以及必要时“DSH 余量使其更早触发”的提示），不只显示百分比。

代价与需要验证的点：

- 这是改 DSH 核心插件配置，跨插件耦合；依赖 `compaction-basic` 的配置字段和 `configEditor` 行为。DSH 版本升级后要回归测试。
- 写配置会走 Loader 重载路径；`compaction-basic` 不是 volatile 配置。保存时是否中断正在进行的摘要/对话、如何避免重复重载，需要实际验证并设计提示。
- 多个并发保存或用户同时手工编辑 `cordis.patch.yml` 时，需要配置编辑器锁/冲突处理，并给前端明确反馈。
- 一次保存跨越插件配置与 DSH 配置两份存储，没有天然事务；要么先验证再分步写并对失败做幂等重试，要么明确告知用户“上下文和最大输出已保存，压缩比例失败”。

#### 方案 B：插件只负责上下文与最大输出，比例只给配置片段

- 不读也不写 DSH 的配置；前端或文档生成 `cordis.patch.yml` 的 `modelPolicies` 示例，由用户自己保存并重启/重载。
- 优点：不碰 DSH 核心配置；风险最低，改动小。
- 缺点：设置页不是一个完整闭环，用户仍要理解 DSH 配置和余量公式，无法做到 issue 所期待的“按模型设置三件事”；也不能校验用户手写后的比例是否和模型对应。

#### 不推荐：通过虚报 `contextWindow` 模拟压缩比例

可以让 DSH 看到一个缩小后的 `W`，试图借默认 `thresholdRatio` 间接得到目标阈值。但公式含 `H` 和 `O`，缩放不是线性的，会扭曲 token 计量、上下文条和模型切换判断；同一个数字还很难表达给用户。不采用。

### 4.3 按模型代理

#### 建议的交互和语义

- 只保留一个全局 `proxyURL`；它不是每模型的 URL 池。
- 新增全局“代理应用范围”：**全部模型**（默认，和现在的行为一致）或**仅选定模型**。
  - 选“全部模型”：所有模型继续使用现有代理。
  - 选“仅选定模型”：只有在该模型详情打开“走代理”的模型才使用 `proxyURL`，其他模型直连。
- 选“仅选定模型”后，在选中模型的详情里显示“走代理”开关；全局 URL 为空时禁用并提示先填代理地址。
- 影响范围：模型级推理请求（HTTP、WebSocket，以及通过该模型路由的标题/摘要等调用）按该模型的规则；模型目录、账号额度/用量、连接探测不是模型级，继续遵循现有全局代理行为，并在文案中写明。
- 如果还想要“全局都走代理，但某个模型单独直连”，需要把模型设置升级为“跟随全局 / 走代理 / 直连”三态；这是产品选择，见第 7 节。

#### 需要改的技术路径

1. 定义统一的“有效代理地址”解析（模型 id + 配置 → 地址或空）。所有模型级网络路径只从这里取。
2. 重做 `ProxyTransport` 的连接缓存：按规范化后的代理地址（含直连桶）缓存 dispatcher；不能在某次直连请求时 retire 所有代理 dispatcher。全局地址变更、销毁、旧连接排空须有明确生命周期；缓存 key 不能记录/泄漏 URL 里的代理凭据。
3. `Inference` 的 WS 连接 key、`networkKey`、HTTP 回退粘性状态、空闲/关闭范围、`connectSocket` 都改为有效代理；同一会话切换模型/修改规则时旧连接不得复用。
4. `assertGoNetwork`、`failover` 的一致性检查和诊断中的代理字段改用有效代理。`redaction` 要继续隐藏代理认证信息。
5. 目录缓存仍按全局 `baseURL + proxyURL` 失效，不按模型规则失效；额度、用量、探测仍传全局代理。
6. 浏览器只读写“模型规则”这类设置；不需要接触代理凭据。代理 URL 仍然只存在现有全局字段里。

## 5. 前端改动提案

### 5.1 模型页：右侧详情中的“自定义模型限制”

保持现有“左列表 + 右详情”布局，不新增标签页。在 `ModelDetails` 之后增加一个可展开的卡片（仅在加载到设置后显示）：

```text
目录规格：上下文 1,000,000 · 最大输出 384,000

自定义模型限制                                   [已自定义]
有效上下文   [ 200000 ] tokens   留空 = 1,000,000
最大输出     [  32000 ] tokens   留空 = 目录上限
自动压缩     [     60 ] %       实际约在 120,000 tokens 触发
                                （按 DSH 当前策略计算）
                              [恢复目录默认]  [保存]
```

- 字段留空表示继承目录/全局；输入框的 placeholder 可以显示当前继承值。
- 只有填写过覆盖值的模型才在左侧列表显示轻量“已自定义”标记。“排序/筛选 → 更多筛选 → 已自定义”可以筛出这些模型，并可与“已开/已关”、近 7 天、已弃用组合；压缩策略不可读时只统计自定义上下文并显示提示。
- 修改三项后点“保存”一起提交，而不是边输入边生效。尤其比例会改 DSH 配置并可能触发重载，需要把保存的可见后果说明白。
- “恢复目录默认”清空该模型的上下文/输出覆盖，并请求恢复它的压缩策略；不要误删用户的其他 DSH 设置。
- 模型被标记 `configurationMissing`、设置不可写、模型不在目录时，隐藏或禁用编辑并提供原因。
- 客户端应即时显示基本校验错误；宿主返回的 DSH 策略校验错误也必须展示在比例字段附近。

### 5.2 高级页：代理范围

在现有“网关与代理”区域保留代理地址输入框，并在其后加：

```text
应用于模型   ( 全部模型 )  ( 仅选定模型 )
提示：模型目录、额度、用量和连接探测不属于某个模型，仍使用这个代理地址。
```

选“仅选定模型”时，模型详情的“网络”分组显示“走代理”开关。也可以把开关一直展示，但在范围是“全部模型”时说明它会被全局范围覆盖；前者交互更简单。

### 5.3 控制器、RPC 与状态

- `OpencodeGoSectionState` 增加覆盖表/代理规则的投影；保存动作从组件局部状态移到 `controller.ts` 或一个独立 store，便于处理 loading、失败提示和设置刷新。
- 上下文/最大输出是插件自己的设置，可以在现有 `ConfigForm` 的写入路径上扩展；注意多个模型键的 set/unset 原子性和 revision 冲突。
- 压缩比例由宿主 `compaction-basic` 配置管理，需要通过 `src/shared/rpc.ts`、`src/host/remotes.ts`、`src/client/remotes.ts` 新增读取/保存 RPC（或等价的宿主接口）。客户端不能直接调用 `configEditor`。
- 需要区分状态：无 `compaction-basic` / 无 `configEditor` / 配置被更高层覆盖 / 保存中 / 保存失败。不可用时比例输入不能假装可以保存。
- `i18n/zh.ts` 和 `i18n/en.ts` 同步加文案；表单 label 与输入关联，错误和“实际触发值”用可读文本而不是只靠颜色提示。
- 前端测试补充：继承值 placeholder、输入超目录上限、比例使 DSH 校验失败、恢复默认、未安装压缩器时禁用、保存失败保留草稿。

### 5.4 DSH Go 原生面板

`src/host/dsh-go/console-views.ts` / `console.ts` 目前有自己的一套设置表单，不可能在未修改时自动出现新字段。Web 设置完成并能正常持久化后，可再决定是否把按模型限制接到原生面板。原生面板要做搜索/多模型表单会更重，第一版建议不做。

## 6. 影响面、分步实施建议

### 6.1 可能改动的模块

| 领域 | 可能涉及的模块 | 说明 |
| --- | --- | --- |
| 配置契约 | `src/shared/contracts.ts`、`src/host/config.ts` | 新覆盖表、校验、默认值；保留现有 `modelLimits` 的退役清理 |
| 模型信息与预算 | `src/host/llm/adapter.ts`、`request.ts`、`replay.ts`、`errors.ts`、`catalog.ts`、`route-sync.ts` | 一致地使用有效 W/O；刷新模型信息；保留现有 400001 锚点保护与输出夹紧 |
| 压缩策略桥 | `src/host/remotes.ts`、`src/shared/rpc.ts`、`src/client/remotes.ts`，可能新增一个小型宿主服务 | 读取/合并/写回 `compaction-basic.modelPolicies`，读取全局默认，校验实际阈值 |
| 代理传输 | `src/host/transport.ts`、`src/host/llm/request.ts`、`inference.ts`、`failover.ts`、`adapter.ts` | 多 dispatcher 缓存；有效代理；WS/回退/连接生命周期；一致性与诊断 |
| Web 界面 | `src/client/settings/ModelEditor.tsx`、`ModelDetails.tsx`、`Models.tsx`、`Advanced.tsx`、`controller.ts` 及新状态 | 新表单、保存/恢复、提示与状态 |
| 文案与测试 | 两份 i18n、`tests/host`、`tests/client` | 覆盖校验、公式、合并、代理隔离与 UI 行为 |

### 6.2 建议拆分

这两个需求可以共用“按模型覆盖”的设置容器和模型详情 UI，但后端风险相互独立，建议分两次变更评估/合入：

1. **PR A（#195 模型预算）**：覆盖表 + 有效 W/O 进入模型信息与请求预算；压缩策略读取/合并/写回；模型详情 UI 与显示实际阈值；测试。
2. **PR B（#194 按模型代理）**：范围设置 + 模型走代理开关；transport/inference/cache 的按模型有效代理；HTTP/WS/回退测试。
3. **可选后续**：DSH Go 原生面板、三态代理、更多覆盖（不纳入本次）。

若 PR A 想进一步缩小风险，可先落“上下文 + 最大输出 + 只读实际压缩阈值提示”，再单独评估是否授权插件写 DSH 压缩配置。但这不是完整满足 #195。

### 6.3 验收与验证清单

- [ ] 默认配置（不存在新字段/全为空）下行为不变；已有旧配置迁移不报错。
- [ ] 覆盖值保存后重启仍在；按模型隔离；清除后恢复目录值和 DSH 默认。
- [ ] 修改 W/O 后，模型信息、token meter、请求夹紧、诊断/错误阈值一致；catalog 本身仍保留原始值。
- [ ] 设置后跨 `contextWindow` 边界不会发出超过上游上限的请求；原有 400001 防护、图片限制、标题预算仍通过。
- [ ] 压缩策略写回保留其他 provider/模型/字段；无 `compaction-basic` 时功能降级且有明确 UI。
- [ ] 用 `W=200K, O=32K, r=60%` 验证实际阈值计算与 DSH 行为一致；验证默认余量下“更早触发”的提示和可选精确实现。
- [ ] 同一会话交替使用“走代理”和“直连”模型时，HTTP 与 WebSocket 各走正确路径，不复用对方连接/回退状态；代理改动后旧连接按约定清理。
- [ ] 代理 URL 含账号密码时日志、错误和前端都不回显；目录/额度仍按现有全局代理规则。
- [ ] `npm run verify`（构建、类型检查、源码检查、测试、安装/离线包检查）通过；按仓库发布流程更新版本号和 `.tgz`。

## 7. 待确认的产品/技术决策

以下问题没有“默认正确”的答案，需在动手前选定：

1. **上下文口径**：按 DSH 语义把 W 解释为“输入 + 输出的总窗口”，还是用户把 W 理解为“输入预算”并额外保留 O？建议前者，以免与目录、token meter 和压缩公式冲突。
2. **压缩比例要多精确**：选择方案 A 并管理该模型的 `headroomTokens`，让 60% 真正约等于 `0.60 × W`；还是只写 `thresholdRatio`，接受 DSH 余量导致更早触发并在界面展示实际值？
3. **是否允许插件改写 DSH 核心压缩配置**：接受 `configEditor` 写入、重载和版本耦合；还是只做指导型配置片段（方案 B）？
4. **最大输出覆盖的范围**：只影响普通回复默认上限，还是也压低 DSH 显式指定预算的摘要/标题请求？建议前者。
5. **代理 UI**：用“全局范围（全部/仅选定）+ 每模型开关”，还是“跟随全局/走代理/直连”三态？建议先做前者，但若必须支持“全局代理，个别模型直连”则后者。
6. **代理影响范围**：只让模型推理请求按模型规则，目录/额度/探测继续全局代理是否可接受？这些请求无法按模型归属。
7. **首版平台**：只做 Web 设置页，还是同时做 DSH Go 原生面板？
8. **拆分**：是否按 6.2 拆成两个 PR，先小范围验证上下文/输出/代理核心再决定压缩策略的写回方式？

## 8. 参考

- 上游需求：[#195](https://github.com/Duskriver/dsh-opencode-go/issues/195)、[#194](https://github.com/Duskriver/dsh-opencode-go/issues/194)
- 本地上下文预算说明：[`context-budget.zh.md`](context-budget.zh.md)
- 本机 DSH `0.3.0-rc.4` 安装包内：`@deepseek-ai/dsh-compaction-basic` 的 `README.zh.md`、`src/config.ts`、`src/index.ts`；`@deepseek-ai/dsh-compaction` 的 `src/index.ts`；`@deepseek-ai/dsh-base/cordis.patch.yml`（默认挂载 `compaction-basic`）；`@deepseek-ai/dsh-config-editor` 的 `README.md` / `src/index.ts`。
- DSH 文档：`docs/subsystems/compaction.zh.md`（随安装包提供）。
- 基线检查：`main` 与 `upstream/main` 均指向 `0137975`；调研期间未改源码。
