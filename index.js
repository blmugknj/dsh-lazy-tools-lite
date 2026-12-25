/**
 * dsh-lazy-tools-lite - per-agent deferred tool loading for DeepSeek Harness.
 *
 * The plugin never owns, replaces or shadows a tool. It observes the tools other
 * plugins already registered and applies the weakest documented extension point to
 * each agent: ctx.tools.restrict({ deny }) on that agent's context, which only
 * removes tools from the model-facing surface. Removed tools stay registered,
 * become callable once activated, and return when the restriction is disposed.
 *
 * Two meta tools are registered on the agent's own scope, which restrictions
 * cannot mask, so activation only has to shrink the deny set and re-apply.
 *
 * @module @local/dsh-lazy-tools-lite
 */

/** Tools this plugin may never hide. run_code is reserved by the host. */
const RESERVED = new Set(['run_code', 'tool_search', 'defer_execute_tool']);
const DEFAULT_SEARCH_LIMIT = 5;
const MAX_SEARCH_LIMIT = 20;
const DESCRIPTION_LIMIT = 180;

/** Resident tools for the shipped default. */
const DEFAULT_RESIDENT = [
    'read',
    'read_image',
    'write',
    'edit',
    'glob',
    'grep',
    'bash',
    'pwsh',
    'skill',
    'todo_write',
    // Interaction tools must never be hidden: hiding them removes the model's
    // only way to ask, confirm or show a result.
    'ask_user',
    'ask_user_question',
    'ui_card',
    'task_brief',
    'project_cards',
    'web_search',
    'web_fetch',
    'present',
];

/** Deferred tools for the shipped default: everything not resident. */
const DEFAULT_DEFER = ['Defer(*)'];

export const name = 'lazy-tools-lite';
// 'systemPrompt' is listed so cordis hands apply() a context whose prompt
// service is already up: reading it earlier throws or sees nothing. This is the
// same declaration dsh-capability-router uses on this host, and its section
// renders, so the wait is proven here.
export const inject = ['tools', 'systemPrompt'];

/**
 * Parse one CodeBuddy-style entry.
 * Accepts Defer(x), NoDefer(x), a bare name, or a trailing-star pattern.
 * @param entry - the config entry.
 * @returns the modifier and the bare pattern.
 */
function normalizeEntry(entry) {
    const text = typeof entry === 'string' ? entry.trim() : String(entry === undefined || entry === null ? '' : entry).trim();
    const call = /^(defer|nodefer)\s*\(\s*(.*?)\s*\)$/i.exec(text);
    if (call) return { mod: call[1].toLowerCase() === 'defer' ? 'defer' : 'noDefer', pattern: call[2] };
    return { mod: 'defer', pattern: text };
}

/**
 * Whether a bare pattern selects a tool name.
 * A star is the only wildcard, alone or as a trailing prefix.
 * @param pattern - the normalized pattern.
 * @param toolName - the registered tool name.
 * @returns true when the pattern selects the tool.
 */
function matches(pattern, toolName) {
    if (pattern === '') return false;
    if (pattern === '*') return true;
    if (pattern.charAt(pattern.length - 1) === '*') return toolName.startsWith(pattern.slice(0, -1));
    return toolName === pattern;
}

/**
 * Resolve the plugin config into two pattern lists.
 * Writing either key replaces the shipped preset completely.
 * @param raw - the row config, possibly undefined.
 * @returns the resolved pattern lists.
 */
function resolveConfig(raw) {
    const config = raw !== null && typeof raw === 'object' ? raw : {};
    const toList = (value) => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]);
    const defer = [];
    const noDefer = [];
    // Writing either key replaces the shipped preset completely.
    const explicit = config.defer !== undefined || config.noDefer !== undefined;
    const deferSource = config.defer !== undefined ? config.defer : explicit ? [] : DEFAULT_DEFER;
    const noDeferSource = config.noDefer !== undefined ? config.noDefer : explicit ? [] : DEFAULT_RESIDENT;
    // A bare name in the defer list defers; in the noDefer list it stays visible.
    for (const entry of toList(deferSource).map(normalizeEntry)) {
        if (entry.mod === 'noDefer') noDefer.push(entry.pattern);
        else defer.push(entry.pattern);
    }
    for (const entry of toList(noDeferSource).map(normalizeEntry)) noDefer.push(entry.pattern);
    return { defer: defer, noDefer: noDefer, injectPrompt: config.injectPrompt !== false };
}

