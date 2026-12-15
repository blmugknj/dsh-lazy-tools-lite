# Changelog

All notable changes to `dsh-lazy-tools-lite` are documented here.

## [0.2.0] - 2026-12-15

### Changed
- `tool_search` keyword queries now return ranked summaries (default 5, max 20) without activating tools. Exact `tool_names` activate matches, and new `deactivate` / `reset` options hide tools again.
- Empty `defer` now skips masking, meta-tool registration, and prompt injection, so it truly switches the plugin off.
- `defer_execute_tool` reports unknown tool names accurately instead of claiming they are already callable.
- Tools registered after an agent starts are adopted on `tools/change`; prompt guidance adapts to standard mode (`tool_search`) and run_code-only Deep PTC mode (`deep_ptc_tools`).

### Packaging
- Prepared for public release under `dsh-lazy-tools-lite`: package metadata, `engines.dsh`, README, LICENSE, changelog, and GitHub Actions CI.

## [0.1.4] - 2026-11-28
- Added `systemPrompt` to the `inject` list so the prompt service is ready when `apply()` runs.

## [0.1.3] - 2026-11-28
- Waited for the `systemPrompt` service with `ctx.inject`; skip prompt injection silently when unavailable, without affecting the mask.

## [0.1.2] - 2026-11-28
- Fixed the 0.1.1 fatal regression: avoid reading `ctx.systemPrompt` before it is ready; keep prompt probing inside `try/catch` and at the end of `apply()`.

## [0.1.1] - 2026-11-27
- Injected the `lazy-tools-lite` system prompt section (`order: 160`, disable with `injectPrompt: false`).
- Fixed `resolveConfig` dropping `injectPrompt`.

## [0.1.0] - 2026-11-26
- Initial internal per-agent deferred tool loading implementation.
