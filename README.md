# Lazy tools (dsh-lazy-tools-lite)

[![CI](https://github.com/blmugknj/dsh-lazy-tools-lite/actions/workflows/ci.yml/badge.svg)](https://github.com/blmugknj/dsh-lazy-tools-lite/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/blmugknj/dsh-lazy-tools-lite)](https://github.com/blmugknj/dsh-lazy-tools-lite/releases)

Per-agent deferred tool loading for DeepSeek Harness (DSH). Keeps the long tail of plugin tool schemas out of the model-facing surface until the model asks for them, while preserving a resident core for everyday actions and interaction.

## Features

- Hide tools per agent with `ctx.tools.restrict({ deny })`; hidden tools stay registered and become callable on demand.
- Two meta tools: `tool_search` for discovery/activation and `defer_execute_tool` for activation by exact name.
- Keyword search returns ranked summaries only (default 5, max 20), so a broad query cannot silently flood the context.
- Deactivate or reset activated tools; late-registered tools are adopted on `tools/change`.
- Zero runtime dependencies; no restart or session reload is needed after activation.
- Companion-safe: `skill_search` is always kept visible, so installing `dsh-lazy-skills` and this plugin together works without editing `noDefer`.
- Settings section **工具懒加载** lists registered tools so users can choose extra always-resident tools without hand-editing YAML.

## Compatibility

| Component | Supported |
|---|---|
| DSH | `^0.3.0-rc.2 \|\| ^0.4.0-alpha.1` (verified on 0.3.0-rc.4; 0.4.0-alpha.1 isolated bootstrap verified 2026-12-24) |
| Node.js (tests/development) | >= 20 (CI: 20, 22, 24.22.3; DSH 0.4 preview requires Node `^24.22.3 \|\| >=26.13.1`) |
| Runtime dependencies | none |

### Modes

| Mode | Behavior |
|---|---|
| Standard tool-surface agents | The per-agent restriction hides deferred tools. The injected prompt directs the model to `tool_search`. |
| `run_code`-only presets such as Deep PTC | The model-facing catalog is compiled by the preset (for example `deep_ptc_tools`). Do not rely on this plugin to shrink those SDK declarations. Prompt text is conditional so the model uses the mode's own tool-search entry instead of calling an unavailable `tool_search`. |

## Install

Install as a DSH bundle from **Settings → Plugins → Add plugin**. For a local checkout choose this directory; for a released package use the package or tarball option offered by the installer. Restart DSH after installing: bundle layers load at startup only.

The bundle patch inserts the row with id `lazy-tools-lite` and package name `dsh-lazy-tools-lite`.

### From a GitHub Release (no npm account required)

1. Open the [v0.4.0 release](https://github.com/blmugknj/dsh-lazy-tools-lite/releases/tag/v0.4.0) and download the source archive (or use the tag archive).
2. Extract it, then in DSH open **Settings → Plugins → Add plugin** and choose the extracted `dsh-lazy-tools-lite-0.4.0` directory.
3. Restart DSH. The bundle patch inserts the `lazy-tools-lite` row automatically.

For a tarball, run `npm pack` in the checkout and pass the generated `dsh-lazy-tools-lite-0.4.0.tgz` to the installer.

## Configuration

### Settings page

Open **Settings → 懒加载**. The page has a **工具** tab and, when `dsh-lazy-skills` is installed, a **技能** tab; when both plugins are installed they share one settings entry instead of duplicating the navigation item. The 工具 tab lists the tools registered in the current DSH session, lets you search and check the tools that should stay always resident, and saves through DSH's `configEditor` API. Protected tools (`run_code`, `tool_search`, `defer_execute_tool`, `skill_search`, `lazy_tools_settings`, `lazy_skills_settings`) are shown as always visible and cannot be unchecked.

The page writes a complete `noDefer` list and preserves `Defer(*)` so users do not need to know the preset-replacement rule below. If lazy loading was explicitly disabled with `defer: []`, the page shows a separate **启用工具懒加载** button. Click that first to restore `Defer(*)`; then choose and save resident tools. The Save buttons do not auto-enable lazy loading. No manual YAML edit or source patch is needed for normal use.

### AI settings tool

The host registers `lazy_tools_settings` for conversation control. The model can call `action: get` to inspect, `add`/`remove` names, `set` the full resident list, or `reset` to the shipped default. Changes are written to the current profile through `configEditor` and survive plugin upgrades; no source patching is involved. The skills counterpart is `lazy_skills_settings` from `dsh-lazy-skills`.

### YAML (advanced)

Override configuration on the `lazy-tools-lite` row in your profile's `cordis.patch.yml`:

```yaml
- id: lazy-tools-lite
  config:
    defer: ['Defer(*)']
    noDefer: ['read', 'edit', 'write', 'pwsh']
    injectPrompt: true
```

| Key | Type | Meaning |
|---|---|---|
| `defer` | string[] | Tools to hide. A bare name equals `Defer(name)`; `*` is the only wildcard, alone or as a trailing prefix. |
| `noDefer` | string[] | Tools that stay visible; always wins over `defer`. |
| `injectPrompt` | boolean | Set `false` to skip the system prompt section (default `true`). |

Writing either `defer` or `noDefer` replaces the shipped preset completely. Writing `defer: []` hides nothing and switches the plugin off: no mask, no meta tools, and no prompt section. The settings page avoids both traps by always writing the full resident list together with `Defer(*)`.

### Shipped defaults

| | |
|---|---|
| Deferred | `Defer(*)` — everything except the resident core |
| Resident | `read`, `read_image`, `write`, `edit`, `glob`, `grep`, `bash`, `pwsh`, `skill`, `todo_write`, `ask_user`, `ask_user_question`, `ui_card`, `task_brief`, `project_cards`, `web_search`, `web_fetch`, `present` |
| Never deferred | `run_code`, `tool_search`, `defer_execute_tool`, `skill_search` |

## Tools and usage

- `tool_search({ queries: ['ffmpeg'], limit: 5 })` returns ranked names and short descriptions without activating them. Queries are NFKC-normalized; snake_case, kebab-case and camelCase split into words; simple English plurals are folded; Chinese words are segmented; and a small capability-word alias table maps words such as 视频/网页/表格/图片 to the English words that tool descriptions actually use.
- `tool_search({ tool_names: ['ffmpeg_probe'] })` or `defer_execute_tool({ name: 'ffmpeg_probe' })` activates an exact hidden tool; it is listed on the next request.
- `tool_search({ deactivate: ['ffmpeg_probe'] })` hides an activated tool again; `tool_search({ reset: true })` hides every tool activated in this session.

`limit` defaults to 5 and is capped at 20. Pass `offset` (default 0, max 10000) to page through ranked matches; the result includes `next_offset` (or `null` on the last page) and the rendered text points to the next page with the same queries. Matches are hidden tools only; already activated tools are not returned by keyword search.

Ranking gives the most weight to exact full names and name words (the leaf after `mcp__...__` counts separately), then the description's lead sentence, then the remaining description text. Summaries return the cleaned lead sentence, cut near a word boundary at 180 characters. Stop words (for example “please help”, 请问/工具) do not earn score. Aliases only connect a query word to words already present in the tool schema; they never create a hit on their own.

Compared with [Shinki-DQ/dsh-toolbox](https://github.com/Shinki-DQ/dsh-toolbox), this plugin keeps its always-on `ctx.tools.restrict` mask and sticky activation (favouring prefix-cache stability), and borrows only the search approach: normalized terms, capability aliases, lead-sentence summaries and pagination. Toolbox's optional preset, per-turn borrow expiry and 30-minute `prepare` state machine are intentionally not copied.

## Prefix caching and activation

Hiding tools reduces the fixed schema payload each turn, but changing the visible tool set changes the request prefix. A local standard-mode measurement of a 24 -> 25 activation showed cacheRead 28,160 -> 15,360 and uncached input 319 -> 14,260 on the activation request; the next request recovered to 30,720 cached / 323 uncached. It is a one-time rebuild when the tool set changes, not a per-turn loss.

Practical tips: pass multiple exact names in one `tool_search({ tool_names: [...] })` call; keep the activated set stable; avoid unnecessary `deactivate`/`reset`; in short sessions, only activate tools you will actually use in that session. See [docs/prefix-cache.md](https://github.com/blmugknj/dsh-lazy-tools-lite/blob/main/docs/prefix-cache.md) for the measured data and rough economics (not a bill).

## Routing hints and hidden tools (envoy-dsh)

Some plugins inject a message that names tools directly. For example, `envoy-dsh` adds an `[envoy-link-routing]` message telling the model to call `mcp__envoy__envoy_read` (then `envoy_expand` / `envoy_search`) when the user message contains a public link. Those tools are normally hidden by `Defer(*)`, so the model can follow the hint literally and call a tool that is not in its visible list.

Observed in a real standard-mode session (DSH 0.3.0-rc.4): the initial header exposed 24 tools (including `tool_search`) and no Envoy tools; the model called `mcp__envoy__envoy_read` directly 3 times, got `UNKNOWN_TOOL` each time, and the 4th/5th calls were blocked by `dsh-process-guard` with `PROCESS_GUARD_STOP_AFTER_FAILURES`. After the model used `tool_search({ tool_names: [...] })` to activate the three Envoy tools (visible tools 24 → 27), five `envoy_read` calls and five `envoy_search` calls succeeded.

The injected lazy-tools guidance already named the hidden tool "looks missing", but a concrete routing hint won over it. The prompt now has an explicit rule: if the turn contains an injected hint naming a tool that is not in the current list, call `tool_search({ queries: ['<keyword or tool name>'] })`, then `tool_search({ tool_names: [...] })` or `defer_execute_tool`, and call the tool on the next turn.

Two ways to make the Envoy routing hint valid from the first turn:

1. Keep the routing-target tools resident in `noDefer` (recommended if you open Douyin/Bilibili link tasks often):

```yaml
noDefer:
  [
    mcp__envoy__envoy_read,
    mcp__envoy__envoy_expand,
    mcp__envoy__envoy_search
  ]
```

   From the same session's activated header, those three schemas total 8,484 serialized characters (about 2,121–2,424 tokens by a 4–3.5 chars/token estimate): `envoy_read` 7,134, `envoy_expand` 611, `envoy_search` 739. The rest of the long tail stays hidden.
2. Rely on the prompt rule only (zero extra resident tokens; residual risk that a model still calls the hidden tool literally).

`envoy_expand` returning `MCP_TOOL_ERROR: range_already_delivered` is an Envoy state error (the material was already delivered in full), not a lazy-loading failure. `dsh-process-guard` is expected to stop after 3 consecutive real tool errors; this plugin does not change that rule.

## Rollback

- Suppress only the injected prompt: set `injectPrompt: false` and restart.
- Turn off masking and meta tools: set `defer: []` and restart.
- Disable or uninstall the bundle through the plugin manager, or remove it from the profile's dependencies and `dsh.profile.bundles`.

## Limits

- Tools registered after an agent starts, and removals, are reconciled when `tools/change` fires; changes in the same tick are coalesced into one microtask. On DSH 0.3, `tools.names(scope)` supplies the full pre-restriction name set while `tools.getAll(scope)` supplies visible definitions after the plugin briefly lifts its own mask. Hidden tool descriptions refresh lazily on the next keyword search or next mask rebuild, so resident additions with an unchanged deny set leave the existing mask untouched. A tool's definition hidden by another plugin's restriction cannot be read until that restriction lifts; if the host exposes no full-registry reader, detection falls back to the phase-before-our-mask visible names.
- Explicit `tool_search`, `defer_execute_tool`, `deactivate`, and `reset` remain synchronous. `applyMask` caches the active deny-set signature and skips lifting/recreating the restriction when that signature is unchanged.
- Keyword search never activates tools implicitly. Activated tools remain visible until `deactivate`, `reset`, or the agent/plugin ends.
- No usage statistics and no automatic tuning of the resident list.
- Editing the profile's `cordis.patch.yml` reloads the composition, which drops the per-agent registrations of running agents. The plugin adopts live agents on load, so the next request is masked again; a restart is the reliable way to confirm.

## Development

```sh
npm test                 # node:test suite, no install required
npm run check            # syntax check
npm pack --dry-run       # inspect published files
node scripts/benchmark.mjs                 # P1-3 benchmark (search, coalescing, deny-signature cache)
node scripts/measure-schema.mjs <session.jsonl[.zstd]>  # tool-schema size / rough token estimate (Node >= 22.15 for .zstd)
node scripts/usage-audit.mjs --days 7      # read-only resident/noDefer usage audit from session logs
node scripts/usage-audit.mjs --days 7 --json --draft usage-draft.json  # machine-readable draft (never edits config)
```

GitHub Actions runs the same checks on Node 20 and 22 for pushes and pull requests.

### Usage audit (optional, read-only)

`scripts/usage-audit.mjs` (also `npm run audit`) scans DSH session logs under `$DSH_HOME/sessions` (default `~/.dsh/sessions`). It reads plain `.jsonl` and `.jsonl.zstd` logs (zstd needs Node.js with zlib zstd support, Node >= 22.15), counts `step/start` and `tool/call` in the requested window, and records the tool names in each session's first `request/header`.

- Defaults: `--days 7`, `--threshold 100`. The low-frequency rule is borrowed from [dsh-capability-control](https://github.com/xinghui0liyue/dsh-capability-control): `calls = 0` or `steps / calls > threshold`. Low frequency is a hint, not a verdict; newly installed tools also look cold.
- `lowFrequencyResident` lists initially-visible tools that meet that rule (excluding `run_code`, `tool_search`, `defer_execute_tool`), i.e. candidates to review before removing from `noDefer` / letting `Defer(*)` hide them. `observedNotInitial` lists tools only seen after activation or in sessions without an initial list.
- `--sid SID`, `--threshold N`, `--days 0` (all history), `--sessions-root DIR`, `--json`, `--draft FILE`. The draft is an audit artifact only: it **never edits** `cordis.patch.yml`, `noDefer`, `defer`, or any plugin state. Review candidates yourself before editing config; changing the resident set changes the tools schema and causes one prefix-cache rebuild.
- Compare the candidates against your actual profile `noDefer` list manually. This audit intentionally does not rewrite tool descriptions or hide system-prompt component docs (those belong to request-gateway features like capability-control's `components.hide` / `genui:cards` and `sessions` + `fishesFile` role overrides).

## Verification

- GitHub Actions CI runs syntax checks, the full unit suite, and `npm pack --dry-run` on Node 20 and 22.
- Standard-mode smoke test on DSH 0.3.0-rc.2 (2026-12-15): `tool_search({ queries: ["pdf"], limit: 2 })` reported `Still hidden: 219 of 219.`; activating `pdf_read_page` returned `Now callable: pdf_read_page. Still hidden: 218 of 219.` and a subsequent call reached the tool.
- The current unit suite covers 19 cases, including deactivate/reset, empty `defer`, description refresh after `tools/change`, removal cleanup, same-tick coalescing, and deny-signature cache skips.
- Deep PTC or other `run_code`-only presets may report `Still hidden: 0 of 0.`; that is expected because those presets compile their own tool catalog.

### DSH 0.4.0-alpha.1 compatibility notes

See [docs/dsh-0.4-alpha-compatibility.md](https://github.com/blmugknj/dsh-lazy-tools-lite/blob/main/docs/dsh-0.4-alpha-compatibility.md) for the 2026-12-24 compatibility audit: 0.4.0-alpha.1 keeps `tools.restrict`, `tools.names(scope)`, `tools.getAll(scope)`, `tools/change`, `agent/created`, `ctx.agents`, and `systemPrompt`. `engines.dsh` now explicitly covers both the 0.3 RC line and 0.4.0-alpha.1; release publishing still requires a live isolated smoke on the exact target build.

## License

[MIT](LICENSE)
## Issue triage automation (repository only)

This repository includes a GitHub Actions observe-mode workflow at .github/workflows/issue-triage.yml. When a new issue is opened, it reads the issue, asks the DeepSeek chat completions API for a structured triage, and posts a comment with the category, summary, suggested reproduction checks, missing information, and reasoning. It never edits code, opens pull requests, merges, or publishes npm packages.

Setup (repository maintainer):

1. Open GitHub repository Settings -> Secrets and variables -> Actions -> New repository secret.
2. Add DEEPSEEK_API_KEY with a DeepSeek API key. The workflow fails clearly without posting a comment if the secret is missing.
3. Optional: add a repository variable DEEPSEEK_MODEL (default: deepseek-chat).
4. Create a new issue to trigger it; or open Actions -> Issue Triage (observe mode) -> Run workflow and enter an issue number for a manual re-run.

Guardrails:

- Workflow permissions are limited to contents: read and issues: write; comments use the built-in GITHUB_TOKEN. No personal PAT, pull-request write, or contents write is requested.
- The checkout step uses persist-credentials: false; only the triage step receives the scoped GITHUB_TOKEN.
- Bot-authored issues are skipped (both in the workflow guard and in the script); repository collaborators can still trigger a manual run.
- Issue title/body are truncated (400 / 8000 characters) and treated as untrusted data; the model returns JSON that is validated and sanitized before commenting, and model-generated @mentions are neutralized.
- If the DeepSeek API fails, the job fails without posting a partial comment. If the model response is not parseable JSON, the workflow posts a clearly marked needs-human fallback comment.
- Each run describes one issue; manual re-runs add another comment for the same issue.

Phase 2 guard (not implemented yet): automatic code changes must be triggered only by a maintainer comment /fix or by adding the ai-fix label, must verify author_association is OWNER, MEMBER, or COLLABORATOR, and must open a pull request without direct push or merge. This observe-mode workflow intentionally does not implement code changes.