/**
 * Decide whether one tool starts hidden.
 * noDefer always wins; a tool nothing names stays visible.
 * @param toolName - the registered tool name.
 * @param config - the resolved config.
 * @returns true when the tool starts deferred.
 */
function decideDeferred(toolName, config) {
    if (RESERVED.has(toolName)) return false;
    if (config.noDefer.some((pattern) => matches(pattern, toolName))) return false;
    return config.defer.some((pattern) => matches(pattern, toolName));
}

function describeError(error) {
    return error instanceof Error ? error.message : String(error);
}

function asText(value) {
    return [{ type: 'text', text: value }];
}

function joinNames(names) {
    return names.length === 0 ? '(none)' : names.join(', ');
}

/**
 * Per-agent state: what is hidden, what has been activated, and the one live
 * restriction disposer. Everything here dies with the agent's scope.
 * @param tools - the agent-scoped tools service.
 * @param config - the resolved config.
 * @param logger - the host logger, used only to report failures.
 * @param scope - the viewing scope (the agent), when the host exposes names(scope).
 * @returns the state handle.
 */
function createState(tools, config, logger, scope) {
    const deferred = new Set();
    const activated = new Set();
    const descriptions = new Map();
    const known = new Set();
    const registrations = [];
    let maskDisposer;
    let disposed = false;
    let applyingMask = false;
    let activeDenySignature = '';
    let pendingToolsChanged = false;
    let hiddenDescriptionsDirty = false;

    function rememberTool(toolName, definition) {
        known.add(toolName);
        const text = definition !== null && typeof definition === 'object' ? definition.description : '';
        const description = typeof text === 'string' ? text : '';
        if (descriptions.get(toolName) !== description) descriptions.set(toolName, description);
    }

    /** Visible tool definitions after restrictions; callers lift this plugin's mask first. */
    function visibleNames() {
        try {
            if (typeof tools.getAll === 'function') {
                const definitions = tools.getAll(scope);
                if (Array.isArray(definitions)) {
                    return new Map(definitions.map(function (definition) { return [definition.name, definition]; }));
                }
            }
            if (typeof tools.view === 'function') {
                const view = tools.view(scope);
                const visible = view === undefined || view === null ? undefined : view.visible;
                if (visible !== undefined && visible !== null && typeof visible.keys === 'function') return new Map(visible);
            }
        } catch (error) {
            logger.warn('lazy-tools-lite: reading visible tools failed: ' + describeError(error));
        }
        return new Map();
    }

    /**
     * All tool names for this scope before restrictions. DSH 0.3 exposes
     * names(scope); legacy hosts may expose view(scope).knownNames instead.
     * undefined means the host gave us no full registry reader.
     */
    function registryNames() {
        try {
            if (typeof tools.names === 'function') {
                const view = tools.names(scope);
                const names = view === undefined || view === null ? undefined : view.known !== undefined ? view.known : view.restrictable;
                if (names instanceof Map) return new Set(names.keys());
                if (names !== undefined && names !== null && typeof names[Symbol.iterator] === 'function') return new Set(names);
            }
            if (typeof tools.view === 'function') {
                const view = tools.view(scope);
                const names = view === undefined || view === null ? undefined : view.knownNames !== undefined ? view.knownNames : view.restrictableNames;
                if (names instanceof Map) return new Set(names.keys());
                if (names !== undefined && names !== null && typeof names[Symbol.iterator] === 'function') return new Set(names);
            }
        } catch (error) {
            logger.warn('lazy-tools-lite: tools.names() failed: ' + describeError(error));
        }
        return undefined;
    }

    /**
     * Recompute the mask. The old restriction is lifted first, because view()
     * reports post-restriction names while a restriction is live.
     */
    function denyFromRegistry() {
        const fullNames = registryNames();
        if (fullNames === undefined) return undefined;
        const deny = [];
        for (const toolName of deferred) {
            if (activated.has(toolName)) continue;
            if (!fullNames.has(toolName)) continue;
            deny.push(toolName);
        }
        deny.sort();
        return { deny: deny, signature: deny.join('\0') };
    }

    function applyMask() {
        if (disposed) return;
        applyingMask = true;
        try {
            let target = denyFromRegistry();
            if (target !== undefined && maskDisposer !== undefined && target.signature === activeDenySignature) {
                return;
            }
            if (maskDisposer !== undefined) {
                try {
                    maskDisposer();
                } catch (error) {
                    logger.warn('lazy-tools-lite: lifting the previous mask failed: ' + describeError(error));
                }
                maskDisposer = undefined;
                activeDenySignature = '';
            }
            if (target === undefined) {
                const visible = visibleNames();
                if (hiddenDescriptionsDirty) {
                    for (const [toolName, definition] of visible.entries()) {
                        if (known.has(toolName)) rememberTool(toolName, definition);
                    }
                    hiddenDescriptionsDirty = false;
                }
                const deny = [];
                for (const toolName of deferred) {
                    if (activated.has(toolName)) continue;
                    if (visible.size > 0 && !visible.has(toolName)) continue;
                    deny.push(toolName);
                }
                deny.sort();
                target = { deny: deny, signature: deny.join('\0') };
            } else if (hiddenDescriptionsDirty) {
                const visible = visibleNames();
                for (const [toolName, definition] of visible.entries()) {
                    if (known.has(toolName)) rememberTool(toolName, definition);
                }
                hiddenDescriptionsDirty = false;
            }
            if (target.deny.length === 0) return;
            try {
                maskDisposer = tools.restrict({ deny: target.deny });
                activeDenySignature = target.signature;
            } catch (error) {
                logger.warn('lazy-tools-lite: tools.restrict() refused ' + joinNames(target.deny) + ': ' + describeError(error));
            }
        } finally {
            applyingMask = false;
        }
    }

    /** Reconcile cached tools after tools/change without lifting the mask when the deny set is unchanged. */
    function adoptVisibleTools() {
        if (disposed || applyingMask) return;
        applyingMask = true;
        let needsMask = false;
        try {
            const visible = visibleNames();
            const fullNames = registryNames();
            const present = fullNames !== undefined ? fullNames : new Set();
            for (const name of visible.keys()) present.add(name);
            for (const toolName of Array.from(known)) {
                if (present.has(toolName)) continue;
                known.delete(toolName);
                descriptions.delete(toolName);
                const removedDeferred = deferred.delete(toolName);
                const removedActivated = activated.delete(toolName);
                if (removedDeferred || removedActivated) needsMask = true;
            }
            for (const [toolName, definition] of visible.entries()) {
                const wasKnown = known.has(toolName);
                rememberTool(toolName, definition);
                if (!wasKnown && decideDeferred(toolName, config)) {
                    deferred.add(toolName);
                    needsMask = true;
                }
            }
            let hasHidden = false;
            for (const toolName of deferred) {
                if (activated.has(toolName) || visible.has(toolName)) continue;
                hasHidden = true;
                break;
            }
            hiddenDescriptionsDirty = hasHidden;
        } catch (error) {
            logger.warn('lazy-tools-lite: adopting tool changes failed: ' + describeError(error));
        } finally {
            applyingMask = false;
        }
        if (needsMask) applyMask();
    }

    /** Refresh hidden tool descriptions on demand without paying on every tools/change. */
    function refreshHiddenDescriptions() {
        if (disposed || applyingMask || !hiddenDescriptionsDirty) return;
        applyingMask = true;
        try {
            if (maskDisposer !== undefined) {
                try {
                    maskDisposer();
                } catch (error) {
                    logger.warn('lazy-tools-lite: lifting the previous mask failed: ' + describeError(error));
                }
                maskDisposer = undefined;
                activeDenySignature = '';
            }
            const visible = visibleNames();
            for (const [toolName, definition] of visible.entries()) {
                if (known.has(toolName)) rememberTool(toolName, definition);
            }
            hiddenDescriptionsDirty = false;
        } catch (error) {
            logger.warn('lazy-tools-lite: refreshing descriptions failed: ' + describeError(error));
        } finally {
            applyingMask = false;
        }
        applyMask();
    }

    /** Activate hidden tools so the next request already lists them. */
    function activate(names) {
        const changed = [];
        for (const toolName of names) {
            if (!deferred.has(toolName) || activated.has(toolName)) continue;
            activated.add(toolName);
            changed.push(toolName);
        }
        if (changed.length > 0) applyMask();
        return changed;
    }

    /** Hide activated tools again so they leave the model-facing surface. */
    function deactivate(names) {
        const changed = [];
        for (const toolName of names) {
            if (activated.delete(toolName)) changed.push(toolName);
        }
        if (changed.length > 0) applyMask();
        return changed;
    }

    /** Hide every tool activated during this agent's lifetime. */
    function resetActivated() {
        const changed = Array.from(activated);
        if (changed.length === 0) return [];
        activated.clear();
        applyMask();
        return changed;
    }

    function parseLimit(value) {
        const parsed = typeof value === 'number' ? Math.floor(value) : Number.parseInt(String(value === undefined || value === null ? '' : value), 10);
        if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_SEARCH_LIMIT;
        return Math.min(parsed, MAX_SEARCH_LIMIT);
    }

    function summarizeDescription(text) {
        const compact = String(text === undefined || text === null ? '' : text).replace(/\s+/g, ' ').trim();
        return compact.length <= DESCRIPTION_LIMIT ? compact : compact.slice(0, DESCRIPTION_LIMIT - 3) + '...';
    }

    function scoreTool(toolName, description, query) {
        const name = toolName.toLowerCase();
        const desc = description.toLowerCase();
        const tokens = query.split(/\s+/).filter(Boolean);
        let score = 0;
        if (name === query) score += 30;
        else if (name.indexOf(query) >= 0) score += 12;
        if (desc.indexOf(query) >= 0) score += 4;
        for (const token of tokens) {
            if (name === token) score += 12;
            else if (name.indexOf(token) === 0) score += 8;
            else if (name.indexOf(token) >= 0) score += 5;
            if (desc.indexOf(token) >= 0) score += 1;
        }
        return score;
    }

    /**
     * Search hidden tools. Exact names activate; keyword queries return ranked
     * summaries only, so a broad query cannot flood the next request.
     */
    function search(args) {
        const input = args !== null && typeof args === 'object' ? args : {};
        const exact = Array.isArray(input.tool_names) ? input.tool_names.map(String) : [];
        const deactivateNames = Array.isArray(input.deactivate) ? input.deactivate.map(String) : [];
        const queries = Array.isArray(input.queries) ? input.queries.map(String) : [];
        const limit = parseLimit(input.limit);

        let deactivated = deactivate(deactivateNames);
        if (input.reset === true) {
            const resetNames = resetActivated();
            deactivated = Array.from(new Set(deactivated.concat(resetNames)));
        }

        const activatable = [];
        for (const toolName of exact) {
            if (deferred.has(toolName) && !activated.has(toolName) && activatable.indexOf(toolName) < 0) activatable.push(toolName);
        }
        const activatedNow = activate(activatable);

        if (queries.length > 0) refreshHiddenDescriptions();

        const scores = new Map();
        for (const rawQuery of queries) {
            const query = rawQuery.trim().toLowerCase();
            if (query === '') continue;
            for (const toolName of deferred) {
                if (activated.has(toolName)) continue;
                const description = descriptions.get(toolName) || '';
                const score = scoreTool(toolName, description, query);
                if (score > 0) scores.set(toolName, (scores.get(toolName) || 0) + score);
            }
        }
        const ranked = Array.from(scores.entries()).sort(function (left, right) {
            if (right[1] !== left[1]) return right[1] - left[1];
            return left[0].localeCompare(right[0]);
        });
        const matches = ranked.slice(0, limit).map(function (entry) {
            return { name: entry[0], description: summarizeDescription(descriptions.get(entry[0]) || '') };
        });

        return {
            activated: activatedNow,
            deactivated: deactivated,
            matches: matches,
            matched_total: ranked.length,
            hidden_remaining: deferred.size - activated.size,
            hidden_total: deferred.size,
        };
    }

    /** Definition of tool_search. */
    function searchDefinition() {
        return {
            name: 'tool_search',
            description:
                'Search the tools this session hides until needed. Keyword queries return ranked summaries without activating anything; ' +
                'activate exact hidden names with tool_names, or hide them again with deactivate/reset. ' +
                'Use it when a task needs a capability you cannot see, such as video or audio processing, PDF reading, ' +
                'office documents, browser automation, diagrams, desktop control or long-term memory.',
            parameters: {
                type: 'object',
                properties: {
                    tool_names: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'Exact hidden tool names to activate now.',
                    },
                    queries: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'Keywords in any language, matched against hidden tool names and descriptions. Returns ranked candidates only.',
                    },
                    limit: {
                        type: 'integer',
                        minimum: 1,
                        maximum: MAX_SEARCH_LIMIT,
                        description: 'Maximum keyword matches to return (default 5, max 20).',
                    },
                    deactivate: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'Exact deferred tool names to hide again.',
                    },
                    reset: {
                        type: 'boolean',
                        description: 'When true, hide every deferred tool activated in this session.',
                    },
                },
                additionalProperties: false,
            },
            isConcurrencySafe: function () {
                return false;
            },
            output: {
                schema: { type: 'object', additionalProperties: true },
                render: function (_args, value) {
                    const activated = value !== null && typeof value === 'object' && Array.isArray(value.activated) ? value.activated : [];
                    const deactivated = value !== null && typeof value === 'object' && Array.isArray(value.deactivated) ? value.deactivated : [];
                    const matches = value !== null && typeof value === 'object' && Array.isArray(value.matches) ? value.matches : [];
                    const lines = [];
                    if (activated.length > 0) lines.push('Now callable: ' + joinNames(activated) + '.');
                    if (deactivated.length > 0) lines.push('Deferred again: ' + joinNames(deactivated) + '.');
                    if (matches.length > 0) {
                        lines.push('Hidden tools matching (not callable yet):');
                        for (const match of matches) {
                            const summary = match && typeof match.description === 'string' && match.description !== '' ? ': ' + match.description : '';
                            lines.push('- ' + String(match && match.name) + summary);
                        }
                        lines.push('Activate with tool_search({ tool_names: [...] }) or defer_execute_tool({ name }).');
                    } else if (lines.length === 0) {
                        lines.push('No hidden tool matched.');
                    }
                    const remaining = value !== null && typeof value === 'object' ? value.hidden_remaining : 0;
                    const total = value !== null && typeof value === 'object' ? value.hidden_total : 0;
                    lines.push('Still hidden: ' + String(remaining) + ' of ' + String(total) + '.');
                    return asText(lines.join('\n'));
                },
            },
            execute: async function (args) {
                return search(args === undefined || args === null ? {} : args);
            },
        };
    }

    /** Definition of defer_execute_tool. */
    function activateDefinition() {
        return {
            name: 'defer_execute_tool',
            description: 'Make one hidden tool callable by its exact name, without searching first. Unknown names are reported without changing anything.',
            parameters: {
                type: 'object',
                properties: {
                    name: { type: 'string', description: 'The exact hidden tool name.' },
                },
                required: ['name'],
                additionalProperties: false,
            },
            isConcurrencySafe: function () {
                return false;
            },
            output: {
                schema: { type: 'object', additionalProperties: true },
                render: function (_args, value) {
                    const toolName = value !== null && typeof value === 'object' ? String(value.name) : '';
                    const ok = value !== null && typeof value === 'object' && value.activated === true;
                    if (ok) return asText('Now callable: ' + toolName + '.');
                    const reason = value !== null && typeof value === 'object' ? value.reason : '';
                    if (reason === 'unknown') return asText('Unknown tool: ' + toolName + '. Nothing was changed.');
                    return asText('Already callable: ' + toolName + '.');
                },
            },
            execute: async function (args) {
                const toolName = String(args !== null && typeof args === 'object' ? args.name : '');
                if (!deferred.has(toolName)) {
                    const exists = visibleNames().has(toolName);
                    return { name: toolName, activated: false, reason: exists ? 'not-deferred' : 'unknown' };
                }
                const changed = activate([toolName]);
                return { name: toolName, activated: changed.length > 0, reason: changed.length > 0 ? 'activated' : 'already-active' };
            },
        };
    }

    return {
        /** Hide the long-tail tools and install the meta tools when needed. */
        start: function () {
            applyingMask = true;
            try {
                const visible = visibleNames();
                for (const [toolName, definition] of visible.entries()) rememberTool(toolName, definition);
                for (const toolName of known) {
                    if (decideDeferred(toolName, config)) deferred.add(toolName);
                }
                if (config.defer.some(function (pattern) { return pattern !== ''; })) {
                    registrations.push(tools.register(searchDefinition()));
                    registrations.push(tools.register(activateDefinition()));
                }
            } finally {
                applyingMask = false;
            }
            applyMask();
        },
        /** Current state, for tests and diagnostics. */
        inspect: function () {
            return { deferred: Array.from(deferred), activated: Array.from(activated), masked: maskDisposer !== undefined };
        },
        /** Adopt tools that appeared while this agent was already running. */
        toolsChanged: function () {
            if (disposed || pendingToolsChanged || applyingMask) return;
            pendingToolsChanged = true;
            queueMicrotask(function () {
                pendingToolsChanged = false;
                adoptVisibleTools();
            });
        },
        /** Release every registration and restriction this agent owns. */
        dispose: function () {
            if (disposed) return;
            disposed = true;
            pendingToolsChanged = false;
            hiddenDescriptionsDirty = false;
            activeDenySignature = '';
            if (maskDisposer !== undefined) {
                try {
                    maskDisposer();
                } catch (error) {
                    logger.warn('lazy-tools-lite: releasing the mask failed: ' + describeError(error));
                }
                maskDisposer = undefined;
            }
            for (const dispose of registrations.splice(0)) {
                try {
                    dispose();
                } catch (error) {
                    logger.warn('lazy-tools-lite: releasing a registration failed: ' + describeError(error));
                }
            }
        },
        search: search,
        activate: activate,
        deactivate: deactivate,
        reset: resetActivated,
    };
}

