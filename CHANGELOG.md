# Changelog

## [0.4.0] - 2027-01-01

### Added
- Unified **懒加载** settings section with **工具** / **技能** tabs when `dsh-lazy-skills` is installed; a single navigation entry replaces duplicate pages.
- `lazy_tools_settings` agent tool for get/add/remove/set/reset of resident tools through `configEditor` (piconfig persistence, no source patching).

### Changed
- Settings section label and styling refreshed; protected settings tools remain visible.

## [0.3.1] - 2026-12-31

### Changed
- When lazy loading is disabled with `defer: []`, the settings page now shows an explicit **启用工具懒加载** button; saving resident tools no longer auto-enables lazy loading. README and UI behavior match the explicit enable flow.

## [0.3.0] - 2026-12-31

### Added
- Settings section **工具懒加载** (`settings.section`) with tool search, resident-tool checkboxes, save and restore-default actions. Saves through `configEditor` with a complete `noDefer` list and preserves `Defer(*)`.
- Protected `skill_search` from hiding when paired with `dsh-lazy-skills`; no manual `noDefer` edit is required.
- Local-only settings API with host validation and tests for protected tools, config updates and disabled lazy-loading state.

## [0.2.5] - 2026-12-31

### Changed
- Shortened the injected lazy-tools prompt and `tool_search` description while preserving discovery, activation, pagination, and Deep PTC guidance.

### Added
- Added regression coverage that keeps the prompt and meta-tool schema text compact.

## [0.2.4] - 2026-12-31

### Fixed
- Normalized `statuses` to `status`, so queries such as `statuses` match `job_status`.

All notable changes to `dsh-lazy-tools-lite` are documented here.

## [0.2.3] - 2026-12-26

### Changed
- Prompt guidance now explicitly handles injected routing hints (for example `[envoy-link-routing]` from `envoy-dsh`) that name a tool hidden from the current list: search the name with `tool_search`, activate it, and call it on the next turn instead of calling the hidden tool directly.
- `tool_search` now normalizes queries and tool text (NFKC, camelCase/snake_case/kebab-case splitting, simple English plural folding, Chinese word segmentation) and ranks name words, the MCP leaf name, the lead sentence and the rest of the description with capability-word aliases (视频→video, 网页→browser/web, 表格→spreadsheet/excel, 图片→image, and similar). Stop words such as “please/help/工具” no longer create false hits.
- Keyword result summaries now use the cleaned lead sentence, cut near a word boundary at 180 characters instead of a raw slice that could contain schema/markup tails.

### Added
- Tests for keeping Envoy routing tools resident via `noDefer` and for the prompt rule.
- README section on coexistence with `envoy-dsh`, with the measured schema cost of making the three routing tools resident.
- `tool_search` accepts `offset` (0–10000) and returns `next_offset`; rendered output tells the model how to fetch the next page without activating anything.
- Regression tests for alias/term normalization, lead-sentence summaries and offset pagination (inspired by Shinki-DQ/dsh-toolbox's search design; no preset or lifecycle changes adopted).
- `scripts/usage-audit.mjs` (and `npm run audit`): read-only offline audit of recent DSH session logs that counts steps/tool calls, finds low-frequency initially-visible resident candidates using `calls = 0 or steps / calls > threshold` (default 7 days / 100, borrowed from dsh-capability-control), lists tools observed only after activation, and can write a JSON `--draft` artifact without ever editing profile/plugin config.
- `test/usage-audit.test.mjs` covers windowing, threshold candidates, protected tools, zstd logs, sid filtering, missing roots and CLI argument parsing. The script is included in the npm package's `files`.

## [0.2.2] - 2026-12-24

### Changed
- Broaden `engines.dsh` to `^0.3.0-rc.2 || ^0.4.0-alpha.1` so DSH 0.4 preview builds are not rejected by the compatibility gate while keeping 0.3 RC support.
- CI matrix now includes Node 24.22.3 (the minimum Node line required by DSH 0.4.0-alpha.1) alongside 20 and 22.

### Added
- `docs/dsh-0.4-alpha-compatibility.md`: audit notes for DSH 0.4.0-alpha.1, including verified API surfaces, engine gate, and future `deferLoading`/tool-update opportunities.

No runtime behavior changes.

## [0.2.1] - 2026-12-16

### Changed
- `tools/change` reconciliation is coalesced with `queueMicrotask`: multiple changes in one tick rebuild the mask at most once; explicit activation/deactivation/reset paths remain synchronous.
- `applyMask` caches the active deny-set signature and skips lifting/recreating the restriction when the deny set is unchanged. Resident tool additions no longer rebuild the mask.
- Hidden tool descriptions are refreshed lazily on the next keyword search (or when a mask rebuild already lifts the mask), preserving description hot-update semantics without rebuilding on every change.

### Added
- `scripts/measure-schema.mjs`: offline DSH session tool-schema size and rough token estimator.
- `scripts/benchmark.mjs`: zero-dependency benchmark for search latency, same-tick coalescing, resident additions, explicit activation, and deny-signature caching.

## [0.2.0] - 2026-12-15

### Fixed
- `tools/change` now refreshes cached descriptions for deferred hidden tools, so `tool_search` stops returning stale summaries.
- Removed tools are purged from `deferred`, `known`, `descriptions`, and `activated`; keyword search no longer returns ghost tools and `hidden_total` / `hidden_remaining` stay accurate. `defer_execute_tool` reports removed names as unknown.
- Tool definitions are read through DSH 0.3's `tools.getAll(scope)` with a legacy `tools.view(scope)` fallback; full registry names use `tools.names(scope)` so removals are detected even while the plugin's mask is active.

### Changed
- `tool_search` keyword queries now return ranked summaries (default 5, max 20) without activating tools. Exact `tool_names` activate matches, and new `deactivate` / `reset` options hide tools again.
- Empty `defer` now skips masking, meta-tool registration, and prompt injection, so it truly switches the plugin off.
- `defer_execute_tool` reports unknown tool names accurately instead of claiming they are already callable.
- Tools registered after an agent starts are adopted on `tools/change`; prompt guidance adapts to standard mode (`tool_search`) and run_code-only Deep PTC mode (`deep_ptc_tools`).

### Packaging
- Prepared for public release under `dsh-lazy-tools-lite`: package metadata, `engines.dsh`, README, LICENSE, changelog, and GitHub Actions CI.
- Added GitHub repository topics, CI/release badges, Issue and PR templates, Release install notes, and recorded standard-mode verification results.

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
