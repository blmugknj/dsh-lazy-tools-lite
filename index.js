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
const RESERVED = new Set(['run_code', 'tool_search', 'defer_execute_tool', 'skill_search', 'lazy_tools_settings', 'lazy_skills_settings']);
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
const SETTINGS_ROUTE = '/plugins/dsh-lazy-tools-lite/settings';
const MAX_SEARCH_OFFSET = 10000;

/**
 * Capability words, not a list of plugins. An alias only earns score when the
 * target word is actually present in the tool name or description.
 */
const SEARCH_ALIASES = {
    video: ['视频', 'movie', 'clip', 'storyboard', 'caption'],
    '视频': ['video', 'movie', 'clip', 'storyboard', 'caption'],
    audio: ['音频', 'sound', 'music', 'voice', 'speech', 'transcript'],
    '音频': ['audio', 'sound', 'music', 'voice', 'speech', 'transcript'],
    '语音': ['voice', 'speech', 'audio', 'tts'],
    '字幕': ['caption', 'subtitle', 'transcript'],
    '转录': ['transcribe', 'transcription', 'transcript'],
    image: ['图片', '图像', 'picture', 'photo', 'screenshot', 'drawing'],
    '图片': ['image', 'picture', 'photo', 'screenshot', 'drawing'],
    '图像': ['image', 'picture', 'photo'],
    '截图': ['screenshot', 'screen', 'capture'],
    '图表': ['chart', 'graph', 'diagram'],
    '绘图': ['draw', 'drawing', 'canvas', 'diagram'],
    '文档': ['document', 'doc', 'office', 'pdf', 'word', 'docx', 'markdown'],
    document: ['文档', 'doc', 'office', 'pdf', 'word', 'docx', 'markdown'],
    '文件': ['file', 'filesystem', 'directory', 'folder', 'glob', 'path'],
    file: ['文件', 'filesystem', 'directory', 'folder', 'glob', 'path'],
    '表格': ['spreadsheet', 'excel', 'xlsx', 'sheet', 'table'],
    spreadsheet: ['表格', 'excel', 'xlsx', 'sheet', 'table'],
    '网页': ['web', 'browser', 'page', 'url', 'fetch', 'http'],
    web: ['网页', 'browser', 'page', 'url', 'fetch', 'http'],
    '浏览器': ['browser', 'web', 'page', 'url'],
    browser: ['浏览器', 'web', 'page', 'url'],
    '搜索': ['search', 'find', 'lookup', 'query', 'grep'],
    search: ['搜索', 'find', 'lookup', 'query', 'grep'],
    '查找': ['search', 'find', 'grep', 'glob'],
    '读取': ['read', 'open', 'load', 'fetch'],
    '写入': ['write', 'edit', 'save', 'modify'],
    '编辑': ['edit', 'modify', 'write'],
    '终端': ['bash', 'shell', 'pwsh', 'terminal', 'command'],
    '命令': ['command', 'bash', 'shell', 'pwsh', 'exec'],
    '执行': ['run', 'exec', 'execute', 'bash', 'shell'],
    '代码': ['code', 'source', 'programming', 'coding'],
    '桌面': ['desktop', 'screen', 'gui', 'cua'],
    '屏幕': ['screen', 'screenshot', 'display', 'desktop'],
    '记忆': ['memory', 'remember', 'recall'],
    '回忆': ['recall', 'remember', 'memory'],
    '任务': ['task', 'todo', 'plan', 'job'],
    '计划': ['plan', 'todo', 'task'],
    '待办': ['todo', 'task'],
    '测试': ['test', 'verify', 'check'],
    '发布': ['publish', 'release', 'deploy'],
    '部署': ['deploy', 'release', 'publish'],
    '邮件': ['mail', 'email'],
    '日程': ['calendar', 'schedule'],
};

const SEARCH_STOP_WORDS = new Set((
    'a an the to of in on by and or for from with about at as is are be can could will would ' +
    'please help me i want need use using tool app plugin some any what which where how this that it them ' +
    'get show make do best new just only also there available useful support work now something today todays ' +
    '帮我 请问 请帮 能否 可以 能不能 我要 想要 我想 需要 怎么 怎样 如何 有没有 有什么 哪些 一个 一下 一些 这个 那个 工具 插件 功能 支持 使用 用于'
).split(/\s+/));

const SEARCH_WORD_RE = /\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{M}\p{N}])+/gu;
const HAS_HAN = /\p{Script=Han}/u;
const HAN_SEGMENTER = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh', { granularity: 'word' })
    : null;