/**
 * Attach the per-agent behaviour. The registration lives on agent.ctx, so it dies
 * with the agent; the host-side map only covers plugin unload.
 * @param ctx - the host plugin context.
 * @param agent - the live agent.
 * @param config - the resolved config.
 * @param states - host-side map used to tear down on plugin unload.
 */
function attachAgent(ctx, agent, config, states) {
    const agentCtx = agent === undefined || agent === null ? undefined : agent.ctx;
    if (agentCtx === undefined || typeof agentCtx.effect !== 'function') return;
    const tools = agentCtx.tools;
    if (tools === undefined || typeof tools.register !== 'function' || typeof tools.restrict !== 'function') {
        ctx.logger.info('lazy-tools-lite: agent ' + String(agent.id) + ' has no restrict-capable tools service; left untouched');
        return;
    }
    const agentId = String(agent.id);
    agentCtx.effect(function () {
        const state = createState(tools, config, ctx.logger, agent);
        states.set(agentId, state);
        try {
            state.start();
        } catch (error) {
            ctx.logger.warn('lazy-tools-lite: agent ' + agentId + ' deferred loading skipped: ' + describeError(error));
            state.dispose();
            states.delete(agentId);
        }
        return function () {
            states.delete(agentId);
            state.dispose();
        };
    }, 'lazy-tools-lite:' + agentId);
}

