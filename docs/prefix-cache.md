# Prefix caching and tool activation

Date: 2026-12-24 (measurements from 2026-12-18).

## What changes when tools activate

Hiding tools removes their schemas from the model-facing tool list. Activating a tool adds its schema back, so the tool-definition portion of the request prefix changes. DeepSeek Context Caching matches cache prefix units as complete prefixes; changing the prefix can break the cache hit once.

Local standard-mode measurement (DSH 0.3.0-rc.4 session; provider=aliyun, model=deepseek-v4.1-flash-1214; this is not a direct api.deepseek.com A/B):

| Step | Visible tools | inputTokens (uncached) | cacheReadTokens |
|---|---:|---:|---:|
| Before activation | 24 | 319 | 28,160 |
| Activation request (24 -> 25) | 25 | 14,260 | 15,360 |
| Next request | 25 | 323 | 30,720 |

The activation request loses about 13,941 uncached-input tokens and cacheRead drops by 12,800; the very next request recovers to 30,720 cached / 323 uncached. This is a one-time rebuild, not a per-turn loss.

## What the plugin does to reduce churn

- Activated tools stay visible until explicit deactivate/reset or session end (sticky).
- tool_search accepts multiple exact names in one tool_names call, so several tools activate in one table rebuild.
- When the deny set is unchanged, applyMask skips lifting/recreating the restriction; same-tick tools/change events are coalesced.
- defer_execute_tool currently activates a tool as well; it is not a proxy executor.

## Practical guidance

- Prefer one tool_search with several tool_names over several separate activations.
- Keep the activated set stable for the rest of the session; avoid unnecessary deactivate/reset.
- For very short sessions, only activate tools you will actually use in that session. Frequent tool-table changes can erode the savings.

## Rough economics (not a bill)

In the measured 243-tool profile, the 219 hidden tools were estimated at 80.9k-92.4k tokens per turn using the average visible-tool schema length (characters / 3.5-4; an estimate, not a tokenizer bill). Public DeepSeek Flash pricing at the time of the 12-18 check listed cache-hit input at $0.003/$0.006 per 1M and cache-miss at $0.15/$0.30 (off-peak/peak). The extra ~14k miss tokens therefore cost roughly $0.002-$0.004 per activation. At cache-hit rates, recouping that needs roughly 699k cumulative cache-hit tokens; with S ~ 81k-92k hidden tokens per turn that is roughly 8-9 turns. Actual provider/model pricing and cache behavior vary.

Sources checked 2026-12-18: DeepSeek Context Caching guide and Pricing page; DSH dsh-llm/dsh-llm-deepseek source. Raw session evidence is kept in the authoring workspace outside this repository.