function singularSearchWord(word) {
    if (!/^[a-z]{4,}$/.test(word)) return word;
    if (/(?:^statuses|ches|shes|sses|xes|zzes)$/.test(word)) return word.slice(0, -2);
    if (word.length > 4 && word.endsWith('ies')) return word.slice(0, -3) + 'y';
    if (word !== 'news' && /[^sui]s$/.test(word)) return word.slice(0, -1);
    return word;
}

function normalizeSearchText(text) {
    return String(text === undefined || text === null ? '' : text).normalize('NFKC')
        .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
        .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function searchWords(text) {
    const words = [];
    for (const match of normalizeSearchText(text).matchAll(SEARCH_WORD_RE)) {
        const raw = match[0];
        if (HAS_HAN.test(raw)) {
            words.push(raw);
            if (HAN_SEGMENTER !== null) {
                for (const part of HAN_SEGMENTER.segment(raw)) {
                    if (part.isWordLike && part.segment !== raw) words.push(part.segment);
                }
            }
        } else {
            words.push(singularSearchWord(raw));
        }
    }
    return words;
}

const SEARCH_ALIAS_WORDS = new Map();
for (const [key, aliases] of Object.entries(SEARCH_ALIASES)) {
    const words = new Set();
    for (const alias of aliases) {
        for (const aliasWord of searchWords(alias)) words.add(aliasWord);
    }
    SEARCH_ALIAS_WORDS.set(key, Array.from(words));
}

function expandQueryTerms(query) {
    const normalized = normalizeSearchText(query);
    const base = new Set(searchWords(normalized));
    const terms = new Set();
    const add = function (word) {
        if (word && !SEARCH_STOP_WORDS.has(word)) terms.add(word);
    };
    for (const term of base) {
        add(term);
        const aliases = SEARCH_ALIAS_WORDS.get(term);
        if (aliases !== undefined) {
            for (const aliasWord of aliases) add(aliasWord);
        }
    }
    return { normalized: normalized, terms: Array.from(terms) };
}

function toolLeafName(toolName) {
    const parts = String(toolName === undefined || toolName === null ? '' : toolName).split('__').filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : String(toolName === undefined || toolName === null ? '' : toolName);
}

function leadSentence(text) {
    const clean = String(text === undefined || text === null ? '' : text)
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const end = clean.match(/[。！？!?](?=\s|\p{Script=Han}|$)|\.(?=\s|$)/u);
    return end ? clean.slice(0, end.index + 1).trim() : clean;
}

function summarizeDescription(text) {
    const compact = leadSentence(text).replace(/\s+/g, ' ').trim();
    if (compact.length <= DESCRIPTION_LIMIT) return compact;
    const cut = compact.slice(0, DESCRIPTION_LIMIT - 3).trimEnd();
    const lastSpace = cut.lastIndexOf(' ');
    if (lastSpace > cut.length * 0.75 && !HAS_HAN.test(cut.slice(lastSpace))) {
        return cut.slice(0, lastSpace).trimEnd() + '...';
    }
    return cut + '...';
}

function buildSearchIndex(toolName, description) {
    const nameRaw = String(toolName === undefined || toolName === null ? '' : toolName);
    const leafRaw = toolLeafName(nameRaw);
    const descriptionText = String(description === undefined || description === null ? '' : description);
    const namePhrase = normalizeSearchText(nameRaw);
    const leafPhrase = normalizeSearchText(leafRaw);
    const leadPhrase = normalizeSearchText(leadSentence(descriptionText));
    const descriptionPhrase = normalizeSearchText(descriptionText);
    return {
        namePhrase: namePhrase,
        leafPhrase: leafPhrase,
        leadPhrase: leadPhrase,
        descriptionPhrase: descriptionPhrase,
        nameWords: new Set(searchWords(namePhrase)),
        leafWords: new Set(searchWords(leafPhrase)),
        leadWords: new Set(searchWords(leadPhrase)),
        descriptionWords: new Set(searchWords(descriptionPhrase)),
    };
}

function scoreSearchIndex(index, wanted) {
    if (wanted.terms.length === 0) return 0;
    let score = 0;
    for (const term of wanted.terms) {
        if (index.nameWords.has(term)) score += 10;
        else if (index.namePhrase.includes(term)) score += 4;
        if (index.leafWords.has(term)) score += 8;
        else if (index.leafPhrase.startsWith(term)) score += 3;
        if (index.leadWords.has(term)) score += 4;
        else if (index.leadPhrase.includes(term)) score += 2;
        if (index.descriptionWords.has(term)) score += 1;
        else if (index.descriptionPhrase.includes(term)) score += 1;
    }
    const q = wanted.normalized;
    if (q !== '') {
        if (index.namePhrase === q) score += 40;
        if (index.leafPhrase === q) score += 20;
        else if (index.leafPhrase.startsWith(q)) score += 8;
        if (index.leadPhrase.includes(q)) score += 4;
        else if (index.descriptionPhrase.includes(q)) score += 2;
    }
    return score;
}

function scoreTool(toolName, description, query) {
    return scoreSearchIndex(buildSearchIndex(toolName, description), expandQueryTerms(query));
}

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
    const searchIndexes = new Map();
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
                searchIndexes.delete(toolName);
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

    function searchIndexFor(toolName) {
        const description = descriptions.get(toolName) || '';
        const cached = searchIndexes.get(toolName);
        if (cached !== undefined && cached.description === description) return cached.index;
        const index = buildSearchIndex(toolName, description);
        searchIndexes.set(toolName, { description: description, index: index });
        return index;
    }

    function parseOffset(value) {
        const parsed = typeof value === 'number' ? Math.floor(value) : Number.parseInt(String(value === undefined || value === null ? '' : value), 10);
        if (!Number.isFinite(parsed) || parsed <= 0) return 0;
        return Math.min(parsed, MAX_SEARCH_OFFSET);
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
        const offset = parseOffset(input.offset);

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
            const wanted = expandQueryTerms(rawQuery);
            if (wanted.terms.length === 0) continue;
            for (const toolName of deferred) {
                if (activated.has(toolName)) continue;
                const score = scoreSearchIndex(searchIndexFor(toolName), wanted);
                if (score > 0) scores.set(toolName, (scores.get(toolName) || 0) + score);
            }
        }
        const ranked = Array.from(scores.entries()).sort(function (left, right) {
            if (right[1] !== left[1]) return right[1] - left[1];
            return left[0].localeCompare(right[0]);
        });
        const matches = ranked.slice(offset, offset + limit).map(function (entry) {
            return { name: entry[0], description: summarizeDescription(descriptions.get(entry[0]) || '') };
        });
        const nextOffset = offset + limit < ranked.length ? offset + limit : null;

        return {
            activated: activatedNow,
            deactivated: deactivated,
            matches: matches,
            matched_total: ranked.length,
            next_offset: nextOffset,
            hidden_remaining: deferred.size - activated.size,
            hidden_total: deferred.size,
        };
    }

    /** Definition of tool_search. */
    function searchDefinition() {
        return {
            name: 'tool_search',
            description: 'Find hidden tools by name or keywords (English, Chinese, camelCase, simple plurals). Queries only rank; tool_names activates exact matches. Use offset to page and deactivate/reset to hide again.',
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
                        description: 'Keywords in any language, matched against hidden tool names and descriptions (with capability-word aliases). Returns ranked candidates only.',
                    },
                    limit: {
                        type: 'integer',
                        minimum: 1,
                        maximum: MAX_SEARCH_LIMIT,
                        description: 'Maximum keyword matches to return (default 5, max 20).',
                    },
                    offset: {
                        type: 'integer',
                        minimum: 0,
                        maximum: MAX_SEARCH_OFFSET,
                        description: 'Number of ranked matches to skip for pagination (default 0, max 10000).',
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
                        const nextOffset = value !== null && typeof value === 'object' && typeof value.next_offset === 'number' ? value.next_offset : null;
                        if (nextOffset !== null) {
                            lines.push('More matches available: call tool_search with the same queries and offset: ' + String(nextOffset) + '.');
                        }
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
    '能力缺失或消息（含自动注入的 [envoy-link-routing]）点名的工具未暴露时，不要直接调用、断言未安装或用 bash/grep/ls 猜。',
    '有 tool_search：用 tool_search({ queries: ["关键词或工具名"] }) 查候选，再用 tool_search({ tool_names: [...] }) 或 defer_execute_tool 激活，下一轮调用。',
    '只有 run_code（Deep PTC）时用该模式的检索入口，如 deep_ptc_tools 的 search / load，不直接调用未暴露的 tool_search。',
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

function isLoopbackAddress(addr) {
    return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function isAllowedHostname(hostname) {
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1';
}

function sendJson(res, status, body) {
    const payload = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(payload), 'Cache-Control': 'no-store' });
    res.end(payload);
}

function requireLoopback(req, res) {
    if (!isLoopbackAddress(req.socket && req.socket.remoteAddress)) { sendJson(res, 403, { ok: false, error: 'forbidden' }); return false; }
    const host = (req.headers && req.headers.host) || '';
    let hostName = '';
    try { hostName = new URL('http://' + host).hostname; } catch {}
    if (!isAllowedHostname(hostName)) { sendJson(res, 403, { ok: false, error: 'host-not-trusted' }); return false; }
    if (req.headers && req.headers.origin) {
        let originName = '';
        try { originName = new URL(req.headers.origin).hostname; } catch {}
        if (!isAllowedHostname(originName)) { sendJson(res, 403, { ok: false, error: 'origin-not-trusted' }); return false; }
    }
    return true;
}

function readJsonBody(req, limit = 32768) {
    return new Promise(function (resolve, reject) {
        const chunks = []; let size = 0; let settled = false;
        const fail = function (err) { if (!settled) { settled = true; reject(err); } };
        req.on('data', function (chunk) { size += chunk.length; if (size > limit) { fail(Object.assign(new Error('请求体过大'), { status: 413 })); return; } chunks.push(chunk); });
        req.on('end', function () { if (settled) return; settled = true; const text = Buffer.concat(chunks).toString('utf8').trim(); if (!text) { resolve({}); return; } try { const parsed = JSON.parse(text); resolve(parsed && typeof parsed === 'object' ? parsed : {}); } catch { reject(Object.assign(new Error('请求体不是合法 JSON'), { status: 400 })); } });
        req.on('error', function (err) { fail(err); });
    });
}

function namesFromTools(tools, scope) {
    try {
        if (tools && typeof tools.names === 'function') {
            const view = tools.names(scope);
            const names = view === undefined || view === null ? undefined : view.known !== undefined ? view.known : view.restrictable;
            if (names instanceof Map) return new Set(names.keys());
            if (names && typeof names[Symbol.iterator] === 'function') return new Set(names);
        }
        if (tools && typeof tools.view === 'function') {
            const view = tools.view(scope);
            const names = view && (view.knownNames !== undefined ? view.knownNames : view.restrictableNames);
            if (names instanceof Map) return new Set(names.keys());
            if (names && typeof names[Symbol.iterator] === 'function') return new Set(names);
        }
    } catch {}
    return new Set();
}

function addToolDescriptions(tools, scope, out) {
    try {
        let definitions = [];
        if (tools && typeof tools.getAll === 'function') definitions = tools.getAll(scope);
        else if (tools && typeof tools.view === 'function') { const view = tools.view(scope); const visible = view && view.visible; if (visible instanceof Map) definitions = Array.from(visible.values()); else if (visible && typeof visible.values === 'function') definitions = Array.from(visible.values()); }
        if (!Array.isArray(definitions)) return;
        for (const definition of definitions) {
            if (!definition || typeof definition.name !== 'string') continue;
            out.set(definition.name, { name: definition.name, description: typeof definition.description === 'string' ? definition.description.slice(0, 180) : '' });
        }
    } catch {}
}

function collectRegisteredTools(ctx) {
    const byName = new Map();
    let agents = [];
    try { agents = ctx.agents && typeof ctx.agents.list === 'function' ? ctx.agents.list() : []; } catch {}
    for (const agent of Array.isArray(agents) ? agents : []) {
        const tools = agent && agent.ctx && agent.ctx.tools;
        if (!tools) continue;
        for (const name of namesFromTools(tools, agent)) if (!byName.has(name)) byName.set(name, { name: name, description: '' });
        addToolDescriptions(tools, agent, byName);
    }
    try {
        const tools = ctx.tools;
        if (tools) {
            for (const name of namesFromTools(tools, undefined)) if (!byName.has(name)) byName.set(name, { name: name, description: '' });
            addToolDescriptions(tools, undefined, byName);
        }
    } catch {}
    return Array.from(byName.values()).sort(function (a, b) { return a.name.localeCompare(b.name); });
}

function buildSettingsPayload(rawConfig, ctx) {
    const config = resolveConfig(rawConfig);
    const tools = collectRegisteredTools(ctx);
    return {
        ok: true,
        tools: tools.map(function (tool) {
            const deferred = decideDeferred(tool.name, config);
            return { name: tool.name, description: tool.description || '', resident: !deferred, deferred: deferred, protected: RESERVED.has(tool.name) };
        }),
        config: { defer: config.defer.slice(), noDefer: config.noDefer.slice(), injectPrompt: config.injectPrompt },
        enabled: config.defer.some(function (value) { return value !== ''; }),
        defaultResident: DEFAULT_RESIDENT.slice(),
        protectedNames: Array.from(RESERVED),
        canEdit: Boolean(ctx.fiber && ctx.fiber.entry && typeof ctx.get === 'function' && ctx.get('configEditor')),
        capabilities: { skillsTab: true },
    };
}

function buildConfigUpdate(current, residentTools, knownNames, enable) {
    if (!Array.isArray(residentTools)) throw Object.assign(new Error('residentTools 必须是工具名数组'), { status: 400 });
    const selected = [];
    const seen = new Set();
    const allowed = new Set(knownNames instanceof Set ? knownNames : Array.isArray(knownNames) ? knownNames : []);
    for (const name of DEFAULT_RESIDENT) allowed.add(name);
    for (const name of RESERVED) allowed.add(name);
    for (const raw of residentTools) {
        if (typeof raw !== 'string') throw Object.assign(new Error('工具名必须是字符串'), { status: 400 });
        const name = raw.trim();
        if (!name || name.length > 240) throw Object.assign(new Error('工具名无效或过长'), { status: 400 });
        if (!allowed.has(name)) throw Object.assign(new Error('未注册的工具：' + name), { status: 400 });
        if (!seen.has(name)) { seen.add(name); selected.push(name); }
    }
    for (const protectedName of RESERVED) if (!seen.has(protectedName)) { seen.add(protectedName); selected.push(protectedName); }
    const next = current && typeof current === 'object' ? { ...current } : {};
    if (Array.isArray(current && current.defer) && current.defer.length === 0) {
        if (enable !== true) throw Object.assign(new Error('工具懒加载当前已关闭，请先启用后再保存常驻工具'), { status: 409 });
        next.defer = DEFAULT_DEFER.slice();
    } else if (Array.isArray(current && current.defer)) next.defer = current.defer.slice();
    else next.defer = DEFAULT_DEFER.slice();
    next.noDefer = selected;
    return next;
}

function makeSettingsHandler(ctx, rawConfig) {
    return async function (req, res) {
        if (!requireLoopback(req, res)) return;
        if (req.method === 'GET') { sendJson(res, 200, buildSettingsPayload(rawConfig, ctx)); return; }
        if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return; }
        let body;
        try { body = await readJsonBody(req); } catch (error) { sendJson(res, error.status || 400, { ok: false, error: error.message || String(error) }); return; }
        const entry = ctx.fiber && ctx.fiber.entry;
        let editor;
        try { editor = typeof ctx.get === 'function' ? ctx.get('configEditor') : undefined; } catch {}
        if (!entry || !editor || typeof editor.edit !== 'function') { sendJson(res, 503, { ok: false, error: '当前 DSH profile 不支持保存配置' }); return; }
        const knownNames = new Set(collectRegisteredTools(ctx).map(function (tool) { return tool.name; }));
        if (knownNames.size === 0) { sendJson(res, 503, { ok: false, error: '当前没有可读取的工具列表，请先打开一个会话' }); return; }
        try {
            const updated = await editor.edit(entry, function (current) { return buildConfigUpdate(current, body.residentTools, knownNames, body.enable); });
            sendJson(res, 200, { ok: true, config: resolveConfig(updated) });
        } catch (error) {
            sendJson(res, Number.isInteger(error && error.status) ? error.status : 409, { ok: false, error: error && error.message ? error.message : String(error) });
        }
    };
}