/**
 * Plugin entry.
 * @param ctx - the host context; declares the tools injection.
 * @param rawConfig - the row config from cordis.patch.yml.
 */
/**
 * Guidance for the model. Without it a model that cannot see a tool assumes it
 * is not installed and goes hunting with bash/grep instead of activating it.
 */
const PROMPT_SECTION = [
    '## 工具按需加载（lazy-tools）',
    '部分工具默认隐藏以节省上下文。需要某个能力却看不到对应工具时（视频、PDF、图表、桌面控制、MCP 等），先查看当前会话实际可用的工具检索入口：',
    '- 如果工具列表里有 `tool_search`：先用关键词搜索候选，再用 `tool_search({ tool_names: [...] })` 或 `defer_execute_tool` 激活；激活后的工具下一轮可用。',
    '- 如果当前只能通过 `run_code` 调用工具（Deep PTC 模式），使用该模式提供的工具检索入口（例如 `deep_ptc_tools` 的 `search` / `load`），不要直接调用未暴露的 `tool_search`。',
    '如果本轮消息（包括 `[envoy-link-routing]` 等自动注入的路由/工具提示）点名了某个工具，但该工具不在当前工具列表里：不要直接调用，也不要断定它没装；先用 `tool_search({ queries: [\'<关键词或工具名>\'] })` 找到候选，再用 `tool_search({ tool_names: [...] })` 或 `defer_execute_tool` 激活，下一轮再调用。',
    '不要用 bash/grep/ls 猜某个插件或工具是否已安装；先查工具检索入口返回的名字。看不到的工具不等于不存在。',
].join('\n');

