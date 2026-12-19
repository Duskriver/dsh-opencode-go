# 上下文预算与回放用量

[English](context-budget.en.md)

本文说明 `dsh-opencode-go` 如何估算每次请求的提示词 token、计算 `max_tokens`，以及长会话在 DSH 修剪工具结果后为何可能撞上上游窗口上限；同时记录锚点修复（[issue #185](https://github.com/Duskriver/dsh-opencode-go/issues/185)）与长会话排障方法。

## 1. 两个数字：估算的提示词与剩余输出预算

每次调用模型前，插件需要给 `max_tokens` 一个不会让 `prompt + max_tokens` 超过模型窗口的值。插件本地不做精确 tokenizer，因此在 `src/host/llm/replay.ts` 的 `contextBudget()` 里按以下方式估算提示词 token：

1. 累计字符数 `chars`：`system` 长度 + `JSON.stringify(tools)` 长度 + 每条消息 content 的字符数（`text`/`reasoning` 取 text 长度；`tool-call` 取 name + arguments + id 长度；未 offload 的 `image` 取 `attachmentId` 长度）。
2. 在历史里找最近一条由本插件产生的 assistant 消息，其 `source.replayState.response`（`kind: "opencode-ai"`、`version: 1`）记录了上次 API 返回的 `usage.totalTokens`，以及生成该回复时的累计字符数 `contextChars`。
3. 以该实测值为锚点：`tokens = usage.totalTokens + ceil((chars − contextChars) / 4)`。

`src/host/llm/request.ts` 随后计算：

```
room       = max(minRoom, model.contextWindow − budget.tokens − 4096)
max_tokens = min(requestedMaxTokens ?? model.maxTokens, room)
```

其中 `CONTEXT_MARGIN = 4,096`。正常步骤里锚点每轮更新，实测 prompt 与估算只差几千 token；`prompt + max_tokens` 稳定在约 99.6 万（对 1,000,000 的目录窗口），对上游真实窗口约 `2^20 = 1,048,576` 仍留有约 5 万 token 余量。

## 2. 故障：DSH 修剪旧工具结果后，估算掉到 47 万

DSH 的 `standard` / `ptc` 预设挂载 `dsh-compaction-tool-result-pruner`。当 DSH 的压缩压力（默认 `0.8 × contextWindow = 800,000`）被触发时，修剪器会先改写超长旧 `tool/result`：保留头 4,096 字符 + 标记 + 尾 1,024 字符（阈值 8,192 字符），并追加 `compaction/prune` 影子价事件。如果修剪后 DSH 自己的压力估算降到阈值以下，就跳过摘要——会话表面只变短，没有压缩检查点。

修复前，`contextBudget()` 的锚点条件包含 `response.contextChars === chars`（精确相等）。修剪把更早的工具结果改短后，走到最后一条 assistant 消息时累计的 `chars` 变小，不再等于其记录的 `contextChars`；旧代码于是跳过锚点，退化回 `ceil(chars / 4)`。

以 2026-12-19 的一次真实会话为例（DSH 0.3.0-rc.4，插件 0.7.3，`dsh-opencode-go/deepseek-v4.1-flash`，`reasoningEffort: max`）：

| 项 | 数值 |
|---|---:|
| 最后一次成功回复的 usage | `totalTokens = 800,706`（prompt 799,219 + output 1,487） |
| 该回复记录的 `contextChars` | 1,942,408 |
| 12:52:52 修剪 5 条旧工具结果 | 69,770 → 25,795 字符（−43,975） |
| 修剪后新增 1 条 601 字符工具结果 → `chars` | 1,899,034 |
| 旧逻辑（`ceil(chars/4)`）估算 | 474,759（低估 315,104） |
| 锚点外推估算 | `800,706 + ceil(−43,374 / 4)` = 789,863 |
| 旧逻辑算出的 `max_tokens` | `min(384,000, 1,000,000 − 474,759 − 4,096)` = **384,000** |
| 正确 `max_tokens` | `1,000,000 − 789,863 − 4,096` = **206,041** |
| 真实 `prompt + max_tokens` | 约 790,000 + 384,000 ≈ **1,174,000** > 1,048,576 |

严格校验上游节点对 `prompt_tokens + max_tokens` 超过约 2^20 的请求返回：

```
HTTP 400 [400001] The request is invalid: request parameters are malformed. Please check the request body.
```

修复前 `max_tokens=384000` 是常见值；只要估算掉回 `chars/4` 且上下文已约 79 万 token，就会命中。失败后没有新的 assistant 消息，`replayState` 仍停在修剪前，**之后每次重发都复算成 384,000**；且该文案不含 overflow 关键词，`gatewayCode()` 归类为 `INVALID_REQUEST`（不在默认 `retryableCodes` 中，不触发 DSH 溢出压缩恢复），所以会话卡死。

（2026-12-18 06:09 也发生过同型估算失效：`chars` 从 2,570,254 降到 2,212,948，旧估算 553,237、`max_tokens=384,000`；但当时 prompt 只有 746,102，`746,102 + 384,000 = 1,130,102` 落在不严格校验/容量更大的上游节点上而成功。）

## 3. 修复：保留回放用量锚点

`src/host/llm/replay.ts` 的 `contextBudget()` 现在：

- 仍要求 `response.kind === 'opencode-ai'`、`version === 1`、`model`/`provider` 与本次请求一致，且 `usage.totalTokens` 为正安全整数。
- `contextChars` 只要求是非负有限数值，不再要求与当前 `chars` 相等；用它作为锚点位置 `measuredAt`，计算 `usage.totalTokens + ceil((chars − measuredAt) / 4)`。
- 校验 `response.contentKey === contentKey(message.content)`：被编辑过的 assistant 内容（签名不匹配）不当作锚点，继续走 `ceil(chars/4)`。
- 返回 `max(锚点外推, ceil(chars/4))`，任何情况下不低于字符密度下限；没有锚点或旧版记录缺少 `contextChars` 时与原来一致，返回 `ceil(chars/4)`。

效果（同一组真实数字）：

| 场景 | 修复前 `tokens → max_tokens` | 修复后 `tokens → max_tokens` |
|---|---|---|
| 修剪后首次请求（`chars = 1,899,034`） | 474,759 → 384,000 | **789,863 → 206,041** |
| 下一次重试（+332 字符用户消息） | 474,842 → 384,000 | **789,946 → 205,958** |
| 正常步骤（`chars == contextChars`） | 800,706 → 195,198 | 800,706 → 195,198（不变） |
| 编辑过的 assistant 回复 | `ceil(chars/4)` | `ceil(chars/4)`（不变） |
| 旧版记录缺少 `contextChars` | `ceil(chars/4)` | `ceil(chars/4)`（不变） |

修复后 `prompt + max_tokens ≈ 995,904`，回到所有历史成功步骤的同一水位（99.6 万–99.9 万），低于 2^20。

## 4. 测试与验证

- `tests/host/conversion.spec.ts`：`context budget replay anchors` 覆盖修剪后锚点外推（1,899,034 → 789,863）、加用户消息后的重算（→ 789,946）、锚点仍相等时结果不变、编辑内容/缺少 `contextChars` 回退到 `ceil(chars/4)`、锚点外推低于下限时取 `ceil(chars/4)`。
- `tests/host/adapter.spec.ts`：`bounds max_tokens after %s instead of clamping a short request to one token` 更新了 compaction/pruning/system/tools/response/legacy 六种变化下短请求的 `max_tokens` 断言：前四种保留锚点并扣除字符差（仍远大于 1 token），后两种继续回退到字符密度估算；新增 `clamps max_tokens from the replayed usage anchor after pruning a CJK-heavy context`，用 1,000,000 窗口 / 384,000 输出模型，模拟 1,942,408 → 1,899,034 字符的修剪，断言发往网关的 `max_tokens` 为 206,041。
- 全量检查：`npm run verify`（编译、类型检查、源码策略、全部测试、加载/安装与离线包比对）。

## 5. 排障与已知边界

- **已经卡在 400001 的会话**：在对话框中发送 DSH 内置 `/compact`（它会发出摘要请求；摘要输出上限为 65,536，不会按 384,000 预留，因此可成功），完成后再重发；或新建会话交接。不要在此状态下反复“重试/继续”。
- **估算仍是估算**：新增内容的 4 字符/token 对中文、推理文本可能略低估（实测正常步骤差异 ≤3,317 tokens）；`CONTEXT_MARGIN=4,096` 与目录窗口 `1,000,000` 对上游 2^20 留下的余量足够覆盖。若未来模型/路由窗口不同，以实际 `contextWindow` 与上游错误为准。
- **错误归类**：`[400001] ... request parameters are malformed` 目前不会被 `gatewayCode()` 识别为 `CONTEXT_WINDOW_EXCEEDED`（它不含溢出关键词，也不是 31 字节 `{"model":...}` 存根）；本修复从源头避免发出超限请求体。若其它原因仍返回该错误，按上下文超限处理：`/compact` 后重试。
- **不同路由/节点限制不一致**：OpenCode Go 同一模型可能由多个上游提供，目录标称 1,000,000 与部分节点的真实 `2^20`（或更低）不一致；长会话请定期 `/compact` 或开新会话，不要长期贴着上限运行。

## 参考

- DeepSeek Harness 讨论 [#9434](https://github.com/deepseek-ai/deepseek-harness/discussions/9434)：`prompt_tokens + max_tokens > 2^20` 时上游 400 的独立复现与直接回放（同一请求体把 `max_tokens` 夹到剩余空间后返回 200）。
- OpenCode 问题 [#50761](https://github.com/anomalyco/opencode/issues/50761)、[#43797](https://github.com/anomalyco/opencode/issues/43797)、[#43751](https://github.com/anomalyco/opencode/issues/43751)：OpenCode Go 路由相关的上下文/输出上限差异与 31 字节错误体。
- 本仓库 issue [#185](https://github.com/Duskriver/dsh-opencode-go/issues/185)。
