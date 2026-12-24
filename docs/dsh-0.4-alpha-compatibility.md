# DSH 0.4.0-alpha.1 compatibility notes

Date: 2026-12-24
Status: static audit complete; isolated 0.4.0-alpha.1 bootstrap smoke completed 2026-12-24.

## Versions

- Local DSH before upgrade: 0.3.0-rc.4
- Upstream npm @deepseek-ai/dsh: latest=0.3.0-rc.4, next=0.3.0-rc.5, alpha=0.4.0-alpha.1
- 0.4.0-alpha.1 engine: node ^24.22.3 || >=26.13.1
- Plugin 0.2.2 engines.dsh: ^0.3.0-rc.2 || ^0.4.0-alpha.1

## Engine gate finding

Before this change, `^0.3.0-rc.2` did not satisfy `0.4.0-alpha.1` or `0.4.0` under node-semver (with includePrerelease). The explicit OR range was verified with semver:
- 0.3.0-rc.2, rc.3, rc.4, rc.5: true
- 0.4.0-alpha.1, 0.4.0: true
- 0.5.0-alpha.1: false

## API audit against 0.4.0-alpha.1 packages

- `@deepseek-ai/dsh-tools@0.4.0-alpha.1`: `restrict` (src/index.ts:273), `names(scope)` returning {restrictable, known} (:329-335), `getAll(scope)` (:390), `tools/change` event (events.ts:64) all present.
- `@deepseek-ai/dsh-agent@0.4.0-alpha.1`: `agent/created` (runtime-types.ts:334) and `ctx.agents` service/`AgentRegistry.list()` (index.ts:207,552) present.
- `@deepseek-ai/dsh-system-prompt@0.4.0-alpha.1`: `systemPrompt` Service present (src/index.ts:503-530).
- `@deepseek-ai/dsh-base@0.4.0-alpha.1`: row `tool-skill` remains registered (cordis.patch.yml:352-353).
- Upgrade guide in the preview package: upgrading from rc.4 reads `v0.3.0-rc.4` section (13 items); none directly target the APIs above. The separate `v0.4.0-alpha.1` guide lists future changes after alpha.1: `agentCarrier` → `scopeTarget`, `ctx.on` no longer takes boolean prepend shorthand, Cordis service keys use `:`. The plugin does not use agentCarrier or boolean prepend; current `ctx.on('agent/created', handler)`/`ctx.on('tools/change', handler)` calls are unchanged.

## Local verification

- Existing tests on local DSH 0.3.0-rc.4: node --check 0; 19/19 unit; 8/8 issue-triage.
- 0.4.0-alpha.1 isolated bootstrap: PASS on 2026-12-24. `dsh plugin --profile testplug add dsh-lazy-tools-lite-0.2.2.tgz` via bundled pnpm exit 0; `dsh --profile testplug --dump-config` exit 0 and contains `# == dsh-lazy-tools-lite` / `- id: lazy-tools-lite` / `name: dsh-lazy-tools-lite`; isolated alpha web booted on 127.0.0.1:51341 and the only startup warning was `spill-local` EPERM on system Temp (environment), no lazy-tools-lite activation error. Full model-driven tool_search behavior was not exercised in the isolated profile (no credentials configured); the alpha load path and bundle composition were verified.

## Future P2 opportunity: deferLoading / tool updates

Alpha adds `deferLoading?: true` on tool schemas (dsh-tools/src/schema.ts:500-501) and tool-history projection in dsh-llm/src/content.ts (tool-addition / tool-removal, Anthropic defer_loading terminology; later additions stay deferred). This may become a native way to reduce prefix-cache invalidation when tool sets change. It is not yet verified as a replacement for per-agent `restrict` or for DeepSeek-provider deferred execution; do not rewrite the plugin around it until it is stable and provider support is tested.

## Publishing note

npm publish and GitHub release are not performed by this audit. Before publishing 0.2.2, run a live isolated DSH 0.4.0-alpha.1 smoke on the exact build and confirm with the owner.