/**
 * Register the guidance section once the prompt service is ready.
 * `ctx.inject` waits for the service instead of touching it too early; without
 * it a plain property read can throw or silently see nothing, and the masks
 * must never depend on this succeeding.
 */
function injectPromptSection(ctx, config) {
    if (config.injectPrompt === false) return;
    if (!config.defer.some(function (pattern) { return pattern !== ''; })) return;
    const section = function (context) {
        try {
            const systemPrompt = context.systemPrompt;
            if (systemPrompt && typeof systemPrompt.section === 'function') {
                systemPrompt.section({
                    name: 'lazy-tools-lite',
                    order: 160,
                    interpolate: false,
                    text: function () { return PROMPT_SECTION; },
                });
            }
        } catch (error) {
            try {
                ctx.logger.warn('lazy-tools-lite: prompt section skipped: ' + describeError(error));
            } catch (ignored) { /* logger unavailable */ }
        }
    };
    try {
        if (typeof ctx.inject === 'function') {
            ctx.inject(['systemPrompt'], section);
            return;
        }
    } catch (error) { /* fall through to the direct attempt */ }
    section(ctx);
}

export function apply(ctx, rawConfig) {
    const config = resolveConfig(rawConfig);
    const states = new Map();
    if (typeof ctx.effect === 'function') {
        ctx.effect(
            function () {
                return function () {
                    for (const state of states.values()) state.dispose();
                    states.clear();
                };
            },
            'lazy-tools-lite.agents'
        );
    }
    if (typeof ctx.on !== 'function') {
        ctx.logger.warn('lazy-tools-lite: context has no event API; deferred loading inactive');
        return;
    }
    ctx.on('agent/created', function (event) {
        const isEnvelope = event !== null && typeof event === 'object' && Object.prototype.hasOwnProperty.call(event, 'agent');
        const agent = isEnvelope ? event.agent : event;
        try {
            attachAgent(ctx, agent, config, states);
        } catch (error) {
            ctx.logger.warn('lazy-tools-lite: agent/created handler failed: ' + describeError(error));
        }
    });
    ctx.on('tools/change', function () {
        for (const state of Array.from(states.values())) {
            try {
                state.toolsChanged();
            } catch (error) {
                ctx.logger.warn('lazy-tools-lite: tools/change handler failed: ' + describeError(error));
            }
        }
    });
    // A reloaded composition does not replay agent/created for agents that were
    // already running, so adopt the live registry explicitly.
    try {
        const registry = ctx.agents;
        if (registry !== undefined && registry !== null && typeof registry.list === 'function') {
            for (const agent of registry.list()) {
                if (agent === undefined || agent === null) continue;
                if (states.has(String(agent.id))) continue;
                try {
                    attachAgent(ctx, agent, config, states);
                } catch (error) {
                    ctx.logger.warn('lazy-tools-lite: adopting agent ' + String(agent.id) + ' failed: ' + describeError(error));
                }
            }
        }
    } catch (error) {
        ctx.logger.warn('lazy-tools-lite: reading the live agent registry failed: ' + describeError(error));
    }
    injectPromptSection(ctx, config);
}

/** Pure helpers exposed for the unit tests. */
export const __testing = {
    PROMPT_SECTION: PROMPT_SECTION,
    RESERVED: RESERVED,
    DEFAULT_RESIDENT: DEFAULT_RESIDENT,
    DEFAULT_DEFER: DEFAULT_DEFER,
    normalizeEntry: normalizeEntry,
    matches: matches,
    resolveConfig: resolveConfig,
    decideDeferred: decideDeferred,
    createState: createState,
};