async function runToolsSettingsAction(ctx, rawConfig, args) {
    const action = args && typeof args.action === 'string' ? args.action : '';
    if ((action === 'add' || action === 'remove' || action === 'set') && (!args || !Array.isArray(args.tools))) {
        return { ok: false, error: 'tools must be an explicit array for action=' + action, text: 'Error: tools must be an explicit array (use tools: [] to clear)' };
    }
    const names = args && Array.isArray(args.tools) ? args.tools : [];
    const registered = collectRegisteredTools(ctx);
    const known = new Set(registered.map(function (tool) { return tool.name; }));
    if (action === 'get') {
        const cfg = resolveConfig(rawConfig);
        return { ok: true, enabled: cfg.defer.some(function (value) { return value !== ''; }), residentTools: cfg.noDefer.slice(), tools: registered.map(function (tool) { return { name: tool.name, resident: !decideDeferred(tool.name, cfg), protected: RESERVED.has(tool.name) }; }), text: 'Resident tools: ' + (cfg.noDefer.join(', ') || '(none)') + '; available: ' + registered.length };
    }
    if (!['add', 'remove', 'set', 'reset'].includes(action)) return { ok: false, error: 'unknown action', text: 'Error: action must be get/add/remove/set/reset' };
    const entry = ctx.fiber && ctx.fiber.entry;
    let editor; try { editor = typeof ctx.get === 'function' ? ctx.get('configEditor') : undefined; } catch {}
    if (!entry || !editor || typeof editor.edit !== 'function') return { ok: false, error: '当前 DSH profile 不支持保存配置', text: 'Error: configEditor unavailable' };
    let updated;
    try {
        updated = await editor.edit(entry, function (current) {
            const cfg = resolveConfig(current);
            let selected;
            if (action === 'reset') selected = DEFAULT_RESIDENT.slice();
            else if (action === 'add') selected = cfg.noDefer.concat(names);
            else if (action === 'remove') { const drop = new Set(names); selected = cfg.noDefer.filter(function (name) { return !drop.has(name); }); }
            else selected = names;
            return buildConfigUpdate(current, selected, known, false);
        });
    } catch (error) { return { ok: false, error: error && error.message ? error.message : String(error), text: 'Error: ' + (error && error.message ? error.message : String(error)) }; }
    const cfg = resolveConfig(updated);
    return { ok: true, residentTools: cfg.noDefer.slice(), text: 'Resident tools updated: ' + (cfg.noDefer.join(', ') || '(none)') };
}

