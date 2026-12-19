# Context budget and replay usage

[简体中文](context-budget.zh.md)

This document explains how `dsh-opencode-go` estimates prompt tokens and derives `max_tokens` for each request, why a long session can hit the upstream window limit after DSH prunes tool results, and what changed in the replay-anchor fix ([issue #185](https://github.com/Duskriver/dsh-opencode-go/issues/185)). It also covers recovery for a session that is already stuck.

## 1. Two numbers: estimated prompt and remaining output budget

Before every model call the plugin has to choose a `max_tokens` that keeps `prompt + max_tokens` inside the model window. The plugin has no exact local tokenizer, so `contextBudget()` in `src/host/llm/replay.ts` estimates prompt tokens as follows:

1. Accumulate `chars`: `system` length + `JSON.stringify(tools)` length + the content length of every message (`text`/`reasoning` use the text length; `tool-call` adds name + arguments + id; an image that is not offloaded adds its `attachmentId` length).
2. Find the latest assistant message produced by this plugin whose `source.replayState.response` (`kind: "opencode-ai"`, `version: 1`) records the last API `usage.totalTokens` together with `contextChars`, the accumulated character count when that response was generated.
3. Anchor on that measurement: `tokens = usage.totalTokens + ceil((chars − contextChars) / 4)`.

`src/host/llm/request.ts` then computes:

```
room       = max(minRoom, model.contextWindow − budget.tokens − 4096)
max_tokens = min(requestedMaxTokens ?? model.maxTokens, room)
```

`CONTEXT_MARGIN` is `4,096`. In a normal step the anchor is refreshed on every turn and the estimate stays within a few thousand tokens of the actual prompt. `prompt + max_tokens` settles around 996k against the catalog window of 1,000,000, leaving roughly 50k tokens of headroom below the real upstream window of about `2^20 = 1,048,576`.

## 2. The failure: after DSH prunes old tool results the estimate drops to 474k

The DSH `standard` / `ptc` presets mount `dsh-compaction-tool-result-pruner`. When DSH compaction pressure fires (default `0.8 × contextWindow = 800,000`), the pruner first rewrites oversized old `tool/result` content: it keeps the first 4,096 characters + a marker + the last 1,024 characters (threshold 8,192 chars) and appends a `compaction/prune` shadow-price event. If DSH's own pressure estimate falls below the threshold after pruning, summarization is skipped — the surface gets shorter without a compaction checkpoint.

Before the fix, `contextBudget()` accepted an anchor only when `response.contextChars === chars` exactly. Once pruning shortened earlier tool results, the running `chars` at the latest assistant message was smaller than its recorded `contextChars`; the old code skipped the anchor and fell back to `ceil(chars / 4)`.

Real session on 2026-12-19 (DSH 0.3.0-rc.4, plugin 0.7.3, `dsh-opencode-go/deepseek-v4.1-flash`, `reasoningEffort: max`):

| Item | Value |
|---|---:|
| Usage of the last successful response | `totalTokens = 800,706` (prompt 799,219 + output 1,487) |
| Recorded `contextChars` of that response | 1,942,408 |
| Pruner rewrote 5 old tool results at 12:52:52 | 69,770 → 25,795 chars (−43,975) |
| One new 601-char tool result appended → `chars` | 1,899,034 |
| Old estimate (`ceil(chars/4)`) | 474,759 (315,104 too low) |
| Anchor-projected estimate | `800,706 + ceil(−43,374 / 4)` = 789,863 |
| Old `max_tokens` | `min(384,000, 1,000,000 − 474,759 − 4,096)` = **384,000** |
| Correct `max_tokens` | `1,000,000 − 789,863 − 4,096` = **206,041** |
| Real `prompt + max_tokens` | about 790,000 + 384,000 ≈ **1,174,000** > 1,048,576 |

Strict upstream nodes reject `prompt_tokens + max_tokens` above roughly `2^20` with:

```
HTTP 400 [400001] The request is invalid: request parameters are malformed. Please check the request body.
```

`max_tokens=384000` is the value the plugin sends whenever its estimate collapses back to `chars/4` on a context that already holds ~790k tokens. After the failure no new assistant message is produced, so `replayState` stays at the pre-prune anchor and **every retry computes 384,000 again**. The message contains no overflow wording, so `gatewayCode()` classifies it as `INVALID_REQUEST` (not in the default `retryableCodes`, and DSH's overflow → compact → retry recovery is not triggered), leaving the session stuck.

(The same estimate failure already happened on 2026-12-18 06:09: `chars` dropped from 2,570,254 to 2,212,948, the old estimate was 553,237 and `max_tokens=384,000`. The prompt was only 746,102 then, so `746,102 + 384,000 = 1,130,102` happened to land on a lenient or larger upstream node and succeeded.)

## 3. The fix: keep the replay usage anchor

`contextBudget()` in `src/host/llm/replay.ts` now:

- Still requires `response.kind === 'opencode-ai'`, `version === 1`, matching `model`/`provider`, and a positive safe-integer `usage.totalTokens`.
- Accepts `contextChars` as any finite non-negative number; it no longer has to equal the current `chars`. It is used as the anchor position `measuredAt`, giving `usage.totalTokens + ceil((chars − measuredAt) / 4)`.
- Verifies `response.contentKey === contentKey(message.content)`: an edited assistant message (signature mismatch) is not used as an anchor and keeps the `ceil(chars/4)` fallback.
- Returns `max(anchor projection, ceil(chars/4))`, never below the plain char-density floor. Without an anchor, or for a legacy record without `contextChars`, it behaves as before and returns `ceil(chars/4)`.

Results on the same real numbers:

| Case | Before: `tokens → max_tokens` | After: `tokens → max_tokens` |
|---|---|---|
| First request after pruning (`chars = 1,899,034`) | 474,759 → 384,000 | **789,863 → 206,041** |
| Next retry (+332 chars of user messages) | 474,842 → 384,000 | **789,946 → 205,958** |
| Normal step (`chars == contextChars`) | 800,706 → 195,198 | 800,706 → 195,198 (unchanged) |
| Edited assistant response | `ceil(chars/4)` | `ceil(chars/4)` (unchanged) |
| Legacy record without `contextChars` | `ceil(chars/4)` | `ceil(chars/4)` (unchanged) |

With the fix `prompt + max_tokens ≈ 995,904`, matching the level of every earlier successful step (996k–999k) and staying below `2^20`.

## 4. Tests and verification

- `tests/host/conversion.spec.ts`: `context budget replay anchors` covers the anchor projection after pruning (1,899,034 → 789,863), the recalculation after user messages (→ 789,946), unchanged results when the anchor still matches, fallback to `ceil(chars/4)` for edited content / missing `contextChars`, and the floor when the projection is lower than char density.
- `tests/host/adapter.spec.ts`: `bounds max_tokens after %s instead of clamping a short request to one token` updates the `max_tokens` assertions for compaction/pruning/system/tools/response/legacy: the first four keep the anchor and subtract the pruned character delta (still far above 1 token), while edited responses and legacy records keep the density fallback. The new test `clamps max_tokens from the replayed usage anchor after pruning a CJK-heavy context` uses a 1,000,000-window / 384,000-output model, simulates a 1,942,408 → 1,899,034 char prune, and asserts the gateway receives `max_tokens: 206_041`.
- Full verification: `npm run verify` (build, typecheck, source policy, all tests, load/install checks, and packed tarball comparison).

## 5. Troubleshooting and known limits

- **A session already stuck on 400001**: send DSH's built-in `/compact` in the conversation. Its summarization request uses an output allowance of 65,536 rather than reserving 384,000, so it can succeed; then resend. Or start a new session with a handoff. Do not keep pressing retry/continue in the broken state.
- **It is still an estimate**: 4 chars/token may slightly underestimate added CJK or reasoning text (observed deviation in normal steps was ≤3,317 tokens). `CONTEXT_MARGIN=4,096` plus the 1,000,000 catalog window leaves enough margin below `2^20`. If a future model or route advertises a different window, trust the actual `contextWindow` and upstream errors.
- **Error classification**: `[400001] ... request parameters are malformed` is currently not recognized as `CONTEXT_WINDOW_EXCEEDED` by `gatewayCode()` (it has no overflow wording and is not the 31-byte `{"model":...}` stub). This fix prevents emitting an over-budget request in the first place; if the error still appears for another reason, treat it as context overflow: `/compact`, then retry.
- **Routes and nodes differ**: OpenCode Go may serve the same model from multiple upstreams, and the catalog's 1,000,000 can differ from the real `2^20` (or lower) on some nodes. Run `/compact` periodically in long sessions or start fresh ones; avoid running at the edge of the window indefinitely.

## References

- DeepSeek Harness discussion [#9434](https://github.com/deepseek-ai/deepseek-harness/discussions/9434): independent reproduction of the upstream 400 when `prompt_tokens + max_tokens > 2^20`, and a direct replay in which the same request body returns 200 once `max_tokens` is clamped to the remaining room.
- OpenCode issues [#50761](https://github.com/anomalyco/opencode/issues/50761), [#43797](https://github.com/anomalyco/opencode/issues/43797), [#43751](https://github.com/anomalyco/opencode/issues/43751): route-dependent context/output limits on OpenCode Go and the 31-byte error body.
- This repository's issue [#185](https://github.com/Duskriver/dsh-opencode-go/issues/185).