function createToolsSettingsTool(ctx, rawConfig) {
    return {
        name: 'lazy_tools_settings',
        description: 'Read or change tools kept always visible in DeepSeek Harness. Use action=get to inspect; add/remove/set/reset updates persistent profile config via configEditor (never edits plugin source).',
        parameters: { type: 'object', additionalProperties: false, properties: { action: { type: 'string', enum: ['get', 'add', 'remove', 'set', 'reset'], description: 'get current settings; add/remove names; set full list; reset to defaults.' }, tools: { type: 'array', items: { type: 'string' }, description: 'Tool names for add/remove/set.' } }, required: ['action'] },
        isConcurrencySafe: () => false,
        output: { schema: { type: 'object', additionalProperties: true }, render: function (_args, value) { return asText(value && typeof value.text === 'string' ? value.text : JSON.stringify(value)); } },
        execute: async function (args) { return runToolsSettingsAction(ctx, rawConfig, args); },
    };
}

function registerSettingsRoutes(ctx, rawConfig) {
    if (typeof ctx.inject !== 'function') return;
    try {
        ctx.inject(['webServer'], function (wctx) {
            if (!wctx || typeof wctx.effect !== 'function') return;
            wctx.effect(function () {
                if (!wctx.webServer || typeof wctx.webServer.register !== 'function') return;
                const dispose = wctx.webServer.register({ kind: 'exact', path: SETTINGS_ROUTE, auth: 'anonymous', handler: makeSettingsHandler(ctx, rawConfig) });
                return function () { try { if (typeof dispose === 'function') dispose(); } catch {} };
            }, 'lazy-tools-lite.settings');
        });
    } catch (error) {
        try { ctx.logger.warn('lazy-tools-lite: settings route skipped: ' + describeError(error)); } catch {}
    }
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
    registerSettingsRoutes(ctx, rawConfig);
    if (ctx.tools && typeof ctx.tools.register === 'function' && typeof ctx.get === 'function' && ctx.fiber && ctx.fiber.entry) {
        try {
            const registerSettings = () => ctx.tools.register(createToolsSettingsTool(ctx, rawConfig));
            if (typeof ctx.effect === 'function') ctx.effect(registerSettings, 'lazy-tools-lite.settings-tool');
            else registerSettings();
        } catch (error) { try { ctx.logger.warn('lazy-tools-lite: settings tool registration failed: ' + describeError(error)); } catch {} }
    }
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
    scoreTool: scoreTool,
    summarizeDescription: summarizeDescription,
    expandQueryTerms: expandQueryTerms,
    SETTINGS_ROUTE: SETTINGS_ROUTE,
    collectRegisteredTools: collectRegisteredTools,
    buildSettingsPayload: buildSettingsPayload,
    buildConfigUpdate: buildConfigUpdate,
    runToolsSettingsAction: runToolsSettingsAction,
    createToolsSettingsTool: createToolsSettingsTool,
};
